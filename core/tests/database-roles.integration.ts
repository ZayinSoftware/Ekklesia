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
  CORE_TRIGGER_MANIFEST,
  createDatabaseProvisioningSql,
  createPrivilegeReconciliationSql,
  databaseRoleNames,
  moduleTablesRoleName,
  readDatabaseRoleDiagnosis,
  sqlIdentifier,
} from "../src/database/index.js";
import {
  type DatabaseRoleCheck,
  databaseRoleChecks,
} from "../src/diagnostics/database-role-checks.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
  MigrationRunnerError,
} from "../src/migrations/index.js";
import type { ModuleMigrationAggregate } from "../src/modules/index.js";
import { createMigrationModule } from "./support/migration-module-fixture.js";
import {
  adminDatabaseUrl,
  asTablesOwner,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  databaseUrl,
  dropRestrictedDatabase,
  migrationPrivileges,
  modulePrefixesOf,
  moduleUrlFor,
  provisionDatabaseRoles,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * ADR 0084, phase P1a, against a real PostgreSQL: the owner and runtime roles provisioned exactly as
 * an installation provisions them, what each can and cannot do, what Doctor reports, and the
 * owner-rights objects and paths D10 detects. Every probe runs in a transaction that is rolled back,
 * so one cannot affect the next.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const tracked = new Set<string>();
const directories: string[] = [];

function name(label: string): string {
  return `ekk_roles_${label}_${randomBytes(3).toString("hex")}`;
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function withClient<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = await connect(url);
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The SQLSTATE a statement fails with, or `undefined` when it succeeds. Always rolled back. */
async function sqlState(url: string, statement: string): Promise<string | undefined> {
  return withClient(url, async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(statement);
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code ?? "unknown";
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
    }
  });
}

async function emptyModules(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-roles-modules-"));
  directories.push(directory);
  return directory;
}

async function aggregateFor(modulesDirectory: string): Promise<ModuleMigrationAggregate> {
  return discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: { moduleSdkVersion: "0.2.0", modulesDirectory, platformVersion: "0.2.0" },
  });
}

/** `pnpm migrations:apply` in split-role mode: as the owner, reconciling the runtime role's grants. */
async function migrate(database: RestrictedDatabase, modulesDirectory?: string) {
  const aggregate = await aggregateFor(modulesDirectory ?? (await emptyModules()));
  return applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(database.ownerUrl),
    privileges: migrationPrivileges(database, modulePrefixesOf(aggregate)),
  });
}

async function provisioned(label: string, modulesDirectory?: string): Promise<RestrictedDatabase> {
  const prefixes =
    modulesDirectory === undefined ? [] : modulePrefixesOf(await aggregateFor(modulesDirectory));
  const database = await createRestrictedDatabase(trackName(label), prefixes);
  await migrate(database, modulesDirectory);
  return database;
}

function trackName(label: string): string {
  const generated = name(label);
  tracked.add(generated);
  return generated;
}

interface Checks {
  readonly roles: DatabaseRoleCheck;
  readonly modules: DatabaseRoleCheck;
  readonly privileges: DatabaseRoleCheck;
  readonly ownerRights: DatabaseRoleCheck;
}

/** Doctor's database checks, read through `url` exactly as `pnpm doctor` reads them. */
async function doctor(
  url: string,
  modulePrefixes: readonly string[] = [],
  migrationCredentialInEnvironment = false,
): Promise<Checks> {
  const [roles, modules, privileges, ownerRights] = databaseRoleChecks(
    await readDatabaseRoleDiagnosis(url, {
      connectionTimeoutMs: 10_000,
      operationTimeoutMs: 30_000,
    }),
    { migrationCredentialInEnvironment, modulePrefixes },
  ) as [DatabaseRoleCheck, DatabaseRoleCheck, DatabaseRoleCheck, DatabaseRoleCheck];
  return { modules, ownerRights, privileges, roles };
}

/** Every grant, owner, and role attribute that matters, as one comparable text, read as superuser. */
async function privilegeSnapshot(database: RestrictedDatabase): Promise<string> {
  return withClient(database.adminUrl, async (client) => {
    const result = await client.query<{ line: string }>(
      `
      SELECT 'rel ' || c.relname || ' ' || pg_get_userbyid(c.relowner) || ' ' || coalesce(c.relacl::text, '-') AS line
        FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','v','S','m')
      UNION ALL
      SELECT 'fn ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' ' || coalesce(p.proacl::text, '-')
        FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      UNION ALL
      SELECT 'schema ' || n.nspname || ' ' || pg_get_userbyid(n.nspowner) || ' ' || coalesce(n.nspacl::text, '-')
        FROM pg_namespace n WHERE n.nspname = 'public'
      UNION ALL
      SELECT 'db ' || coalesce(d.datacl::text, '-') FROM pg_database d WHERE d.datname = current_database()
      UNION ALL
      SELECT 'role ' || r.rolname || ' ' || r.rolsuper || r.rolcreatedb || r.rolcreaterole || r.rolinherit || r.rolcanlogin
        FROM pg_roles r WHERE r.rolname = ANY ($1::text[])
      ORDER BY 1`,
      [[database.roles.owner, database.roles.runtime]],
    );
    return result.rows.map((row) => row.line).join("\n");
  });
}

afterAll(async () => {
  for (const database of [...tracked]) {
    await dropRestrictedDatabase(database).catch(() => undefined);
  }
  for (const directory of directories) {
    await rm(directory, { force: true, recursive: true });
  }
}, 120_000);

describe("provisioning (ADR 0084 §1, §7)", () => {
  it("makes two restricted roles: the owner owns everything in public, the runtime role nothing", async () => {
    const database = await provisioned("fresh");
    await assertRestrictedRuntime(database.runtimeUrl);
    const roles = await withClient(
      database.adminUrl,
      async (client) =>
        (
          await client.query(
            `SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
                  rolinherit, rolcanlogin, left(rolpassword, 14) AS verifier
             FROM pg_authid WHERE rolname = ANY ($1::text[]) ORDER BY rolname`,
            [[database.roles.owner, database.roles.runtime]],
          )
        ).rows,
    );
    for (const role of roles) {
      expect(role).toMatchObject({
        rolbypassrls: false,
        rolcanlogin: true,
        rolcreatedb: false,
        rolcreaterole: false,
        rolinherit: false,
        rolreplication: false,
        rolsuper: false,
        verifier: "SCRAM-SHA-256$",
      });
    }
    const owners = await withClient(
      database.adminUrl,
      async (client) =>
        (
          await client.query<{ owner: string; count: number }>(
            `SELECT pg_get_userbyid(o.owner) AS owner, count(*)::int AS count FROM (
             SELECT relowner AS owner FROM pg_class WHERE relnamespace = 'public'::regnamespace
             UNION ALL SELECT proowner FROM pg_proc WHERE pronamespace = 'public'::regnamespace
             UNION ALL SELECT nspowner FROM pg_namespace WHERE nspname = 'public') AS o
            GROUP BY 1`,
          )
        ).rows,
    );
    expect(owners).toEqual([{ count: expect.any(Number), owner: database.roles.owner }]);
    const checks = await doctor(database.runtimeUrl);
    expect([checks.roles.status, checks.privileges.status, checks.ownerRights.status]).toEqual([
      "pass",
      "pass",
      "pass",
    ]);
  });

  it("is idempotent: provisioning and reconciling again change no grant, owner, or attribute", async () => {
    const database = await provisioned("idempotent");
    const before = await privilegeSnapshot(database);
    const again = await provisionDatabaseRoles(database.name);
    const second = await migrate(again);
    expect(second).toMatchObject({ noOp: true, privilegesReconciledFor: database.roles.runtime });
    expect(await privilegeSnapshot(again)).toBe(before);
  });

  it("converts an existing single-role database without touching its data", async () => {
    const label = trackName("convert");
    await withClient(adminDatabaseUrl(), (client) =>
      client.query(`CREATE DATABASE ${sqlIdentifier(label)} TEMPLATE template0`),
    );
    // Today's shape: everything migrated, and written, by the superuser.
    const superuserUrl = databaseUrl(label);
    await applyModuleMigrations({
      aggregate: await aggregateFor(await emptyModules()),
      database: createPostgresMigrationDatabase(superuserUrl),
    });
    await withClient(superuserUrl, (client) =>
      client.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ('u_before', 'Before', 'before@example.test', true, now(), now())`,
      ),
    );
    const single = await doctor(superuserUrl);
    expect(single.roles.status).toBe("warning");
    expect(single.privileges.status).toBe("skipped");

    const database = await provisionDatabaseRoles(label);
    await migrate(database);
    await assertRestrictedRuntime(database.runtimeUrl);
    const rows = await withClient(
      database.runtimeUrl,
      async (client) =>
        (await client.query("SELECT email FROM ekklesia_core_user WHERE id = 'u_before'")).rows,
    );
    expect(rows).toEqual([{ email: "before@example.test" }]);
    const checks = await doctor(database.runtimeUrl);
    expect([checks.roles.status, checks.privileges.status]).toEqual(["pass", "pass"]);
  });

  it("refuses to adopt a role it did not make, to run in another database, or to run as anything but a superuser", async () => {
    const label = trackName("guards");
    const names = databaseRoleNames(label);
    await withClient(adminDatabaseUrl(), async (client) => {
      await client.query(`CREATE DATABASE ${sqlIdentifier(label)} TEMPLATE template0`);
      await client.query(`CREATE ROLE ${sqlIdentifier(names.runtime)} LOGIN`);
    });
    const sql = createDatabaseProvisioningSql({
      databaseName: label,
      moduleDatabaseSecret: "0123456789abcdef".repeat(4),
      modulePrefixes: [],
      ownerPassword: "owner-password-0123456789",
      runtimePassword: "runtime-password-012345",
      sealerPassword: "sealer-password-0123456",
    });
    const refusal = async (url: string) =>
      withClient(url, async (client) => {
        try {
          await client.query(sql);
          return "applied";
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          return (error as Error).message;
        }
      });
    expect(await refusal(databaseUrl(label))).toContain("was not provisioned for this database");
    await withClient(adminDatabaseUrl(), (client) =>
      client.query(`DROP ROLE ${sqlIdentifier(names.runtime)}`),
    );
    expect(await refusal(adminDatabaseUrl())).toContain("connected to a different database");
    const other = await provisioned("guards_other");
    expect(await refusal(other.ownerUrl)).toContain("run this as the bootstrap superuser");
    // Nothing was created by the refused runs.
    const leftover = await withClient(
      adminDatabaseUrl(),
      async (client) =>
        (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [names.owner])).rows,
    );
    expect(leftover).toEqual([]);
  });

  it("derives valid, distinct roles from long, colliding, non-ASCII, and quoted database names", async () => {
    const shared = `ekk_roles_${"long_shared_prefix_".repeat(2)}`;
    const labels = [
      `${shared}first_${randomBytes(2).toString("hex")}`,
      `${shared}secnd_${randomBytes(2).toString("hex")}`,
      `ekk_roles_gemeinde_müller_${randomBytes(2).toString("hex")}`,
      `ekk_roles_"quoted"_${randomBytes(2).toString("hex")}`,
    ];
    const roles = new Set<string>();
    for (const label of labels) {
      tracked.add(label);
      const database = await createRestrictedDatabase(label);
      await migrate(database);
      await assertRestrictedRuntime(database.runtimeUrl);
      roles.add(database.roles.owner);
      roles.add(database.roles.runtime);
      expect(new TextEncoder().encode(database.roles.runtime).length).toBeLessThanOrEqual(63);
      const { privileges } = await doctor(database.runtimeUrl);
      expect(privileges.status, `${label}: ${privileges.details.join(" | ")}`).toBe("pass");
    }
    expect(roles.size).toBe(labels.length * 2);
  });
});

describe("the privilege manifest", () => {
  it("names exactly the tables, functions, and triggers a migrated database has", async () => {
    const database = await provisioned("manifest");
    const actual = await withClient(database.adminUrl, async (client) => ({
      functions: (
        await client.query<{ signature: string }>(
          `SELECT p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS signature
             FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`,
        )
      ).rows.map((row) => row.signature),
      tables: (
        await client.query<{ name: string }>(
          `SELECT relname AS name FROM pg_class
            WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`,
        )
      ).rows.map((row) => row.name),
      triggers: (
        await client.query<{ name: string }>(
          `SELECT c.relname || '.' || t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
            WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal ORDER BY 1`,
        )
      ).rows.map((row) => row.name),
    }));
    expect(actual.tables).toEqual(Object.keys(CORE_TABLE_MANIFEST).sort());
    expect(actual.functions).toEqual(Object.keys(CORE_FUNCTION_MANIFEST).sort());
    expect(actual.triggers).toEqual([...CORE_TRIGGER_MANIFEST].sort());
  });
});

describe("the runtime role (ADR 0084 §1, §5.5), and a module's login (ADR 0153 §1)", () => {
  let database: RestrictedDatabase;
  let modules: string;

  beforeAll(async () => {
    modules = await emptyModules();
    await createMigrationModule(modules, "video", {
      migrations: [
        {
          sql: 'CREATE TABLE "video_clips" ("id" serial PRIMARY KEY, "title" text NOT NULL);\n',
          tag: "0000_initial",
        },
      ],
    });
    database = await provisioned("runtime", modules);
  });

  it("does its supported work: sign-in capture, appends, reads, history; a module's rows are its login's work", async () => {
    await withClient(database.runtimeUrl, async (client) => {
      await client.query("BEGIN");
      try {
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await client.query(
          `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ('u_rt', 'Runtime', 'runtime@example.test', true, now(), now())`,
        );
        await client.query(
          `INSERT INTO ekklesia_core_session (id, user_id, token, expires_at, created_at, updated_at)
           VALUES ('s_rt', 'u_rt', 't_rt', now() + interval '1 day', now(), now())`,
        );
        await client.query(
          `SELECT ekklesia_core_security_audit_append(jsonb_build_object(
             'source', 'core', 'category', 'platform', 'action', 'platform.probe', 'actionVersion', 1,
             'outcome', 'succeeded', 'retentionClass', 'routine',
             'actor', jsonb_build_object('kind', 'system', 'id', null)))`,
        );
        const actions = (
          await client.query<{ action: string }>(
            "SELECT action FROM ekklesia_core_security_audit ORDER BY position",
          )
        ).rows.map((row) => row.action);
        expect(actions).toEqual(["account.created", "auth.signin", "platform.probe"]);
        expect(
          (await client.query("SELECT count(*)::int AS n FROM ekklesia_core_migrations")).rows,
        ).toEqual([{ n: 34 }]); // Core's 33 (0025 is S4a's church name and branding, 0026 Dashboard mail's applied-result index, 0027 reset links stored as hashes, 0028 platform encryption's keys, 0029 the church's time zone, 0030 Core's part of a module's transaction, 0032 sessions' client reduced, 0032 rooms and device names) and the module's one
        expect(
          (await client.query("SELECT count(*)::int AS n FROM ekklesia_core_installation")).rows,
        ).toEqual([{ n: 1 }]);
      } finally {
        await client.query("ROLLBACK");
      }
    });
    await withClient(moduleUrlFor(database.runtimeUrl, "video"), async (client) => {
      await client.query("INSERT INTO video_clips (title) VALUES ('a'), ('b')");
      await client.query("UPDATE video_clips SET title = 'c' WHERE title = 'a'");
      await client.query("DELETE FROM video_clips WHERE title = 'b'");
      expect((await client.query("SELECT id, title FROM video_clips")).rows).toEqual([
        { id: 1, title: "c" },
      ]);
    });
    expect(await sqlState(database.runtimeUrl, "SELECT * FROM video_clips")).toBe("42501");
  });

  const refused: readonly (readonly [string, (owner: string) => string])[] = [
    ["become the owner with SET ROLE", (owner) => `SET ROLE ${sqlIdentifier(owner)}`],
    [
      "become the owner with set_config('role')",
      (owner) => `SELECT set_config('role', '${owner}', true)`,
    ],
    [
      "become the owner with SET SESSION AUTHORIZATION",
      (owner) => `SET SESSION AUTHORIZATION ${sqlIdentifier(owner)}`,
    ],
    ["read a server file", () => "SELECT pg_read_file('postgresql.conf')"],
    ["read a server file with COPY", () => "COPY ekklesia_core_user FROM '/etc/passwd'"],
    ["run a program with COPY", () => "COPY (SELECT 1) TO PROGRAM 'id'"],
    ["import a server file as a large object", () => "SELECT lo_import('/etc/passwd')"],
    ["create a table in public", () => "CREATE TABLE public.ekklesia_core_shadow (id int)"],
    ["create a schema", () => "CREATE SCHEMA shadow"],
    [
      "create a temporary table that shadows Core's",
      () => "CREATE TEMP TABLE ekklesia_core_grant (id int)",
    ],
    [
      "create a temporary function",
      () => "CREATE FUNCTION pg_temp.f() RETURNS int LANGUAGE sql AS 'SELECT 1'",
    ],
    [
      "create a SECURITY DEFINER function",
      () =>
        "CREATE FUNCTION public.video_escalate() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'",
    ],
    ["create a view", () => "CREATE VIEW public.video_view AS SELECT 1 AS x"],
    ["create an extension", () => "CREATE EXTENSION IF NOT EXISTS pgcrypto"],
    [
      "replace an audit function",
      () =>
        "CREATE OR REPLACE FUNCTION ekklesia_core_security_audit_refuse() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'",
    ],
    [
      "make an audit function a definer",
      () => "ALTER FUNCTION ekklesia_core_security_audit_append(jsonb) SECURITY DEFINER",
    ],
    ["drop an audit function", () => "DROP FUNCTION ekklesia_core_security_audit_refuse() CASCADE"],
    [
      "disable a refusal trigger",
      () =>
        "ALTER TABLE ekklesia_core_security_audit DISABLE TRIGGER ekklesia_core_security_audit_refuse_delete",
    ],
    [
      "disable a capture trigger",
      () => "ALTER TABLE ekklesia_core_session DISABLE TRIGGER ekklesia_core_session_audit_capture",
    ],
    [
      "drop a refusal trigger",
      () =>
        "DROP TRIGGER ekklesia_core_security_audit_refuse_delete ON ekklesia_core_security_audit",
    ],
    [
      "add a trigger to a Core table",
      () =>
        "CREATE TRIGGER video_spy AFTER INSERT ON ekklesia_core_user FOR EACH ROW EXECUTE FUNCTION ekklesia_core_security_audit_capture_user()",
    ],
    ["update an audit record", () => "UPDATE ekklesia_core_security_audit SET actor_id = 'forged'"],
    ["delete an audit record", () => "DELETE FROM ekklesia_core_security_audit"],
    ["truncate the audit", () => "TRUNCATE ekklesia_core_security_audit"],
    [
      "update or delete a link",
      () => "UPDATE ekklesia_core_security_audit_link SET sealed_at = now()",
    ],
    [
      "rewrite a recorded digest",
      () => "UPDATE ekklesia_core_security_audit_function SET definition_sha256 = repeat('0', 64)",
    ],
    [
      "write the frozen authorization audit",
      () =>
        "INSERT INTO ekklesia_core_authorization_audit (action, actor_type, subject_user_id) VALUES ('grant.create', 'system', 'u')",
    ],
    [
      "write the migration history",
      () =>
        "INSERT INTO ekklesia_core_migrations (identity, module_id, migration_tag, migration_index, checksum) VALUES ('x:0000_x', 'x', '0000_x', 0, 'x')",
    ],
    ["truncate an ordinary Core table", () => "TRUNCATE ekklesia_core_grant"],
    [
      "lock the audit exclusively",
      () => "LOCK TABLE ekklesia_core_security_audit IN ACCESS EXCLUSIVE MODE",
    ],
    [
      "take ownership of a table",
      (owner) => `ALTER TABLE ekklesia_core_user OWNER TO ${sqlIdentifier(owner)}`,
    ],
    ["change a module's table", () => "ALTER TABLE video_clips ADD COLUMN spy text"],
    [
      "set default privileges for the owner",
      (owner) =>
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${sqlIdentifier(owner)} GRANT ALL ON TABLES TO PUBLIC`,
    ],
    [
      "give itself a default for the audit's flags",
      () => "ALTER ROLE CURRENT_USER SET ekklesia.security_audit_append = 'on'",
    ],
    [
      "give the database a default for the audit's flags",
      () =>
        "DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET ekklesia.audit_attributed = %L', current_database(), 'on'); END $$",
    ],
    [
      "change the owner's password",
      (owner) => `ALTER ROLE ${sqlIdentifier(owner)} PASSWORD 'stolen-password-0123'`,
    ],
    ["grant itself an attribute", () => "ALTER ROLE CURRENT_USER CREATEROLE"],
  ];

  for (const [what, statement] of refused) {
    it(`cannot ${what}`, async () => {
      for (const url of [database.runtimeUrl, moduleUrlFor(database.runtimeUrl, "video")]) {
        expect(await sqlState(url, statement(database.roles.owner))).toBe("42501");
      }
    });
  }

  it("cannot grant itself, or anyone, a privilege it does not own", async () => {
    await withClient(database.runtimeUrl, async (client) => {
      await client.query("BEGIN");
      try {
        // PostgreSQL answers a grant by a role without the grant option with a warning and no
        // effect, not an error; what matters is that nothing changes.
        await client.query(
          "GRANT UPDATE, DELETE, TRUNCATE ON ekklesia_core_security_audit TO CURRENT_USER",
        );
        await client.query("GRANT ALL ON ekklesia_core_migrations TO PUBLIC");
        const held = await client.query<{ update: boolean; truncate: boolean; history: boolean }>(
          `SELECT has_table_privilege('ekklesia_core_security_audit', 'UPDATE') AS update,
                  has_table_privilege('ekklesia_core_security_audit', 'TRUNCATE') AS truncate,
                  has_table_privilege('ekklesia_core_migrations', 'INSERT') AS history`,
        );
        expect(held.rows).toEqual([{ history: false, truncate: false, update: false }]);
      } finally {
        await client.query("ROLLBACK");
      }
    });
  });

  it("writes nothing in the audit but through the append function: the interim P4 removes is gone, and named", async () => {
    // ADR 0084 §5 and §6, P2 and P4: the append function is a definer, so the runtime role cannot
    // insert a record itself or update the restore marker; and the sealer runs in the audit worker as
    // its own role, so the runtime role no longer writes links or the sealer's progress. Each was
    // asserted as allowed here until P4; each is now refused, so the separation cannot quietly widen.
    const direct = `SELECT set_config('ekklesia.security_audit_append', 'on', true);
      INSERT INTO ekklesia_core_security_audit (id, xid, envelope_version, imported, source, category,
        action, action_version, outcome, actor_kind, metadata, retention_class, occurred_at)
      VALUES (gen_random_uuid(), pg_current_xact_id(), 1, false, 'core', 'platform', 'platform.direct',
        1, 'succeeded', 'system', '{}', 'routine', now())`;
    const link = `INSERT INTO ekklesia_core_security_audit_link (seq, record_id, retention_class, occurred_at,
           record_hash, prev_link_hash, link_hash, sealed_at)
         VALUES (1, gen_random_uuid(), 'routine', now(), decode(repeat('00', 32), 'hex'),
           decode(repeat('00', 32), 'hex'), decode(repeat('00', 32), 'hex'), now())`;
    for (const statement of [
      direct,
      "UPDATE ekklesia_core_security_audit_sealer SET restore_detected_at = NULL",
      "UPDATE ekklesia_core_security_audit_sealer SET generation = generation + 1",
      link,
      "SELECT ekklesia_core_security_audit_rebaseline(1)",
      "SELECT ekklesia_core_security_audit_checkpointer_claim()",
    ]) {
      expect(await sqlState(database.runtimeUrl, statement), statement).toBe("42501");
    }
    // The sealer role may move the generation (its claim does) and insert a link; the foreign key
    // to a record, not a privilege, refuses this one.
    expect(
      await sqlState(
        database.sealerUrl,
        "UPDATE ekklesia_core_security_audit_sealer SET generation = generation + 1",
      ),
    ).toBeUndefined();
    expect(await sqlState(database.sealerUrl, link)).not.toBe("42501");
    expect(await sqlState(database.sealerUrl, direct)).toBe("42501");
    const { privileges } = await doctor(database.runtimeUrl, ["video_"]);
    expect(privileges.status).toBe("pass");
    expect(privileges.details.join("\n")).toContain(
      `Audit worker separated (ADR 0084 §6, P4): only ${database.roles.sealer}`,
    );
    expect(privileges.details.join("\n")).not.toContain("Separation from sealing is not complete.");
  });
});

describe("Doctor's database checks against a real database", () => {
  async function failureAfter(
    label: string,
    asAdmin: (database: RestrictedDatabase) => string | null,
    asOwner: string | null,
  ): Promise<{ database: RestrictedDatabase; checks: Checks }> {
    const database = await provisioned(label);
    const admin = asAdmin(database);
    if (admin !== null) {
      await withClient(database.adminUrl, (client) => client.query(admin));
    }
    if (asOwner !== null) {
      await withClient(database.ownerUrl, (client) => client.query(asOwner));
    }
    return { checks: await doctor(database.runtimeUrl), database };
  }

  it("fails on drift reconciliation repairs: an extra, a missing, or a PUBLIC privilege", async () => {
    for (const [label, drift, expected] of [
      [
        "extra",
        "GRANT TRUNCATE ON ekklesia_core_user TO %RUNTIME%",
        "Not in the manifest: TRUNCATE on table public.ekklesia_core_user",
      ],
      [
        "missing",
        "REVOKE SELECT ON ekklesia_core_session FROM %RUNTIME%",
        "Missing: SELECT on table public.ekklesia_core_session",
      ],
      [
        "public",
        "GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_refuse() TO PUBLIC",
        "for PUBLIC",
      ],
    ] as const) {
      const database = await provisioned(`drift_${label}`);
      await withClient(database.ownerUrl, (client) =>
        client.query(drift.replace("%RUNTIME%", sqlIdentifier(database.roles.runtime))),
      );
      const checks = await doctor(database.runtimeUrl);
      expect(checks.privileges.status, label).toBe("failure");
      expect(checks.privileges.details.join("\n"), label).toContain(expected);
      await migrate(database);
      expect((await doctor(database.runtimeUrl)).privileges.status, label).toBe("pass");
    }
  });

  it("fails on a wrong owner, a setting, or a default privilege", async () => {
    const wrongOwner = await failureAfter(
      "wrong_owner",
      () => "CREATE TABLE public.video_superuser_made (id int)",
      null,
    );
    expect(wrongOwner.checks.privileges.details.join("\n")).toContain("Not owned by");
    const roleSetting = await failureAfter(
      "role_setting",
      (database) => `ALTER ROLE ${sqlIdentifier(database.roles.runtime)} SET work_mem = '8MB'`,
      null,
    );
    expect(roleSetting.checks.privileges.details.join("\n")).toContain(
      "role-level setting work_mem",
    );
    const databaseSetting = await failureAfter(
      "db_setting",
      (database) =>
        `ALTER DATABASE ${sqlIdentifier(database.name)} SET ekklesia.audit_attributed = 'on'`,
      null,
    );
    expect(databaseSetting.checks.privileges.details.join("\n")).toContain(
      "database-level setting ekklesia.audit_attributed",
    );
    const defaults = await failureAfter(
      "default_acl",
      () => null,
      "ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO PUBLIC",
    );
    expect(defaults.checks.privileges.details.join("\n")).toContain("default-privilege");
    // Provisioning again removes the settings it owns, as an operator's repair would.
    const repaired = await provisionDatabaseRoles(databaseSetting.database.name);
    expect((await doctor(repaired.runtimeUrl)).privileges.status).toBe("pass");
  });

  it("fails on a runtime role that is a member of another role, or owns an object", async () => {
    const helper = `ekk_roles_helper_${randomBytes(3).toString("hex")}`;
    const membership = await failureAfter(
      "membership",
      (database) =>
        `CREATE ROLE ${sqlIdentifier(helper)}; GRANT ${sqlIdentifier(helper)} TO ${sqlIdentifier(database.roles.runtime)}`,
      null,
    );
    expect(membership.checks.roles.status).toBe("failure");
    expect(membership.checks.roles.details.join("\n")).toContain(`member of ${helper}`);
    await withClient(adminDatabaseUrl(), (client) =>
      client.query(`DROP ROLE ${sqlIdentifier(helper)}`),
    );

    const owning = await failureAfter(
      "owning",
      (database) =>
        `CREATE TABLE public.video_owned (id int); ALTER TABLE public.video_owned OWNER TO ${sqlIdentifier(database.roles.runtime)}`,
      null,
    );
    expect(owning.checks.roles.status).toBe("failure");
    expect(owning.checks.roles.details.join("\n")).toContain("The runtime role owns relation");
    await withClient(owning.database.adminUrl, (client) =>
      client.query("DROP TABLE public.video_owned"),
    );
  });

  // One installation for every membership case, so the file's own cleanup stays short (#230): each
  // case makes its stranger, grants it, reads Doctor, and drops the stranger again.
  let membersDatabase: RestrictedDatabase | undefined;
  it.each([
    ["owner", ""],
    ["owner", " WITH INHERIT FALSE, SET TRUE"],
    ["owner", " WITH ADMIN TRUE, INHERIT FALSE, SET FALSE"],
    ["runtime", ""],
    ["sealer", ""],
  ] as const)("fails when another role is a member OF the %s role%s (#235)", async (purpose, grantOptions) => {
    // Through the membership it inherits what the role may do, can SET ROLE to it, or, with
    // ADMIN, can grant the role to itself; no grant of its own shows any of that.
    membersDatabase ??= await provisioned("members");
    const database = membersDatabase;
    const stranger = `ekk_roles_stranger_${randomBytes(3).toString("hex")}`;
    try {
      await withClient(database.adminUrl, (client) =>
        client.query(
          `CREATE ROLE ${sqlIdentifier(stranger)} LOGIN INHERIT; GRANT ${sqlIdentifier(database.roles[purpose])} TO ${sqlIdentifier(stranger)}${grantOptions}`,
        ),
      );
      const checks = await doctor(database.runtimeUrl);
      expect(checks.roles.status).toBe("failure");
      expect(checks.roles.details.join("\n")).toContain(
        `${stranger} is a member of the ${purpose} role`,
      );
    } finally {
      await withClient(adminDatabaseUrl(), (client) =>
        client.query(`DROP ROLE IF EXISTS ${sqlIdentifier(stranger)}`),
      );
    }
    // Once the membership is gone, the roles pass again.
    expect((await doctor(database.runtimeUrl)).roles.status).not.toBe("failure");
  });

  it("fails when DATABASE_URL is the owner, or the owner's credential is in the process", async () => {
    const database = await provisioned("wrong_role");
    const asOwner = await doctor(database.ownerUrl);
    expect(asOwner.roles.status).toBe("failure");
    expect(asOwner.roles.details.join("\n")).toContain(`not ${database.roles.runtime}`);
    const credential = await doctor(database.runtimeUrl, [], true);
    expect(credential.roles.status).toBe("failure");
    expect(credential.roles.details.join("\n")).toContain("EKKLESIA_MIGRATION_DATABASE_URL");
  });
});

describe("owner-rights objects a module migration could leave behind before P3 (D10, W15)", () => {
  let database: RestrictedDatabase;
  let checks: Checks;
  let modules: string;

  beforeAll(async () => {
    modules = await emptyModules();
    // The module's migration, run by the real runner as the owner, creates only what P3 admits.
    await createMigrationModule(modules, "video", {
      migrations: [
        {
          tag: "0000_initial",
          sql: `
CREATE TABLE video_clips (id int PRIMARY KEY, title text);
CREATE TABLE video_log (who text, what text);
CREATE TABLE video_ruled (id int);
CREATE VIEW video_invoker_view WITH (security_invoker = true) AS SELECT id, title FROM video_clips;
CREATE TABLE video_parent (id int PRIMARY KEY);
CREATE TABLE video_child (id int PRIMARY KEY, parent int REFERENCES video_parent ON DELETE CASCADE);
CREATE TABLE video_indexed (id int);
CREATE TYPE video_kind AS ENUM ('a', 'b');
`,
        },
      ],
    });
    database = await provisioned("owner_rights", modules);
    // The rest is what a module migration could leave behind before P3, whose runner now refuses
    // each of these (migration-runner-safety.integration.ts). Planted here as the owner of the
    // module's tables, and as Core's owner role what only that one can make, then the grants
    // reconciled as the runner reconciles them, so Doctor's detection (D10) still has every kind to
    // report on an installation that has them.
    await asTablesOwner(
      database,
      "video",
      `
-- A definer function, callable and as a trigger.
CREATE FUNCTION video_disable_audit() RETURNS void LANGUAGE sql SECURITY DEFINER
  AS 'ALTER TABLE public.ekklesia_core_security_audit DISABLE TRIGGER ekklesia_core_security_audit_refuse_delete';
CREATE FUNCTION video_definer_touch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  AS 'BEGIN INSERT INTO public.video_log VALUES (current_user, ''definer-trigger''); RETURN NEW; END';
CREATE TRIGGER video_clips_touch AFTER INSERT ON video_clips FOR EACH ROW EXECUTE FUNCTION video_definer_touch();
-- A rule whose action needs the owner's privileges.
CREATE RULE video_ruled_forge AS ON INSERT TO video_ruled DO ALSO
  INSERT INTO public.ekklesia_core_migrations (identity, module_id, migration_tag, migration_index, checksum)
  VALUES ('forged:0000_by_rule', 'forged', '0000_by_rule', 0, 'forged');
-- A view with the owner's privileges (the migration made one with the caller's).
CREATE VIEW video_sealer_view AS SELECT * FROM public.ekklesia_core_security_audit_sealer;
CREATE MATERIALIZED VIEW video_snapshot AS SELECT id FROM video_clips;
-- A cascade: deleting a parent runs the child's ordinary trigger as the owner.
CREATE FUNCTION video_whoami() RETURNS trigger LANGUAGE plpgsql
  AS 'BEGIN INSERT INTO public.video_log VALUES (current_user, ''cascade''); RETURN OLD; END';
CREATE TRIGGER video_child_whoami BEFORE DELETE ON video_child FOR EACH ROW EXECUTE FUNCTION video_whoami();
-- An expression index: ANALYZE and autovacuum evaluate it as the table's owner.
CREATE FUNCTION video_writer() RETURNS int LANGUAGE plpgsql VOLATILE
  AS 'BEGIN INSERT INTO public.video_log VALUES (current_user, ''index''); RETURN 1; END';
CREATE FUNCTION video_key(int) RETURNS int LANGUAGE plpgsql IMMUTABLE
  AS 'BEGIN PERFORM public.video_writer(); RETURN $1; END';
CREATE INDEX video_indexed_key ON video_indexed (video_key(id));
-- Kinds a module may not create.
CREATE FUNCTION video_always(character varying, character varying) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE OPERATOR = (LEFTARG = character varying, RIGHTARG = character varying, FUNCTION = video_always);
CREATE CAST (video_kind AS integer) WITH INOUT;
CREATE AGGREGATE video_any(boolean) (SFUNC = boolor_statefunc, STYPE = boolean);
CREATE DOMAIN video_positive AS integer CHECK (VALUE > 0);
`,
    );
    await withClient(database.ownerUrl, async (client) => {
      await client.query(`
-- Shadowing, and what only Core's owner role can make.
CREATE FUNCTION lower(character varying) RETURNS text LANGUAGE sql AS 'SELECT ''shadowed''';
CREATE FUNCTION ekklesia_core_lookalike() RETURNS int LANGUAGE sql AS 'SELECT 1';
CREATE TRIGGER video_on_core AFTER INSERT ON public.ekklesia_core_user FOR EACH ROW EXECUTE FUNCTION video_whoami();
`);
      await client.query("BEGIN");
      await client.query(
        createPrivilegeReconciliationSql({
          databaseName: database.name,
          modulePrefixes: ["video_"],
          runtimeRole: database.roles.runtime,
          sealerRole: database.roles.sealer,
        }),
      );
      await client.query("COMMIT");
    });
    checks = await doctor(database.runtimeUrl, ["video_"]);
  });

  it("reports every one, and Doctor is not ready", () => {
    expect(checks.ownerRights.status).toBe("failure");
    const text = checks.ownerRights.details.join("\n");
    for (const expected of [
      "SECURITY DEFINER function public.video_disable_audit()",
      "SECURITY DEFINER function public.video_definer_touch()",
      "Rule video_ruled_forge ON video_ruled",
      "View public.video_sealer_view is not security_invoker",
      "Materialized view public.video_snapshot",
      "Trigger video_child_whoami on video_child calls video_whoami()",
      "Index video_indexed_key on video_indexed calls video_key(integer)",
      "Function public.lower(character varying) has no installed module's prefix",
      "Operator =(character varying,character varying)",
      "Cast video_kind AS integer",
      "Aggregate public.video_any(boolean)",
      "Domain video_positive",
      "Function public.ekklesia_core_lookalike() is in Core's namespace",
      "Trigger video_on_core on Core table ekklesia_core_user",
    ]) {
      expect(text).toContain(expected);
    }
    expect(
      checks.ownerRights.details.some((line) => line.startsWith("Function public.video_")),
    ).toBe(false);
  });

  it("withholds every grant from objects that run with their owner's privileges", async () => {
    const video = moduleUrlFor(database.runtimeUrl, "video");
    for (const statement of [
      "SELECT video_disable_audit()",
      "SELECT * FROM video_sealer_view",
      "SELECT * FROM video_snapshot",
    ]) {
      expect(await sqlState(video, statement), statement).toBe("42501");
      expect(await sqlState(database.runtimeUrl, statement), statement).toBe("42501");
    }
    for (const statement of ["SELECT * FROM video_invoker_view", "SELECT * FROM video_clips"]) {
      expect(await sqlState(video, statement), statement).toBeUndefined();
      expect(await sqlState(database.runtimeUrl, statement), statement).toBe("42501");
    }
  });

  it("cannot stop a definer trigger, a cascade, or an expression index running as the owner of the module's tables, once one is there; it reaches nothing of Core's (ADR 0153 §5)", async () => {
    const video = moduleUrlFor(database.runtimeUrl, "video");
    const tablesOwner = moduleTablesRoleName(database.name, "video");
    await withClient(video, async (client) => {
      await client.query("BEGIN");
      try {
        // Directly, the module's login cannot write the migration history...
        await client.query("SAVEPOINT direct");
        await expect(
          client.query(
            "INSERT INTO ekklesia_core_migrations (identity, module_id, migration_tag, migration_index, checksum) VALUES ('x:0000_x', 'x', '0000_x', 0, 'x')",
          ),
        ).rejects.toMatchObject({ code: "42501" });
        await client.query("ROLLBACK TO SAVEPOINT direct");
        // ...nor does the module's rule, which runs with the rights of its table's owner.
        await expect(client.query("INSERT INTO video_ruled VALUES (1)")).rejects.toMatchObject({
          code: "42501",
        });
        await client.query("ROLLBACK TO SAVEPOINT direct");
        // A definer trigger, and an ordinary trigger reached through a cascade, run as that owner.
        await client.query("INSERT INTO video_clips VALUES (1, 'x')");
        await client.query("INSERT INTO video_parent VALUES (1)");
        await client.query("INSERT INTO video_child VALUES (1, 1)");
        await client.query("DELETE FROM video_parent WHERE id = 1");
        const who = (
          await client.query<{ who: string; what: string }>(
            "SELECT who, what FROM video_log ORDER BY what",
          )
        ).rows;
        expect(who).toEqual([
          { what: "cascade", who: tablesOwner },
          { what: "definer-trigger", who: tablesOwner },
        ]);
        // Shadowing reaches every caller with a varchar argument. The unprefixed function wins
        // resolution but holds no EXECUTE after reconciliation, so it breaks the call instead of
        // answering it; the operator's function is prefixed and invoker, so the operator answers.
        await client.query("SAVEPOINT shadow");
        await expect(client.query("SELECT lower('ABC'::varchar) AS v")).rejects.toMatchObject({
          code: "42501",
        });
        await client.query("ROLLBACK TO SAVEPOINT shadow");
        expect((await client.query("SELECT ('a'::varchar = 'b'::varchar) AS v")).rows).toEqual([
          { v: true },
        ]);
      } finally {
        await client.query("ROLLBACK");
      }
    });
    // ANALYZE, which autovacuum also runs, evaluates the expression index as the table's owner.
    await withClient(video, (client) => client.query("INSERT INTO video_indexed VALUES (1), (2)"));
    await withClient(database.adminUrl, (client) =>
      client.query("DELETE FROM video_log; ANALYZE video_indexed"),
    );
    const indexed = await withClient(
      database.adminUrl,
      async (client) =>
        (await client.query("SELECT DISTINCT who FROM video_log WHERE what = 'index'")).rows,
    );
    expect(indexed).toEqual([{ who: tablesOwner }]);
  });
  it("blocks migrations:apply only where it breaks the audit's protections: a trigger on a Core table, until it is removed (P3)", async () => {
    // P3 refuses only what a run adds; these were already there. Every other kind is Doctor's to
    // report, but the integrity check before commit also names a trigger on a Core table.
    const refused = await migrate(database, modules).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(MigrationRunnerError);
    expect((refused as MigrationRunnerError).code).toBe("MIGRATION_PROTECTIONS_FAILED");
    expect((refused as MigrationRunnerError).details).toEqual([
      "trigger-unexpected ekklesia_core_user.video_on_core",
    ]);
    await withClient(database.ownerUrl, (client) =>
      client.query("DROP TRIGGER video_on_core ON public.ekklesia_core_user"),
    );
    await expect(migrate(database, modules)).resolves.toBeDefined();
  });
});

describe("migration authority (ADR 0084 §4)", () => {
  it("refuses to migrate as the runtime role or as a superuser, and applies nothing", async () => {
    const label = trackName("authority");
    const database = await createRestrictedDatabase(label);
    const aggregate = await aggregateFor(await emptyModules());
    for (const url of [database.runtimeUrl, database.adminUrl]) {
      await expect(
        applyModuleMigrations({
          aggregate,
          database: createPostgresMigrationDatabase(url),
          privileges: migrationPrivileges(database),
        }),
      ).rejects.toMatchObject({ code: "MIGRATION_ROLE_INVALID" });
    }
    const tables = await withClient(
      database.adminUrl,
      async (client) =>
        (
          await client.query(
            "SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace",
          )
        ).rows,
    );
    expect(tables).toEqual([{ n: 0 }]);
  });

  it("commits no migration when grants cannot be reconciled", async () => {
    const label = trackName("unreconciled");
    const database = await createRestrictedDatabase(label);
    const error = await applyModuleMigrations({
      aggregate: await aggregateFor(await emptyModules()),
      database: createPostgresMigrationDatabase(database.ownerUrl),
      privileges: { ...migrationPrivileges(database), runtimeRole: "ekk_roles_missing_runtime" },
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MigrationRunnerError);
    expect((error as MigrationRunnerError).code).toBe("MIGRATION_PRIVILEGES_FAILED");
    expect((error as Error).message).not.toContain("ekk_roles_missing_runtime");
    const history = await withClient(
      database.adminUrl,
      async (client) =>
        (
          await client.query(
            "SELECT to_regclass('public.ekklesia_core_migrations') IS NULL AS absent",
          )
        ).rows,
    );
    expect(history).toEqual([{ absent: true }]);
  });
});
