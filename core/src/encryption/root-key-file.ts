import { createHash, timingSafeEqual } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { boundData, ENCRYPTION_KEY_BYTES, strictBase64url } from "./cipher.js";
import type { EncryptionUnavailableReason } from "./errors.js";
import { EncryptionProviderError } from "./provider.js";

/**
 * The local provider's root key file (ADR 0081 §4): `root-<version>.key` in the directory
 * `EKKLESIA_ENCRYPTION_KEY_DIR` names, outside PostgreSQL's data and outside the database's backups.
 * This module reads and checks it; only `root-key.ts`, the host command's, writes one.
 *
 * **Refused conditions.** The directory must be a real directory, and the file a regular file opened
 * without following a symbolic link; each must belong to the user this process runs as, with no
 * permission for anyone else. The file's checksum tells a damaged file from another key. Anything
 * else is refused with a fixed code: never a path, never content.
 */
export const ENCRYPTION_KEY_DIRECTORY_ENV = "EKKLESIA_ENCRYPTION_KEY_DIR";
export const ROOT_KEY_FILE_MAX_BYTES = 1_024;
export const ROOT_KEY_FILE_MODE = 0o600;
export const ROOT_KEY_MAX_VERSION = 9_999;

export type EncryptionKeyFileErrorCode =
  | "ENCRYPTION_KEY_DIRECTORY_INVALID"
  | "ENCRYPTION_KEY_DIRECTORY_MISSING"
  | "ENCRYPTION_KEY_DIRECTORY_UNSAFE"
  | "ENCRYPTION_LEDGER_CHANGED"
  | "ENCRYPTION_LEDGER_UNREADABLE"
  | "ENCRYPTION_LEDGER_UNSAFE"
  | "ENCRYPTION_LEDGER_UNWRITABLE"
  | "ENCRYPTION_ROOT_KEY_MISSING"
  | "ENCRYPTION_ROOT_KEY_UNSAFE"
  | "ENCRYPTION_ROOT_KEY_DAMAGED"
  | "ENCRYPTION_ROOT_KEY_UNWRITABLE";

const messages: Readonly<Record<EncryptionKeyFileErrorCode, string>> = Object.freeze({
  ENCRYPTION_KEY_DIRECTORY_INVALID: `${ENCRYPTION_KEY_DIRECTORY_ENV} must be an absolute, normalized path with no trailing slash.`,
  ENCRYPTION_KEY_DIRECTORY_MISSING:
    "The encryption key directory does not exist or cannot be opened.",
  ENCRYPTION_KEY_DIRECTORY_UNSAFE:
    "The encryption key directory must be a directory owned by the user this process runs as, mode 700.",
  ENCRYPTION_LEDGER_CHANGED:
    "The destroyed-key ledger is not what was verified a moment ago, so nothing was written to it.",
  ENCRYPTION_LEDGER_UNREADABLE: "The destroyed-key ledger cannot be read.",
  ENCRYPTION_LEDGER_UNSAFE:
    "The destroyed-key ledger must be a regular file owned by the user this process runs as, mode 600.",
  ENCRYPTION_LEDGER_UNWRITABLE: "The destroyed-key ledger could not be written.",
  ENCRYPTION_ROOT_KEY_DAMAGED: "The root key file is damaged, or is not a root key.",
  ENCRYPTION_ROOT_KEY_MISSING: "The root key file does not exist or cannot be opened.",
  ENCRYPTION_ROOT_KEY_UNSAFE:
    "The root key must be a regular file owned by the user this process runs as, mode 600 or 400.",
  ENCRYPTION_ROOT_KEY_UNWRITABLE: "The root key file could not be written.",
});

export class EncryptionKeyFileError extends EncryptionProviderError {
  readonly code: EncryptionKeyFileErrorCode;
  readonly unavailable: EncryptionUnavailableReason;

  constructor(code: EncryptionKeyFileErrorCode) {
    super(messages[code]);
    this.name = "EncryptionKeyFileError";
    this.code = code;
    this.unavailable =
      code === "ENCRYPTION_ROOT_KEY_MISSING" ? "root-missing" : "provider-unavailable";
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export function isEncryptionKeyFileError(error: unknown): error is EncryptionKeyFileError {
  return error instanceof EncryptionKeyFileError;
}

/** `EKKLESIA_ENCRYPTION_KEY_DIR`, checked: an absolute, already normalized path. Refused rather than
 * repaired, so the directory read is exactly the one the deployment named. */
export function parseEncryptionKeyDirectory(value: string): string {
  if (
    value.length < 2 ||
    value.length > 4_096 ||
    !path.isAbsolute(value) ||
    path.normalize(value) !== value ||
    value.endsWith("/") ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new EncryptionKeyFileError("ENCRYPTION_KEY_DIRECTORY_INVALID");
  }
  return value;
}

export function rootKeyFileName(version: number): string {
  return `root-${version}.key`;
}

/** SHA-256 of the root key under a label of its own, in hex. The key is 256 random bits, so its
 * fingerprint says nothing about it. */
export function rootKeyFingerprint(key: Uint8Array): string {
  return createHash("sha256")
    .update(boundData("ekklesia:root-key-fingerprint:v1", []))
    .update(key)
    .digest("hex");
}

/** Catches a cut or mistyped file, and says so, instead of reporting another installation's key. */
function checksumOf(version: number, key: Uint8Array): string {
  return createHash("sha256")
    .update(boundData("ekklesia:root-key-checksum:v1", [String(version)]))
    .update(key)
    .digest("hex")
    .slice(0, 16);
}

const HEADER = "ekklesia-root-key 1";

/** The file's whole content: four lines, so that what is in it can be read, and copied, by a person. */
export function formatRootKeyFile(version: number, key: Uint8Array): string {
  return [
    HEADER,
    `version: ${version}`,
    `key: ${Buffer.from(key).toString("base64url")}`,
    `checksum: ${checksumOf(version, key)}`,
    "",
  ].join("\n");
}

function parseRootKeyFile(content: string, version: number): Buffer {
  const match =
    /^ekklesia-root-key 1\nversion: ([1-9][0-9]{0,3})\nkey: ([A-Za-z0-9_-]{43})\nchecksum: ([0-9a-f]{16})\n?$/u.exec(
      content,
    );
  const key = match?.[2] === undefined ? undefined : strictBase64url(match[2]);
  if (
    match === null ||
    key === undefined ||
    key.length !== ENCRYPTION_KEY_BYTES ||
    Number(match[1]) !== version ||
    !timingSafeEqual(Buffer.from(match[3] as string), Buffer.from(checksumOf(version, key)))
  ) {
    key?.fill(0);
    throw new EncryptionKeyFileError("ENCRYPTION_ROOT_KEY_DAMAGED");
  }
  return key;
}

/** Whether a file or directory belongs to this process's user, and to nobody else. */
export function isPrivate(stat: { readonly mode: number; readonly uid: number }): boolean {
  const uid = process.getuid?.();
  return (stat.mode & 0o077) === 0 && (uid === undefined || stat.uid === uid);
}

/** Makes a new name in the directory last: without this, a power failure can undo it. */
export async function syncDirectory(directory: string): Promise<void> {
  const handle = await fs.open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  await handle.sync().finally(() => handle.close());
}

/** Checks the directory itself. It is opened without following a link in its last part. */
export async function assertEncryptionKeyDirectory(directory: string): Promise<void> {
  let stat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stat = await fs.lstat(directory);
  } catch {
    throw new EncryptionKeyFileError("ENCRYPTION_KEY_DIRECTORY_MISSING");
  }
  if (!stat.isDirectory() || !isPrivate(stat)) {
    throw new EncryptionKeyFileError("ENCRYPTION_KEY_DIRECTORY_UNSAFE");
  }
}

/** The root key versions the directory holds a file for, oldest first. Other entries are ignored. */
export async function rootKeyVersions(directory: string): Promise<readonly number[]> {
  await assertEncryptionKeyDirectory(directory);
  let names: readonly string[];
  try {
    names = await fs.readdir(directory);
  } catch {
    throw new EncryptionKeyFileError("ENCRYPTION_KEY_DIRECTORY_MISSING");
  }
  return names
    .map((name) => /^root-([1-9][0-9]{0,3})\.key$/u.exec(name)?.[1])
    .filter((version) => version !== undefined)
    .map(Number)
    .sort((a, b) => a - b);
}

/** Reads and checks one root key. The caller fills the bytes with zeros. */
export async function readRootKeyFile(directory: string, version: number): Promise<Buffer> {
  await assertEncryptionKeyDirectory(directory);
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(
      path.join(directory, rootKeyFileName(version)),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    // ELOOP: the file is a symbolic link, which O_NOFOLLOW refuses.
    throw new EncryptionKeyFileError(
      (error as { code?: unknown }).code === "ELOOP"
        ? "ENCRYPTION_ROOT_KEY_UNSAFE"
        : "ENCRYPTION_ROOT_KEY_MISSING",
    );
  }
  const buffer = Buffer.alloc(ROOT_KEY_FILE_MAX_BYTES + 1);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !isPrivate(stat)) {
      throw new EncryptionKeyFileError("ENCRYPTION_ROOT_KEY_UNSAFE");
    }
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > ROOT_KEY_FILE_MAX_BYTES) {
      throw new EncryptionKeyFileError("ENCRYPTION_ROOT_KEY_DAMAGED");
    }
    return parseRootKeyFile(buffer.toString("latin1", 0, bytesRead), version);
  } catch (error) {
    throw error instanceof EncryptionKeyFileError
      ? error
      : new EncryptionKeyFileError("ENCRYPTION_ROOT_KEY_MISSING");
  } finally {
    buffer.fill(0);
    await handle.close().catch(() => undefined);
  }
}
