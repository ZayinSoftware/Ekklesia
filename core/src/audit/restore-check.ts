import type { SecurityAuditChainReport } from "./assurance.js";

/**
 * ADR 0102 §15's table, for a restored database checked against anchors kept off the server
 * (`pnpm audit:verify --restore-check`, steps 6 and 7 of a restore, and the weekly restore check):
 * whether the restore may proceed, and why not.
 *
 * Decided by **position**, as `restore-classification.ts` decides an acknowledgement: an anchor's
 * finding **after** the restored head is the range the restore lost, an expected truncation; one
 * **at or before** it is a link the restored database has, which the anchor saw differently. An empty
 * restored chain has nothing at or before its head, so everything an anchor holds lies after it.
 *
 * | Finding | Result |
 * | --- | --- |
 * | The anchors agree with every link through the restored head | `verified` |
 * | An anchor reaches beyond the head, and every finding lies after it | `expected-truncation` |
 * | Links after the newest matching anchor, and nothing wrong | `unanchored-tail` |
 * | An anchor disagrees at or before the head, a signature fails, an anchor is another installation's or signed by no trusted key, the chain or the database's own checkpoints show a problem, a protection changed, a legacy record is outside the audit, an anchor or key given could not be used, or no anchor holds a checkpoint | `stop` |
 *
 * A restore onto another PostgreSQL cluster that the sealer has not re-baselined yet
 * (`restoreDetected`) is not a finding about the anchors: it is reported, and the restore's own
 * Doctor run, after its services start, decides it.
 */

export type SecurityAuditRestoreCheckResult =
  | "verified"
  | "expected-truncation"
  | "unanchored-tail"
  | "stop";

export interface SecurityAuditRestoreCheck {
  readonly result: SecurityAuditRestoreCheckResult;
  /** The restored chain's head, or null when it is empty. */
  readonly head: string | null;
  /** Through which link the anchors verify the restored history. */
  readonly verifiedThrough: string | null;
  /** For an expected truncation: the newest checkpoint an anchor holds beyond the head. */
  readonly truncatedThrough: string | null;
  /** The anchors compared, and how many of them hold a checkpoint. */
  readonly anchors: number;
  readonly anchorsWithCheckpoints: number;
  /** Fixed sentences: anchor labels are file names Ekklesia made or sanitized, and numbers. */
  readonly reasons: readonly string[];
}

export interface SecurityAuditRestoreCheckState {
  readonly integrityOk: boolean;
  readonly legacyNotImported: number;
  /** Anchors, keys or fingerprints given that could not be used: a restore is checked against every
   * one. */
  readonly unusableEvidence: number;
}

const decimal = /^[0-9]{1,19}$/u;

export function classifySecurityAuditRestore(
  report: Pick<SecurityAuditChainReport, "head" | "counts" | "anchors" | "assurance">,
  state: SecurityAuditRestoreCheckState,
): SecurityAuditRestoreCheck {
  const head = report.head === null ? 0n : BigInt(report.head);
  const reasons: string[] = [];
  if (state.unusableEvidence > 0) {
    reasons.push(
      `${state.unusableEvidence} anchor(s) or key(s) given could not be used (listed above): a restore is checked against all of them, so nothing can be concluded without them.`,
    );
  }
  if (!state.integrityOk) {
    reasons.push(
      "An audit protection is not as this release installs it: records may have been dropped, or changed before they were sealed.",
    );
  }
  if (state.legacyNotImported > 0) {
    reasons.push(
      `${state.legacyNotImported} record(s) in the frozen authorization audit table are not in the security audit.`,
    );
  }
  const chainProblems =
    report.counts.altered + report.counts.missing + report.counts["removed-or-reordered"];
  if (chainProblems > 0) {
    reasons.push(
      `The restored chain itself shows ${chainProblems} problem(s): a record altered, missing, removed or reordered.`,
    );
  }
  let anchorFindings = 0;
  let withCheckpoints = 0;
  let truncatedThrough: bigint | null = null;
  for (const anchor of report.anchors) {
    anchorFindings += anchor.findings.rewritten + anchor.findings.truncated;
    if (anchor.status === "empty") {
      continue;
    }
    withCheckpoints += 1;
    if (anchor.status === "other-installation") {
      reasons.push(`${anchor.label} belongs to another installation.`);
      continue;
    }
    if (anchor.status === "invalid-signature") {
      reasons.push(
        `${anchor.label} holds a checkpoint whose signature fails against a trusted key: forged or damaged evidence.`,
      );
    }
    if (anchor.status === "unsigned" || anchor.status === "untrusted-key") {
      reasons.push(
        `${anchor.label} is signed by no trusted key, so it shows nothing about the restored history.`,
      );
    }
    const atOrBefore = anchor.findings.starts.filter(
      (start) => !decimal.test(start) || BigInt(start) <= head,
    ).length;
    if (atOrBefore > 0) {
      reasons.push(
        `${atOrBefore} checkpoint(s) in ${anchor.label} disagree with the restored database at or before sequence ${head}, its head: the restored history is not the history the anchor saw.`,
      );
    }
    if (anchor.status === "ahead" && anchor.newestSeq !== null && decimal.test(anchor.newestSeq)) {
      const newest = BigInt(anchor.newestSeq);
      truncatedThrough =
        truncatedThrough === null || newest > truncatedThrough ? newest : truncatedThrough;
    }
  }
  // Every rewritten or truncated finding an anchor did not show came from the database's own
  // checkpoints: one naming a link the restored chain lacks, or holds differently.
  if (report.counts.rewritten + report.counts.truncated > anchorFindings) {
    reasons.push(
      "The restored database's own checkpoints disagree with its chain: the restored history is not whole.",
    );
  }
  if (report.anchors.length === 0) {
    reasons.push(
      "No anchor was given: a restore is checked against the anchors kept off the server.",
    );
  } else if (withCheckpoints === 0) {
    reasons.push(
      "No anchor given holds a checkpoint, so nothing about the restored history is shown.",
    );
  }
  const verifiedThrough = report.assurance.verifiedThrough?.seq ?? null;
  const facts = {
    head: report.head,
    verifiedThrough,
    anchors: report.anchors.length,
    anchorsWithCheckpoints: withCheckpoints,
  };
  if (reasons.length > 0) {
    return Object.freeze({
      result: "stop",
      ...facts,
      truncatedThrough: null,
      reasons: Object.freeze(reasons),
    });
  }
  const result: SecurityAuditRestoreCheckResult =
    truncatedThrough !== null
      ? "expected-truncation"
      : verifiedThrough !== null && report.head !== null && verifiedThrough === report.head
        ? "verified"
        : "unanchored-tail";
  return Object.freeze({
    result,
    ...facts,
    truncatedThrough: truncatedThrough === null ? null : truncatedThrough.toString(),
    reasons: Object.freeze([]),
  });
}

/** The report's closing lines: what was found, then `Restore check: <result>` alone, last. */
export function formatSecurityAuditRestoreCheck(check: SecurityAuditRestoreCheck): string[] {
  const head = check.head ?? "0";
  const lines: string[] = [];
  switch (check.result) {
    case "verified":
      lines.push(
        `  Restore classification: VERIFIED. The anchors given agree with every link through sequence ${head}, the restored head.`,
      );
      break;
    case "expected-truncation":
      lines.push(
        `  Restore classification: EXPECTED TRUNCATION. An anchor holds links ${BigInt(head) + 1n} to ${check.truncatedThrough ?? "?"}, which the restored database lacks: they were written after the backup, and are lost with it. Every link the database has agrees with the anchors${check.verifiedThrough === null ? "" : `, verified through sequence ${check.verifiedThrough}`}.`,
      );
      break;
    case "unanchored-tail":
      lines.push(
        `  Restore classification: UNANCHORED TAIL. ${check.verifiedThrough === null ? "No link is verified by an anchor" : `Verified through sequence ${check.verifiedThrough}`}; the links after it, through ${head}, were written after the newest anchor, and are reported, not verified. Nothing disagrees.`,
      );
      break;
    case "stop":
      lines.push(
        "  Restore classification: STOP. The restore must not proceed, and stays isolated:",
      );
      for (const reason of check.reasons) {
        lines.push(`    ${reason}`);
      }
      break;
  }
  lines.push(`Restore check: ${check.result}`);
  return lines;
}
