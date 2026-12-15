import { createHash } from "node:crypto";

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

/** How Better Auth names a reset link's verification row: this prefix, then the emailed token. */
export const RESET_PASSWORD_IDENTIFIER_PREFIX = "reset-password:";

/**
 * How a reset link's verification row is stored (ADR 0121 §1): this prefix, then the unpadded
 * base64url SHA-256 of `reset-password:<token>`. It must never start with
 * {@link RESET_PASSWORD_IDENTIFIER_PREFIX}: Better Auth also looks an identifier up as presented, so a
 * stored form starting that way could be reached by presenting its tail as a token.
 */
export const STORED_RESET_PASSWORD_IDENTIFIER_PREFIX = "reset-password-sha256:";

/**
 * Core's one token hash (ADR 0121 §2, the exception it makes to ADR 0038): the form Better Auth
 * stores, finds, consumes and deletes a reset row by. Better Auth calls it; Core never compares a
 * token. Unkeyed is enough: the token is 24 random characters, about 143 bits, which no one can
 * search for from its hash.
 */
export async function storedResetPasswordIdentifier(identifier: string): Promise<string> {
  return (
    STORED_RESET_PASSWORD_IDENTIFIER_PREFIX +
    createHash("sha256").update(identifier, "utf8").digest("base64url")
  );
}

/**
 * Better Auth's `verification` options, which every Core Better Auth instance takes from here
 * (ADR 0121 §1): a reset row is stored hashed, and every other verification identifier as before.
 */
export function identityVerificationOptions(): {
  readonly storeIdentifier: {
    readonly default: "plain";
    readonly overrides: Record<string, { readonly hash: (identifier: string) => Promise<string> }>;
  };
} {
  return {
    storeIdentifier: {
      default: "plain",
      overrides: { [RESET_PASSWORD_IDENTIFIER_PREFIX]: { hash: storedResetPasswordIdentifier } },
    },
  };
}
