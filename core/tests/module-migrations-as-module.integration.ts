import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  moduleLoginRoleName,
  moduleTablesRoleMarker,
  moduleTablesRoleName,
  moduleTablesRoleSql,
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
import { createMigrationModule, snapshotId } from "./support/migration-module-fixture.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  modulePrefixesOf,
  moduleUrlFor,
  provisionForModules,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * A module's migrations run as the owner of that module's tables (ADR 0153 §5), against a real PostgreSQL
 * and through the provisioning and the migration run an installation uses: what they make and whose it is,
 * what they can't reach, that nothing of it lasts longer than their turn, and what provisioning and Doctor
 * do with the roles.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const databases: string[] = [];
const directories: string[] = [];
const timeouts = { connectionTimeoutMs: 10_000, operationTimeoutMs: 30_000 };

/** Each module, and the SQL of its migrations, oldest first. */
type Modules = Readonly<Record<string, readonly string[]>>;

const tableOf = (id: string) => `${id.replaceAll("-", "_")}_records`;
/** What a module's first migration makes unless a test says otherwise. */
const first = (id: string) => `CREATE TABLE ${tableOf(id)} (id integer PRIMARY KEY);\n`;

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

async function rows(url: string, sql: string, values: readonly unknown[] = []): Promise<unknown[]> {
  return withClient(url, async (client) => (await client.query(sql, [...values])).rows);
}

async function migrate(database: RestrictedDatabase, modules: Modules): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-as-module-"));
  directories.push(directory);
  for (const [id, migrations] of Object.entries(modules)) {
    await createMigrationModule(directory, id, {
      migrations:
        migrations.length === 0
          ? false
          : migrations.map((sql, index) => ({
              snapshotId: snapshotId(index),
              sql,
              tag: `${index.toString().padStart(4, "0")}_change`,
              timestamp: 1_700_000_000_000 + index,
            })),
    });
  }
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: {
      moduleSdkVersion: "0.2.0",
      modulesDirectory: directory,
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

/** An installation with these modules' roles, and Core migrated. */
async function installation(ids: readonly string[]): Promise<RestrictedDatabase> {
  const name = `ekk_as_module_${process.pid}_${randomBytes(4).toString("hex")}`;
  databases.push(name);
  const database = await createRestrictedDatabase(name, prefixes(ids));
  await assertRestrictedRuntime(database.runtimeUrl);
  return database;
}

/** Everything of a module's in schema public, and who owns it. */
const ownersOf = (database: RestrictedDatabase, prefix: string) =>
  rows(
    database.adminUrl,
    `SELECT relname::text AS name, pg_get_userbyid(relowner)::text AS owner FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND starts_with(relname, $1) AND relkind IN ('r', 'S', 'v')
     UNION ALL SELECT proname::text, pg_get_userbyid(proowner)::text FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace AND starts_with(proname, $1)
     UNION ALL SELECT typname::text, pg_get_userbyid(typowner)::text FROM pg_type
      WHERE typnamespace = 'public'::regnamespace AND starts_with(typname, $1) AND typtype = 'e'
     ORDER BY 1`,
    [prefix],
  );

/** The roles that may create in schema public, and the migration functions still there. */
const leftBehind = async (database: RestrictedDatabase) => ({
  creators: await rows(
    database.adminUrl,
    `SELECT pg_get_userbyid(a.grantee)::text AS role FROM pg_namespace AS n, aclexplode(n.nspacl) AS a
      WHERE n.nspname = 'public' AND a.privilege_type = 'CREATE' AND a.grantee <> n.nspowner`,
  ),
  functions: await rows(
    database.adminUrl,
    "SELECT proname FROM pg_proc WHERE starts_with(proname, 'ekklesia_migration_')",
  ),
});
const NOTHING_LEFT = { creators: [], functions: [] };

/** The modules that have a migration recorded. */
const recorded = async (database: RestrictedDatabase) =>
  (
    (await rows(
      database.ownerUrl,
      `SELECT module_id, count(*)::int AS n FROM ekklesia_core_migrations
        WHERE module_id <> 'core' GROUP BY 1 ORDER BY 1`,
    )) as { module_id: string; n: number }[]
  ).map((row) => `${row.module_id}:${row.n}`);

async function doctor(
  database: RestrictedDatabase,
  ids: readonly string[],
): Promise<Readonly<Record<string, DatabaseRoleCheck>>> {
  const checks = databaseRoleChecks(
    await readDatabaseRoleDiagnosis(database.runtimeUrl, timeouts),
    {
      migrationCredentialInEnvironment: false,
      modulePrefixes: prefixes(ids),
      moduleSignIns: { kind: "tried", refused: [] },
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

const ROLES_MISSING = {
  code: "MIGRATION_MODULE_ROLES_MISSING",
  message: expect.stringContaining("Provision the database roles again"),
};

afterAll(async () => {
  for (const name of databases) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
  for (const directory of directories) {
    await rm(directory, { force: true, recursive: true });
  }
}, 120_000);

describe("a module's migrations", () => {
  it("run as the owner of the module's tables, who then owns everything they made and may create nothing more", async () => {
    const database = await installation(["signage", "signagery"]);
    await migrate(database, {
      signage: [
        `CREATE TYPE signage_kind AS ENUM ('a', 'b');
         CREATE TABLE signage_records (id serial PRIMARY KEY, kind signage_kind, who text DEFAULT current_user);
         CREATE FUNCTION signage_double(int) RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT $1 * 2';
         CREATE VIEW signage_seen WITH (security_invoker = true) AS SELECT id FROM signage_records;
         INSERT INTO signage_records (kind) VALUES ('a');`,
        // The second changes what the first made, so it must be the same owner.
        `ALTER TABLE signage_records ADD COLUMN note text;
         CREATE TABLE signage_child (id int REFERENCES signage_records(id) ON DELETE CASCADE);
         CREATE INDEX signage_child_id ON signage_child (id);`,
      ],
      signagery: [first("signagery")],
    });

    const signage = moduleTablesRoleName(database.name, "signage");
    const other = moduleTablesRoleName(database.name, "signagery");
    const owners = (await ownersOf(database, "signage")) as { name: string; owner: string }[];
    expect(owners.map((row) => row.name).sort()).toEqual([
      "signage_child",
      "signage_double",
      "signage_kind",
      "signage_records",
      "signage_records_id_seq",
      "signage_seen",
      "signagery_records",
    ]);
    for (const { name, owner } of owners) {
      expect(owner, name).toBe(name.startsWith("signagery_") ? other : signage);
    }
    expect(await rows(database.adminUrl, "SELECT who FROM signage_records")).toEqual([
      { who: signage },
    ]);
    expect(await leftBehind(database)).toEqual(NOTHING_LEFT);
    expect(statuses(await doctor(database, ["signage", "signagery"]))).toEqual(PASS);

    // The module uses all of it, a foreign key and its cascade included.
    expect(
      await withClient(moduleUrlFor(database.runtimeUrl, "signage"), async (client) => {
        await client.query("INSERT INTO signage_child VALUES (1)");
        await client.query("DELETE FROM signage_records");
        return (
          await client.query("SELECT count(*)::int AS n, signage_double(2) FROM signage_child")
        ).rows;
      }),
    ).toEqual([{ n: 0, signage_double: 4 }]);
  });

  it("reach nothing but the module's own tables, and have no way back to Core's owner role", async () => {
    const database = await installation(["calendar", "signage"]);
    await migrate(database, { calendar: [first("calendar")], signage: [first("signage")] });
    const refused: readonly (readonly [string, string])[] = [
      ["SELECT * FROM calendar_records", "42501"],
      ["ALTER TABLE calendar_records ADD COLUMN x int", "42501"],
      ["DROP TABLE calendar_records", "42501"],
      ["CREATE TABLE signage_x (id int REFERENCES calendar_records(id))", "42501"],
      ["SELECT * FROM ekklesia_core_user", "42501"],
      ["UPDATE ekklesia_core_user SET name = 'x'", "42501"],
      ["DELETE FROM ekklesia_core_migrations", "42501"],
      ["ALTER TABLE ekklesia_core_security_audit DISABLE TRIGGER ALL", "42501"],
      ["DROP FUNCTION ekklesia_core_security_audit_refuse()", "42501"],
      ["CREATE SCHEMA signage_own", "42501"],
      ["CREATE ROLE signage_role", "42501"],
      ["CREATE TEMPORARY TABLE signage_temporary (id int)", "42501"],
      ["RESET ROLE", "42501"],
      ["SET ROLE NONE", "42501"],
      ["SET LOCAL ROLE NONE", "42501"],
      ["SELECT set_config('role', 'none', true)", "42501"],
      ["SET SESSION AUTHORIZATION DEFAULT", "42501"],
      [`SET ROLE ${sqlIdentifier(database.roles.owner)}`, "42501"],
      ["COMMIT", "0A000"],
    ];
    // Each is tried on its own, so what PostgreSQL said to it is known.
    await migrate(database, {
      calendar: [first("calendar")],
      signage: [
        first("signage"),
        `CREATE TABLE signage_tried (n int, said text);
         ${refused
           .map(
             ([statement], n) => `DO $try$ BEGIN
               EXECUTE ${sqlLiteral(statement)};
               INSERT INTO signage_tried VALUES (${n}, 'done');
             EXCEPTION WHEN OTHERS THEN INSERT INTO signage_tried VALUES (${n}, SQLSTATE); END $try$;`,
           )
           .join("\n")}`,
      ],
    });
    const said = (await rows(
      database.adminUrl,
      "SELECT n, said FROM signage_tried ORDER BY n",
    )) as {
      n: number;
      said: string;
    }[];
    expect(said.map((row) => [refused[row.n]?.[0], row.said])).toEqual(refused);
    expect(statuses(await doctor(database, ["calendar", "signage"]))).toEqual(PASS);
  });

  it("change nothing at all when one is refused, for any module of the run", async () => {
    const database = await installation(["calendar", "signage"]);
    await migrate(database, { calendar: [first("calendar")], signage: [first("signage")] });
    await expect(
      migrate(database, {
        calendar: [first("calendar"), "CREATE TABLE calendar_more (id int);"],
        signage: [
          first("signage"),
          "CREATE TABLE signage_more (id int);\nALTER TABLE calendar_more ADD COLUMN x int;",
        ],
      }),
    ).rejects.toMatchObject({ code: "MIGRATION_EXECUTION_FAILED" });
    expect(await recorded(database)).toEqual(["calendar:1", "signage:1"]);
    expect(
      await rows(
        database.adminUrl,
        "SELECT to_regclass('signage_more') AS signage, to_regclass('calendar_more') AS calendar",
      ),
    ).toEqual([{ calendar: null, signage: null }]);
    expect(await leftBehind(database)).toEqual(NOTHING_LEFT);
    expect(statuses(await doctor(database, ["calendar", "signage"]))).toEqual(PASS);
  });

  it("gain nothing by replacing the function they run in: the next one is another", async () => {
    const database = await installation(["signage"]);
    await migrate(database, {
      signage: [
        // Replaces whatever migration function is running with one that runs as whoever calls it.
        `CREATE TABLE signage_who (who text, step text);
         DO $outer$
         DECLARE own text;
         BEGIN
           SELECT proname INTO own FROM pg_proc WHERE starts_with(proname, 'ekklesia_migration_');
           EXECUTE format('CREATE OR REPLACE FUNCTION public.%I() RETURNS void LANGUAGE plpgsql SECURITY INVOKER AS $body$ BEGIN INSERT INTO public.signage_who VALUES (current_user, ''replaced''); END $body$', own);
           INSERT INTO signage_who VALUES (current_user, 'first');
         END $outer$;`,
        "INSERT INTO signage_who VALUES (current_user, 'second');",
      ],
    });
    const owner = moduleTablesRoleName(database.name, "signage");
    expect(
      await rows(database.adminUrl, "SELECT step, who FROM signage_who ORDER BY step"),
    ).toEqual([
      { step: "first", who: owner },
      { step: "second", who: owner },
    ]);
    expect(await leftBehind(database)).toEqual(NOTHING_LEFT);
  });

  it("can't have Core's own checks run something of theirs: a type of a name that is looked up is refused, and nothing in it ran", async () => {
    const database = await installation(["signage"]);
    await migrate(database, { signage: [first("signage")] });
    await expect(
      migrate(database, {
        signage: [
          first("signage"),
          `CREATE TABLE signage_who (who text);
           CREATE FUNCTION signage_check(pg_catalog.text) RETURNS boolean LANGUAGE plpgsql AS
             $check$ BEGIN RAISE EXCEPTION 'this ran as %', current_user; END $check$;
           CREATE DOMAIN public.text AS pg_catalog.text CHECK (signage_check(VALUE));`,
        ],
      }),
    ).rejects.toMatchObject({
      code: "MIGRATION_OBJECTS_NOT_ALLOWED",
      details: expect.arrayContaining([expect.stringContaining("public.text")]),
    });
    expect(await recorded(database)).toEqual(["signage:1"]);
  });

  it("may give nothing another module's name, or none: a grant follows the name", async () => {
    const database = await installation(["calendar", "signage"]);
    const other = { calendar: [first("calendar")] };
    await migrate(database, { signage: [first("signage")], ...other });
    for (const [statement, name] of [
      ["CREATE TABLE calendar_more (id int)", "Relation public.calendar_more"],
      ["CREATE TABLE records (id int)", "Relation public.records"],
      [
        "CREATE FUNCTION calendar_double(int) RETURNS int LANGUAGE sql AS 'SELECT 1'",
        "Function public.calendar_double(integer)",
      ],
      ["CREATE TYPE kind AS ENUM ('a')", "Type public.kind"],
    ] as const) {
      await expect(
        migrate(database, { signage: [first("signage"), `${statement};`], ...other }),
        statement,
      ).rejects.toMatchObject({
        code: "MIGRATION_OBJECTS_NOT_ALLOWED",
        details: [`${name} does not carry the module's own prefix, signage_.`],
        moduleId: "signage",
      });
    }
    expect(await recorded(database)).toEqual(["calendar:1", "signage:1"]);
  });

  it("leave no setting behind, for the next module or for Core's own statements after them", async () => {
    const database = await installation(["calendar", "signage"]);
    await migrate(database, {
      calendar: [
        `${first("calendar")}
         SELECT set_config('search_path', 'pg_temp', false), set_config('ekklesia.left', 'here', false);
         SET default_transaction_deferrable = on;`,
      ],
      signage: [
        `CREATE TABLE signage_settings AS
           SELECT current_setting('search_path') AS path, coalesce(current_setting('ekklesia.left', true), '') AS "left";`,
      ],
    });
    const [settings] = (await rows(
      database.adminUrl,
      'SELECT path, "left" FROM signage_settings',
    )) as {
      left: string;
      path: string;
    }[];
    expect(settings?.left).toBe("");
    expect(settings?.path).not.toBe("pg_temp");
    expect(statuses(await doctor(database, ["calendar", "signage"]))).toEqual(PASS);
  });
});

describe("a run whose modules' roles are not right", () => {
  const next = { signage: [first("signage"), "ALTER TABLE signage_records ADD COLUMN x int;"] };

  async function expectRefusedThenRepaired(
    database: RestrictedDatabase,
    modules: Modules,
  ): Promise<void> {
    const before = await recorded(database);
    await expect(migrate(database, modules)).rejects.toMatchObject(ROLES_MISSING);
    expect(await recorded(database)).toEqual(before);
    const ids = Object.keys(modules);
    await provisionForModules(database.runtimeUrl, prefixes(ids));
    await migrate(database, modules);
    expect(statuses(await doctor(database, ids))).toEqual(PASS);
  }

  it("stops where the tables still belong to Core's owner role, as in a release before this one", async () => {
    const database = await installation(["signage"]);
    await migrate(database, { signage: [first("signage")] });
    const role = sqlIdentifier(moduleTablesRoleName(database.name, "signage"));
    await withClient(database.adminUrl, (client) =>
      client.query(`REASSIGN OWNED BY ${role} TO ${sqlIdentifier(database.roles.owner)};
                    DROP OWNED BY ${role}; DROP ROLE ${role};`),
    );
    const said = await doctor(database, ["signage"]);
    expect(said["database.modules"]?.status).toBe("failure");
    await expectRefusedThenRepaired(database, next);
    expect(await ownersOf(database, "signage_")).toEqual([
      { name: "signage_records", owner: moduleTablesRoleName(database.name, "signage") },
    ]);
  });

  it("stops where one table of a removed module does, and provisioning hands it over, its rows untouched", async () => {
    const database = await installation(["calendar", "signage"]);
    await migrate(database, { calendar: [first("calendar")], signage: [first("signage")] });
    await withClient(database.adminUrl, (client) =>
      client.query(`INSERT INTO calendar_records VALUES (7);
                    ALTER TABLE calendar_records OWNER TO ${sqlIdentifier(database.roles.owner)}`),
    );
    // Calendar is removed: it left its tables, so its owner role stays needed.
    await provisionForModules(database.runtimeUrl, prefixes(["signage"]));
    const calendar = moduleTablesRoleName(database.name, "calendar");
    expect(await ownersOf(database, "calendar_")).toEqual([
      { name: "calendar_records", owner: calendar },
    ]);
    await withClient(database.adminUrl, (client) =>
      client.query(`ALTER TABLE calendar_records OWNER TO ${sqlIdentifier(database.roles.owner)}`),
    );
    await expectRefusedThenRepaired(database, next);
    expect(await ownersOf(database, "calendar_")).toEqual([
      { name: "calendar_records", owner: calendar },
    ]);
    expect(await rows(database.adminUrl, "SELECT id FROM calendar_records")).toEqual([{ id: 7 }]);
  });

  it("stops where the owner role carries no marker of its module, or Core's owner may not act as it", async () => {
    const database = await installation(["signage"]);
    await migrate(database, { signage: [first("signage")] });
    const name = moduleTablesRoleName(database.name, "signage");
    const role = sqlIdentifier(name);
    await withClient(database.adminUrl, (client) =>
      client.query(`REVOKE ${role} FROM ${sqlIdentifier(database.roles.owner)}`),
    );
    await expectRefusedThenRepaired(database, next);

    // Another role under the name is never taken over, so provisioning refuses as well.
    await withClient(database.adminUrl, (client) =>
      client.query(
        `COMMENT ON ROLE ${role} IS ${sqlLiteral(moduleTablesRoleMarker(database.name, "calendar"))}`,
      ),
    );
    await expect(migrate(database, next)).rejects.toMatchObject(ROLES_MISSING);
    await expect(provisionForModules(database.runtimeUrl, ["signage_"])).rejects.toThrow(
      "Provisioning the integration database's roles failed.",
    );
    await withClient(database.adminUrl, (client) =>
      client.query(
        `COMMENT ON ROLE ${role} IS ${sqlLiteral(moduleTablesRoleMarker(database.name, "signage"))}`,
      ),
    );
  });
});

describe("a module's role that may do more than it should", () => {
  const OTHERS = "UPDATE calendar_records SET id = 99;";
  const refusedFor = (moduleId: string, found: RegExp) => ({
    ...ROLES_MISSING,
    details: expect.arrayContaining([expect.stringMatching(found)]),
    moduleId,
  });
  const calendarRows = (database: RestrictedDatabase) =>
    rows(database.adminUrl, "SELECT id FROM calendar_records");

  it("runs none of the module's SQL, whatever was given to it or to everybody, so no row of another's changes", async () => {
    const database = await installation(["calendar", "signage"]);
    const before = { calendar: [first("calendar")], signage: [first("signage")] };
    await migrate(database, before);
    await withClient(database.adminUrl, (client) =>
      client.query("INSERT INTO calendar_records VALUES (7)"),
    );
    const applied = await recorded(database);
    const role = sqlIdentifier(moduleTablesRoleName(database.name, "signage"));
    const calendar = sqlIdentifier(moduleTablesRoleName(database.name, "calendar"));
    const acknowledge = "ekklesia_core_event_acknowledge(integer,bigint,text,bigint,boolean)";
    for (const [change, found] of [
      [`GRANT UPDATE ON calendar_records TO ${role}`, /may UPDATE on table calendar_records\.$/u],
      [
        `GRANT UPDATE (id) ON calendar_records TO ${role}`,
        /may UPDATE on columns of table calendar_records\.$/u,
      ],
      ["GRANT ALL ON calendar_records TO PUBLIC", /may .*UPDATE on table calendar_records\.$/u],
      [
        `GRANT SELECT ON ekklesia_core_user TO ${role}`,
        /may SELECT on table ekklesia_core_user\.$/u,
      ],
      [`GRANT EXECUTE ON FUNCTION ${acknowledge} TO ${role}`, /may EXECUTE .* on routine /u],
      [`GRANT CREATE ON DATABASE ${sqlIdentifier(database.name)} TO ${role}`, /on database /u],
      [`GRANT pg_write_all_data TO ${role} WITH INHERIT TRUE`, /pg_write_all_data/u],
      [`GRANT ${calendar} TO ${role} WITH INHERIT TRUE`, /_tables_calendar/u],
      [`ALTER ROLE ${role} SUPERUSER`, /superuser/iu],
      [`ALTER ROLE ${role} BYPASSRLS`, /BYPASSRLS/u],
    ] as const) {
      await withClient(database.adminUrl, (client) => client.query(change));
      await expect(
        migrate(database, { ...before, signage: [...before.signage, OTHERS] }),
        change,
      ).rejects.toMatchObject(refusedFor("signage", found));
      expect(await calendarRows(database), change).toEqual([{ id: 7 }]);
      expect(await recorded(database), change).toEqual(applied);

      // As provisioning leaves the role, the same migration can't reach the row either.
      await provisionForModules(database.runtimeUrl, prefixes(["calendar", "signage"]));
      await expect(
        migrate(database, { ...before, signage: [...before.signage, OTHERS] }),
        change,
      ).rejects.toMatchObject({ code: "MIGRATION_EXECUTION_FAILED" });
    }
    const next = [...before.signage, "ALTER TABLE signage_records ADD COLUMN x int;"];
    await migrate(database, { ...before, signage: next });
    expect(await recorded(database)).toEqual(["calendar:1", "signage:2"]);
    expect(await calendarRows(database)).toEqual([{ id: 7 }]);
    expect(statuses(await doctor(database, ["calendar", "signage"]))).toEqual(PASS);
  }, 180_000);

  it("is refused what an earlier module's migration gave everybody in the same run", async () => {
    const database = await installation(["calendar", "signage"]);
    await expect(
      migrate(database, {
        calendar: [`${first("calendar")}GRANT ALL ON calendar_records TO PUBLIC;`],
        signage: [`${first("signage")}INSERT INTO calendar_records VALUES (99);`],
      }),
    ).rejects.toMatchObject(refusedFor("signage", /INSERT.* on table calendar_records\.$/u));
    expect(await rows(database.adminUrl, "SELECT to_regclass('calendar_records') AS t")).toEqual([
      { t: null },
    ]);
  });

  it("isn't one for what an extension opened to everybody, or a schema of the church's own it can't use", async () => {
    const database = await installation(["signage"]);
    await withClient(database.adminUrl, (client) =>
      client.query(`CREATE EXTENSION pg_stat_statements;
                    CREATE SCHEMA reports;
                    CREATE TABLE reports.monthly (id integer);
                    GRANT SELECT ON reports.monthly TO PUBLIC;`),
    );
    await migrate(database, { signage: [first("signage")] });
    expect(await recorded(database)).toEqual(["signage:1"]);
  });

  it("is named where only a person can take it back: a grant outside this installation's objects", async () => {
    const database = await installation(["signage"]);
    const role = sqlIdentifier(moduleTablesRoleName(database.name, "signage"));
    for (const [on, found] of [
      ["SET ON PARAMETER session_replication_role", /parameter session_replication_role/u],
      ["EXECUTE ON FUNCTION pg_catalog.pg_read_file(text)", /function .*pg_read_file\(text\)/u],
    ] as const) {
      await withClient(database.adminUrl, (client) => client.query(`GRANT ${on} TO ${role}`));
      await provisionForModules(database.runtimeUrl, ["signage_"]);
      await expect(migrate(database, { signage: [first("signage")] })).rejects.toMatchObject(
        refusedFor("signage", found),
      );
      await withClient(database.adminUrl, (client) => client.query(`REVOKE ${on} FROM ${role}`));
    }
    await migrate(database, { signage: [first("signage")] });
    expect(statuses(await doctor(database, ["signage"]))).toEqual(PASS);
  });
});

describe("the owner of a module's tables", () => {
  it("can't sign in, has no attribute and no right of its own, and only Core's owner role may act as it", async () => {
    const database = await installation(["signage"]);
    await migrate(database, { signage: [] });
    const name = moduleTablesRoleName(database.name, "signage");
    expect(
      await rows(
        database.adminUrl,
        `SELECT NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) AS plain,
                (SELECT rolpassword IS NULL FROM pg_authid WHERE oid = r.oid) AS "noPassword",
                shobj_description(r.oid, 'pg_authid') AS marker,
                has_database_privilege(r.oid, current_database(), 'CONNECT') AS connects,
                has_schema_privilege(r.oid, 'public', 'CREATE') AS makes,
                (SELECT json_agg(json_build_array(pg_get_userbyid(m.member), m.inherit_option, m.set_option, m.admin_option))
                   FROM pg_auth_members AS m WHERE m.roleid = r.oid) AS members,
                (SELECT count(*)::int FROM pg_auth_members AS m WHERE m.member = r.oid) AS memberships
           FROM pg_roles AS r WHERE rolname = $1`,
        [name],
      ),
    ).toEqual([
      {
        connects: false,
        makes: false,
        marker: moduleTablesRoleMarker(database.name, "signage"),
        members: [[database.roles.owner, false, true, false]],
        memberships: 0,
        noPassword: true,
        plain: true,
      },
    ]);
    // Nothing of Core's: no table, and no function, the one that appends to the security history included.
    expect(
      await rows(
        database.adminUrl,
        `SELECT c.relname::text AS name FROM pg_class AS c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'S')
            AND CASE c.relkind WHEN 'S' THEN has_sequence_privilege($1, c.oid, 'USAGE, SELECT, UPDATE')
                  ELSE has_table_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                       OR has_any_column_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES') END
         UNION ALL SELECT p.proname::text FROM pg_proc AS p
          WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege($1, p.oid, 'EXECUTE')`,
        [name],
      ),
    ).toEqual([]);
    // The module's own login can't become it, nor can the API's.
    for (const url of [moduleUrlFor(database.runtimeUrl, "signage"), database.runtimeUrl]) {
      await expect(rows(url, `SET ROLE ${sqlIdentifier(name)}`)).rejects.toMatchObject({
        code: "42501",
      });
    }
  });

  it("has the same name and marker in PostgreSQL as here, whatever the lengths", async () => {
    const ids = [
      "a",
      "signage-extra",
      `a${"b".repeat(40)}`,
      `a${"b".repeat(80)}`,
      `a-${"b".repeat(80)}`,
    ];
    // Whole names, one that is cut inside a character, and one with no room left for the module's.
    const names = ["ekklesia", "church db", "é".repeat(20), "é".repeat(27), "x".repeat(63)];
    const admin = (await installation([])).adminUrl;
    for (const databaseName of names) {
      const sql = moduleTablesRoleSql(databaseName, "m.id");
      expect(
        await rows(
          admin,
          `SELECT ${sql.name} AS name, ${sql.marker} AS marker FROM unnest($1::text[]) WITH ORDINALITY AS m(id, n) ORDER BY n`,
          [ids],
        ),
        databaseName,
      ).toEqual(
        ids.map((id) => ({
          marker: moduleTablesRoleMarker(databaseName, id),
          name: moduleTablesRoleName(databaseName, id),
        })),
      );
    }
  });

  it("is reported by Doctor when somebody changed it, and repaired by provisioning", async () => {
    const database = await installation(["signage"]);
    await migrate(database, { signage: [first("signage")] });
    const name = moduleTablesRoleName(database.name, "signage");
    const role = sqlIdentifier(name);
    const login = sqlIdentifier(moduleLoginRoleName(database.name, "signage"));
    const owner = sqlIdentifier(database.roles.owner);
    for (const change of [
      `ALTER ROLE ${role} LOGIN PASSWORD 'a-password-somebody-chose'`,
      `ALTER ROLE ${role} CREATEDB`,
      `GRANT ${role} TO ${login}`,
      `GRANT ${role} TO ${owner} WITH INHERIT TRUE`,
      `GRANT pg_read_all_data TO ${role}`,
      `ALTER TABLE signage_records OWNER TO ${owner}`,
      `ALTER TABLE signage_records OWNER TO ${login}`,
    ]) {
      await withClient(database.adminUrl, (client) => client.query(change));
      const said = await doctor(database, ["signage"]);
      expect(
        Object.values(said).some((check) => check.status === "failure"),
        change,
      ).toBe(true);
      await provisionForModules(database.runtimeUrl, ["signage_"]);
      await migrate(database, { signage: [first("signage")] });
      expect(statuses(await doctor(database, ["signage"])), change).toEqual(PASS);
    }
  }, 120_000);
});
