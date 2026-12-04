import { type EkklesiaUserId, isEkklesiaUserId } from "@ekklesia/contracts";
import {
  appendSecurityAuditRecordWith,
  type SecurityAuditActor,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";

/**
 * The platform's administrative Account reads (ADR 0097 §2–§3): a page of the Account directory, one
 * Account's details, and one Account found by its exact sign-in email.
 *
 * - **Accounts, not people** (ADR 0074). Only the Account's own data is read: its identifier, display
 *   name, sign-in email, verification, status, whether it is a platform owner, and when it was
 *   created. Never a Person, a session, a sign-in method, a preference, or anything about its access.
 * - **No authority here.** This service decides nothing about who may ask: each route decides that
 *   (`apps/api`), so task 21 can change the directory's gate without changing a query.
 * - **Read-only.** Nothing here writes an Account or its status (ADR 0088 §3), except the audit
 *   records below, which are the routes' disclosure boundary.
 * - **Parameterized, and literal.** Every value is a bound parameter. A search matches its text
 *   literally (`strpos`), so `%`, `_`, and `\` are ordinary characters, never patterns; the lookup is
 *   an exact comparison.
 */

/** At most this many Accounts in one directory page; the default is {@link ACCOUNT_DIRECTORY_DEFAULT_LIMIT}. */
export const ACCOUNT_DIRECTORY_MAX_LIMIT = 100;
export const ACCOUNT_DIRECTORY_DEFAULT_LIMIT = 50;
/** A directory search is 2 to this many characters, after trimming. */
export const ACCOUNT_DIRECTORY_QUERY_MAX_LENGTH = 100;
export const ACCOUNT_DIRECTORY_QUERY_MIN_LENGTH = 2;

export type AccountDirectoryStatusFilter = "all" | "active" | "deactivated";
export type AccountDirectoryStatus = "active" | "deactivated";

export interface AccountDirectoryEntry {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly status: AccountDirectoryStatus;
  /** Whether an unrevoked platform-owner row names it: a fact about the Account, not the viewer. */
  readonly platformOwner: boolean;
  /** ISO-8601. */
  readonly createdAt: string;
}

export interface AccountDirectoryDetail extends AccountDirectoryEntry {
  /** It is the only active platform owner, so the host command would refuse to deactivate it
   * (ADR 0088 §7). */
  readonly onlyActivePlatformOwner: boolean;
}

export interface AccountDirectoryPage {
  readonly accounts: readonly AccountDirectoryEntry[];
  /** Opaque; `null` on the last page. There are no totals. */
  readonly nextCursor: string | null;
}

export interface AccountDirectoryListInput {
  /** Trimmed, {@link ACCOUNT_DIRECTORY_QUERY_MIN_LENGTH} to {@link ACCOUNT_DIRECTORY_QUERY_MAX_LENGTH}
   * characters: matched anywhere in the display name or sign-in email, ignoring case. */
  readonly query?: string;
  readonly status: AccountDirectoryStatusFilter;
  readonly cursor?: string;
  readonly limit: number;
}

/** What an exact-email lookup finds: the identifier and status, and the display name for a caller
 * that decided the viewer may see it. Never the email. */
export interface AccountLookupMatch {
  readonly id: string;
  readonly status: AccountDirectoryStatus;
  readonly displayName: string;
}

export type AccountDirectoryErrorCode = "ACCOUNT_DIRECTORY_CURSOR_INVALID" | "ACCOUNT_READ_FAILED";

/** Sanitized: a code and a fixed message, never a driver error, SQL, or a value read or searched. */
export class AccountDirectoryError extends Error {
  readonly code: AccountDirectoryErrorCode;

  constructor(code: AccountDirectoryErrorCode) {
    super(
      code === "ACCOUNT_DIRECTORY_CURSOR_INVALID"
        ? "The directory cursor is not valid."
        : "The Account could not be read.",
    );
    this.name = "AccountDirectoryError";
    this.code = code;
  }
}

export interface AccountDirectoryQueryable {
  query<Row extends Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: Row[] }>;
}

export interface AccountDirectory {
  /** One page, in display-name order (ignoring case), then by identifier. */
  list(input: AccountDirectoryListInput): Promise<AccountDirectoryPage>;
  /** One Account, or `undefined` when none has that identifier. */
  get(userId: EkklesiaUserId): Promise<AccountDirectoryDetail | undefined>;
  /** The one Account whose sign-in email **equals** this already-normalized address, or `undefined`.
   * The caller normalizes with identity's `normalizeSignInEmail`. */
  findBySignInEmail(normalizedEmail: string): Promise<AccountLookupMatch | undefined>;
}

interface DirectoryRow extends Record<string, unknown> {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly email_verified: boolean;
  readonly created_at: Date | string;
  readonly deactivated: boolean;
  readonly platform_owner: boolean;
}

/**
 * A page's cursor names the page's last Account by its identifier, and nothing else (review of #264).
 * The next page reads that Account's sort key again and continues after it, with the same keyset
 * comparison, so a cursor's size never depends on a display name, which nothing bounds: the column is
 * `text`, Better Auth's sign-up takes any string, and the initial-owner CLI takes `--name` as given.
 *
 * Identifiers are bounded, by the database itself: migration 0013's capture trigger on
 * `ekklesia_core_user`, enabled ALWAYS, refuses any identifier that is not 1 to 128 code points (with
 * no surrounding whitespace by the cluster's own class), and any change to one; the Account identifier
 * contract (ADR 0100) is 1 to 128 code points too. Better Auth generates 32 letters and digits. Even
 * 128 characters JSON must escape (`\u0001`, six bytes each) encode to 1,032 characters, and 128
 * astral ones (512 bytes) to fewer, within {@link CURSOR_MAX_LENGTH}. The encoder still checks its
 * own output with the decoder, so it could never hand out a cursor the decoder refuses.
 *
 * - **An Account that no longer exists** makes its cursor invalid: the caller starts from the first
 *   page again. A cursor never silently ends a listing.
 * - **An Account renamed between pages** continues from its new place, as keyset paging does for
 *   any row that changes while it is paged.
 */
const CURSOR_VERSION = 2;
const CURSOR_MAX_LENGTH = 2048;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function decodeCursor(cursor: string): string {
  try {
    if (
      cursor.length === 0 ||
      cursor.length > CURSOR_MAX_LENGTH ||
      !/^[A-Za-z0-9_-]+$/u.test(cursor)
    ) {
      throw new Error("shape");
    }
    // Decoded strictly (ADR 0100): an invalid byte is refused, never read as U+FFFD, which would
    // continue the listing after another Account than the cursor names.
    const value: unknown = JSON.parse(strictUtf8.decode(Buffer.from(cursor, "base64url")));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      value[0] === CURSOR_VERSION &&
      isEkklesiaUserId(value[1])
    ) {
      return value[1];
    }
  } catch {
    // Any malformed cursor is the same refusal below.
  }
  throw new AccountDirectoryError("ACCOUNT_DIRECTORY_CURSOR_INVALID");
}

function encodeCursor(id: string): string {
  const cursor = Buffer.from(JSON.stringify([CURSOR_VERSION, id]), "utf8").toString("base64url");
  try {
    if (decodeCursor(cursor) === id) return cursor;
  } catch {
    // Not a cursor the decoder would accept: an identifier outside the contract, never handed out.
  }
  throw new AccountDirectoryError("ACCOUNT_READ_FAILED");
}

function isoOf(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function entryOf(row: DirectoryRow): AccountDirectoryEntry {
  return Object.freeze({
    createdAt: isoOf(row.created_at),
    displayName: row.name,
    email: row.email,
    emailVerified: row.email_verified === true,
    id: row.id,
    platformOwner: row.platform_owner === true,
    status: row.deactivated === true ? ("deactivated" as const) : ("active" as const),
  });
}

/** The Account's own columns and two facts about it, by bound parameters only. */
const SELECT_ACCOUNT = `
  SELECT u.id, u.name, u.email, u.email_verified, u.created_at,
         EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = u.id) AS deactivated,
         EXISTS (SELECT 1 FROM ekklesia_core_platform_owner AS o
                  WHERE o.user_id = u.id AND o.revoked_at IS NULL) AS platform_owner
    FROM ekklesia_core_user AS u`;

/** One deterministic order, whatever the database's collation: the bytes of the lower-cased name,
 * then of the lower-cased identifier, then of the identifier itself, which is unique. */
const ORDER = `lower(u.name) COLLATE "C", lower(u.id) COLLATE "C", u.id COLLATE "C"`;

export function createAccountDirectory(options: {
  readonly queryable: AccountDirectoryQueryable;
}): AccountDirectory {
  const read = async <Row extends Record<string, unknown>>(
    text: string,
    values: unknown[],
  ): Promise<Row[]> => {
    try {
      return (await options.queryable.query<Row>(text, values)).rows;
    } catch {
      throw new AccountDirectoryError("ACCOUNT_READ_FAILED");
    }
  };

  return Object.freeze({
    async list(input: AccountDirectoryListInput): Promise<AccountDirectoryPage> {
      const afterId = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
      // The cursor's Account's sort key, read now: gone, and the cursor is invalid.
      let after: readonly [nameKey: string, idKey: string, id: string] | undefined;
      if (afterId !== undefined) {
        const [key] = await read<{ name_key: string; id_key: string; id: string }>(
          `SELECT lower(u.name) AS name_key, lower(u.id) AS id_key, u.id
             FROM ekklesia_core_user AS u WHERE u.id = $1::text`,
          [afterId],
        );
        if (key === undefined) throw new AccountDirectoryError("ACCOUNT_DIRECTORY_CURSOR_INVALID");
        after = [key.name_key, key.id_key, key.id];
      }
      const limit = Math.min(Math.max(Math.trunc(input.limit), 1), ACCOUNT_DIRECTORY_MAX_LIMIT);
      const rows = await read<DirectoryRow>(
        `${SELECT_ACCOUNT}
          WHERE ($1::text IS NULL
                 OR strpos(lower(u.name), lower($1::text)) > 0
                 OR strpos(lower(u.email), lower($1::text)) > 0)
            AND ($2::text = 'all'
                 OR ($2::text = 'deactivated') =
                    EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = u.id))
            AND ($3::text IS NULL
                 OR (lower(u.name) COLLATE "C", lower(u.id) COLLATE "C", u.id COLLATE "C")
                    > ($3::text COLLATE "C", $4::text COLLATE "C", $5::text COLLATE "C"))
          ORDER BY ${ORDER}
          LIMIT $6`,
        [
          input.query ?? null,
          input.status,
          after?.[0] ?? null,
          after?.[1] ?? null,
          after?.[2] ?? null,
          limit + 1,
        ],
      );
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return Object.freeze({
        accounts: Object.freeze(page.map(entryOf)),
        nextCursor: rows.length > limit && last !== undefined ? encodeCursor(last.id) : null,
      });
    },

    async get(userId: EkklesiaUserId): Promise<AccountDirectoryDetail | undefined> {
      const rows = await read<DirectoryRow & { readonly only_active_owner: boolean }>(
        `SELECT a.*,
                (a.platform_owner AND NOT a.deactivated AND
                 (SELECT count(*) FROM ekklesia_core_platform_owner AS o
                   WHERE o.revoked_at IS NULL
                     AND NOT EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s
                                      WHERE s.user_id = o.user_id)) = 1) AS only_active_owner
           FROM (${SELECT_ACCOUNT} WHERE u.id = $1::text) AS a`,
        [userId],
      );
      const row = rows[0];
      if (row === undefined) return undefined;
      return Object.freeze({
        ...entryOf(row),
        onlyActivePlatformOwner: row.only_active_owner === true,
      });
    },

    async findBySignInEmail(normalizedEmail: string): Promise<AccountLookupMatch | undefined> {
      const rows = await read<{
        readonly id: string;
        readonly name: string;
        readonly deactivated: boolean;
      }>(
        `SELECT u.id, u.name,
                EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = u.id)
                  AS deactivated
           FROM ekklesia_core_user AS u
          WHERE u.email = $1::text
          LIMIT 1`,
        [normalizedEmail],
      );
      const row = rows[0];
      if (row === undefined) return undefined;
      return Object.freeze({
        displayName: row.name,
        id: row.id,
        status: row.deactivated === true ? ("deactivated" as const) : ("active" as const),
      });
    },
  });
}

// ----- The disclosure boundary: recorded before anything is answered (ADR 0097 §2–§3) -----------

export interface AccountReadAuditClient {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
  release(): void;
}

/** Where the service records are written: a pool's dedicated client, in its own transaction. */
export interface AccountReadAuditPool {
  connect(): Promise<AccountReadAuditClient>;
}

export type AccountReadRecord =
  | { readonly kind: "lookup"; readonly found: boolean }
  | {
      readonly kind: "list";
      readonly searched: boolean;
      readonly statusFiltered: boolean;
      readonly returned: number;
    }
  /** `account` only when found: a missing Account is never named, as no subject is verified. */
  | { readonly kind: "detail"; readonly account?: EkklesiaUserId };

export interface AccountReadAuditInput {
  readonly actor: EkklesiaUserId;
  readonly audit?: SecurityAuditRequestContext;
  readonly record: AccountReadRecord;
}

/** The record could not be written, so nothing may be answered. */
export class AccountReadNotRecordedError extends Error {
  constructor() {
    super("The Account read could not be recorded.");
    this.name = "AccountReadNotRecordedError";
  }
}

/**
 * Appends one succeeded `account.lookup` or `account.directory.read` record, in its own transaction,
 * and returns only once it is committed. Throws {@link AccountReadNotRecordedError} otherwise: the
 * caller answers `503` and discloses nothing. Only the fields ADR 0097 names are ever written: never
 * an email, a search text, a display name, or the Accounts a list returned.
 */
export async function recordAccountRead(
  pool: AccountReadAuditPool,
  input: AccountReadAuditInput,
): Promise<void> {
  const actor: SecurityAuditActor = { id: input.actor, kind: "account" };
  const record = input.record;
  const fields =
    record.kind === "lookup"
      ? { action: "account.lookup" as const, metadata: { found: record.found } }
      : record.kind === "list"
        ? {
            action: "account.directory.read" as const,
            metadata: {
              operation: "list",
              returned: record.returned,
              searched: record.searched,
              statusFiltered: record.statusFiltered,
            },
          }
        : {
            action: "account.directory.read" as const,
            metadata: { found: record.account !== undefined, operation: "detail" },
            ...(record.account === undefined
              ? {}
              : { subjectAccountId: record.account, targetId: record.account }),
          };
  let client: AccountReadAuditClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    try {
      await appendSecurityAuditRecordWith(client, {
        ...securityAuditContextFields(input.audit),
        actor,
        ...fields,
      });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  } catch {
    throw new AccountReadNotRecordedError();
  } finally {
    client?.release();
  }
}
