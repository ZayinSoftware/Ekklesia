import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Core's key table (ADR 0081 §3). It holds no key anyone can use: each domain and data key is
 * wrapped by the key above it, and the root key itself is never here, only its version, fingerprint,
 * and provider. A copy of this table without the root key opens nothing.
 *
 * - **`root`**: one row per root key version, naming the key the host's provider must hold.
 * - **`domain`**: a key domain's key-encryption key, wrapped by a root version, with its key-check
 *   value.
 * - **`data`**: a key that encrypts values in one domain, wrapped by that domain's key.
 *
 * `uses_reserved` counts the encryptions processes have reserved under a data key, in blocks, before
 * making them (§2). It never goes down, so what a stopped process reserved stays counted.
 *
 * Rows are never deleted: the runtime role holds no `DELETE` (`database/privileges.ts`). Subject,
 * record, and object keys, destruction, and its tombstones come with plan task 51.
 */
export const ekklesiaCoreKey = pgTable(
  "ekklesia_core_key",
  {
    id: uuid("id").primaryKey(),
    purpose: text("purpose").notNull(),
    /** `core` or `module:<id>`. Null for a root key, like the domain and the class. */
    owner: text("owner"),
    domain: text("domain"),
    dataClass: text("data_class"),
    version: integer("version").notNull(),
    algorithm: text("algorithm").notNull(),
    /** `active`, or `retired`: it still decrypts, and no longer encrypts. */
    state: text("state").notNull().default("active"),
    wrappedBy: uuid("wrapped_by").references((): AnyPgColumn => ekklesiaCoreKey.id),
    wrappedKey: text("wrapped_key"),
    /** A domain key's key-check value: a fixed text encrypted under it (§3). */
    checkValue: text("check_value"),
    /** A root key's provider and fingerprint: how the host's key is recognized. */
    provider: text("provider"),
    fingerprint: text("fingerprint"),
    usesReserved: bigint("uses_reserved", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("ekklesia_core_key_version_uidx")
      .on(table.purpose, table.owner, table.domain, table.dataClass, table.version)
      .where(sql`${table.purpose} <> 'root'`),
    uniqueIndex("ekklesia_core_key_active_uidx")
      .on(table.purpose, table.owner, table.domain, table.dataClass)
      .where(sql`${table.purpose} <> 'root' and ${table.state} = 'active'`),
    uniqueIndex("ekklesia_core_key_root_version_uidx")
      .on(table.version)
      .where(sql`${table.purpose} = 'root'`),
    uniqueIndex("ekklesia_core_key_root_active_uidx")
      .on(table.purpose)
      .where(sql`${table.purpose} = 'root' and ${table.state} = 'active'`),
    index("ekklesia_core_key_wrapped_by_idx").on(table.wrappedBy),
    // Every branch below is written so it is never NULL: a CHECK that evaluates to NULL passes.
    check(
      "ekklesia_core_key_shape_check",
      sql`(${table.purpose} = 'root' and ${table.owner} is null and ${table.domain} is null and ${table.dataClass} is null and ${table.wrappedBy} is null and ${table.wrappedKey} is null and ${table.checkValue} is null and ${table.provider} is not null and ${table.fingerprint} is not null) or (${table.purpose} in ('domain', 'data') and ${table.owner} is not null and ${table.domain} is not null and ${table.dataClass} is not null and ${table.wrappedBy} is not null and ${table.wrappedKey} is not null and (${table.checkValue} is not null) = (${table.purpose} = 'domain') and ${table.provider} is null and ${table.fingerprint} is null)`,
    ),
    check(
      "ekklesia_core_key_domain_check",
      sql`${table.purpose} = 'root' or (${table.owner} ~ '^(core|module:[a-z][a-z0-9-]*)$' and ${table.domain} ~ '^[a-z][a-z0-9-]*([.][a-z][a-z0-9-]*)*$' and char_length(${table.domain}) <= 100 and ${table.dataClass} in ('personal', 'sensitive', 'safeguarding'))`,
    ),
    check(
      "ekklesia_core_key_material_check",
      sql`(${table.wrappedKey} is null or ${table.wrappedKey} ~ '^ekw1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{64}$') and (${table.checkValue} is null or ${table.checkValue} ~ '^ekw1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+$') and (${table.fingerprint} is null or ${table.fingerprint} ~ '^[0-9a-f]{64}$')`,
    ),
    check("ekklesia_core_key_provider_check", sql`coalesce(${table.provider}, 'local') = 'local'`),
    check("ekklesia_core_key_algorithm_check", sql`${table.algorithm} = 'aes-256-gcm'`),
    check("ekklesia_core_key_version_check", sql`${table.version} >= 1`),
    check(
      "ekklesia_core_key_state_check",
      sql`(${table.state} = 'active' and ${table.retiredAt} is null) or (${table.state} = 'retired' and ${table.retiredAt} is not null)`,
    ),
    // ADR 0081 §2: at most 2^30 encryptions under one data key, whatever a process asks for.
    check(
      "ekklesia_core_key_uses_check",
      sql`${table.usesReserved} between 0 and 1073741824 and (${table.purpose} = 'data' or ${table.usesReserved} = 0)`,
    ),
  ],
);

/**
 * What must be true before a production installation may have a root key, and the record that
 * encryption was activated (ADR 0081 §4 and §9; plan M8 and decision D5): at least two recovery-kit
 * copies, a key-set backup destination, and an audit signing key. At most one row.
 *
 * **Nothing in this release writes it.** Stage 2.5b's activation command does, as the owner role. The
 * runtime role may only read it, so nothing in the API process can activate encryption. The `CHECK`
 * holds the rule even against that command.
 */
export const ekklesiaCoreEncryptionSetup = pgTable(
  "ekklesia_core_encryption_setup",
  {
    id: text("id").primaryKey().default("singleton"),
    recoveryKitCopies: integer("recovery_kit_copies").notNull().default(0),
    keySetBackupRecordedAt: timestamp("key_set_backup_recorded_at", { withTimezone: true }),
    signingKeyRecordedAt: timestamp("signing_key_recorded_at", { withTimezone: true }),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("ekklesia_core_encryption_setup_singleton_check", sql`${table.id} = 'singleton'`),
    check("ekklesia_core_encryption_setup_copies_check", sql`${table.recoveryKitCopies} >= 0`),
    check(
      "ekklesia_core_encryption_setup_activation_check",
      sql`${table.activatedAt} is null or (${table.recoveryKitCopies} >= 2 and ${table.keySetBackupRecordedAt} is not null and ${table.signingKeyRecordedAt} is not null)`,
    ),
  ],
);

export const encryptionSchema = Object.freeze({
  ekklesiaCoreEncryptionSetup,
  ekklesiaCoreKey,
});
