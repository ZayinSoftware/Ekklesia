/**
 * Why encrypted data cannot be read or written now (ADR 0081 §4, "Startup without the key"):
 *
 * - `not-activated`: this production installation has no activation record (Stage 2.5b writes it);
 * - `not-configured`: no key directory is configured on this host;
 * - `no-root-key`: encryption is active, and no root key has been created yet;
 * - `root-missing`: the database names a root key this host does not hold;
 * - `root-mismatch`: this host holds a different root key from the one the database names;
 * - `provider-unavailable`: the key directory or its file is unsafe, unreadable, or damaged;
 * - `key-corrupt`: a stored key does not unwrap, or its key-check value does not verify;
 * - `database`: the key table could not be read or changed.
 */
export const ENCRYPTION_UNAVAILABLE_REASONS = Object.freeze([
  "not-activated",
  "not-configured",
  "no-root-key",
  "root-missing",
  "root-mismatch",
  "provider-unavailable",
  "key-corrupt",
  "database",
] as const);
export type EncryptionUnavailableReason = (typeof ENCRYPTION_UNAVAILABLE_REASONS)[number];

export type EncryptionErrorCode =
  /** Encrypted data is temporarily unavailable; `reason` says why. Nothing was decrypted. */
  | "ENCRYPTION_UNAVAILABLE"
  /** A stored value was changed, truncated, or moved to another record, field, or owner. */
  | "INTEGRITY_FAILURE"
  /** An envelope names a key this installation has no row for. */
  | "ENCRYPTION_KEY_MISSING"
  /** What was given to open is not an envelope at all: a plaintext value, for example. */
  | "ENCRYPTION_NOT_AN_ENVELOPE"
  /** The value, field, record, or domain given is not one that can be encrypted. */
  | "ENCRYPTION_INPUT_INVALID";

const messages: Readonly<Record<EncryptionErrorCode, string>> = Object.freeze({
  ENCRYPTION_INPUT_INVALID: "The value, field, record, or domain given cannot be encrypted.",
  ENCRYPTION_KEY_MISSING: "The key this encrypted value needs is not in this installation.",
  ENCRYPTION_NOT_AN_ENVELOPE: "The stored value is not an encrypted value.",
  ENCRYPTION_UNAVAILABLE: "Some private information is temporarily unavailable.",
  INTEGRITY_FAILURE: "An encrypted value failed its integrity check.",
});

/**
 * Every failure of platform encryption: a fixed code and message, never a value, an envelope, a key,
 * a driver message, or a path (ADR 0081 §12).
 */
export class EncryptionError extends Error {
  readonly code: EncryptionErrorCode;
  /** Only on `ENCRYPTION_UNAVAILABLE`. */
  readonly reason: EncryptionUnavailableReason | undefined;

  constructor(code: EncryptionErrorCode, reason?: EncryptionUnavailableReason) {
    super(messages[code]);
    this.name = "EncryptionError";
    this.code = code;
    this.reason = reason;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export function isEncryptionError(
  error: unknown,
  code?: EncryptionErrorCode,
): error is EncryptionError {
  return error instanceof EncryptionError && (code === undefined || error.code === code);
}

export function encryptionUnavailable(reason: EncryptionUnavailableReason): EncryptionError {
  return new EncryptionError("ENCRYPTION_UNAVAILABLE", reason);
}
