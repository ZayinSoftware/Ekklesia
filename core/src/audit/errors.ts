export type SecurityAuditErrorCode =
  | "SECURITY_AUDIT_RECORD_INVALID"
  | "SECURITY_AUDIT_APPEND_FAILED"
  | "SECURITY_AUDIT_STORE_UNAVAILABLE"
  | "SECURITY_AUDIT_STORE_INCONSISTENT"
  | "SECURITY_AUDIT_REBASELINE_FAILED"
  | "SECURITY_AUDIT_CHECKPOINT_FAILED"
  | "SECURITY_AUDIT_CLAIM_LOST"
  | "SECURITY_AUDIT_GAP_NOT_FOUND"
  | "SECURITY_AUDIT_GAP_DISAGREES"
  | "SECURITY_AUDIT_GAP_CLASSIFICATION_UNRECORDED"
  | "SECURITY_AUDIT_SUSPECT_KEY_UNRECORDED";

const messages: Readonly<Record<SecurityAuditErrorCode, string>> = Object.freeze({
  SECURITY_AUDIT_RECORD_INVALID: "The security audit record does not match its action's schema.",
  SECURITY_AUDIT_APPEND_FAILED: "The security audit record could not be written.",
  SECURITY_AUDIT_STORE_UNAVAILABLE: "The security audit store could not be read.",
  SECURITY_AUDIT_STORE_INCONSISTENT:
    "The security audit store changed while it was being sealed; nothing was recorded.",
  SECURITY_AUDIT_REBASELINE_FAILED:
    "The security audit sealer could not be re-baselined after a restore; it will try again.",
  SECURITY_AUDIT_CHECKPOINT_FAILED: "The security audit checkpoint could not be recorded.",
  SECURITY_AUDIT_CLAIM_LOST:
    "The audit worker no longer holds its claim; another worker took over.",
  SECURITY_AUDIT_GAP_NOT_FOUND:
    "No audit.restore.detected record with that identifier exists to acknowledge.",
  SECURITY_AUDIT_SUSPECT_KEY_UNRECORDED:
    "The suspect-key marker could not be written in the audit directory, so nothing was recorded. Run this command in the audit service, where the directory is writable.",
  SECURITY_AUDIT_GAP_CLASSIFICATION_UNRECORDED:
    "The gap's classification could not be recorded in the audit directory, so nothing was recorded. Run this command again in the audit service, where the directory is writable.",
  SECURITY_AUDIT_GAP_DISAGREES:
    "This restore gap is not an expected truncation, so --reason restored-from-backup is refused (ADR 0102 §15). Nothing was recorded. Investigate it; --reason investigated or other still lets the audit worker resume, and Doctor keeps reporting the gap as a failure.",
});

/**
 * The only error the security audit raises. It carries a fixed code and a fixed message: never a
 * driver message, SQL text, a record's values, a connection string, a cause, or a stack beyond its
 * own name and message, matching `core/src/migrations/runner.ts` and `core/src/events/errors.ts`.
 */
export class SecurityAuditError extends Error {
  readonly code: SecurityAuditErrorCode;
  /** Fixed sentences that say why, where a code has them (`SECURITY_AUDIT_GAP_DISAGREES`). */
  readonly details: readonly string[];

  constructor(code: SecurityAuditErrorCode, details: readonly string[] = []) {
    super(messages[code]);
    this.name = "SecurityAuditError";
    this.code = code;
    this.details = Object.freeze([...details]);
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export function isSecurityAuditError(
  error: unknown,
  code?: SecurityAuditErrorCode,
): error is SecurityAuditError {
  return error instanceof SecurityAuditError && (code === undefined || error.code === code);
}
