import type {
  SecurityAuditAnchor,
  SecurityAuditAnchorReport,
  SecurityAuditChainReport,
  SecurityAuditTrustedKey,
} from "./assurance.js";
import {
  compareSecurityAuditCheckpoints,
  type SecurityAuditCheckpoint,
  securityAuditSigningKeyId,
  verifySecurityAuditCheckpointSignature,
} from "./checkpoint-format.js";
import {
  type SecurityAuditRecordedRestore,
  securityAuditCheckpointIsGapAnchor,
} from "./restore-classification.js";
import {
  type SecurityAuditSuspectKeysFile,
  securityAuditCheckpointIdentity,
} from "./suspect-keys.js";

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
 * An anchors copy that holds the history an **earlier** restore abandoned (ADR 0122) is compared only
 * through that restore's recorded head: after a takeover that continued in the old host's anchors
 * repository, the new host's links reuse the sequence numbers of the old host's lost ones, so its
 * later restores would otherwise read that acknowledged loss as a disagreement
 * (`securityAuditAbandonedBranches` says which copies, and why only those).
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
  /** The anchors compared only through an earlier restore's head (ADR 0122), and that head. */
  readonly abandoned: readonly { readonly label: string; readonly through: string }[];
}

export interface SecurityAuditRestoreCheckState {
  readonly integrityOk: boolean;
  readonly legacyNotImported: number;
  /** Anchors, keys or fingerprints given that could not be used: a restore is checked against every
   * one. */
  readonly unusableEvidence: number;
  /** By the anchor's position in the report: the head of the earlier restore whose abandoned history
   * it holds (`securityAuditAbandonedBranches`, ADR 0122). Its findings after that head are that
   * restore's acknowledged loss, not this restore's. */
  readonly abandonedBranches?: ReadonlyMap<number, bigint>;
}

const decimal = /^[0-9]{1,19}$/u;

const BRANCH_STATUSES: ReadonlySet<SecurityAuditAnchorReport["status"]> = new Set([
  "matches",
  "ahead",
  "disagrees",
]);

/** What the verification trusted, for `securityAuditAbandonedBranches` to judge signatures alike. */
export interface SecurityAuditBranchEvidence {
  /** Public keys the verification was given. With each anchor's own signing keys, they supply the
   * bytes of the keys the report trusts; a key the report does not name is never trusted here. */
  readonly publicKeys?: readonly Pick<SecurityAuditTrustedKey, "keyId" | "publicKey">[];
  /** The suspect-key marker the verification applied: a suspect key's checkpoint holds only where
   * the marker holds it, every field equal, as the verifier reads it. */
  readonly suspectKeys?: SecurityAuditSuspectKeysFile;
}

/**
 * Which anchors hold history an earlier, acknowledged restore abandoned, and through which head each
 * is still compared (ADR 0122). `restores` are every restore the restored database records from
 * anchor evidence, acknowledged or not. A gap is one of them acknowledged `restored-from-backup`, whose
 * head is before its own record, and before which no restore with a later head was recorded (a
 * restore keeps every record up to its head, so the two could not both be restores of one chain).
 * For each gap, lowest head first:
 * - its **own anchor** is the copy whose newest checkpoint is the one its record names, by sequence,
 *   time and link hash, as `classifySecurityAuditGap` finds it. Every copy read whose newest
 *   checkpoint is that one must be this installation's, hold under a trusted key every checkpoint it
 *   has after the gap's head, hold the very same checkpoints there, and none of them may match the
 *   restored chain (history the restore lost differs from the links that replaced it). Without such a
 *   copy among the anchors read, or with copies that differ, the gap exempts nothing;
 * - a copy is its **abandoned branch** when it holds a checkpoint after the gap's head and every
 *   checkpoint it holds after that head is one the own anchor holds there, every field equal (sequence,
 *   time, whole link hash, key and signature). A copy that goes past that anchor, or holds anything
 *   else after the head (another branch, a forged checkpoint), is not one, and is compared whole. A
 *   copy is one gap's branch at most;
 * - the gap counts only when **another anchor attests it**: a copy outside its branch verifies the
 *   restored chain, under a trusted key, through both of its records. The records are in the database
 *   being checked, so without that a record written into it could exempt a real disagreement.
 *
 * A branch's checkpoints after the head are exempt only from the comparison; whatever a copy shows at
 * or before the head still counts.
 */
export function securityAuditAbandonedBranches(
  anchors: readonly SecurityAuditAnchor[],
  report: Pick<SecurityAuditChainReport, "anchors" | "trustedKeys">,
  restores: readonly SecurityAuditRecordedRestore[],
  evidence: SecurityAuditBranchEvidence = {},
): ReadonlyMap<number, bigint> {
  const abandoned = new Map<number, bigint>();
  const reports = report.anchors;
  if (anchors.length !== reports.length) {
    return abandoned;
  }
  // The bytes of every key the verification trusted: a key id is the fingerprint of its key, so bytes
  // whose fingerprint is a trusted id are that key, wherever they were read.
  const trustedIds = new Set(report.trustedKeys.map((key) => key.keyId));
  const keys = new Map<string, Buffer>();
  const offer = (keyId: string, publicKey: Buffer) => {
    if (trustedIds.has(keyId) && securityAuditSigningKeyId(publicKey) === keyId) {
      keys.set(keyId, publicKey);
    }
  };
  for (const key of evidence.publicKeys ?? []) {
    offer(key.keyId, key.publicKey);
  }
  for (const anchor of anchors) {
    for (const key of anchor.file.signingKeys) {
      offer(key.keyId, Buffer.from(key.publicKey, "base64"));
    }
  }
  const holds = (anchor: SecurityAuditAnchor, checkpoint: SecurityAuditCheckpoint) => {
    const key = checkpoint.keyId === null ? undefined : keys.get(checkpoint.keyId);
    if (
      key === undefined ||
      !verifySecurityAuditCheckpointSignature(anchor.file.installationId, checkpoint, key)
    ) {
      return false;
    }
    const marker = evidence.suspectKeys;
    const suspect =
      marker?.installationId === anchor.file.installationId
        ? marker.keys.find((entry) => entry.keyId === checkpoint.keyId)
        : undefined;
    return (
      suspect === undefined ||
      suspect.held.some(
        (held) =>
          securityAuditCheckpointIdentity(held) === securityAuditCheckpointIdentity(checkpoint),
      )
    );
  };
  const sorted = anchors.map((anchor) =>
    [...anchor.file.checkpoints].sort(compareSecurityAuditCheckpoints),
  );
  const eligible = (index: number) => {
    const anchorReport = reports[index];
    return (
      anchorReport !== undefined &&
      anchorReport.label === anchors[index]?.label &&
      BRANCH_STATUSES.has(anchorReport.status)
    );
  };
  // A restore keeps every record up to its head and loses the rest, so a restore recorded before
  // another, with a head past that one's, cannot be in the same chain as it: one of them was written
  // into the database, not by a restore, and the later one exempts nothing.
  const consistent = (gap: SecurityAuditRecordedRestore) =>
    gap.databaseHead < gap.detectedSeq &&
    restores.every(
      (earlier) =>
        earlier.detectedSeq >= gap.detectedSeq || earlier.databaseHead <= gap.databaseHead,
    );
  const ordered = restores
    .filter((gap) => gap.acknowledgedSeq !== null && consistent(gap))
    .sort((left, right) => left.databaseHead - right.databaseHead);
  for (const gap of ordered) {
    const head = BigInt(gap.databaseHead);
    const recordedThrough = BigInt(Math.max(gap.detectedSeq, gap.acknowledgedSeq ?? 0));
    const after = (index: number) =>
      (sorted[index] ?? []).filter((checkpoint) => BigInt(checkpoint.seq) > head);
    const owners = sorted
      .map((_, index) => index)
      .filter((index) => securityAuditCheckpointIsGapAnchor(sorted[index]?.at(-1), gap));
    const [own] = owners;
    if (own === undefined) {
      continue;
    }
    const branchOf = (index: number) =>
      after(index).map(securityAuditCheckpointIdentity).sort().join("\n");
    const branchSound = (index: number) => {
      const anchor = anchors[index];
      const past = after(index);
      // Each checkpoint that does not match the restored chain is one finding, starting after the
      // head: as many findings there as checkpoints means none of them matches.
      const differs =
        (reports[index]?.findings.starts ?? []).filter((start) => BigInt(start) > head).length ===
        past.length;
      return (
        anchor !== undefined &&
        eligible(index) &&
        differs &&
        past.every((checkpoint) => holds(anchor, checkpoint))
      );
    };
    if (!owners.every((index) => branchSound(index) && branchOf(index) === branchOf(own))) {
      continue;
    }
    const branch = new Set(after(own).map(securityAuditCheckpointIdentity));
    const members = sorted
      .map((_, index) => index)
      .filter((index) => {
        if (!eligible(index) || abandoned.has(index)) {
          return false;
        }
        const past = after(index);
        return (
          past.length > 0 &&
          past.every((checkpoint) => branch.has(securityAuditCheckpointIdentity(checkpoint)))
        );
      });
    const attested = reports.some(
      (anchorReport, index) =>
        !members.includes(index) &&
        anchorReport.verifiesThrough !== null &&
        decimal.test(anchorReport.verifiesThrough) &&
        BigInt(anchorReport.verifiesThrough) >= recordedThrough,
    );
    if (!attested) {
      continue;
    }
    for (const index of members) {
      abandoned.set(index, head);
    }
  }
  return abandoned;
}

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
  const abandoned: { label: string; through: string }[] = [];
  for (const [index, anchor] of report.anchors.entries()) {
    // Every finding an anchor showed, an abandoned branch's too: the comparison below with the
    // chain's own count holds whichever of them is exempt.
    anchorFindings += anchor.findings.rewritten + anchor.findings.truncated;
    const earlierHead = state.abandonedBranches?.get(index);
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
    // An abandoned branch's findings after the earlier restore's head are that restore's loss.
    const atOrBefore = anchor.findings.starts.filter(
      (start) =>
        !decimal.test(start) ||
        (BigInt(start) <= head && (earlierHead === undefined || BigInt(start) <= earlierHead)),
    ).length;
    if (earlierHead !== undefined) {
      abandoned.push({ label: anchor.label, through: earlierHead.toString() });
    }
    if (atOrBefore > 0) {
      reasons.push(
        `${atOrBefore} checkpoint(s) in ${anchor.label} disagree with the restored database at or before sequence ${head}, its head: the restored history is not the history the anchor saw.`,
      );
    }
    if (
      earlierHead === undefined &&
      anchor.status === "ahead" &&
      anchor.newestSeq !== null &&
      decimal.test(anchor.newestSeq)
    ) {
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
  // The verifier verifies nothing past the first disagreement it saw. With an abandoned branch,
  // that is the earlier restore's acknowledged loss; once nothing else stops the check, the newest
  // checkpoint a trusted anchor matches verifies every link through it (each link hash covers the
  // links before it), as it would have without that branch.
  let verifiedThrough = report.assurance.verifiedThrough?.seq ?? null;
  if (abandoned.length > 0) {
    for (const anchor of report.anchors) {
      const through = anchor.verifiesThrough;
      if (
        through !== null &&
        decimal.test(through) &&
        (verifiedThrough === null || BigInt(through) > BigInt(verifiedThrough))
      ) {
        verifiedThrough = through;
      }
    }
  }
  const facts = {
    head: report.head,
    verifiedThrough,
    anchors: report.anchors.length,
    anchorsWithCheckpoints: withCheckpoints,
    abandoned: Object.freeze(abandoned.map((entry) => Object.freeze(entry))),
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
  for (const entry of check.abandoned) {
    lines.push(
      `  ${entry.label} holds history an earlier restore lost and acknowledged: it is compared through sequence ${entry.through}, that restore's head (ADR 0122).`,
    );
  }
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
