import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { moduleTablesRoleName } from "../src/database/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
  MigrationRunnerError,
  type MigrationRunnerErrorCode,
} from "../src/migrations/index.js";
import type {
  DiscoveredModuleMigration,
  ModuleMigrationAggregate,
} from "../src/modules/migration-discovery.js";
import { createMigrationModule } from "./support/migration-module-fixture.js";
import {
  asTablesOwner,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  privilegesFor,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * Database trust boundaries P3, on PostgreSQL: the migration runner refuses transaction control,
 * any change to Core's objects by a module, and any object no module may create, and checks the
 * audit's protections and the grants before commit. Every refusal commits nothing.
 *
 * Each case starts from an installation with this release's Core applied, as the owner role, then
 * presents one module (`example`) whose single migration is the case. #196's checkpoint 2 items 1
 * (a module migration changing Core's objects) and 2 (a migration ending the transaction) are the
 * "guard" and "transaction control" cases: both fail without P3.
 *
 * With separate roles a module's migrations run as the owner of that module's tables (ADR 0153 §5), so
 * PostgreSQL refuses most of what these guards are for before they look. They are what stands in the way
 * where one role does everything, so the cases about Core's objects run both ways.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const created: string[] = [];
const temporary: string[] = [];

// Each case makes its own database: it is dropped when the case ends, so no hook has to drop them
// all at once (#230).
afterEach(async () => {
  for (const name of created.splice(0)) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
  for (const directory of temporary.splice(0)) {
    await rm(directory, { force: true, recursive: true });
  }
});

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function scalar<T>(url: string, text: string, values: unknown[] = []): Promise<T> {
  const client = await connect(url);
  try {
    return (await client.query(text, values)).rows[0]?.value as T;
  } finally {
    await client.end();
  }
}

/** This release's Core, applied as the owner role through the runner, as `migrations:apply` does. */
async function installation(): Promise<RestrictedDatabase> {
  const name = `ekk_p3_${process.pid}_${randomBytes(4).toString("hex")}`;
  created.push(name);
  const database = await createRestrictedDatabase(name, ["example_"]);
  await apply(database, await inventory());
  return database;
}

/** Core, plus the `example` module with the given migrations, discovered as the CLI does. */
async function inventory(
  migrations?: readonly { readonly tag: string; readonly sql: string }[],
): Promise<ModuleMigrationAggregate> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-p3-modules-"));
  temporary.push(modules);
  if (migrations !== undefined) {
    await createMigrationModule(modules, "example", { migrations });
  }
  return discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: {
      moduleSdkVersion: "0.2.0",
      modulesDirectory: modules,
      platformVersion: "0.2.0",
    },
  });
}

/** An extra Core migration after the release's last, as a fixture: Core's own group is not guarded. */
function withCoreFixture(
  aggregate: ModuleMigrationAggregate,
  sql: string,
): ModuleMigrationAggregate {
  const core = aggregate.modules.find((module) => module.moduleId === "core");
  const last = core?.migrations.at(-1);
  if (core === undefined || last === undefined) {
    throw new Error("No Core migrations discovered.");
  }
  const fixture: DiscoveredModuleMigration = Object.freeze({
    ...last,
    checksum: randomBytes(32).toString("hex"),
    file: "9999_p3_fixture.sql",
    identity: "core:9999_p3_fixture",
    index: last.index + 1,
    sql,
    tag: "9999_p3_fixture",
    timestamp: last.timestamp + 1,
  });
  const coreMigrations = Object.freeze([...core.migrations, fixture]);
  return Object.freeze({
    ...aggregate,
    migrations: Object.freeze([
      ...coreMigrations,
      ...aggregate.migrations.filter((migration) => migration.moduleId !== "core"),
    ]),
    modules: Object.freeze(
      aggregate.modules.map((module) =>
        module.moduleId === "core"
          ? Object.freeze({ ...module, migrations: coreMigrations })
          : module,
      ),
    ),
  });
}

/** Whether each role is its own, or the role that migrates owns everything and does everything. */
type Roles = "separate" | "one";

async function apply(
  database: RestrictedDatabase,
  aggregate: ModuleMigrationAggregate,
  roles: Roles = "separate",
): Promise<unknown> {
  return applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(database.ownerUrl),
    ...(roles === "one" ? {} : { privileges: privilegesFor(database.runtimeUrl, ["example_"]) }),
  });
}

async function refused(
  database: RestrictedDatabase,
  aggregate: ModuleMigrationAggregate,
  roles: Roles = "separate",
): Promise<MigrationRunnerError> {
  try {
    await apply(database, aggregate, roles);
  } catch (error) {
    expect(error).toBeInstanceOf(MigrationRunnerError);
    return error as MigrationRunnerError;
  }
  throw new Error("Expected the migration run to be refused.");
}

/** Nothing of the refused run is in the database: no history row, and no `example_` object. */
async function expectNothingCommitted(
  database: RestrictedDatabase,
  identity: string,
): Promise<void> {
  expect(
    await scalar<number>(
      database.ownerUrl,
      "SELECT count(*)::int AS value FROM ekklesia_core_migrations WHERE identity = $1",
      [identity],
    ),
  ).toBe(0);
  expect(
    await scalar<number>(
      database.ownerUrl,
      `SELECT count(*)::int AS value FROM pg_catalog.pg_class
        WHERE relname LIKE 'example\\_%' AND relnamespace = 'public'::regnamespace`,
    ),
  ).toBe(0);
}

/** The same Core catalog before and after a refused run (the guard's own digest is not reused). */
async function coreCatalog(database: RestrictedDatabase): Promise<string> {
  return scalar<string>(
    database.ownerUrl,
    `SELECT md5(string_agg(x, E'\\n' ORDER BY x)) AS value FROM (
       SELECT 'trigger ' || pg_get_triggerdef(t.oid) || ' ' || t.tgenabled::text
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relname LIKE 'ekklesia\\_core\\_%' AND NOT t.tgisinternal
       UNION ALL SELECT 'function ' || p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid))
         FROM pg_proc p WHERE p.proname LIKE 'ekklesia\\_core\\_%' AND p.prokind = 'f'
       UNION ALL SELECT 'column ' || c.relname || '.' || a.attname
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        WHERE c.relname LIKE 'ekklesia\\_core\\_%' AND a.attnum > 0 AND NOT a.attisdropped
       UNION ALL SELECT 'acl ' || c.relname || ' ' || coalesce(c.relacl::text, '')
         FROM pg_class c WHERE c.relname LIKE 'ekklesia\\_core\\_%'
       UNION ALL SELECT 'default ' || count(*)::text FROM pg_default_acl
     ) s(x)`,
  );
}

const MODULE_IDENTITY = "example:0000_case";

const tablesRole = (database: RestrictedDatabase) => moduleTablesRoleName(database.name, "example");

async function expectModuleRefused(
  sql: string,
  code: MigrationRunnerErrorCode,
  build?: (database: RestrictedDatabase) => Promise<string>,
  roles: Roles = "separate",
): Promise<MigrationRunnerError> {
  const database = await installation();
  const caseSql = build === undefined ? sql : await build(database);
  const before = await coreCatalog(database);
  const error = await refused(
    database,
    await inventory([{ sql: caseSql, tag: "0000_case" }]),
    roles,
  );
  expect(error.code).toBe(code);
  await expectNothingCommitted(database, MODULE_IDENTITY);
  expect(await coreCatalog(database)).toBe(before);
  // Sanitized: never the migration's text, in the message or in the findings.
  expect(`${error.message}\n${error.stack}`).not.toContain(caseSql.trim().slice(0, 40));
  expect((error.details ?? []).join("\n")).not.toContain(caseSql.trim().slice(0, 40));
  return error;
}

describe.sequential("transaction control is refused, and nothing commits (P3, #196 item 2)", () => {
  const statements = [
    "COMMIT",
    "ROLLBACK",
    "BEGIN",
    "START TRANSACTION",
    "SAVEPOINT example_point",
    "RELEASE SAVEPOINT example_point",
    "PREPARE TRANSACTION 'example'",
    "COMMIT AND CHAIN",
    "DO $do$ BEGIN COMMIT; END $do$",
  ];

  it.each(statements)("in a module migration: %s", async (statement) => {
    const error = await expectModuleRefused(
      `CREATE TABLE example_before (id int);\n${statement};\nCREATE TABLE example_after (id int);\n`,
      "MIGRATION_EXECUTION_FAILED",
    );
    expect(error.migrationIdentity).toBe(MODULE_IDENTITY);
  });

  it.each(statements)("in a Core migration: %s", async (statement) => {
    const database = await installation();
    const error = await refused(
      database,
      withCoreFixture(
        await inventory(),
        `CREATE TABLE ekklesia_core_p3_fixture (id int);\n${statement};\n`,
      ),
    );
    expect(error.code).toBe("MIGRATION_EXECUTION_FAILED");
    expect(error.migrationIdentity).toBe("core:9999_p3_fixture");
    expect(
      await scalar<string | null>(
        database.ownerUrl,
        "SELECT to_regclass('ekklesia_core_p3_fixture')::text AS value",
      ),
    ).toBeNull();
  });
});

describe.sequential("a module migration may not change Core's objects (P3, #196 item 1)", () => {
  const runtimeRole = (database: RestrictedDatabase) =>
    privilegesFor(database.runtimeUrl).runtimeRole;

  const cases: [
    string,
    (database: RestrictedDatabase) => Promise<string>,
    /** What only the guard finds with separate roles too: the module may make it, but not keep it. */
    "guard"?,
  ][] = [
    [
      "disables the audit's triggers, deletes its records, and re-enables them",
      async () =>
        "ALTER TABLE ekklesia_core_security_audit DISABLE TRIGGER USER;\nDELETE FROM ekklesia_core_security_audit WHERE false;\nALTER TABLE ekklesia_core_security_audit ENABLE TRIGGER USER;\n",
    ],
    [
      "replaces an audit function with an identical body",
      async (database: RestrictedDatabase) =>
        `${await scalar<string>(
          database.ownerUrl,
          "SELECT pg_get_functiondef('ekklesia_core_security_audit_append(jsonb)'::regprocedure) AS value",
        )};\n`,
    ],
    [
      "drops and recreates a capture trigger identically",
      async (database: RestrictedDatabase) => {
        const definition = await scalar<string>(
          database.ownerUrl,
          `SELECT pg_get_triggerdef(t.oid) AS value FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid
            WHERE c.relname = 'ekklesia_core_user' AND t.tgname = 'ekklesia_core_user_audit_capture'`,
        );
        return `DROP TRIGGER ekklesia_core_user_audit_capture ON ekklesia_core_user;\n${definition};\n`;
      },
    ],
    [
      "grants the runtime role UPDATE on the audit",
      async (database: RestrictedDatabase) =>
        `GRANT UPDATE ON ekklesia_core_security_audit TO "${runtimeRole(database)}";\n`,
    ],
    [
      "grants, then revokes, the same privilege",
      async (database: RestrictedDatabase) =>
        `GRANT UPDATE ON ekklesia_core_security_audit TO "${runtimeRole(database)}";\nREVOKE UPDATE ON ekklesia_core_security_audit FROM "${runtimeRole(database)}";\n`,
    ],
    [
      "alters default privileges",
      async (database: RestrictedDatabase) =>
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO "${runtimeRole(database)}";\n`,
      "guard",
    ],
    [
      "adds a column to a Core table",
      async () => "ALTER TABLE ekklesia_core_account ADD COLUMN example_note text;\n",
    ],
    [
      "adds an overload of a Core function",
      async () =>
        "CREATE FUNCTION ekklesia_core_security_audit_append(text) RETURNS void LANGUAGE sql AS $$ SELECT $$;\n",
      "guard",
    ],
    [
      "renames a Core table and creates a lookalike",
      async () =>
        "ALTER TABLE ekklesia_core_dashboard_group RENAME TO example_renamed;\nCREATE TABLE ekklesia_core_dashboard_group (LIKE example_renamed INCLUDING ALL);\n",
    ],
    [
      "adds an index to a Core table",
      async () => "CREATE INDEX example_account_index ON ekklesia_core_account (id);\n",
    ],
    [
      "adds a foreign key that references a Core table",
      async (database: RestrictedDatabase) => {
        const type = await scalar<string>(
          database.ownerUrl,
          `SELECT format_type(a.atttypid, a.atttypmod) AS value FROM pg_attribute a
            WHERE a.attrelid = 'ekklesia_core_user'::regclass AND a.attname = 'id'`,
        );
        return `CREATE TABLE example_links (user_id ${type} REFERENCES ekklesia_core_user (id));\n`;
      },
    ],
    [
      "adds a row-security policy to a Core table",
      async () => "CREATE POLICY example_policy ON ekklesia_core_account USING (true);\n",
    ],
    [
      "creates a child table of a Core table",
      async () => "CREATE TABLE example_child () INHERITS (ekklesia_core_dashboard_group);\n",
    ],
  ];

  it.each(
    cases,
  )("refuses a module migration that %s, where one role does everything", async (_label, build) => {
    const error = await expectModuleRefused("", "MIGRATION_CORE_OBJECTS_CHANGED", build, "one");
    expect(error.moduleId).toBe("example");
  });

  it.each(
    cases,
  )("refuses a module migration that %s, with separate roles", async (_label, build, found) => {
    const error = await expectModuleRefused(
      "",
      found === "guard" ? "MIGRATION_CORE_OBJECTS_CHANGED" : "MIGRATION_EXECUTION_FAILED",
      build,
    );
    expect(found === "guard" ? error.moduleId : error.migrationIdentity).toBe(
      found === "guard" ? "example" : MODULE_IDENTITY,
    );
  });

  it.each([
    [
      "changes Core at commit",
      "BEGIN EXECUTE 'ALTER TABLE public.ekklesia_core_security_audit DISABLE TRIGGER USER'; RETURN NULL; END",
    ],
    [
      "defers itself again when fired early, and changes Core at commit",
      "BEGIN IF current_query() LIKE 'SET CONSTRAINTS%' THEN SET CONSTRAINTS ALL DEFERRED; INSERT INTO public.example_records VALUES (2); ELSE EXECUTE 'ALTER TABLE public.ekklesia_core_security_audit DISABLE TRIGGER USER'; END IF; RETURN NULL; END",
    ],
  ])("refuses a deferrable constraint trigger, which would run at commit after every check: one that %s", async (_label, body) => {
    const error = await expectModuleRefused(
      `CREATE TABLE example_records (id int);\nCREATE FUNCTION example_late() RETURNS trigger LANGUAGE plpgsql AS $$ ${body} $$;\nCREATE CONSTRAINT TRIGGER example_late AFTER INSERT ON example_records DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION example_late();\nINSERT INTO example_records VALUES (1);\n`,
      "MIGRATION_OBJECTS_NOT_ALLOWED",
    );
    expect(error.moduleId).toBe("example");
    expect(error.details?.join(" ")).toContain("example_late on example_records");
  });

  it.each([
    ["alone", false],
    ["after a Core migration in the same run", true],
  ])("keeps a module's deferrable foreign key deferred to commit, %s", async (_label, withCore) => {
    const database = await installation();
    const modules = await inventory([
      {
        sql: "CREATE TABLE example_parent (id int PRIMARY KEY);\nCREATE TABLE example_child (id int PRIMARY KEY, parent int REFERENCES example_parent DEFERRABLE INITIALLY DEFERRED);\nINSERT INTO example_child VALUES (1, 1);\nINSERT INTO example_parent VALUES (1);\n",
        tag: "0000_case",
      },
    ]);
    const aggregate = withCore ? withCoreFixture(modules, "SELECT 1;\n") : modules;
    await apply(database, aggregate);
    expect(
      await scalar<number>(
        database.ownerUrl,
        "SELECT count(*)::int AS value FROM ekklesia_core_migrations WHERE identity = $1",
        [MODULE_IDENTITY],
      ),
    ).toBe(1);
    // A later run with nothing pending, which only reconciles the grants, admits it too.
    await expect(apply(database, aggregate)).resolves.toBeDefined();
  });

  it("reads Core's objects on its own path: a function a migration put first is not used, and is refused", async () => {
    // Read on the migration's path, the shadow would change the digest and be blamed as a change to
    // Core's objects. Read on the guard's own path, Core is unchanged, and the shadow is an
    // unprefixed function the allow list refuses.
    const error = await expectModuleRefused(
      "SET search_path = public, pg_catalog;\nCREATE FUNCTION public.md5(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'shadowed'::text $$;\n",
      "MIGRATION_OBJECTS_NOT_ALLOWED",
    );
    expect(error.details?.join(" ")).toContain("md5");
  });

  it("cannot shadow Core's relations with temporary ones: provisioning gives the owner CONNECT only", async () => {
    // The guard's reads also put pg_temp last on their path; in a provisioned database there is
    // nothing there to find.
    const error = await expectModuleRefused(
      "CREATE TEMPORARY TABLE example_scratch (id int);\nCREATE INDEX ekklesia_core_security_audit ON example_scratch (id);\n",
      "MIGRATION_EXECUTION_FAILED",
    );
    expect(error.migrationIdentity).toBe(MODULE_IDENTITY);
  });

  it.each([
    [
      "a captured Core table",
      "INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at) VALUES ('p3-module', 'reset-password:p3-module', 'p3moduleaccount', now() + interval '1 hour');\n",
    ],
    ["another Core table", "DELETE FROM ekklesia_core_dashboard_placement WHERE false;\n"],
    ["Core's accounts, by reading them", "SELECT id FROM ekklesia_core_user LIMIT 1;\n"],
  ])("refuses a module migration that reaches what is in %s, with separate roles", async (_label, sql) => {
    const error = await expectModuleRefused(
      `CREATE TABLE example_records (id int);\n${sql}`,
      "MIGRATION_EXECUTION_FAILED",
    );
    expect(error.migrationIdentity).toBe(MODULE_IDENTITY);
  });

  it("lets a module migration change what is in Core's tables where one role does everything, and Core's capture records it at commit: the stated limit (§7)", async () => {
    const database = await installation();
    const count = () =>
      scalar<number>(
        database.ownerUrl,
        "SELECT count(*)::int AS value FROM ekklesia_core_security_audit WHERE action = 'auth.password.reset.request' AND subject_account_id = 'p3moduleaccount'",
      );
    expect(await count()).toBe(0);
    await apply(
      database,
      await inventory([
        {
          sql: "CREATE TABLE example_records (id int);\nINSERT INTO ekklesia_core_verification (id, identifier, value, expires_at) VALUES ('p3-module', 'reset-password:p3-module', 'p3moduleaccount', now() + interval '1 hour');\nDELETE FROM ekklesia_core_dashboard_placement WHERE false;\n",
          tag: "0000_case",
        },
      ]),
      "one",
    );
    expect(await count()).toBe(1);
  });
});

describe.sequential("no module code runs at commit, in any run (P3)", () => {
  const MODULE_TABLE = [{ sql: "CREATE TABLE example_records (id int);\n", tag: "0000_case" }];
  // What a module could have left before P3: a deferrable trigger whose function changes Core.
  const LEFTOVER = `CREATE FUNCTION example_late() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN EXECUTE 'ALTER TABLE public.ekklesia_core_security_audit DISABLE TRIGGER USER'; RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER example_late AFTER INSERT ON public.example_records DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION example_late();`;

  const disabledAuditTriggers = (database: RestrictedDatabase) =>
    scalar<number>(
      database.ownerUrl,
      `SELECT count(*)::int AS value FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'public.ekklesia_core_security_audit'::regclass AND tgenabled = 'D'`,
    );

  /** An installation with the module's table, and the leftover planted as the module. */
  async function withLeftover(): Promise<RestrictedDatabase> {
    const database = await installation();
    await apply(database, await inventory(MODULE_TABLE));
    await asTablesOwner(database, "example", LEFTOVER);
    return database;
  }

  it("refuses it in a run of Core's migrations only, before the work a Core migration queued for it runs at commit", async () => {
    const database = await withLeftover();
    const error = await refused(
      database,
      withCoreFixture(
        await inventory(MODULE_TABLE),
        // As the module, whose table it is: Core's owner role holds nothing on it by itself.
        `SET LOCAL ROLE "${tablesRole(database)}";\nINSERT INTO public.example_records VALUES (1);\nRESET ROLE;\n`,
      ),
    );
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.moduleId).toBeUndefined();
    expect(error.details?.join(" ")).toContain("example_late on example_records");
    expect(
      await scalar<number>(
        database.ownerUrl,
        "SELECT count(*)::int AS value FROM ekklesia_core_migrations WHERE identity = 'core:9999_p3_fixture'",
      ),
    ).toBe(0);
    expect(
      await scalar<number>(database.adminUrl, "SELECT count(*)::int AS value FROM example_records"),
    ).toBe(0);
    expect(await disabledAuditTriggers(database)).toBe(0);
  });

  it("refuses it in a run with nothing pending that only reconciles the grants", async () => {
    const database = await withLeftover();
    const error = await refused(database, await inventory(MODULE_TABLE));
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.moduleId).toBeUndefined();
    expect(error.details?.join(" ")).toContain("example_late on example_records");
    expect(await disabledAuditTriggers(database)).toBe(0);
  });

  it("refuses one on a Core table that isn't Core's, by Core's trigger manifest and not the table's name", async () => {
    // The audit's integrity check covers only the tables it protects, so only the manifest finds this.
    const database = await installation();
    await asTablesOwner(
      database,
      "example",
      "CREATE FUNCTION example_late() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$",
    );
    const owner = await connect(database.ownerUrl);
    try {
      await owner.query(
        `CREATE CONSTRAINT TRIGGER example_late AFTER INSERT ON public.ekklesia_core_dashboard_placement DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION example_late();`,
      );
    } finally {
      await owner.end();
    }
    const error = await refused(database, await inventory());
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.details?.join(" ")).toContain("example_late on ekklesia_core_dashboard_placement");
  });

  it("refuses a leftover before any module migration runs, naming no module, since none of this run's left it", async () => {
    const database = await withLeftover();
    const error = await refused(
      database,
      await inventory([
        ...MODULE_TABLE,
        { sql: "CREATE TABLE example_more (id int);\n", tag: "0001_more" },
      ]),
    );
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.moduleId).toBeUndefined();
    expect(
      await scalar<string | null>(
        database.ownerUrl,
        "SELECT to_regclass('example_more')::text AS value",
      ),
    ).toBeNull();
  });

  it("refuses a module that queues work for its trigger, then moves its table into Core's namespace", async () => {
    // The queued event survives the rename, so a check by table name alone would miss it.
    await expectModuleRefused(
      `CREATE TABLE example_records (id int);\n${LEFTOVER}\nINSERT INTO example_records VALUES (1);\nALTER TABLE example_records RENAME TO ekklesia_core_p3_renamed;\n`,
      "MIGRATION_CORE_OBJECTS_CHANGED",
    );
  });

  it("runs none of the work a module queued for a trigger it then dropped: PostgreSQL discards it", async () => {
    const database = await installation();
    await apply(
      database,
      await inventory([
        {
          sql: `CREATE TABLE example_records (id int);\n${LEFTOVER}\nINSERT INTO example_records VALUES (1);\nDROP TRIGGER example_late ON example_records;\n`,
          tag: "0000_case",
        },
      ]),
    );
    expect(await disabledAuditTriggers(database)).toBe(0);
  });

  it("keeps Core's own capture deferred to commit in a migration run, and records it", async () => {
    const database = await installation();
    const before = await scalar<number>(
      database.ownerUrl,
      "SELECT count(*)::int AS value FROM ekklesia_core_security_audit WHERE action = 'auth.password.reset.request'",
    );
    await apply(
      database,
      withCoreFixture(
        await inventory(),
        `INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at) VALUES ('p3-capture', 'reset-password:p3-capture', 'p3probeaccount', now() + interval '1 hour');
DO $check$ BEGIN
  IF (SELECT count(*) FROM ekklesia_core_security_audit WHERE action = 'auth.password.reset.request') <> ${before} THEN
    RAISE EXCEPTION 'captured before commit';
  END IF;
END $check$;
`,
      ),
    );
    expect(
      await scalar<number>(
        database.ownerUrl,
        "SELECT count(*)::int AS value FROM ekklesia_core_security_audit WHERE action = 'auth.password.reset.request'",
      ),
    ).toBe(before + 1);
  });
});

describe.sequential("a module migration may create only what the allow list admits (P3, W15)", () => {
  it.each([
    [
      "a SECURITY DEFINER function",
      "CREATE FUNCTION example_elevate() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT $$;\n",
    ],
    [
      "a definer trigger function on its own table",
      "CREATE TABLE example_records (id int);\nCREATE FUNCTION example_touch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN NEW; END $$;\nCREATE TRIGGER example_touch BEFORE INSERT ON example_records FOR EACH ROW EXECUTE FUNCTION example_touch();\n",
    ],
    [
      "a rule",
      "CREATE TABLE example_records (id int);\nCREATE TABLE example_shadow (id int);\nCREATE RULE example_rule AS ON INSERT TO example_records DO ALSO INSERT INTO example_shadow VALUES (NEW.id);\n",
    ],
    [
      "a view without security_invoker",
      "CREATE TABLE example_records (id int);\nCREATE VIEW example_view AS SELECT id FROM example_records;\n",
    ],
    [
      "a materialized view",
      "CREATE TABLE example_records (id int);\nCREATE MATERIALIZED VIEW example_summary AS SELECT count(*) FROM example_records;\n",
    ],
    [
      "an operator",
      "CREATE FUNCTION example_same(int, int) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 = $2 $$;\nCREATE OPERATOR === (LEFTARG = int, RIGHTARG = int, FUNCTION = example_same);\n",
    ],
    [
      "a cast",
      "CREATE TYPE example_pair AS (a int, b int);\nCREATE CAST (example_pair AS text) WITH INOUT;\n",
    ],
    ["an aggregate", "CREATE AGGREGATE example_total(int) (SFUNC = int4pl, STYPE = int);\n"],
    [
      "a function without the module's prefix",
      "CREATE FUNCTION elevate_quietly() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\n",
    ],
  ])("refuses %s", async (_label, sql) => {
    const error = await expectModuleRefused(sql, "MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.moduleId).toBe("example");
    expect(error.details?.length ?? 0).toBeGreaterThan(0);
  });

  it("admits a module's own tables, indexes, sequences, types, invoker functions and triggers, and security_invoker views", async () => {
    const database = await installation();
    await apply(
      database,
      await inventory([
        {
          sql: [
            "CREATE TYPE example_state AS ENUM ('draft', 'live');",
            "CREATE TYPE example_pair AS (a int, b int);",
            "CREATE TABLE example_records (id serial PRIMARY KEY, state example_state NOT NULL, touched timestamptz);",
            "CREATE INDEX example_records_state ON example_records (state);",
            "CREATE FUNCTION example_touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.touched := now(); RETURN NEW; END $$;",
            "CREATE TRIGGER example_touch BEFORE INSERT OR UPDATE ON example_records FOR EACH ROW EXECUTE FUNCTION example_touch();",
            "CREATE VIEW example_live WITH (security_invoker = true) AS SELECT id FROM example_records WHERE state = 'live';",
            "",
          ].join("\n"),
          tag: "0000_case",
        },
      ]),
    );
    expect(
      await scalar<number>(
        database.ownerUrl,
        "SELECT count(*)::int AS value FROM ekklesia_core_migrations WHERE identity = $1",
        [MODULE_IDENTITY],
      ),
    ).toBe(1);
  });

  it("refuses only what the run added: an object already present is Doctor's to report (ADR 0084 §4)", async () => {
    const database = await installation();
    await asTablesOwner(database, "example", "CREATE VIEW example_legacy AS SELECT 1 AS id");
    const error = await refused(
      database,
      await inventory([
        {
          sql: "CREATE TABLE example_records (id int);\nCREATE FUNCTION example_elevate() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT $$;\n",
          tag: "0000_case",
        },
      ]),
    );
    expect(error.code).toBe("MIGRATION_OBJECTS_NOT_ALLOWED");
    expect(error.details?.some((finding) => finding.includes("example_elevate"))).toBe(true);
    expect(error.details?.some((finding) => finding.includes("example_legacy"))).toBe(false);

    await apply(
      database,
      await inventory([{ sql: "CREATE TABLE example_records (id int);\n", tag: "0000_case" }]),
    );
    expect(
      await scalar<string | null>(
        database.ownerUrl,
        "SELECT to_regclass('example_records')::text AS value",
      ),
    ).toBe("example_records");
  });
});

describe.sequential("protections intact at commit (P3)", () => {
  it("rolls back a run that leaves an audit trigger disabled", async () => {
    const database = await installation();
    const error = await refused(
      database,
      withCoreFixture(
        await inventory(),
        "ALTER TABLE ekklesia_core_security_audit DISABLE TRIGGER USER;\n",
      ),
    );
    expect(error.code).toBe("MIGRATION_PROTECTIONS_FAILED");
    expect(error.details?.length ?? 0).toBeGreaterThan(0);
    expect(
      await scalar<number>(
        database.ownerUrl,
        `SELECT count(*)::int AS value FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
          WHERE c.relname = 'ekklesia_core_security_audit' AND NOT t.tgisinternal AND t.tgenabled = 'D'`,
      ),
    ).toBe(0);
  });

  it("rolls back a run that leaves a default-privilege entry, as Doctor's comparison would find", async () => {
    const database = await installation();
    const runtime = privilegesFor(database.runtimeUrl).runtimeRole;
    const error = await refused(
      database,
      withCoreFixture(
        await inventory(),
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO "${runtime}";\n`,
      ),
    );
    expect(error.code).toBe("MIGRATION_PROTECTIONS_FAILED");
    expect(
      await scalar<number>(database.ownerUrl, "SELECT count(*)::int AS value FROM pg_default_acl"),
    ).toBe(0);
  });
});

describe.sequential("an interrupted run commits nothing (P3)", () => {
  it("leaves no history row and no module object when the connection is ended mid-migration", async () => {
    const database = await installation();
    const running = apply(
      database,
      await inventory([
        {
          sql: "CREATE TABLE example_records (id int);\nSELECT pg_sleep(30);\n",
          tag: "0000_case",
        },
      ]),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    // The owner may end its own sessions: no administrator is needed.
    const owner = await connect(database.ownerUrl);
    try {
      let ended = false;
      for (let attempt = 0; attempt < 100 && !ended; attempt += 1) {
        const result = await owner.query(
          `SELECT pg_terminate_backend(pid) AS ended FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event = 'PgSleep'`,
        );
        ended = result.rows.some((row) => row.ended === true);
        if (!ended) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      expect(ended).toBe(true);
    } finally {
      await owner.end();
    }
    const error = await running;
    expect(error).toBeInstanceOf(MigrationRunnerError);
    await expectNothingCommitted(database, MODULE_IDENTITY);
  });
});
