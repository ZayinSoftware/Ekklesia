import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, type QueryResultRow } from "pg";

/**
 * The upgrade-path harness (Stage 2 implementation plan, task 1), shared by every test that upgrades a
 * frozen release fixture: load one, restore it into disposable PostgreSQL, and compare what the
 * upgrade did to its schema and rows.
 *
 * A fixture is a `pg_dump` of a database the **released** code wrote, plus `fixture.json` describing
 * what is in it (see `core/tests/fixtures/upgrade-0.2.8/README.md`). It is never regenerated: a later
 * release adds its own fixture beside it.
 */

const repositoryRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
);

export function upgradeFixtureDirectory(release: string): string {
  return path.join(repositoryRoot, "core", "tests", "fixtures", `upgrade-${release}`);
}

export interface UpgradeFixtureAccount {
  readonly email: string;
  readonly password: string;
  readonly name: string;
  readonly userId: string;
}

export interface UpgradeFixtureDecision {
  readonly principal: string;
  readonly permission: string;
  readonly baseline: "public" | "authenticated" | "restricted";
  readonly scope?: string;
  readonly allowed: boolean;
}

export interface UpgradeFixtureDevice {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly sessionCookie: string;
  readonly revoked?: boolean;
  readonly viewer?: { readonly viewerId: string };
}

export interface UpgradeFixture {
  readonly identitySecret: string;
  readonly accounts: Readonly<Record<string, UpgradeFixtureAccount>>;
  readonly sessions: Readonly<
    Record<
      string,
      { readonly cookieValue: string; readonly token: string; readonly expiresAt: string }
    >
  >;
  readonly grants: readonly Readonly<Record<string, unknown>>[];
  readonly platformOwners: {
    readonly current: readonly string[];
    readonly revoked: readonly string[];
  };
  readonly devices: Readonly<Record<string, UpgradeFixtureDevice>>;
  readonly settings: Readonly<
    Record<string, { readonly sections?: readonly string[] } | undefined>
  >;
  readonly memberAccount: Readonly<Record<string, unknown>>;
  readonly navigationGroup: { readonly id: string; readonly label: string };
  readonly decisions: readonly UpgradeFixtureDecision[];
  readonly tables: Readonly<Record<string, number>>;
  readonly provenance: {
    readonly release: string;
    readonly releaseCommit: string;
    readonly databaseSha256: string;
  };
}

export interface LoadedUpgradeFixture {
  readonly fixture: UpgradeFixture;
  readonly sql: string;
  readonly sqlSha256: string;
  readonly fixtureSha256: string;
}

export async function loadUpgradeFixture(release: string): Promise<LoadedUpgradeFixture> {
  const directory = upgradeFixtureDirectory(release);
  const [sql, description] = await Promise.all([
    readFile(path.join(directory, "database.sql")),
    readFile(path.join(directory, "fixture.json")),
  ]);
  return {
    fixture: JSON.parse(description.toString("utf8")) as UpgradeFixture,
    fixtureSha256: createHash("sha256").update(description).digest("hex"),
    sql: sql.toString("utf8"),
    sqlSha256: createHash("sha256").update(sql).digest("hex"),
  };
}

/**
 * The dump as statements any PostgreSQL client can run. `pg_dump` 18 brackets its output in `\restrict`
 * and `\unrestrict`, psql meta-commands that guard psql itself; they carry no data, so they are the
 * only lines dropped. Any other meta-command means the dump is not what this harness expects.
 */
export function executableDumpSql(sql: string): string {
  const lines = sql.split("\n");
  for (const line of lines) {
    if (line.startsWith("\\") && !/^\\(un)?restrict [A-Za-z0-9]+$/u.test(line)) {
      throw new Error("The fixture dump contains an unexpected psql meta-command.");
    }
  }
  return lines.filter((line) => !line.startsWith("\\")).join("\n");
}

export async function withDatabase<T>(
  url: string,
  use: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function rows<T extends QueryResultRow>(
  url: string,
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  return await withDatabase(url, async (client) => (await client.query<T>(text, [...values])).rows);
}

/** Restores the fixture's dump into an empty database, exactly as the release wrote it. */
export async function restoreUpgradeFixture(
  url: string,
  loaded: LoadedUpgradeFixture,
): Promise<void> {
  await withDatabase(url, async (client) => {
    await client.query(executableDumpSql(loaded.sql));
  });
}

export interface SchemaSnapshot {
  /** `table.column` → `type, nullable, default`. */
  readonly columns: ReadonlyMap<string, string>;
  /** Constraint and index definitions by name. */
  readonly constraints: ReadonlyMap<string, string>;
  readonly tables: ReadonlySet<string>;
}

export async function schemaSnapshot(url: string): Promise<SchemaSnapshot> {
  return await withDatabase(url, async (client) => {
    const columns = await client.query<{ key: string; shape: string }>(
      `select table_name || '.' || column_name as key,
              data_type || ', ' || is_nullable || ', ' || coalesce(column_default, '') as shape
         from information_schema.columns where table_schema = 'public'`,
    );
    const constraints = await client.query<{ name: string; definition: string }>(
      `select conname as name, pg_get_constraintdef(oid) as definition
         from pg_constraint where connamespace = 'public'::regnamespace
       union all
       select indexname, indexdef from pg_indexes where schemaname = 'public'`,
    );
    const tables = await client.query<{ name: string }>(
      "select tablename as name from pg_tables where schemaname = 'public'",
    );
    return {
      columns: new Map(columns.rows.map((row) => [row.key, row.shape])),
      constraints: new Map(constraints.rows.map((row) => [row.name, row.definition])),
      tables: new Set(tables.rows.map((row) => row.name)),
    };
  });
}

/**
 * The migration history is the one table an upgrade is meant to append to. It is compared as "every
 * row the release recorded is still there, unchanged", with `migrationHistory`, never by digest.
 */
export const MIGRATION_HISTORY_TABLE = "ekklesia_core_migrations";

/** The migration history rows, oldest first, as text. */
export async function migrationHistory(url: string): Promise<string[]> {
  const result = await rows<{ entry: string }>(
    url,
    `select applied_order || ' ' || module_id || ':' || migration_tag || ' ' || checksum || ' ' || applied_at as entry
       from ${MIGRATION_HISTORY_TABLE} order by applied_order`,
  );
  return result.map((row) => row.entry);
}

/**
 * One digest per table the release had, over every row, independent of physical order, and over the
 * **release's own columns only**: a column an upgrade adds is an additive change, not a change to the
 * data that was there, so it never alters a digest. A dropped table or column is a finding for the
 * comparison, recorded as such rather than raised as an error that would hide it.
 */
export async function tableDigests(
  url: string,
  release: SchemaSnapshot,
): Promise<Map<string, string>> {
  const columnsByTable = new Map<string, string[]>();
  for (const key of release.columns.keys()) {
    const [table, column] = key.split(".");
    if (table === undefined || column === undefined) continue;
    columnsByTable.set(table, [...(columnsByTable.get(table) ?? []), column]);
  }
  return await withDatabase(url, async (client) => {
    const digests = new Map<string, string>();
    for (const table of release.tables) {
      const columns = (columnsByTable.get(table) ?? []).sort();
      for (const name of [table, ...columns]) {
        if (!/^[a-z_][a-z0-9_]*$/u.test(name)) throw new Error("Unexpected identifier.");
      }
      const present = await client.query<{ name: string }>(
        "select column_name as name from information_schema.columns where table_schema = 'public' and table_name = $1",
        [table],
      );
      const now = new Set(present.rows.map((row) => row.name));
      if (now.size === 0) {
        digests.set(table, "<table is gone>");
        continue;
      }
      const missing = columns.filter((column) => !now.has(column));
      if (missing.length > 0) {
        digests.set(table, `<columns are gone: ${missing.join(", ")}>`);
        continue;
      }
      const row = `json_build_array(${columns.map((column) => `t."${column}"`).join(", ")})::text`;
      const result = await client.query<{ digest: string | null }>(
        `select md5(coalesce(string_agg(${row}, E'\\n' order by ${row}), '')) as digest from public."${table}" t`,
      );
      digests.set(table, result.rows[0]?.digest ?? "");
    }
    return digests;
  });
}

/**
 * Every change an upgrade made to a table, column, constraint, or index the release had. New tables,
 * columns, and constraints are listed separately: additive changes keep the previous code working
 * against the upgraded database, so they keep rollback safe.
 */
export function compareSchemas(before: SchemaSnapshot, after: SchemaSnapshot) {
  const removed: string[] = [];
  const changed: string[] = [];
  const added: string[] = [];
  for (const table of before.tables) if (!after.tables.has(table)) removed.push(`table ${table}`);
  for (const [key, shape] of before.columns) {
    const now = after.columns.get(key);
    if (now === undefined) removed.push(`column ${key}`);
    else if (now !== shape) changed.push(`column ${key}: ${shape} -> ${now}`);
  }
  for (const [name, definition] of before.constraints) {
    const now = after.constraints.get(name);
    if (now === undefined) removed.push(`constraint ${name}`);
    else if (now !== definition) changed.push(`constraint ${name}`);
  }
  for (const table of after.tables) if (!before.tables.has(table)) added.push(`table ${table}`);
  for (const key of after.columns.keys()) if (!before.columns.has(key)) added.push(`column ${key}`);
  for (const name of after.constraints.keys()) {
    if (!before.constraints.has(name)) added.push(`constraint ${name}`);
  }
  return { added, changed, removed };
}

/**
 * The one adjustment the harness makes to restored data, and only after every comparison: the
 * fixture's live sessions were issued with Better Auth's seven-day lifetime, so on any later day they
 * have expired. Moving their expiry to "seven days from now" models an upgrade that happens while
 * they are still live, which is the case the fixture exists to prove. Nothing else is touched.
 */
export async function reviveFixtureSessions(url: string, fixture: UpgradeFixture): Promise<void> {
  const tokens = Object.values(fixture.sessions).map((session) => session.token);
  await rows(
    url,
    `update ekklesia_core_session set expires_at = (now() at time zone 'utc') + interval '7 days'
      where token = any($1)`,
    [tokens],
  );
}

/** The Better Auth 1.7 predeployment check (docs/development/identity.md): must return no rows. */
export const DUPLICATE_SIGN_IN_METHODS_QUERY =
  "select provider_id, account_id, count(*) from ekklesia_core_account group by 1, 2 having count(*) > 1";
