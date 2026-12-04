import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import type { SecurityAuditAnchor, SecurityAuditTrustedKey } from "./assurance.js";
import { readSecurityAuditAnchorFile } from "./checkpoint-file.js";
import {
  compareSecurityAuditCheckpoints,
  SECURITY_AUDIT_ANCHOR_FILE_MAX_CHECKPOINTS,
  type SecurityAuditCheckpoint,
  SecurityAuditFormatError,
  type SecurityAuditSigningKeyPublic,
} from "./checkpoint-format.js";
import { parseSecurityAuditExportLine } from "./export-format.js";
import { readSecurityAuditExportLines } from "./export-lines.js";
import { suppliedAnchorKind, suppliedAnchorLabel } from "./host-evidence.js";
import { loadSecurityAuditPublicKey } from "./signing-key.js";

/**
 * Evidence an operator supplies on the command line (`--anchors`, `--public-key`, `--trusted-key`),
 * for `pnpm audit:verify` and the standalone verifier alike. No database is read here: every piece
 * comes from outside it. Each file is opened without following a symbolic link and read within fixed
 * bounds; one that cannot be read is reported by its base name and a fixed code, and never used.
 */

export interface SuppliedAnchorProblem {
  readonly label: string;
  readonly code: string;
}

export interface SuppliedEvidence {
  readonly anchors: readonly SecurityAuditAnchor[];
  readonly trustedKeys: readonly SecurityAuditTrustedKey[];
  readonly trustedFingerprints: readonly { readonly keyId: string; readonly label: string }[];
  readonly problems: readonly SuppliedAnchorProblem[];
}

/** The first non-blank line of the file's first 4 KiB, only to tell what kind of file it is. Split on
 * LF alone (#274), and decoded leniently: a character cut at the window's edge, or anything else, is
 * judged by the reader that then reads the whole file. */
async function firstLine(path: string): Promise<string | undefined> {
  const handle = await open(path, "r");
  try {
    const window = Buffer.alloc(4_096);
    const { bytesRead } = await handle.read(window, 0, window.length, 0);
    for (const line of window.subarray(0, bytesRead).toString("utf8").split("\n")) {
      if (line.trim() !== "") {
        return line;
      }
    }
    return undefined;
  } finally {
    await handle.close();
  }
}

/** An export used as an anchor: its newest checkpoints and the keys it carries. */
async function exportAsAnchor(path: string): Promise<{
  installationId: string;
  checkpoints: SecurityAuditCheckpoint[];
  signingKeys: SecurityAuditSigningKeyPublic[];
}> {
  // Read as bytes and split on LF alone (#274): U+2028 and U+2029 never end a record.
  const stream = createReadStream(path);
  let installationId: string | undefined;
  const checkpoints: SecurityAuditCheckpoint[] = [];
  const signingKeys: SecurityAuditSigningKeyPublic[] = [];
  try {
    for await (const raw of readSecurityAuditExportLines(stream)) {
      if (raw.trim() === "") {
        continue;
      }
      const line = parseSecurityAuditExportLine(raw);
      if (line.type === "header") {
        installationId = line.installationId;
      } else if (line.type === "signing-key" && signingKeys.length < 16) {
        signingKeys.push({ keyId: line.keyId, publicKey: line.publicKey });
      } else if (line.type === "checkpoint") {
        checkpoints.push({
          seq: line.seq,
          linkHash: line.linkHash,
          at: line.at,
          keyId: line.keyId,
          signature: line.signature,
        });
        if (checkpoints.length > SECURITY_AUDIT_ANCHOR_FILE_MAX_CHECKPOINTS * 2) {
          checkpoints.sort(compareSecurityAuditCheckpoints);
          checkpoints.splice(0, checkpoints.length - SECURITY_AUDIT_ANCHOR_FILE_MAX_CHECKPOINTS);
        }
      } else if (line.type === "link") {
        // Checkpoints precede links: nothing after this point adds to the anchor.
        break;
      }
    }
  } finally {
    stream.destroy();
  }
  if (installationId === undefined) {
    throw new SecurityAuditFormatError("export-header-missing");
  }
  checkpoints.sort(compareSecurityAuditCheckpoints);
  return {
    installationId,
    checkpoints: checkpoints.slice(-SECURITY_AUDIT_ANCHOR_FILE_MAX_CHECKPOINTS),
    signingKeys,
  };
}

const fingerprintPattern = /^[0-9a-f]{64}$/u;

export async function loadSuppliedEvidence(input: {
  readonly anchorPaths?: readonly string[];
  readonly publicKeyPaths?: readonly string[];
  readonly fingerprints?: readonly string[];
  /** The host's audit directory: a supplied file inside it is the host's own, never off-host. */
  readonly auditDirectory?: string | undefined;
}): Promise<SuppliedEvidence> {
  const anchors: SecurityAuditAnchor[] = [];
  const trustedKeys: SecurityAuditTrustedKey[] = [];
  const problems: SuppliedAnchorProblem[] = [];
  for (const path of input.anchorPaths ?? []) {
    const label = suppliedAnchorLabel(path);
    let head: string | undefined;
    try {
      head = await firstLine(path);
    } catch {
      problems.push({ label, code: "cannot-open" });
      continue;
    }
    if (head?.trimStart().startsWith('{"type":"header"')) {
      try {
        const exported = await exportAsAnchor(path);
        anchors.push({
          label,
          kind: suppliedAnchorKind(path, "export", input.auditDirectory),
          file: {
            installationId: exported.installationId,
            // The keys an export names came from the database: an anchor never makes them trusted.
            signingKeys: [],
            checkpoints: exported.checkpoints,
          },
        });
      } catch (error) {
        problems.push({
          label,
          code: error instanceof SecurityAuditFormatError ? error.code : "cannot-read",
        });
      }
      continue;
    }
    const read = await readSecurityAuditAnchorFile(path);
    if (read.status !== "ok") {
      problems.push({ label, code: read.status === "missing" ? "missing" : read.code });
      continue;
    }
    const printed = !head?.trimStart().startsWith("{");
    anchors.push({
      label,
      kind: suppliedAnchorKind(path, printed ? "printed" : "anchor-file", input.auditDirectory),
      file: read.file,
    });
  }
  for (const path of input.publicKeyPaths ?? []) {
    const label = suppliedAnchorLabel(path);
    try {
      const key = await loadSecurityAuditPublicKey(path);
      trustedKeys.push({
        keyId: key.keyId,
        publicKey: key.rawPublicKey,
        source: "command-line",
        label,
      });
    } catch {
      problems.push({ label, code: "public-key-invalid" });
    }
  }
  const trustedFingerprints: { keyId: string; label: string }[] = [];
  for (const fingerprint of input.fingerprints ?? []) {
    const normalized = fingerprint.replace(/[\s:]/gu, "").toLowerCase();
    if (!fingerprintPattern.test(normalized)) {
      problems.push({ label: "--trusted-key", code: "fingerprint-invalid" });
      continue;
    }
    trustedFingerprints.push({ keyId: normalized, label: "the command line" });
  }
  return Object.freeze({
    anchors: Object.freeze(anchors),
    trustedKeys: Object.freeze(trustedKeys),
    trustedFingerprints: Object.freeze(trustedFingerprints),
    problems: Object.freeze(problems),
  });
}
