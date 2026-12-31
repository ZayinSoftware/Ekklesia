import { randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { sql } from "drizzle-orm";
import { appendSecurityAuditRecord, type SecurityAuditDrizzleExecutor } from "../audit/writer.js";
import {
  type PasswordBreachChecker,
  type PasswordHandoff,
  runWithPasswordHandoff,
} from "../password-breach/index.js";
import type { IdentityDrizzleDatabase } from "./database.js";
import { passwordPolicyEmailAndPasswordOptions } from "./password-enforcement.js";
import {
  PASSWORD_REFUSAL_MESSAGES,
  type PasswordInstallationContext,
  type PasswordRefusalCode,
} from "./password-policy.js";
import {
  identityVerificationOptions,
  RESET_PASSWORD_IDENTIFIER_PREFIX,
  RESET_PASSWORD_TOKEN_TTL_SECONDS,
  STORED_RESET_PASSWORD_IDENTIFIER_PREFIX,
} from "./reset-token.js";
import { identityAdapterSchema } from "./schema.js";
import { normalizeSignInEmail } from "./sign-in-email.js";
import { identityTelemetryOptions } from "./telemetry.js";

/**
 * The host operator's reset of a platform owner's password at the server's terminal (ADR 0117).
 *
 * It exists so an installation is recoverable with no external service working, mail included: an
 * owner who lost their password, or whose password compromise recovery invalidated (ADR 0102 §15),
 * gets a new one without an emailed link.
 *
 * ## Better Auth's own reset, not a second way to set a password (§4)
 *
 * In one transaction, an in-process Better Auth instance built over that transaction, from ADR 0101's
 * one options builder, makes Better Auth's own two reset calls: `requestPasswordReset` for the owner's
 * address, whose token reaches an in-process callback instead of mail and never leaves this process,
 * then `resetPassword` with that token. So the seam evaluates the password on the `/reset-password`
 * path with the Account context it resolves from the token, Better Auth hashes it, ends the owner's
 * sessions, consumes the token, and writes the password, exactly as for an emailed reset. Core writes
 * no password, hash, or token.
 *
 * ## Owner only (§2), audited as the operator (§7)
 *
 * The Account must be an unrevoked platform owner, not deactivated, with a password sign-in method,
 * checked before a password is asked for (`findOwnerForPasswordReset`) and again with its rows
 * locked. The operator's three records describe Better Auth's two writes, so the capture triggers
 * stay silent about them: no record names the owner or an anonymous requester as the actor.
 *
 * Like the initial owner's instance (`bootstrap-identity.ts`), this one serves no route and is
 * mounted nowhere; nothing in `apps/api` imports it.
 */

export const OWNER_PASSWORD_RESET_REASONS = Object.freeze(["lost-access", "compromise"] as const);
export type OwnerPasswordResetReason = (typeof OWNER_PASSWORD_RESET_REASONS)[number];

export type OwnerPasswordResetErrorCode =
  | "OWNER_PASSWORD_RESET_ACCOUNT_NOT_FOUND"
  | "OWNER_PASSWORD_RESET_NOT_OWNER"
  | "OWNER_PASSWORD_RESET_DEACTIVATED"
  | "OWNER_PASSWORD_RESET_NO_PASSWORD_SIGN_IN"
  | "OWNER_PASSWORD_RESET_PASSWORD_CHECK_FAILED"
  | "OWNER_PASSWORD_RESET_PASSWORD_COMMON"
  | "OWNER_PASSWORD_RESET_PASSWORD_COMPROMISED"
  | "OWNER_PASSWORD_RESET_PASSWORD_PREDICTABLE"
  | "OWNER_PASSWORD_RESET_PASSWORD_TOO_LONG"
  | "OWNER_PASSWORD_RESET_PASSWORD_TOO_SHORT"
  | "OWNER_PASSWORD_RESET_FAILED";

const NO_CHANGES = "No changes were made.";

const messages: Readonly<Record<OwnerPasswordResetErrorCode, string>> = Object.freeze({
  OWNER_PASSWORD_RESET_ACCOUNT_NOT_FOUND: `No account signs in with this email address. ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_NOT_OWNER: `This account isn't a platform owner, and this command resets only a platform owner's password. Other accounts reset theirs with the emailed link. ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_DEACTIVATED: `This platform owner's account is deactivated. Reactivate it first with accounts:reactivate. ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_NO_PASSWORD_SIGN_IN: `This account has no password sign-in to reset. ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_PASSWORD_CHECK_FAILED: `The password couldn't be checked. ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_PASSWORD_COMMON: `${PASSWORD_REFUSAL_MESSAGES.PASSWORD_COMMON} ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_PASSWORD_COMPROMISED: `${PASSWORD_REFUSAL_MESSAGES.PASSWORD_COMPROMISED} ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_PASSWORD_PREDICTABLE: `${PASSWORD_REFUSAL_MESSAGES.PASSWORD_PREDICTABLE} ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_PASSWORD_TOO_LONG: `${PASSWORD_REFUSAL_MESSAGES.PASSWORD_TOO_LONG} ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_PASSWORD_TOO_SHORT: `${PASSWORD_REFUSAL_MESSAGES.PASSWORD_TOO_SHORT} ${NO_CHANGES}`,
  OWNER_PASSWORD_RESET_FAILED: `The password could not be reset. ${NO_CHANGES} Run pnpm doctor for the cause.`,
});

/** Never carries the password, a hash, a token, the address, SQL, a driver error, or a cause. */
export class OwnerPasswordResetError extends Error {
  readonly code: OwnerPasswordResetErrorCode;

  constructor(code: OwnerPasswordResetErrorCode) {
    super(messages[code]);
    this.name = "OwnerPasswordResetError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** The policy's refusal codes (ADR 0101 §8), and its generic failure, as this reset's codes. */
const POLICY_CODES: Readonly<
  Record<PasswordRefusalCode | "PASSWORD_CHECK_FAILED", OwnerPasswordResetErrorCode>
> = Object.freeze({
  PASSWORD_CHECK_FAILED: "OWNER_PASSWORD_RESET_PASSWORD_CHECK_FAILED",
  PASSWORD_COMMON: "OWNER_PASSWORD_RESET_PASSWORD_COMMON",
  PASSWORD_COMPROMISED: "OWNER_PASSWORD_RESET_PASSWORD_COMPROMISED",
  PASSWORD_PREDICTABLE: "OWNER_PASSWORD_RESET_PASSWORD_PREDICTABLE",
  PASSWORD_TOO_LONG: "OWNER_PASSWORD_RESET_PASSWORD_TOO_LONG",
  PASSWORD_TOO_SHORT: "OWNER_PASSWORD_RESET_PASSWORD_TOO_SHORT",
});

/** The owner a reset is for: what the prompt shows and the policy's Account context needs. */
export interface OwnerForPasswordReset {
  readonly accountId: string;
  /** The sign-in address, as stored. */
  readonly email: string;
  readonly name: string;
  /** Whether signing in will first send a verification message (ADR 0117 §9). */
  readonly emailVerified: boolean;
}

/** Anything that runs a Drizzle `SQL` query: the identity database, or a transaction on it. */
type Executor = SecurityAuditDrizzleExecutor;

interface UserRow {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly email_verified: boolean;
}

/**
 * The owner rule (ADR 0117 §2), read on `executor`. With `lock`, inside the reset's transaction, the
 * user row is taken `FOR UPDATE` first, as an Account status change takes it (ADR 0088 §4), and the
 * ownership and password rows `FOR SHARE`: a concurrent deactivation, revocation or change of the
 * password record waits, or committed first and is seen here. Refusals throw; nothing is written either way.
 */
async function ownerByEmail(
  executor: Executor,
  email: string,
  lock: boolean,
): Promise<OwnerForPasswordReset> {
  const users = (
    await executor.execute(
      lock
        ? sql`SELECT id, email, name, email_verified FROM ekklesia_core_user WHERE email = ${email} FOR UPDATE`
        : sql`SELECT id, email, name, email_verified FROM ekklesia_core_user WHERE email = ${email}`,
    )
  ).rows as unknown as readonly UserRow[];
  const user = users[0];
  if (user === undefined) {
    throw new OwnerPasswordResetError("OWNER_PASSWORD_RESET_ACCOUNT_NOT_FOUND");
  }
  const owners = await executor.execute(
    lock
      ? sql`SELECT 1 FROM ekklesia_core_platform_owner WHERE user_id = ${user.id} AND revoked_at IS NULL FOR SHARE`
      : sql`SELECT 1 FROM ekklesia_core_platform_owner WHERE user_id = ${user.id} AND revoked_at IS NULL`,
  );
  if (owners.rows.length === 0) {
    throw new OwnerPasswordResetError("OWNER_PASSWORD_RESET_NOT_OWNER");
  }
  const status = await executor.execute(
    sql`SELECT 1 FROM ekklesia_core_account_status WHERE user_id = ${user.id}`,
  );
  if (status.rows.length > 0) {
    throw new OwnerPasswordResetError("OWNER_PASSWORD_RESET_DEACTIVATED");
  }
  // A password sign-in is a credential record that holds a password (ADR 0117 §2). Better Auth signs
  // in with neither a missing one nor an empty one, and its reset would give either a password: so
  // the reset would add a sign-in method rather than replace one, which is refused.
  const credentials = await executor.execute(
    lock
      ? sql`SELECT 1 FROM ekklesia_core_account WHERE user_id = ${user.id} AND provider_id = 'credential' AND password IS NOT NULL AND password <> '' FOR SHARE`
      : sql`SELECT 1 FROM ekklesia_core_account WHERE user_id = ${user.id} AND provider_id = 'credential' AND password IS NOT NULL AND password <> ''`,
  );
  if (credentials.rows.length === 0) {
    throw new OwnerPasswordResetError("OWNER_PASSWORD_RESET_NO_PASSWORD_SIGN_IN");
  }
  return Object.freeze({
    accountId: user.id,
    email: user.email,
    emailVerified: user.email_verified === true,
    name: user.name,
  });
}

function rethrowSanitized(error: unknown): never {
  if (error instanceof OwnerPasswordResetError) {
    throw error;
  }
  throw new OwnerPasswordResetError("OWNER_PASSWORD_RESET_FAILED");
}

/**
 * The owner rule, before a password is asked for (ADR 0117 §2; ADR 0101 §8's "address first"): the
 * Account's name and address, for the prompt and the policy's context. Reads only.
 */
export async function findOwnerForPasswordReset(
  db: IdentityDrizzleDatabase,
  email: string,
): Promise<OwnerForPasswordReset> {
  try {
    return await ownerByEmail(db as unknown as Executor, normalizeSignInEmail(email), false);
  } catch (error) {
    rethrowSanitized(error);
  }
}

export interface OwnerPasswordResetInput {
  readonly email: string;
  readonly password: string;
  readonly reason: OwnerPasswordResetReason;
  /** Who is acting, as given, and the operating-system user: recorded unverified (ADR 0080 §2). */
  readonly operator: { readonly label: string; readonly systemUser?: string | undefined };
  readonly correlationId: string;
  /** The installation's context, as every caller states it (ADR 0101 §10). */
  readonly installation: PasswordInstallationContext;
  /** The breach checker, when the operator turned the check on (ADR 0101 §6). */
  readonly breachChecker?: PasswordBreachChecker | undefined;
  /** The prompt's early check, so the seam reuses its breach outcome (ADR 0101 §6). */
  readonly handoff?: PasswordHandoff | undefined;
}

export interface OwnerPasswordReset {
  readonly accountId: string;
  readonly email: string;
  /** The owner's sessions ended. */
  readonly sessionsEnded: number;
  /** The owner's other password-reset tokens deleted, expired or not. */
  readonly resetTokensDeleted: number;
  readonly emailVerified: boolean;
}

/** One Better Auth instance over the reset's transaction (ADR 0117 §4). */
function transactionInstance(
  tx: Executor,
  input: OwnerPasswordResetInput,
  tokens: { token?: string; userId?: string },
) {
  return betterAuth({
    database: drizzleAdapter(tx as unknown as IdentityDrizzleDatabase, {
      provider: "pg",
      schema: identityAdapterSchema,
    }),
    emailAndPassword: {
      // No session is minted: the owner signs in through the ordinary form afterwards (§9).
      autoSignIn: false,
      disableSignUp: true,
      enabled: true,
      // The identical policy the API enforces (ADR 0101 §2), from the one builder. No refusal hook:
      // the host command prints what it refuses.
      ...passwordPolicyEmailAndPasswordOptions({
        installation: input.installation,
        ...(input.breachChecker === undefined ? {} : { breachChecker: input.breachChecker }),
      }),
      // As the API's instance sets them (runtime.ts).
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TOKEN_TTL_SECONDS,
      revokeSessionsOnPasswordReset: true,
      // The one difference: the token reaches this process, never mail, and is never printed or
      // stored. It is consumed in the same transaction, or rolled back with it.
      sendResetPassword: async (data) => {
        tokens.token = data.token;
        tokens.userId = data.user.id;
      },
    },
    logger: {
      // Better Auth's log call sites interpolate raw input; here that input includes a password.
      disabled: true,
    },
    rateLimit: { enabled: false },
    // Never signs anything: this instance mints no session, and is discarded with the process.
    secret: randomBytes(32).toString("base64url"),
    telemetry: identityTelemetryOptions(),
    // The reset row this instance writes and consumes is stored as the API's are (ADR 0121).
    verification: identityVerificationOptions(),
  });
}

function translateBetterAuthError(error: unknown): OwnerPasswordResetError {
  if (error instanceof OwnerPasswordResetError) {
    return error;
  }
  const code = (error as { body?: { code?: unknown } } | null)?.body?.code;
  if (typeof code === "string" && Object.hasOwn(POLICY_CODES, code)) {
    return new OwnerPasswordResetError(POLICY_CODES[code as keyof typeof POLICY_CODES]);
  }
  return new OwnerPasswordResetError("OWNER_PASSWORD_RESET_FAILED");
}

/**
 * Resets a platform owner's password through Better Auth's own reset, ends the owner's sessions and
 * reset tokens, and records it as the operator's, in one transaction (ADR 0117 §4, §6, §7). Anything
 * that fails, a refusal included, rolls all of it back.
 */
export async function resetOwnerPassword(
  db: IdentityDrizzleDatabase,
  input: OwnerPasswordResetInput,
): Promise<OwnerPasswordReset> {
  const email = normalizeSignInEmail(input.email);
  try {
    return await db.transaction(async (transaction) => {
      const tx = transaction as unknown as Executor;
      const owner = await ownerByEmail(tx, email, true);
      // The user row is locked, so no session can be inserted for the owner until this commits
      // (ADR 0088 §4's refusal trigger takes the same row): this count is exact.
      const sessions = (
        await tx.execute(
          sql`SELECT count(*)::int AS count FROM ekklesia_core_session WHERE user_id = ${owner.accountId}`,
        )
      ).rows as unknown as readonly { readonly count: number }[];
      const sessionsEnded = sessions[0]?.count ?? 0;

      const tokens: { token?: string; userId?: string } = {};
      const auth = transactionInstance(tx, input, tokens);
      await auth.api.requestPasswordReset({ body: { email: owner.email } });
      const token = tokens.token;
      if (token === undefined || tokens.userId !== owner.accountId) {
        // Better Auth reset another Account, or none: never commit that.
        throw new OwnerPasswordResetError("OWNER_PASSWORD_RESET_FAILED");
      }
      const reset = () => auth.api.resetPassword({ body: { newPassword: input.password, token } });
      if (input.handoff === undefined) {
        await reset();
      } else {
        await runWithPasswordHandoff(input.handoff, reset);
      }

      // Better Auth consumed its own token; every other reset token for the owner goes too (§6),
      // stored either way: hashed (ADR 0121), or as written before that, until it expires.
      const deleted = (
        await tx.execute(
          sql`DELETE FROM ekklesia_core_verification WHERE value = ${owner.accountId} AND (identifier LIKE ${`${RESET_PASSWORD_IDENTIFIER_PREFIX}%`} OR identifier LIKE ${`${STORED_RESET_PASSWORD_IDENTIFIER_PREFIX}%`}) RETURNING 1`,
        )
      ).rows.length;
      const remaining = (
        await tx.execute(
          sql`SELECT count(*)::int AS count FROM ekklesia_core_session WHERE user_id = ${owner.accountId}`,
        )
      ).rows as unknown as readonly { readonly count: number }[];
      if ((remaining[0]?.count ?? 0) !== 0) {
        throw new OwnerPasswordResetError("OWNER_PASSWORD_RESET_FAILED");
      }

      const record = {
        actor: { kind: "operator" } as const,
        authority: "operator" as const,
        correlationId: input.correlationId,
        operatorLabel: { label: input.operator.label, systemUser: input.operator.systemUser },
        subjectAccountId: owner.accountId,
        targetId: owner.accountId,
      };
      // These two describe Better Auth's reset row and password update, so the capture triggers
      // leave them to the operator (ADR 0080 §5): never the owner, never an anonymous requester.
      await appendSecurityAuditRecord(tx, { ...record, action: "auth.password.reset.request" });
      await appendSecurityAuditRecord(tx, { ...record, action: "auth.password.changed" });
      await appendSecurityAuditRecord(tx, {
        ...record,
        action: "account.password.operator-reset",
        metadata: { reason: input.reason, resetTokens: deleted, sessions: sessionsEnded },
      });
      return Object.freeze({
        accountId: owner.accountId,
        email: owner.email,
        emailVerified: owner.emailVerified,
        resetTokensDeleted: deleted,
        sessionsEnded,
      });
    });
  } catch (error) {
    throw translateBetterAuthError(error);
  }
}
