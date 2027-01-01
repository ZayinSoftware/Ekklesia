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
import { securityAuditVerificationFailed } from "../src/cli/audit-report.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { readDatabaseRoleDiagnosis } from "../src/database/role-diagnosis.js";
import {
  createDeviceDrizzleView,
  createDeviceStore,
  createRoomStore,
} from "../src/devices/index.js";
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
 * Migration 0032 (ADR 0138 §2, §3, §12) against the release before it: the earlier release's own built
 * code, loaded from `EKKLESIA_EARLIER_CORE_DIST` (its `core/dist`), run against a database this release
 * migrated through 0032. Skipped when the variable is unset, so CI does not need a second build; run it
 * by building the earlier commit (`3ff57ef`) in a worktree and pointing the variable at it
 * (docs/development/testing.md, *Historical compatibility*).
 *
 * The earlier release knows no rooms and no name keys. It lists, pairs, and revokes screens as before; a
 * screen it pairs holds no key, and where it took a name another has, this release asks for a new one.
 * Its audit check reports the replaced capture function, so its sealer waits, and this release seals
 * everything once it runs again.
 */

const MIGRATION = "0032_rooms_and_device_names";
const BEFORE = "0031_session_client_reduced";
const earlier = process.env.EKKLESIA_EARLIER_CORE_DIST;
/** A build with the migration before this one and without this one. */
const earlierFits =
  earlier !== undefined &&
  existsSync(path.join(earlier, "..", "drizzle", `${BEFORE}.sql`)) &&
  !existsSync(path.join(earlier, "..", "drizzle", `${MIGRATION}.sql`));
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
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-earlier-devices-no-modules-"));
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

describe.skipIf(!earlierFits)("the earlier release against a database migrated to 0032", () => {
  it("pairs, lists, and revokes screens, stops sealing, refuses to migrate, and this release rolls forward with every screen as it was", async () => {
    const report: Record<string, unknown> = {};
    const name = `ekk_earlierdev_${process.pid}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const url = (await createRestrictedDatabase(name)).runtimeUrl;
    const current = await migrationsFor(path.join(here, "..", "drizzle"), discoverAllMigrations);
    const through = (tag: string) => ({
      ...current,
      migrations: current.migrations.slice(
        0,
        current.migrations.findIndex(
          (m: { readonly moduleId: string; readonly tag: string }) =>
            m.moduleId === "core" && m.tag === tag,
        ) + 1,
      ),
    });
    const apply = async (tag: string) =>
      (
        await applyModuleMigrations({
          aggregate: through(tag),
          database: createPostgresMigrationDatabase(ownerUrlFor(url)),
          operatorRun: { correlationId: `cli-current-${tag.slice(0, 4)}` },
          privileges: privilegesFor(url),
        })
      ).applied.map((m) => m.identity);
    await apply(BEFORE);
    const old = {
      audit: await load("audit/index.js"),
      checks: await load("diagnostics/database-role-checks.js"),
      database: await load("database/index.js"),
      devices: await load("devices/index.js"),
      events: await load("events/index.js"),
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
    const administrator = parseEkklesiaUserId("user-administrator");
    await query(
      url,
      "INSERT INTO ekklesia_core_user (id, name, email, email_verified) VALUES ($1, 'Ada', 'ada@example.test', true)",
      [administrator],
    );
    const pool = createValidatedPostgresPool(url);
    const oldDevices = old.devices.createDeviceStore(
      old.devices.createDeviceDrizzleView(pool.pool),
    );
    const view = createDeviceDrizzleView(pool.pool);
    const devices = createDeviceStore(view);
    const rooms = createRoomStore(view);
    /** A screen the earlier release pairs, start to finish; its device id. */
    const oldPairs = async (deviceName: string): Promise<string> => {
      const now = new Date();
      const asked = await oldDevices.createPairingRequest({ now });
      await oldDevices.approvePairingRequest({
        approvedBy: administrator,
        code: asked.code,
        deviceName,
        now,
      });
      return (await oldDevices.claimPairingRequest({ claimSecret: asked.claimSecret, now })).paired
        .deviceId;
    };
    const links = async () =>
      JSON.stringify(
        await query(
          ownerUrlFor(url),
          `SELECT count(*)::int AS rows,
                  md5(coalesce(string_agg(row_to_json(l)::text, E'\\n' ORDER BY row_to_json(l)::text COLLATE "C"), '')) AS digest
             FROM ekklesia_core_security_audit_link AS l`,
        ),
      );
    const credentials = async (ids: readonly string[]) =>
      JSON.stringify(
        await query(
          ownerUrlFor(url),
          "SELECT id, credential_hash, created_at, last_seen_at FROM ekklesia_core_device WHERE id = ANY ($1) ORDER BY id",
          [ids],
        ),
      );
    try {
      // 0. Two screens the earlier release paired under one name, and the history as it sealed it.
      const foyer = await oldPairs("Foyer TV");
      const twin = await oldPairs("foyer  tv");
      report.sealedBefore = await seal(pool.pool, sealerUrlFor(url), oldSealer);
      const linksBefore = await links();
      const credentialsBefore = await credentials([foyer, twin]);
      report.applied = await apply(MIGRATION);
      await assertRestrictedRuntime(url);
      report.linksKept = (await links()) === linksBefore;
      report.credentialsKept = (await credentials([foyer, twin])) === credentialsBefore;

      // 1. This release: a room, one screen in it, and the twin given a name of its own.
      const by = { changedBy: administrator };
      const room = await rooms.createRoom({ ...by, name: "Foyer", now: new Date() });
      await devices.moveDevice({ ...by, deviceId: foyer as never, roomId: room.id });
      await devices.renameDevice({
        ...by,
        deviceId: twin as never,
        name: "Hall TV",
        now: new Date(),
      });

      // 2. The earlier release, run again: it lists them under the names they have now, pairs another
      //    under a name in use, and revokes one that is in a room.
      report.oldList = ((await oldDevices.listDevices()) as { name: string }[])
        .map((device) => device.name)
        .sort();
      const added = await oldPairs("Hall TV");
      await oldDevices.revokeDevice({
        deviceId: foyer,
        now: new Date(),
        revokedBy: administrator,
      });

      // 3. Its Doctor: its protection check, its sealer, its verifier, and its database-role checks.
      const oldIntegrity = await old.audit.checkSecurityAuditIntegrity(pool.pool);
      report.oldProblems = (oldIntegrity.problems as Record<string, string>[])
        .map((p) => `${p.function ?? p.trigger ?? p.table ?? ""} ${p.kind}`)
        .sort();
      report.oldSeal = await seal(pool.pool, sealerUrlFor(url), oldSealer);
      report.oldVerificationFindings = (
        await old.audit.verifySecurityAudit(pool.pool)
      ).findings.length;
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

      // 4. This release rolls forward: nothing to apply, the screen the earlier release paired asks
      //    for a name of its own, and every change either release made is described and sealed.
      report.rollForward = await apply(MIGRATION);
      const listed = await devices.listDevices();
      report.listed = [foyer, twin, added].map((id) => {
        const device = listed.find((candidate) => candidate.id === id);
        return {
          name: device?.name,
          needsNewName: device?.needsNewName,
          revoked: device?.revokedAt !== undefined,
          room: device?.roomId === room.id,
        };
      });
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
      report.unattributedDevices = (
        await query<{ n: number }>(
          url,
          `SELECT count(*)::int AS n FROM ekklesia_core_security_audit
            WHERE action = 'database.change.unattributed'
              AND metadata->>'table' IN ('ekklesia_core_device', 'ekklesia_core_room')`,
        )
      )[0]?.n;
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
      sealedBefore: { status: "sealed" },
      applied: [`core:${MIGRATION}`],
      linksKept: true,
      credentialsKept: true,
      oldList: ["Foyer TV", "Hall TV"],
      oldProblems: [
        "ekklesia_core_security_audit_capture_platform() digest-changed",
        "ekklesia_core_security_audit_capture_platform() function-changed",
      ],
      oldSeal: { status: "integrity-failed" },
      oldVerificationFindings: 0,
      oldApply: "MIGRATION_UNKNOWN_APPLIED",
      rollForward: [],
      listed: [
        { name: "Foyer TV", needsNewName: false, revoked: true, room: true },
        { name: "Hall TV", needsNewName: false, revoked: false, room: false },
        { name: "Hall TV", needsNewName: true, revoked: false, room: false },
      ],
      integrity: { ok: true, problems: [] },
      verification: { failed: false, findings: 0, unsealed: 0 },
      unattributedDevices: 0,
      roleChecks: [
        ["database.roles", "pass"],
        ["database.modules", "pass"],
        ["database.privileges", "pass"],
        ["database.owner-rights", "pass"],
      ],
    });
    // Its Doctor doesn't know the rooms table, so it can't vouch for its privileges or its owner.
    expect(report.oldRoleChecks).toEqual([
      ["database.roles", "pass"],
      ["database.modules", "pass"],
      ["database.privileges", "failure"],
      ["database.owner-rights", "failure"],
    ]);
    for (const [, details] of report.oldRoleCheckDetails as [string, string[]][]) {
      expect(details.slice(0, -1).length).toBeGreaterThan(0);
      for (const line of details.slice(0, -1)) {
        expect(line).toMatch(/ekklesia_core_room\b/u);
      }
    }
  }, 600_000);
});
