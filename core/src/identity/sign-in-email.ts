/**
 * Identity's one normalization of a sign-in email (ADR 0097 §3): surrounding whitespace removed, then
 * lower-cased, as Better Auth stores and compares addresses. Every Core reader that matches an
 * address against `ekklesia_core_user.email` uses this one function, so a lookup and sign-in cannot
 * drift apart.
 */
export function normalizeSignInEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The longest sign-in email a lookup takes, in characters. */
export const SIGN_IN_EMAIL_MAX_LENGTH = 254;

/**
 * One address and nothing else: a local part, one `@`, and a domain containing a dot, with no
 * whitespace or control character. Deliberately a **superset** of the `z.email()` check Better Auth
 * applies when an address is stored, so it never refuses an address an Account can have; the exact
 * comparison is what decides a match.
 */
const SIGN_IN_EMAIL_SHAPE = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u;

/**
 * A sign-in email as a lookup takes it (ADR 0097 §3): one string of at most
 * {@link SIGN_IN_EMAIL_MAX_LENGTH} characters, shaped as an address, returned normalized; or
 * `undefined`. Never a list, a pattern, or a prefix: `%`, `_`, and `*` are ordinary characters.
 */
export function parseSignInEmail(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > SIGN_IN_EMAIL_MAX_LENGTH) return undefined;
  const normalized = normalizeSignInEmail(value);
  return normalized.length >= 3 && SIGN_IN_EMAIL_SHAPE.test(normalized) ? normalized : undefined;
}
