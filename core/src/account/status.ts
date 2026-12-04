import { isEkklesiaUserId } from "@ekklesia/contracts";
import { appendSecurityAuditRecordWith, type SecurityAuditActor } from "../audit/writer.js";

/**
 * Deactivating and reactivating an Account (ADR 0074; ADR 0088). One row of
 * `ekklesia_core_account_status` is one deactivated Account. Only the host operator's command calls
 * this, connected as the owner role: the runtime role holds `SELECT` only on that table (ADR 0088
 * §3), so the shared role a module's SQL runs as can change no status.
 *
 * Every change is one `READ COMMITTED` transaction that takes the Account's user row `FOR UPDATE`
 * first. That is what closes the race with a sign-in in flight (ADR 0088 §4): the session table's
 * refusal trigger takes `FOR KEY SHARE` on the same row before it reads status, so a session insert
 * either waits for this deactivation and is then refused, or commits first and is then deleted here.
 * The status row's triggers append `core.account.deactivated` or `.reactivated` in the same
 * transaction, and this writes the service records (ADR 0088 §6). A repeated change writes nothing.
 */

export type AccountStatusErrorCode =
  | "ACCOUNT_STATUS_ACCOUNT_INVALID"
  | "ACCOUNT_STATUS_ACCOUNT_NOT_FOUND"
  | "ACCOUNT_STATUS_LAST_ACTIVE_OWNER"
  | "ACCOUNT_STATUS_CHANGE_FAILED";

const messages: Readonly<Record<AccountStatusErrorCode, string>> = Object.freeze({
  ACCOUNT_STATUS_ACCOUNT_INVALID: "The account identifier is not valid.",
  ACCOUNT_STATUS_ACCOUNT_NOT_FOUND: "No account has this identifier.",
  ACCOUNT_STATUS_CHANGE_FAILED:
    "The account's status could not be changed; nothing was changed. Run pnpm doctor for the cause.",
  ACCOUNT_STATUS_LAST_ACTIVE_OWNER:
    "This account is the installation's last active platform owner, so it cannot be deactivated. Make another account a platform owner first.",
});

/** Never carries the underlying database error, SQL text, or stack. */
export class AccountStatusError extends Error {
  readonly code: AccountStatusErrorCode;

  constructor(code: AccountStatusErrorCode) {
    super(messages[code]);
    this.name = "AccountStatusError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** The one client a change runs on: a pg `Client` or a client checked out of a pool. */
export interface AccountStatusClient {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: Row[]; readonly rowCount: number | null }>;
}

export interface AccountStatusChangeInput {
  readonly accountId: string;
  /** `operator` for the host's command (ADR 0088 §1). */
  readonly actor: SecurityAuditActor;
  readonly correlationId?: string;
}

export interface AccountStatusChange {
  /** Whether the status changed. `false` when the Account was already in the requested state. */
  readonly changed: boolean;
  /** Sessions ended by a deactivation; 0 otherwise. */
  readonly sessionsEnded: number;
}

/** The Account identifier contract (ADR 0100), checked before any query: the identifier exactly,
 * never a trimmed or replaced value. */
function assertAccountId(accountId: string): void {
  if (!isEkklesiaUserId(accountId)) {
    throw new AccountStatusError("ACCOUNT_STATUS_ACCOUNT_INVALID");
  }
}

async function inTransaction<T>(client: AccountStatusClient, work: () => Promise<T>): Promise<T> {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  try {
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof AccountStatusError) {
      throw error;
    }
    throw new AccountStatusError("ACCOUNT_STATUS_CHANGE_FAILED");
  }
}

/** Locks the Account's user row for this transaction, or refuses an Account that does not exist. */
async function lockAccount(client: AccountStatusClient, accountId: string): Promise<void> {
  const account = await client.query("SELECT id FROM ekklesia_core_user WHERE id = $1 FOR UPDATE", [
    accountId,
  ]);
  if (account.rows.length === 0) {
    throw new AccountStatusError("ACCOUNT_STATUS_ACCOUNT_NOT_FOUND");
  }
}

/**
 * Deactivates an Account: its status row, the end of every session it holds, and their records, in
 * one transaction. Refused for the installation's last active platform owner until task 26 (ADR 0088
 * §7). Already deactivated: nothing is written.
 */
export async function deactivateAccount(
  client: AccountStatusClient,
  input: AccountStatusChangeInput,
): Promise<AccountStatusChange> {
  assertAccountId(input.accountId);
  return inTransaction(client, async () => {
    await lockAccount(client, input.accountId);
    const existing = await client.query(
      "SELECT 1 FROM ekklesia_core_account_status WHERE user_id = $1",
      [input.accountId],
    );
    if (existing.rows.length > 0) {
      return Object.freeze({ changed: false, sessionsEnded: 0 });
    }

    // Every owner deactivation locks the same rows, every unrevoked owner row in identifier order,
    // so two concurrent ones are serialized: the second waits, then counts again in a new
    // statement, which sees what the first committed (ADR 0088 §7).
    const owners = await client.query<{ user_id: string }>(
      "SELECT user_id FROM ekklesia_core_platform_owner WHERE revoked_at IS NULL ORDER BY user_id FOR UPDATE",
    );
    if (owners.rows.some((row) => row.user_id === input.accountId)) {
      const others = await client.query<{ count: string }>(
        `SELECT count(*)::text AS count
           FROM ekklesia_core_platform_owner AS o
          WHERE o.revoked_at IS NULL
            AND o.user_id <> $1
            AND NOT EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = o.user_id)`,
        [input.accountId],
      );
      if (Number(others.rows[0]?.count ?? "0") === 0) {
        throw new AccountStatusError("ACCOUNT_STATUS_LAST_ACTIVE_OWNER");
      }
    }

    // Sessions first, so the record counts them; the status row's own trigger then ends any a
    // direct write would leave, and finds none here (ADR 0088 §4).
    const ended = await client.query("DELETE FROM ekklesia_core_session WHERE user_id = $1", [
      input.accountId,
    ]);
    const sessionsEnded = ended.rowCount ?? 0;
    await client.query("INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)", [
      input.accountId,
    ]);
    const context = input.correlationId === undefined ? {} : { correlationId: input.correlationId };
    await appendSecurityAuditRecordWith(client, {
      action: "account.deactivated",
      actor: input.actor,
      ...(input.actor.kind === "operator" ? { authority: "operator" as const } : {}),
      ...context,
      subjectAccountId: input.accountId,
      targetId: input.accountId,
    });
    if (sessionsEnded > 0) {
      await appendSecurityAuditRecordWith(client, {
        action: "account.sessions.end",
        actor: input.actor,
        ...(input.actor.kind === "operator" ? { authority: "operator" as const } : {}),
        ...context,
        metadata: { reason: "deactivated", sessions: sessionsEnded },
        subjectAccountId: input.accountId,
        targetId: input.accountId,
      });
    }
    return Object.freeze({ changed: true, sessionsEnded });
  });
}

/**
 * Reactivates an Account: its status row is deleted, with its record. It restores no session and
 * grants nothing. Already active: nothing is written.
 */
export async function reactivateAccount(
  client: AccountStatusClient,
  input: AccountStatusChangeInput,
): Promise<AccountStatusChange> {
  assertAccountId(input.accountId);
  return inTransaction(client, async () => {
    await lockAccount(client, input.accountId);
    const removed = await client.query(
      "DELETE FROM ekklesia_core_account_status WHERE user_id = $1",
      [input.accountId],
    );
    if ((removed.rowCount ?? 0) === 0) {
      return Object.freeze({ changed: false, sessionsEnded: 0 });
    }
    await appendSecurityAuditRecordWith(client, {
      action: "account.reactivated",
      actor: input.actor,
      ...(input.actor.kind === "operator" ? { authority: "operator" as const } : {}),
      ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
      subjectAccountId: input.accountId,
      targetId: input.accountId,
    });
    return Object.freeze({ changed: true, sessionsEnded: 0 });
  });
}
