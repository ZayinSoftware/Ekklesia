import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client, type Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { readAccountIdentifierDiagnosis } from "../src/account/identifier-diagnosis.js";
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
 * Migration 0024 (ADR 0100 §8; #273, step 273e) against the release before it: the earlier release's
 * own built code, loaded from `EKKLESIA_EARLIER_CORE_DIST` (its `core/dist`), run against a database
 * this release migrated through 0024. Skipped when the variable is unset, so CI does not need a second
 * build; run it by building the earlier commit (`586380d`) in a worktree and pointing the variable at
 * it (docs/development/security-audit.md, *Upgrade and rollback*).
 */

const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/** A build with migration 0023 and without 0024: the release this migration follows. */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", "0023_relationship_grants.sql")) &&
  !existsSync(path.join(earlier, "..", "drizzle", "0024_account_identifier_alignment.sql"));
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
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-24-no-modules-"));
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

async function attempt(url: string, text: string, values: unknown[]): Promise<string> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query(text, values);
    return "ok";
  } catch (error) {
    return (error as Error).message;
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

const roleChecksWith = async (diagnosis: Loaded, checks: Loaded, url: string) =>
  checks
    .databaseRoleChecks(await diagnosis.readDatabaseRoleDiagnosis(url, {}), {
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

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0024", () => {
  it("runs, can't establish the capture finding, stops sealing on the changed protections, refuses to migrate, and this release rolls forward with nothing lost", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlier24_${process.pid}_${randomBytes(3).toString("hex")}`;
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
    // Legacy Accounts as their releases made them: one the released checks refuse everywhere (before
    // the capture, 0013), one they accept; then 0024, and nothing later.
    await apply("0012_security_audit_capture");
    expect(
      await attempt(
        ownerUrlFor(url),
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('trailing ', 'T', 't@example.test')",
        [],
      ),
    ).toBe("ok");
    await apply("0023_relationship_grants");
    expect(
      await attempt(
        url,
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('a.b@c', 'D', 'd@example.test')",
        [],
      ),
    ).toBe("ok");
    const old = {
      audit: await load("audit/index.js"),
      checks: await load("diagnostics/database-role-checks.js"),
      database: await load("database/index.js"),
      diagnosis: await load("account/identifier-diagnosis.js"),
      events: await load("events/index.js"),
      identity: await load("identity/index.js"),
      identifierChecks: await load("diagnostics/account-identifier-checks.js"),
      migrations: await load("migrations/index.js"),
      roleDiagnosis: await load("database/role-diagnosis.js"),
      sealer: await load("audit/sealer.js"),
      status: await load("account/status.js"),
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
    // 0. The history as the release before 0024 sealed it, on its own database; then this release's
    //    upgrade, which must leave every sealed link exactly as it was.
    {
      const before = createValidatedPostgresPool(url);
      try {
        report.sealedBefore0024 = await seal(before.pool, sealerUrlFor(url), oldSealer);
      } finally {
        await before.close();
      }
    }
    const linksBefore = await links();
    await apply("0024_account_identifier_alignment");
    await assertRestrictedRuntime(url);
    report.linksKept = JSON.stringify(await links()) === JSON.stringify(linksBefore);
    report.linksSealed = linksBefore?.rows;
    const pool = createValidatedPostgresPool(url);
    try {
      // 1. Its own Account creation, through Better Auth: a generated identifier, inside the rule.
      const identity = old.identity.createIdentityDrizzleDatabase(url, {});
      try {
        await old.identity.createBootstrapIdentityCreator(identity.db)({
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
      // A direct insert outside the rule is refused whichever release runs: the database enforces it.
      report.oldDirectInsert = await attempt(
        url,
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('-direct', 'X', 'x@example.test')",
        [],
      );
      // The legacy Accounts' changes are captured by the corrected functions, whoever makes them.
      report.oldLegacyRename = await attempt(
        url,
        "UPDATE ekklesia_core_user SET name = 'Renamed' WHERE id = 'trailing '",
        [],
      );
      {
        const owner = await old.database.createValidatedPostgresClient(ownerUrlFor(url));
        await owner.connect();
        try {
          report.oldDeactivate = await old.status
            .deactivateAccount(owner, { accountId: "a.b@c", actor: { kind: "operator" } })
            .then(
              (r: unknown) => r,
              (e: { code?: string }) => e.code ?? "error",
            );
          report.oldReactivate = await old.status
            .reactivateAccount(owner, { accountId: "a.b@c", actor: { kind: "operator" } })
            .then(
              (r: unknown) => r,
              (e: { code?: string }) => e.code ?? "error",
            );
        } finally {
          await owner.end();
        }
      }

      // 2. Its Doctor: the identifier finding, its protection check, its sealer, its verifier, and
      //    its database-role checks.
      const oldDiagnosis = await old.diagnosis.readAccountIdentifierDiagnosis(pool.pool);
      report.oldCapture = oldDiagnosis.capture;
      report.oldIdentifierCheck = old.identifierChecks
        .accountIdentifierChecks(oldDiagnosis)
        .map((check: { id: string; status: string; summary: string }) => [
          check.id,
          check.status,
          check.summary,
        ]);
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
      report.oldRoleChecks = await roleChecksWith(old.roleDiagnosis, old.checks, url);
      report.oldOwnerRightsDetails = old.checks
        .databaseRoleChecks(await old.roleDiagnosis.readDatabaseRoleDiagnosis(url, {}), {
          migrationCredentialInEnvironment: false,
          modulePrefixes: [],
          sealerCredentialInEnvironment: false,
        })
        .find((check: { id: string }) => check.id === "database.owner-rights")?.details;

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

      // 4. This release rolls forward: nothing to apply, every check passes, every record sealed.
      report.rollForward = (
        await applyModuleMigrations({
          aggregate: current,
          database: createPostgresMigrationDatabase(ownerUrlFor(url)),
          operatorRun: { correlationId: "cli-current-forward" },
          privileges: privilegesFor(url),
        })
      ).applied.map((m) => m.identity);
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
      report.capture = (
        (await readAccountIdentifierDiagnosis(pool.pool)) as { capture: unknown }
      ).capture;
      report.roleChecks = databaseRoleChecks(await readDatabaseRoleDiagnosis(url, {}), {
        migrationCredentialInEnvironment: false,
        modulePrefixes: [],
        sealerCredentialInEnvironment: false,
      })
        .filter((check) => ["database.privileges", "database.owner-rights"].includes(check.id))
        .map((check) => [check.id, check.status]);
    } finally {
      await pool.close();
      if (process.env.EKKLESIA_EARLIER_REPORT !== undefined) {
        await writeFile(process.env.EKKLESIA_EARLIER_REPORT, JSON.stringify(report, null, 2));
      }
    }

    expect(report).toMatchObject({
      // Sealed by the release that wrote it, and kept exactly through the upgrade.
      sealedBefore0024: { status: "sealed" },
      linksKept: true,
      oldCreated: 1,
      oldDirectInsert:
        "ekklesia accounts: a new Account identifier must be a letter or digit, then up to 127 letters, digits, underscores, or hyphens",
      oldLegacyRename: "ok",
      oldDeactivate: { changed: true },
      oldReactivate: { changed: true },
      oldCapture: { state: "not-established" },
      oldApply: "MIGRATION_UNKNOWN_APPLIED",
      historyUnchanged: true,
      rollForward: [],
      integrity: { ok: true, problems: [] },
      verification: { failed: false, findings: 0, unsealed: 0 },
      capture: { state: "not-applicable" },
      roleChecks: [
        ["database.privileges", "pass"],
        ["database.owner-rights", "pass"],
      ],
    });
    expect(report.oldIntegrity).toEqual({
      ok: false,
      problems: [
        "ekklesia_core_event_capture_account_status() digest-changed",
        "ekklesia_core_event_capture_account_status() function-changed",
        "ekklesia_core_event_capture_user() digest-changed",
        "ekklesia_core_event_capture_user() function-changed",
        "ekklesia_core_user_identifier_creation_rule trigger-unexpected",
      ],
    });
    // Its sealer stops on the changed protections until this release rolls forward.
    expect(report.oldSeal).toMatchObject({ status: "integrity-failed" });
    expect(report.currentSeal).toMatchObject({ status: "sealed" });
    // Its Doctor can't vouch for the creation rule, a Core trigger it doesn't know, nor establish the
    // capture finding; its privilege check passes.
    expect(report.oldRoleChecks).toEqual([
      ["database.roles", "pass"],
      ["database.privileges", "pass"],
      ["database.owner-rights", "failure"],
    ]);
    expect(report.oldIdentifierCheck).toEqual([
      ["postgresql.encoding", "pass", "Database encoding UTF-8"],
      ["accounts.identifiers", "warning", "2 Account identifier warnings"],
    ]);
    expect(report.oldVerificationFindings).toBe(0);
    expect(report.linksSealed).toBeGreaterThan(0);
  }, 600_000);
});
