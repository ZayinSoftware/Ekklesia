import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appendSecurityAuditRecordWith,
  checkSecurityAuditIntegrity,
  verifySecurityAudit,
} from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import {
  createValidatedPostgresClient,
  databaseRoleNames,
  readDatabaseRoleDiagnosis,
  sqlIdentifier,
} from "../src/database/index.js";
import {
  type DatabaseRoleCheck,
  databaseRoleChecks,
} from "../src/diagnostics/database-role-checks.js";
import { claimSnapshotReader } from "../src/events/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  databaseUrl,
  dropRestrictedDatabase,
  migrationPrivileges,
  provisionDatabaseRoles,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * Converting an existing installation to ADR 0084's roles (phase P1b), on disposable copies of the
 * states an operator actually has: the frozen 0.2.8 installation (with Signage 0.2.0's tables and
 * content), upgraded in single-role mode by a release with the security audit, its records sealed
 * into links, and only then converted. The harness builds each historical state with the bootstrap
 * superuser's authority; everything the converted installation does runs as its roles.
 *
 * It also proves what conversion refuses to change silently (objects it does not recognise, grants
 * to roles it does not manage), that a refusal anywhere, even half-way through, changes nothing,
 * that an extension's objects are left as the extension made them, and that the operator can always
 * recover: by fixing the cause and running it again, or by the superuser, which is never altered.
 */

const coreTests = path.dirname(fileURLToPath(import.meta.url));
const coreMigrationsDirectory = path.join(coreTests, "..", "drizzle");
const fixtureSql = path.join(coreTests, "fixtures", "upgrade-0.2.8", "database.sql");
const tracked = new Set<string>();
let emptyModules: string;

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

async function scalar<T>(url: string, sql: string, values: unknown[] = []): Promise<T> {
  return withClient(url, async (client) => (await client.query(sql, values)).rows[0]?.value as T);
}

async function aggregate() {
  return discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: {
      moduleSdkVersion: "0.1.0",
      modulesDirectory: emptyModules,
      platformVersion: "0.1.0",
    },
  });
}

/** Records sealed by a sealer pass run through `url`, until a pass seals nothing. */
async function sealAll(url: string): Promise<number> {
  const pool = new Pool({ connectionString: url });
  pool.on("error", () => undefined);
  try {
    const store = await resolveSecurityAuditStore(pool);
    if (store === undefined) throw new Error("The audit store is missing.");
    const claim = await claimSnapshotReader({
      connect: async () => {
        const client = createValidatedPostgresClient(url);
        await client.connect();
        return client;
      },
      cursor: store.cursor,
      identity: SECURITY_AUDIT_SEALER_IDENTITY,
      key: SECURITY_AUDIT_SEALER_LOCK_KEY,
      kind: "audit-sealer",
    });
    if (claim === undefined) throw new Error("The sealer could not be claimed.");
    try {
      let total = 0;
      for (;;) {
        const pass = await sealSecurityAudit({ claim, pool, store });
        if (pass.status !== "sealed" && pass.status !== "idle") {
          throw new Error(`Sealing stopped: ${pass.status}`);
        }
        total += pass.sealed;
        if (pass.status === "idle") return total;
      }
    } finally {
      await claim.release();
    }
  } finally {
    await pool.end();
  }
}

/**
 * The single-role installation an operator converts: 0.2.8's database, upgraded by this release in
 * single-role mode (every migration, as the superuser), its audit sealed, then one more unsealed
 * record. Built with the harness's superuser; nothing here is how a converted installation runs.
 */
async function legacyInstallation(label: string): Promise<{ name: string; adminUrl: string }> {
  const name = `ekk_convert_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  await withClient(adminDatabaseUrl(), (client) =>
    client.query(`CREATE DATABASE ${sqlIdentifier(name)} TEMPLATE template0`),
  );
  const adminUrl = databaseUrl(name);
  const dump = (await readFile(fixtureSql, "utf8"))
    .split("\n")
    .filter((line) => !line.startsWith("\\"))
    .join("\n");
  await withClient(adminUrl, (client) => client.query(dump));
  await applyModuleMigrations({
    aggregate: await aggregate(),
    database: createPostgresMigrationDatabase(adminUrl),
  });
  await sealAll(adminUrl);
  const pool = new Pool({ connectionString: adminUrl });
  try {
    await appendSecurityAuditRecordWith(pool, {
      action: "grant.create",
      actor: { kind: "account", id: "user-before-conversion" },
      permissionId: "calendar.events.read",
      subjectAccountId: "user-before-conversion",
      targetId: "00000000-0000-4000-8000-000000000001",
    });
  } finally {
    await pool.end();
  }
  return { adminUrl, name };
}

/** `pnpm migrations:apply` in split-role mode, as the owner. */
async function migrate(database: RestrictedDatabase) {
  return applyModuleMigrations({
    aggregate: await aggregate(),
    database: createPostgresMigrationDatabase(database.ownerUrl),
    privileges: migrationPrivileges(database),
  });
}

async function doctor(url: string) {
  const [roles, , privileges, ownerRights] = databaseRoleChecks(
    await readDatabaseRoleDiagnosis(url, {
      connectionTimeoutMs: 10_000,
      operationTimeoutMs: 30_000,
    }),
    { migrationCredentialInEnvironment: false, modulePrefixes: [] },
  ) as [DatabaseRoleCheck, DatabaseRoleCheck, DatabaseRoleCheck, DatabaseRoleCheck];
  return { ownerRights, privileges, roles };
}

/** Ownership and grants of everything in public, the database's, and both roles', read as superuser. */
async function stateOf(adminUrl: string, name: string): Promise<string> {
  const roles = databaseRoleNames(name);
  return withClient(adminUrl, async (client) =>
    (
      await client.query<{ line: string }>(
        `SELECT 'rel ' || c.relname || ' ' || pg_get_userbyid(c.relowner) || ' ' || coalesce(c.relacl::text, '-') AS line
           FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','v','S','m')
         UNION ALL
         SELECT 'fn ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' ' || coalesce(p.proacl::text, '-')
           FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
         UNION ALL
         SELECT 'db ' || coalesce(d.datacl::text, '-') FROM pg_database d WHERE d.datname = current_database()
         UNION ALL
         SELECT 'schema ' || pg_get_userbyid(n.nspowner) || ' ' || coalesce(n.nspacl::text, '-')
           FROM pg_namespace n WHERE n.nspname = 'public'
         UNION ALL
         SELECT 'role ' || r.rolname FROM pg_roles r WHERE r.rolname = ANY ($1::text[])
         ORDER BY 1`,
        [[roles.owner, roles.runtime]],
      )
    ).rows
      .map((row) => row.line)
      .join("\n"),
  );
}

async function provisioningRefusal(name: string): Promise<string> {
  try {
    await provisionDatabaseRoles(name);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("Provisioning was expected to refuse.");
}

/** The harness reports a sanitized failure; the database's own message names the cause, as psql
 * shows it to the operator. This runs the same SQL and returns PostgreSQL's message. */
async function provisioningMessage(name: string): Promise<string> {
  const { createDatabaseProvisioningSql } = await import("../src/database/index.js");
  return withClient(databaseUrl(name), async (client) => {
    try {
      await client.query(
        createDatabaseProvisioningSql({
          databaseName: name,
          moduleDatabaseSecret: "0123456789abcdef".repeat(4),
          modulePrefixes: [],
          ownerPassword: "owner-password-0123456789",
          runtimePassword: "runtime-password-012345",
          sealerPassword: "sealer-password-0123456",
        }),
      );
      return "applied";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      return (error as Error).message;
    }
  });
}

beforeAll(async () => {
  emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-conversion-modules-"));
});

afterAll(async () => {
  for (const name of [...tracked]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
  await withClient(adminDatabaseUrl(), (client) =>
    client.query("DROP ROLE IF EXISTS ekk_convert_parish_monitor"),
  ).catch(() => undefined);
  await rm(emptyModules, { force: true, recursive: true });
}, 120_000);

describe("converting an installation with sealed audit history (ADR 0084 §7, P1b)", () => {
  it("keeps every record, link, digest, and protection, and the audit keeps working as the roles", async () => {
    const legacy = await legacyInstallation("audit");
    const counts = (url: string) =>
      scalar<string>(
        url,
        `SELECT concat_ws('|',
           (SELECT count(*) FROM ekklesia_core_security_audit),
           (SELECT count(*) FROM ekklesia_core_security_audit WHERE imported),
           (SELECT count(*) FROM ekklesia_core_security_audit_link),
           (SELECT count(*) FROM ekklesia_core_security_audit_function),
           (SELECT count(*) FROM ekklesia_core_authorization_audit),
           (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'A'),
           (SELECT count(*) FROM signage_timelines),
           (SELECT count(*) FROM ekklesia_core_user)) AS value`,
      );
    const before = await counts(legacy.adminUrl);
    const links = Number(before.split("|")[2]);
    expect(links).toBeGreaterThan(0);
    expect((await doctor(legacy.adminUrl)).roles.status).toBe("warning");

    const database = await provisionDatabaseRoles(legacy.name);
    expect(await migrate(database)).toMatchObject({
      noOp: true,
      privilegesReconciledFor: database.roles.runtime,
    });
    await assertRestrictedRuntime(database.runtimeUrl);
    expect(await counts(legacy.adminUrl)).toBe(before);

    const checks = await doctor(database.runtimeUrl);
    expect([checks.roles.status, checks.privileges.status, checks.ownerRights.status]).toEqual([
      "pass",
      "pass",
      "pass",
    ]);

    // As the runtime role: the integrity check, verification, sealing, and a new record.
    const pool = new Pool({ connectionString: database.runtimeUrl });
    try {
      expect((await checkSecurityAuditIntegrity(pool)).ok).toBe(true);
      const verified = await verifySecurityAudit(pool);
      expect(verified.counts).toEqual({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
      expect(verified.linksChecked).toBe(links);
      expect(verified.unsealed.count).toBe(1);
      await appendSecurityAuditRecordWith(pool, {
        action: "grant.create",
        actor: { kind: "account", id: "user-after-conversion" },
        permissionId: "calendar.events.read",
        subjectAccountId: "user-after-conversion",
        targetId: "00000000-0000-4000-8000-000000000002",
      });
    } finally {
      await pool.end();
    }
    // Sealing is the audit worker's, as the sealer role (ADR 0084 P4).
    expect(await sealAll(database.sealerUrl)).toBe(2);
    const after = new Pool({ connectionString: database.runtimeUrl });
    try {
      const verified = await verifySecurityAudit(after);
      expect(verified.counts).toEqual({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
      expect(verified.linksChecked).toBe(links + 2);
      expect(verified.unsealed.count).toBe(0);
    } finally {
      await after.end();
    }
    // The superuser was never altered: recovery mode stays possible, and Doctor fails it.
    const recovery = await doctor(legacy.adminUrl);
    expect(recovery.roles).toMatchObject({
      status: "failure",
      summary: "Converted installation running as a superuser",
    });
  });

  it("is idempotent: provisioning and migrating again change no owner, grant, or role", async () => {
    const legacy = await legacyInstallation("again");
    const first = await provisionDatabaseRoles(legacy.name);
    await migrate(first);
    const before = await stateOf(legacy.adminUrl, legacy.name);
    const second = await provisionDatabaseRoles(legacy.name);
    await migrate(second);
    expect(await stateOf(legacy.adminUrl, legacy.name)).toBe(before);
  });
});

describe("what conversion refuses to change silently, and how the operator recovers", () => {
  it("refuses objects it does not recognise, changes nothing, and converts once they are moved", async () => {
    const legacy = await legacyInstallation("unexpected");
    await withClient(legacy.adminUrl, (client) =>
      client.query(`
        CREATE TABLE public.parish_reports (id int);
        CREATE FUNCTION public.parish_total() RETURNS int LANGUAGE sql AS 'SELECT 1';`),
    );
    const before = await stateOf(legacy.adminUrl, legacy.name);
    const message = await provisioningMessage(legacy.name);
    expect(message).toContain(
      "2 object(s) in schema public belong to neither Core nor an installed or retained module: parish_reports, parish_total",
    );
    expect(await provisioningRefusal(legacy.name)).toContain(
      "Provisioning the integration database",
    );
    expect(await stateOf(legacy.adminUrl, legacy.name)).toBe(before);

    // While unconverted, the installation still runs as the superuser, and Doctor warns.
    expect((await doctor(legacy.adminUrl)).roles.status).toBe("warning");

    // The operator moves them out of public; conversion then succeeds and leaves them alone.
    await withClient(legacy.adminUrl, (client) =>
      client.query(`
        CREATE SCHEMA parish;
        ALTER TABLE public.parish_reports SET SCHEMA parish;
        ALTER FUNCTION public.parish_total() SET SCHEMA parish;`),
    );
    const database = await provisionDatabaseRoles(legacy.name);
    await migrate(database);
    expect(
      await scalar<string>(
        legacy.adminUrl,
        "SELECT pg_get_userbyid(relowner) AS value FROM pg_class WHERE oid = 'parish.parish_reports'::regclass",
      ),
    ).not.toBe(database.roles.owner);
    expect((await doctor(database.runtimeUrl)).privileges.status).toBe("pass");

    // Out of the runtime role's reach, the operator's schema is not Doctor's business. Made reachable,
    // it is: the grant is reported, and so is what the runtime role could now call there.
    await withClient(legacy.adminUrl, (client) =>
      client.query("GRANT USAGE ON SCHEMA parish TO PUBLIC"),
    );
    const reachable = await doctor(database.runtimeUrl);
    expect(reachable.privileges.details.join("\n")).toContain(
      "Not in the manifest: USAGE on schema parish for PUBLIC.",
    );
    expect(reachable.ownerRights.details.join("\n")).toContain(
      "Function parish.parish_total() has no installed module's prefix",
    );
    await withClient(legacy.adminUrl, (client) =>
      client.query("REVOKE USAGE ON SCHEMA parish FROM PUBLIC"),
    );
    expect((await doctor(database.runtimeUrl)).ownerRights.status).toBe("pass");
  });

  it("refuses grants to a role it does not manage, even half-way through, and converts once they are revoked", async () => {
    const legacy = await legacyInstallation("grants");
    await withClient(legacy.adminUrl, (client) =>
      client.query(`
        DROP ROLE IF EXISTS ekk_convert_parish_monitor;
        CREATE ROLE ekk_convert_parish_monitor;
        GRANT SELECT ON ekklesia_core_user TO ekk_convert_parish_monitor;`),
    );
    const before = await stateOf(legacy.adminUrl, legacy.name);
    // The grant is found by reconciliation, after the roles were created and ownership moved in the
    // same transaction: the refusal half-way through undoes all of it.
    expect(await provisioningMessage(legacy.name)).toContain(
      "grant privileges to roles Ekklesia does not manage: ekk_convert_parish_monitor",
    );
    expect(await stateOf(legacy.adminUrl, legacy.name)).toBe(before);

    await withClient(legacy.adminUrl, (client) =>
      client.query(`
        REVOKE SELECT ON ekklesia_core_user FROM ekk_convert_parish_monitor;
        GRANT CONNECT ON DATABASE ${sqlIdentifier(legacy.name)} TO ekk_convert_parish_monitor;`),
    );
    expect(await provisioningMessage(legacy.name)).toContain(
      "the database grants privileges to roles Ekklesia does not manage: ekk_convert_parish_monitor",
    );
    await withClient(legacy.adminUrl, (client) =>
      client.query(
        `REVOKE CONNECT ON DATABASE ${sqlIdentifier(legacy.name)} FROM ekk_convert_parish_monitor`,
      ),
    );
    const database = await provisionDatabaseRoles(legacy.name);
    await migrate(database);

    // A grant made after the conversion stops migrations:apply, commits nothing, and Doctor names it.
    await withClient(legacy.adminUrl, (client) =>
      client.query("GRANT SELECT ON ekklesia_core_grant TO ekk_convert_parish_monitor"),
    );
    await expect(migrate(database)).rejects.toMatchObject({ code: "MIGRATION_PRIVILEGES_FAILED" });
    expect((await doctor(database.runtimeUrl)).privileges.details.join("\n")).toContain(
      "Not in the manifest: SELECT on table public.ekklesia_core_grant for ekk_convert_parish_monitor.",
    );
    await withClient(legacy.adminUrl, (client) =>
      client.query("REVOKE SELECT ON ekklesia_core_grant FROM ekk_convert_parish_monitor"),
    );
    await migrate(database);
    expect((await doctor(database.runtimeUrl)).privileges.status).toBe("pass");
  });

  it("leaves an extension's objects as the extension made them", async () => {
    const legacy = await legacyInstallation("extension");
    await withClient(legacy.adminUrl, (client) =>
      client.query("CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public"),
    );
    const owners = () =>
      scalar<string>(
        legacy.adminUrl,
        `SELECT string_agg(DISTINCT pg_get_userbyid(p.proowner), ',') AS value FROM pg_proc p
          JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
          JOIN pg_extension e ON e.oid = d.refobjid AND e.extname = 'pg_trgm'`,
      );
    const before = await owners();
    const database = await provisionDatabaseRoles(legacy.name);
    await migrate(database);
    expect(await owners()).toBe(before);
    const checks = await doctor(database.runtimeUrl);
    expect([checks.roles.status, checks.privileges.status, checks.ownerRights.status]).toEqual([
      "pass",
      "pass",
      "pass",
    ]);
  });

  it("never falls back: a runtime URL for roles that do not exist yet fails, and the superuser still works", async () => {
    const legacy = await legacyInstallation("fallback");
    const names = databaseRoleNames(legacy.name);
    const premature = databaseUrl(legacy.name, {
      password: "runtime-password-012345",
      user: names.runtime,
    });
    await expect(withClient(premature, (client) => client.query("SELECT 1"))).rejects.toBeTruthy();
    expect(
      await scalar<string>(legacy.adminUrl, "SELECT current_user::text AS value"),
    ).toBeTruthy();
  });
});
