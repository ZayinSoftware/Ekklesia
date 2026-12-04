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
import {
  acceptPermissionExpansions,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  normalizedSet,
  type ObservedPermission,
  reactivatePermissionRecords,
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
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  sealerUrlFor,
} from "./support/restricted-database.js";

/**
 * Migration 0022 (task 17c) against the release before it: the earlier release's
 * own built code, loaded from \`EKKLESIA_EARLIER_CORE_DIST\` (its \`core/dist\`), run against a
 * database migrated by this release. Skipped when the variable is unset, so CI does not need a
 * second build; run it by building the earlier commit in a worktree and pointing the variable at it
 * (docs/development/security-audit.md, *Upgrade and rollback*).
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/**
 * Historical since migration 0023 (ADR 0096 §9): this suite drives this release's permission-record
 * code against a database migrated only through 0022, and that code now reads and writes columns
 * 0023 adds. So it skips itself here. `pnpm test:historical-compatibility` runs it as it was: from the
 * last `main` before 0023 (`0d8fd13`), against a build of `4cded82`
 * (scripts/historical-compatibility.sh). `earlier-release-0023.integration.ts` is the current
 * earlier-release evidence.
 */
const historical = existsSync(
  fileURLToPath(new URL("../drizzle/0023_relationship_grants.sql", import.meta.url)),
);
/**
 * The earlier build this test is about: a release with migration 0021 and without 0022. `EKKLESIA_EARLIER_CORE_DIST` names one build, so
 * each earlier-release test runs only against the build it was written for, judged by that build's
 * own migrations, and is skipped for any other.
 */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0021_grant_expiry_change.sql")) &&
  !existsSync(path.join(earlier, "..", "drizzle", "0022_permission_declaration_accept.sql")) &&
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

const coreObserved: readonly ObservedPermission[] = CORE_PERMISSION_DECLARATIONS.map(
  (declaration) => ({
    declaration: {
      baseline: declaration.baseline,
      description: declaration.description,
      implies: [],
      moduleVersion: null,
      scopes: [],
    },
    moduleId: null,
    permissionId: declaration.id,
  }),
);

async function freePort(): Promise<number> {
  const { createServer } = await import("node:net");
  const probe = createServer();
  const port = await new Promise<number>((resolve) =>
    probe.listen(0, "127.0.0.1", () => resolve((probe.address() as { port: number }).port)),
  );
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0022", () => {
  it("runs, keeps an accepted expansion as approved, refuses to migrate, and this release rolls forward with nothing lost", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlier22_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const database = await createRestrictedDatabase(name);
    const url = database.runtimeUrl;
    const current = await migrationsFor(path.join(here, "..", "drizzle"), discoverAllMigrations);
    // The database as the release that added 0022 left it. Later releases' migrations are applied by
    // the roll-forward below, so they never reach what the earlier release is checked against.
    const through =
      current.migrations.findIndex(
        (migration: { readonly moduleId: string; readonly tag: string }) =>
          migration.moduleId === "core" && migration.tag === "0022_permission_declaration_accept",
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
    const db = createAuthorizationDrizzleView(pool.pool);
    // This release's start, with a module whose permission then declares a wider `implies`, which
    // the host operator accepts: a permission.declaration.accept record is in the chain, and the
    // approved declaration is the expansion.
    const declare = (permissionId: string, implies: string[] = []): ObservedPermission => ({
      declaration: {
        baseline: "restricted",
        description: `${permissionId}.`,
        implies: normalizedSet(implies),
        moduleVersion: "1.0.0",
        scopes: [],
      },
      moduleId: "people",
      permissionId,
    });
    const narrow = [...coreObserved, declare("people.read"), declare("people.notes")];
    const wide = [
      ...coreObserved,
      declare("people.read", ["people.notes"]),
      declare("people.notes"),
    ];
    await reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: "startup-current" },
      observed: narrow,
    });
    await reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: "startup-wider" },
      observed: wide,
    });
    {
      const owner = new Client({ connectionString: ownerUrlFor(url) });
      await owner.connect();
      try {
        report.accepted = (
          await acceptPermissionExpansions(owner, {
            observed: wide,
            permissionIds: ["people.read"],
          })
        ).changed;
      } finally {
        await owner.end();
      }
    }
    const unattributed = async () =>
      (
        await query<{ n: string }>(
          url,
          "SELECT count(*)::text AS n FROM ekklesia_core_security_audit WHERE action = 'database.change.unattributed'",
        )
      )[0]?.n;
    report.unattributedBefore = await unattributed();
    const states = async () =>
      Object.fromEntries(
        (
          await query<{ permission_id: string; state: string }>(
            url,
            "SELECT permission_id, state FROM ekklesia_core_permission_record ORDER BY permission_id",
          )
        ).map((row) => [row.permission_id, row.state]),
      );

    const old = {
      audit: await load("audit/index.js"),
      database: await load("database/index.js"),
      diagnosis: await load("database/role-diagnosis.js"),
      events: await load("events/index.js"),
      migrations: await load("migrations/index.js"),
      roleChecks: await load("diagnostics/database-role-checks.js"),
      sealer: await load("audit/sealer.js"),
    };
    const apiDist = path.join(earlier ?? "", "..", "..", "apps", "api", "dist");
    const oldApi = {
      config: (await import(pathToFileURL(path.join(apiDist, "config.js")).href)) as Loaded,
      server: (await import(pathToFileURL(path.join(apiDist, "server.js")).href)) as Loaded,
    };
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-22-modules-"));
    try {
      // 1. The earlier API: it starts. It declares the same Core permissions; with no module mount
      //    here, its start makes the module's permissions dormant, as any start without the module
      //    would, and leaves the accepted declaration as it was approved.
      {
        const port = await freePort();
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
          { modulesDirectoryOverride: modules, rateLimitOverride: { max: 1000, window: 1 } },
        );
        try {
          report.oldApiReady = (await fetch(`${origin}/api/v1/health/ready`)).status;
        } finally {
          await api.shutdown();
        }
      }
      report.statesAfterOld = await states();
      const approvedImplies = async () =>
        (
          await query<{ approved_implies: string[] }>(
            url,
            "SELECT approved_implies FROM ekklesia_core_permission_record WHERE permission_id = 'people.read'",
          )
        )[0]?.approved_implies;
      report.impliesAfterOld = await approvedImplies();

      // 2. Its protection check, sealer, verifier, and database-role checks.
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
      report.oldVerification = (await old.audit.verifySecurityAudit(pool.pool)).counts;
      report.oldRoleChecks = old.roleChecks
        .databaseRoleChecks(await old.diagnosis.readDatabaseRoleDiagnosis(url, {}), {
          migrationCredentialInEnvironment: false,
          modulePrefixes: [],
          sealerCredentialInEnvironment: false,
        })
        .map((check: { id: string; status: string }) => [check.id, check.status]);

      // 3. Its migrations:apply.
      const historyBefore = await query(
        url,
        "SELECT identity FROM ekklesia_core_migrations ORDER BY applied_order",
      );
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
      report.historyUnchanged =
        JSON.stringify(historyBefore) ===
        JSON.stringify(
          await query(url, "SELECT identity FROM ekklesia_core_migrations ORDER BY applied_order"),
        );

      // 4. Roll forward: any later migration is applied; this release's start finds those permissions dormant
      //    and holds them for review rather than reinstating them (a widening is the operator's,
      //    ADR 0089); the recovery command reinstates them.
      const rolledForward = await applyModuleMigrations({
        aggregate: current,
        database: createPostgresMigrationDatabase(ownerUrlFor(url)),
        operatorRun: { correlationId: "cli-current-2" },
        privileges: privilegesFor(url),
      });
      report.rollForward = { applied: rolledForward.appliedCount };
      await reconcilePermissionRecords(db, {
        actor: { kind: "system" },
        audit: { correlationId: "startup-forward" },
        observed: wide,
      });
      report.statesAfterForward = await states();
      const owner = new Client({ connectionString: ownerUrlFor(url) });
      await owner.connect();
      try {
        report.recovered = (
          await reactivatePermissionRecords(owner, {
            observed: wide,
            selection: { moduleIds: ["people"] },
          })
        ).reactivated;
      } finally {
        await owner.end();
      }
      report.statesAfterRecovery = await states();
      report.impliesAfterRecovery = await approvedImplies();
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
        consistent: Object.values(verification.inconsistent).every((count) => count === 0),
        accepts: (
          await query<{ n: string }>(
            url,
            "SELECT count(*)::text AS n FROM ekklesia_core_security_audit WHERE action = 'permission.declaration.accept'",
          )
        )[0]?.n,
        unattributed: await unattributed(),
        unsealed: verification.unsealed.count,
      };
      report.roleChecks = databaseRoleChecks(await readDatabaseRoleDiagnosis(url, {}), {
        migrationCredentialInEnvironment: false,
        modulePrefixes: [],
        sealerCredentialInEnvironment: false,
      }).map((check) => [check.id, check.status]);
      if (process.env.EKKLESIA_EARLIER_REPORT !== undefined) {
        await writeFile(process.env.EKKLESIA_EARLIER_REPORT, JSON.stringify(report, null, 2));
      }

      const dormant = (states: unknown) =>
        Object.entries(states as Record<string, string>)
          .filter(([, state]) => state !== "active")
          .map(([permission, state]) => `${permission}:${state}`);
      expect(report.accepted).toBe(1);
      expect(report.oldApiReady).toBe(200);
      // Core's permissions are the same in both releases: none is suspended. The module's are, as
      // by any start without it, and its accepted declaration stays approved.
      expect(dormant(report.statesAfterOld)).toEqual([
        "people.notes:dormant",
        "people.read:dormant",
      ]);
      expect(report.impliesAfterOld).toEqual(["people.notes"]);
      // Its protection check sees the capture function 0022 replaced, whose digest it does not know,
      // so its sealer refuses to seal until this release rolls forward. Its verifier still finds the
      // chain intact, permission.declaration.accept included: a record is checked by its hash.
      expect(report.oldIntegrity).toEqual({
        ok: false,
        problems: [
          {
            function: "ekklesia_core_security_audit_capture_authorization()",
            kind: "function-changed",
          },
          {
            function: "ekklesia_core_security_audit_capture_authorization()",
            kind: "digest-changed",
          },
        ],
      });
      expect(report.oldSeal).toMatchObject({ status: "integrity-failed" });
      expect(report.oldVerification).toEqual({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
      // 0022 adds no object and no privilege, so its Doctor's exact privilege checks pass.
      expect(report.oldRoleChecks).toEqual([
        ["database.roles", "pass"],
        ["database.privileges", "pass"],
        ["database.owner-rights", "pass"],
      ]);
      expect(report.oldApply).toBe("MIGRATION_UNKNOWN_APPLIED");
      expect(report.historyUnchanged).toBe(true);
      expect(report.rollForward).toEqual({ applied: later });
      // With the module back, they return for review; recovered, the accepted declaration stands.
      expect(dormant(report.statesAfterForward)).toEqual([
        "people.notes:pending_review",
        "people.read:pending_review",
      ]);
      expect(report.recovered).toBe(2);
      expect(dormant(report.statesAfterRecovery)).toEqual([]);
      expect(report.impliesAfterRecovery).toEqual(["people.notes"]);
      expect(report.integrity).toEqual({ ok: true, problems: [] });
      expect(report.currentSeal).toMatchObject({ status: "sealed" });
      expect((report.roleChecks as [string, string][]).map(([, status]) => status)).toEqual([
        "pass",
        "pass",
        "pass",
      ]);
      expect(report.verification).toMatchObject({
        counts: { altered: 0, missing: 0, "removed-or-reordered": 0, rewritten: 0, truncated: 0 },
        consistent: true,
        accepts: "1",
        unattributed: report.unattributedBefore,
        unsealed: 0,
      });
    } finally {
      await rm(modules, { force: true, recursive: true });
      await pool.close();
    }
  }, 240_000);
});
