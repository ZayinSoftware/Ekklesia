import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import { securityAuditVerificationFailed } from "../src/cli/audit-report.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { readDatabaseRoleDiagnosis } from "../src/database/role-diagnosis.js";
import { databaseRoleChecks } from "../src/diagnostics/database-role-checks.js";
import { claimSnapshotReader } from "../src/events/index.js";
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
 * Migration 0025 (ADR 0102 §9; Stage 2.5a S4a) against the release before it: the earlier release's
 * own built code, loaded from `EKKLESIA_EARLIER_CORE_DIST` (its `core/dist`), run against a database
 * this release migrated through 0025 and on which the owner has set a name, a logo, and the sidebar.
 * Skipped when the variable is unset, so CI does not need a second build; run it by building the
 * earlier commit (`c144ed6`) in a worktree and pointing the variable at it
 * (docs/development/testing.md, *Historical compatibility*).
 *
 * 0025 is additive: two new tables, each with one row, no function, no trigger, and nothing the
 * earlier release reads. So the earlier release runs, creates Accounts, seals, and verifies the
 * records this release wrote about the change; its Doctor reports the new tables' privileges, which
 * its manifest does not know; its own migrations:apply refuses a history with a migration it does not
 * know; and this release rolls forward with nothing to apply and nothing lost.
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/** A build with migration 0024 and without 0025: the release this migration follows. */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0024_account_identifier_alignment.sql")) &&
  !existsSync(path.join(earlier, "..", "drizzle", "0025_installation_identity_branding.sql"));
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
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-25-no-modules-"));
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

/** One sealing pass with the given release's sealer; its outcome, or the code it stopped with. */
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

const roleChecksWith = (checks: Loaded, found: unknown) =>
  checks
    .databaseRoleChecks(found, {
      migrationCredentialInEnvironment: false,
      modulePrefixes: [],
      sealerCredentialInEnvironment: false,
    })
    .map((check: { id: string; status: string }) => [check.id, check.status]);

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0025", () => {
  it("runs, seals and verifies this release's records, reports the new tables, refuses to migrate, and this release rolls forward with nothing lost", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlier25_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const url = (await createRestrictedDatabase(name)).runtimeUrl;
    const current = await migrationsFor(path.join(here, "..", "drizzle"), discoverAllMigrations);
    const index = (tag: string) =>
      current.migrations.findIndex(
        (m: { readonly moduleId: string; readonly tag: string }) =>
          m.moduleId === "core" && m.tag === tag,
      ) + 1;
    const apply = (through: string) =>
      applyModuleMigrations({
        aggregate: { ...current, migrations: current.migrations.slice(0, index(through)) },
        database: createPostgresMigrationDatabase(ownerUrlFor(url)),
        operatorRun: { correlationId: `cli-current-${through.slice(0, 4)}` },
        privileges: privilegesFor(url),
      });
    await apply("0024_account_identifier_alignment");
    const old = {
      audit: await load("audit/index.js"),
      checks: await load("diagnostics/database-role-checks.js"),
      database: await load("database/index.js"),
      events: await load("events/index.js"),
      identity: await load("identity/index.js"),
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
    const links = async () =>
      (
        await query<{ rows: number; digest: string }>(
          ownerUrlFor(url),
          `SELECT count(*)::int AS rows,
                  md5(coalesce(string_agg(row_to_json(l)::text, E'\\n' ORDER BY row_to_json(l)::text COLLATE "C"), '')) AS digest
             FROM ekklesia_core_security_audit_link AS l`,
        )
      )[0];
    // 0. The history as the release before 0025 sealed it; then this release's upgrade, which must
    //    leave every sealed link exactly as it was.
    {
      const before = createValidatedPostgresPool(url);
      try {
        report.sealedBefore0025 = await seal(before.pool, sealerUrlFor(url), oldSealer);
      } finally {
        await before.close();
      }
    }
    const linksBefore = await links();
    report.applied = (await apply("0025_installation_identity_branding")).applied.map(
      (m) => m.identity,
    );
    await assertRestrictedRuntime(url);
    report.linksKept = JSON.stringify(await links()) === JSON.stringify(linksBefore);

    const pool = createValidatedPostgresPool(url);
    try {
      // 1. This release's owner sets the church's identity: three changes, three records.
      const store = createInstallationStore(createInstallationDrizzleView(pool.pool));
      const actor = { id: "user-owner", kind: "account" } as const;
      await store.setName({ actor, expectedRevision: 0, name: "Grace Fellowship" });
      await store.setLogo({
        actor,
        bytes: await readFile(path.join(here, "fixtures", "installation-logo", "rgba.png")),
        expectedRevision: 0,
        mediaType: "image/png",
      });
      await store.setSidebar({ actor, expectedRevision: 0, sidebar: "both" });
      const presentationBefore = await store.readPresentation();

      // 2. The earlier release creates an Account through Better Auth; it reads nothing 0025 added.
      const identity = old.identity.createIdentityDrizzleDatabase(url, {});
      try {
        await old.identity.createBootstrapIdentityCreator(identity.db, {
          churchName: { state: "not-configured" },
          domains: { state: "not-configured" },
        })({
          email: "earlier@example.test",
          name: "Earlier",
          password: `pw-${randomBytes(12).toString("hex")}`,
        });
      } finally {
        await identity.close();
      }
      report.oldCreated = (
        await query<{ n: number }>(
          url,
          "SELECT count(*)::int AS n FROM ekklesia_core_user WHERE email = 'earlier@example.test'",
        )
      )[0]?.n;

      // 3. Its Doctor: its protection check, its sealer, its verifier, and its database-role checks.
      const oldIntegrity = await old.audit.checkSecurityAuditIntegrity(pool.pool);
      report.oldIntegrity = {
        ok: oldIntegrity.ok,
        problems: (oldIntegrity.problems as Record<string, string>[])
          .map((p) => `${p.function ?? p.trigger ?? p.table ?? ""} ${p.kind}`)
          .sort(),
      };
      report.oldSeal = await seal(pool.pool, sealerUrlFor(url), oldSealer);
      const oldVerification = await old.audit.verifySecurityAudit(pool.pool);
      report.oldVerificationFindings = oldVerification.findings.length;
      const oldDiagnosis = await old.roleDiagnosis.readDatabaseRoleDiagnosis(url, {});
      report.oldRoleChecks = roleChecksWith(old.checks, oldDiagnosis);
      report.oldRoleCheckDetails = old.checks
        .databaseRoleChecks(oldDiagnosis, {
          migrationCredentialInEnvironment: false,
          modulePrefixes: [],
          sealerCredentialInEnvironment: false,
        })
        .filter((check: { status: string }) => check.status !== "pass")
        .map((check: { id: string; details?: unknown }) => [check.id, check.details]);

      // 4. Its migrations:apply.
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

      // 5. This release rolls forward through 0025: nothing to apply, every check passes, every
      //    record sealed, and the church's identity exactly as it was set. Later migrations (0026,
      //    Dashboard mail's audit index) are not what this test measures.
      report.rollForward = (
        await applyModuleMigrations({
          aggregate: {
            ...current,
            migrations: current.migrations.slice(0, index("0025_installation_identity_branding")),
          },
          database: createPostgresMigrationDatabase(ownerUrlFor(url)),
          operatorRun: { correlationId: "cli-current-forward" },
          privileges: privilegesFor(url),
        })
      ).applied.map((m) => m.identity);
      report.presentationKept =
        JSON.stringify(await store.readPresentation()) === JSON.stringify(presentationBefore);
      report.presentation = presentationBefore;
      const integrity = await checkSecurityAuditIntegrity(pool.pool);
      report.integrity = { ok: integrity.ok, problems: integrity.problems };
      report.currentSeal = await seal(pool.pool, sealerUrlFor(url), {
        claim: claimSnapshotReader,
        clientFor: (target: string) => createValidatedPostgresClient(target),
        identity: SECURITY_AUDIT_SEALER_IDENTITY,
        key: SECURITY_AUDIT_SEALER_LOCK_KEY,
        resolve: resolveSecurityAuditStore,
        sealSecurityAudit,
      });
      const verification = await verifySecurityAudit(pool.pool);
      report.verification = {
        failed: securityAuditVerificationFailed(verification),
        findings: verification.findings.length,
        unsealed: verification.unsealed.count,
      };
      report.roleChecks = databaseRoleChecks(await readDatabaseRoleDiagnosis(url, {}), {
        migrationCredentialInEnvironment: false,
        modulePrefixes: [],
        sealerCredentialInEnvironment: false,
      }).map((check) => [check.id, check.status]);
    } finally {
      await pool.close();
      if (process.env.EKKLESIA_EARLIER_REPORT !== undefined) {
        await writeFile(process.env.EKKLESIA_EARLIER_REPORT, JSON.stringify(report, null, 2));
      }
    }

    expect(report).toMatchObject({
      sealedBefore0025: { status: "sealed" },
      applied: ["core:0025_installation_identity_branding"],
      linksKept: true,
      oldCreated: 1,
      oldIntegrity: { ok: true, problems: [] },
      oldSeal: { status: "sealed" },
      oldVerificationFindings: 0,
      oldApply: "MIGRATION_UNKNOWN_APPLIED",
      historyUnchanged: true,
      rollForward: [],
      presentationKept: true,
      presentation: { name: "Grace Fellowship", sidebar: "both" },
      integrity: { ok: true, problems: [] },
      verification: { failed: false, findings: 0, unsealed: 0 },
    });
    // Its Doctor doesn't know the two new tables, so it can't vouch for their privileges or their
    // owner; this release's can. Everything else it checks passes.
    expect(report.oldRoleChecks).toEqual([
      ["database.roles", "pass"],
      ["database.privileges", "failure"],
      ["database.owner-rights", "failure"],
    ]);
    // Each finding names one of the two new tables, then says what to do.
    for (const [, details] of report.oldRoleCheckDetails as [string, string[]][]) {
      expect(details.slice(0, -1).length).toBeGreaterThan(0);
      for (const line of details.slice(0, -1)) {
        expect(line).toMatch(/ekklesia_core_installation_(identity|branding)\b/u);
      }
    }
    expect(report.roleChecks).toEqual([
      ["database.roles", "pass"],
      ["database.privileges", "pass"],
      ["database.owner-rights", "pass"],
    ]);
  }, 600_000);
});
