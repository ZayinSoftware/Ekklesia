import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { ekklesiaCoreUser } from "../identity/schema.js";

/**
 * Core-owned storage for a person's own preferences (ADR 0062).
 *
 * **One row per person, one typed column per preference.** There is deliberately no key/value
 * table and no JSON column: each preference has a fixed name and a closed set of values, enforced
 * here by a `CHECK` constraint beneath the application-layer parser
 * (`parseAccountPreferencesUpdate`), so nothing but a known value can be stored. A new preference is
 * a new nullable column in a new migration.
 *
 * **`null` means "never chosen"**, and is resolved to the platform default when read
 * (`resolveAccountPreferences`) rather than written as a column default. That keeps "this person
 * chose System" distinguishable from "this person never chose", and lets a later preference column
 * arrive without backfilling a value nobody chose — the same reasoning
 * `ekklesia_core_module_state` follows for its absent rows (ADR 0028). A person with no row at all
 * has chosen nothing.
 *
 * The row belongs to its person: `user_id` is the primary key and cascades on delete, so deleting
 * an account removes its preferences with it, and no row can exist for a person who does not.
 *
 * Personal, not church-wide. Nothing here is branding, a church theme, or an administrator's
 * decision for anyone else; those are Settings' (ADR 0061).
 */
export const ekklesiaCoreUserPreference = pgTable(
  "ekklesia_core_user_preference",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => ekklesiaCoreUser.id, { onDelete: "cascade" }),
    appearance: text("appearance"),
    motion: text("motion"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      "ekklesia_core_user_preference_appearance_check",
      sql`${table.appearance} is null or ${table.appearance} in ('system', 'light', 'dark')`,
    ),
    check(
      "ekklesia_core_user_preference_motion_check",
      sql`${table.motion} is null or ${table.motion} in ('system', 'reduce', 'allow')`,
    ),
  ],
);

/**
 * An Account's status (ADR 0074; ADR 0088 §2): **one row per deactivated Account**, and none for an
 * active one. A user row with no status row is `active`; no user row is `absent`. So every existing
 * Account is active with nothing to migrate, and reactivation deletes the row: its history is the
 * security audit's.
 *
 * The row belongs to its Account: `user_id` is the primary key and cascades on delete, so no row
 * can exist for an Account that does not. The runtime role reads it and never writes it; only the
 * host operator's command does, as the owner role (ADR 0088 §1, §3). Every change is captured: its
 * event by a definer trigger (`core.account.deactivated`, `.reactivated`), and any change no
 * service record describes by the security audit's capture.
 */
export const ekklesiaCoreAccountStatus = pgTable("ekklesia_core_account_status", {
  userId: text("user_id")
    .primaryKey()
    .references(() => ekklesiaCoreUser.id, { onDelete: "cascade" }),
  deactivatedAt: timestamp("deactivated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Explicit map passed to Drizzle, mirroring `dashboardSchema` and `moduleLifecycleSchema`. The
 * user table is included because the account summary reads a person's own name and email from it;
 * nothing in this domain writes to it. */
export const accountSchema = {
  accountStatus: ekklesiaCoreAccountStatus,
  user: ekklesiaCoreUser,
  userPreference: ekklesiaCoreUserPreference,
} as const;
