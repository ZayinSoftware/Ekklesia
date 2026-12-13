/**
 * How long a password-reset token lives: one hour, matching the pinned release's own default but
 * stated rather than inherited.
 *
 * Short enough that a link sitting in a forwarded or archived mailbox stops working, long enough that
 * someone who reads their mail after lunch is not sent back to the start. The message bodies state
 * the same hour, so the two can be checked against each other. The API's instance and the operator's
 * terminal reset (ADR 0117 §4) both take it from here.
 */
export const RESET_PASSWORD_TOKEN_TTL_SECONDS = 3600;
