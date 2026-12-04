import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEkklesiaUserId } from "@ekklesia/contracts";
import { Client, type Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { checkSecurityAuditIntegrity, verifySecurityAudit } from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import { deactivateAccount } from "../src/account/index.js";
import {
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
} from "../src/identity/index.js";
import { createAccountStatusLookup } from "../src/events/account-status.js";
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

/** The password policy's installation context (ADR 0101 §10), stated explicitly: none configured. */
const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

/**
 * Migration 0017 against the release before it (review of PR #238, item 5): the earlier release's
 * own built code, loaded from \`EKKLESIA_EARLIER_CORE_DIST\` (its \`core/dist\`), run against a
 * database migrated by this release. Skipped when the variable is unset, so CI does not need a
 * second build; run it by building the earlier commit in a worktree and pointing the variable at it
 * (docs/development/security-audit.md, *Upgrade and rollback*).
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/**
 * The earlier build this test is about: a release with migration 0018 and without 0019. `EKKLESIA_EARLIER_CORE_DIST` names one build, so
 * each earlier-release test runs only against the build it was written for, judged by that build's
 * own migrations, and is skipped for any other.
 */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0018_roles_permission_records.sql")) &&
  !existsSync(path.join(earlier, "..", "drizzle", "0019_account_status.sql"));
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

const password = "correct horse battery staple";

async function signIn(origin: string, email: string): Promise<Response> {
  return fetch(`${origin}/api/auth/sign-in/email`, {
    body: JSON.stringify({ email, password }),
    headers: { "content-type": "application/json", origin },
    method: "POST",
    redirect: "manual",
  });
}

async function freePort(): Promise<number> {
  const { createServer } = await import("node:net");
  const probe = createServer();
  const port = await new Promise<number>((resolve) =>
    probe.listen(0, "127.0.0.1", () => resolve((probe.address() as { port: number }).port)),
  );
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0019", () => {
  it("cannot sign a deactivated Account in, refuses to migrate, and this release rolls forward with nothing lost", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlier19_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const database = await createRestrictedDatabase(name);
    const url = database.runtimeUrl;
    const current = await migrationsFor(path.join(here, "..", "drizzle"), discoverAllMigrations);
    // The database as the release that added 0019 left it. Later releases' migrations are applied by
    // the roll-forward below, so they never reach what the earlier release is checked against.
    const through =
      current.migrations.findIndex(
        (migration: { readonly moduleId: string; readonly tag: string }) =>
          migration.moduleId === "core" && migration.tag === "0019_account_status",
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

    // Two verified Accounts; this release deactivates one of them.
    const identity = createIdentityDrizzleDatabase(url, {});
    const create = createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT);
    await create({ email: "stayer@example.test", name: "Stayer", password });
    await create({ email: "leaver@example.test", name: "Leaver", password });
    await identity.close();
    await query(url, "UPDATE ekklesia_core_user SET email_verified = true");
    const [leaver] = await query<{ id: string }>(
      url,
      "SELECT id FROM ekklesia_core_user WHERE email = 'leaver@example.test'",
    );
    const leaverId = leaver?.id ?? "";
    const owner = new Client({ connectionString: ownerUrlFor(url) });
    await owner.connect();
    try {
      await deactivateAccount(owner, { accountId: leaverId, actor: { kind: "operator" } });
    } finally {
      await owner.end();
    }

    const old = {
      audit: await load("audit/index.js"),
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
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-19-modules-"));
    const pool = createValidatedPostgresPool(url);
    const startOldApi = async () => {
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
      return { api, origin };
    };
    try {
      const sessionsOf = async (id: string) =>
        Number(
          (
            await query<{ n: string }>(
              url,
              "SELECT count(*)::text AS n FROM ekklesia_core_session WHERE user_id = $1",
              [id],
            )
          )[0]?.n,
        );

      // 1. The earlier API, which has no status check and no session hook.
      {
        const { api, origin } = await startOldApi();
        try {
          report.oldApiReady = (await fetch(`${origin}/api/v1/health/ready`)).status;
          report.oldActiveSignIn = (await signIn(origin, "stayer@example.test")).status;
          const refused = await signIn(origin, "leaver@example.test");
          report.oldDeactivatedSignIn = refused.status;
          report.oldDeactivatedCookie = refused.headers.get("set-cookie") !== null;
          report.leaverSessions = await sessionsOf(leaverId);
        } finally {
          await api.shutdown();
        }
      }
      // Its status lookup predates deactivated: it reports what it knows.
      report.oldLookup = (
        await (
          await load("events/account-status.js")
        )
          .createAccountStatusLookup(pool.pool)
          .status([leaverId])
      ).map((result: { status: string }) => result.status);

      // 2. Its protection check, sealer, and database-role checks.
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

      // 4. Its provisioning (unsupported against a migrated database, deploy/README.md).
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
      report.statusSelectAfterOldProvisioning = (
        await query<{ granted: boolean }>(
          url,
          "SELECT has_table_privilege(current_user, 'ekklesia_core_account_status', 'SELECT') AS granted",
        )
      )[0]?.granted;
      // The session refusal is a definer: the earlier API's sign-ins still work, and the
      // deactivated Account is still refused.
      {
        const { api, origin } = await startOldApi();
        try {
          report.afterProvisioningActiveSignIn = (
            await signIn(origin, "stayer@example.test")
          ).status;
          report.afterProvisioningDeactivatedSignIn = (
            await signIn(origin, "leaver@example.test")
          ).status;
        } finally {
          await api.shutdown();
        }
      }
      report.leaverSessionsAfter = await sessionsOf(leaverId);

      // 5. Roll forward.
      const rolledForward = await applyModuleMigrations({
        aggregate: current,
        database: createPostgresMigrationDatabase(ownerUrlFor(url)),
        operatorRun: { correlationId: "cli-current-2" },
        privileges: privilegesFor(url),
      });
      report.rollForward = { applied: rolledForward.appliedCount };
      report.statusAfterRollForward = (
        await createAccountStatusLookup(pool.pool).status([parseEkklesiaUserId(leaverId)])
      ).map((result) => result.status);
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

      // The earlier API runs, signs active Accounts in, and cannot sign the deactivated one in:
      // the database refuses its session, so it fails as an error rather than a clean 403.
      expect(report.oldApiReady).toBe(200);
      expect(report.oldActiveSignIn).toBe(200);
      expect(report.oldDeactivatedSignIn).toBeGreaterThanOrEqual(400);
      expect(report.oldDeactivatedCookie).toBe(false);
      expect(report.leaverSessions).toBe(0);
      expect(report.oldLookup).toEqual(["active"]);
      // Its protection check sees the session table's new trigger, which it does not know, so its
      // sealer refuses to seal until this release rolls forward: records are written, not sealed.
      expect(report.oldIntegrity).toEqual({
        ok: false,
        problems: [
          {
            kind: "trigger-unexpected",
            table: "ekklesia_core_session",
            trigger: "ekklesia_core_session_refuse_deactivated",
          },
        ],
      });
      expect(report.oldSeal).toMatchObject({ status: "integrity-failed" });
      // Its Doctor fails the exact privilege checks, naming 0019's objects.
      expect(report.oldRoleChecks).toEqual([
        ["database.roles", "pass"],
        ["database.privileges", "failure"],
        ["database.owner-rights", "failure"],
      ]);
      expect(report.oldApply).toBe("MIGRATION_UNKNOWN_APPLIED");
      expect(report.historyUnchanged).toBe(true);
      expect(report.statusSelectAfterOldProvisioning).toBe(false);
      expect(report.afterProvisioningActiveSignIn).toBe(200);
      expect(report.afterProvisioningDeactivatedSignIn).toBeGreaterThanOrEqual(400);
      expect(report.leaverSessionsAfter).toBe(0);
      // Rolling forward restores every grant and every protection check.
      expect(report.rollForward).toEqual({ applied: later });
      expect(report.statusAfterRollForward).toEqual(["deactivated"]);
      expect(report.integrity).toEqual({ ok: true, problems: [] });
      expect(report.currentSeal).toMatchObject({ status: "sealed" });
      expect((report.roleChecks as [string, string][]).map(([, status]) => status)).toEqual([
        "pass",
        "pass",
        "pass",
      ]);
      expect(report.verification).toMatchObject({
        counts: { altered: 0, missing: 0, "removed-or-reordered": 0, rewritten: 0, truncated: 0 },
        unsealed: 0,
      });
    } finally {
      await rm(modules, { force: true, recursive: true });
      await pool.close();
    }
  }, 240_000);
});
