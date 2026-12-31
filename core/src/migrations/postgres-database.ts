import { randomBytes } from "node:crypto";
import { Client, type ClientConfig, type QueryResultRow } from "pg";
import {
  checkSecurityAuditIntegrity,
  summarizeSecurityAuditIntegrityProblem,
} from "../audit/integrity.js";
import { appendSecurityAuditRecordWith } from "../audit/writer.js";
import {
  moduleIdOfTablePrefix,
  moduleLoginRoleMarker,
  moduleLoginRoleName,
} from "../database/module-roles.js";
import {
  CORE_TRIGGER_MANIFEST,
  createPrivilegeReconciliationSql,
  normalizeModulePrefixes,
} from "../database/privileges.js";
import { readDatabaseRoleDiagnosisOn } from "../database/role-diagnosis.js";
import {
  type DatabaseTransportPolicy,
  databaseTlsConnectionOptions,
} from "../database/transport.js";
import { ownerRightsFindings, privilegeDifferences } from "../diagnostics/database-role-checks.js";
import type {
  AppliedMigrationRecord,
  MigrationAuditInput,
  MigrationDatabase,
  MigrationDatabaseSession,
  MigrationHistoryInsert,
  MigrationPrivilegePlan,
  MigrationProtectionCheck,
  MigrationTransaction,
} from "./runner.js";

/**
 * One migration's text, contained for execution (database trust boundaries P3): PL/pgSQL `EXECUTE`
 * inside a `DO` block, where PostgreSQL refuses every form of transaction control (`COMMIT`,
 * `ROLLBACK`, `BEGIN`, `SAVEPOINT`, `PREPARE TRANSACTION`, and `COMMIT` in a nested `DO`). The text
 * itself is passed through unchanged, as one dollar-quoted literal. Both quote tags are random, and
 * a tag that occurs in the text is never used: a substring check, not a parser, which is all a
 * dollar-quote's end needs.
 */
export function containMigrationSql(
  sql: string,
  randomTag: () => string = () => randomBytes(12).toString("hex"),
): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const outer = `$ekk_outer_${randomTag()}$`;
    const inner = `$ekk_inner_${randomTag()}$`;
    if (outer !== inner && !sql.includes(outer) && !sql.includes(inner)) {
      return `DO ${outer} BEGIN EXECUTE ${inner}${sql}${inner}; END ${outer}`;
    }
  }
  throw new TypeError("No unused quote tag could be chosen for a migration.");
}

/**
 * The Core-object guard's digest (database trust boundaries P3): the tuple identity (`oid` or key,
 * and `ctid`) of every catalog row that describes one of Core's objects, so any change to one, even
 * one undone within the migration, writes a new row version and changes the digest.
 *
 * - **Core's relations:** every relation named under `ekklesia_core_` in `public`, with their
 *   indexes and toast tables.
 * - **Everything hanging off them:** columns, indexes, triggers (a module's foreign key to a Core
 *   table adds triggers on it), constraints on or referencing them, rules, policies, inheritance,
 *   extended statistics, and sequences.
 * - **Core's functions and types,** in any schema, so an overload elsewhere is seen too.
 * - **All default privileges and role or database settings,** which can change what Core's objects
 *   grant or how they run without touching them.
 */
const CORE_OBJECT_STATE_SQL = `
WITH core_relations AS (
  SELECT c.oid FROM pg_catalog.pg_class AS c
   WHERE c.relname LIKE 'ekklesia\\_core\\_%' AND c.relnamespace = 'public'::regnamespace
), core_classes AS (
  SELECT oid FROM core_relations
  UNION SELECT i.indexrelid FROM pg_catalog.pg_index AS i
         WHERE i.indrelid IN (SELECT oid FROM core_relations)
  UNION SELECT c.reltoastrelid FROM pg_catalog.pg_class AS c
         WHERE c.oid IN (SELECT oid FROM core_relations) AND c.reltoastrelid <> 0
), identities AS (
  SELECT 'class' AS kind, c.oid::text || '/' || c.ctid::text AS identity
    FROM pg_catalog.pg_class AS c WHERE c.oid IN (SELECT oid FROM core_classes)
  UNION ALL SELECT 'attribute', a.attrelid::text || '.' || a.attnum || '/' || a.ctid::text
    FROM pg_catalog.pg_attribute AS a WHERE a.attrelid IN (SELECT oid FROM core_classes)
  UNION ALL SELECT 'index', i.indexrelid::text || '/' || i.ctid::text
    FROM pg_catalog.pg_index AS i WHERE i.indrelid IN (SELECT oid FROM core_relations)
  UNION ALL SELECT 'trigger', t.oid::text || '/' || t.ctid::text
    FROM pg_catalog.pg_trigger AS t WHERE t.tgrelid IN (SELECT oid FROM core_relations)
  UNION ALL SELECT 'constraint', k.oid::text || '/' || k.ctid::text
    FROM pg_catalog.pg_constraint AS k
   WHERE k.conrelid IN (SELECT oid FROM core_relations)
      OR k.confrelid IN (SELECT oid FROM core_relations)
  UNION ALL SELECT 'rewrite', w.oid::text || '/' || w.ctid::text
    FROM pg_catalog.pg_rewrite AS w WHERE w.ev_class IN (SELECT oid FROM core_relations)
  UNION ALL SELECT 'policy', p.oid::text || '/' || p.ctid::text
    FROM pg_catalog.pg_policy AS p WHERE p.polrelid IN (SELECT oid FROM core_relations)
  UNION ALL SELECT 'inherits', h.inhrelid::text || '>' || h.inhparent::text || '/' || h.ctid::text
    FROM pg_catalog.pg_inherits AS h
   WHERE h.inhparent IN (SELECT oid FROM core_relations)
      OR h.inhrelid IN (SELECT oid FROM core_relations)
  UNION ALL SELECT 'statistic', s.oid::text || '/' || s.ctid::text
    FROM pg_catalog.pg_statistic_ext AS s WHERE s.stxrelid IN (SELECT oid FROM core_relations)
  UNION ALL SELECT 'sequence', q.seqrelid::text || '/' || q.ctid::text
    FROM pg_catalog.pg_sequence AS q WHERE q.seqrelid IN (SELECT oid FROM core_classes)
  UNION ALL SELECT 'function', p.oid::text || '/' || p.ctid::text
    FROM pg_catalog.pg_proc AS p WHERE p.proname LIKE 'ekklesia\\_core\\_%'
  UNION ALL SELECT 'type', t.oid::text || '/' || t.ctid::text
    FROM pg_catalog.pg_type AS t
   WHERE t.typname LIKE 'ekklesia\\_core\\_%' OR t.typname LIKE '\\_ekklesia\\_core\\_%'
  UNION ALL SELECT 'default-privileges', d.oid::text || '/' || d.ctid::text
    FROM pg_catalog.pg_default_acl AS d
  UNION ALL SELECT 'setting', s.setdatabase::text || ':' || s.setrole::text || '/' || s.ctid::text
    FROM pg_catalog.pg_db_role_setting AS s
)
SELECT count(*)::int AS rows,
       md5(string_agg(kind || ':' || identity, ',' ORDER BY kind, identity)) AS digest
  FROM identities`;

/**
 * User triggers that can defer to commit, on any relation, except Core's own (`$1`, the release's
 * `CORE_TRIGGER_MANIFEST` as `table.trigger`). By the manifest, not by the table's name: a module
 * table renamed into Core's namespace keeps its queued events.
 */
const DEFERRABLE_MODULE_TRIGGERS_SQL = `
SELECT t.tgname::text AS trigger, c.relname::text AS relation
  FROM pg_catalog.pg_trigger AS t
  JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
 WHERE NOT t.tgisinternal AND t.tgdeferrable
   AND (c.relname::text || '.' || t.tgname::text) <> ALL ($1::text[])
 ORDER BY c.relname, t.tgname`;

/**
 * The session state P3's reads run in (`#guardRead`): a savepoint, then the login role, a fixed path,
 * and standard string literals, all undone by rolling back to the savepoint.
 */
const GUARD_READ_SAVEPOINT = "ekklesia_migration_guard";
const GUARD_READ_BEGIN_SQL = [
  `SAVEPOINT ${GUARD_READ_SAVEPOINT}`,
  "SET LOCAL ROLE NONE",
  "SET LOCAL search_path = pg_catalog, public, pg_temp",
  "SET LOCAL standard_conforming_strings = on",
].join("; ");
const GUARD_READ_END_SQL = `ROLLBACK TO SAVEPOINT ${GUARD_READ_SAVEPOINT}; RELEASE SAVEPOINT ${GUARD_READ_SAVEPOINT}`;

const historyTableSchema = "public";
const historyTableName = "ekklesia_core_migrations";
const advisoryLockNamespace = 1_162_562_380;
const advisoryLockKey = 1_296_648_018;
const advisoryLockPollIntervalMs = 50;
const maximumPostgresTimeoutMs = 2_147_483_647;

const createHistoryTableSql = `
  CREATE TABLE IF NOT EXISTS "public"."ekklesia_core_migrations" (
    "applied_order" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    "identity" text NOT NULL UNIQUE,
    "module_id" text NOT NULL,
    "migration_tag" text NOT NULL,
    "migration_index" integer NOT NULL,
    "checksum" text NOT NULL,
    "applied_at" timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE ("module_id", "migration_tag"),
    UNIQUE ("module_id", "migration_index")
  )
`;

const readHistorySql = `
  SELECT
    "applied_order",
    "identity",
    "module_id",
    "migration_tag",
    "migration_index",
    "checksum",
    "applied_at"
  FROM "public"."ekklesia_core_migrations"
  ORDER BY "applied_order" ASC
`;

const insertHistorySql = `
  INSERT INTO "public"."ekklesia_core_migrations" (
    "identity",
    "module_id",
    "migration_tag",
    "migration_index",
    "checksum"
  )
  VALUES ($1, $2, $3, $4, $5)
`;

export type PostgresMigrationDatabaseErrorCode =
  | "POSTGRES_MIGRATION_CONFIGURATION_INVALID"
  | "POSTGRES_MIGRATION_CONNECTION_FAILED"
  | "POSTGRES_MIGRATION_EXECUTION_FAILED"
  | "POSTGRES_MIGRATION_GUARD_FAILED"
  | "POSTGRES_MIGRATION_HISTORY_READ_FAILED"
  | "POSTGRES_MIGRATION_HISTORY_WRITE_FAILED"
  | "POSTGRES_MIGRATION_LOCK_FAILED"
  | "POSTGRES_MIGRATION_PRIVILEGES_FAILED"
  | "POSTGRES_MIGRATION_MODULE_ROLES_MISSING"
  | "POSTGRES_MIGRATION_SEALER_ROLE_MISSING"
  | "POSTGRES_MIGRATION_ROLE_INVALID"
  | "POSTGRES_MIGRATION_SESSION_CLOSE_FAILED"
  | "POSTGRES_MIGRATION_TRANSACTION_FAILED"
  | "POSTGRES_MIGRATION_TRANSACTION_LOST";

export class PostgresMigrationDatabaseError extends Error {
  readonly code: PostgresMigrationDatabaseErrorCode;

  constructor(code: PostgresMigrationDatabaseErrorCode, message: string) {
    super(message);
    this.name = "PostgresMigrationDatabaseError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * The platform's fixed migration connection deadline, applied when a caller does not narrow it.
 * Lives here, at the one construction boundary every migration command shares, so a future CLI
 * call site cannot silently omit it.
 */
export const MIGRATION_CONNECTION_TIMEOUT_MS = 10_000;

/**
 * The platform's fixed migration operation deadline: both `pg`'s client-side `query_timeout` and
 * PostgreSQL's own server-side `statement_timeout`. The client-side value bounds a query whose
 * response never arrives; the server-side value bounds work the server is actually doing. Applied
 * to every statement the session issues — history reads, advisory-lock queries, transaction
 * control, migration SQL, and history writes.
 */
export const MIGRATION_OPERATION_TIMEOUT_MS = 10_000;

/**
 * Connection-string parameters that must not reach the pinned driver, established by measuring the
 * installed `pg@8.22.0`/`pg-connection-string@2.14.0` against a real PostgreSQL and a real
 * blackhole listener rather than by reading the merge and assuming.
 *
 * `ConnectionParameters` merges as `Object.assign({}, config, parse(config.connectionString))` and
 * `pg-connection-string` retains *arbitrary* query keys, so any of these lands in the driver's
 * configuration. What each one actually does differs, and only the first genuinely weakens policy:
 *
 * - `statement_timeout` — **wins outright.** `?statement_timeout=0` produced a server-reported
 *   `statement_timeout` of `0` (disabled) and `?statement_timeout=900000` produced `15min`, against
 *   an explicit `statement_timeout: 10000`. This is the one real downgrade.
 * - `query_timeout` — overrides the explicit field, but does not weaken the bound; it breaks the
 *   client. `client.query` computes its read timer as
 *   `queryConfig.query_timeout || connectionParameters.query_timeout`, and the parsed URL value is
 *   the *string* `"0"` — truthy — so every query gets a 0 ms read timer and fails
 *   nondeterministically with `Query read timeout`. Rejected so an operator gets a fixed
 *   configuration error instead of intermittent, unexplained query failures.
 * - `connectionTimeoutMillis` — pollutes `ConnectionParameters.connect_timeout` (10 → `0` or `900`
 *   seconds), but that field is only consumed by `getLibpqConnectionString()`, which the pure-JS
 *   client never calls. Measured against a blackhole listener, the effective connect timer is
 *   **unchanged**: an explicit 500 ms still expired at ~500 ms with `?connectionTimeoutMillis=0`
 *   and with `=900000`. Rejected as unsupported and as defense in depth — no legitimate
 *   `DATABASE_URL` carries a driver option, and the polluted value would take effect on the native
 *   binding — not because it currently defeats the deadline.
 * - `connect_timeout` — no effect at all: `ConnectionParameters` recomputes it from
 *   `connectionTimeoutMillis`, so `?connect_timeout=0` left it at the derived `10`. Rejected as
 *   unsupported; earlier revisions of this comment wrongly claimed it overrode the explicit field.
 * - `options` carrying `statement_timeout` — measured **not** to override the named startup
 *   parameter: `?options=-c statement_timeout=0`, `=900s`, and a backslash-escaped spelling all
 *   still produced `10s`, as did an inherited `PGOPTIONS`. Rejected as unsupported rather than
 *   because it wins.
 *
 * Deliberately narrow: unrelated parameters (`application_name`, and anything else that does not
 * name a timeout this boundary selects) are untouched. `PGCONNECT_TIMEOUT` needs no handling — the
 * driver consults it only when `connectionTimeoutMillis` is `undefined`, and this boundary always
 * sets it; an inherited `PGCONNECT_TIMEOUT=0` was measured to change nothing.
 */
const CONFLICTING_TIMEOUT_PARAMETERS = Object.freeze([
  "connect_timeout",
  "connectiontimeoutmillis",
  "query_timeout",
  "statement_timeout",
]);

function assertNoConflictingTimeoutParameters(connectionString: string): void {
  let search: URLSearchParams;
  try {
    search = new URL(connectionString).searchParams;
  } catch {
    throw databaseError(
      "POSTGRES_MIGRATION_CONFIGURATION_INVALID",
      "The PostgreSQL database URL is invalid.",
    );
  }
  for (const [rawKey, rawValue] of search.entries()) {
    const key = rawKey.toLowerCase();
    if (CONFLICTING_TIMEOUT_PARAMETERS.includes(key)) {
      throw databaseError(
        "POSTGRES_MIGRATION_CONFIGURATION_INVALID",
        "The PostgreSQL database URL must not set a connection or statement timeout.",
      );
    }
    if (key === "options" && rawValue.toLowerCase().includes("statement_timeout")) {
      throw databaseError(
        "POSTGRES_MIGRATION_CONFIGURATION_INVALID",
        "The PostgreSQL database URL must not set a connection or statement timeout.",
      );
    }
  }
}

export interface PostgresMigrationDatabaseOptions {
  /** Omitted means `MIGRATION_CONNECTION_TIMEOUT_MS`. Tests may narrow it; nothing disables it. */
  readonly connectionTimeoutMs?: number;
  /** Omitted means `MIGRATION_OPERATION_TIMEOUT_MS`. Tests may narrow it; nothing disables it. */
  readonly operationTimeoutMs?: number;
  /** The validated transport policy (`core/src/database/transport.js`). Every production executable
   * that plans or applies migrations passes one; omitting it keeps the pre-existing plaintext
   * behavior used by the disposable loopback PostgreSQL harness. */
  readonly transport?: DatabaseTransportPolicy;
}

interface HistoryExistenceRow extends QueryResultRow {
  readonly relation_kind: string;
}

interface HistoryRow extends QueryResultRow {
  readonly applied_at: Date | string;
  readonly applied_order: number | string;
  readonly checksum: string;
  readonly identity: string;
  readonly migration_index: number;
  readonly migration_tag: string;
  readonly module_id: string;
}

interface RoleIdentityRow extends QueryResultRow {
  readonly current_role: string;
  readonly session_role: string;
  readonly superuser: boolean;
}

interface AdvisoryLockRow extends QueryResultRow {
  readonly acquired: boolean;
}

interface AdvisoryUnlockRow extends QueryResultRow {
  readonly released: boolean;
}

function databaseError(
  code: PostgresMigrationDatabaseErrorCode,
  message: string,
): PostgresMigrationDatabaseError {
  return new PostgresMigrationDatabaseError(code, message);
}

function validateConnectionString(connectionString: string | undefined): string {
  if (typeof connectionString !== "string" || connectionString.trim() === "") {
    throw databaseError(
      "POSTGRES_MIGRATION_CONFIGURATION_INVALID",
      "A PostgreSQL database URL is required.",
    );
  }

  try {
    const url = new URL(connectionString);
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
      throw new Error("unsupported protocol");
    }
  } catch {
    throw databaseError(
      "POSTGRES_MIGRATION_CONFIGURATION_INVALID",
      "The PostgreSQL database URL is invalid.",
    );
  }

  return connectionString;
}

function invalidConfiguration(message: string): PostgresMigrationDatabaseError {
  return databaseError("POSTGRES_MIGRATION_CONFIGURATION_INVALID", message);
}

function validateTimeout(value: unknown, message: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > maximumPostgresTimeoutMs
  ) {
    throw invalidConfiguration(message);
  }
  return value;
}

function createClientConfig(
  connectionString: string,
  options: PostgresMigrationDatabaseOptions | undefined,
): ClientConfig {
  if (
    options !== undefined &&
    (typeof options !== "object" || options === null || Array.isArray(options))
  ) {
    throw invalidConfiguration("The PostgreSQL migration database options are invalid.");
  }

  let connectionTimeoutMs: unknown;
  let operationTimeoutMs: unknown;
  try {
    connectionTimeoutMs = options?.connectionTimeoutMs;
    operationTimeoutMs = options?.operationTimeoutMs;
  } catch {
    throw invalidConfiguration("The PostgreSQL migration database options are invalid.");
  }

  // Defaults are applied here, at the shared construction boundary, so every migration command
  // inherits a finite deadline without having to remember to ask for one.
  const validatedConnectionTimeoutMs =
    validateTimeout(connectionTimeoutMs, "The PostgreSQL connection timeout is invalid.") ??
    MIGRATION_CONNECTION_TIMEOUT_MS;
  const validatedOperationTimeoutMs =
    validateTimeout(operationTimeoutMs, "The PostgreSQL operation timeout is invalid.") ??
    MIGRATION_OPERATION_TIMEOUT_MS;

  // The URL must not be able to weaken what was just selected.
  assertNoConflictingTimeoutParameters(connectionString);

  // Also rejects a URL carrying its own TLS parameters, so `pg`'s connection-string precedence
  // can never silently replace this policy with a weaker one.
  const ssl =
    options?.transport === undefined
      ? undefined
      : databaseTlsConnectionOptions(connectionString, options.transport);

  return {
    connectionString,
    connectionTimeoutMillis: validatedConnectionTimeoutMs,
    query_timeout: validatedOperationTimeoutMs,
    ...(ssl === undefined ? {} : { ssl }),
    statement_timeout: validatedOperationTimeoutMs,
  };
}

function isPostgresMigrationDatabaseError(error: unknown): error is PostgresMigrationDatabaseError {
  return error instanceof PostgresMigrationDatabaseError;
}

function parseAppliedOrder(value: number | string): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseAppliedAt(value: Date | string): string | undefined {
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function toAppliedMigrationRecord(row: HistoryRow): AppliedMigrationRecord {
  const appliedOrder = parseAppliedOrder(row.applied_order);
  const appliedAt = parseAppliedAt(row.applied_at);
  if (
    appliedOrder === undefined ||
    appliedAt === undefined ||
    typeof row.identity !== "string" ||
    typeof row.module_id !== "string" ||
    typeof row.migration_tag !== "string" ||
    !Number.isSafeInteger(row.migration_index) ||
    typeof row.checksum !== "string"
  ) {
    throw databaseError(
      "POSTGRES_MIGRATION_HISTORY_READ_FAILED",
      "The Core migration history could not be read.",
    );
  }

  return Object.freeze({
    appliedAt,
    appliedOrder,
    checksum: row.checksum,
    identity: row.identity,
    index: row.migration_index,
    moduleId: row.module_id,
    tag: row.migration_tag,
  });
}

async function pause(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

class PostgresMigrationDatabaseSession implements MigrationDatabaseSession {
  readonly #client: Client;
  #closed = false;
  #lockHeld = false;
  #transactionActive = false;
  /** The migration transaction's id, read right after `BEGIN` (P3's transaction-identity check). */
  #transactionId: string | undefined;

  constructor(client: Client) {
    this.#client = client;
  }

  async readAppliedMigrations(): Promise<readonly AppliedMigrationRecord[]> {
    this.#assertOpen("POSTGRES_MIGRATION_HISTORY_READ_FAILED");

    try {
      const existence = await this.#client.query<HistoryExistenceRow>(
        `
          SELECT relation.relkind AS relation_kind
          FROM pg_catalog.pg_class AS relation
          INNER JOIN pg_catalog.pg_namespace AS namespace
            ON namespace.oid = relation.relnamespace
          WHERE namespace.nspname = $1 AND relation.relname = $2
        `,
        [historyTableSchema, historyTableName],
      );
      const relationKind = existence.rows[0]?.relation_kind;
      if (relationKind === undefined) {
        return Object.freeze([]);
      }
      if (relationKind !== "r") {
        throw databaseError(
          "POSTGRES_MIGRATION_HISTORY_READ_FAILED",
          "The Core migration history could not be read.",
        );
      }

      const result = await this.#client.query<HistoryRow>(readHistorySql);
      return Object.freeze(result.rows.map(toAppliedMigrationRecord));
    } catch (error) {
      if (isPostgresMigrationDatabaseError(error)) {
        throw error;
      }
      throw databaseError(
        "POSTGRES_MIGRATION_HISTORY_READ_FAILED",
        "The Core migration history could not be read.",
      );
    }
  }

  async acquireMigrationLock(timeoutMs: number): Promise<boolean> {
    this.#assertOpen("POSTGRES_MIGRATION_LOCK_FAILED");
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > 2_147_483_647) {
      throw databaseError(
        "POSTGRES_MIGRATION_LOCK_FAILED",
        "The migration lock timeout is invalid.",
      );
    }
    if (this.#lockHeld) {
      return true;
    }

    const deadline = performance.now() + timeoutMs;
    try {
      while (true) {
        const result = await this.#client.query<AdvisoryLockRow>(
          "SELECT pg_try_advisory_lock($1::integer, $2::integer) AS acquired",
          [advisoryLockNamespace, advisoryLockKey],
        );
        const acquired = result.rows[0]?.acquired;
        if (typeof acquired !== "boolean") {
          throw databaseError(
            "POSTGRES_MIGRATION_LOCK_FAILED",
            "The migration advisory lock could not be acquired.",
          );
        }
        if (acquired) {
          this.#lockHeld = true;
          return true;
        }

        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          return false;
        }
        await pause(Math.min(advisoryLockPollIntervalMs, remaining));
      }
    } catch (error) {
      if (isPostgresMigrationDatabaseError(error)) {
        throw error;
      }
      throw databaseError(
        "POSTGRES_MIGRATION_LOCK_FAILED",
        "The migration advisory lock could not be acquired.",
      );
    }
  }

  async releaseMigrationLock(): Promise<void> {
    this.#assertOpen("POSTGRES_MIGRATION_LOCK_FAILED");
    if (!this.#lockHeld) {
      return;
    }

    try {
      const result = await this.#client.query<AdvisoryUnlockRow>(
        "SELECT pg_advisory_unlock($1::integer, $2::integer) AS released",
        [advisoryLockNamespace, advisoryLockKey],
      );
      if (result.rows[0]?.released !== true) {
        throw databaseError(
          "POSTGRES_MIGRATION_LOCK_FAILED",
          "The migration advisory lock could not be released.",
        );
      }
      this.#lockHeld = false;
    } catch (error) {
      if (isPostgresMigrationDatabaseError(error)) {
        throw error;
      }
      throw databaseError(
        "POSTGRES_MIGRATION_LOCK_FAILED",
        "The migration advisory lock could not be released.",
      );
    }
  }

  /**
   * The run's `migrations.apply` records, appended through the audit's one append function as the
   * migration connection's role (ADR 0084: the owner, who owns that function). Before the run that
   * creates the audit store there is nowhere to record, so nothing is; from then on every run is.
   */
  async #recordAppliedMigrations(input: MigrationAuditInput): Promise<void> {
    const present = await this.#client.query<{ present: boolean }>(
      "SELECT to_regprocedure('public.ekklesia_core_security_audit_append(jsonb)') IS NOT NULL AS present",
    );
    if (present.rows[0]?.present !== true) {
      return;
    }
    for (const migration of input.migrations) {
      await appendSecurityAuditRecordWith(this.#client, {
        action: "migrations.apply",
        actor: { kind: "operator" },
        authority: "operator",
        ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
        metadata: { migration: migration.identity, moduleId: migration.moduleId },
      });
    }
  }

  async transaction<T>(operation: (transaction: MigrationTransaction) => Promise<T>): Promise<T> {
    this.#assertOpen("POSTGRES_MIGRATION_TRANSACTION_FAILED");
    if (this.#transactionActive) {
      throw databaseError(
        "POSTGRES_MIGRATION_TRANSACTION_FAILED",
        "Nested migration transactions are not supported.",
      );
    }

    this.#transactionActive = true;
    try {
      await this.#client.query("BEGIN");
      this.#transactionId = await this.#readTransactionId();
    } catch {
      await this.#client.query("ROLLBACK").catch(() => undefined);
      this.#transactionActive = false;
      throw databaseError(
        "POSTGRES_MIGRATION_TRANSACTION_FAILED",
        "The migration transaction could not be started.",
      );
    }

    const transaction = Object.freeze<MigrationTransaction>({
      ensureHistoryTable: async () => this.#ensureHistoryTable(),
      executeMigrationSql: async (sql) => this.#executeMigrationSql(sql),
      insertAppliedMigration: async (migration) => this.#insertAppliedMigration(migration),
      assertMigrationRole: async (plan) => this.#assertMigrationRole(plan),
      reconcilePrivileges: async (plan) => this.#reconcilePrivileges(plan),
      recordAppliedMigrations: async (input) => this.#recordAppliedMigrations(input),
      findDeferrableModuleTriggers: async () => this.#findDeferrableModuleTriggers(),
      readCoreObjectState: async () => this.#readCoreObjectState(),
      findDisallowedModuleObjects: async (prefixes) => this.#findDisallowedModuleObjects(prefixes),
      verifyProtections: async (input) => this.#verifyProtections(input),
    });

    try {
      const result = await operation(transaction);
      await this.#client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await this.#client.query("ROLLBACK");
      } catch {
        throw databaseError(
          "POSTGRES_MIGRATION_TRANSACTION_FAILED",
          "The migration transaction could not be rolled back.",
        );
      }
      if (isPostgresMigrationDatabaseError(error)) {
        throw error;
      }
      throw databaseError(
        "POSTGRES_MIGRATION_TRANSACTION_FAILED",
        "The migration transaction failed.",
      );
    } finally {
      this.#transactionActive = false;
      this.#transactionId = undefined;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }

    let cleanupFailed = false;
    if (this.#lockHeld) {
      try {
        const result = await this.#client.query<AdvisoryUnlockRow>(
          "SELECT pg_advisory_unlock($1::integer, $2::integer) AS released",
          [advisoryLockNamespace, advisoryLockKey],
        );
        cleanupFailed = result.rows[0]?.released !== true;
      } catch {
        cleanupFailed = true;
      }
    }

    try {
      await this.#client.end();
    } catch {
      cleanupFailed = true;
    } finally {
      this.#closed = true;
      this.#lockHeld = false;
      this.#transactionActive = false;
    }

    if (cleanupFailed) {
      throw databaseError(
        "POSTGRES_MIGRATION_SESSION_CLOSE_FAILED",
        "The PostgreSQL migration session could not be closed cleanly.",
      );
    }
  }

  async #ensureHistoryTable(): Promise<void> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_HISTORY_WRITE_FAILED");
    try {
      await this.#client.query(createHistoryTableSql);
    } catch {
      throw databaseError(
        "POSTGRES_MIGRATION_HISTORY_WRITE_FAILED",
        "The Core migration history table could not be created.",
      );
    }
  }

  /**
   * Sends one migration's complete SQL to PostgreSQL in a single simple-query call — no values, no
   * prepared-statement name, no rewriting of its text — so the server performs all SQL parsing and
   * the packaged bytes are what actually execute.
   *
   * **Contained** (database trust boundaries P3): the text runs through PL/pgSQL `EXECUTE`, inside a
   * `DO` block ({@link containMigrationSql}), where PostgreSQL refuses every form of transaction
   * control. A migration can therefore never commit the work before it, or run outside the runner's
   * transaction. Afterwards the transaction's id is read again, and must be the one `BEGIN` started.
   */
  async #executeMigrationSql(sql: string): Promise<void> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_EXECUTION_FAILED");
    try {
      await this.#client.query(containMigrationSql(sql));
    } catch {
      throw databaseError("POSTGRES_MIGRATION_EXECUTION_FAILED", "A module migration failed.");
    }
    let current: string | undefined;
    try {
      current = await this.#readTransactionId();
    } catch {
      current = undefined;
    }
    if (current === undefined || current !== this.#transactionId) {
      throw databaseError(
        "POSTGRES_MIGRATION_TRANSACTION_LOST",
        "A migration left the migration's transaction.",
      );
    }
  }

  /**
   * Deferrable triggers that are not Core's (P3): a deferred one runs a module's function at
   * `COMMIT`, as the owner, after every check. Core's own, which defer the audit's capture to commit
   * by design (ADR 0080 §5), are in its trigger manifest and not listed.
   */
  async #findDeferrableModuleTriggers(): Promise<readonly string[]> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_GUARD_FAILED");
    try {
      const result = await this.#guardRead(() =>
        this.#client.query<{ trigger: string; relation: string }>(DEFERRABLE_MODULE_TRIGGERS_SQL, [
          [...CORE_TRIGGER_MANIFEST],
        ]),
      );
      return Object.freeze(
        result.rows.map(
          (row) =>
            `Deferrable constraint trigger ${row.trigger} on ${row.relation}: it would run at commit, after the migration's checks.`,
        ),
      );
    } catch {
      throw databaseError(
        "POSTGRES_MIGRATION_GUARD_FAILED",
        "The database's triggers could not be read for the migration guard.",
      );
    }
  }

  async #readTransactionId(): Promise<string> {
    const result = await this.#client.query<{ id: string }>(
      "SELECT pg_catalog.pg_current_xact_id()::text AS id",
    );
    const id = result.rows[0]?.id;
    if (typeof id !== "string" || id === "") {
      throw new TypeError("No transaction id.");
    }
    return id;
  }

  /**
   * Runs one of P3's reads in a subtransaction whose session state the migration cannot have chosen:
   * the login role, the path `pg_catalog, public, pg_temp` (so a function or a temporary relation a
   * migration created can shadow nothing the read names), and standard string literals. Rolling the
   * subtransaction back afterwards restores whatever the migrations set, so the reads change nothing
   * for the migrations that follow. Migration text cannot reach this savepoint: it is contained.
   */
  async #guardRead<T>(read: () => Promise<T>): Promise<T> {
    await this.#client.query(GUARD_READ_BEGIN_SQL);
    try {
      return await read();
    } finally {
      await this.#client.query(GUARD_READ_END_SQL);
    }
  }

  /** The Core-object guard's digest (P3), inside the migration's transaction. */
  async #readCoreObjectState(): Promise<string> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_GUARD_FAILED");
    try {
      const result = await this.#guardRead(() =>
        this.#client.query<{ rows: number; digest: string | null }>(CORE_OBJECT_STATE_SQL),
      );
      const row = result.rows[0];
      return `${row?.rows ?? 0}:${row?.digest ?? ""}`;
    } catch {
      throw databaseError(
        "POSTGRES_MIGRATION_GUARD_FAILED",
        "Core's objects could not be read for the migration guard.",
      );
    }
  }

  /** The allow list (P3, W15): Doctor's owner-rights findings, read inside this transaction. */
  async #findDisallowedModuleObjects(
    modulePrefixes: readonly string[],
  ): Promise<readonly string[]> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_GUARD_FAILED");
    try {
      return ownerRightsFindings(
        await this.#guardRead(() => readDatabaseRoleDiagnosisOn(this.#client)),
        modulePrefixes,
      );
    } catch {
      throw databaseError(
        "POSTGRES_MIGRATION_GUARD_FAILED",
        "The database's objects could not be read for the migration guard.",
      );
    }
  }

  /**
   * Protections intact at commit (P3): #210's integrity check, and in split-role mode Doctor's
   * privilege comparison, inside this transaction after the reconciliation. The runner asks only
   * when the run leaves this release's Core, which both describe. Each problem is a
   * sanitized line: constant names, catalog identifiers, and fixed wording.
   */
  async #verifyProtections(input: MigrationProtectionCheck): Promise<readonly string[]> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_GUARD_FAILED");
    try {
      // The checks read Core's objects by name, as Doctor does. Privilege reconciliation narrowed
      // the transaction's path to `pg_catalog, pg_temp`; the guarded read's path finds `public`.
      return await this.#guardRead(async () => {
        const problems: string[] = [];
        const integrity = await checkSecurityAuditIntegrity(this.#client, undefined, {
          sessionSettings: false,
        });
        problems.push(...integrity.problems.map(summarizeSecurityAuditIntegrityProblem));
        if (input.privileges !== undefined) {
          problems.push(
            ...privilegeDifferences(
              await readDatabaseRoleDiagnosisOn(this.#client),
              input.modulePrefixes,
            ),
          );
        }
        return Object.freeze(problems);
      });
    } catch {
      throw databaseError(
        "POSTGRES_MIGRATION_GUARD_FAILED",
        "The protections could not be read before commit.",
      );
    }
  }

  /**
   * Split-role mode: the session must be the database's owner role, logged in as itself (never a
   * `SET ROLE` away from another login), and not a superuser. A superuser here would create every
   * object as itself, which is exactly what the role split removes, so it is refused rather than
   * tolerated (ADR 0084 §7: nothing falls back to a superuser).
   */
  async #assertMigrationRole(plan: MigrationPrivilegePlan): Promise<void> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_ROLE_INVALID");
    let row: RoleIdentityRow | undefined;
    try {
      const result = await this.#client.query<RoleIdentityRow>(
        `SELECT current_user::text AS current_role, session_user::text AS session_role,
                r.rolsuper AS superuser
           FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user`,
      );
      row = result.rows[0];
    } catch {
      row = undefined;
    }
    if (
      row === undefined ||
      row.current_role !== plan.ownerRole ||
      row.session_role !== plan.ownerRole ||
      row.superuser !== false
    ) {
      throw databaseError(
        "POSTGRES_MIGRATION_ROLE_INVALID",
        "The migration connection is not the database's owner role.",
      );
    }
  }

  async #reconcilePrivileges(plan: MigrationPrivilegePlan): Promise<void> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_PRIVILEGES_FAILED");
    // Named on their own: an installation converted before ADR 0084 P4 has no sealer role until it is
    // provisioned again, nor has a module installed since a login (ADR 0153 §6), and reconciliation
    // would otherwise fail with a message that names nothing.
    const modules = normalizeModulePrefixes(plan.modulePrefixes).map(moduleIdOfTablePrefix);
    let sealerExists: boolean;
    let modulesHaveLogins: boolean;
    try {
      const result = await this.#client.query<{ sealer: boolean; modules: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1) AS sealer,
                NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[]) AS m(login, marker)
                             WHERE NOT EXISTS (
                               SELECT 1 FROM pg_catalog.pg_roles AS r
                                WHERE r.rolname = m.login
                                  AND pg_catalog.shobj_description(r.oid, 'pg_authid') = m.marker)) AS modules`,
        [
          plan.sealerRole,
          modules.map((id) => moduleLoginRoleName(plan.databaseName, id)),
          modules.map((id) => moduleLoginRoleMarker(plan.databaseName, id)),
        ],
      );
      sealerExists = result.rows[0]?.sealer === true;
      modulesHaveLogins = result.rows[0]?.modules === true;
    } catch {
      throw databaseError(
        "POSTGRES_MIGRATION_PRIVILEGES_FAILED",
        "Database privileges could not be reconciled.",
      );
    }
    if (!sealerExists) {
      throw databaseError(
        "POSTGRES_MIGRATION_SEALER_ROLE_MISSING",
        "The audit worker's sealer role does not exist. Provision the database roles again (ADR 0084 P4), then apply migrations; nothing was changed.",
      );
    }
    if (!modulesHaveLogins) {
      throw databaseError(
        "POSTGRES_MIGRATION_MODULE_ROLES_MISSING",
        "An installed module has no database login of its own. Provision the database roles again (ADR 0153), then apply migrations; nothing was changed.",
      );
    }
    try {
      await this.#client.query(
        createPrivilegeReconciliationSql({
          databaseName: plan.databaseName,
          modulePrefixes: plan.modulePrefixes,
          runtimeRole: plan.runtimeRole,
          sealerRole: plan.sealerRole,
        }),
      );
      // Reconciliation narrows the transaction's path to `pg_catalog, pg_temp`, and the path lasts
      // to commit. Core's capture triggers are deferred to commit (ADR 0080 §5) and name Core's
      // functions without a schema, so they need `public` on it: the catalog first, so nothing in
      // `public` shadows a built-in, and `pg_temp` last.
      await this.#client.query(
        "SELECT pg_catalog.set_config('search_path', 'pg_catalog, public, pg_temp', true)",
      );
    } catch {
      throw databaseError(
        "POSTGRES_MIGRATION_PRIVILEGES_FAILED",
        "Database privileges could not be reconciled.",
      );
    }
  }

  async #insertAppliedMigration(migration: MigrationHistoryInsert): Promise<void> {
    this.#assertTransactionActive("POSTGRES_MIGRATION_HISTORY_WRITE_FAILED");
    try {
      await this.#client.query(insertHistorySql, [
        migration.identity,
        migration.moduleId,
        migration.tag,
        migration.index,
        migration.checksum,
      ]);
    } catch {
      throw databaseError(
        "POSTGRES_MIGRATION_HISTORY_WRITE_FAILED",
        "The applied migration could not be recorded.",
      );
    }
  }

  #assertOpen(code: PostgresMigrationDatabaseErrorCode): void {
    if (this.#closed) {
      throw databaseError(code, "The PostgreSQL migration session is closed.");
    }
  }

  #assertTransactionActive(code: PostgresMigrationDatabaseErrorCode): void {
    if (!this.#transactionActive) {
      throw databaseError(code, "A migration transaction is not active.");
    }
  }
}

export function createPostgresMigrationDatabase(
  connectionString: string | undefined,
  options?: PostgresMigrationDatabaseOptions,
): MigrationDatabase {
  const validatedConnectionString = validateConnectionString(connectionString);
  const clientConfig = createClientConfig(validatedConnectionString, options);

  return Object.freeze({
    async openSession(): Promise<MigrationDatabaseSession> {
      const client = new Client(clientConfig);
      client.on("error", () => undefined);
      try {
        await client.connect();
      } catch {
        try {
          await client.end();
        } catch {
          // The public error stays fixed even when driver cleanup also fails.
        }
        throw databaseError(
          "POSTGRES_MIGRATION_CONNECTION_FAILED",
          "The PostgreSQL migration connection could not be established.",
        );
      }
      return new PostgresMigrationDatabaseSession(client);
    },
  });
}
