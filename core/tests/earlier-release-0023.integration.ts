import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAuthenticatedPrincipal } from "@ekklesia/contracts";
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
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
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
import { seedRelationshipGrant } from "./support/relationship-grants.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  sealerUrlFor,
} from "./support/restricted-database.js";

/**
 * Migration 0023 (task 18c, ADR 0096) against the release before it: the earlier release's
 * own built code, loaded from \`EKKLESIA_EARLIER_CORE_DIST\` (its \`core/dist\`), run against a
 * database migrated by this release. Skipped when the variable is unset, so CI does not need a
 * second build; run it by building the earlier commit in a worktree and pointing the variable at it
 * (docs/development/security-audit.md, *Upgrade and rollback*).
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/**
 * The earlier build this test is about: a release with migration 0022 and without 0023. `EKKLESIA_EARLIER_CORE_DIST` names one build, so
 * each earlier-release test runs only against the build it was written for, judged by that build's
 * own migrations, and is skipped for any other.
 */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0022_permission_declaration_accept.sql")) &&
  !existsSync(path.join(earlier, "..", "drizzle", "0023_relationship_grants.sql"));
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

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0023", () => {
  it("runs, keeps every flag, honours a relationship grant its permission does not approve, refuses to migrate, and this release rolls forward with nothing lost", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlier23_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const database = await createRestrictedDatabase(name);
    const url = database.runtimeUrl;
    const current = await migrationsFor(path.join(here, "..", "drizzle"), discoverAllMigrations);
    // The database as the release that added 0023 left it. Later releases' migrations are applied by
    // the roll-forward below, so they never reach what the earlier release is checked against.
    const through =
      current.migrations.findIndex(
        (migration: { readonly moduleId: string; readonly tag: string }) =>
          migration.moduleId === "core" && migration.tag === "0023_relationship_grants",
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
    // This release's start, with a module that declares relationship grants of two permissions:
    // both held for review (ADR 0096 §7). The host operator accepts people.read's, and not
    // people.notes', which stays pending.
    const declare = (permissionId: string): ObservedPermission => ({
      declaration: {
        baseline: "restricted",
        description: `${permissionId}.`,
        implies: normalizedSet([]),
        moduleVersion: "1.0.0",
        relationshipGrantable: true,
        scopes: [],
      },
      moduleId: "people",
      permissionId,
    });
    const observed = [...coreObserved, declare("people.read"), declare("people.notes")];
    await reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: "startup-current" },
      observed,
    });
    const runtime = new Client({ connectionString: url });
    await runtime.connect();
    try {
      const owner = new Client({ connectionString: ownerUrlFor(url) });
      await owner.connect();
      try {
        report.accepted = (
          await acceptPermissionExpansions(owner, { observed, permissionIds: ["people.read"] })
        ).changed;
      } finally {
        await owner.end();
      }
      for (const id of ["u_ada", "u_sam"]) {
        await runtime.query(
          `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
             VALUES ($1, 'Member', $2, true, now(), now())`,
          [id, `${id}@example.test`],
        );
      }
      // Ada's, of the accepted permission; Sam's, of the one whose flag waits (as a flag withdrawn
      // after the grant leaves one): preserved, and giving nothing here. Both are the row and record
      // that a module's grant leaves, without Core's writer: that is a database function of migration
      // 0029, which this database doesn't have yet.
      await seedRelationshipGrant(runtime, {
        account: "u_ada",
        moduleId: "people",
        permission: "people.read",
        sourceRef: "membership:1",
      });
      await seedRelationshipGrant(runtime, {
        account: "u_sam",
        moduleId: "people",
        permission: "people.notes",
        sourceRef: "membership:2",
      });
    } finally {
      await runtime.end();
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
    const flags = async () =>
      Object.fromEntries(
        (
          await query<{ permission_id: string; approved: boolean; pending: boolean | null }>(
            url,
            `SELECT permission_id, approved_relationship_grantable AS approved,
                    CASE WHEN pending_baseline IS NULL THEN NULL
                         ELSE coalesce(pending_relationship_grantable, false) END AS pending
               FROM ekklesia_core_permission_record WHERE module_id = 'people'
              ORDER BY permission_id`,
          )
        ).map((row) => [row.permission_id, [row.approved, row.pending]]),
      );
    report.flagsBefore = await flags();
    // Ada may read; Sam's grant gives nothing.
    // biome-ignore lint/suspicious/noExplicitAny: either release's evaluator
    const decisions = async (evaluator: any) =>
      Promise.all(
        [
          ["u_ada", "people.read"],
          ["u_sam", "people.notes"],
        ].map(
          async ([user, permission]) =>
            (
              await evaluator.authorize({
                baseline: "restricted",
                permission,
                principal: createAuthenticatedPrincipal(user),
              })
            ).allowed,
        ),
      );
    report.decisions = await decisions(
      createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) }),
    );

    const old = {
      audit: await load("audit/index.js"),
      authorization: await load("authorization/index.js"),
      database: await load("database/index.js"),
      diagnosis: await load("database/role-diagnosis.js"),
      events: await load("events/index.js"),
      migrations: await load("migrations/index.js"),
      roleChecks: await load("diagnostics/database-role-checks.js"),
      sealer: await load("audit/sealer.js"),
    };
    // The earlier release knows no flag: it honours every relationship grant (the rollback note).
    report.oldDecisions = await decisions(
      old.authorization.createAuthorizationEvaluator({
        facts: old.authorization.createAuthorizationFactsReader(
          old.authorization.createAuthorizationDrizzleView(pool.pool),
        ),
      }),
    );
    const apiDist = path.join(earlier ?? "", "..", "..", "apps", "api", "dist");
    const oldApi = {
      config: (await import(pathToFileURL(path.join(apiDist, "config.js")).href)) as Loaded,
      server: (await import(pathToFileURL(path.join(apiDist, "server.js")).href)) as Loaded,
    };
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-23-modules-"));
    try {
      // 1. The earlier API: it starts. With no module mounted, its start makes the module's
      //    permissions dormant and clears people.notes' pending declaration, leaving the flag it
      //    does not know, which nothing reads without a pending declaration.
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
      report.flagsAfterOld = await flags();
      report.unattributedAfterOld = await unattributed();

      // 2. Its protection check, sealer, verifier, and database-role checks.
      const oldIntegrity = await old.audit.checkSecurityAuditIntegrity(pool.pool);
      report.oldIntegrity = {
        ok: oldIntegrity.ok,
        problems: (oldIntegrity.problems as { function: string; kind: string }[])
          .map((problem) => `${problem.function} ${problem.kind}`)
          .sort(),
      };
      report.oldSeal = await seal(pool.pool, sealerUrlFor(url), {
        claim: old.events.claimSnapshotReader,
        clientFor: (target) => old.database.createValidatedPostgresClient(target),
        identity: old.sealer.SECURITY_AUDIT_SEALER_IDENTITY,
        key: old.sealer.SECURITY_AUDIT_SEALER_LOCK_KEY,
        resolve: old.sealer.resolveSecurityAuditStore,
        sealSecurityAudit: old.sealer.sealSecurityAudit,
      });
      const oldVerification = await old.audit.verifySecurityAudit(pool.pool);
      report.oldVerification = oldVerification.counts;
      report.oldGrantsWithoutCreation = oldVerification.inconsistent.grantsWithoutCreation;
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

      // 4. Roll forward: any later migration is applied; this release's start holds the returning
      //    permissions for review, and the recovery command reinstates them. people.read's flag
      //    stays approved; people.notes' is still not, and recovery never approves it.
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
        observed,
      });
      report.statesAfterForward = await states();
      const owner = new Client({ connectionString: ownerUrlFor(url) });
      await owner.connect();
      try {
        report.recovered = (
          await reactivatePermissionRecords(owner, {
            observed,
            selection: { moduleIds: ["people"] },
          })
        ).reactivated;
      } finally {
        await owner.end();
      }
      report.statesAfterRecovery = await states();
      report.approvedAfterRecovery = Object.fromEntries(
        Object.entries((await flags()) as Record<string, [boolean, boolean | null]>).map(
          ([permission, [approved]]) => [permission, approved],
        ),
      );
      report.decisionsAfterRecovery = await decisions(
        createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) }),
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
        consistent: Object.values(verification.inconsistent).every((count) => count === 0),
        relationshipRecords: (
          await query<{ n: string }>(
            url,
            "SELECT count(*)::text AS n FROM ekklesia_core_security_audit WHERE action LIKE 'grant.relationship.%'",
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
      expect(report.flagsBefore).toEqual({
        "people.notes": [false, true],
        "people.read": [true, null],
      });
      expect(report.decisions).toEqual([true, false]);
      // The authorization limitation of a rollback: the earlier release honours Sam's grant.
      expect(report.oldDecisions).toEqual([true, true]);
      expect(report.oldApiReady).toBe(200);
      // Core's permissions are the same in both releases: none is suspended. The module's are, as
      // by any start without it, and each approved flag stays as it was.
      expect(dormant(report.statesAfterOld)).toEqual([
        "people.notes:dormant",
        "people.read:dormant",
      ]);
      expect(report.flagsAfterOld).toEqual({
        "people.notes": [false, null],
        "people.read": [true, null],
      });
      // The earlier start's changes are all described: the 0023 capture keeps its rules.
      expect(report.unattributedAfterOld).toBe(report.unattributedBefore);
      // Its protection check sees the two capture functions 0023 replaced, whose digests it does
      // not know, so its sealer refuses to seal until this release rolls forward. Its verifier still
      // finds the chain intact, the relationship records included: a record is checked by its hash.
      // Not knowing grant.relationship.create, it reports the two relationship grants as having no
      // record of their creation: a heuristic, never a chain problem.
      expect(report.oldIntegrity).toEqual({
        ok: false,
        problems: [
          "ekklesia_core_security_audit_capture_authorization() digest-changed",
          "ekklesia_core_security_audit_capture_authorization() function-changed",
          "ekklesia_core_security_audit_capture_unattributed() digest-changed",
          "ekklesia_core_security_audit_capture_unattributed() function-changed",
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
      expect(report.oldGrantsWithoutCreation).toBe(2);
      // 0023 adds columns and an index, no object a role needs a privilege on, and no privilege, so
      // its Doctor's exact privilege checks pass.
      expect(report.oldRoleChecks).toEqual([
        ["database.roles", "pass"],
        ["database.privileges", "pass"],
        ["database.owner-rights", "pass"],
      ]);
      expect(report.oldApply).toBe("MIGRATION_UNKNOWN_APPLIED");
      expect(report.historyUnchanged).toBe(true);
      expect(report.rollForward).toEqual({ applied: later });
      expect(dormant(report.statesAfterForward)).toEqual([
        "people.notes:pending_review",
        "people.read:pending_review",
      ]);
      expect(report.recovered).toBe(2);
      expect(dormant(report.statesAfterRecovery)).toEqual([]);
      expect(report.approvedAfterRecovery).toEqual({
        "people.notes": false,
        "people.read": true,
      });
      expect(report.decisionsAfterRecovery).toEqual([true, false]);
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
        relationshipRecords: "2",
        unattributed: report.unattributedBefore,
        unsealed: 0,
      });
    } finally {
      await rm(modules, { force: true, recursive: true });
      await pool.close();
    }
  }, 240_000);
});
