import { randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { join } from "node:path";
import {
  compareSecurityAuditCheckpoints,
  isSecurityAuditInstallationId,
  parseSecurityAuditCheckpoint,
  type SecurityAuditCheckpoint,
  SecurityAuditFormatError,
} from "./checkpoint-format.js";

/**
 * The suspect-key marker (ADR 0080 A8's necessary part, as ADR 0102 §15 and decision C2 decide it;
 * slice S12-2): `suspect-keys.json` in the audit data directory (`EKKLESIA_AUDIT_DIR`), which only the
 * audit service writes. Each entry records a signing key's suspected exposure from a time *T*, and the
 * checkpoints of that key that independently retained evidence held: a backup share snapshot taken
 * before *T*, the offsite copy's version from before *T*, a printed reference, or an export a reviewer
 * kept.
 *
 * `pnpm audit:verify` and Doctor apply it: a checkpoint signed by a suspect key is relied on only when
 * the marker holds that exact checkpoint, every field equal. Its own timestamp never decides, since
 * whoever holds the key can sign any time. Any other checkpoint the key signed proves nothing.
 *
 * The marker is the record that counts. `audit.signing-key.suspect`, which the same command appends
 * to the audit, only says it was made: a row in the database alone is ignored, since anyone holding
 * the database role could write one.
 *
 * The file is read through one descriptor opened without following a symbolic link, must be a
 * regular file of at most 4 MiB, and must parse strictly. It is replaced atomically.
 */

export const SECURITY_AUDIT_SUSPECT_KEYS_FILE = "suspect-keys.json";
export const SECURITY_AUDIT_SUSPECT_KEYS_FORMAT = "ekklesia.security-audit.suspect-keys.v1";
export const SECURITY_AUDIT_SUSPECT_KEYS_MAX_BYTES = 4_194_304;
/** The most keys one marker file names, evidence files one key's entry names, and checkpoints of
 * one key it holds. */
export const SECURITY_AUDIT_SUSPECT_KEYS_MAX_KEYS = 16;
export const SECURITY_AUDIT_SUSPECT_KEY_MAX_EVIDENCE = 16;
export const SECURITY_AUDIT_SUSPECT_KEY_MAX_HELD = 8_192;

export interface SecurityAuditSuspectKeyEvidence {
  /** A sanitized label: the evidence file's base name, never a path. */
  readonly label: string;
  /** Lower-case hex SHA-256 of the evidence file as it was read. */
  readonly sha256: string;
  /** How many of the suspect key's checkpoints the file held. */
  readonly checkpoints: number;
}

export interface SecurityAuditSuspectKey {
  readonly keyId: string;
  /** *T*, at microsecond precision in UTC, as a checkpoint's time is written. */
  readonly from: string;
  /** The `audit.signing-key.suspect` record made with it. */
  readonly recordId: string;
  readonly markedAt: string;
  readonly evidence: readonly SecurityAuditSuspectKeyEvidence[];
  /** The key's checkpoints the evidence held, each signature checked when the marker was made, in
   * ascending order. Only these are relied on. */
  readonly held: readonly SecurityAuditCheckpoint[];
}

export interface SecurityAuditSuspectKeysFile {
  readonly installationId: string;
  readonly keys: readonly SecurityAuditSuspectKey[];
}

export type SecurityAuditSuspectKeysRead =
  | { readonly status: "not-configured" }
  | { readonly status: "missing" }
  | { readonly status: "unreadable"; readonly code: string }
  | { readonly status: "ok"; readonly file: SecurityAuditSuspectKeysFile };

const hex64 = /^[0-9a-f]{64}$/u;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;
const labelPattern = /^[A-Za-z0-9._?/-]{1,120}$/u;

function exact(value: unknown, fields: readonly string[], code: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SecurityAuditFormatError(code);
  }
  const entry = value as Record<string, unknown>;
  const keys = Object.keys(entry);
  if (keys.length !== fields.length || keys.some((key) => !fields.includes(key))) {
    throw new SecurityAuditFormatError(code);
  }
  return entry;
}

function time(value: unknown, code: string): string {
  if (typeof value !== "string" || !timePattern.test(value) || Number.isNaN(Date.parse(value))) {
    throw new SecurityAuditFormatError(code);
  }
  return value;
}

/** The identity of a checkpoint, every field of it, as the marker compares them. */
export function securityAuditCheckpointIdentity(checkpoint: SecurityAuditCheckpoint): string {
  return [
    checkpoint.seq,
    checkpoint.linkHash,
    checkpoint.at,
    checkpoint.keyId ?? "-",
    checkpoint.signature ?? "-",
  ].join(" ");
}

function parseEntry(value: unknown): SecurityAuditSuspectKey {
  const entry = exact(
    value,
    ["keyId", "from", "recordId", "markedAt", "evidence", "held"],
    "suspect-key-invalid",
  );
  const { keyId, recordId, evidence, held } = entry;
  if (
    typeof keyId !== "string" ||
    !hex64.test(keyId) ||
    typeof recordId !== "string" ||
    !uuidPattern.test(recordId) ||
    !Array.isArray(evidence) ||
    evidence.length > SECURITY_AUDIT_SUSPECT_KEY_MAX_EVIDENCE ||
    !Array.isArray(held) ||
    held.length > SECURITY_AUDIT_SUSPECT_KEY_MAX_HELD
  ) {
    throw new SecurityAuditFormatError("suspect-key-invalid");
  }
  const parsedEvidence = evidence.map((item) => {
    const file = exact(item, ["label", "sha256", "checkpoints"], "suspect-key-evidence-invalid");
    if (
      typeof file.label !== "string" ||
      !labelPattern.test(file.label) ||
      typeof file.sha256 !== "string" ||
      !hex64.test(file.sha256) ||
      typeof file.checkpoints !== "number" ||
      !Number.isSafeInteger(file.checkpoints) ||
      file.checkpoints < 0
    ) {
      throw new SecurityAuditFormatError("suspect-key-evidence-invalid");
    }
    return Object.freeze({ label: file.label, sha256: file.sha256, checkpoints: file.checkpoints });
  });
  const parsedHeld = held.map(parseSecurityAuditCheckpoint);
  // Every checkpoint held is the suspect key's own, once, in ascending order.
  const seen = new Set<string>();
  for (const [index, checkpoint] of parsedHeld.entries()) {
    const previous = parsedHeld[index - 1];
    const identity = securityAuditCheckpointIdentity(checkpoint);
    if (
      checkpoint.keyId !== keyId ||
      seen.has(identity) ||
      (previous !== undefined && compareSecurityAuditCheckpoints(previous, checkpoint) > 0)
    ) {
      throw new SecurityAuditFormatError("suspect-key-held-invalid");
    }
    seen.add(identity);
  }
  return Object.freeze({
    keyId,
    from: time(entry.from, "suspect-key-invalid"),
    recordId,
    markedAt: time(entry.markedAt, "suspect-key-invalid"),
    evidence: Object.freeze(parsedEvidence),
    held: Object.freeze(parsedHeld),
  });
}

/** Parses the marker's text. Strict: unknown fields, wrong types, duplicates, and excess are refused. */
export function parseSecurityAuditSuspectKeysFile(text: string): SecurityAuditSuspectKeysFile {
  if (Buffer.byteLength(text, "utf8") > SECURITY_AUDIT_SUSPECT_KEYS_MAX_BYTES) {
    throw new SecurityAuditFormatError("too-large");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SecurityAuditFormatError("malformed");
  }
  const file = exact(value, ["format", "installationId", "keys"], "suspect-keys-invalid");
  if (
    file.format !== SECURITY_AUDIT_SUSPECT_KEYS_FORMAT ||
    !isSecurityAuditInstallationId(file.installationId) ||
    !Array.isArray(file.keys) ||
    file.keys.length > SECURITY_AUDIT_SUSPECT_KEYS_MAX_KEYS
  ) {
    throw new SecurityAuditFormatError("suspect-keys-invalid");
  }
  const keys = file.keys.map(parseEntry);
  if (new Set(keys.map((key) => key.keyId)).size !== keys.length) {
    throw new SecurityAuditFormatError("suspect-keys-invalid");
  }
  return Object.freeze({
    installationId: file.installationId as string,
    keys: Object.freeze(keys),
  });
}

export function serializeSecurityAuditSuspectKeysFile(file: SecurityAuditSuspectKeysFile): string {
  const text = `${JSON.stringify(
    {
      format: SECURITY_AUDIT_SUSPECT_KEYS_FORMAT,
      installationId: file.installationId,
      keys: file.keys.map((key) => ({
        keyId: key.keyId,
        from: key.from,
        recordId: key.recordId,
        markedAt: key.markedAt,
        evidence: key.evidence.map((item) => ({
          label: item.label,
          sha256: item.sha256,
          checkpoints: item.checkpoints,
        })),
        held: key.held.map((checkpoint) => ({
          seq: checkpoint.seq,
          linkHash: checkpoint.linkHash,
          at: checkpoint.at,
          keyId: checkpoint.keyId,
          signature: checkpoint.signature,
        })),
      })),
    },
    null,
    2,
  )}\n`;
  // What is written must read back: a marker that would not parse would be no marker.
  parseSecurityAuditSuspectKeysFile(text);
  return text;
}

/** Reads the marker from the audit directory. Never throws for the file's content or condition. */
export async function readSecurityAuditSuspectKeys(
  directory: string | undefined,
): Promise<SecurityAuditSuspectKeysRead> {
  if (directory === undefined) {
    return Object.freeze({ status: "not-configured" });
  }
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(
      join(directory, SECURITY_AUDIT_SUSPECT_KEYS_FILE),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") {
      return Object.freeze({ status: "missing" });
    }
    return Object.freeze({
      status: "unreadable",
      code: code === "ELOOP" ? "symbolic-link" : "cannot-open",
    });
  }
  let text: string;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return Object.freeze({ status: "unreadable", code: "not-a-file" });
    }
    if (stat.size > SECURITY_AUDIT_SUSPECT_KEYS_MAX_BYTES) {
      return Object.freeze({ status: "unreadable", code: "too-large" });
    }
    const buffer = Buffer.alloc(SECURITY_AUDIT_SUSPECT_KEYS_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > SECURITY_AUDIT_SUSPECT_KEYS_MAX_BYTES) {
      return Object.freeze({ status: "unreadable", code: "too-large" });
    }
    text = buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return Object.freeze({ status: "unreadable", code: "cannot-read" });
  } finally {
    await handle.close().catch(() => undefined);
  }
  try {
    return Object.freeze({ status: "ok", file: parseSecurityAuditSuspectKeysFile(text) });
  } catch (error) {
    return Object.freeze({
      status: "unreadable",
      code: error instanceof SecurityAuditFormatError ? error.code : "malformed",
    });
  }
}

/** Replaces the marker atomically: written beside it, synced, renamed over it, the directory synced. */
export async function writeSecurityAuditSuspectKeys(
  directory: string,
  file: SecurityAuditSuspectKeysFile,
): Promise<void> {
  const text = serializeSecurityAuditSuspectKeysFile(file);
  const temporary = join(
    directory,
    `.${SECURITY_AUDIT_SUSPECT_KEYS_FILE}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  const handle = await fs.open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    await fs.rename(temporary, join(directory, SECURITY_AUDIT_SUSPECT_KEYS_FILE));
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
  const directoryHandle = await fs.open(directory, constants.O_RDONLY);
  try {
    await directoryHandle.sync();
  } finally {
    await directoryHandle.close().catch(() => undefined);
  }
}
