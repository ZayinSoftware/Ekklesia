import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parsePermissionId } from "@ekklesia/contracts";
import { Client, Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { verifySecurityAudit } from "../src/audit/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import { createDeviceDrizzleView, createDeviceStore } from "../src/devices/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  createModuleConfigurationStore,
  createModuleConfigurationView,
  createModuleInventoryView,
  createModuleLifecycleStore,
  createModuleLifecycleView,
  type ObservedModule,
  reconcileModuleInventory,
  startModuleInventoryReconciliation,
} from "../src/modules/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * ADR 0080 slice 7 and ADR 0086 against real PostgreSQL, as the runtime role: the device and module
 * tables' capture triggers, the module inventory's reconciliation, and the pairing purge. Plain SQL
 * stands for an operator or a tool editing rows; the stores stand for Core.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const trackedDatabases = new Set<string>();
let databaseCounter = 0;
const hash = (seed: string) => seed.repeat(64).slice(0, 64);

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function rows<Row extends QueryResultRow>(
  client: Client | Pool,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

async function applyCoreMigrations(url: string, upTo = Number.MAX_SAFE_INTEGER): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-capture-17-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    await applyModuleMigrations({
      aggregate: { ...aggregate, migrations: aggregate.migrations.slice(0, upTo) },
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

afterAll(async () => {
  for (const name of [...trackedDatabases]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

interface Installation {
  readonly pool: Pool;
  /** The runtime role's URL, for a pool of another API instance. */
  readonly url: string;
  /** The runtime role, as the API is. */
  readonly admin: Client;
  /** The owner role: TRUNCATE. */
  readonly owner: Client;
  close(): Promise<void>;
}

/** `before0017` runs as the runtime role on a database migrated through 0016, standing for what an
 * earlier release wrote before migration 0017 existed. */
async function installation(
  label: string,
  before0017?: (runtime: Client) => Promise<void>,
): Promise<Installation> {
  databaseCounter += 1;
  const name = `ekk_cap17_${process.pid}_${databaseCounter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const restricted = await createRestrictedDatabase(name);
  const url = restricted.runtimeUrl;
  if (before0017 !== undefined) {
    await applyCoreMigrations(url, 17);
    const runtime = await connect(url);
    try {
      await before0017(runtime);
    } finally {
      await runtime.end().catch(() => undefined);
    }
  }
  await applyCoreMigrations(url);
  await assertRestrictedRuntime(url);
  const { pool, close } = createValidatedPostgresPool(url);
  const admin = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  return {
    admin,
    close: async () => {
      await admin.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
    owner,
    pool,
    url,
  };
}

interface Unattributed {
  readonly table: string;
  readonly operation: string;
  readonly key?: string;
}

async function unattributed(audit: Installation): Promise<Unattributed[]> {
  return (
    await rows<{ metadata: Unattributed }>(
      audit.admin,
      `SELECT metadata FROM ekklesia_core_security_audit
        WHERE action = 'database.change.unattributed' ORDER BY position`,
    )
  ).map((row) => row.metadata);
}

async function actionsSince(audit: Installation, after: number): Promise<string[]> {
  return (
    await rows<{ action: string }>(
      audit.admin,
      "SELECT action FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position",
      [after],
    )
  ).map((row) => row.action);
}

async function head(audit: Installation): Promise<number> {
  const [row] = await rows<{ head: string | null }>(
    audit.admin,
    "SELECT max(position)::text AS head FROM ekklesia_core_security_audit",
  );
  return Number(row?.head ?? "0");
}

describe.sequential("the device and module tables' capture (ADR 0080 §5, ADR 0086 §4)", () => {
  it("records any change no service describes, by table, operation, and key, never a value", async () => {
    const audit = await installation("sql");
    try {
      const [device] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_device (name, credential_hash) VALUES ('Hall', $1) RETURNING id::text`,
        [hash("a")],
      );
      const deviceId = device?.id ?? "";
      const [permission] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_device_permission (device_id, permission_id)
           VALUES ($1, 'signage.display.view') RETURNING id::text`,
        [deviceId],
      );
      const [request] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_device_pairing_request (code, claim_secret_hash, expires_at)
           VALUES ('123456', $1, now() + interval '5 minutes') RETURNING id::text`,
        [hash("b")],
      );
      await audit.admin.query(
        "INSERT INTO ekklesia_core_module_state (module_id, enabled) VALUES ('signage', true)",
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_module_configuration (module_id, key, value)
           VALUES ('signage', 'channel', 'secret-looking-value')`,
      );
      await audit.admin.query(
        "INSERT INTO ekklesia_core_module_inventory (module_id, version) VALUES ('signage', '1.0.0')",
      );
      await audit.admin.query("UPDATE ekklesia_core_device SET name = 'Hall TV' WHERE id = $1", [
        deviceId,
      ]);
      await audit.admin.query("DELETE FROM ekklesia_core_device_pairing_request WHERE id = $1", [
        request?.id,
      ]);
      const before = (await unattributed(audit)).length;
      // Operational writes Core makes record nothing: a display's last-seen time, an updated_at.
      await audit.admin.query(
        "UPDATE ekklesia_core_device SET last_seen_at = now() WHERE id = $1",
        [deviceId],
      );
      await audit.admin.query(
        "UPDATE ekklesia_core_module_state SET updated_at = now() WHERE module_id = 'signage'",
      );
      expect((await unattributed(audit)).length).toBe(before);
      // A TRUNCATE has no key (the runtime role holds no TRUNCATE, so the owner stands for a tool).
      await audit.owner.query("TRUNCATE ekklesia_core_module_inventory");

      expect(await unattributed(audit)).toEqual([
        { key: deviceId, operation: "insert", table: "ekklesia_core_device" },
        { key: permission?.id, operation: "insert", table: "ekklesia_core_device_permission" },
        { key: request?.id, operation: "insert", table: "ekklesia_core_device_pairing_request" },
        { key: "signage", operation: "insert", table: "ekklesia_core_module_state" },
        {
          key: "signage:channel",
          operation: "insert",
          table: "ekklesia_core_module_configuration",
        },
        { key: "signage", operation: "insert", table: "ekklesia_core_module_inventory" },
        { key: deviceId, operation: "update", table: "ekklesia_core_device" },
        { key: request?.id, operation: "delete", table: "ekklesia_core_device_pairing_request" },
        { operation: "truncate", table: "ekklesia_core_module_inventory" },
      ]);
      const everything = JSON.stringify(
        await rows(audit.admin, "SELECT * FROM ekklesia_core_security_audit"),
      );
      expect(everything).not.toContain("secret-looking-value");
      expect(everything).not.toContain("Hall TV");

      // The consistency check names state with no record of its creation (ADR 0080 §6).
      const verification = await verifySecurityAudit(audit.pool);
      expect(verification.inconsistent).toMatchObject({
        devicesWithoutPairing: 1,
        modulesWithoutDecision: 1,
      });
    } finally {
      await audit.close();
    }
  });

  it("leaves every change a store makes to its service record: exactly one record each, none unattributed", async () => {
    const audit = await installation("services");
    try {
      const devices = createDeviceStore(createDeviceDrizzleView(audit.pool));
      const lifecycle = createModuleLifecycleStore(createModuleLifecycleView(audit.pool));
      const configuration = createModuleConfigurationStore(
        createModuleConfigurationView(audit.pool),
      );
      const inventory = createModuleInventoryView(audit.pool);
      const start = await head(audit);
      const [owner] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified)
           VALUES ('u_owner', 'Owner', 'owner@example.test', true) RETURNING id`,
      );
      const ownerId = owner?.id as never;
      const afterUser = await head(audit);
      const permissionId = parsePermissionId("signage.display.view");
      const now = new Date();
      const created = await devices.createPairingRequest({
        display: { moduleId: "signage", permissionId },
        now,
      });
      const { code } = created;
      await devices.approvePairingRequest({ approvedBy: ownerId, code, deviceName: "Hall", now });
      const claimed = await devices.claimPairingRequest({
        claimSecret: created.claimSecret,
        now,
      });
      const deviceId = claimed.paired?.deviceId ?? ("" as never);
      // Replaying the claim changes nothing and records nothing.
      await devices.claimPairingRequest({ claimSecret: created.claimSecret, now });
      await devices.setDisplayTarget({
        changedBy: ownerId,
        deviceId,
        now,
        permissionId: parsePermissionId("calendar.display.view"),
      });
      await devices.revokeDevice({ deviceId, now, revokedBy: ownerId });
      const operator = { kind: "operator" } as const;
      await lifecycle.setEnabled({ actor: operator, enabled: false, moduleId: "signage" });
      await lifecycle.setEnabled({ actor: operator, enabled: false, moduleId: "signage" });
      await configuration.replace({
        actor: operator,
        moduleId: "signage",
        values: [
          { key: "channel", value: "main" },
          { key: "mode", value: "a" },
        ],
      });
      // Unchanged: no write, no record. Then one changed, one cleared, one kept.
      await configuration.replace({
        actor: operator,
        moduleId: "signage",
        values: [
          { key: "channel", value: "main" },
          { key: "mode", value: "a" },
        ],
      });
      await configuration.replace({
        actor: operator,
        moduleId: "signage",
        values: [{ key: "channel", value: "side" }],
      });
      await reconcileModuleInventory(inventory, {
        actor: { kind: "system" },
        observed: [{ moduleId: "signage", state: { kind: "runnable" }, version: "1.0.0" }],
      });

      expect(await actionsSince(audit, afterUser)).toEqual([
        "device.pairing.request",
        "device.pairing.approve",
        "device.pairing.complete",
        "device.permission.revoke",
        "device.permission.grant",
        "device.revoke",
        "module.disable",
        "module.configuration.change",
        "module.configuration.change",
        "module.configuration.change",
        "module.configuration.change",
        "module.discovered",
      ]);
      expect(await actionsSince(audit, start)).not.toContain("database.change.unattributed");
      // The stored document is the last one submitted.
      expect((await configuration.readSettings()).records).toEqual([
        { key: "channel", moduleId: "signage", value: "side" },
      ]);

      // Deleting the Account by SQL clears the device rows' references through their foreign keys.
      // Nothing describes those updates (a deletion service is plan task 48), so they are recorded.
      const beforeDelete = await head(audit);
      await audit.admin.query("DELETE FROM ekklesia_core_user WHERE id = 'u_owner'");
      const cascaded = (await unattributed(audit)).filter((change) =>
        change.table.startsWith("ekklesia_core_device"),
      );
      expect(new Set(cascaded.map((change) => change.operation))).toEqual(new Set(["update"]));
      expect(cascaded.length).toBeGreaterThan(0);
      expect(await actionsSince(audit, beforeDelete)).toContain("account.deleted");
      const verification = await verifySecurityAudit(audit.pool);
      expect(verification.inconsistent).toMatchObject({
        devicesWithoutPairing: 0,
        modulesWithoutDecision: 0,
      });
    } finally {
      await audit.close();
    }
  });

  it("purges dead pairing requests as one record, and records nothing when there is nothing to purge", async () => {
    const audit = await installation("purge");
    try {
      const devices = createDeviceStore(createDeviceDrizzleView(audit.pool));
      // Two dead requests, written by SQL (each insert is unattributed, as it should be).
      await audit.admin.query(
        `INSERT INTO ekklesia_core_device_pairing_request (code, claim_secret_hash, expires_at)
           VALUES ('111111', $1, now() - interval '1 minute')`,
        [hash("c")],
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_device_pairing_request
             (code, claim_secret_hash, expires_at, state, consumed_at)
           VALUES ('222222', $1, now() - interval '2 days', 'consumed', now() - interval '2 days')`,
        [hash("d")],
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_device_pairing_request
             (code, claim_secret_hash, expires_at, state, approved_at)
           VALUES ('333333', $1, now() - interval '2 days', 'approved', now() - interval '2 days')`,
        [hash("e")],
      );
      const start = await head(audit);
      await devices.createPairingRequest({ now: new Date() });
      expect(await actionsSince(audit, start)).toEqual([
        "device.pairing.purge",
        "device.pairing.request",
      ]);
      const [purge] = await rows<{
        metadata: unknown;
        actor_kind: string;
        target_kind: string | null;
      }>(
        audit.admin,
        `SELECT metadata, actor_kind, target_kind FROM ekklesia_core_security_audit
          WHERE action = 'device.pairing.purge'`,
      );
      expect(purge).toEqual({
        actor_kind: "system",
        metadata: { consumed: 1, expired: 1, unclaimed: 1 },
        target_kind: null,
      });
      // The next request finds nothing dead: no purge record.
      const next = await head(audit);
      await devices.createPairingRequest({ now: new Date() });
      expect(await actionsSince(audit, next)).toEqual(["device.pairing.request"]);
    } finally {
      await audit.close();
    }
  });
});

describe.sequential("the module inventory's reconciliation (ADR 0086 §3)", () => {
  it("records each difference once, and nothing when nothing changed", async () => {
    const audit = await installation("inventory");
    try {
      const db = createModuleInventoryView(audit.pool);
      const reconcile = (observed: Parameters<typeof reconcileModuleInventory>[1]["observed"]) =>
        reconcileModuleInventory(db, { actor: { kind: "system" }, observed });
      const records = async (after: number) =>
        rows<{ action: string; target_id: string; metadata: Record<string, unknown> }>(
          audit.admin,
          `SELECT action, target_id, metadata FROM ekklesia_core_security_audit
            WHERE position > $1 AND category = 'module' ORDER BY position`,
          [after],
        );

      let mark = await head(audit);
      await reconcile([
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.0+build.1" },
        {
          moduleId: "calendar",
          state: { kind: "blocked", reason: "configuration_missing" },
          version: "1.0.0",
        },
      ]);
      expect(await records(mark)).toEqual([
        { action: "module.discovered", metadata: { version: "1.0.0" }, target_id: "calendar" },
        {
          action: "module.blocked",
          metadata: { reason: "configuration_missing" },
          target_id: "calendar",
        },
        {
          action: "module.discovered",
          metadata: { build: "build.1", version: "0.3.0" },
          target_id: "signage",
        },
      ]);

      mark = await head(audit);
      await reconcile([
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.0+build.1" },
        {
          moduleId: "calendar",
          state: { kind: "blocked", reason: "configuration_missing" },
          version: "1.0.0",
        },
      ]);
      expect(await actionsSince(audit, mark)).toEqual([]);

      mark = await head(audit);
      await reconcile([
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.1" },
        { moduleId: "calendar", state: { kind: "runnable" }, version: "1.0.0" },
      ]);
      expect(await records(mark)).toEqual([
        {
          action: "module.unblocked",
          metadata: { reason: "configuration_missing" },
          target_id: "calendar",
        },
        {
          action: "module.version.changed",
          metadata: { fromBuild: "build.1", fromVersion: "0.3.0", toVersion: "0.3.1" },
          target_id: "signage",
        },
      ]);

      // Removed, then returned: discovered again.
      mark = await head(audit);
      await reconcile([{ moduleId: "calendar", state: { kind: "runnable" }, version: "1.0.0" }]);
      await reconcile([
        { moduleId: "calendar", state: { kind: "runnable" }, version: "1.0.0" },
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.1" },
      ]);
      expect(await records(mark)).toEqual([
        { action: "module.removed", metadata: { version: "0.3.1" }, target_id: "signage" },
        { action: "module.discovered", metadata: { version: "0.3.1" }, target_id: "signage" },
      ]);
      // Disabling a blocked module is the administrator's decision, not a recovery: nothing here.
      // Enabling it again once it can run is the recovery, recorded once.
      mark = await head(audit);
      await reconcile([
        {
          moduleId: "calendar",
          state: { kind: "blocked", reason: "secret_missing" },
          version: "1.0.0",
        },
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.1" },
      ]);
      await reconcile([
        { moduleId: "calendar", state: { kind: "disabled" }, version: "1.0.0" },
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.1" },
      ]);
      await reconcile([
        { moduleId: "calendar", state: { kind: "runnable" }, version: "1.0.0" },
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.1" },
      ]);
      expect(await records(mark)).toEqual([
        { action: "module.blocked", metadata: { reason: "secret_missing" }, target_id: "calendar" },
        {
          action: "module.unblocked",
          metadata: { reason: "secret_missing" },
          target_id: "calendar",
        },
      ]);

      // Two builds of one release are told apart in the record.
      mark = await head(audit);
      await reconcile([
        { moduleId: "calendar", state: { kind: "runnable" }, version: "1.0.0+buildA" },
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.1" },
      ]);
      await reconcile([
        { moduleId: "calendar", state: { kind: "runnable" }, version: "1.0.0+buildB" },
        { moduleId: "signage", state: { kind: "runnable" }, version: "0.3.1" },
      ]);
      expect(await records(mark)).toEqual([
        {
          action: "module.version.changed",
          metadata: { fromVersion: "1.0.0", toBuild: "buildA", toVersion: "1.0.0" },
          target_id: "calendar",
        },
        {
          action: "module.version.changed",
          metadata: {
            fromBuild: "buildA",
            fromVersion: "1.0.0",
            toBuild: "buildB",
            toVersion: "1.0.0",
          },
          target_id: "calendar",
        },
      ]);
      expect(await unattributed(audit)).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("records a change once when two instances reconcile at the same moment", async () => {
    const audit = await installation("concurrent");
    try {
      const db = createModuleInventoryView(audit.pool);
      const observed: ObservedModule[] = [
        { moduleId: "signage", state: { kind: "runnable" }, version: "1.0.0" },
      ];
      await Promise.all([
        reconcileModuleInventory(db, { actor: { kind: "system" }, observed }),
        reconcileModuleInventory(db, { actor: { kind: "system" }, observed }),
        reconcileModuleInventory(db, { actor: { kind: "system" }, observed }),
      ]);
      expect(await actionsSince(audit, 0)).toContain("module.discovered");
      expect(
        (await actionsSince(audit, 0)).filter((action) => action === "module.discovered"),
      ).toHaveLength(1);
    } finally {
      await audit.close();
    }
  });

  it("leaves the inventory unchanged when its records cannot be written, so the next run records them", async () => {
    const audit = await installation("inventory-fail");
    try {
      const db = createModuleInventoryView(audit.pool);
      await audit.owner.query(
        `CREATE FUNCTION test_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'audit store unavailable'; END; $$`,
      );
      await audit.owner.query(
        `CREATE TRIGGER test_refuse_audit BEFORE INSERT ON ekklesia_core_security_audit
           FOR EACH ROW EXECUTE FUNCTION test_refuse_audit()`,
      );
      const observed: ObservedModule[] = [
        { moduleId: "signage", state: { kind: "runnable" }, version: "1.0.0" },
      ];
      await expect(
        reconcileModuleInventory(db, { actor: { kind: "system" }, observed }),
      ).rejects.toThrow();
      await audit.owner.query("DROP TRIGGER test_refuse_audit ON ekklesia_core_security_audit");
      await audit.owner.query("DROP FUNCTION test_refuse_audit()");
      expect(await rows(audit.admin, "SELECT * FROM ekklesia_core_module_inventory")).toEqual([]);
      await reconcileModuleInventory(db, { actor: { kind: "system" }, observed });
      expect(await actionsSince(audit, 0)).toContain("module.discovered");
    } finally {
      await audit.close();
    }
  });
});

describe.sequential("the consistency baseline (ADR 0086 §5)", () => {
  it("counts what predates 0017 once, sealed, and never reports it; anything created after still counts", async () => {
    const audit = await installation("baseline", async (runtime) => {
      await runtime.query(
        "INSERT INTO ekklesia_core_device (name, credential_hash) VALUES ('Legacy', $1)",
        [hash("f")],
      );
      await runtime.query(
        "INSERT INTO ekklesia_core_module_state (module_id, enabled) VALUES ('legacy', true)",
      );
    });
    try {
      expect(
        await rows(
          audit.admin,
          "SELECT kind FROM ekklesia_core_security_audit_baseline ORDER BY kind",
        ),
      ).toEqual([{ kind: "device" }, { kind: "module-decision" }]);
      const [record] = await rows<{ actor_kind: string; metadata: Record<string, unknown> }>(
        audit.admin,
        "SELECT actor_kind, metadata FROM ekklesia_core_security_audit WHERE action = 'audit.consistency.baseline'",
      );
      expect(record?.actor_kind).toBe("operator");
      expect(record?.metadata).toMatchObject({ devices: 1, moduleDecisions: 1 });
      expect(String(record?.metadata.digest)).toMatch(/^[0-9a-f]{64}$/u);

      let verification = await verifySecurityAudit(audit.pool);
      expect(verification.baseline).toEqual({ devices: 1, matches: true, moduleDecisions: 1 });
      expect(verification.inconsistent).toMatchObject({
        devicesWithoutPairing: 0,
        modulesWithoutDecision: 0,
      });

      // After the migration, nothing joins the baseline, and new state without a record counts.
      await expect(
        audit.admin.query(
          "INSERT INTO ekklesia_core_security_audit_baseline (kind, key) VALUES ('device', 'x')",
        ),
      ).rejects.toThrow();
      await expect(
        audit.owner.query(
          "INSERT INTO ekklesia_core_security_audit_baseline (kind, key) VALUES ('device', 'x')",
        ),
      ).rejects.toThrow();
      await audit.admin.query(
        "INSERT INTO ekklesia_core_device (name, credential_hash) VALUES ('New', $1)",
        [hash("g")],
      );
      verification = await verifySecurityAudit(audit.pool);
      expect(verification.inconsistent).toMatchObject({ devicesWithoutPairing: 1 });

      // A baseline changed by someone who can lift its triggers (the owner) no longer matches its
      // sealed record, and verification says so.
      await audit.owner.query(
        "ALTER TABLE ekklesia_core_security_audit_baseline DISABLE TRIGGER ekklesia_core_security_audit_baseline_refuse_change",
      );
      await audit.owner.query(
        "INSERT INTO ekklesia_core_security_audit_baseline (kind, key) SELECT 'device', id::text FROM ekklesia_core_device WHERE name = 'New'",
      );
      await audit.owner.query(
        "ALTER TABLE ekklesia_core_security_audit_baseline ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_baseline_refuse_change",
      );
      verification = await verifySecurityAudit(audit.pool);
      expect(verification.baseline.matches).toBe(false);
    } finally {
      await audit.close();
    }
  });

  it("baselines nothing, and writes no record, on a fresh installation", async () => {
    const audit = await installation("baseline-fresh");
    try {
      expect(
        await rows(audit.admin, "SELECT * FROM ekklesia_core_security_audit_baseline"),
      ).toEqual([]);
      expect(
        await rows(
          audit.admin,
          "SELECT id FROM ekklesia_core_security_audit WHERE action = 'audit.consistency.baseline'",
        ),
      ).toEqual([]);
      expect((await verifySecurityAudit(audit.pool)).baseline).toEqual({
        devices: 0,
        matches: true,
        moduleDecisions: 0,
      });
    } finally {
      await audit.close();
    }
  });
});

describe.sequential("reconciliation when the audit cannot be written (ADR 0086 §3)", () => {
  const refuse = async (owner: Client) => {
    await owner.query(
      `CREATE FUNCTION test_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'audit store unavailable'; END; $$`,
    );
    await owner.query(
      `CREATE TRIGGER test_refuse_audit BEFORE INSERT ON ekklesia_core_security_audit
         FOR EACH ROW EXECUTE FUNCTION test_refuse_audit()`,
    );
    return async () => {
      await owner.query("DROP TRIGGER test_refuse_audit ON ekklesia_core_security_audit");
      await owner.query("DROP FUNCTION test_refuse_audit()");
    };
  };
  const waitFor = async (condition: () => boolean) => {
    const deadline = Date.now() + 10_000;
    while (!condition() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it("logs the failure once, retries with the same observation, and records it once the audit can be written", async () => {
    const audit = await installation("retry");
    try {
      const restore = await refuse(audit.owner);
      const lines: string[] = [];
      const observed: ObservedModule[] = [
        { moduleId: "signage", state: { kind: "runnable" }, version: "1.0.0" },
      ];
      const reconciliation = await startModuleInventoryReconciliation({
        db: createModuleInventoryView(audit.pool),
        delaysMs: [50],
        input: { actor: { kind: "system" }, observed },
        log: (line) => lines.push(line),
      });
      expect(reconciliation.state()).toBe("retrying");
      await waitFor(() => reconciliation.failures() >= 3);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/could not be recorded.*retries.*audit\.inventory/u);
      await restore();
      await waitFor(() => reconciliation.state() === "recorded");
      expect(reconciliation.state()).toBe("recorded");
      expect(lines.at(-1)).toMatch(/recorded in the security audit after \d+ failed attempt/u);
      expect(
        (await actionsSince(audit, 0)).filter((action) => action === "module.discovered"),
      ).toHaveLength(1);
      await reconciliation.stop();
    } finally {
      await audit.close();
    }
  });

  it("stops as superseded when another instance records the inventory first, and never overwrites it", async () => {
    // The order, forced (#327): the audit refuses only the older instance's sessions, so none of its
    // attempts can commit before the newer instance has recorded and committed. Any retry after that
    // reads the changed inventory under the lock and stops as superseded before writing anything; one
    // queued on the lock behind the newer instance may do so at once. The retry delay only sets how
    // soon, never the outcome.
    const audit = await installation("superseded");
    const olderInstance = "ekklesia-test-older-instance";
    const olderPool = new Pool({ connectionString: audit.url, application_name: olderInstance });
    try {
      await audit.owner.query(
        `CREATE FUNCTION test_refuse_older_audit() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN
             IF current_setting('application_name') = '${olderInstance}' THEN
               RAISE EXCEPTION 'audit store unavailable';
             END IF;
             RETURN NEW;
           END; $$`,
      );
      await audit.owner.query(
        `CREATE TRIGGER test_refuse_older_audit BEFORE INSERT ON ekklesia_core_security_audit
           FOR EACH ROW EXECUTE FUNCTION test_refuse_older_audit()`,
      );
      const lines: string[] = [];
      const older = await startModuleInventoryReconciliation({
        db: createModuleInventoryView(olderPool),
        delaysMs: [20],
        input: {
          actor: { kind: "system" },
          observed: [{ moduleId: "signage", state: { kind: "runnable" }, version: "1.0.0" }],
        },
        log: (line) => lines.push(line),
      });
      expect(older.state()).toBe("retrying");
      // A newer instance, with a newer version, records first. The older one's attempts are refused
      // until then, so none of them can come between.
      await reconcileModuleInventory(createModuleInventoryView(audit.pool), {
        actor: { kind: "system" },
        observed: [{ moduleId: "signage", state: { kind: "runnable" }, version: "2.0.0" }],
      });
      // It may already have stopped as superseded; it can never have recorded.
      expect(older.state()).not.toBe("recorded");
      // The audit store is back for the older instance too.
      await audit.owner.query(
        "DROP TRIGGER test_refuse_older_audit ON ekklesia_core_security_audit",
      );
      await audit.owner.query("DROP FUNCTION test_refuse_older_audit()");
      await waitFor(() => older.state() !== "retrying");
      expect(older.state()).toBe("superseded");
      expect(await rows(audit.admin, "SELECT version FROM ekklesia_core_module_inventory")).toEqual(
        [{ version: "2.0.0" }],
      );
      expect(
        await rows(
          audit.admin,
          `SELECT metadata ->> 'version' AS version FROM ekklesia_core_security_audit
            WHERE action LIKE 'module.%' ORDER BY position`,
        ),
      ).toEqual([{ version: "2.0.0" }]);
      expect(lines.at(-1)).toMatch(/recorded by another API instance/u);
      await older.stop();
    } finally {
      await olderPool.end().catch(() => undefined);
      await audit.close();
    }
  });

  it("never lets a stale retry overwrite an inventory another instance recorded while it waited for the lock", async () => {
    // The interleaving, forced: instance A fails its first attempt and retries; "instance B" holds
    // reconciliation's table lock, so A's retry queues on it; B records a newer version and commits;
    // only then does A get the lock. A must find the inventory changed and stop, not write its view.
    const audit = await installation("toctou");
    try {
      const db = createModuleInventoryView(audit.pool);
      const restore = await refuse(audit.owner);
      const older = await startModuleInventoryReconciliation({
        db,
        delaysMs: [300],
        input: {
          actor: { kind: "system" },
          observed: [{ moduleId: "signage", state: { kind: "runnable" }, version: "1.0.0" }],
        },
        log: () => undefined,
      });
      expect(older.state()).toBe("retrying");
      // B takes the lock before A's retry, then lets audit writes through again.
      await audit.admin.query("BEGIN");
      await audit.admin.query(
        `LOCK TABLE "ekklesia_core_module_inventory" IN SHARE ROW EXCLUSIVE MODE`,
      );
      await restore();
      // Wait until A's retry is queued behind B's lock.
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [waiting] = await rows<{ n: string }>(
          audit.owner,
          `SELECT count(*)::text AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
            WHERE c.relname = 'ekklesia_core_module_inventory' AND NOT l.granted`,
        );
        if (Number(waiting?.n) > 0 || Date.now() > deadline) {
          expect(Number(waiting?.n)).toBeGreaterThan(0);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      // B records the newer version while A waits, and commits.
      await audit.admin.query(
        "INSERT INTO ekklesia_core_module_inventory (module_id, version) VALUES ('signage', '2.0.0')",
      );
      await audit.admin.query("COMMIT");
      await waitFor(() => older.state() !== "retrying");
      expect(await rows(audit.admin, "SELECT version FROM ekklesia_core_module_inventory")).toEqual(
        [{ version: "2.0.0" }],
      );
      expect(older.state()).toBe("superseded");
      expect(
        (await actionsSince(audit, 0)).filter((action) => action === "module.version.changed"),
      ).toEqual([]);
      await older.stop();
    } finally {
      await audit.close();
    }
  });

  it("stops retrying when stopped, so no attempt runs against a closing pool", async () => {
    const audit = await installation("retry-stop");
    try {
      const restore = await refuse(audit.owner);
      const reconciliation = await startModuleInventoryReconciliation({
        db: createModuleInventoryView(audit.pool),
        delaysMs: [60_000],
        input: {
          actor: { kind: "system" },
          observed: [{ moduleId: "signage", state: { kind: "runnable" }, version: "1.0.0" }],
        },
        log: () => undefined,
      });
      await reconciliation.stop();
      expect(reconciliation.state()).toBe("stopped");
      await restore();
    } finally {
      await audit.close();
    }
  });
});

describe.sequential("concurrent first decisions (review: no duplicate records)", () => {
  it("records one change when two identical first decisions or saves race", async () => {
    const audit = await installation("concurrent-first");
    try {
      const lifecycle = createModuleLifecycleStore(createModuleLifecycleView(audit.pool));
      const configuration = createModuleConfigurationStore(
        createModuleConfigurationView(audit.pool),
      );
      const operator = { kind: "operator" } as const;
      await Promise.all(
        [1, 2, 3].map(() =>
          lifecycle.setEnabled({ actor: operator, enabled: false, moduleId: "raced" }),
        ),
      );
      await Promise.all(
        [1, 2, 3].map(() =>
          configuration.replace({
            actor: operator,
            moduleId: "raced",
            values: [{ key: "channel", value: "main" }],
          }),
        ),
      );
      const actions = await actionsSince(audit, 0);
      expect(actions.filter((action) => action === "module.disable")).toHaveLength(1);
      expect(actions.filter((action) => action === "module.configuration.change")).toHaveLength(1);
      expect(actions).not.toContain("database.change.unattributed");
    } finally {
      await audit.close();
    }
  });
});

describe.sequential("a new image ahead of migration 0017 (review: upgrade order)", () => {
  it("still verifies the audit, and does not count devices or decisions it has no records for yet", async () => {
    databaseCounter += 1;
    const name = `ekk_cap17_${process.pid}_${databaseCounter}_pre17_${randomBytes(3).toString("hex")}`;
    trackedDatabases.add(name);
    const restricted = await createRestrictedDatabase(name);
    await applyCoreMigrations(restricted.runtimeUrl, 17);
    const { pool, close } = createValidatedPostgresPool(restricted.runtimeUrl);
    try {
      await pool.query(
        "INSERT INTO ekklesia_core_device (name, credential_hash) VALUES ('Old', $1)",
        [hash("h")],
      );
      const verification = await verifySecurityAudit(pool);
      expect(verification.inconsistent).toMatchObject({
        devicesWithoutPairing: 0,
        modulesWithoutDecision: 0,
      });
      expect(verification.baseline).toEqual({ devices: 0, matches: true, moduleDecisions: 0 });
    } finally {
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    }
  });
});
