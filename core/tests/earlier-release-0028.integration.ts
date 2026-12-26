import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client, type Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createValidatedPostgresPool } from "../src/database/index.js";
import {
  createInstallationDrizzleView,
  createInstallationStore,
} from "../src/installation/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  sealerUrlFor,
} from "./support/restricted-database.js";

/**
 * Migration 0028 (ADR 0142) against the release before it: the earlier release's own built code,
 * loaded from `EKKLESIA_EARLIER_CORE_DIST` (its `core/dist`), run against a database this release
 * migrated through 0028 and on which the owner has set the church's time zone. Skipped when the
 * variable is unset, so CI does not need a second build; run it by building the earlier commit
 * (`0345315`) in a worktree and pointing the variable at it (docs/development/testing.md, *Historical
 * compatibility*).
 *
 * 0028 adds two columns to the church's identity row, which the earlier release already reads and
 * changes. So the earlier release still reads and saves the name there, leaves the time zone alone,
 * seals and verifies the record of a field it doesn't know, and finds nothing wrong with the
 * database's roles; its own migrations:apply refuses a migration it does not know; and this release
 * rolls forward with nothing to apply and the time zone as it was.
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/** A build with migration 0027 and without 0028: the release this migration follows. */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0027_password_reset_stored_hashed.sql")) &&
  !existsSync(path.join(earlier, "..", "drizzle", "0028_installation_time_zone.sql"));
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
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-28-no-modules-"));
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
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** One sealing pass with the earlier release's sealer; its outcome, or the code it stopped with. */
async function seal(pool: Pool, sealerUrl: string, modules: Loaded): Promise<unknown> {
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
  if (claim === undefined) return { status: "not-claimed" };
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

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0028", () => {
  it("reads and saves the church's name beside a time zone it doesn't know, seals and verifies its record, refuses to migrate, and this release rolls forward with nothing lost", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlier28_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const url = (await createRestrictedDatabase(name)).runtimeUrl;
    const aggregate = await migrationsFor(path.join(here, "..", "drizzle"), discoverAllMigrations);
    const through = (tag: string) =>
      applyModuleMigrations({
        aggregate: {
          ...aggregate,
          migrations: aggregate.migrations.slice(
            0,
            aggregate.migrations.findIndex(
              (m: { readonly moduleId: string; readonly tag: string }) =>
                m.moduleId === "core" && m.tag === tag,
            ) + 1,
          ),
        },
        database: createPostgresMigrationDatabase(ownerUrlFor(url)),
        operatorRun: { correlationId: `cli-current-${tag.slice(0, 4)}` },
        privileges: privilegesFor(url),
      });
    const old = {
      audit: await load("audit/index.js"),
      checks: await load("diagnostics/database-role-checks.js"),
      database: await load("database/index.js"),
      events: await load("events/index.js"),
      installation: await load("installation/index.js"),
      migrations: await load("migrations/index.js"),
      roleDiagnosis: await load("database/role-diagnosis.js"),
      sealer: await load("audit/sealer.js"),
    };
    const oldSealer = {
      claim: old.events.claimSnapshotReader,
      clientFor: (target: string) => old.database.createValidatedPostgresClient(target),
      identity: old.sealer.SECURITY_AUDIT_SEALER_IDENTITY,
      key: old.sealer.SECURITY_AUDIT_SEALER_LOCK_KEY,
      resolve: old.sealer.resolveSecurityAuditStore,
      sealSecurityAudit: old.sealer.sealSecurityAudit,
    };
    await through("0027_password_reset_stored_hashed");
    const pool = createValidatedPostgresPool(url);
    try {
      const oldStore = old.installation.createInstallationStore(
        old.installation.createInstallationDrizzleView(pool.pool),
      );
      const store = createInstallationStore(createInstallationDrizzleView(pool.pool));
      const actor = { id: "user-owner", kind: "account" } as const;
      // 1. The church is named under the earlier release, then upgraded, and its time zone set.
      await oldStore.setName({ actor, expectedRevision: 0, name: "Grace Fellowship" });
      report.applied = (await through("0028_installation_time_zone")).applied.map(
        (m) => m.identity,
      );
      await assertRestrictedRuntime(url);
      report.unset = await store.readTimeZone();
      await store.setTimeZone({ actor, expectedRevision: 0, timeZone: "America/Denver" });

      // 2. The earlier release runs again: it reads the name, saves another, and seals and verifies
      //    every record, the time zone's included.
      report.oldName = (await oldStore.readSettings()).name;
      await oldStore.setName({ actor, expectedRevision: 1, name: "Grace Chapel" });
      const integrity = await old.audit.checkSecurityAuditIntegrity(pool.pool);
      report.oldIntegrity = { ok: integrity.ok, problems: integrity.problems };
      report.oldSeal = await seal(pool.pool, sealerUrlFor(url), oldSealer);
      report.oldVerificationFindings = (
        await old.audit.verifySecurityAudit(pool.pool)
      ).findings.length;
      report.oldRoleChecks = old.checks
        .databaseRoleChecks(await old.roleDiagnosis.readDatabaseRoleDiagnosis(url, {}), {
          migrationCredentialInEnvironment: false,
          modulePrefixes: [],
          sealerCredentialInEnvironment: false,
        })
        .map((check: { id: string; status: string }) => [check.id, check.status]);

      // 3. Its migrations:apply.
      try {
        await old.migrations.applyModuleMigrations({
          aggregate: await migrationsFor(
            path.join(earlier ?? "", "..", "drizzle"),
            old.migrations.discoverAllMigrations,
          ),
          database: old.migrations.createPostgresMigrationDatabase(ownerUrlFor(url)),
          privileges: privilegesFor(url),
        });
        report.oldApply = "applied";
      } catch (error) {
        report.oldApply = (error as { code?: string }).code ?? "error";
      }

      // 4. This release rolls forward: nothing to apply, and both releases' changes are there.
      report.rollForward = (await through("0028_installation_time_zone")).applied.map(
        (m) => m.identity,
      );
      report.timeZone = await store.readTimeZone();
      report.name = (await store.readSettings()).name;
      report.records = (
        await query<{ metadata: unknown }>(
          ownerUrlFor(url),
          `SELECT metadata FROM ekklesia_core_security_audit
            WHERE action = 'settings.identity.update' ORDER BY position`,
        )
      ).map((row) => row.metadata);
    } finally {
      await pool.close();
      if (process.env.EKKLESIA_EARLIER_REPORT !== undefined) {
        await writeFile(process.env.EKKLESIA_EARLIER_REPORT, JSON.stringify(report, null, 2));
      }
    }

    expect(report).toEqual({
      applied: ["core:0028_installation_time_zone"],
      name: "Grace Chapel",
      oldApply: "MIGRATION_UNKNOWN_APPLIED",
      oldIntegrity: { ok: true, problems: [] },
      oldName: "Grace Fellowship",
      oldRoleChecks: [
        ["database.roles", "pass"],
        ["database.privileges", "pass"],
        ["database.owner-rights", "pass"],
      ],
      oldSeal: expect.objectContaining({ status: "sealed" }),
      oldVerificationFindings: 0,
      records: [
        { change: "set", field: "name" },
        { change: "set", field: "time-zone" },
        { change: "set", field: "name" },
      ],
      rollForward: [],
      timeZone: { revision: 1, timeZone: "America/Denver" },
      unset: { revision: 0, timeZone: null },
    });
  }, 600_000);
});
