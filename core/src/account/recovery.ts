import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { appendSecurityAuditRecordWith, type SecurityAuditActor } from "../audit/writer.js";
import type { AccountStatusClient } from "./status.js";

/**
 * Compromise recovery's two credential commands (ADR 0102 §15, slice S12): ending every session with
 * every outstanding verification and reset token, and invalidating every password credential. Only
 * the host operator's commands call these, connected as the owner role, as account status is changed
 * (ADR 0088 §3): the runtime role, which every module shares, may change neither.
 *
 * Each is one `READ COMMITTED` transaction that first takes every Account's user row `FOR UPDATE`, in
 * identifier order. The session table's refusal trigger takes `FOR KEY SHARE` on the same row before a
 * session is inserted (ADR 0088 §4), so a sign-in in flight either commits first and its session is
 * deleted here, or waits for this transaction and is then a sign-in made after it. Under
 * `invalidateEveryPassword` that later sign-in can only have checked a password before the change:
 * a recovery runs these with the API stopped or isolated, where nobody signs in.
 *
 * Better Auth keeps sessions in the database and caches none in its cookie, so deleting a session's
 * row ends it on its next request. The verification table holds every outstanding token Better Auth
 * issued: email verification, password reset, and any other; all of them go.
 */

export type AccountRecoveryErrorCode = "ACCOUNT_RECOVERY_FAILED";

const messages: Readonly<Record<AccountRecoveryErrorCode, string>> = Object.freeze({
  ACCOUNT_RECOVERY_FAILED:
    "Nothing was changed: the command could not complete. Run pnpm doctor for the cause.",
});

/** Never carries the underlying database error, SQL text, a hash, or a stack. */
export class AccountRecoveryError extends Error {
  readonly code: AccountRecoveryErrorCode;

  constructor(code: AccountRecoveryErrorCode) {
    super(messages[code]);
    this.name = "AccountRecoveryError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** Why the command ran. Recovery from a compromise (ADR 0102 §15) is the only reason today. */
export const ACCOUNT_RECOVERY_REASONS = Object.freeze(["recovery"] as const);
export type AccountRecoveryReason = (typeof ACCOUNT_RECOVERY_REASONS)[number];

export interface AccountRecoveryInput {
  /** `operator` for the host's command. */
  readonly actor: SecurityAuditActor;
  readonly reason: AccountRecoveryReason;
  readonly correlationId?: string;
}

export interface EverySessionEnded {
  /** Sessions deleted. */
  readonly sessions: number;
  /** Accounts that held one of them. */
  readonly accounts: number;
  /** Outstanding verification and reset tokens deleted. */
  readonly verifications: number;
}

export interface EveryPasswordInvalidated extends EverySessionEnded {
  /** Password credentials replaced. */
  readonly credentials: number;
}

export interface InvalidateEveryPasswordOptions {
  /** Better Auth's own hash (scrypt) unless a test replaces it. */
  readonly hash?: (password: string) => Promise<string>;
}

async function inTransaction<T>(client: AccountStatusClient, work: () => Promise<T>): Promise<T> {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  try {
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    throw new AccountRecoveryError("ACCOUNT_RECOVERY_FAILED");
  }
}

/** Every Account's user row, locked for this transaction in identifier order. */
async function lockEveryAccount(client: AccountStatusClient): Promise<void> {
  await client.query("SELECT id FROM ekklesia_core_user ORDER BY id FOR UPDATE");
}

async function deleteSessionsAndTokens(client: AccountStatusClient): Promise<EverySessionEnded> {
  const sessions = await client.query<{ user_id: string }>(
    "DELETE FROM ekklesia_core_session RETURNING user_id",
  );
  const verifications = await client.query("DELETE FROM ekklesia_core_verification");
  return Object.freeze({
    accounts: new Set(sessions.rows.map((row) => row.user_id)).size,
    sessions: sessions.rowCount ?? sessions.rows.length,
    verifications: verifications.rowCount ?? 0,
  });
}

function recordContext(input: AccountRecoveryInput) {
  return {
    actor: input.actor,
    ...(input.actor.kind === "operator" ? { authority: "operator" as const } : {}),
    ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
  };
}

async function recordSessionsEnded(
  client: AccountStatusClient,
  input: AccountRecoveryInput,
  ended: EverySessionEnded,
): Promise<void> {
  await appendSecurityAuditRecordWith(client, {
    action: "account.sessions.end-all",
    ...recordContext(input),
    metadata: {
      accounts: ended.accounts,
      reason: input.reason,
      sessions: ended.sessions,
      verifications: ended.verifications,
    },
  });
}

/**
 * Ends every session and deletes every outstanding verification and reset token, with one
 * `account.sessions.end-all` record, in one transaction. Run again, it ends what is there then, and
 * records that too: an operator's run is always recorded, even when it found nothing.
 */
export async function endEverySession(
  client: AccountStatusClient,
  input: AccountRecoveryInput,
): Promise<EverySessionEnded> {
  return inTransaction(client, async () => {
    await lockEveryAccount(client);
    const ended = await deleteSessionsAndTokens(client);
    await recordSessionsEnded(client, input, ended);
    return ended;
  });
}

/**
 * Invalidates every password credential: each Account's password hash is replaced by the hash of a
 * random value that is never kept, so no password, old or guessed, signs in. The Account and its
 * sign-in method stay, so the ordinary reset sets a new password under the policy (ADR 0101). Only a
 * password there is replaced: a credential row whose password is null or empty has no password
 * sign-in, and is left as it is and not counted, so the command never gives an Account a password
 * sign-in it did not have (the same test as the owner password reset's, ADR 0117). Every
 * session and token ends with it, as `endEverySession`'s, and both are recorded:
 * `account.password.invalidate-all`, then `account.sessions.end-all`. One transaction: a failure
 * changes nothing.
 *
 * Each Account's changed hash is also recorded on its own, by the account table's capture
 * (`auth.password.changed`, actor `database`, ADR 0080 §5): that action is the table's, which no
 * service record describes, so the operator's record counts the change and the table's name each
 * Account it reached, in the same transaction.
 */
export async function invalidateEveryPassword(
  client: AccountStatusClient,
  input: AccountRecoveryInput,
  options: InvalidateEveryPasswordOptions = {},
): Promise<EveryPasswordInvalidated> {
  const hash = options.hash ?? hashPassword;
  return inTransaction(client, async () => {
    await lockEveryAccount(client);
    const credentials = await client.query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM ekklesia_core_account
        WHERE provider_id = 'credential' AND password IS NOT NULL AND password <> ''
        ORDER BY id FOR UPDATE`,
    );
    for (const credential of credentials.rows) {
      // A fresh value for each: no two Accounts share a hash, and nothing derived from it is kept.
      const replacement = await hash(randomBytes(32).toString("base64url"));
      await client.query(
        "UPDATE ekklesia_core_account SET password = $2, updated_at = now() WHERE id = $1",
        [credential.id, replacement],
      );
    }
    const ended = await deleteSessionsAndTokens(client);
    const result = Object.freeze({ ...ended, credentials: credentials.rows.length });
    await appendSecurityAuditRecordWith(client, {
      action: "account.password.invalidate-all",
      ...recordContext(input),
      metadata: {
        accounts: new Set(credentials.rows.map((row) => row.user_id)).size,
        credentials: result.credentials,
        reason: input.reason,
      },
    });
    await recordSessionsEnded(client, input, ended);
    return result;
  });
}
