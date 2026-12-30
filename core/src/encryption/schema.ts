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
 * Core's key table (ADR 0081 §3). It holds no key anyone can use: every key is wrapped by the key
 * above it, and the root key itself is never here, only its version, fingerprint, and provider. A copy
 * of this table without the root key opens nothing.
 *
 * - **`root`**: one row per root key version, naming the key the host's provider must hold.
 * - **`domain`**: a key domain's key-encryption key, wrapped by a root version, with its key-check
 *   value.
 * - **`data`**: a key that encrypts a domain's shared values, wrapped by that domain's key.
 * - **`subject`**: a key for the values about exactly one subject, wrapped by the domain's key.
 * - **`record`** and **`object`**: a key for one record, or one stored object, wrapped by the domain's
 *   key, or by a subject's key when it belongs to exactly one subject. It then names that subject too.
 * - **`lookup`**: a key that makes one field's lookup tokens (HMAC), wrapped by the domain's key. It
 *   never encrypts.
 *
 * `uses_reserved` counts the encryptions processes have reserved under a key, in blocks, before
 * making them (§2). It never goes down, so what a stopped process reserved stays counted.
 *
 * Rows are never deleted: the runtime role holds no `DELETE` (`database/privileges.ts`). A
 * **destroyed** key keeps its row as a tombstone, without its material and without its subject or
 * record, so what it encrypted reads as *shredded* and the tombstone does not say whose it was.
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
    /** Whose data the key protects, for a subject key and for a record's or object's key under one.
     * Opaque ids the owner chose, and null again once the key is destroyed. */
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    /** The record, or the stored object. Null again once the key is destroyed. */
    recordId: text("record_id"),
    /** A lookup key's field. */
    fieldId: text("field_id"),
    version: integer("version").notNull(),
    algorithm: text("algorithm").notNull(),
    /** `active`; `retired`: it still decrypts, and no longer encrypts; or `destroyed`. */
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
    /** Set once its destruction is decided, until it is destroyed (ADR 0168 §3): a legal hold placed
     * from then on comes too late. */
    destroyingAt: timestamp("destroying_at", { withTimezone: true }),
    destroyedAt: timestamp("destroyed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("ekklesia_core_key_version_uidx")
      .on(table.purpose, table.owner, table.domain, table.dataClass, table.version)
      .where(sql`${table.purpose} in ('domain', 'data')`),
    uniqueIndex("ekklesia_core_key_active_uidx")
      .on(table.purpose, table.owner, table.domain, table.dataClass)
      .where(sql`${table.purpose} in ('domain', 'data') and ${table.state} = 'active'`),
    uniqueIndex("ekklesia_core_key_root_version_uidx")
      .on(table.version)
      .where(sql`${table.purpose} = 'root'`),
    uniqueIndex("ekklesia_core_key_root_active_uidx")
      .on(table.purpose)
      .where(sql`${table.purpose} = 'root' and ${table.state} = 'active'`),
    uniqueIndex("ekklesia_core_key_subject_active_uidx")
      .on(table.owner, table.domain, table.dataClass, table.subjectType, table.subjectId)
      .where(sql`${table.purpose} = 'subject' and ${table.state} = 'active'`),
    uniqueIndex("ekklesia_core_key_record_active_uidx")
      .on(table.purpose, table.owner, table.domain, table.dataClass, table.recordId)
      .where(sql`${table.purpose} in ('record', 'object') and ${table.state} = 'active'`),
    uniqueIndex("ekklesia_core_key_lookup_active_uidx")
      .on(table.owner, table.domain, table.dataClass, table.fieldId)
      .where(sql`${table.purpose} = 'lookup' and ${table.state} = 'active'`),
    // Destroying a subject finds every key of theirs, whatever its purpose or state.
    index("ekklesia_core_key_subject_idx")
      .on(table.owner, table.domain, table.dataClass, table.subjectType, table.subjectId)
      .where(sql`${table.subjectId} is not null`),
    index("ekklesia_core_key_record_idx")
      .on(table.owner, table.domain, table.dataClass, table.recordId)
      .where(sql`${table.recordId} is not null`),
    index("ekklesia_core_key_wrapped_by_idx").on(table.wrappedBy),
    // Every branch below is written so it is never NULL: a CHECK that evaluates to NULL passes.
    check(
      "ekklesia_core_key_shape_check",
      sql`(${table.purpose} = 'root' and ${table.owner} is null and ${table.domain} is null and ${table.dataClass} is null and ${table.wrappedBy} is null and ${table.wrappedKey} is null and ${table.checkValue} is null and ${table.provider} is not null and ${table.fingerprint} is not null and ${table.state} <> 'destroyed') or (${table.purpose} in ('domain', 'data', 'subject', 'record', 'object', 'lookup') and ${table.owner} is not null and ${table.domain} is not null and ${table.dataClass} is not null and ${table.wrappedBy} is not null and (${table.wrappedKey} is not null) = (${table.state} <> 'destroyed') and (${table.checkValue} is not null) = (${table.purpose} = 'domain' and ${table.state} <> 'destroyed') and ${table.provider} is null and ${table.fingerprint} is null)`,
    ),
    // Whose data a key protects: exactly what its purpose needs while it exists, and nothing once it
    // is destroyed (ADR 0081 §3).
    check(
      "ekklesia_core_key_reference_check",
      sql`(${table.subjectType} is null) = (${table.subjectId} is null) and (${table.subjectId} is null or (${table.purpose} in ('subject', 'record', 'object') and ${table.state} <> 'destroyed')) and (${table.subjectId} is not null or ${table.purpose} <> 'subject' or ${table.state} = 'destroyed') and (${table.recordId} is not null) = (${table.purpose} in ('record', 'object') and ${table.state} <> 'destroyed') and (${table.fieldId} is not null) = (${table.purpose} = 'lookup')`,
    ),
    check(
      "ekklesia_core_key_reference_text_check",
      sql`(${table.subjectType} is null or (${table.subjectType} ~ '^[a-z][a-z0-9-]*$' and char_length(${table.subjectType}) <= 50)) and (${table.subjectId} is null or char_length(${table.subjectId}) between 1 and 200) and (${table.recordId} is null or char_length(${table.recordId}) between 1 and 200) and (${table.fieldId} is null or (${table.fieldId} ~ '^[a-z][a-z0-9-]*([.][a-z][a-z0-9-]*)*$' and char_length(${table.fieldId}) <= 100))`,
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
    check(
      "ekklesia_core_key_algorithm_check",
      sql`${table.algorithm} = case when ${table.purpose} = 'lookup' then 'hmac-sha-256' else 'aes-256-gcm' end`,
    ),
    check("ekklesia_core_key_version_check", sql`${table.version} >= 1`),
    check(
      "ekklesia_core_key_state_check",
      sql`(${table.state} = 'active' and ${table.retiredAt} is null and ${table.destroyedAt} is null) or (${table.state} = 'retired' and ${table.retiredAt} is not null and ${table.destroyedAt} is null) or (${table.state} = 'destroyed' and ${table.destroyedAt} is not null)`,
    ),
    check(
      "ekklesia_core_key_destroying_check",
      sql`${table.destroyingAt} is null or (${table.purpose} in ('subject', 'record', 'object') and ${table.state} <> 'destroyed')`,
    ),
    // ADR 0081 §2: at most 2^30 encryptions under one key, whatever a process asks for.
    check(
      "ekklesia_core_key_uses_check",
      sql`${table.usesReserved} between 0 and 1073741824 and (${table.purpose} in ('data', 'subject', 'record', 'object') or ${table.usesReserved} = 0)`,
    ),
  ],
);

/**
 * The deletions whose keys must be destroyed (ADR 0083 §1). A deletion adds its row in its own
 * transaction, so a deletion that rolls back leaves nothing here. After it commits, a worker checks
 * legal holds again and decides it, then enters each key in the destroyed-key ledger, erases it, and
 * completes the row.
 *
 * **A row never says whose keys they are**, or of which kind of record: that is sealed
 * (`destruction-seal.ts`), and gone once the row is complete. Its token follows soon after.
 *
 * It is a row of its own, not a mark on the key's row, so that a deletion never holds a lock that
 * other key work waits for.
 */
export const ekklesiaCoreKeyDestruction = pgTable(
  "ekklesia_core_key_destruction",
  {
    id: uuid("id").primaryKey(),
    /** The same for the same data, so that it is asked for once, and gets no new key: until its keys
     * are gone, and for a while after (`DELETION_REMEMBERED_MS`). */
    token: text("token"),
    /** What is destroyed, every key of one subject, one record, or one stored object, and the id of
     * the deletion that asked. */
    sealedTarget: text("sealed_target"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).defaultNow().notNull(),
    /** Set while a legal hold covers the data: the keys stay until it is released. */
    heldAt: timestamp("held_at", { withTimezone: true }),
    /** Set once no hold covered the data, just before its keys are entered in the ledger. It is never
     * asked again: from here on the destruction only goes forward (ADR 0168 §3). */
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    keysDestroyed: integer("keys_destroyed"),
  },
  (table) => [
    uniqueIndex("ekklesia_core_key_destruction_token_uidx").on(table.token),
    check(
      "ekklesia_core_key_destruction_sealed_check",
      sql`(${table.token} is not null or ${table.completedAt} is not null) and (${table.sealedTarget} is null) = (${table.completedAt} is not null) and (${table.token} is null or ${table.token} like 'ekt1.%') and (${table.sealedTarget} is null or ${table.sealedTarget} like 'ekx1.%')`,
    ),
    check(
      "ekklesia_core_key_destruction_state_check",
      sql`(${table.keysDestroyed} is not null) = (${table.completedAt} is not null) and coalesce(${table.keysDestroyed}, 0) >= 0 and (${table.decidedAt} is null or ${table.heldAt} is null) and (${table.completedAt} is null or ${table.decidedAt} is not null)`,
    ),
  ],
);

/**
 * The database's copy of the destroyed-key ledger (ADR 0081 §9): one row per entry, holding the
 * ledger's own line. **Never authoritative**, because a restore takes it back in time: the ledger is
 * the file in the host's key directory, and this copy is made to match it.
 */
export const ekklesiaCoreDestroyedKey = pgTable(
  "ekklesia_core_destroyed_key",
  {
    seq: bigint("seq", { mode: "number" }).primaryKey(),
    /** Null for the entry that records an accepted gap. */
    keyId: uuid("key_id"),
    entry: text("entry").notNull(),
  },
  (table) => [
    index("ekklesia_core_destroyed_key_key_idx").on(table.keyId),
    check(
      "ekklesia_core_destroyed_key_entry_check",
      sql`${table.seq} >= 1 and char_length(${table.entry}) between 1 and 1000`,
    ),
  ],
);

/**
 * Re-encryption jobs (ADR 0081 §7 and §9): moving one field's stored values from keys that no longer
 * encrypt to the current ones, in batches. The position is saved in the transaction that replaces a
 * batch, so an interrupted job continues where it was.
 */
export const ekklesiaCoreReencryptionJob = pgTable(
  "ekklesia_core_reencryption_job",
  {
    id: uuid("id").primaryKey(),
    owner: text("owner").notNull(),
    domain: text("domain").notNull(),
    dataClass: text("data_class").notNull(),
    fieldId: text("field_id").notNull(),
    /** The last record read, or null at the start and once the job is done. */
    position: text("position"),
    examined: bigint("examined", { mode: "number" }).notNull().default(0),
    reencrypted: bigint("reencrypted", { mode: "number" }).notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("ekklesia_core_reencryption_job_running_uidx")
      .on(table.owner, table.domain, table.dataClass, table.fieldId)
      .where(sql`${table.completedAt} is null`),
    check(
      "ekklesia_core_reencryption_job_counts_check",
      sql`${table.reencrypted} between 0 and ${table.examined} and (${table.completedAt} is null or ${table.position} is null)`,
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
  ekklesiaCoreDestroyedKey,
  ekklesiaCoreEncryptionSetup,
  ekklesiaCoreKey,
  ekklesiaCoreKeyDestruction,
  ekklesiaCoreReencryptionJob,
});
