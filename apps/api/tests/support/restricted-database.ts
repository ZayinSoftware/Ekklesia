import { randomBytes } from "node:crypto";
import { moduleTablePrefix } from "@ekklesia/contracts";
import {
  createDatabaseProvisioningSql,
  type DatabaseProvisioningInput,
  type DatabaseRoleNames,
  databaseRoleNames,
  MODULE_LOGIN_MARKER_PREFIX,
  MODULE_TABLES_MARKER_PREFIX,
  type ModuleDatabaseAccess,
  moduleDatabaseAccess,
  moduleOfLoginMarker,
  moduleOfTablesMarker,
  moduleTablesRoleName,
  sqlIdentifier,
} from "@ekklesia/core/database";
import type { MigrationPrivilegePlan } from "@ekklesia/core/migrations";
import { Client } from "pg";

/**
 * The API integration suites' copy of Core's harness (`core/tests/support/restricted-database.ts`),
 * built on the same exported provisioning SQL; `tests/integration-roles.test.ts` holds the two
 * equal apart from their imports.
 *
 * The integration suites' database harness under ADR 0084 (phase P1a).
 *
 * Every suite database is provisioned exactly as an installation is: an owner role that migrations
 * run as, a sealer role the audit worker runs as (P4), a login for each module whose prefix is given
 * (ADR 0153), and a runtime role that everything else runs as. The bootstrap superuser's URL
 * (`EKKLESIA_TEST_POSTGRES_ADMIN_URL`) is used only here, to create, provision, and drop databases
 * and roles, and by the few suites `tests/integration-roles.test.ts` lists by name with the reason
 * each needs it. Every other suite gets the runtime role's URL, so a runtime path that only works as
 * a superuser fails its test instead of passing silently.
 */

export const ADMIN_URL_VARIABLE = "EKKLESIA_TEST_POSTGRES_ADMIN_URL";

export class RestrictedDatabaseHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RestrictedDatabaseHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

function harnessError(message: string): never {
  throw new RestrictedDatabaseHarnessError(message);
}

/** The disposable cluster's bootstrap superuser URL. Never handed to code under test. */
export function adminDatabaseUrl(): string {
  const value = process.env[ADMIN_URL_VARIABLE];
  if (typeof value !== "string" || value.trim() === "") {
    harnessError("The integration PostgreSQL administrator is not configured.");
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new TypeError("Unsupported protocol.");
    }
  } catch {
    harnessError("The integration PostgreSQL administrator configuration is invalid.");
  }
  return value;
}

/** The same server as `base`, as `user` (when given), in `database`. */
export function databaseUrl(
  database: string,
  credentials?: { readonly user: string; readonly password: string },
  base = adminDatabaseUrl(),
): string {
  const parsed = new URL(base);
  parsed.pathname = `/${encodeURIComponent(database)}`;
  parsed.searchParams.delete("application_name");
  if (credentials !== undefined) {
    parsed.username = encodeURIComponent(credentials.user);
    parsed.password = encodeURIComponent(credentials.password);
  }
  return parsed.toString();
}

async function withClient<T>(url: string, operation: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  try {
    await client.connect();
  } catch {
    await client.end().catch(() => undefined);
    harnessError("An integration database connection failed.");
  }
  try {
    return await operation(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export interface RestrictedDatabase {
  readonly name: string;
  readonly roles: DatabaseRoleNames;
  /** The bootstrap superuser in this database: setup, fixtures nothing else could write, teardown. */
  readonly adminUrl: string;
  /** The owner role: migrations only. */
  readonly ownerUrl: string;
  /** The runtime role: everything the API, Doctor, and the operator commands do. */
  readonly runtimeUrl: string;
  /** The sealer role: the audit worker's sealer and checkpoint signer only (ADR 0084 P4). */
  readonly sealerUrl: string;
  /** What modules' logins get their passwords from (ADR 0153 §2). */
  readonly moduleDatabaseSecret: string;
  /** The read-only backup role (ADR 0102 §6), as the installer provisions it; absent when the
   * database was provisioned as an earlier installation was, without it. */
  readonly backupUrl?: string;
}

export interface ProvisionOptions {
  /** Provision the backup role too, as the installer does (the default). `false` stands for an
   * installation made before the backup role. */
  readonly backup?: boolean;
}

function password(): string {
  return `test-${randomBytes(18).toString("base64url")}`;
}

/**
 * Provisions roles for an existing database, as the bootstrap superuser, with the same SQL
 * `pnpm database:provision` emits. Idempotent, like that SQL.
 */
export async function provisionDatabaseRoles(
  name: string,
  modulePrefixes: readonly string[] = [],
  options: ProvisionOptions = {},
): Promise<RestrictedDatabase> {
  return await provision(name, modulePrefixes, {
    // One secret for as long as the database exists, so provisioning again changes no module's password.
    moduleDatabaseSecret:
      registry.get(name)?.moduleDatabaseSecret ?? randomBytes(32).toString("hex"),
    ownerPassword: password(),
    runtimePassword: password(),
    sealerPassword: password(),
    ...(options.backup === false ? {} : { backupPassword: password() }),
  });
}

/**
 * Provisions a database again for another set of installed modules, as an installation does whenever that
 * set changes (ADR 0153 §6). The roles keep their passwords, so the database's URLs stay good.
 */
export async function provisionForModules(
  runtimeUrl: string,
  modulePrefixes: readonly string[],
): Promise<void> {
  const database = restrictedDatabaseFor(runtimeUrl);
  const kept = (url: string) => decodeURIComponent(new URL(url).password);
  await provision(database.name, modulePrefixes, {
    moduleDatabaseSecret: database.moduleDatabaseSecret,
    ownerPassword: kept(database.ownerUrl),
    runtimePassword: kept(database.runtimeUrl),
    sealerPassword: kept(database.sealerUrl),
    ...(database.backupUrl === undefined ? {} : { backupPassword: kept(database.backupUrl) }),
  });
}

/**
 * Runs `sql` as the owner of a module's tables, who may create in schema `public` for as long: what that
 * module's migrations could leave behind, without the runner that checks them.
 */
export async function asTablesOwner(
  database: RestrictedDatabase,
  moduleId: string,
  sql: string,
): Promise<void> {
  const role = sqlIdentifier(moduleTablesRoleName(database.name, moduleId));
  await withClient(database.ownerUrl, async (client) => {
    await client.query(`GRANT CREATE ON SCHEMA public TO ${role}`);
    await client.query(`SET ROLE ${role}`);
    await client.query(sql);
    await client.query("RESET ROLE");
    await client.query(`REVOKE CREATE ON SCHEMA public FROM ${role}`);
  });
}

async function provision(
  name: string,
  modulePrefixes: readonly string[],
  secrets: Pick<
    DatabaseProvisioningInput,
    | "backupPassword"
    | "moduleDatabaseSecret"
    | "ownerPassword"
    | "runtimePassword"
    | "sealerPassword"
  >,
): Promise<RestrictedDatabase> {
  const roles = databaseRoleNames(name);
  const { backupPassword } = secrets;
  const adminUrl = databaseUrl(name);
  await withClient(adminUrl, async (client) => {
    try {
      await client.query(
        createDatabaseProvisioningSql({ databaseName: name, modulePrefixes, ...secrets }),
      );
    } catch {
      harnessError("Provisioning the integration database's roles failed.");
    }
  });
  return register(
    Object.freeze({
      adminUrl,
      moduleDatabaseSecret: secrets.moduleDatabaseSecret,
      name,
      ownerUrl: databaseUrl(name, { password: secrets.ownerPassword, user: roles.owner }),
      roles,
      runtimeUrl: databaseUrl(name, { password: secrets.runtimePassword, user: roles.runtime }),
      sealerUrl: databaseUrl(name, { password: secrets.sealerPassword, user: roles.sealer }),
      ...(backupPassword === undefined
        ? {}
        : { backupUrl: databaseUrl(name, { password: backupPassword, user: roles.backup }) }),
    }),
  );
}

const registry = new Map<string, RestrictedDatabase>();

function register(database: RestrictedDatabase): RestrictedDatabase {
  registry.set(database.runtimeUrl, database);
  registry.set(database.name, database);
  return database;
}

/** The provisioned database a runtime URL (or a database name) belongs to. */
export function restrictedDatabaseFor(runtimeUrlOrName: string): RestrictedDatabase {
  const database = registry.get(runtimeUrlOrName);
  if (database === undefined) {
    harnessError("The integration database was not provisioned by this harness.");
  }
  return database;
}

/** The owner role's URL for the database a runtime URL belongs to: what migrations connect as. */
export function ownerUrlFor(runtimeUrl: string): string {
  return restrictedDatabaseFor(runtimeUrl).ownerUrl;
}

/** The sealer role's URL for the database a runtime URL belongs to: what the audit worker connects
 * as (ADR 0084 P4). */
export function sealerUrlFor(runtimeUrl: string): string {
  return restrictedDatabaseFor(runtimeUrl).sealerUrl;
}

/** The administrator's URL in the database a runtime URL belongs to, for fixtures only a superuser
 * could write (a historical shape, a deliberately broken protection). */
export function adminUrlFor(runtimeUrl: string): string {
  return restrictedDatabaseFor(runtimeUrl).adminUrl;
}

/** Installed modules' table prefixes in a migration aggregate, as `pnpm migrations:apply` derives
 * them for the module grant rule. */
export function modulePrefixesOf(aggregate: {
  readonly discoveredModules: readonly { readonly manifest: { readonly id: string } }[];
}): readonly string[] {
  return aggregate.discoveredModules.map((module) => moduleTablePrefix(module.manifest.id));
}

/** The split-role plan for the database a runtime URL belongs to. */
export function privilegesFor(
  runtimeUrl: string,
  modulePrefixes: readonly string[] = [],
): MigrationPrivilegePlan {
  return migrationPrivileges(restrictedDatabaseFor(runtimeUrl), modulePrefixes);
}

/** Creates an empty database and provisions its roles. */
/**
 * The locale configurations a test may create a database with: the three the ADR 0100 investigation
 * measured (design §2), each UTF-8, and one SQL_ASCII database, which Core refuses (ADR 0100 §8).
 * `cluster-default` is the reference image's own (libc `en_US.utf8`).
 */
export const DATABASE_LOCALES = Object.freeze({
  "builtin-c-utf8": "ENCODING 'UTF8' LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8'",
  "cluster-default": "",
  "libc-c": "ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'C' LC_CTYPE 'C'",
  "libc-en-us":
    "ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'en_US.utf8' LC_CTYPE 'en_US.utf8'",
  // Not UTF-8: what migration 0024 refuses, and Doctor's `postgresql.encoding` reports (ADR 0100 §8).
  "sql-ascii": "ENCODING 'SQL_ASCII' LOCALE_PROVIDER libc LC_COLLATE 'C' LC_CTYPE 'C'",
} as const);
export type DatabaseLocale = keyof typeof DATABASE_LOCALES;

export async function createRestrictedDatabase(
  name: string,
  modulePrefixes: readonly string[] = [],
  locale: DatabaseLocale = "cluster-default",
  options: ProvisionOptions = {},
): Promise<RestrictedDatabase> {
  await withClient(adminDatabaseUrl(), async (client) => {
    try {
      await client.query(
        `CREATE DATABASE ${sqlIdentifier(name)} TEMPLATE template0 ${DATABASE_LOCALES[locale]}`,
      );
    } catch {
      harnessError("The integration database could not be created.");
    }
  });
  return await provisionDatabaseRoles(name, modulePrefixes, options);
}

/** How the API started with this URL reaches the database for modules (ADR 0153 §7). */
export function moduleAccessFor(url: string): ModuleDatabaseAccess {
  return moduleDatabaseAccess(url, restrictedDatabaseFor(url).moduleDatabaseSecret);
}

/** A module's own login in the database a runtime URL belongs to (ADR 0153): what the API connects as
 * for that module's statements. */
export function moduleUrlFor(runtimeUrl: string, moduleId: string): string {
  const access = moduleAccessFor(runtimeUrl);
  if (access.kind !== "logins") {
    harnessError("The integration database's runtime connection is not its runtime role.");
  }
  return access.urlFor(moduleId);
}

/** Drops a database and the roles derived from its name. Safe to call for one never provisioned. */
export async function dropRestrictedDatabase(name: string): Promise<void> {
  const roles = databaseRoleNames(name);
  await withClient(adminDatabaseUrl(), async (client) => {
    await client.query(`DROP DATABASE IF EXISTS ${sqlIdentifier(name)} WITH (FORCE)`);
    const marked = await client.query<{ name: string; marker: string }>(
      `SELECT r.rolname AS name, pg_catalog.shobj_description(r.oid, 'pg_authid') AS marker
         FROM pg_catalog.pg_roles AS r
        WHERE starts_with(pg_catalog.shobj_description(r.oid, 'pg_authid'), $1)
           OR starts_with(pg_catalog.shobj_description(r.oid, 'pg_authid'), $2)`,
      [MODULE_LOGIN_MARKER_PREFIX, MODULE_TABLES_MARKER_PREFIX],
    );
    const modules = marked.rows
      .filter(({ marker }) =>
        [moduleOfLoginMarker, moduleOfTablesMarker].some(
          (read) => read(name, marker) !== undefined,
        ),
      )
      .map((row) => row.name);
    // One statement for the roles: teardown hooks drop many databases in a row (#230).
    await client.query(
      `DROP ROLE IF EXISTS ${[roles.runtime, roles.sealer, roles.backup, roles.owner, ...modules].map(sqlIdentifier).join(", ")}`,
    );
  });
}

/** The split-role plan `pnpm migrations:apply` would build for this database. */
export function migrationPrivileges(
  database: RestrictedDatabase,
  modulePrefixes: readonly string[] = [],
): MigrationPrivilegePlan {
  return Object.freeze({
    databaseName: database.name,
    modulePrefixes,
    ownerRole: database.roles.owner,
    runtimeRole: database.roles.runtime,
    sealerRole: database.roles.sealer,
  });
}

/**
 * Proves a URL really is a restricted runtime connection: not a superuser, owning nothing, and a
 * member of nothing. Suites call it once, so a harness mistake cannot quietly hand out the
 * superuser.
 */
export async function assertRestrictedRuntime(url: string): Promise<void> {
  await withClient(url, async (client) => {
    const result = await client.query<{
      superuser: boolean;
      owned: number;
      memberships: number;
    }>(`SELECT r.rolsuper AS superuser,
               (SELECT count(*)::int FROM pg_catalog.pg_class WHERE relowner = r.oid)
             + (SELECT count(*)::int FROM pg_catalog.pg_proc WHERE proowner = r.oid)
             + (SELECT count(*)::int FROM pg_catalog.pg_namespace WHERE nspowner = r.oid) AS owned,
               (SELECT count(*)::int FROM pg_catalog.pg_auth_members WHERE member = r.oid) AS memberships
          FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user`);
    const row = result.rows[0];
    if (row === undefined || row.superuser || row.owned !== 0 || row.memberships !== 0) {
      harnessError("The integration runtime connection is not a restricted runtime role.");
    }
  });
}
