import {
  type SecurityAuditAnchor,
  type SecurityAuditChainReport,
  SecurityAuditChainVerifier,
  type SecurityAuditTrustedKey,
} from "./assurance.js";
import { securityAuditCanonicalRecordHash } from "./canonical.js";
import {
  type SecurityAuditCheckpoint,
  SecurityAuditFormatError,
  type SecurityAuditSigningKeyPublic,
} from "./checkpoint-format.js";
import {
  parseSecurityAuditExportLine,
  SECURITY_AUDIT_EXPORT_MAX_CHECKPOINTS,
  type SecurityAuditExportHeader,
} from "./export-format.js";

/**
 * Verifies an export (`./export-format.ts`) with the one engine `pnpm audit:verify` uses, with no
 * database, no environment, and no Ekklesia service. Pure apart from the lines it is given: the
 * standalone verifier (`../cli/audit-verify-export.ts`) reads the file and the anchors.
 *
 * Besides the chain's own findings, the export's **structure** is checked: lines in the fixed order,
 * links numbered from 1, an end line whose counts match, and links reaching the head the header
 * names. An export cut short, or with lines removed, is a problem: whatever it omits cannot be
 * verified, and nothing may be inferred about it.
 */

export type SecurityAuditExportProblem =
  | "no-end-line"
  | "end-counts-differ"
  | "head-not-reached"
  | "lines-out-of-order"
  | "line-after-end";

export interface SecurityAuditExportVerification extends SecurityAuditChainReport {
  readonly header: SecurityAuditExportHeader;
  /** Structural problems with the export itself, each making the result *problem found*. */
  readonly exportProblems: readonly SecurityAuditExportProblem[];
}

export interface SecurityAuditExportEvidence {
  readonly anchors?: readonly SecurityAuditAnchor[];
  readonly trustedKeys?: readonly SecurityAuditTrustedKey[];
  readonly trustedFingerprints?: readonly { readonly keyId: string; readonly label: string }[];
}

/** Verifies an export given as its lines, in order. Throws `SecurityAuditFormatError` for a line
 * that does not parse: a malformed export is never partly trusted. */
export async function verifySecurityAuditExport(
  lines: AsyncIterable<string> | Iterable<string>,
  evidence: SecurityAuditExportEvidence = {},
): Promise<SecurityAuditExportVerification> {
  let header: SecurityAuditExportHeader | undefined;
  const signingKeys: SecurityAuditSigningKeyPublic[] = [];
  const checkpoints: SecurityAuditCheckpoint[] = [];
  let verifier: SecurityAuditChainVerifier | undefined;
  let links = 0;
  let phase: "header" | "keys" | "checkpoints" | "links" | "ended" = "header";
  const problems = new Set<SecurityAuditExportProblem>();
  let end: { links: number; checkpoints: number; signingKeys: number } | undefined;

  const startLinks = (installationId: string) => {
    verifier ??= new SecurityAuditChainVerifier({
      installationId,
      checkpoints,
      anchors: evidence.anchors ?? [],
      trustedKeys: evidence.trustedKeys ?? [],
      trustedFingerprints: evidence.trustedFingerprints ?? [],
      candidateKeys: signingKeys,
    });
    return verifier;
  };

  for await (const raw of lines) {
    if (raw.trim() === "") {
      continue;
    }
    const line = parseSecurityAuditExportLine(raw);
    if (phase === "ended") {
      problems.add("line-after-end");
      continue;
    }
    if (header === undefined) {
      if (line.type !== "header") {
        throw new SecurityAuditFormatError("export-header-missing");
      }
      header = line;
      phase = "keys";
      continue;
    }
    switch (line.type) {
      case "header":
        throw new SecurityAuditFormatError("export-header-repeated");
      case "signing-key":
        if (phase !== "keys") {
          problems.add("lines-out-of-order");
        }
        signingKeys.push({ keyId: line.keyId, publicKey: line.publicKey });
        break;
      case "checkpoint":
        if (phase === "links") {
          problems.add("lines-out-of-order");
        }
        phase = phase === "links" ? phase : "checkpoints";
        if (checkpoints.length >= SECURITY_AUDIT_EXPORT_MAX_CHECKPOINTS) {
          throw new SecurityAuditFormatError("export-too-many-checkpoints");
        }
        checkpoints.push({
          seq: line.seq,
          linkHash: line.linkHash,
          at: line.at,
          keyId: line.keyId,
          signature: line.signature,
        });
        break;
      case "link": {
        phase = "links";
        startLinks(header.installationId).link({
          seq: BigInt(line.seq),
          recordHash: Buffer.from(line.recordHash, "hex"),
          prevLinkHash: Buffer.from(line.prevLinkHash, "hex"),
          linkHash: Buffer.from(line.linkHash, "hex"),
          recomputedRecordHash:
            line.record === null ? null : securityAuditCanonicalRecordHash(line.record),
        });
        links += 1;
        break;
      }
      case "end":
        end = { links: line.links, checkpoints: line.checkpoints, signingKeys: line.signingKeys };
        phase = "ended";
        break;
    }
  }
  if (header === undefined) {
    throw new SecurityAuditFormatError("export-header-missing");
  }
  if (end === undefined) {
    problems.add("no-end-line");
  } else if (
    end.links !== links ||
    end.checkpoints !== checkpoints.length ||
    end.signingKeys !== signingKeys.length
  ) {
    problems.add("end-counts-differ");
  }
  const report = startLinks(header.installationId).finish();
  if (header.head !== null && report.head !== header.head) {
    problems.add("head-not-reached");
  }
  const exportProblems = Object.freeze([...problems]);
  return Object.freeze({
    ...report,
    // A structural problem means part of the export cannot be verified: never better than that.
    assurance:
      exportProblems.length > 0
        ? Object.freeze({ ...report.assurance, state: "problem-found" as const })
        : report.assurance,
    header,
    exportProblems,
  });
}
