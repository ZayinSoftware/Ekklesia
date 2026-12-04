import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client, type Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { checkSecurityAuditIntegrity, verifySecurityAudit } from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import { readDatabaseRoleDiagnosis } from "../src/database/role-diagnosis.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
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
 * The earlier build this test is about: a release with migration 0016 and without 0017. `EKKLESIA_EARLIER_CORE_DIST` names one build, so
 * each earlier-release test runs only against the build it was written for, judged by that build's
 * own migrations, and is skipped for any other.
 */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0016_security_audit_strict_privileges.sql")) &&
  !existsSync(path.join(earlier, "..", "drizzle", "0017_device_module_audit.sql"));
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

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0017", () => {
  it("records what it changes, refuses to migrate, and this release rolls forward with nothing lost", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlier17_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const database = await createRestrictedDatabase(name);
    const url = database.runtimeUrl;

    // This release migrates the database, as its operator would.
    const current = await migrationsFor(path.join(here, "..", "drizzle"), discoverAllMigrations);
    // The database as the release that added 0017 left it. Later releases' migrations are applied by
    // the roll-forward below, so they never reach what the earlier release is checked against.
    const through =
      current.migrations.findIndex(
        (migration: { readonly moduleId: string; readonly tag: string }) =>
          migration.moduleId === "core" && migration.tag === "0017_device_module_audit",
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

    const old = {
      audit: await load("audit/index.js"),
      database: await load("database/index.js"),
      devices: await load("devices/index.js"),
      diagnosis: await load("database/role-diagnosis.js"),
      migrations: await load("migrations/index.js"),
      modules: await load("modules/index.js"),
      provisioning: await load("database/provisioning.js"),
      roleChecks: await load("diagnostics/database-role-checks.js"),
      sealer: await load("audit/sealer.js"),
      events: await load("events/index.js"),
    };
    const pool = createValidatedPostgresPool(url);
    try {
      const recordsBefore = Number(
        (
          await query<{ n: string }>(
            url,
            "SELECT count(*)::text AS n FROM ekklesia_core_security_audit",
          )
        )[0]?.n,
      );

      // 1. The earlier release's own code writes device and module state.
      await query(
        url,
        "INSERT INTO ekklesia_core_user (id, name, email, email_verified) VALUES ('u_old', 'Old', 'old@example.test', true)",
      );
      const devices = old.devices.createDeviceStore(old.devices.createDeviceDrizzleView(pool.pool));
      const now = new Date();
      const created = await devices.createPairingRequest({ now });
      await devices.approvePairingRequest({
        approvedBy: "u_old",
        code: created.code,
        deviceName: "Old TV",
        now,
      });
      const claimed = await devices.claimPairingRequest({
        claimSecret: created.claimSecret,
        now,
      });
      const lifecycle = old.modules.createModuleLifecycleStore(
        old.modules.createModuleLifecycleView(pool.pool),
      );
      await lifecycle.setEnabled({ enabled: false, moduleId: "legacy" });
      const configuration = old.modules.createModuleConfigurationStore(
        old.modules.createModuleConfigurationView(pool.pool),
      );
      await configuration.replace({
        moduleId: "legacy",
        values: [{ key: "channel", value: "main" }],
      });
      await devices.revokeDevice({ deviceId: claimed.paired.deviceId, now, revokedBy: "u_old" });
      const written = await query<{
        action: string;
        metadata: { table?: string; operation?: string };
      }>(
        url,
        "SELECT action, metadata FROM ekklesia_core_security_audit WHERE position > (SELECT coalesce(max(position), 0) FROM ekklesia_core_security_audit) - 1000 ORDER BY position",
      );
      report.oldWrites = written
        .slice(recordsBefore)
        .map((record) =>
          record.action === "database.change.unattributed"
            ? `${record.metadata.table}:${record.metadata.operation}`
            : record.action,
        );

      // 2. The earlier release's protection check, sealer, and database-role checks.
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

      // 3. The earlier release's migrations:apply.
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

      // 4. The earlier release's provisioning, with the installation's own passwords.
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
      report.afterOldProvisioning = await query(
        url,
        `SELECT has_table_privilege(current_user, 'ekklesia_core_module_inventory', 'INSERT') AS inventory_insert,
                has_table_privilege(current_user, 'ekklesia_core_security_audit_baseline', 'SELECT') AS baseline_select,
                has_table_privilege(current_user, 'ekklesia_core_security_audit_baseline', 'INSERT') AS baseline_insert`,
      );
      // The earlier code still writes after its own provisioning, and the triggers still record it.
      const beforeLate = Number(
        (
          await query<{ n: string }>(
            url,
            "SELECT count(*)::text AS n FROM ekklesia_core_security_audit",
          )
        )[0]?.n,
      );
      await lifecycle.setEnabled({ enabled: true, moduleId: "legacy-late" });
      report.lateWrite = (
        await query<{ action: string; metadata: { table?: string; operation?: string } }>(
          url,
          "SELECT action, metadata FROM ekklesia_core_security_audit ORDER BY position OFFSET $1",
          [beforeLate],
        )
      ).map((record) => `${record.action}:${record.metadata.table}:${record.metadata.operation}`);

      // 5. Roll forward: this release's migrations:apply reconciles, its checks and sealer run.
      const rolledForward = await applyModuleMigrations({
        aggregate: current,
        database: createPostgresMigrationDatabase(ownerUrlFor(url)),
        operatorRun: { correlationId: "cli-current-2" },
        privileges: privilegesFor(url),
      });
      report.rollForward = { applied: rolledForward.appliedCount };
      report.afterRollForward = await query(
        url,
        `SELECT has_table_privilege(current_user, 'ekklesia_core_module_inventory', 'INSERT') AS inventory_insert,
                has_table_privilege(current_user, 'ekklesia_core_security_audit_baseline', 'SELECT') AS baseline_select,
                has_table_privilege(current_user, 'ekklesia_core_security_audit_baseline', 'INSERT') AS baseline_insert`,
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
        baseline: verification.baseline,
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
      // - every change its code makes is recorded by 0017's triggers, as unattributed;
      expect(report.oldWrites).toEqual([
        "account.created",
        "ekklesia_core_device_pairing_request:insert",
        "ekklesia_core_device_pairing_request:update",
        "ekklesia_core_device_pairing_request:update",
        "ekklesia_core_device:insert",
        "ekklesia_core_device_pairing_request:update",
        "ekklesia_core_module_state:insert",
        "ekklesia_core_module_configuration:insert",
        "ekklesia_core_device:update",
      ]);
      expect(report.lateWrite).toEqual([
        "database.change.unattributed:ekklesia_core_module_state:insert",
      ]);
      // - its protection check passes and its sealer seals (it checks only what it knows);
      expect(report.oldIntegrity).toEqual({ ok: true, problems: [] });
      expect(report.oldSeal).toMatchObject({ status: "sealed" });
      // - its Doctor fails database.privileges and database.owner-rights, naming 0017's objects;
      const oldChecks = report.oldRoleChecks as { id: string; status: string }[];
      expect(oldChecks.map((check) => [check.id, check.status])).toEqual([
        ["database.roles", "pass"],
        ["database.privileges", "failure"],
        ["database.owner-rights", "failure"],
      ]);
      // - its migrations:apply refuses the database and changes nothing;
      expect(report.oldApply).toBe("MIGRATION_UNKNOWN_APPLIED");
      expect(report.historyUnchanged).toBe(true);
      // - its provisioning revokes the runtime role's grants on 0017's tables, which its code
      //   never uses;
      expect(report.afterOldProvisioning).toEqual([
        { baseline_insert: false, baseline_select: false, inventory_insert: false },
      ]);
      // Rolling forward with this release's migrations:apply restores the manifest exactly, every
      // check passes, every record is sealed, and the chain verifies. The decisions the earlier
      // code made carry no module.enable/disable, so the consistency check counts them.
      expect(report.rollForward).toEqual({ applied: later });
      expect(report.afterRollForward).toEqual([
        { baseline_insert: false, baseline_select: true, inventory_insert: true },
      ]);
      expect(report.integrity).toEqual({ ok: true, problems: [] });
      expect((report.roleChecks as { status: string }[]).map((check) => check.status)).toEqual([
        "pass",
        "pass",
        "pass",
      ]);
      expect(report.verification).toMatchObject({
        counts: { altered: 0, missing: 0, "removed-or-reordered": 0, rewritten: 0, truncated: 0 },
        inconsistent: { devicesWithoutPairing: 0, modulesWithoutDecision: 2 },
        unsealed: 0,
      });
    } finally {
      await pool.close();
    }
  });
});
