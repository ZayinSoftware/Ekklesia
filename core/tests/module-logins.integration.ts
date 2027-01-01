import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CORE_FUNCTION_MANIFEST,
  CORE_TABLE_MANIFEST,
  checkModuleSignIns,
  createDatabaseProvisioningSql,
  createPrivilegeReconciliationSql,
  MODULE_LOGIN_CONNECTION_LIMIT,
  moduleDatabaseAccess,
  moduleLoginRoleMarker,
  moduleLoginRoleName,
  moduleTablesRoleName,
  readDatabaseRoleDiagnosis,
  sqlIdentifier,
  sqlLiteral,
} from "../src/database/index.js";
import {
  type DatabaseRoleCheck,
  databaseRoleChecks,
} from "../src/diagnostics/database-role-checks.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import { createMigrationModule } from "./support/migration-module-fixture.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  modulePrefixesOf,
  moduleUrlFor,
  provisionDatabaseRoles,
  provisionForModules,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * A database login for each module (ADR 0153 §1, §2 and §6), against a real PostgreSQL and through the
 * provisioning and the migration run an installation uses: what each login reaches, a module that is removed
 * and installed again, two modules whose tables' names could not be told apart, and what is refused. What a module does in
 * Core's functions is `module-transaction-functions.integration.ts`'s.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const databases: string[] = [];
const directories: string[] = [];
const timeouts = { connectionTimeoutMs: 10_000, operationTimeoutMs: 30_000 };

async function withClient<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The SQLSTATE a statement fails with, a refused sign-in's included, or `undefined` when it succeeds. */
async function sqlState(url: string, statement = "SELECT 1"): Promise<string | undefined> {
  try {
    await withClient(url, async (client) => {
      await client.query("BEGIN");
      await client.query(statement);
      await client.query("ROLLBACK");
    });
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

/** A directory with these modules, each with one table, `<prefix>records`. */
async function modulesDirectory(ids: readonly string[]): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-module-logins-"));
  directories.push(directory);
  for (const id of ids) {
    await createMigrationModule(directory, id);
  }
  return directory;
}

/** Migrates to this set of modules, as `pnpm migrations:apply` does. */
async function migrate(database: RestrictedDatabase, ids: readonly string[]): Promise<void> {
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: {
      moduleSdkVersion: "0.2.0",
      modulesDirectory: await modulesDirectory(ids),
      platformVersion: "0.2.0",
    },
  });
  await applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(database.ownerUrl),
    privileges: migrationPrivileges(database, modulePrefixesOf(aggregate)),
  });
}

const prefixes = (ids: readonly string[]) => ids.map((id) => `${id.replaceAll("-", "_")}_`);

/** Changes the installed modules as an installation does: provisions first, then migrates. */
async function install(database: RestrictedDatabase, ids: readonly string[]): Promise<void> {
  await provisionForModules(database.runtimeUrl, prefixes(ids));
  await migrate(database, ids);
}

async function installation(ids: readonly string[]): Promise<RestrictedDatabase> {
  const name = `ekk_logins_${process.pid}_${randomBytes(4).toString("hex")}`;
  databases.push(name);
  const database = await createRestrictedDatabase(name, prefixes(ids));
  await migrate(database, ids);
  return database;
}

/** Doctor's checks of the database roles, read as `pnpm doctor` reads them. */
async function doctor(
  database: RestrictedDatabase,
  ids: readonly string[],
): Promise<Readonly<Record<string, DatabaseRoleCheck>>> {
  const access = moduleDatabaseAccess(database.runtimeUrl, database.moduleDatabaseSecret);
  if (access.kind !== "logins") {
    throw new Error("The runtime role's connection should give modules their own logins.");
  }
  const checks = databaseRoleChecks(
    await readDatabaseRoleDiagnosis(database.runtimeUrl, timeouts),
    {
      migrationCredentialInEnvironment: false,
      modulePrefixes: prefixes(ids),
      moduleSignIns: { kind: "tried", refused: await checkModuleSignIns(access, ids, timeouts) },
    },
  );
  return Object.fromEntries(checks.map((check) => [check.id, check]));
}

const statuses = (checks: Readonly<Record<string, DatabaseRoleCheck>>) =>
  Object.fromEntries(Object.entries(checks).map(([id, check]) => [id, check.status]));
const PASS = {
  "database.modules": "pass",
  "database.owner-rights": "pass",
  "database.privileges": "pass",
  "database.roles": "pass",
};

afterAll(async () => {
  for (const name of databases) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
  for (const directory of directories) {
    await rm(directory, { force: true, recursive: true });
  }
}, 120_000);

describe("each module's own login", () => {
  // Two begin with the same letters, and their tables' names still say whose they are.
  const modules = ["calendar", "signage", "signagery"];
  let database: RestrictedDatabase;

  beforeAll(async () => {
    database = await installation(modules);
    await assertRestrictedRuntime(database.runtimeUrl);
  }, 120_000);

  it("is a bounded role without attributes, memberships or settings, that owns nothing and names its module", async () => {
    const roles = await withClient(
      database.adminUrl,
      async (client) =>
        (
          await client.query(
            `SELECT r.rolname AS name, r.rolconnlimit AS bound, a.rolpassword LIKE 'SCRAM-SHA-256$%' AS verifier,
                    shobj_description(r.oid, 'pg_authid') AS marker, r.rolconfig AS settings,
                    r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication
                      OR r.rolbypassrls OR r.rolinherit) AS plain,
                    (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid OR roleid = r.oid) AS memberships,
                    (SELECT count(*)::int FROM pg_class WHERE relowner = r.oid) AS owned
               FROM pg_roles AS r JOIN pg_authid AS a ON a.oid = r.oid
              WHERE r.rolname = ANY ($1::text[]) ORDER BY r.rolname COLLATE "C"`,
            [modules.map((id) => moduleLoginRoleName(database.name, id))],
          )
        ).rows,
    );
    expect(roles).toEqual(
      modules.map((id) => ({
        bound: MODULE_LOGIN_CONNECTION_LIMIT,
        marker: moduleLoginRoleMarker(database.name, id),
        memberships: 0,
        name: moduleLoginRoleName(database.name, id),
        owned: 0,
        plain: true,
        settings: null,
        verifier: true,
      })),
    );
  });

  it("reads and writes its own tables, and none of another module's, one with the same first letters included", async () => {
    for (const id of modules) {
      const url = moduleUrlFor(database.runtimeUrl, id);
      for (const other of modules) {
        const table = `${other.replaceAll("-", "_")}_records`;
        for (const statement of [
          `SELECT * FROM ${table}`,
          `INSERT INTO ${table} VALUES (1)`,
          `UPDATE ${table} SET id = 2`,
          `DELETE FROM ${table}`,
        ]) {
          expect(await sqlState(url, statement), `${id}: ${statement}`).toBe(
            other === id ? undefined : "42501",
          );
        }
        for (const statement of [`TRUNCATE ${table}`, `ALTER TABLE ${table} ADD COLUMN x int`]) {
          expect(await sqlState(url, statement), `${id}: ${statement}`).toBe("42501");
        }
      }
    }
  });

  it("reaches no table of Core's, and of Core's functions only those for a module's own transaction", async () => {
    const rights = await withClient(
      moduleUrlFor(database.runtimeUrl, "signage"),
      async (client) => ({
        functions: (
          await client.query<{ name: string }>(
            `SELECT p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS name FROM pg_proc AS p
            WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege(p.oid, 'EXECUTE')
            ORDER BY 1`,
          )
        ).rows.map((row) => row.name),
        schema: (
          await client.query(
            `SELECT has_schema_privilege('public', 'USAGE') AS use, has_schema_privilege('public', 'CREATE') AS make,
                  has_database_privilege(current_database(), 'TEMPORARY') AS temporary`,
          )
        ).rows[0],
        tables: (
          await client.query<{ name: string }>(
            `SELECT c.relname AS name FROM pg_class AS c
            WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v')
              AND (has_table_privilege(c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   OR has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))`,
          )
        ).rows.map((row) => row.name),
      }),
    );
    expect(rights.tables).toEqual(["signage_records"]);
    expect(rights.schema).toEqual({ make: false, temporary: false, use: true });
    expect(rights.functions).toEqual(
      Object.entries(CORE_FUNCTION_MANIFEST)
        .filter(([, entry]) => entry.moduleExecute)
        .map(([signature]) => signature)
        .sort(),
    );
    expect(Object.keys(CORE_TABLE_MANIFEST).length).toBeGreaterThan(30);
  });

  it("satisfies Doctor, which signs in as each; the runtime role reaches no module's table", async () => {
    expect(statuses(await doctor(database, modules))).toEqual(PASS);
    expect(await sqlState(database.runtimeUrl, "SELECT * FROM signage_records")).toBe("42501");
  });

  it("is refused with another module's password, and no more sessions than its bound", async () => {
    const own = new URL(moduleUrlFor(database.runtimeUrl, "signage"));
    own.password = new URL(moduleUrlFor(database.runtimeUrl, "calendar")).password;
    expect(await sqlState(own.href)).toBe("28P01");

    const url = moduleUrlFor(database.runtimeUrl, "signage");
    const held: Client[] = [];
    try {
      for (let count = 0; count < MODULE_LOGIN_CONNECTION_LIMIT; count += 1) {
        const client = new Client({ connectionString: url });
        client.on("error", () => undefined);
        await client.connect();
        held.push(client);
      }
      expect(await sqlState(url)).toBe("53300");
      // One module that uses up its own sessions leaves the others theirs.
      expect(await sqlState(moduleUrlFor(database.runtimeUrl, "calendar"))).toBeUndefined();
    } finally {
      for (const client of held) await client.end().catch(() => undefined);
    }
  });
});

describe("provisioning again (ADR 0153 §6)", () => {
  it("closes a removed module's login, gives nobody its table, and opens the login again with the module", async () => {
    const both = ["calendar", "signage"];
    const database = await installation(both);
    const removed = moduleUrlFor(database.runtimeUrl, "calendar");
    await withClient(removed, (client) => client.query("INSERT INTO calendar_records VALUES (7)"));

    await install(database, ["signage"]);
    // It has no password any more, and may not sign in.
    expect(await sqlState(removed)).toBe("28P01");
    // Its table stays, and falls to nobody.
    const signage = moduleUrlFor(database.runtimeUrl, "signage");
    expect(await sqlState(signage, "SELECT * FROM calendar_records")).toBe("42501");
    expect(await sqlState(database.runtimeUrl, "SELECT * FROM calendar_records")).toBe("42501");
    expect(statuses(await doctor(database, ["signage"]))).toEqual(PASS);

    await install(database, both);
    expect(
      await withClient(
        removed,
        async (client) => (await client.query("SELECT id FROM calendar_records")).rows,
      ),
    ).toEqual([{ id: 7 }]);
    expect(statuses(await doctor(database, both))).toEqual(PASS);
  });

  it("repairs a login somebody changed, which Doctor reports first", async () => {
    const database = await installation(["signage"]);
    const url = moduleUrlFor(database.runtimeUrl, "signage");
    const login = sqlIdentifier(moduleLoginRoleName(database.name, "signage"));
    await withClient(database.adminUrl, (client) =>
      client.query(
        `ALTER ROLE ${login} CREATEDB CONNECTION LIMIT -1 PASSWORD 'a-password-somebody-chose';
         ALTER ROLE ${login} SET work_mem = '8MB';
         GRANT pg_read_all_data TO ${login};
         GRANT SELECT ON ekklesia_core_user TO ${login}`,
      ),
    );
    expect(await sqlState(url)).toBe("28P01");
    const before = await doctor(database, ["signage"]);
    expect(before["database.modules"]?.status).toBe("failure");
    const said = before["database.modules"]?.details.join(" ");
    expect(said).toContain("CREATEDB");
    expect(said).toContain(`bounded to ${MODULE_LOGIN_CONNECTION_LIMIT} sessions`);
    expect(before["database.privileges"]?.status).toBe("failure");

    await install(database, ["signage"]);
    expect(await sqlState(url)).toBeUndefined();
    expect(await sqlState(url, "SELECT * FROM ekklesia_core_user")).toBe("42501");
    expect(statuses(await doctor(database, ["signage"]))).toEqual(PASS);
  });

  it("gives every login a new password with a new secret, and refuses the old ones", async () => {
    const database = await installation(["signage"]);
    const old = moduleUrlFor(database.runtimeUrl, "signage");
    const secret = randomBytes(32).toString("hex");
    const passwordOf = (url: string) => decodeURIComponent(new URL(url).password);
    await withClient(database.adminUrl, (client) =>
      client.query(
        createDatabaseProvisioningSql({
          databaseName: database.name,
          moduleDatabaseSecret: secret,
          modulePrefixes: ["signage_"],
          ownerPassword: passwordOf(database.ownerUrl),
          runtimePassword: passwordOf(database.runtimeUrl),
          sealerPassword: passwordOf(database.sealerUrl),
        }),
      ),
    );
    expect(await sqlState(old)).toBe("28P01");
    const access = moduleDatabaseAccess(database.runtimeUrl, secret);
    expect(
      await sqlState(access.kind === "logins" ? access.urlFor("signage") : ""),
    ).toBeUndefined();
  });
});

describe("two modules whose tables' names could not be told apart (ADR 0153)", () => {
  /** Every module login of this database, and every module's table with its owner and its grants: what a
   * refusal must leave. */
  const rights = async (database: RestrictedDatabase) =>
    await withClient(
      database.adminUrl,
      async (client) =>
        (
          await client.query(
            `SELECT (SELECT array_agg(a.rolname || ' ' || a.rolcanlogin || ' ' || coalesce(a.rolpassword, '') ORDER BY a.rolname)
                       FROM pg_authid AS a WHERE starts_with(a.rolname, $1)) AS logins,
                    (SELECT array_agg(c.relname || ' ' || pg_get_userbyid(c.relowner) || ' ' || coalesce(c.relacl::text, '') ORDER BY c.relname)
                       FROM pg_class AS c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
                        AND NOT starts_with(c.relname, 'ekklesia_core_')) AS tables`,
            [`${database.name}_module_`],
          )
        ).rows,
    );

  /** What the installed modules' provisioning says, run as the superuser, or `undefined` when it succeeds. */
  async function provisioningRefusal(
    database: RestrictedDatabase,
    ids: readonly string[],
  ): Promise<string | undefined> {
    const secret = (url: string) => decodeURIComponent(new URL(url).password);
    return await refusal(
      database.adminUrl,
      createDatabaseProvisioningSql({
        databaseName: database.name,
        moduleDatabaseSecret: database.moduleDatabaseSecret,
        modulePrefixes: prefixes(ids),
        ownerPassword: secret(database.ownerUrl),
        runtimePassword: secret(database.runtimeUrl),
        sealerPassword: secret(database.sealerUrl),
      }),
    );
  }

  const refusal = async (url: string, statement: string): Promise<string | undefined> =>
    await withClient(url, async (client) => {
      try {
        await client.query("BEGIN");
        await client.query(statement);
        await client.query("COMMIT");
        return undefined;
      } catch (error) {
        await client.query("ROLLBACK");
        return (error as Error).message;
      }
    });

  const reconciliationRefusal = async (database: RestrictedDatabase, ids: readonly string[]) =>
    await refusal(
      database.ownerUrl,
      createPrivilegeReconciliationSql({
        databaseName: database.name,
        modulePrefixes: prefixes(ids),
        runtimeRole: database.roles.runtime,
        sealerRole: database.roles.sealer,
      }),
    );

  /** `songs`, with a table of its own whose name a module `songs-import` could have given, too. */
  async function songs(): Promise<RestrictedDatabase> {
    const database = await installation(["songs"]);
    await withClient(database.ownerUrl, (client) =>
      client.query(
        "CREATE TABLE songs_import_rows (id int); INSERT INTO songs_import_rows VALUES (7)",
      ),
    );
    // Made by hand, so provisioning gives it to its module (ADR 0153 §1).
    await install(database, ["songs"]);
    return database;
  }
  const TAKEN = "SELECT id FROM songs_import_rows";
  const ownerOfTaken = async (database: RestrictedDatabase) =>
    await withClient(
      database.adminUrl,
      async (client) =>
        (
          await client.query<{ owner: string }>(
            "SELECT pg_get_userbyid(relowner)::text AS owner FROM pg_class WHERE relname = 'songs_import_rows'",
          )
        ).rows[0]?.owner,
    );
  const pair = "cannot be told apart: songs and songs-import.";

  it("aren't installed together, and each table stays its module's, with that one installed, removed and installed again", async () => {
    const database = await songs();
    const own = moduleUrlFor(database.runtimeUrl, "songs");
    expect(await sqlState(own, TAKEN)).toBeUndefined();

    expect(await ownerOfTaken(database)).toBe(moduleTablesRoleName(database.name, "songs"));
    const before = await rights(database);
    expect(await provisioningRefusal(database, ["songs", "songs-import"])).toContain(pair);
    await expect(migrate(database, ["songs", "songs-import"])).rejects.toMatchObject({
      issues: [expect.objectContaining({ code: "MODULE_ID_OVERLAP", moduleId: "songs-import" })],
    });
    expect(await rights(database)).toEqual(before);

    // In its place, neither: the removed module's tables are still there.
    expect(await provisioningRefusal(database, ["songs-import"])).toContain(pair);
    await expect(migrate(database, ["songs-import"])).rejects.toMatchObject({
      code: "MIGRATION_MODULE_IDS_OVERLAP",
      message: expect.stringContaining("Found: songs and songs-import."),
    });
    expect(await rights(database)).toEqual(before);

    await install(database, []);
    expect(await ownerOfTaken(database)).toBe(moduleTablesRoleName(database.name, "songs"));
    expect(await sqlState(own)).toBe("28P01");
    expect(await sqlState(database.runtimeUrl, TAKEN)).toBe("42501");
    const removed = await rights(database);
    expect(await provisioningRefusal(database, ["songs-import"])).toContain(pair);
    expect(await rights(database)).toEqual(removed);

    await install(database, ["songs"]);
    expect(await withClient(own, async (client) => (await client.query(TAKEN)).rows)).toEqual([
      { id: 7 },
    ]);
    // The same grants again; its password's verifier is a new one.
    expect((await rights(database))[0]?.tables).toEqual(before[0]?.tables);
    expect(statuses(await doctor(database, ["songs"]))).toEqual(PASS);
  });

  it("aren't installed the other way round, either: the longer name first, then removed", async () => {
    const database = await installation(["songs-import"]);
    for (const installed of [["songs-import"], []]) {
      await install(database, installed);
      const before = await rights(database);
      expect(await provisioningRefusal(database, ["songs"])).toContain(pair);
      await expect(migrate(database, ["songs"])).rejects.toMatchObject({
        code: "MIGRATION_MODULE_IDS_OVERLAP",
      });
      expect(await rights(database)).toEqual(before);
    }
  });

  it("are refused after a restore into a server that has the other one", async () => {
    const original = await songs();
    const name = `${original.name}_back`;
    databases.push(name);
    await withClient(adminDatabaseUrl(), (client) =>
      client.query(
        `CREATE DATABASE ${sqlIdentifier(name)} TEMPLATE ${sqlIdentifier(original.name)}`,
      ),
    );
    await expect(provisionDatabaseRoles(name, prefixes(["songs-import"]))).rejects.toThrow(
      "Provisioning the integration database's roles failed.",
    );
    // With the module it was made by, the table is that module's again.
    const restored = await provisionDatabaseRoles(name, prefixes(["songs"]));
    expect(await sqlState(moduleUrlFor(restored.runtimeUrl, "songs"), TAKEN)).toBeUndefined();
    expect(statuses(await doctor(restored, ["songs"]))).toEqual(PASS);
  });

  it("are refused by reconciliation on its own, and found by Doctor, which gives neither the table", async () => {
    const database = await songs();
    // As if both had been let in: a login for the other, and its migration recorded.
    await withClient(database.adminUrl, (client) =>
      client.query(
        `CREATE ROLE ${sqlIdentifier(moduleLoginRoleName(database.name, "songs-import"))};
         COMMENT ON ROLE ${sqlIdentifier(moduleLoginRoleName(database.name, "songs-import"))}
           IS ${sqlLiteral(moduleLoginRoleMarker(database.name, "songs-import"))};
         INSERT INTO ekklesia_core_migrations (identity, module_id, migration_tag, migration_index, checksum)
         VALUES ('songs-import:0000_initial', 'songs-import', '0000_initial', 0, repeat('0', 64))`,
      ),
    );
    const before = await rights(database);
    for (const installed of [["songs"], ["songs-import"], ["songs", "songs-import"]]) {
      expect(await reconciliationRefusal(database, installed), String(installed)).toContain(pair);
      const checks = await doctor(database, installed);
      expect(checks["database.modules"], String(installed)).toMatchObject({
        details: expect.arrayContaining([
          "Modules songs and songs-import: a table named songs_import_… could be either's.",
        ]),
        status: "failure",
      });
      expect(checks["database.privileges"]?.status, String(installed)).toBe("failure");
    }
    expect(await rights(database)).toEqual(before);
    // Two removed modules don't keep the others from being provisioned. The table that could be either's is
    // nobody's: it goes to Core's owner role, and neither can come back.
    expect(await provisioningRefusal(database, ["calendar"])).toBeUndefined();
    expect(await ownerOfTaken(database)).toBe(database.roles.owner);
    expect(statuses(await doctor(database, ["calendar"]))).toEqual(PASS);
    await install(database, ["calendar"]);
    expect(await provisioningRefusal(database, ["songs"])).toContain(pair);
    expect(await sqlState(database.runtimeUrl, TAKEN)).toBe("42501");
  });
});

describe("what is refused", () => {
  it("never takes over a role that has a module login's name without its marker", async () => {
    const database = await installation([]);
    const role = moduleLoginRoleName(database.name, "signage");
    await withClient(database.adminUrl, (client) =>
      client.query(
        `CREATE ROLE ${sqlIdentifier(role)} LOGIN; COMMENT ON ROLE ${sqlIdentifier(role)} IS ${sqlLiteral(moduleLoginRoleMarker(database.name, "calendar"))}`,
      ),
    );
    try {
      await expect(provisionForModules(database.runtimeUrl, ["signage_"])).rejects.toThrow(
        "Provisioning the integration database's roles failed.",
      );
      expect(
        await withClient(
          database.adminUrl,
          async (client) =>
            (await client.query("SELECT rolpassword FROM pg_authid WHERE rolname = $1", [role]))
              .rows,
        ),
      ).toEqual([{ rolpassword: null }]);
    } finally {
      await withClient(database.adminUrl, (client) =>
        client.query(`DROP ROLE ${sqlIdentifier(role)}`),
      );
    }
  });

  it("applies no migration for a module that has no login yet, and says to provision first", async () => {
    const database = await installation(["signage"]);
    await expect(migrate(database, ["calendar", "signage"])).rejects.toMatchObject({
      code: "MIGRATION_MODULE_ROLES_MISSING",
      message: expect.stringContaining("Provision the database roles again"),
    });
    expect(
      await withClient(
        database.ownerUrl,
        async (client) =>
          (
            await client.query(
              `SELECT to_regclass('public.calendar_records') IS NULL AS absent,
                      (SELECT count(*)::int FROM ekklesia_core_migrations WHERE module_id = 'calendar') AS recorded`,
            )
          ).rows,
      ),
    ).toEqual([{ absent: true, recorded: 0 }]);
    // Provisioned, the same run succeeds.
    await install(database, ["calendar", "signage"]);
    expect(statuses(await doctor(database, ["calendar", "signage"]))).toEqual(PASS);
  });
});
