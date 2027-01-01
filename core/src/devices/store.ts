import { createHash, randomBytes, randomInt } from "node:crypto";
import type { EkklesiaDeviceId, EkklesiaUserId, PermissionId } from "@ekklesia/contracts";
import { and, eq, gt, isNull, lt, ne, or, sql } from "drizzle-orm";
import { isSecurityAuditError } from "../audit/errors.js";
import {
  appendSecurityAuditRecord,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import type { DeviceDrizzleDatabase } from "./database.js";
import { DeviceStoreError, rethrowAsStoreError } from "./errors.js";
import { nameKeyOf } from "./names.js";
import { type DeviceTransaction, isLiveRoom, lockRoomsAndNames } from "./rooms.js";
import {
  type DeviceKind,
  ekklesiaCoreDevice,
  ekklesiaCoreDevicePairingRequest,
  ekklesiaCoreDevicePermission,
} from "./schema.js";

/**
 * How long a pairing code is worth showing on a screen.
 *
 * Long enough that someone can walk from the display to a computer and type six digits; short
 * enough that a code photographed off a wall is worthless by the time anyone acts on it. It is not
 * the only thing protecting pairing — approval requires an authenticated administrator holding
 * `core.devices.manage`, and the credential is issued only to the browser holding the claim secret
 * — so this bound is defence in depth rather than the defence.
 */
export const DEVICE_PAIRING_REQUEST_TTL_MS = 10 * 60_000;

/**
 * How long a device credential may go **unused** before the device must pair again (ADR 0056).
 *
 * The window slides: every request from the device moves `lastSeenAt` forward, and the host
 * re-issues the cookie with a fresh lifetime, so a screen that is in use stays paired until an
 * administrator revokes it. Revocation, not expiry, is the security boundary — the server checks it
 * on every single request. The window exists only so an abandoned, forgotten screen eventually stops
 * being an identity at all: 180 days after it was last seen, its credential is dead.
 */
export const DEVICE_CREDENTIAL_TTL_MS = 180 * 24 * 60 * 60_000;

/** When a device credential expires: the idle window, measured from the last time the device was
 * seen, or from pairing if it never has been. */
export function deviceCredentialExpiresAt(input: {
  readonly createdAt: Date;
  readonly lastSeenAt?: Date | null | undefined;
}): Date {
  const anchor = Math.max(input.createdAt.getTime(), input.lastSeenAt?.getTime() ?? 0);
  return new Date(anchor + DEVICE_CREDENTIAL_TTL_MS);
}

/** How stale `lastSeenAt` may become before the resolver spends a write on it. A display polling
 * realtime and assets would otherwise turn an operational nicety into a continuous write load. */
export const DEVICE_LAST_SEEN_THROTTLE_MS = 15 * 60_000;

const PAIRING_CODE_ALLOCATION_ATTEMPTS = 8;

/**
 * How many pairing requests may be waiting at once, across the whole installation.
 *
 * Starting a pairing needs no identity — an unpaired screen has none to offer — so without a ceiling
 * anyone who can reach the platform could fill this table. A building has a handful of screens and
 * pairs them one at a time, so this is far above any real use and still a hard bound. Expired rows
 * are swept on the way in, so the ceiling counts genuinely live requests rather than history.
 */
const MAX_LIVE_PAIRING_REQUESTS = 50;

/** SHA-256, hex. Applied to 256-bit CSPRNG output, never to anything user-chosen. */
export function hashDeviceSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** 256 bits, URL-safe. Used for both the pairing claim secret and the device credential — the two
 * values that must never be guessable. */
function generateSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** Six digits from a rejection-free CSPRNG range, zero padded so every code is exactly six
 * characters and none is easier to type than another. */
function generatePairingCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/**
 * A screen asking to be paired. `display` is the module display it opened, with the permission
 * derived from that module's validated declaration; it is absent for a platform pairing from
 * `/display/setup`, which creates a platform display with no module yet (ADR 0065).
 */
export interface CreatePairingRequestInput {
  readonly display?: { readonly moduleId: string; readonly permissionId: PermissionId };
  readonly now: Date;
  /** The request's correlation id and client, for the service record (ADR 0080 §2). */
  readonly audit?: SecurityAuditRequestContext;
}

export interface CreatedPairingRequest {
  readonly code: string;
  readonly expiresAt: Date;
  /** Returned exactly once, to be written into the device's HttpOnly cookie and never persisted or
   * logged in this form. */
  readonly claimSecret: string;
}

export type PairingRequestStatus = "pending" | "approved" | "expired" | "unknown";

export interface PairingRequestView {
  /** The module display the screen will show, or `undefined` for a platform pairing that no module
   * has been chosen for. */
  readonly moduleId: string | undefined;
  readonly permissionId: string | undefined;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly status: "pending" | "approved";
}

export interface ConsumedPairing {
  readonly deviceId: EkklesiaDeviceId;
  /** Returned exactly once, to be written into the device's HttpOnly cookie. */
  readonly credential: string;
  readonly expiresAt: Date;
}

export interface DeviceSummary {
  readonly id: EkklesiaDeviceId;
  readonly name: string;
  readonly kind: DeviceKind;
  /** The room it is in, or absent. */
  readonly roomId?: string;
  /** Whether another device has this name and had it first (ADR 0138 §3). It works as it did; the
   * Dashboard asks for a new name. */
  readonly needsNewName: boolean;
  readonly createdAt: Date;
  readonly lastSeenAt?: Date;
  readonly revokedAt?: Date;
  readonly permissions: readonly string[];
}

/** One live device as it sees itself (ADR 0065): its name, and the permissions it holds now. */
export interface DeviceSelf {
  readonly id: EkklesiaDeviceId;
  readonly name: string;
  readonly permissions: readonly string[];
}

export interface ResolvedDevice {
  readonly deviceId: EkklesiaDeviceId;
  readonly lastSeenAt?: Date;
}

export interface DeviceStore {
  createPairingRequest(input: CreatePairingRequestInput): Promise<CreatedPairingRequest>;
  /** Looks a live request up by the code an administrator typed. Never used by the device itself. */
  findPendingByCode(code: string, now: Date): Promise<PairingRequestView | undefined>;
  /**
   * Approves a pending request by its code and names the display. `display`, when given, is the
   * module display the administrator chose for a platform request; it is refused (the request is
   * left pending and `undefined` returned) for a request that already names a different module,
   * and ignored when it names the same one.
   *
   * `deviceName` is a name `normalizeDeviceName` returned. A name another device has is
   * `DEVICE_NAME_TAKEN`, and a `roomId` that is not one of the rooms is `ROOM_NOT_FOUND`; either
   * leaves the request waiting, so the administrator can choose again.
   */
  approvePairingRequest(input: {
    readonly code: string;
    readonly deviceName: string;
    readonly roomId?: string;
    readonly approvedBy: EkklesiaUserId;
    readonly now: Date;
    readonly display?: { readonly moduleId: string; readonly permissionId: PermissionId };
    readonly audit?: SecurityAuditRequestContext;
  }): Promise<PairingRequestView | undefined>;
  /** The device's own poll. Consumes an approved request atomically and issues the credential. */
  claimPairingRequest(input: {
    readonly claimSecret: string;
    readonly now: Date;
    readonly audit?: SecurityAuditRequestContext;
  }): Promise<{ readonly status: PairingRequestStatus; readonly paired?: ConsumedPairing }>;
  /** Resolves a presented credential to a live, unrevoked device. */
  resolveCredential(credential: string, now: Date): Promise<ResolvedDevice | undefined>;
  touchLastSeen(deviceId: EkklesiaDeviceId, now: Date): Promise<void>;
  hasActivePermission(deviceId: EkklesiaDeviceId, permission: PermissionId): Promise<boolean>;
  listDevices(): Promise<readonly DeviceSummary[]>;
  /** A live, unrevoked device's own name and active permissions, or `undefined`. */
  describeDevice(deviceId: EkklesiaDeviceId): Promise<DeviceSelf | undefined>;
  /**
   * Sets what a live display shows (ADR 0065): the one module display permission it holds, or none.
   *
   * In this single-target model a display's active display permission *is* its current target, so
   * there is one source of truth for "may it show this" and "is it showing this". The change is one
   * transaction on the same device: every other active permission row is revoked — kept, with its
   * `revokedAt`, as history — and the new permission is granted if the device does not already hold
   * it. The device row, its name, and its credential never change. Returns `false` for a device that
   * does not exist or is revoked.
   */
  setDisplayTarget(input: {
    readonly deviceId: EkklesiaDeviceId;
    readonly permissionId: PermissionId | undefined;
    readonly changedBy: EkklesiaUserId;
    readonly now: Date;
    readonly audit?: SecurityAuditRequestContext;
  }): Promise<boolean>;
  /**
   * Gives a device another name, one `normalizeDeviceName` returned (ADR 0138 §3). Throws
   * `DEVICE_NOT_FOUND` for a device that does not exist or is revoked, and `DEVICE_NAME_TAKEN` for a
   * name another device has. The name it already has changes nothing and records nothing.
   */
  renameDevice(input: {
    readonly deviceId: EkklesiaDeviceId;
    readonly name: string;
    readonly changedBy: EkklesiaUserId;
    readonly now: Date;
    readonly audit?: SecurityAuditRequestContext;
  }): Promise<void>;
  /**
   * Puts a device in a room, or in none (ADR 0138 §2). Throws `DEVICE_NOT_FOUND` as `renameDevice`
   * does, and `ROOM_NOT_FOUND` for a room that does not exist or is archived.
   */
  moveDevice(input: {
    readonly deviceId: EkklesiaDeviceId;
    readonly roomId: string | undefined;
    readonly changedBy: EkklesiaUserId;
    readonly audit?: SecurityAuditRequestContext;
  }): Promise<void>;
  revokeDevice(input: {
    readonly deviceId: EkklesiaDeviceId;
    readonly revokedBy: EkklesiaUserId;
    readonly now: Date;
    readonly audit?: SecurityAuditRequestContext;
  }): Promise<void>;
}

/**
 * Whether another device that is not revoked has this name, by what names are compared by (ADR 0138
 * §3). The names themselves are compared, not the stored keys, so a device that holds no key still
 * keeps others from taking its name. Under {@link lockRoomsAndNames}, so the answer holds until commit.
 */
async function deviceNameTaken(
  tx: DeviceTransaction,
  name: string,
  exceptDeviceId?: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: ekklesiaCoreDevice.id })
    .from(ekklesiaCoreDevice)
    .where(
      and(
        isNull(ekklesiaCoreDevice.revokedAt),
        eq(nameKeyOf(ekklesiaCoreDevice.name), nameKeyOf(name)),
        ...(exceptDeviceId === undefined ? [] : [ne(ekklesiaCoreDevice.id, exceptDeviceId)]),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Whether a screen approved but not yet connected was given this name. It has the name already: the
 * device it becomes is made in the next few seconds. */
async function nameAwaitingClaim(tx: DeviceTransaction, name: string, now: Date): Promise<boolean> {
  const rows = await tx
    .select({ id: ekklesiaCoreDevicePairingRequest.id })
    .from(ekklesiaCoreDevicePairingRequest)
    .where(
      and(
        eq(ekklesiaCoreDevicePairingRequest.state, "approved"),
        gt(ekklesiaCoreDevicePairingRequest.expiresAt, now),
        eq(nameKeyOf(ekklesiaCoreDevicePairingRequest.deviceName), nameKeyOf(name)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** The device, held for this change, or `DEVICE_NOT_FOUND` when there is none or it is revoked. */
async function lockLiveDevice(tx: DeviceTransaction, deviceId: EkklesiaDeviceId) {
  const [device] = await tx
    .select({
      name: ekklesiaCoreDevice.name,
      nameKey: ekklesiaCoreDevice.nameKey,
      roomId: ekklesiaCoreDevice.roomId,
    })
    .from(ekklesiaCoreDevice)
    .where(and(eq(ekklesiaCoreDevice.id, deviceId), isNull(ekklesiaCoreDevice.revokedAt)))
    .for("update")
    .limit(1);
  if (device === undefined) {
    throw new DeviceStoreError("DEVICE_NOT_FOUND");
  }
  return device;
}

export function createDeviceStore(db: DeviceDrizzleDatabase): DeviceStore {
  /** Deletes rows that can no longer do anything: expired-and-never-approved requests, and
   * consumed ones past their window. Run opportunistically on request creation rather than by a
   * scheduler — pairing is rare, so the only moment the table can grow is also a fine moment to
   * trim it, and nothing depends on it having run. */
  const sweepDeadRequests = async (now: Date): Promise<void> => {
    // Its own transaction, holding only this deletion and its `device.pairing.purge` record, which
    // describes every pairing-request deletion in the transaction (ADR 0086 §1). Nothing deleted,
    // nothing recorded. Best effort, as before: a sweep that fails leaves the rows for the next one.
    await db
      .transaction(async (tx) => {
        const deleted = await tx
          .delete(ekklesiaCoreDevicePairingRequest)
          .where(
            or(
              and(
                lt(ekklesiaCoreDevicePairingRequest.expiresAt, now),
                eq(ekklesiaCoreDevicePairingRequest.state, "pending"),
              ),
              lt(ekklesiaCoreDevicePairingRequest.expiresAt, new Date(now.getTime() - 86_400_000)),
            ),
          )
          .returning({ state: ekklesiaCoreDevicePairingRequest.state });
        if (deleted.length === 0) {
          return;
        }
        // By the state each was in: never approved, approved but never claimed, or consumed.
        const count = (state: string) => deleted.filter((row) => row.state === state).length;
        await appendSecurityAuditRecord(tx, {
          action: "device.pairing.purge",
          actor: { kind: "system" },
          metadata: {
            consumed: count("consumed"),
            expired: count("pending"),
            unclaimed: count("approved"),
          },
        });
      })
      .catch(() => undefined);
  };

  const store: DeviceStore = {
    async approvePairingRequest(input): Promise<PairingRequestView | undefined> {
      try {
        // Conditional on `pending` and unexpired, so approving twice, approving an expired request,
        // or approving one already consumed all affect zero rows rather than racing.
        //
        // A module chosen for a platform request is written in the same statement, and only where
        // the request names no module yet or already names that one, so a module display's own
        // request can never be redirected to a different module's permission.
        const chosen = input.display;
        return await db.transaction(async (tx) => {
          await lockRoomsAndNames(tx);
          const refusal =
            (await deviceNameTaken(tx, input.deviceName)) ||
            (await nameAwaitingClaim(tx, input.deviceName, input.now))
              ? "DEVICE_NAME_TAKEN"
              : input.roomId !== undefined && !(await isLiveRoom(tx, input.roomId))
                ? "ROOM_NOT_FOUND"
                : undefined;
          const rows = await tx
            .update(ekklesiaCoreDevicePairingRequest)
            .set({
              approvedAt: input.now,
              approvedByUserId: input.approvedBy,
              deviceName: input.deviceName,
              roomId: refusal === undefined ? (input.roomId ?? null) : null,
              state: "approved",
              ...(chosen === undefined
                ? {}
                : { moduleId: chosen.moduleId, permissionId: chosen.permissionId }),
            })
            .where(
              and(
                eq(ekklesiaCoreDevicePairingRequest.code, input.code),
                eq(ekklesiaCoreDevicePairingRequest.state, "pending"),
                gt(ekklesiaCoreDevicePairingRequest.expiresAt, input.now),
                ...(chosen === undefined
                  ? []
                  : [
                      or(
                        isNull(ekklesiaCoreDevicePairingRequest.moduleId),
                        eq(ekklesiaCoreDevicePairingRequest.moduleId, chosen.moduleId),
                      ),
                    ]),
              ),
            )
            .returning({
              createdAt: ekklesiaCoreDevicePairingRequest.createdAt,
              expiresAt: ekklesiaCoreDevicePairingRequest.expiresAt,
              id: ekklesiaCoreDevicePairingRequest.id,
              moduleId: ekklesiaCoreDevicePairingRequest.moduleId,
              permissionId: ekklesiaCoreDevicePairingRequest.permissionId,
            });
          const row = rows[0];
          if (row === undefined) {
            return undefined;
          }
          // Answered only once the code is known to be a waiting screen's, and by throwing, which puts
          // the request back as it was.
          if (refusal !== undefined) {
            throw new DeviceStoreError(refusal);
          }
          await appendSecurityAuditRecord(tx, {
            action: "device.pairing.approve",
            actor: { id: input.approvedBy, kind: "account" },
            ...securityAuditContextFields(input.audit),
            metadata: {
              ...(row.moduleId === null ? {} : { moduleId: row.moduleId }),
              ...(input.roomId === undefined ? {} : { roomId: input.roomId }),
            },
            ...(row.permissionId === null ? {} : { permissionId: row.permissionId }),
            targetId: row.id,
          });
          return Object.freeze({
            createdAt: row.createdAt,
            expiresAt: row.expiresAt,
            moduleId: row.moduleId ?? undefined,
            permissionId: row.permissionId ?? undefined,
            status: "approved" as const,
          });
        });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async claimPairingRequest(input): Promise<{
      readonly status: PairingRequestStatus;
      readonly paired?: ConsumedPairing;
    }> {
      const claimSecretHash = hashDeviceSecret(input.claimSecret);
      try {
        return await db.transaction(async (tx) => {
          const rows = await tx
            .select({
              deviceName: ekklesiaCoreDevicePairingRequest.deviceName,
              expiresAt: ekklesiaCoreDevicePairingRequest.expiresAt,
              id: ekklesiaCoreDevicePairingRequest.id,
              permissionId: ekklesiaCoreDevicePairingRequest.permissionId,
              roomId: ekklesiaCoreDevicePairingRequest.roomId,
              state: ekklesiaCoreDevicePairingRequest.state,
              approvedByUserId: ekklesiaCoreDevicePairingRequest.approvedByUserId,
            })
            .from(ekklesiaCoreDevicePairingRequest)
            .where(eq(ekklesiaCoreDevicePairingRequest.claimSecretHash, claimSecretHash))
            .for("update")
            .limit(1);
          const request = rows[0];
          if (!request) {
            return { status: "unknown" as const };
          }
          if (request.state === "consumed") {
            // A credential was already issued for this request. Replaying the claim never issues a
            // second one.
            return { status: "unknown" as const };
          }
          if (request.expiresAt.getTime() <= input.now.getTime()) {
            return { status: "expired" as const };
          }
          if (request.state !== "approved") {
            return { status: "pending" as const };
          }

          // The single-use gate is the row lock taken above: a concurrent second claim waits for
          // this transaction, then reads the request as consumed and is told it is gone.
          //
          // The approval already chose a free name and a room. An earlier release, or a room archived
          // since, can have changed that. A screen that is waiting is never turned away for it: it
          // keeps the name without its key, and Settings → Devices asks for another, or has no room.
          await lockRoomsAndNames(tx);
          const name = request.deviceName ?? "Display device";
          const nameTaken = await deviceNameTaken(tx, name);
          const roomId =
            request.roomId !== null && (await isLiveRoom(tx, request.roomId))
              ? request.roomId
              : null;
          const credential = generateSecret();
          const created = await tx
            .insert(ekklesiaCoreDevice)
            .values({
              createdByUserId: request.approvedByUserId,
              credentialHash: hashDeviceSecret(credential),
              name,
              nameKey: nameTaken ? null : nameKeyOf(name),
              roomId,
            })
            .returning({ id: ekklesiaCoreDevice.id });
          const deviceId = created[0]?.id;
          if (deviceId === undefined) {
            throw new DeviceStoreError("DEVICE_STORE_FAILED");
          }

          // Exactly the one permission the request carries — never a bundle, never every
          // permission the module declares — and none at all for a platform display no module was
          // chosen for: it is paired, and simply shows nothing yet (ADR 0065).
          if (request.permissionId !== null) {
            await tx.insert(ekklesiaCoreDevicePermission).values({
              deviceId,
              grantedByUserId: request.approvedByUserId,
              permissionId: request.permissionId,
            });
          }

          const consumed = await tx
            .update(ekklesiaCoreDevicePairingRequest)
            .set({ consumedAt: input.now, deviceId, state: "consumed" })
            .where(
              and(
                eq(ekklesiaCoreDevicePairingRequest.id, request.id),
                eq(ekklesiaCoreDevicePairingRequest.state, "approved"),
              ),
            )
            .returning({ id: ekklesiaCoreDevicePairingRequest.id });
          if (consumed.length === 0) {
            // Unreachable under the lock; stated, and the device minted above rolls back with it.
            throw new DeviceStoreError("DEVICE_STORE_FAILED");
          }

          // The screen completed its own pairing: the new device is the actor and the target, and
          // the request it consumed is named by id, never by its code or claim secret.
          await appendSecurityAuditRecord(tx, {
            action: "device.pairing.complete",
            actor: { id: deviceId, kind: "device" },
            ...securityAuditContextFields(input.audit),
            metadata: { pairingRequestId: request.id },
            ...(request.permissionId === null ? {} : { permissionId: request.permissionId }),
            targetId: deviceId,
          });

          return {
            paired: Object.freeze({
              credential,
              deviceId: deviceId as EkklesiaDeviceId,
              expiresAt: new Date(input.now.getTime() + DEVICE_CREDENTIAL_TTL_MS),
            }),
            status: "pending" as const,
          };
        });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async createPairingRequest(input): Promise<CreatedPairingRequest> {
      await sweepDeadRequests(input.now);
      const live = await db
        .select({ id: ekklesiaCoreDevicePairingRequest.id })
        .from(ekklesiaCoreDevicePairingRequest)
        .where(
          and(
            gt(ekklesiaCoreDevicePairingRequest.expiresAt, input.now),
            eq(ekklesiaCoreDevicePairingRequest.state, "pending"),
          ),
        )
        .limit(MAX_LIVE_PAIRING_REQUESTS);
      if (live.length >= MAX_LIVE_PAIRING_REQUESTS) {
        throw new DeviceStoreError("DEVICE_PAIRING_CODE_UNAVAILABLE");
      }
      const claimSecret = generateSecret();
      const expiresAt = new Date(input.now.getTime() + DEVICE_PAIRING_REQUEST_TTL_MS);
      // Collisions are resolved by the partial unique index, not by reading first and hoping: a
      // concurrent request that took the same code makes this insert fail and we simply draw again.
      for (let attempt = 0; attempt < PAIRING_CODE_ALLOCATION_ATTEMPTS; attempt += 1) {
        const code = generatePairingCode();
        try {
          await db.transaction(async (tx) => {
            const [created] = await tx
              .insert(ekklesiaCoreDevicePairingRequest)
              .values({
                claimSecretHash: hashDeviceSecret(claimSecret),
                code,
                expiresAt,
                moduleId: input.display?.moduleId ?? null,
                permissionId: input.display?.permissionId ?? null,
              })
              .returning({ id: ekklesiaCoreDevicePairingRequest.id });
            if (created === undefined) {
              throw new DeviceStoreError("DEVICE_STORE_FAILED");
            }
            // Anonymous: nobody has approved anything yet, so the request names no Account and no
            // permission, only itself (ADR 0080 §3).
            await appendSecurityAuditRecord(tx, {
              action: "device.pairing.request",
              actor: { kind: "anonymous" },
              ...securityAuditContextFields(input.audit),
              targetId: created.id,
            });
          });
          return Object.freeze({ claimSecret, code, expiresAt });
        } catch (error) {
          if (isSecurityAuditError(error) || error instanceof DeviceStoreError) {
            // The record could not be written, so the request was not made (ADR 0080 §5).
            throw new DeviceStoreError("DEVICE_STORE_FAILED");
          }
          // Otherwise a concurrent request took the same code: draw a different one.
        }
      }
      throw new DeviceStoreError("DEVICE_PAIRING_CODE_UNAVAILABLE");
    },

    async findPendingByCode(code, now): Promise<PairingRequestView | undefined> {
      try {
        const rows = await db
          .select({
            createdAt: ekklesiaCoreDevicePairingRequest.createdAt,
            expiresAt: ekklesiaCoreDevicePairingRequest.expiresAt,
            moduleId: ekklesiaCoreDevicePairingRequest.moduleId,
            permissionId: ekklesiaCoreDevicePairingRequest.permissionId,
            state: ekklesiaCoreDevicePairingRequest.state,
          })
          .from(ekklesiaCoreDevicePairingRequest)
          .where(
            and(
              eq(ekklesiaCoreDevicePairingRequest.code, code),
              eq(ekklesiaCoreDevicePairingRequest.state, "pending"),
              gt(ekklesiaCoreDevicePairingRequest.expiresAt, now),
            ),
          )
          .limit(1);
        const row = rows[0];
        return row === undefined
          ? undefined
          : Object.freeze({
              createdAt: row.createdAt,
              expiresAt: row.expiresAt,
              moduleId: row.moduleId ?? undefined,
              permissionId: row.permissionId ?? undefined,
              status: "pending" as const,
            });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async hasActivePermission(deviceId, permission): Promise<boolean> {
      try {
        // Joined against the device row so a revoked device has no permissions at all, without
        // every permission row needing to be revoked separately.
        const rows = await db
          .select({ id: ekklesiaCoreDevicePermission.id })
          .from(ekklesiaCoreDevicePermission)
          .innerJoin(
            ekklesiaCoreDevice,
            eq(ekklesiaCoreDevice.id, ekklesiaCoreDevicePermission.deviceId),
          )
          .where(
            and(
              eq(ekklesiaCoreDevicePermission.deviceId, deviceId),
              eq(ekklesiaCoreDevicePermission.permissionId, permission),
              isNull(ekklesiaCoreDevicePermission.revokedAt),
              isNull(ekklesiaCoreDevice.revokedAt),
            ),
          )
          .limit(1);
        return rows.length > 0;
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async describeDevice(deviceId): Promise<DeviceSelf | undefined> {
      try {
        const devices = await db
          .select({ id: ekklesiaCoreDevice.id, name: ekklesiaCoreDevice.name })
          .from(ekklesiaCoreDevice)
          .where(and(eq(ekklesiaCoreDevice.id, deviceId), isNull(ekklesiaCoreDevice.revokedAt)))
          .limit(1);
        const device = devices[0];
        if (device === undefined) {
          return undefined;
        }
        const permissions = await db
          .select({ permissionId: ekklesiaCoreDevicePermission.permissionId })
          .from(ekklesiaCoreDevicePermission)
          .where(
            and(
              eq(ekklesiaCoreDevicePermission.deviceId, deviceId),
              isNull(ekklesiaCoreDevicePermission.revokedAt),
            ),
          );
        return Object.freeze({
          id: device.id as EkklesiaDeviceId,
          name: device.name,
          permissions: Object.freeze(
            [...new Set(permissions.map((row) => row.permissionId))].sort(),
          ),
        });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async listDevices(): Promise<readonly DeviceSummary[]> {
      try {
        const devices = await db
          .select({
            createdAt: ekklesiaCoreDevice.createdAt,
            id: ekklesiaCoreDevice.id,
            kind: ekklesiaCoreDevice.kind,
            lastSeenAt: ekklesiaCoreDevice.lastSeenAt,
            name: ekklesiaCoreDevice.name,
            nameKey: ekklesiaCoreDevice.nameKey,
            comparedBy: nameKeyOf(ekklesiaCoreDevice.name),
            revokedAt: ekklesiaCoreDevice.revokedAt,
            roomId: ekklesiaCoreDevice.roomId,
          })
          .from(ekklesiaCoreDevice)
          .orderBy(ekklesiaCoreDevice.createdAt);
        const permissions = await db
          .select({
            deviceId: ekklesiaCoreDevicePermission.deviceId,
            permissionId: ekklesiaCoreDevicePermission.permissionId,
          })
          .from(ekklesiaCoreDevicePermission)
          .where(isNull(ekklesiaCoreDevicePermission.revokedAt));
        const shared = new Map<string, number>();
        for (const device of devices.filter((candidate) => candidate.revokedAt === null)) {
          shared.set(device.comparedBy, (shared.get(device.comparedBy) ?? 0) + 1);
        }
        return Object.freeze(
          devices.map((device) =>
            Object.freeze({
              createdAt: device.createdAt,
              id: device.id as EkklesiaDeviceId,
              kind: device.kind,
              name: device.name,
              // A device an earlier release paired holds no key either, and there is nothing to ask
              // when no other device has its name.
              needsNewName:
                device.revokedAt === null &&
                device.nameKey === null &&
                (shared.get(device.comparedBy) ?? 0) > 1,
              permissions: Object.freeze(
                permissions
                  .filter((permission) => permission.deviceId === device.id)
                  .map((permission) => permission.permissionId)
                  .sort(),
              ),
              ...(device.lastSeenAt === null ? {} : { lastSeenAt: device.lastSeenAt }),
              ...(device.revokedAt === null ? {} : { revokedAt: device.revokedAt }),
              ...(device.roomId === null ? {} : { roomId: device.roomId }),
            }),
          ),
        );
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async resolveCredential(credential, now): Promise<ResolvedDevice | undefined> {
      try {
        const rows = await db
          .select({
            createdAt: ekklesiaCoreDevice.createdAt,
            id: ekklesiaCoreDevice.id,
            lastSeenAt: ekklesiaCoreDevice.lastSeenAt,
          })
          .from(ekklesiaCoreDevice)
          .where(
            and(
              eq(ekklesiaCoreDevice.credentialHash, hashDeviceSecret(credential)),
              isNull(ekklesiaCoreDevice.revokedAt),
            ),
          )
          .limit(1);
        const row = rows[0];
        if (!row) {
          return undefined;
        }
        // The credential's own horizon, measured from when the device was paired. Revocation is
        // checked above and is what makes a long horizon acceptable.
        // Expiry is measured from last use, not from pairing, so a screen in use never ages out.
        if (deviceCredentialExpiresAt(row).getTime() <= now.getTime()) {
          return undefined;
        }
        return Object.freeze({
          deviceId: row.id as EkklesiaDeviceId,
          ...(row.lastSeenAt === null ? {} : { lastSeenAt: row.lastSeenAt }),
        });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async setDisplayTarget(input): Promise<boolean> {
      try {
        return await db.transaction(async (tx) => {
          // Locks the device row, so a concurrent revoke or change waits rather than interleaving.
          const devices = await tx
            .select({ id: ekklesiaCoreDevice.id })
            .from(ekklesiaCoreDevice)
            .where(
              and(eq(ekklesiaCoreDevice.id, input.deviceId), isNull(ekklesiaCoreDevice.revokedAt)),
            )
            .for("update")
            .limit(1);
          if (devices.length === 0) {
            return false;
          }
          const target = input.permissionId;
          const revoked = await tx
            .update(ekklesiaCoreDevicePermission)
            .set({ revokedAt: input.now })
            .where(
              and(
                eq(ekklesiaCoreDevicePermission.deviceId, input.deviceId),
                isNull(ekklesiaCoreDevicePermission.revokedAt),
                ...(target === undefined
                  ? []
                  : [ne(ekklesiaCoreDevicePermission.permissionId, target)]),
              ),
            )
            .returning({ permissionId: ekklesiaCoreDevicePermission.permissionId });
          // One record per permission the change ended, then one for the one it granted: each names
          // the permission, so "what could this display show, and when" reads straight off them.
          for (const { permissionId } of revoked) {
            await appendSecurityAuditRecord(tx, {
              action: "device.permission.revoke",
              actor: { id: input.changedBy, kind: "account" },
              ...securityAuditContextFields(input.audit),
              permissionId,
              targetId: input.deviceId,
            });
          }
          if (target !== undefined) {
            const held = await tx
              .select({ id: ekklesiaCoreDevicePermission.id })
              .from(ekklesiaCoreDevicePermission)
              .where(
                and(
                  eq(ekklesiaCoreDevicePermission.deviceId, input.deviceId),
                  eq(ekklesiaCoreDevicePermission.permissionId, target),
                  isNull(ekklesiaCoreDevicePermission.revokedAt),
                ),
              )
              .limit(1);
            if (held.length === 0) {
              await tx.insert(ekklesiaCoreDevicePermission).values({
                deviceId: input.deviceId,
                grantedByUserId: input.changedBy,
                permissionId: target,
              });
              await appendSecurityAuditRecord(tx, {
                action: "device.permission.grant",
                actor: { id: input.changedBy, kind: "account" },
                ...securityAuditContextFields(input.audit),
                permissionId: target,
                targetId: input.deviceId,
              });
            }
          }
          return true;
        });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async renameDevice(input): Promise<void> {
      try {
        await db.transaction(async (tx) => {
          await lockRoomsAndNames(tx);
          const device = await lockLiveDevice(tx, input.deviceId);
          if (device.name === input.name && device.nameKey !== null) {
            return;
          }
          if (
            (await deviceNameTaken(tx, input.name, input.deviceId)) ||
            (await nameAwaitingClaim(tx, input.name, input.now))
          ) {
            throw new DeviceStoreError("DEVICE_NAME_TAKEN");
          }
          await tx
            .update(ekklesiaCoreDevice)
            .set({ name: input.name, nameKey: nameKeyOf(input.name) })
            .where(eq(ekklesiaCoreDevice.id, input.deviceId));
          await appendSecurityAuditRecord(tx, {
            action: "device.rename",
            actor: { id: input.changedBy, kind: "account" },
            ...securityAuditContextFields(input.audit),
            targetId: input.deviceId,
          });
        });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async moveDevice(input): Promise<void> {
      try {
        await db.transaction(async (tx) => {
          await lockRoomsAndNames(tx);
          const device = await lockLiveDevice(tx, input.deviceId);
          const from = device.roomId ?? undefined;
          if (input.roomId !== undefined && !(await isLiveRoom(tx, input.roomId))) {
            throw new DeviceStoreError("ROOM_NOT_FOUND");
          }
          if (from === input.roomId) {
            return;
          }
          await tx
            .update(ekklesiaCoreDevice)
            .set({ roomId: input.roomId ?? null })
            .where(eq(ekklesiaCoreDevice.id, input.deviceId));
          await appendSecurityAuditRecord(tx, {
            action: "device.move",
            actor: { id: input.changedBy, kind: "account" },
            ...securityAuditContextFields(input.audit),
            metadata: {
              ...(from === undefined ? {} : { fromRoomId: from }),
              ...(input.roomId === undefined ? {} : { roomId: input.roomId }),
            },
            targetId: input.deviceId,
          });
        });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async revokeDevice(input): Promise<void> {
      try {
        await db.transaction(async (tx) => {
          const rows = await tx
            .update(ekklesiaCoreDevice)
            .set({ revokedAt: input.now, revokedByUserId: input.revokedBy })
            .where(
              and(eq(ekklesiaCoreDevice.id, input.deviceId), isNull(ekklesiaCoreDevice.revokedAt)),
            )
            .returning({ id: ekklesiaCoreDevice.id });
          if (rows.length === 0) {
            // Either no such device or already revoked. Both are "not an active device", and telling
            // the two apart would only serve enumeration.
            const existing = await tx
              .select({ id: ekklesiaCoreDevice.id })
              .from(ekklesiaCoreDevice)
              .where(eq(ekklesiaCoreDevice.id, input.deviceId))
              .limit(1);
            if (existing.length === 0) {
              throw new DeviceStoreError("DEVICE_NOT_FOUND");
            }
            // Already revoked: nothing changed, so nothing is recorded.
            return;
          }
          const ended = await tx
            .update(ekklesiaCoreDevicePermission)
            .set({ revokedAt: input.now })
            .where(
              and(
                eq(ekklesiaCoreDevicePermission.deviceId, input.deviceId),
                isNull(ekklesiaCoreDevicePermission.revokedAt),
              ),
            )
            .returning({ id: ekklesiaCoreDevicePermission.id });
          await appendSecurityAuditRecord(tx, {
            action: "device.revoke",
            actor: { id: input.revokedBy, kind: "account" },
            ...securityAuditContextFields(input.audit),
            metadata: { permissionsRevoked: ended.length },
            targetId: input.deviceId,
          });
        });
      } catch (error) {
        rethrowAsStoreError(error);
      }
    },

    async touchLastSeen(deviceId, now): Promise<void> {
      // Throttled in SQL so concurrent requests from one display cannot each decide to write.
      await db
        .update(ekklesiaCoreDevice)
        .set({ lastSeenAt: now })
        .where(
          and(
            eq(ekklesiaCoreDevice.id, deviceId),
            or(
              isNull(ekklesiaCoreDevice.lastSeenAt),
              lt(
                ekklesiaCoreDevice.lastSeenAt,
                new Date(now.getTime() - DEVICE_LAST_SEEN_THROTTLE_MS),
              ),
            ),
          ),
        )
        .catch(() => undefined);
    },
  };
  return Object.freeze(store);
}

/** Exported for the schema-drift check and tests; never used to build a query string by hand. */
export const DEVICE_PAIRING_CODE_PATTERN = /^[0-9]{6}$/u;

export { sql as deviceStoreSql };
