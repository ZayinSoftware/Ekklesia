import { relations, sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { ekklesiaCoreUser } from "../identity/schema.js";

/**
 * Core-owned device identity: paired display devices, the permissions granted to them, and the
 * short-lived pairing requests that create them (ADR 0036).
 *
 * **Devices are not users.** There is deliberately no foreign key from a device to
 * `ekklesia_core_user`, and no device row ever appears in the identity tables: a device is its own
 * principal class with its own credential and its own explicit permissions. The only reference to a
 * user here is *who approved a pairing*, which is audit information about a person's action, not a
 * device's identity.
 *
 * Device permissions live in their own table rather than in `ekklesia_core_grant`. That table's
 * `user_id` is a non-null foreign key into the user table, and generalizing it to a polymorphic
 * subject would rewrite the platform's central authorization record — and its relationship-derived
 * grants, audit semantics, and indexes — to serve one narrow case. A separate table keeps the
 * device story additive and auditable while the evaluator remains the single place any decision is
 * made (`core/src/authorization/evaluator.ts`).
 */

/** What a device is (ADR 0138 §1): a browser showing a module's display, or a managed computer. Every
 * device paired so far is a screen. */
export const DEVICE_KINDS = Object.freeze(["screen", "computer"] as const);
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/**
 * The church's rooms (ADR 0138 §2): one flat, ordered list, which every device may be placed in.
 *
 * **A room is archived, never deleted.** Its devices move to no room, and its id keeps resolving, so a
 * record that named it still can. An archived room gives its name up, and is never offered again.
 */
export const ekklesiaCoreRoom = pgTable(
  "ekklesia_core_room",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** What the name is compared by (`nameKeyOf`), so "Foyer" and "foyer " are one room. */
    nameKey: text("name_key").notNull(),
    /** Where it stands in the list. Only the order means anything; an archived room keeps its last. */
    position: integer("position").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("ekklesia_core_room_name_idx")
      .on(table.nameKey)
      .where(sql`${table.archivedAt} is null`),
    check("ekklesia_core_room_name_check", sql`length(${table.name}) between 1 and 80`),
    check("ekklesia_core_room_position_check", sql`${table.position} >= 0`),
  ],
);

export const ekklesiaCoreDevice = pgTable(
  "ekklesia_core_device",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Assigned by the approving administrator, never self-asserted by the unpaired device. */
    name: text("name").notNull(),
    /**
     * What the name is compared by (`nameKeyOf`), unique among devices that are not revoked (ADR
     * 0138 §3). `null` for a device whose name another held first: it keeps working and keeps its
     * name, and Settings → Devices asks for a new one.
     */
    nameKey: text("name_key"),
    kind: text("kind").$type<DeviceKind>().notNull().default("screen"),
    /** The room it is in, or `null`. */
    roomId: uuid("room_id").references(() => ekklesiaCoreRoom.id, { onDelete: "restrict" }),
    /**
     * SHA-256 of the device's credential, hex encoded. The raw credential exists only in the
     * response that sets the cookie and in the device's own cookie jar; it is never stored, logged,
     * or recoverable from this row. A fast hash is right here — unlike a password, the credential
     * is 256 bits of CSPRNG output, so there is nothing to brute-force and a slow KDF would only
     * add latency to every request a display makes.
     */
    credentialHash: text("credential_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    createdByUserId: text("created_by_user_id").references(() => ekklesiaCoreUser.id, {
      onDelete: "set null",
    }),
    /** Coarse operational signal, throttled by the resolver; never an identity input. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    /** Server-side authority. Revocation is this column, never the deletion of a remote cookie. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByUserId: text("revoked_by_user_id").references(() => ekklesiaCoreUser.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    // Every credential is distinct, and the resolver looks a presented credential up by this exact
    // hash — an index probe rather than a scan-and-compare, so there is no comparison to time.
    uniqueIndex("ekklesia_core_device_credential_hash_idx").on(table.credentialHash),
    index("ekklesia_core_device_revoked_idx").on(table.revokedAt),
    // A revoked device gives its name up, so the index leaves it out.
    uniqueIndex("ekklesia_core_device_name_idx")
      .on(table.nameKey)
      .where(sql`${table.revokedAt} is null`),
    index("ekklesia_core_device_room_idx").on(table.roomId),
    check("ekklesia_core_device_name_check", sql`length(${table.name}) between 1 and 128`),
    check("ekklesia_core_device_kind_check", sql`${table.kind} in ('screen', 'computer')`),
    check("ekklesia_core_device_credential_hash_check", sql`length(${table.credentialHash}) = 64`),
  ],
);

export const ekklesiaCoreDevicePermission = pgTable(
  "ekklesia_core_device_permission",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceId: uuid("device_id")
      .notNull()
      .references(() => ekklesiaCoreDevice.id, { onDelete: "cascade" }),
    permissionId: text("permission_id").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
    grantedByUserId: text("granted_by_user_id").references(() => ekklesiaCoreUser.id, {
      onDelete: "set null",
    }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("ekklesia_core_device_permission_lookup_idx").on(table.deviceId, table.permissionId),
    check(
      "ekklesia_core_device_permission_id_check",
      sql`length(${table.permissionId}) between 1 and 128`,
    ),
  ],
);

/**
 * One in-flight pairing attempt.
 *
 * Three distinct secrets meet here and must not be confused:
 *
 * - `code` is the short digits shown on the screen. It is **public by design** — it is displayed on
 *   a television in a hallway — and it identifies the request to an administrator. It is stored in
 *   the clear because it is not a secret and because an administrator looks a request up by it.
 * - `claimSecretHash` is SHA-256 of a 256-bit secret held only in the requesting browser's
 *   HttpOnly cookie. It answers "are you the device that asked?", which the code cannot: anyone who
 *   can *see* the screen knows the code, so a flow that issued a credential on the strength of the
 *   code alone would hand the device's identity to whoever read it off the wall.
 * - The device credential does not exist yet, and is created only when the approved request is
 *   consumed by the browser holding the claim secret.
 *
 * `expiresAt` is the only expiry authority; there is no `expired` state to write and therefore no
 * sweeper that must run for correctness. `state` records only what someone *did* — nothing here
 * ages a row on its own.
 */
export const ekklesiaCoreDevicePairingRequest = pgTable(
  "ekklesia_core_device_pairing_request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    claimSecretHash: text("claim_secret_hash").notNull(),
    /**
     * The module display the device will show, and the display permission approval grants it, or
     * both `null` for a platform pairing (ADR 0065): a screen that opened `/display/setup` and is
     * paired as a platform display with no module yet.
     *
     * A module display page sets both when the request is made, resolved server-side from the
     * publication registry and that module's validated display declaration, so a device cannot ask
     * for a permission of its choosing. A platform request may have them set once, by the
     * approving administrator choosing which installed display module the screen shows; the
     * permission is again derived from that module's declaration, never from the request.
     */
    moduleId: text("module_id"),
    permissionId: text("permission_id"),
    state: text("state").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Chosen by the approving administrator; carried here until the request is consumed and the
     * device row is created. */
    deviceName: text("device_name"),
    /** The room the approving administrator chose, carried the same way. */
    roomId: uuid("room_id").references(() => ekklesiaCoreRoom.id, { onDelete: "restrict" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedByUserId: text("approved_by_user_id").references(() => ekklesiaCoreUser.id, {
      onDelete: "set null",
    }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    deviceId: uuid("device_id").references(() => ekklesiaCoreDevice.id, { onDelete: "set null" }),
  },
  (table) => [
    // At most one live request may hold a given code, which is what makes a short code safe to
    // generate: a collision is refused by PostgreSQL rather than resolved by whichever row a query
    // happened to return first. Consumed rows keep their code without blocking reuse later.
    uniqueIndex("ekklesia_core_device_pairing_code_idx")
      .on(table.code)
      .where(sql`${table.state} <> 'consumed'`),
    index("ekklesia_core_device_pairing_claim_idx").on(table.claimSecretHash),
    check("ekklesia_core_device_pairing_code_check", sql`${table.code} ~ '^[0-9]{6}$'`),
    check(
      "ekklesia_core_device_pairing_claim_hash_check",
      sql`length(${table.claimSecretHash}) = 64`,
    ),
    check(
      "ekklesia_core_device_pairing_state_check",
      sql`${table.state} in ('pending', 'approved', 'consumed')`,
    ),
    // A module and its display permission are set together or not at all.
    check(
      "ekklesia_core_device_pairing_module_check",
      sql`(${table.moduleId} is null) = (${table.permissionId} is null)`,
    ),
  ],
);

export const ekklesiaCoreDeviceRelations = relations(ekklesiaCoreDevice, ({ many }) => ({
  permissions: many(ekklesiaCoreDevicePermission),
}));

export const ekklesiaCoreDevicePermissionRelations = relations(
  ekklesiaCoreDevicePermission,
  ({ one }) => ({
    device: one(ekklesiaCoreDevice, {
      fields: [ekklesiaCoreDevicePermission.deviceId],
      references: [ekklesiaCoreDevice.id],
    }),
  }),
);

/** The device tables, bundled exactly like `authorizationSchema`, so a Drizzle view over the
 * platform's shared pool is typed against them. */
export const deviceSchema = {
  ekklesiaCoreDevice,
  ekklesiaCoreDevicePairingRequest,
  ekklesiaCoreDevicePermission,
  ekklesiaCoreDevicePermissionRelations,
  ekklesiaCoreDeviceRelations,
  ekklesiaCoreRoom,
};
