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
 * - `ledger-missing`: no copy of the destroyed-key ledger outside the database can be read, so nothing
 *   shows whether the database holds keys that were destroyed (ADR 0081 §9);
 * - `ledger-behind`: a destruction is known that no copy of the ledger lists;
 * - `ledger-forked`: two copies of the ledger disagree;
 * - `ledger-altered`: the host's copy of the ledger holds an entry this installation did not write;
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
  "ledger-missing",
  "ledger-behind",
  "ledger-forked",
  "ledger-altered",
  "database",
] as const);
export type EncryptionUnavailableReason = (typeof ENCRYPTION_UNAVAILABLE_REASONS)[number];

export type EncryptionErrorCode =
  /** Encrypted data is temporarily unavailable; `reason` says why. Nothing was decrypted. */
  | "ENCRYPTION_UNAVAILABLE"
  /** A stored value was changed, truncated, or moved to another record, field, or owner. */
  | "INTEGRITY_FAILURE"
  /** An envelope names a key this installation has no row for, and did not destroy. */
  | "ENCRYPTION_KEY_MISSING"
  /** What was given to open is not an envelope at all: a plaintext value, for example. */
  | "ENCRYPTION_NOT_AN_ENVELOPE"
  /** What a value belongs to was deleted: nothing new is encrypted for it (ADR 0083 §1). */
  | "ENCRYPTION_KEY_DESTROYED"
  /** A legal hold covers the data, so its keys may not be destroyed (ADR 0081 §8). */
  | "ENCRYPTION_DESTRUCTION_HELD"
  /** This installation cannot check legal holds yet, so it destroys no key. */
  | "ENCRYPTION_DESTRUCTION_UNAVAILABLE"
  /** The value, field, record, or domain given is not one that can be encrypted. */
  | "ENCRYPTION_INPUT_INVALID";

const messages: Readonly<Record<EncryptionErrorCode, string>> = Object.freeze({
  ENCRYPTION_DESTRUCTION_HELD: "A legal hold covers this data. Its keys were not destroyed.",
  ENCRYPTION_DESTRUCTION_UNAVAILABLE:
    "Encryption keys cannot be destroyed on this installation yet.",
  ENCRYPTION_INPUT_INVALID: "The value, field, record, or domain given cannot be encrypted.",
  ENCRYPTION_KEY_DESTROYED: "What this value belongs to was deleted.",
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
