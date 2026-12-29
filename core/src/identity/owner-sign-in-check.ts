import { hashPassword, verifyPassword } from "better-auth/crypto";
import { sql } from "drizzle-orm";
import type { IdentityDrizzleDatabase } from "./database.js";
import { findOwnerForPasswordReset, OwnerPasswordResetError } from "./owner-password-reset.js";

/** What a refusal is, as opposed to a check that could not be made. */
const NOT_AN_OWNER: ReadonlySet<string> = new Set([
  "OWNER_PASSWORD_RESET_ACCOUNT_NOT_FOUND",
  "OWNER_PASSWORD_RESET_DEACTIVATED",
  "OWNER_PASSWORD_RESET_NO_PASSWORD_SIGN_IN",
  "OWNER_PASSWORD_RESET_NOT_OWNER",
]);

/**
 * Whether this address and password are a platform owner's, for the guided setup on an installed server
 * (ADR 0135 §8), which moves an installation and brings one back only for its owner. The owner is found
 * by the terminal reset's rule (ADR 0117 §2), and the password is checked by Better Auth's own.
 *
 * It signs nobody in, writes nothing, and takes as long for an address that is nobody's: why it was
 * refused is told to nobody. Whoever calls it limits the tries.
 */
export async function isOwnerSignIn(
  db: IdentityDrizzleDatabase,
  signIn: { readonly email: string; readonly password: string },
): Promise<boolean> {
  const owner = await findOwnerForPasswordReset(db, signIn.email).catch((error: unknown) => {
    if (error instanceof OwnerPasswordResetError && NOT_AN_OWNER.has(error.code)) {
      return undefined;
    }
    throw error;
  });
  return isPasswordOf(db, owner?.accountId, signIn.password);
}

/**
 * Whether this is the password that Account signs in with. The caller has already said who the person
 * is and that they may ask, and limits the tries: without that, a stolen session could guess with it.
 */
export async function isPasswordOf(
  db: IdentityDrizzleDatabase,
  accountId: string | undefined,
  password: string,
): Promise<boolean> {
  const stored =
    accountId &&
    (
      await db.execute(
        sql`SELECT password FROM ekklesia_core_account WHERE user_id = ${accountId} AND provider_id = 'credential'`,
      )
    ).rows[0]?.password;
  if (typeof stored !== "string" || stored === "") {
    await hashPassword(password);
    return false;
  }
  return verifyPassword({ hash: stored, password });
}
