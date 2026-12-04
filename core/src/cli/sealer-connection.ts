import {
  assertDatabaseName,
  DATABASE_ROLE_MARKER_PREFIX,
  databaseRoleNames,
} from "../database/roles.js";

// Deliberately self-contained: the audit worker imports this, and its import graph must reach no
// module code (core/tests/security-audit-checkpoints.test.ts), so nothing here comes from the
// migration commands, which discover modules.
type Environment = Readonly<Record<string, string | undefined>>;

/** The owner role's variable (`MIGRATION_DATABASE_URL_VARIABLE`), named here without importing it. */
const MIGRATION_DATABASE_URL_VARIABLE = "EKKLESIA_MIGRATION_DATABASE_URL";

/**
 * The connection the audit worker and the commands run in its service use (ADR 0084 §6, P4).
 *
 * - **Split-role mode**, when `EKKLESIA_SEALER_DATABASE_URL` is set: that connection, which must be
 *   the sealer role D2 derives from its database. It is the audit worker's own credential, kept in
 *   the reference deployment's `audit.env` and in development's `.env.audit`, never in the API's
 *   environment. `DATABASE_URL` is not used at all.
 * - **Single-role mode** otherwise: `DATABASE_URL`, an installation not yet converted to the
 *   database roles, exactly as the migration commands do. It is refused when it names the runtime or
 *   the owner role of a converted installation: the worker never runs with the API's credential, and
 *   never with the owner's.
 *
 * Never a fallback between the two: a set but unusable sealer URL is an error, not a reason to try
 * `DATABASE_URL`, and nothing retries a refused statement with another credential.
 *
 * The URL is only read for an early, clear refusal. A URL can name a user in more than one place
 * (`pg` lets a `?user=` query parameter replace the one before `@`, and an empty one falls back to
 * `PGUSER`), so a URL with a `user` parameter or no user name is refused outright, and what decides is
 * the connected session itself: `verifySealerSession` runs before either job starts.
 */
export const SEALER_DATABASE_URL_VARIABLE = "EKKLESIA_SEALER_DATABASE_URL";

export class SealerConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealerConnectionError";
    // No cause and no value: a URL or password never reaches a message or a stack.
    this.stack = `${this.name}: ${this.message}`;
  }
}

export interface SealerConnection {
  readonly databaseUrl: string;
  /** `sealer`: the audit worker's own role. `single-role`: an installation not yet converted. */
  readonly mode: "sealer" | "single-role";
}

function userOf(databaseUrl: string, variable: string): { user: string; database: string } {
  let user: string;
  try {
    const parsed = new URL(databaseUrl);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new TypeError("Unsupported protocol.");
    }
    user = decodeURIComponent(parsed.username);
    if (parsed.searchParams.has("user")) {
      throw new SealerConnectionError(
        `${variable} names its user in a query parameter. Put the user name before the @, once.`,
      );
    }
  } catch (error) {
    if (error instanceof SealerConnectionError) {
      throw error;
    }
    throw new SealerConnectionError(`${variable} is not a valid PostgreSQL URL.`);
  }
  if (user === "") {
    throw new SealerConnectionError(`${variable} names no user. Put the user name before the @.`);
  }
  let database: string;
  try {
    database = assertDatabaseName(
      decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//u, "")),
    );
  } catch {
    throw new SealerConnectionError(`${variable} does not name a usable database.`);
  }
  return { user, database };
}

export function resolveSealerConnection(environment: Environment = process.env): SealerConnection {
  const migration = environment[MIGRATION_DATABASE_URL_VARIABLE];
  if (migration !== undefined && migration.trim() !== "") {
    throw new SealerConnectionError(
      `${MIGRATION_DATABASE_URL_VARIABLE} is in this process's environment. The audit worker never holds the owner role's credential (ADR 0084 §6).`,
    );
  }
  const sealerUrl = environment[SEALER_DATABASE_URL_VARIABLE];
  if (sealerUrl !== undefined && sealerUrl.trim() !== "") {
    const { user, database } = userOf(sealerUrl, SEALER_DATABASE_URL_VARIABLE);
    const names = databaseRoleNames(database);
    if (user !== names.sealer) {
      throw new SealerConnectionError(
        `${SEALER_DATABASE_URL_VARIABLE} must connect as the sealer role ${names.sealer}, derived from database ${database} (ADR 0084 D2).`,
      );
    }
    return Object.freeze({ databaseUrl: sealerUrl, mode: "sealer" });
  }
  const databaseUrl = environment.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl.trim() === "") {
    throw new SealerConnectionError(
      `Neither ${SEALER_DATABASE_URL_VARIABLE} nor DATABASE_URL is configured.`,
    );
  }
  const { user, database } = userOf(databaseUrl, "DATABASE_URL");
  const names = databaseRoleNames(database);
  if (user === names.runtime || user === names.owner || user === names.sealer) {
    throw new SealerConnectionError(
      `DATABASE_URL connects as ${user}, a role of an installation converted to the database roles. The audit worker connects as the sealer role ${names.sealer} through ${SEALER_DATABASE_URL_VARIABLE} (ADR 0084 P4), never with the API's or the owner's credential.`,
    );
  }
  return Object.freeze({ databaseUrl, mode: "single-role" });
}

/** What `verifySealerSession` needs: one query on the connection the worker will use. */
export interface SealerSessionQueryable {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

/**
 * Checks the connected session, not the URL, before the audit worker starts either job (ADR 0084 P4).
 *
 * - **Sealer mode:** the session is the sealer role derived from the database it is connected to,
 *   logged in as itself (no `SET ROLE`), and not a superuser.
 * - **Single-role mode:** the database has not been converted to the database roles: no role carries
 *   this database's owner or sealer marker, the same test Doctor's `database.roles` uses. A superuser
 *   is accepted here, as an unconverted installation's one role usually is; on a converted
 *   installation it is refused, like the runtime and owner roles.
 *
 * Throws `SealerConnectionError` with a fixed message when the session is the wrong one. Any other
 * error (the database unreachable) is the caller's to retry: it says nothing about the credential.
 */
export async function verifySealerSession(
  session: SealerSessionQueryable,
  connection: SealerConnection,
): Promise<void> {
  const result = await session.query(
    `SELECT current_database()::text AS database, current_user::text AS role,
            session_user::text AS login, r.rolsuper AS superuser,
            EXISTS (SELECT 1 FROM pg_catalog.pg_roles AS m
                     WHERE pg_catalog.shobj_description(m.oid, 'pg_authid') IN (
                       $1::text || 'purpose=owner; database=' || current_database(),
                       $1::text || 'purpose=sealer; database=' || current_database())) AS converted
       FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user`,
    [DATABASE_ROLE_MARKER_PREFIX],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new SealerConnectionError("The audit worker could not read which role it connected as.");
  }
  if (connection.mode === "sealer") {
    const expected = databaseRoleNames(assertDatabaseName(String(row.database))).sealer;
    if (row.role !== expected || row.login !== expected || row.superuser === true) {
      throw new SealerConnectionError(
        `${SEALER_DATABASE_URL_VARIABLE} did not connect as the sealer role ${expected}: the session is another role. Give the audit worker the sealer role's own credential (ADR 0084 P4).`,
      );
    }
    return;
  }
  if (row.converted === true) {
    throw new SealerConnectionError(
      `DATABASE_URL connects to a database converted to the database roles, as a role other than its sealer. The audit worker connects as the sealer role through ${SEALER_DATABASE_URL_VARIABLE} (ADR 0084 P4), never with the API's, the owner's, or a superuser's credential.`,
    );
  }
}
