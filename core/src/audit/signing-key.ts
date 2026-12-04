import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { dirname } from "node:path";
import {
  SecurityAuditFormatError,
  securityAuditRawPublicKey,
  securityAuditSigningKeyId,
} from "./checkpoint-format.js";

/**
 * The checkpoint signing key's host file (ADR 0080 §6; ADR 0081 §9; ADR 0084 §6; #197).
 *
 * **Custody.** The private key lives in one host file, PKCS#8 PEM, mounted read-only into the audit
 * worker and nowhere else. It is never written to PostgreSQL, the repository, a migration, an audit
 * record, a log line, an export, or a checkpoint; only its public key and fingerprint leave this
 * module. The API process never imports this module (a test checks), so no in-process module can
 * read the key through Ekklesia's own code.
 *
 * **Refused file conditions.** A key is loaded only from a regular file, opened without following a
 * symbolic link, owned by the user the worker runs as, readable and writable by that user alone
 * (no group or other permission bits), and at most 8 KiB. Anything else is refused with a fixed
 * code, never the path or the content.
 *
 * Rotation, escrow, compromise response, and the recovery kit's copy are later work (ADR 0081 §9,
 * A8; Stage 2.5). This module only creates one key, loads it, and loads a public key.
 */

export type SecurityAuditSigningKeyErrorCode =
  | "AUDIT_SIGNING_KEY_MISSING"
  | "AUDIT_SIGNING_KEY_NOT_A_FILE"
  | "AUDIT_SIGNING_KEY_UNSAFE_PERMISSIONS"
  | "AUDIT_SIGNING_KEY_WRONG_OWNER"
  | "AUDIT_SIGNING_KEY_TOO_LARGE"
  | "AUDIT_SIGNING_KEY_INVALID"
  | "AUDIT_SIGNING_KEY_EXISTS"
  | "AUDIT_SIGNING_KEY_UNWRITABLE"
  | "AUDIT_PUBLIC_KEY_MISSING"
  | "AUDIT_PUBLIC_KEY_INVALID";

const messages: Readonly<Record<SecurityAuditSigningKeyErrorCode, string>> = Object.freeze({
  AUDIT_SIGNING_KEY_MISSING: "The audit signing key file does not exist or cannot be opened.",
  AUDIT_SIGNING_KEY_NOT_A_FILE:
    "The audit signing key is not a regular file (a symbolic link, directory, or device is refused).",
  AUDIT_SIGNING_KEY_UNSAFE_PERMISSIONS:
    "The audit signing key file is readable or writable by others; it must be mode 600 or 400.",
  AUDIT_SIGNING_KEY_WRONG_OWNER:
    "The audit signing key file is not owned by the user this process runs as.",
  AUDIT_SIGNING_KEY_TOO_LARGE: "The audit signing key file is too large to be a signing key.",
  AUDIT_SIGNING_KEY_INVALID: "The audit signing key file does not hold an Ed25519 private key.",
  AUDIT_SIGNING_KEY_EXISTS: "A file already exists where the signing key would be created.",
  AUDIT_SIGNING_KEY_UNWRITABLE: "The signing key could not be written.",
  AUDIT_PUBLIC_KEY_MISSING: "The audit public key file does not exist or cannot be opened.",
  AUDIT_PUBLIC_KEY_INVALID: "The audit public key file does not hold an Ed25519 public key.",
});

export class SecurityAuditSigningKeyError extends Error {
  readonly code: SecurityAuditSigningKeyErrorCode;
  constructor(code: SecurityAuditSigningKeyErrorCode) {
    super(messages[code]);
    this.name = "SecurityAuditSigningKeyError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
  }
}

export function isSecurityAuditSigningKeyError(
  error: unknown,
): error is SecurityAuditSigningKeyError {
  return error instanceof SecurityAuditSigningKeyError;
}

/** The loaded key. `privateKey` must never be logged, serialized, or passed outside the worker. */
export interface SecurityAuditSigningKey {
  readonly privateKey: KeyObject;
  readonly keyId: string;
  /** Base64 of the raw 32-byte public key. */
  readonly publicKey: string;
  readonly rawPublicKey: Buffer;
}

export const SECURITY_AUDIT_KEY_FILE_MAX_BYTES = 8_192;

async function readGuarded(path: string, options: { readonly secret: boolean }): Promise<Buffer> {
  const missing = options.secret ? "AUDIT_SIGNING_KEY_MISSING" : "AUDIT_PUBLIC_KEY_MISSING";
  const invalid = options.secret ? "AUDIT_SIGNING_KEY_NOT_A_FILE" : "AUDIT_PUBLIC_KEY_INVALID";
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    // ELOOP: the final component is a symbolic link, which O_NOFOLLOW refuses.
    throw new SecurityAuditSigningKeyError(code === "ELOOP" ? invalid : missing);
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new SecurityAuditSigningKeyError(invalid);
    }
    if (stat.size > SECURITY_AUDIT_KEY_FILE_MAX_BYTES) {
      throw new SecurityAuditSigningKeyError(
        options.secret ? "AUDIT_SIGNING_KEY_TOO_LARGE" : "AUDIT_PUBLIC_KEY_INVALID",
      );
    }
    if (options.secret) {
      if ((stat.mode & 0o077) !== 0) {
        throw new SecurityAuditSigningKeyError("AUDIT_SIGNING_KEY_UNSAFE_PERMISSIONS");
      }
      const uid = process.getuid?.();
      if (uid !== undefined && stat.uid !== uid) {
        throw new SecurityAuditSigningKeyError("AUDIT_SIGNING_KEY_WRONG_OWNER");
      }
    }
    const buffer = Buffer.alloc(SECURITY_AUDIT_KEY_FILE_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > SECURITY_AUDIT_KEY_FILE_MAX_BYTES) {
      throw new SecurityAuditSigningKeyError(
        options.secret ? "AUDIT_SIGNING_KEY_TOO_LARGE" : "AUDIT_PUBLIC_KEY_INVALID",
      );
    }
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function fromPrivateKey(privateKey: KeyObject): SecurityAuditSigningKey {
  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    throw new SecurityAuditSigningKeyError("AUDIT_SIGNING_KEY_INVALID");
  }
  let raw: Buffer;
  try {
    raw = securityAuditRawPublicKey(createPublicKey(privateKey));
  } catch (error) {
    if (error instanceof SecurityAuditFormatError) {
      throw new SecurityAuditSigningKeyError("AUDIT_SIGNING_KEY_INVALID");
    }
    throw error;
  }
  return Object.freeze({
    privateKey,
    keyId: securityAuditSigningKeyId(raw),
    publicKey: raw.toString("base64"),
    rawPublicKey: raw,
  });
}

/** Loads and checks the signing key file. Every failure is a `SecurityAuditSigningKeyError`. */
export async function loadSecurityAuditSigningKey(path: string): Promise<SecurityAuditSigningKey> {
  const pem = await readGuarded(path, { secret: true });
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({ key: pem, format: "pem" });
  } catch {
    throw new SecurityAuditSigningKeyError("AUDIT_SIGNING_KEY_INVALID");
  } finally {
    pem.fill(0);
  }
  return fromPrivateKey(privateKey);
}

/** Loads a public key file (SPKI PEM), for verification. Its permissions are not restricted. */
export async function loadSecurityAuditPublicKey(
  path: string,
): Promise<{ readonly keyId: string; readonly publicKey: string; readonly rawPublicKey: Buffer }> {
  const pem = await readGuarded(path, { secret: false });
  let raw: Buffer;
  try {
    const key = createPublicKey({ key: pem, format: "pem" });
    if (key.type !== "public") {
      throw new SecurityAuditSigningKeyError("AUDIT_PUBLIC_KEY_INVALID");
    }
    raw = securityAuditRawPublicKey(key);
  } catch {
    throw new SecurityAuditSigningKeyError("AUDIT_PUBLIC_KEY_INVALID");
  }
  return Object.freeze({
    keyId: securityAuditSigningKeyId(raw),
    publicKey: raw.toString("base64"),
    rawPublicKey: raw,
  });
}

async function writeExclusive(path: string, content: string, mode: number): Promise<void> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      mode,
    );
  } catch (error) {
    throw new SecurityAuditSigningKeyError(
      (error as { code?: unknown }).code === "EEXIST"
        ? "AUDIT_SIGNING_KEY_EXISTS"
        : "AUDIT_SIGNING_KEY_UNWRITABLE",
    );
  }
  try {
    await handle.chmod(mode);
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } catch {
    throw new SecurityAuditSigningKeyError("AUDIT_SIGNING_KEY_UNWRITABLE");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/**
 * Creates a new key: the private key at `path` (mode 600, created exclusively, never over an
 * existing file) and its public key at `path.pub` (mode 644). Returns the public half only.
 */
export async function createSecurityAuditSigningKey(
  path: string,
): Promise<{ readonly keyId: string; readonly publicKey: string; readonly publicKeyPath: string }> {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = fromPrivateKey(privateKey);
  const publicKeyPath = `${path}.pub`;
  try {
    await fs.lstat(publicKeyPath);
    throw new SecurityAuditSigningKeyError("AUDIT_SIGNING_KEY_EXISTS");
  } catch (error) {
    if (error instanceof SecurityAuditSigningKeyError) {
      throw error;
    }
  }
  await writeExclusive(path, privateKey.export({ format: "pem", type: "pkcs8" }).toString(), 0o600);
  await writeExclusive(
    publicKeyPath,
    publicKey.export({ format: "pem", type: "spki" }).toString(),
    0o644,
  );
  try {
    const directory = await fs.open(dirname(path), constants.O_RDONLY);
    await directory.sync().finally(() => directory.close());
  } catch {
    // The files are written and synced; a directory that cannot be synced is not an error here.
  }
  return Object.freeze({ keyId: key.keyId, publicKey: key.publicKey, publicKeyPath });
}
