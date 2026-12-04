import { createHash, createPublicKey, type KeyObject, sign, verify } from "node:crypto";
import { canonicalJson } from "./canonical.js";

/**
 * The durable formats of ADR 0080 §6's checkpoints and anchors (Stage 2 implementation plan, task 12).
 * Like `./canonical.js`, every byte here is a published format: the standalone verifier, a reviewer's
 * own tooling, and later releases recompute exactly these bytes, so a change needs a new version
 * string, never an edit.
 *
 * This module is **pure** (it imports `node:crypto` and `./canonical.js` only) because the standalone
 * verifier (`../cli/audit-verify-export.js`) runs with no database, no environment, and no other
 * Ekklesia code.
 *
 * - **Signing key.** Ed25519. Its identity, `keyId`, is the lower-case hex SHA-256 of its 32-byte raw
 *   public key: the fingerprint an operator prints, compares, and keeps in the recovery kit.
 * - **The signed message.** `UTF-8(RFC 8785 JSON)` of
 *   `{format, installationId, seq, linkHash, at, keyId}`: ADR 0080 §6's tuple (`installationId`,
 *   `seq`, `linkHash`, `at`), plus the version tag and the signer's key identity, so a signature
 *   cannot be replayed into another installation, another format, or under another key. `seq` is
 *   decimal text, `linkHash` lower-case hex, `at` UTC at microsecond precision
 *   (`YYYY-MM-DDTHH:MM:SS.ffffffZ`), exactly as stored.
 * - **A checkpoint** is that tuple with its `keyId` and base64 `signature`, both null when no signing
 *   key was configured. An unsigned checkpoint proves nothing against anyone who can write where it
 *   is kept.
 * - **An anchor file** (the host's checkpoint file, a copy of it) is one JSON object:
 *   `{format, installationId, signingKeys: [{keyId, publicKey}], checkpoints: [...]}`, checkpoints in
 *   ascending `(seq, at)` order, at most 1 MiB.
 * - **A printed reference** is one line per checkpoint and one per key, for paper or a message:
 *   `ekklesia-audit-anchor-v1 <installationId> <seq> <linkHash> <at> <keyId|-> <signature|->` and
 *   `ekklesia-audit-key-v1 <keyId> <publicKey>`.
 */

export const SECURITY_AUDIT_CHECKPOINT_FORMAT = "ekklesia.security-audit.checkpoint.v1";
export const SECURITY_AUDIT_ANCHORS_FORMAT = "ekklesia.security-audit.anchors.v1";
export const SECURITY_AUDIT_PRINTED_ANCHOR = "ekklesia-audit-anchor-v1";
export const SECURITY_AUDIT_PRINTED_KEY = "ekklesia-audit-key-v1";

/** The most bytes an anchor file may have, and the most checkpoints and keys it may carry. */
export const SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES = 1_048_576;
export const SECURITY_AUDIT_ANCHOR_FILE_MAX_CHECKPOINTS = 512;
export const SECURITY_AUDIT_ANCHOR_FILE_MAX_KEYS = 16;

export interface SecurityAuditCheckpoint {
  /** Decimal text of the sealed sequence number, 1 or more. */
  readonly seq: string;
  /** Lower-case hex of the link hash at `seq`. */
  readonly linkHash: string;
  /** UTC, microsecond precision, `YYYY-MM-DDTHH:MM:SS.ffffffZ`. */
  readonly at: string;
  /** Lower-case hex fingerprint of the signing key, or null when unsigned. */
  readonly keyId: string | null;
  /** Base64 of the 64-byte Ed25519 signature, or null when unsigned. */
  readonly signature: string | null;
}

export interface SecurityAuditSigningKeyPublic {
  readonly keyId: string;
  /** Base64 of the 32-byte raw Ed25519 public key. */
  readonly publicKey: string;
}

export interface SecurityAuditAnchorFile {
  readonly installationId: string;
  readonly signingKeys: readonly SecurityAuditSigningKeyPublic[];
  readonly checkpoints: readonly SecurityAuditCheckpoint[];
}

/** Thrown for input that is not a well-formed checkpoint, key, or anchor. Never carries the input. */
export class SecurityAuditFormatError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`The audit evidence is malformed (${code}).`);
    this.name = "SecurityAuditFormatError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const hex64 = /^[0-9a-f]{64}$/u;
const seqPattern = /^[1-9][0-9]{0,18}$/u;
const atPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/u;
const maximumSeq = 0x7fff_ffff_ffff_ffffn;

export function isSecurityAuditInstallationId(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

function base64Bytes(value: unknown, length: number): Buffer | undefined {
  if (typeof value !== "string" || !base64Pattern.test(value)) {
    return undefined;
  }
  const bytes = Buffer.from(value, "base64");
  return bytes.length === length && bytes.toString("base64") === value ? bytes : undefined;
}

/** The fingerprint of a raw 32-byte Ed25519 public key. */
export function securityAuditSigningKeyId(rawPublicKey: Buffer): string {
  if (rawPublicKey.length !== 32) {
    throw new SecurityAuditFormatError("key-invalid");
  }
  return createHash("sha256").update(rawPublicKey).digest("hex");
}

/** A raw 32-byte Ed25519 public key as a `KeyObject`. */
export function securityAuditPublicKeyObject(rawPublicKey: Buffer): KeyObject {
  if (rawPublicKey.length !== 32) {
    throw new SecurityAuditFormatError("key-invalid");
  }
  try {
    return createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: rawPublicKey.toString("base64url") },
      format: "jwk",
    });
  } catch {
    throw new SecurityAuditFormatError("key-invalid");
  }
}

/** The raw 32 bytes of an Ed25519 public `KeyObject`. */
export function securityAuditRawPublicKey(key: KeyObject): Buffer {
  if (key.asymmetricKeyType !== "ed25519") {
    throw new SecurityAuditFormatError("key-invalid");
  }
  const jwk = key.export({ format: "jwk" }) as { x?: unknown };
  const raw = typeof jwk.x === "string" ? Buffer.from(jwk.x, "base64url") : Buffer.alloc(0);
  if (raw.length !== 32) {
    throw new SecurityAuditFormatError("key-invalid");
  }
  return raw;
}

/** Parses `{keyId, publicKey}` and checks that the fingerprint is the key's own. */
export function parseSecurityAuditSigningKey(value: unknown): SecurityAuditSigningKeyPublic {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SecurityAuditFormatError("key-invalid");
  }
  const entry = value as Record<string, unknown>;
  if (Object.keys(entry).some((key) => key !== "keyId" && key !== "publicKey")) {
    throw new SecurityAuditFormatError("key-invalid");
  }
  const raw = base64Bytes(entry.publicKey, 32);
  if (raw === undefined || typeof entry.keyId !== "string" || !hex64.test(entry.keyId)) {
    throw new SecurityAuditFormatError("key-invalid");
  }
  if (securityAuditSigningKeyId(raw) !== entry.keyId) {
    throw new SecurityAuditFormatError("key-fingerprint-mismatch");
  }
  securityAuditPublicKeyObject(raw);
  return Object.freeze({ keyId: entry.keyId, publicKey: entry.publicKey as string });
}

/** `Date` → the stored form, microsecond precision (a `Date` has milliseconds, padded with zeros). */
export function formatSecurityAuditCheckpointTime(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 23)}000Z`;
}

/** Validates one checkpoint's shape, never its signature. */
export function parseSecurityAuditCheckpoint(value: unknown): SecurityAuditCheckpoint {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SecurityAuditFormatError("checkpoint-invalid");
  }
  const entry = value as Record<string, unknown>;
  const allowed = new Set(["seq", "linkHash", "at", "keyId", "signature"]);
  if (Object.keys(entry).some((key) => !allowed.has(key))) {
    throw new SecurityAuditFormatError("checkpoint-invalid");
  }
  const { seq, linkHash, at } = entry;
  const keyId = entry.keyId ?? null;
  const signature = entry.signature ?? null;
  if (
    typeof seq !== "string" ||
    !seqPattern.test(seq) ||
    BigInt(seq) > maximumSeq ||
    typeof linkHash !== "string" ||
    !hex64.test(linkHash) ||
    typeof at !== "string" ||
    !atPattern.test(at) ||
    Number.isNaN(Date.parse(at))
  ) {
    throw new SecurityAuditFormatError("checkpoint-invalid");
  }
  if (keyId === null && signature === null) {
    return Object.freeze({ seq, linkHash, at, keyId: null, signature: null });
  }
  if (typeof keyId !== "string" || !hex64.test(keyId) || base64Bytes(signature, 64) === undefined) {
    throw new SecurityAuditFormatError("checkpoint-invalid");
  }
  return Object.freeze({ seq, linkHash, at, keyId, signature: signature as string });
}

/** The exact bytes signed for a checkpoint. */
export function securityAuditCheckpointMessage(
  installationId: string,
  checkpoint: Pick<SecurityAuditCheckpoint, "seq" | "linkHash" | "at"> & { readonly keyId: string },
): Buffer {
  if (!isSecurityAuditInstallationId(installationId)) {
    throw new SecurityAuditFormatError("installation-invalid");
  }
  return Buffer.from(
    canonicalJson({
      format: SECURITY_AUDIT_CHECKPOINT_FORMAT,
      installationId,
      seq: checkpoint.seq,
      linkHash: checkpoint.linkHash,
      at: checkpoint.at,
      keyId: checkpoint.keyId,
    }),
    "utf8",
  );
}

/** Signs a checkpoint with an Ed25519 private key whose fingerprint is `keyId`. */
export function signSecurityAuditCheckpoint(
  installationId: string,
  checkpoint: Pick<SecurityAuditCheckpoint, "seq" | "linkHash" | "at">,
  key: { readonly privateKey: KeyObject; readonly keyId: string },
): SecurityAuditCheckpoint {
  const message = securityAuditCheckpointMessage(installationId, {
    ...checkpoint,
    keyId: key.keyId,
  });
  const signature = sign(null, message, key.privateKey).toString("base64");
  return parseSecurityAuditCheckpoint({ ...checkpoint, keyId: key.keyId, signature });
}

/**
 * Whether a signed checkpoint's signature is valid under `rawPublicKey`, whose fingerprint must be
 * the checkpoint's `keyId`. False for an unsigned checkpoint.
 */
export function verifySecurityAuditCheckpointSignature(
  installationId: string,
  checkpoint: SecurityAuditCheckpoint,
  rawPublicKey: Buffer,
): boolean {
  if (checkpoint.keyId === null || checkpoint.signature === null) {
    return false;
  }
  if (securityAuditSigningKeyId(rawPublicKey) !== checkpoint.keyId) {
    return false;
  }
  try {
    return verify(
      null,
      securityAuditCheckpointMessage(installationId, { ...checkpoint, keyId: checkpoint.keyId }),
      securityAuditPublicKeyObject(rawPublicKey),
      Buffer.from(checkpoint.signature, "base64"),
    );
  } catch {
    return false;
  }
}

/** Orders checkpoints by sequence number, then time. */
export function compareSecurityAuditCheckpoints(
  left: SecurityAuditCheckpoint,
  right: SecurityAuditCheckpoint,
): number {
  const a = BigInt(left.seq);
  const b = BigInt(right.seq);
  if (a !== b) {
    return a < b ? -1 : 1;
  }
  return left.at < right.at ? -1 : left.at > right.at ? 1 : 0;
}

/** Parses an anchor file's text. Strict: unknown fields, wrong types, and excess size are refused. */
export function parseSecurityAuditAnchorFile(text: string): SecurityAuditAnchorFile {
  if (Buffer.byteLength(text, "utf8") > SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES) {
    throw new SecurityAuditFormatError("anchor-file-too-large");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SecurityAuditFormatError("anchor-file-invalid");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SecurityAuditFormatError("anchor-file-invalid");
  }
  const file = value as Record<string, unknown>;
  const allowed = new Set(["format", "installationId", "signingKeys", "checkpoints"]);
  if (Object.keys(file).some((key) => !allowed.has(key))) {
    throw new SecurityAuditFormatError("anchor-file-invalid");
  }
  if (file.format !== SECURITY_AUDIT_ANCHORS_FORMAT) {
    throw new SecurityAuditFormatError("anchor-file-format");
  }
  if (!isSecurityAuditInstallationId(file.installationId)) {
    throw new SecurityAuditFormatError("anchor-file-invalid");
  }
  if (
    !Array.isArray(file.signingKeys) ||
    file.signingKeys.length > SECURITY_AUDIT_ANCHOR_FILE_MAX_KEYS ||
    !Array.isArray(file.checkpoints) ||
    file.checkpoints.length > SECURITY_AUDIT_ANCHOR_FILE_MAX_CHECKPOINTS
  ) {
    throw new SecurityAuditFormatError("anchor-file-invalid");
  }
  const signingKeys = file.signingKeys.map(parseSecurityAuditSigningKey);
  const checkpoints = file.checkpoints.map(parseSecurityAuditCheckpoint);
  for (let index = 1; index < checkpoints.length; index += 1) {
    const previous = checkpoints[index - 1];
    const current = checkpoints[index];
    if (
      previous === undefined ||
      current === undefined ||
      compareSecurityAuditCheckpoints(previous, current) >= 0
    ) {
      throw new SecurityAuditFormatError("anchor-file-order");
    }
  }
  return Object.freeze({
    installationId: file.installationId,
    signingKeys: Object.freeze(signingKeys),
    checkpoints: Object.freeze(checkpoints),
  });
}

/** Serializes an anchor file: canonical JSON, one trailing newline. */
export function serializeSecurityAuditAnchorFile(file: SecurityAuditAnchorFile): string {
  const checkpoints = [...file.checkpoints].sort(compareSecurityAuditCheckpoints);
  const text = `${canonicalJson({
    format: SECURITY_AUDIT_ANCHORS_FORMAT,
    installationId: file.installationId,
    signingKeys: file.signingKeys.map((key) => ({ keyId: key.keyId, publicKey: key.publicKey })),
    checkpoints: checkpoints.map((checkpoint) => ({
      seq: checkpoint.seq,
      linkHash: checkpoint.linkHash,
      at: checkpoint.at,
      keyId: checkpoint.keyId,
      signature: checkpoint.signature,
    })),
  })}\n`;
  // Re-parse: what is written must be what a reader accepts.
  parseSecurityAuditAnchorFile(text);
  return text;
}

/** One printed reference line for a checkpoint. */
export function formatSecurityAuditPrintedAnchor(
  installationId: string,
  checkpoint: SecurityAuditCheckpoint,
): string {
  return [
    SECURITY_AUDIT_PRINTED_ANCHOR,
    installationId,
    checkpoint.seq,
    checkpoint.linkHash,
    checkpoint.at,
    checkpoint.keyId ?? "-",
    checkpoint.signature ?? "-",
  ].join(" ");
}

/** One printed line for a signing key. */
export function formatSecurityAuditPrintedKey(key: SecurityAuditSigningKeyPublic): string {
  return [SECURITY_AUDIT_PRINTED_KEY, key.keyId, key.publicKey].join(" ");
}

/**
 * Parses printed reference lines (typed in from paper, a digest, or a message). Blank lines and lines
 * starting with `#` are ignored; any other line must be a reference or a key. Every reference must
 * name the same installation.
 */
export function parseSecurityAuditPrintedAnchors(text: string): SecurityAuditAnchorFile {
  if (Buffer.byteLength(text, "utf8") > SECURITY_AUDIT_ANCHOR_FILE_MAX_BYTES) {
    throw new SecurityAuditFormatError("anchor-file-too-large");
  }
  let installationId: string | undefined;
  const signingKeys: SecurityAuditSigningKeyPublic[] = [];
  const checkpoints: SecurityAuditCheckpoint[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const parts = line.split(/\s+/u);
    if (parts[0] === SECURITY_AUDIT_PRINTED_KEY && parts.length === 3) {
      signingKeys.push(parseSecurityAuditSigningKey({ keyId: parts[1], publicKey: parts[2] }));
      continue;
    }
    if (parts[0] !== SECURITY_AUDIT_PRINTED_ANCHOR || parts.length !== 7) {
      throw new SecurityAuditFormatError("printed-anchor-invalid");
    }
    const [, installation, seq, linkHash, at, keyId, signature] = parts;
    if (!isSecurityAuditInstallationId(installation)) {
      throw new SecurityAuditFormatError("printed-anchor-invalid");
    }
    if (installationId !== undefined && installationId !== installation) {
      throw new SecurityAuditFormatError("printed-anchor-installations");
    }
    installationId = installation;
    checkpoints.push(
      parseSecurityAuditCheckpoint({
        seq,
        linkHash,
        at,
        keyId: keyId === "-" ? null : keyId,
        signature: signature === "-" ? null : signature,
      }),
    );
  }
  if (
    installationId === undefined ||
    checkpoints.length > SECURITY_AUDIT_ANCHOR_FILE_MAX_CHECKPOINTS ||
    signingKeys.length > SECURITY_AUDIT_ANCHOR_FILE_MAX_KEYS
  ) {
    throw new SecurityAuditFormatError("printed-anchor-invalid");
  }
  checkpoints.sort(compareSecurityAuditCheckpoints);
  return Object.freeze({
    installationId,
    signingKeys: Object.freeze(signingKeys),
    checkpoints: Object.freeze(checkpoints),
  });
}
