import { createHash, type Hash } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import type { SecurityAuditAnchor, SecurityAuditTrustedKey } from "./assurance.js";
import { parseSecurityAuditAnchorText } from "./checkpoint-file.js";
import {
  compareSecurityAuditCheckpoints,
  SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES,
  SECURITY_AUDIT_ANCHOR_FILE_MAX_CHECKPOINTS,
  type SecurityAuditAnchorFile,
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
 *
 * An anchor input is read **once, through one descriptor, in one pass**: what kind of file it is
 * and what it holds come from those same bytes. A caller that records evidence
 * (`pnpm audit:suspect-key`) asks for `digests`: each input's SHA-256 is then taken in that same
 * pass, and an export is read to its end for it, so the digest describes exactly what was parsed and
 * checked, and the path is never opened again. Without `digests`, as for the verifiers, an export is
 * read no further than its first link.
 */

export interface SuppliedAnchorProblem {
  readonly label: string;
  readonly code: string;
}

export interface SuppliedEvidence {
  readonly anchors: readonly SecurityAuditAnchor[];
  /**
   * Only with `digests`: the SHA-256, in hex, of every byte of each anchor input, read in the one pass
   * that parsed it, in `anchors`' order.
   */
  readonly anchorDigests?: readonly string[];
  readonly trustedKeys: readonly SecurityAuditTrustedKey[];
  readonly trustedFingerprints: readonly { readonly keyId: string; readonly label: string }[];
  readonly problems: readonly SuppliedAnchorProblem[];
}

/** The bytes judged to tell what kind of file an anchor input is: its first 4 KiB. */
const KIND_WINDOW_BYTES = 4_096;
const READ_CHUNK_BYTES = 65_536;

/**
 * The file's bytes, read in order through one descriptor, each chunk added to `hash` as it is read
 * and handed on in a buffer of its own. Nothing is read twice, and nothing is read but through here.
 */
async function* hashedChunks(handle: FileHandle, hash: Hash): AsyncGenerator<Uint8Array> {
  for (;;) {
    const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) {
      return;
    }
    const chunk = buffer.subarray(0, bytesRead);
    hash.update(chunk);
    yield chunk;
  }
}

/** The first non-blank line of `window`. Split on LF alone (#274), and decoded leniently: a character
 * cut at the window's edge, or anything else, is judged by the reader that then reads the whole file. */
function firstLine(window: Buffer): string | undefined {
  for (const line of window.toString("utf8").split("\n")) {
    if (line.trim() !== "") {
      return line;
    }
  }
  return undefined;
}

/** An export used as an anchor: its newest checkpoints and the keys it carries. */
async function exportAsAnchor(source: AsyncIterable<Uint8Array>): Promise<{
  installationId: string;
  checkpoints: SecurityAuditCheckpoint[];
  signingKeys: SecurityAuditSigningKeyPublic[];
}> {
  // Read as bytes and split on LF alone (#274): U+2028 and U+2029 never end a record.
  let installationId: string | undefined;
  const checkpoints: SecurityAuditCheckpoint[] = [];
  const signingKeys: SecurityAuditSigningKeyPublic[] = [];
  for await (const raw of readSecurityAuditExportLines(source)) {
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

type AnchorInput =
  | {
      readonly kind: "export" | "printed" | "anchor-file";
      readonly file: SecurityAuditAnchorFile;
      /** With `digest` only. */
      readonly sha256?: string;
    }
  | { readonly code: string };

/**
 * One anchor input, read in one pass (see above). An export's anchor is what precedes its first
 * link; with `digest`, the rest of it is still read, never decoded, for the digest. An anchor file or
 * printed lines must fit {@link SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES}.
 */
async function readAnchorInput(path: string, digest: boolean): Promise<AnchorInput> {
  let handle: FileHandle;
  try {
    // Never blocking: a named pipe or a device is refused below, never waited on.
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    return {
      code: (error as { code?: unknown }).code === "ELOOP" ? "symbolic-link" : "cannot-open",
    };
  }
  try {
    try {
      if (!(await handle.stat()).isFile()) {
        return { code: "cannot-open" };
      }
    } catch {
      return { code: "cannot-open" };
    }
    const hash = createHash("sha256");
    const chunks = hashedChunks(handle, hash);
    const window: Uint8Array[] = [];
    let windowBytes = 0;
    try {
      while (windowBytes < KIND_WINDOW_BYTES) {
        const next = await chunks.next();
        if (next.done) {
          break;
        }
        window.push(next.value);
        windowBytes += next.value.length;
      }
    } catch {
      return { code: "cannot-open" };
    }
    const head = firstLine(Buffer.concat(window).subarray(0, KIND_WINDOW_BYTES));
    if (head?.trimStart().startsWith('{"type":"header"')) {
      let exported: Awaited<ReturnType<typeof exportAsAnchor>>;
      try {
        // The reader closes what it reads from when it stops at the first link: it is given a view
        // that never closes `chunks`, which then reads the rest of the export for a digest.
        exported = await exportAsAnchor(
          (async function* () {
            yield* window;
            for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
              yield next.value;
            }
          })(),
        );
        if (digest) {
          for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
            // Hashed as it is read.
          }
        }
      } catch (error) {
        return { code: error instanceof SecurityAuditFormatError ? error.code : "cannot-read" };
      }
      return {
        kind: "export",
        file: {
          installationId: exported.installationId,
          // The keys an export names came from the database: an anchor never makes them trusted.
          signingKeys: [],
          checkpoints: exported.checkpoints,
        },
        ...(digest ? { sha256: hash.digest("hex") } : {}),
      };
    }
    const bytes = [...window];
    let total = windowBytes;
    try {
      while (total <= SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES) {
        const next = await chunks.next();
        if (next.done) {
          break;
        }
        bytes.push(next.value);
        total += next.value.length;
      }
    } catch {
      return { code: "cannot-read" };
    }
    if (total > SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES) {
      return { code: "too-large" };
    }
    const read = parseSecurityAuditAnchorText(Buffer.concat(bytes).toString("utf8"));
    if (read.status !== "ok") {
      return { code: read.status === "missing" ? "missing" : read.code };
    }
    return {
      kind: head?.trimStart().startsWith("{") ? "anchor-file" : "printed",
      file: read.file,
      ...(digest ? { sha256: hash.digest("hex") } : {}),
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

const fingerprintPattern = /^[0-9a-f]{64}$/u;

export async function loadSuppliedEvidence(input: {
  readonly anchorPaths?: readonly string[];
  readonly publicKeyPaths?: readonly string[];
  readonly fingerprints?: readonly string[];
  /** The host's audit directory: a supplied file inside it is the host's own, never off-host. */
  readonly auditDirectory?: string | undefined;
  /** Each anchor input's SHA-256 too, an export's to its end (`anchorDigests`). */
  readonly digests?: boolean;
}): Promise<SuppliedEvidence> {
  const anchors: SecurityAuditAnchor[] = [];
  const anchorDigests: string[] = [];
  const trustedKeys: SecurityAuditTrustedKey[] = [];
  const problems: SuppliedAnchorProblem[] = [];
  for (const path of input.anchorPaths ?? []) {
    const label = suppliedAnchorLabel(path);
    const read = await readAnchorInput(path, input.digests === true);
    if ("code" in read) {
      problems.push({ label, code: read.code });
      continue;
    }
    anchors.push({
      label,
      kind: suppliedAnchorKind(path, read.kind, input.auditDirectory),
      file: read.file,
    });
    if (read.sha256 !== undefined) {
      anchorDigests.push(read.sha256);
    }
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
    ...(input.digests === true ? { anchorDigests: Object.freeze(anchorDigests) } : {}),
    trustedKeys: Object.freeze(trustedKeys),
    trustedFingerprints: Object.freeze(trustedFingerprints),
    problems: Object.freeze(problems),
  });
}
