import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parsePermissionId, SYSTEM_ACTOR } from "@ekklesia/contracts";
import { Client, type Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { checkSecurityAuditIntegrity, verifySecurityAudit } from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import {
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  createPermissionRegistry,
  createRoleStore,
  normalizedSet,
  readPermissionRecords,
  reconcilePermissionRecords,
} from "../src/authorization/index.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { readDatabaseRoleDiagnosis } from "../src/database/role-diagnosis.js";
import { databaseRoleChecks } from "../src/diagnostics/database-role-checks.js";
import { claimSnapshotReader } from "../src/events/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  sealerUrlFor,
} from "./support/restricted-database.js";

/**
 * Migration 0017 against the release before it (review of PR #238, item 5): the earlier release's
 * own built code, loaded from \`EKKLESIA_EARLIER_CORE_DIST\` (its \`core/dist\`), run against a
 * database migrated by this release. Skipped when the variable is unset, so CI does not need a
 * second build; run it by building the earlier commit in a worktree and pointing the variable at it
 * (docs/development/security-audit.md, *Upgrade and rollback*).
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/**
 * Historical since migration 0023 (ADR 0096 §9): this suite drives this release's permission-record
 * code against a database migrated only through 0018, and that code now reads and writes columns
 * 0023 adds. So it skips itself here. `pnpm test:historical-compatibility` runs it as it was: from the
 * last `main` before 0023 (`0d8fd13`), against a build of `8359e25`
 * (scripts/historical-compatibility.sh). `earlier-release-0023.integration.ts` is the current
 * earlier-release evidence.
 */
const historical = existsSync(
  fileURLToPath(new URL("../drizzle/0023_relationship_grants.sql", import.meta.url)),
);
/**
 * The earlier build this test is about: a release with migration 0017 and without 0018. `EKKLESIA_EARLIER_CORE_DIST` names one build, so
 * each earlier-release test runs only against the build it was written for, judged by that build's
 * own migrations, and is skipped for any other.
 */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0017_device_module_audit.sql")) &&
  !existsSync(path.join(earlier, "..", "drizzle", "0018_roles_permission_records.sql")) &&
  !historical;
const here = path.dirname(fileURLToPath(import.meta.url));
const tracked = new Set<string>();

// biome-ignore lint/suspicious/noExplicitAny: the earlier release's modules are loaded at run time
type Loaded = Record<string, any>;
const load = async (relative: string): Promise<Loaded> =>
  (await import(pathToFileURL(path.join(earlier ?? "", relative)).href)) as Loaded;

async function migrationsFor(
  coreMigrationsDirectory: string,
  discover: Loaded["discoverAllMigrations"],
) {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-no-modules-"));
  try {
    return await discover({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

async function query<T>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function seal(
  pool: Pool,
  sealerUrl: string,
  modules: {
    readonly sealSecurityAudit: Loaded["sealSecurityAudit"];
    readonly claim: Loaded["claimSnapshotReader"];
    readonly resolve: Loaded["resolveSecurityAuditStore"];
    readonly identity: unknown;
    readonly key: unknown;
    readonly clientFor: (url: string) => Client;
  },
): Promise<unknown> {
  const store = await modules.resolve(pool);
  const claim = await modules.claim({
    connect: async () => {
      const client = modules.clientFor(sealerUrl);
      await client.connect();
      return client;
    },
    cursor: store.cursor,
    identity: modules.identity,
    key: modules.key,
    kind: "audit-sealer",
  });
  if (claim === undefined) {
    return { status: "not-claimed" };
  }
  try {
    const sealer = new (await import("pg")).Pool({ connectionString: sealerUrl });
    try {
      return await modules.sealSecurityAudit({ claim, pool: sealer, store });
    } catch (error) {
      return { error: (error as { code?: string }).code ?? "error" };
    } finally {
      await sealer.end();
    }
  } finally {
    await claim.release();
  }
}

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

const coreObserved = CORE_PERMISSION_DECLARATIONS.map((declaration) => ({
  declaration: {
    baseline: declaration.baseline,
    description: declaration.description,
    implies: normalizedSet([]),
    moduleVersion: null,
    scopes: normalizedSet([]),
  },
  moduleId: null,
  permissionId: declaration.id as string,
}));

const NEW_TABLES = [
  "ekklesia_core_role",
  "ekklesia_core_role_permission",
  "ekklesia_core_role_assignment",
  "ekklesia_core_permission_record",
] as const;

async function privileges(url: string) {
  return query<{
    table: string;
    select: boolean;
    insert: boolean;
    update: boolean;
    delete: boolean;
  }>(
    url,
    `SELECT t AS table,
            has_table_privilege(current_user, t, 'SELECT') AS select,
            has_table_privilege(current_user, t, 'INSERT') AS insert,
            has_table_privilege(current_user, t, 'UPDATE') AS update,
            has_table_privilege(current_user, t, 'DELETE') AS delete
       FROM unnest($1::text[]) AS t ORDER BY t`,
    [NEW_TABLES],
  );
}

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0018", () => {
  it("runs, writes nothing of 0018 and nothing unrecorded, refuses to migrate, and this release rolls forward with nothing lost", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlier18_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const database = await createRestrictedDatabase(name);
    const url = database.runtimeUrl;

    // This release migrates the database, starts once (the permission records), and an
    // administrator makes a role and assigns it.
    const current = await migrationsFor(path.join(here, "..", "drizzle"), discoverAllMigrations);
    // The database as the release that added 0018 left it. Later releases' migrations are applied by
    // the roll-forward below, so they never reach what the earlier release is checked against.
    const through =
      current.migrations.findIndex(
        (migration: { readonly moduleId: string; readonly tag: string }) =>
          migration.moduleId === "core" && migration.tag === "0018_roles_permission_records",
      ) + 1;
    expect(through).toBeGreaterThan(0);
    const later = current.migrations.length - through;
    await applyModuleMigrations({
      aggregate: { ...current, migrations: current.migrations.slice(0, through) },
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      operatorRun: { correlationId: "cli-current-1" },
      privileges: privilegesFor(url),
    });
    await assertRestrictedRuntime(url);
    const pool = createValidatedPostgresPool(url);
    const old = {
      audit: await load("audit/index.js"),
      authorization: await load("authorization/index.js"),
      database: await load("database/index.js"),
      diagnosis: await load("database/role-diagnosis.js"),
      events: await load("events/index.js"),
      migrations: await load("migrations/index.js"),
      provisioning: await load("database/provisioning.js"),
      roleChecks: await load("diagnostics/database-role-checks.js"),
      sealer: await load("audit/sealer.js"),
    };
    const apiDist = path.join(earlier ?? "", "..", "..", "apps", "api", "dist");
    const oldApi = {
      config: (await import(pathToFileURL(path.join(apiDist, "config.js")).href)) as Loaded,
      server: (await import(pathToFileURL(path.join(apiDist, "server.js")).href)) as Loaded,
    };
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-18-modules-"));
    try {
      const db = createAuthorizationDrizzleView(pool.pool);
      await reconcilePermissionRecords(db, {
        actor: { kind: "system" },
        audit: { correlationId: "startup-current-1" },
        observed: coreObserved,
      });
      await query(
        url,
        "INSERT INTO ekklesia_core_user (id, name, email, email_verified) VALUES ('u_admin', 'Admin', 'admin@example.test', true), ('u_old', 'Old', 'old@example.test', true)",
      );
      const roles = createRoleStore(db, {
        registry: createPermissionRegistry(CORE_PERMISSION_DECLARATIONS),
      });
      const role = await roles.createRole({
        actor: SYSTEM_ACTOR,
        name: "Grant managers",
        permissions: [parsePermissionId("core.authorization.grants.manage")],
      });
      await roles.assignRole({
        actor: SYSTEM_ACTOR,
        roleId: role.id,
        userId: "u_admin" as never,
      });
      const snapshot = async () =>
        JSON.stringify(
          await Promise.all(
            NEW_TABLES.map((table) => query(url, `SELECT * FROM ${table} ORDER BY 1`)),
          ),
        );
      const tablesBefore = await snapshot();
      const recordsBefore = Number(
        (
          await query<{ n: string }>(
            url,
            "SELECT count(*)::text AS n FROM ekklesia_core_security_audit",
          )
        )[0]?.n,
      );

      // 1. The earlier release's own authorization code: a grant created and revoked.
      const oldStore = old.authorization.createAuthorizationStore(
        old.authorization.createAuthorizationDrizzleView(pool.pool),
      );
      const grant = await oldStore.createGrant({
        actor: { type: "system" },
        permission: "core.modules.lifecycle.manage",
        sourceKind: "explicit",
        userId: "u_old",
      });
      await oldStore.revokeGrant({ actor: { type: "system" }, grantId: grant.id });

      // 2. The earlier release's whole API starts and answers, against the migrated database.
      const { createServer } = await import("node:net");
      const probe = createServer();
      const port = await new Promise<number>((resolve) =>
        probe.listen(0, "127.0.0.1", () => resolve((probe.address() as { port: number }).port)),
      );
      await new Promise<void>((resolve) => probe.close(() => resolve()));
      const origin = `http://127.0.0.1:${port}`;
      const api = await oldApi.server.startApi(
        oldApi.config.createApiRuntimeConfig(
          {
            databaseUrl: url,
            host: "127.0.0.1",
            identity: {
              baseUrl: origin,
              dashboardOrigin: origin,
              publicSignupEnabled: false,
              secret: "integration-test-secret-0123456789abcdefgh",
              trustedOrigins: [origin],
            },
            port,
          },
          { environment: "development" },
        ),
        { modulesDirectoryOverride: modules },
      );
      try {
        report.oldApiReady = (await fetch(`${origin}/api/v1/health/ready`)).status;
      } finally {
        await api.shutdown();
      }
      report.oldWrites = (
        await query<{ action: string; metadata: { table?: string; operation?: string } }>(
          url,
          "SELECT action, metadata FROM ekklesia_core_security_audit ORDER BY position OFFSET $1",
          [recordsBefore],
        )
      ).map((record) =>
        record.action === "database.change.unattributed"
          ? `${record.metadata.table}:${record.metadata.operation}`
          : record.action,
      );
      report.newTablesUntouched = (await snapshot()) === tablesBefore;

      // 3. The earlier release's protection check, sealer, and database-role checks.
      const oldIntegrity = await old.audit.checkSecurityAuditIntegrity(pool.pool);
      report.oldIntegrity = { ok: oldIntegrity.ok, problems: oldIntegrity.problems };
      report.oldSeal = await seal(pool.pool, sealerUrlFor(url), {
        claim: old.events.claimSnapshotReader,
        clientFor: (target) => old.database.createValidatedPostgresClient(target),
        identity: old.sealer.SECURITY_AUDIT_SEALER_IDENTITY,
        key: old.sealer.SECURITY_AUDIT_SEALER_LOCK_KEY,
        resolve: old.sealer.resolveSecurityAuditStore,
        sealSecurityAudit: old.sealer.sealSecurityAudit,
      });
      // Its verifier recomputes a chain that now holds actions it has never heard of.
      const oldVerification = await old.audit.verifySecurityAudit(pool.pool);
      report.oldVerification = {
        counts: oldVerification.counts,
        inconsistent: oldVerification.inconsistent,
        unsealed: oldVerification.unsealed.count,
      };
      const oldDiagnosis = await old.diagnosis.readDatabaseRoleDiagnosis(url, {});
      report.oldRoleChecks = old.roleChecks
        .databaseRoleChecks(oldDiagnosis, {
          migrationCredentialInEnvironment: false,
          modulePrefixes: [],
          sealerCredentialInEnvironment: false,
        })
        .map((check: { id: string; status: string; details: readonly string[] }) => ({
          details: check.details,
          id: check.id,
          status: check.status,
        }));

      // 4. The earlier release's migrations:apply.
      const earlierMigrations = await migrationsFor(
        path.join(earlier ?? "", "..", "drizzle"),
        old.migrations.discoverAllMigrations,
      );
      const historyBefore = await query(
        url,
        "SELECT identity FROM ekklesia_core_migrations ORDER BY applied_order",
      );
      try {
        await old.migrations.applyModuleMigrations({
          aggregate: earlierMigrations,
          database: old.migrations.createPostgresMigrationDatabase(ownerUrlFor(url)),
          privileges: privilegesFor(url),
        });
        report.oldApply = "applied";
      } catch (error) {
        report.oldApply = (error as { code?: string }).code ?? "error";
      }
      report.historyUnchanged =
        JSON.stringify(historyBefore) ===
        JSON.stringify(
          await query(url, "SELECT identity FROM ekklesia_core_migrations ORDER BY applied_order"),
        );

      // 5. The earlier release's provisioning (which deploy/README.md says never to run against
      //    a migrated database), with the installation's own passwords.
      report.beforeOldProvisioning = await privileges(url);
      const passwordOf = (target: string) => decodeURIComponent(new URL(target).password);
      await query(
        adminUrlFor(url),
        old.provisioning.createDatabaseProvisioningSql({
          databaseName: name,
          modulePrefixes: [],
          ownerPassword: passwordOf(ownerUrlFor(url)),
          runtimePassword: passwordOf(url),
          sealerPassword: passwordOf(sealerUrlFor(url)),
        }),
      );
      report.afterOldProvisioning = await privileges(url);
      // The triggers are the owner's: the earlier provisioning leaves them in place.
      report.triggersAfterOldProvisioning = (
        await query<{ n: string }>(
          url,
          `SELECT count(*)::text AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
               WHERE c.relname = ANY ($1::text[]) AND NOT t.tgisinternal AND t.tgenabled = 'A'`,
          [NEW_TABLES],
        )
      )[0]?.n;
      // What this release's own startup comparison does meanwhile: it cannot read the records.
      try {
        await reconcilePermissionRecords(db, {
          actor: { kind: "system" },
          observed: coreObserved,
        });
        report.currentComparisonAfterOldProvisioning = "recorded";
      } catch {
        report.currentComparisonAfterOldProvisioning = "failed";
      }

      // 6. Roll forward: this release's migrations:apply reconciles, its checks and sealer run.
      const rolledForward = await applyModuleMigrations({
        aggregate: current,
        database: createPostgresMigrationDatabase(ownerUrlFor(url)),
        operatorRun: { correlationId: "cli-current-2" },
        privileges: privilegesFor(url),
      });
      report.rollForward = { applied: rolledForward.appliedCount };
      report.afterRollForward = await privileges(url);
      report.comparisonAfterRollForward = (
        await reconcilePermissionRecords(db, {
          actor: { kind: "system" },
          audit: { correlationId: "startup-current-2" },
          observed: coreObserved,
        })
      ).length;
      report.recordsAfterRollForward = (await readPermissionRecords(db)).every(
        (record) => record.state === "active",
      );
      const integrity = await checkSecurityAuditIntegrity(pool.pool);
      report.integrity = { ok: integrity.ok, problems: integrity.problems };
      report.currentSeal = await seal(pool.pool, sealerUrlFor(url), {
        claim: claimSnapshotReader,
        clientFor: (target) => createValidatedPostgresClient(target),
        identity: SECURITY_AUDIT_SEALER_IDENTITY,
        key: SECURITY_AUDIT_SEALER_LOCK_KEY,
        resolve: resolveSecurityAuditStore,
        sealSecurityAudit,
      });
      const verification = await verifySecurityAudit(pool.pool);
      report.verification = {
        counts: verification.counts,
        inconsistent: verification.inconsistent,
        unsealed: verification.unsealed.count,
      };
      report.roleChecks = databaseRoleChecks(await readDatabaseRoleDiagnosis(url, {}), {
        migrationCredentialInEnvironment: false,
        modulePrefixes: [],
        sealerCredentialInEnvironment: false,
      }).map((check) => ({ details: check.details, id: check.id, status: check.status }));
      if (process.env.EKKLESIA_EARLIER_REPORT !== undefined) {
        await writeFile(process.env.EKKLESIA_EARLIER_REPORT, JSON.stringify(report, null, 2));
      }

      // What the earlier release does (verified here, and summarized in security-audit.md):
      // - its own grant changes carry their service records, as before; its API starts and is
      //   ready; and it writes none of 0018's tables, so nothing of them changes unrecorded;
      expect(report.oldWrites).toEqual(["grant.create", "grant.revoke"]);
      expect(report.oldApiReady).toBe(200);
      expect(report.newTablesUntouched).toBe(true);
      // - its protection check passes and its sealer seals (it checks only what it knows);
      expect(report.oldIntegrity).toEqual({ ok: true, problems: [] });
      expect(report.oldSeal).toMatchObject({ status: "sealed" });
      // - its verifier finds the chain intact: records are verified by their hashes, whatever
      //   their action; its consistency check knows nothing of 0018's tables;
      expect(report.oldVerification).toMatchObject({
        counts: { altered: 0, missing: 0, "removed-or-reordered": 0, rewritten: 0, truncated: 0 },
        unsealed: 0,
      });
      expect(
        Object.keys((report.oldVerification as { inconsistent: object }).inconsistent).sort(),
      ).toEqual([
        "devicesWithoutPairing",
        "grantsWithoutCreation",
        "modulesWithoutDecision",
        "ownersWithoutGrant",
      ]);
      // - its Doctor fails database.privileges and database.owner-rights, naming 0018's objects;
      const oldChecks = report.oldRoleChecks as {
        id: string;
        status: string;
        details: string[];
      }[];
      expect(oldChecks.map((check) => [check.id, check.status])).toEqual([
        ["database.roles", "pass"],
        ["database.privileges", "failure"],
        ["database.owner-rights", "failure"],
      ]);
      // - its migrations:apply refuses the database and changes nothing;
      expect(report.oldApply).toBe("MIGRATION_UNKNOWN_APPLIED");
      expect(report.historyUnchanged).toBe(true);
      // - its provisioning revokes every runtime grant on 0018's tables, leaves their triggers, and
      //   this release's startup comparison then cannot run until it rolls forward;
      expect(report.afterOldProvisioning).toEqual(
        [...NEW_TABLES].sort().map((table) => ({
          delete: false,
          insert: false,
          select: false,
          table,
          update: false,
        })),
      );
      expect(report.triggersAfterOldProvisioning).toBe(String(NEW_TABLES.length * 2));
      expect(report.currentComparisonAfterOldProvisioning).toBe("failed");
      // Rolling forward with this release's migrations:apply restores the manifest exactly, every
      // check passes, every record is sealed, and the chain verifies, with nothing inconsistent.
      expect(report.rollForward).toEqual({ applied: later });
      expect(report.afterRollForward).toEqual(report.beforeOldProvisioning);
      expect(report.comparisonAfterRollForward).toBe(0);
      expect(report.recordsAfterRollForward).toBe(true);
      expect(report.integrity).toEqual({ ok: true, problems: [] });
      expect((report.roleChecks as { status: string }[]).map((check) => check.status)).toEqual([
        "pass",
        "pass",
        "pass",
      ]);
      expect(report.verification).toMatchObject({
        counts: { altered: 0, missing: 0, "removed-or-reordered": 0, rewritten: 0, truncated: 0 },
        inconsistent: {
          assignmentsWithoutCreation: 0,
          grantsWithoutCreation: 0,
          permissionRecordsWithoutRegistration: 0,
          rolesWithoutCreation: 0,
        },
        unsealed: 0,
      });
    } finally {
      await rm(modules, { force: true, recursive: true });
      await pool.close();
    }
  }, 180_000);
});
