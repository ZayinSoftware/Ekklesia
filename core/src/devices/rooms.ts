import type { EkklesiaUserId } from "@ekklesia/contracts";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import {
  appendSecurityAuditRecord,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import type { DeviceDrizzleDatabase } from "./database.js";
import { DeviceStoreError, rethrowAsStoreError } from "./errors.js";
import { nameKeyOf } from "./names.js";
import { ekklesiaCoreDevice, ekklesiaCoreRoom } from "./schema.js";

/**
 * The church's rooms (ADR 0138 §2). Core owns the one list, so Devices, Calendar, and Check-In mean
 * the same place by "Foyer".
 */

/** Far above what any building has, and still a bound on what one page lists. */
export const ROOM_LIMIT = 200;

/**
 * The transaction lock every change of a room, or of a device's name or room, holds (PostgreSQL's
 * two-key advisory space, distinct from every other Core lock).
 *
 * These changes are rare and made by hand, and each depends on others: a name must be free among
 * devices and among screens still connecting, a room must not be archived while a device moves into
 * it, and the order must cover every room. One lock settles all of that. The unique indexes stay as
 * the database's own word on names.
 */
export const ROOMS_AND_NAMES_LOCK_NAMESPACE = 1_500_000_015;
export const ROOMS_AND_NAMES_LOCK_KEY = 1;

export type DeviceTransaction = Parameters<Parameters<DeviceDrizzleDatabase["transaction"]>[0]>[0];

export async function lockRoomsAndNames(tx: DeviceTransaction): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(${ROOMS_AND_NAMES_LOCK_NAMESPACE}::integer, ${ROOMS_AND_NAMES_LOCK_KEY}::integer)`,
  );
}

/** Whether this is a room a device may be put in: one there is, and not archived. Under
 * {@link lockRoomsAndNames}, so it stays one until commit. */
export async function isLiveRoom(tx: DeviceTransaction, roomId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: ekklesiaCoreRoom.id })
    .from(ekklesiaCoreRoom)
    .where(and(eq(ekklesiaCoreRoom.id, roomId), isNull(ekklesiaCoreRoom.archivedAt)))
    .limit(1);
  return rows.length > 0;
}

export interface Room {
  readonly id: string;
  readonly name: string;
}

interface RoomChange {
  readonly changedBy: EkklesiaUserId;
  readonly audit?: SecurityAuditRequestContext;
}

/** Every method that takes a name takes one `normalizeRoomName` returned, and every method that takes
 * a room's id throws `ROOM_NOT_FOUND` for one that does not exist or is archived. */
export interface RoomStore {
  /** The rooms, in order. Never an archived one. */
  listRooms(): Promise<readonly Room[]>;
  /** Adds a room at the end of the list. Throws `ROOM_NAME_TAKEN` or `ROOM_LIMIT_REACHED`. */
  createRoom(input: RoomChange & { readonly name: string; readonly now: Date }): Promise<Room>;
  /** Throws `ROOM_NAME_TAKEN`. The name it already has changes nothing and records nothing. */
  renameRoom(input: RoomChange & { readonly roomId: string; readonly name: string }): Promise<void>;
  /** Puts the rooms in this order. `roomIds` names every room once; anything else is a list the rooms
   * have changed under, `ROOM_ORDER_STALE`. Not a security event, so it records nothing. */
  orderRooms(input: { readonly roomIds: readonly string[] }): Promise<void>;
  /** Takes a room off the list for good, moving its devices to no room (ADR 0138 §2). */
  archiveRoom(input: RoomChange & { readonly roomId: string; readonly now: Date }): Promise<void>;
}

export function createRoomStore(db: DeviceDrizzleDatabase): RoomStore {
  const liveRooms = (executor: DeviceDrizzleDatabase | DeviceTransaction) =>
    executor
      .select({
        id: ekklesiaCoreRoom.id,
        name: ekklesiaCoreRoom.name,
        position: ekklesiaCoreRoom.position,
      })
      .from(ekklesiaCoreRoom)
      .where(isNull(ekklesiaCoreRoom.archivedAt))
      .orderBy(asc(ekklesiaCoreRoom.position), asc(ekklesiaCoreRoom.createdAt));

  const nameTaken = async (
    tx: DeviceTransaction,
    name: string,
    exceptRoomId?: string,
  ): Promise<boolean> => {
    const rows = await tx
      .select({ id: ekklesiaCoreRoom.id })
      .from(ekklesiaCoreRoom)
      .where(
        and(
          isNull(ekklesiaCoreRoom.archivedAt),
          eq(ekklesiaCoreRoom.nameKey, nameKeyOf(name)),
          ...(exceptRoomId === undefined ? [] : [ne(ekklesiaCoreRoom.id, exceptRoomId)]),
        ),
      )
      .limit(1);
    return rows.length > 0;
  };

  /** One change, under the lock, failing as a `DeviceStoreError` and nothing else. */
  const change = async <T>(run: (tx: DeviceTransaction) => Promise<T>): Promise<T> => {
    try {
      return await db.transaction(async (tx) => {
        await lockRoomsAndNames(tx);
        return await run(tx);
      });
    } catch (error) {
      rethrowAsStoreError(error);
    }
  };

  const store: RoomStore = {
    archiveRoom: (input) =>
      change(async (tx) => {
        const archived = await tx
          .update(ekklesiaCoreRoom)
          .set({ archivedAt: input.now })
          .where(and(eq(ekklesiaCoreRoom.id, input.roomId), isNull(ekklesiaCoreRoom.archivedAt)))
          .returning({ id: ekklesiaCoreRoom.id });
        if (archived.length === 0) {
          throw new DeviceStoreError("ROOM_NOT_FOUND");
        }
        // A revoked device keeps its last room, as it keeps its last name.
        const moved = await tx
          .update(ekklesiaCoreDevice)
          .set({ roomId: null })
          .where(
            and(eq(ekklesiaCoreDevice.roomId, input.roomId), isNull(ekklesiaCoreDevice.revokedAt)),
          )
          .returning({ id: ekklesiaCoreDevice.id });
        // Each device's move is recorded as any other, so "where was this screen, and when" reads
        // straight off its own records.
        for (const device of moved) {
          await appendSecurityAuditRecord(tx, {
            action: "device.move",
            actor: { id: input.changedBy, kind: "account" },
            ...securityAuditContextFields(input.audit),
            metadata: { fromRoomId: input.roomId },
            targetId: device.id,
          });
        }
        await appendSecurityAuditRecord(tx, {
          action: "room.archive",
          actor: { id: input.changedBy, kind: "account" },
          ...securityAuditContextFields(input.audit),
          metadata: { devicesMoved: moved.length },
          targetId: input.roomId,
        });
      }),

    createRoom: (input) =>
      change(async (tx) => {
        if (await nameTaken(tx, input.name)) {
          throw new DeviceStoreError("ROOM_NAME_TAKEN");
        }
        const rooms = await liveRooms(tx);
        if (rooms.length >= ROOM_LIMIT) {
          throw new DeviceStoreError("ROOM_LIMIT_REACHED");
        }
        const [created] = await tx
          .insert(ekklesiaCoreRoom)
          .values({
            createdAt: input.now,
            name: input.name,
            nameKey: nameKeyOf(input.name),
            position: (rooms.at(-1)?.position ?? -1) + 1,
          })
          .returning({ id: ekklesiaCoreRoom.id, name: ekklesiaCoreRoom.name });
        if (created === undefined) {
          throw new DeviceStoreError("DEVICE_STORE_FAILED");
        }
        await appendSecurityAuditRecord(tx, {
          action: "room.create",
          actor: { id: input.changedBy, kind: "account" },
          ...securityAuditContextFields(input.audit),
          targetId: created.id,
        });
        return Object.freeze(created);
      }),

    async listRooms(): Promise<readonly Room[]> {
      try {
        const rooms = await liveRooms(db);
        return Object.freeze(rooms.map(({ id, name }) => Object.freeze({ id, name })));
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    orderRooms: (input) =>
      change(async (tx) => {
        const rooms = await liveRooms(tx);
        const wanted = new Map(input.roomIds.map((roomId, position) => [roomId, position]));
        if (input.roomIds.length !== rooms.length || !rooms.every((room) => wanted.has(room.id))) {
          throw new DeviceStoreError("ROOM_ORDER_STALE");
        }
        for (const room of rooms) {
          const position = wanted.get(room.id);
          if (position !== undefined && position !== room.position) {
            await tx
              .update(ekklesiaCoreRoom)
              .set({ position })
              .where(eq(ekklesiaCoreRoom.id, room.id));
          }
        }
      }),

    renameRoom: (input) =>
      change(async (tx) => {
        const [room] = await tx
          .select({ name: ekklesiaCoreRoom.name })
          .from(ekklesiaCoreRoom)
          .where(and(eq(ekklesiaCoreRoom.id, input.roomId), isNull(ekklesiaCoreRoom.archivedAt)))
          .for("update")
          .limit(1);
        if (room === undefined) {
          throw new DeviceStoreError("ROOM_NOT_FOUND");
        }
        if (room.name === input.name) {
          return;
        }
        if (await nameTaken(tx, input.name, input.roomId)) {
          throw new DeviceStoreError("ROOM_NAME_TAKEN");
        }
        await tx
          .update(ekklesiaCoreRoom)
          .set({ name: input.name, nameKey: nameKeyOf(input.name) })
          .where(eq(ekklesiaCoreRoom.id, input.roomId));
        await appendSecurityAuditRecord(tx, {
          action: "room.rename",
          actor: { id: input.changedBy, kind: "account" },
          ...securityAuditContextFields(input.audit),
          targetId: input.roomId,
        });
      }),
  };
  return Object.freeze(store);
}
