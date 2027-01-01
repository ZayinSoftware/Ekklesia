import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type EkklesiaDeviceId,
  type EkklesiaUserId,
  parseEkklesiaUserId,
} from "@ekklesia/contracts";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSecurityAuditIntegrity, verifySecurityAudit } from "../src/audit/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import {
  createDeviceDrizzleView,
  createDeviceStore,
  createRoomStore,
  type DeviceStore,
  DeviceStoreError,
  ROOM_LIMIT,
  type RoomStore,
} from "../src/devices/index.js";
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
} from "./support/restricted-database.js";

/**
 * Rooms, and one name for each device (ADR 0138 §2, §3 and §12), against real PostgreSQL as the
 * runtime role: what the migration does to the devices an installation already has, what two names are
 * compared by, what happens when two people change the same thing at once, and that every change is
 * recorded once, by the service that made it.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const MIGRATION = "0032_rooms_and_device_names";
const trackedDatabases = new Set<string>();
let databaseCounter = 0;
const administrator: EkklesiaUserId = parseEkklesiaUserId("u_admin");

/** Through the migration before this one, or through every one. */
async function applyCoreMigrations(url: string, before?: string): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-rooms-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    const end =
      before === undefined
        ? aggregate.migrations.length
        : aggregate.migrations.findIndex((migration) => migration.tag === before);
    expect(end).toBeGreaterThan(0);
    await applyModuleMigrations({
      aggregate: { ...aggregate, migrations: aggregate.migrations.slice(0, end) },
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

interface Installation {
  readonly url: string;
  readonly pool: Pool;
  readonly devices: DeviceStore;
  readonly rooms: RoomStore;
  rows<Row extends QueryResultRow>(text: string, values?: unknown[]): Promise<Row[]>;
  /** Every audit record since the last call, by action, with its target and metadata. */
  records(): Promise<
    { action: string; actor: string | null; target: string | null; metadata: unknown }[]
  >;
  close(): Promise<void>;
}

async function installation(before?: (client: Client) => Promise<void>): Promise<Installation> {
  databaseCounter += 1;
  const name = `ekk_rooms_${process.pid}_${databaseCounter}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  if (before !== undefined) {
    await applyCoreMigrations(url, MIGRATION);
    await before(client);
  }
  await applyCoreMigrations(url);
  await assertRestrictedRuntime(url);
  const { pool, close } = createValidatedPostgresPool(url);
  const view = createDeviceDrizzleView(pool);
  const rows = async <Row extends QueryResultRow>(text: string, values: unknown[] = []) =>
    (await client.query<Row>(text, values)).rows;
  let seen = 0;
  const records: Installation["records"] = async () => {
    const found = await rows<{
      action: string;
      actor: string | null;
      target: string | null;
      metadata: unknown;
      at: string;
    }>(
      `SELECT action, actor_id AS actor, target_id AS target, metadata, position::text AS at
         FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position`,
      [seen],
    );
    seen = Number(found.at(-1)?.at ?? seen);
    return found.map(({ at: _at, ...record }) => record);
  };
  await rows(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified)
       VALUES ($1, 'Admin', 'admin@example.test', true) ON CONFLICT DO NOTHING`,
    [administrator],
  );
  await records();
  return {
    close: async () => {
      await client.end().catch(() => undefined);
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
    devices: createDeviceStore(view),
    pool,
    records,
    rooms: createRoomStore(view),
    rows,
    url,
  };
}

const code = (promise: Promise<unknown>): Promise<string> =>
  promise.then(
    () => "done",
    (error: unknown) => (error instanceof DeviceStoreError ? error.code : "not a store error"),
  );
const by = { changedBy: administrator } as const;

/** A screen, paired through the store as a person does it. */
async function pair(
  at: Installation,
  deviceName: string,
  roomId?: string,
): Promise<EkklesiaDeviceId> {
  const now = new Date();
  const asked = await at.devices.createPairingRequest({ now });
  await at.devices.approvePairingRequest({
    approvedBy: administrator,
    code: asked.code,
    deviceName,
    now,
    ...(roomId === undefined ? {} : { roomId }),
  });
  const claimed = await at.devices.claimPairingRequest({ claimSecret: asked.claimSecret, now });
  if (claimed.paired === undefined) throw new TypeError("The screen was not paired.");
  return claimed.paired.deviceId;
}

const listed = async (at: Installation) =>
  (await at.devices.listDevices())
    .filter((device) => device.revokedAt === undefined)
    .map((device) => ({
      id: device.id,
      name: device.name,
      needsNewName: device.needsNewName,
      roomId: device.roomId,
    }));

afterAll(async () => {
  for (const name of [...trackedDatabases]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

describe("the devices an installation already has (ADR 0138 §3)", () => {
  it("keeps every name and credential, gives the oldest of each set its name, and asks the others for one", async () => {
    const seed = [
      // name, days since it was paired, revoked
      ["Foyer", 3, false],
      ["foyer ", 5, false],
      ["FOYER", 1, false],
      ["Foyer", 9, true],
      ["Straße  West", 2, false],
      ["STRASSE WEST", 4, false],
      ["Cafe\u0301", 2, false],
      ["Café", 1, false],
      ["Stage", 7, false],
    ] as const;
    const read = `SELECT id::text, name, credential_hash, created_at::text, last_seen_at::text, revoked_at::text
                    FROM ekklesia_core_device ORDER BY credential_hash`;
    let before: QueryResultRow[] = [];
    let recordedBefore = 0;
    const at = await installation(async (client) => {
      for (const [index, [name, days, revoked]] of seed.entries()) {
        await client.query(
          `INSERT INTO ekklesia_core_device (name, credential_hash, created_at, last_seen_at, revoked_at)
             VALUES ($1, $2, now() - make_interval(days => $3), now(), CASE WHEN $4 THEN now() END)`,
          [name, String(index).repeat(64), days, revoked],
        );
      }
      before = (await client.query(read)).rows;
      recordedBefore = Number(
        (
          await client.query(
            "SELECT count(*) AS n FROM ekklesia_core_security_audit WHERE action = 'database.change.unattributed'",
          )
        ).rows[0]?.n,
      );
    });
    try {
      expect(await at.rows(read)).toEqual(before);
      // The migration's own write is the operator's recorded run, not a change nobody made.
      expect(
        await at.rows(
          "SELECT count(*)::int AS n FROM ekklesia_core_security_audit WHERE action = 'database.change.unattributed'",
        ),
      ).toEqual([{ n: recordedBefore }]);
      expect(
        await at.rows(
          "SELECT name, name_key, kind, room_id FROM ekklesia_core_device ORDER BY credential_hash",
        ),
      ).toEqual([
        { kind: "screen", name: "Foyer", name_key: null, room_id: null },
        { kind: "screen", name: "foyer ", name_key: "foyer", room_id: null },
        { kind: "screen", name: "FOYER", name_key: null, room_id: null },
        { kind: "screen", name: "Foyer", name_key: null, room_id: null },
        { kind: "screen", name: "Straße  West", name_key: null, room_id: null },
        { kind: "screen", name: "STRASSE WEST", name_key: "strasse west", room_id: null },
        { kind: "screen", name: "Cafe\u0301", name_key: "café", room_id: null },
        { kind: "screen", name: "Café", name_key: null, room_id: null },
        { kind: "screen", name: "Stage", name_key: "stage", room_id: null },
      ]);
      expect(
        (await listed(at)).filter((device) => device.needsNewName).map((device) => device.name),
      ).toEqual(["Foyer", "Straße  West", "FOYER", "Café"]);

      // The audit's own protection still holds, with the replaced function's digest.
      expect((await checkSecurityAuditIntegrity(at.pool)).problems).toEqual([]);

      // A new name settles it, and so does the first one giving the name up.
      const [first] = await at.rows<{ id: EkklesiaDeviceId }>(
        "SELECT id::text FROM ekklesia_core_device WHERE name = 'foyer '",
      );
      await at.devices.renameDevice({
        ...by,
        deviceId: first?.id as EkklesiaDeviceId,
        name: "Entrance",
        now: new Date(),
      });
      const [third] = await at.rows<{ id: EkklesiaDeviceId }>(
        "SELECT id::text FROM ekklesia_core_device WHERE name = 'FOYER'",
      );
      await at.devices.renameDevice({
        ...by,
        deviceId: third?.id as EkklesiaDeviceId,
        name: "Hallway",
        now: new Date(),
      });
      expect(
        (await listed(at)).filter((device) => device.needsNewName).map((device) => device.name),
      ).toEqual(["Straße  West", "Café"]);
    } finally {
      await at.close();
    }
  }, 120_000);
});

describe("names and rooms (ADR 0138 §2 and §3)", () => {
  let at: Installation;
  beforeEach(async () => {
    at = await installation();
  }, 120_000);
  afterEach(async () => {
    await at.close();
  });

  it("gives a name to one device at a time, however it is written, and takes it back on removal", async () => {
    const foyer = await pair(at, "Foyer TV");
    const now = new Date();
    const asked = await at.devices.createPairingRequest({ now });
    const approve = (deviceName: string) =>
      at.devices.approvePairingRequest({
        approvedBy: administrator,
        code: asked.code,
        deviceName,
        now,
      });
    expect(await code(approve("FOYER  tv"))).toBe("DEVICE_NAME_TAKEN");
    // The screen is still waiting, so another name can be typed.
    expect(await at.devices.findPendingByCode(asked.code, now)).toBeDefined();
    expect(await code(approve("Stage"))).toBe("done");

    // Approved, and not yet connected: its name is already spoken for.
    const second = await at.devices.createPairingRequest({ now });
    expect(
      await code(
        at.devices.approvePairingRequest({
          approvedBy: administrator,
          code: second.code,
          deviceName: "stage",
          now,
        }),
      ),
    ).toBe("DEVICE_NAME_TAKEN");
    expect(
      await code(at.devices.renameDevice({ ...by, deviceId: foyer, name: "stage", now })),
    ).toBe("DEVICE_NAME_TAKEN");
    const stage = (await at.devices.claimPairingRequest({ claimSecret: asked.claimSecret, now }))
      .paired?.deviceId as EkklesiaDeviceId;
    expect(
      await code(at.devices.renameDevice({ ...by, deviceId: foyer, name: "STAGE", now })),
    ).toBe("DEVICE_NAME_TAKEN");

    // Its own name, written differently, is its own to take.
    await at.devices.renameDevice({ ...by, deviceId: foyer, name: "foyer TV", now });
    await at.devices.revokeDevice({ deviceId: stage, now, revokedBy: administrator });
    await at.devices.renameDevice({ ...by, deviceId: foyer, name: "Stage", now });
    expect(await listed(at)).toEqual([
      { id: foyer, name: "Stage", needsNewName: false, roomId: undefined },
    ]);
    expect(await code(at.devices.renameDevice({ ...by, deviceId: stage, name: "Old", now }))).toBe(
      "DEVICE_NOT_FOUND",
    );
  });

  it("lets one of two people have a name both choose at once", async () => {
    const a = await pair(at, "A");
    const b = await pair(at, "B");
    const now = new Date();
    const outcomes = await Promise.all([
      code(at.devices.renameDevice({ ...by, deviceId: a, name: "Lobby", now })),
      code(at.devices.renameDevice({ ...by, deviceId: b, name: "lobby", now })),
      code(at.rooms.createRoom({ ...by, name: "Lobby", now })),
      code(at.rooms.createRoom({ ...by, name: "LOBBY", now })),
    ]);
    expect(outcomes.slice(0, 2).sort()).toEqual(["DEVICE_NAME_TAKEN", "done"]);
    expect(outcomes.slice(2).sort()).toEqual(["ROOM_NAME_TAKEN", "done"]);
  });

  it("keeps the rooms in the order they were put in, and refuses an order made from an older list", async () => {
    const now = new Date();
    const ids: string[] = [];
    for (const name of ["Sanctuary", "Foyer", "Youth room"]) {
      ids.push((await at.rooms.createRoom({ ...by, name, now })).id);
    }
    const names = async () => (await at.rooms.listRooms()).map((room) => room.name);
    expect(await names()).toEqual(["Sanctuary", "Foyer", "Youth room"]);
    const [sanctuary, foyer, youth] = ids as [string, string, string];
    await at.records();
    await at.rooms.orderRooms({ roomIds: [youth, sanctuary, foyer] });
    expect(await names()).toEqual(["Youth room", "Sanctuary", "Foyer"]);
    // How the list is shown is not who may do what.
    expect(await at.records()).toEqual([]);

    for (const stale of [
      [youth, sanctuary],
      [youth, sanctuary, sanctuary],
      [youth, sanctuary, foyer, foyer],
      [youth, sanctuary, "00000000-0000-4000-8000-000000000000"],
    ]) {
      expect(await code(at.rooms.orderRooms({ roomIds: stale }))).toBe("ROOM_ORDER_STALE");
    }
    // A new room goes last, also once an archived one has left a gap.
    await at.rooms.archiveRoom({ ...by, now, roomId: foyer });
    await at.rooms.createRoom({ ...by, name: "Kitchen", now });
    expect(await names()).toEqual(["Youth room", "Sanctuary", "Kitchen"]);
    // The room that left gave its name up, and cannot be brought back or changed.
    await at.rooms.createRoom({ ...by, name: "foyer", now });
    const hall = await pair(at, "Hall");
    for (const attempt of [
      () => at.rooms.renameRoom({ ...by, name: "Hall", roomId: foyer }),
      () => at.rooms.archiveRoom({ ...by, now, roomId: foyer }),
      () => at.devices.moveDevice({ ...by, deviceId: hall, roomId: foyer }),
    ]) {
      expect(await code(attempt())).toBe("ROOM_NOT_FOUND");
    }
    expect(await code(at.rooms.renameRoom({ ...by, name: "KITCHEN", roomId: youth }))).toBe(
      "ROOM_NAME_TAKEN",
    );
    // Its row stays, so a record that named it still can.
    expect(
      await at.rows(
        "SELECT name, archived_at IS NOT NULL AS archived FROM ekklesia_core_room WHERE id = $1",
        [foyer],
      ),
    ).toEqual([{ archived: true, name: "Foyer" }]);
  });

  it("holds as many rooms as it says, and no more", async () => {
    await at.rows(
      `INSERT INTO ekklesia_core_room (name, name_key, position)
         SELECT 'Room ' || n, 'room ' || n, n FROM generate_series(1, $1) AS n`,
      [ROOM_LIMIT],
    );
    expect(await code(at.rooms.createRoom({ ...by, name: "One more", now: new Date() }))).toBe(
      "ROOM_LIMIT_REACHED",
    );
  });

  it("never turns away a screen that is waiting, whatever happened to its name or room since", async () => {
    const now = new Date();
    const room = await at.rooms.createRoom({ ...by, name: "Foyer", now });
    const asked = await at.devices.createPairingRequest({ now });
    const approval = {
      approvedBy: administrator,
      code: asked.code,
      deviceName: "Welcome screen",
      now,
    };
    expect(
      await code(
        at.devices.approvePairingRequest({
          ...approval,
          roomId: "00000000-0000-4000-8000-000000000000",
        }),
      ),
    ).toBe("ROOM_NOT_FOUND");
    await at.devices.approvePairingRequest({ ...approval, roomId: room.id });
    await at.rooms.archiveRoom({ ...by, now, roomId: room.id });
    // An earlier release, which knows no keys, pairs a device of the same name.
    await at.rows(
      "INSERT INTO ekklesia_core_device (name, credential_hash) VALUES ('welcome SCREEN', $1)",
      ["f".repeat(64)],
    );
    const claimed = await at.devices.claimPairingRequest({ claimSecret: asked.claimSecret, now });
    expect(claimed.paired).toBeDefined();
    expect(await listed(at)).toEqual([
      { id: expect.any(String), name: "welcome SCREEN", needsNewName: true, roomId: undefined },
      {
        id: claimed.paired?.deviceId,
        name: "Welcome screen",
        needsNewName: true,
        roomId: undefined,
      },
    ]);
    // The first one alone is asked for nothing: no other device has its name any more.
    await at.devices.renameDevice({
      ...by,
      deviceId: claimed.paired?.deviceId as EkklesiaDeviceId,
      name: "Side screen",
      now,
    });
    expect((await listed(at)).map((device) => device.needsNewName)).toEqual([false, false]);
  });
});

describe("who did it (ADR 0138 §12)", () => {
  it("records each change once, by id, and never a name", async () => {
    const at = await installation();
    try {
      const now = new Date();
      const foyer = await at.rooms.createRoom({ ...by, name: "Foyer", now });
      const stage = await at.rooms.createRoom({ ...by, name: "Stage", now });
      await at.rooms.renameRoom({ ...by, name: "Main stage", roomId: stage.id });
      await at.rooms.renameRoom({ ...by, name: "Main stage", roomId: stage.id });
      expect(await at.records()).toEqual([
        { action: "room.create", actor: administrator, metadata: {}, target: foyer.id },
        { action: "room.create", actor: administrator, metadata: {}, target: stage.id },
        { action: "room.rename", actor: administrator, metadata: {}, target: stage.id },
      ]);
      const screen = await pair(at, "Welcome screen", foyer.id);
      const paired = await at.records();
      expect(paired.map((record) => record.action)).toEqual([
        "device.pairing.request",
        "device.pairing.approve",
        "device.pairing.complete",
      ]);
      expect(paired[1]).toMatchObject({ actor: administrator, metadata: { roomId: foyer.id } });

      await at.devices.renameDevice({ ...by, deviceId: screen, name: "Side screen", now });
      await at.devices.renameDevice({ ...by, deviceId: screen, name: "Side screen", now });
      await at.devices.moveDevice({ ...by, deviceId: screen, roomId: stage.id });
      await at.devices.moveDevice({ ...by, deviceId: screen, roomId: stage.id });
      await at.devices.moveDevice({ ...by, deviceId: screen, roomId: undefined });
      await at.devices.moveDevice({ ...by, deviceId: screen, roomId: foyer.id });
      const other = await pair(at, "Welcome screen", foyer.id);
      const removed = await pair(at, "Old screen", foyer.id);
      await at.devices.revokeDevice({ deviceId: removed, now, revokedBy: administrator });
      expect((await at.records()).filter((record) => !record.action.includes("pairing"))).toEqual([
        { action: "device.rename", actor: administrator, metadata: {}, target: screen },
        {
          action: "device.move",
          actor: administrator,
          metadata: { fromRoomId: foyer.id, roomId: stage.id },
          target: screen,
        },
        {
          action: "device.move",
          actor: administrator,
          metadata: { fromRoomId: stage.id },
          target: screen,
        },
        {
          action: "device.move",
          actor: administrator,
          metadata: { roomId: foyer.id },
          target: screen,
        },
        {
          action: "device.revoke",
          actor: administrator,
          metadata: { permissionsRevoked: 0 },
          target: removed,
        },
      ]);

      await at.rooms.archiveRoom({ ...by, now, roomId: foyer.id });
      const archived = await at.records();
      expect(archived.at(-1)).toEqual({
        action: "room.archive",
        actor: administrator,
        metadata: { devicesMoved: 2 },
        target: foyer.id,
      });
      expect(archived.slice(0, -1).map((record) => [record.action, record.metadata])).toEqual([
        ["device.move", { fromRoomId: foyer.id }],
        ["device.move", { fromRoomId: foyer.id }],
      ]);
      expect(new Set(archived.slice(0, -1).map((record) => record.target))).toEqual(
        new Set([screen, other]),
      );

      const everything = JSON.stringify(
        await at.rows("SELECT * FROM ekklesia_core_security_audit"),
      );
      expect(everything).not.toContain("database.change.unattributed");
      for (const name of ["Foyer", "stage", "Stage", "Welcome", "Side"]) {
        expect(everything).not.toContain(name);
      }
      expect((await verifySecurityAudit(at.pool)).findings).toEqual([]);
    } finally {
      await at.close();
    }
  });

  it("records what no service did, and what is done beside what one did", async () => {
    const at = await installation();
    try {
      const now = new Date();
      const room = await at.rooms.createRoom({ ...by, name: "Foyer", now });
      const screen = await pair(at, "Welcome screen", room.id);
      const attributed = async (action: string, target: string, change: string) => {
        await at.rows("BEGIN");
        await at.rows(
          `SELECT set_config('ekklesia.audit_attributed', 'on', true),
                  set_config('ekklesia.audit_described', $1, true)`,
          [JSON.stringify([{ action, target }])],
        );
        await at.rows(change);
        await at.rows("COMMIT");
      };
      await at.records();
      const unattributed = async () =>
        (await at.records()).map((record) => [record.action, record.metadata]);
      const change = (table: string, key: string, operation = "update") => [
        "database.change.unattributed",
        { key, operation, table: `ekklesia_core_${table}` },
      ];

      const [device, foyer] = [`id = '${screen}'`, `id = '${room.id}'`];
      // Nobody's change at all.
      for (const statement of [
        `UPDATE ekklesia_core_device SET name = 'x' WHERE ${device}`,
        `UPDATE ekklesia_core_device SET name_key = NULL WHERE ${device}`,
        `UPDATE ekklesia_core_device SET kind = 'computer' WHERE ${device}`,
        `UPDATE ekklesia_core_device SET room_id = NULL WHERE ${device}`,
      ]) {
        await at.rows(statement);
        expect(await unattributed(), statement).toEqual([change("device", screen)]);
      }
      await at.rows(`UPDATE ekklesia_core_room SET name = 'x' WHERE ${foyer}`);
      expect(await unattributed()).toEqual([change("room", room.id)]);

      // One recorded change never covers another beside it.
      for (const [action, statement] of [
        ["device.rename", `UPDATE ekklesia_core_device SET room_id = '${room.id}' WHERE ${device}`],
        ["device.move", `UPDATE ekklesia_core_device SET name = 'y' WHERE ${device}`],
        [
          "device.rename",
          `UPDATE ekklesia_core_device SET name = 'z', credential_hash = '${"e".repeat(64)}' WHERE ${device}`,
        ],
        ["device.revoke", `UPDATE ekklesia_core_device SET name = 'w' WHERE ${device}`],
        [
          "device.pairing.complete",
          `UPDATE ekklesia_core_device SET credential_hash = '${"d".repeat(64)}' WHERE ${device}`,
        ],
      ] as const) {
        await attributed(action, screen, statement);
        expect(await unattributed(), statement).toEqual([change("device", screen)]);
      }
      await attributed(
        "room.rename",
        room.id,
        `UPDATE ekklesia_core_room SET archived_at = now() WHERE ${foyer}`,
      );
      expect(await unattributed()).toEqual([change("room", room.id)]);
      // A room is never brought back, so nothing describes it.
      await attributed(
        "room.archive",
        room.id,
        `UPDATE ekklesia_core_room SET archived_at = NULL WHERE ${foyer}`,
      );
      expect(await unattributed()).toEqual([change("room", room.id)]);

      // The runtime role cannot delete a room at all.
      await expect(at.rows(`DELETE FROM ekklesia_core_room WHERE ${foyer}`)).rejects.toThrow(
        /permission denied/u,
      );
    } finally {
      await at.close();
    }
  });
});
