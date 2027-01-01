import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  cidr,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * The security audit's tables (ADR 0080 §2 and §6; Stage 2 implementation plan, task 8).
 *
 * Core owns them. Records reach `ekklesia_core_security_audit` only through its one SQL append
 * function, `ekklesia_core_security_audit_append(jsonb)` (`core/drizzle/0011_security_audit.sql`);
 * Core's code reaches that function only through the writer (`./writer.ts`). Refusal triggers, set
 * `ENABLE ALWAYS`, refuse every update, delete, and truncate of a record, a link, the recorded
 * function hashes, and the installation identifier, and every write to the frozen
 * `ekklesia_core_authorization_audit`. The append-only property is **enforced against mistakes and
 * cooperating code**, and only **detected** otherwise: the database role that owns these tables can
 * still disable a trigger (ADR 0080 §6, layer 2), which `pnpm doctor` and the sealer report.
 *
 * There is deliberately no `justification` column. ADR 0081 requires justifications to be sealed
 * under `core:audit.justification` (plan task 52), and a sealed record is never re-encrypted, so a
 * plaintext one written now would stay plaintext. The append function refuses one.
 */

/** PostgreSQL's 64-bit transaction id (`pg_current_xact_id()`), as decimal text. */
const xid8 = customType<{ data: string; driverData: string }>({
  dataType: () => "xid8",
});

/** A stored snapshot (`pg_current_snapshot()`), as PostgreSQL's text form. */
const pgSnapshot = customType<{ data: string; driverData: string }>({
  dataType: () => "pg_snapshot",
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/**
 * Core's one installation identifier (ADR 0077 §5: "Core generates it once, a random UUID"). The
 * audit chain's first link is derived from it, so a chain cannot be spliced in from another
 * installation (ADR 0080 §6). It is created by the audit migration because the chain needs it
 * first; recovery (plan task 25) reads the same row. A restored dump keeps it, which is correct: a
 * restore is the same installation.
 */
export const ekklesiaCoreInstallation = pgTable(
  "ekklesia_core_installation",
  {
    id: text("id").primaryKey().default("singleton"),
    installationId: uuid("installation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [check("ekklesia_core_installation_singleton_check", sql`${table.id} = 'singleton'`)],
);

/**
 * One row per record, version 1 of ADR 0080 §2's envelope. `position` is the order the sealer's
 * snapshot reader reads a window in (ADR 0080 §6, "in window order, then by position"); it is not
 * the chain's order, which is the link's gap-free `seq`. `xid` is the appending transaction's id,
 * for the reader only, and is never part of a record's hash.
 */
export const ekklesiaCoreSecurityAudit = pgTable(
  "ekklesia_core_security_audit",
  {
    position: bigint("position", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    id: uuid("id").notNull(),
    xid: xid8("xid").notNull(),
    envelopeVersion: smallint("envelope_version").notNull(),
    imported: boolean("imported").notNull().default(false),
    source: text("source").notNull(),
    moduleId: text("module_id"),
    category: text("category").notNull(),
    action: text("action").notNull(),
    actionVersion: integer("action_version").notNull(),
    outcome: text("outcome").notNull(),
    reasonCode: text("reason_code"),
    actorKind: text("actor_kind").notNull(),
    actorId: text("actor_id"),
    authority: text("authority"),
    actorSessionId: text("actor_session_id"),
    operatorLabel: text("operator_label"),
    operatorSystemUser: text("operator_system_user"),
    targetKind: text("target_kind"),
    targetId: text("target_id"),
    subjectAccountId: text("subject_account_id"),
    permissionId: text("permission_id"),
    scope: text("scope"),
    protectionLevel: text("protection_level"),
    metadata: jsonb("metadata").notNull(),
    correlationId: text("correlation_id"),
    causedBy: uuid("caused_by"),
    clientNetwork: cidr("client_network"),
    clientKind: text("client_kind"),
    retentionClass: text("retention_class").notNull(),
    idempotencyKey: text("idempotency_key"),
    occurredAt: timestamp("occurred_at", { withTimezone: true, precision: 6 }).notNull(),
  },
  (table) => [
    uniqueIndex("ekklesia_core_security_audit_id_key").on(table.id),
    index("ekklesia_core_security_audit_xid_idx").on(table.xid),
    index("ekklesia_core_security_audit_subject_idx").on(table.subjectAccountId),
    uniqueIndex("ekklesia_core_security_audit_idempotency_key")
      .on(table.source, sql`coalesce(${table.moduleId}, '')`, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    // Dashboard mail's send gate (ADR 0107, D3): the newest applied mail change, in one lookup on
    // every send. Only Core's applied `settings.mail.update.result` records are in it.
    index("ekklesia_core_security_audit_mail_applied_idx")
      .on(table.position)
      .where(
        sql`${table.source} = 'core' and ${table.action} = 'settings.mail.update.result' and ${table.outcome} = 'succeeded'`,
      ),
    check("ekklesia_core_security_audit_envelope_check", sql`${table.envelopeVersion} = 1`),
    check(
      "ekklesia_core_security_audit_source_check",
      sql`(${table.source} = 'core' and ${table.moduleId} is null) or (${table.source} = 'module' and ${table.moduleId} ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and ${table.category} = 'module' and starts_with(${table.action}, ${table.moduleId} || '.'))`,
    ),
    check(
      "ekklesia_core_security_audit_category_check",
      sql`${table.category} in ('authentication', 'account', 'administration', 'authorization', 'protected', 'emergency', 'enrollment', 'device', 'module', 'platform', 'audit')`,
    ),
    check(
      "ekklesia_core_security_audit_action_check",
      sql`${table.action} ~ '^[a-z][a-z0-9_-]*(\\.[a-z][a-z0-9_-]*)+$' and length(${table.action}) <= 128`,
    ),
    check(
      "ekklesia_core_security_audit_action_version_check",
      sql`${table.actionVersion} between 1 and 1000`,
    ),
    check(
      "ekklesia_core_security_audit_outcome_check",
      sql`(${table.outcome} = 'succeeded' and ${table.reasonCode} is null) or (${table.outcome} in ('refused', 'failed') and ${table.reasonCode} ~ '^[a-z][a-z0-9-]{0,63}$')`,
    ),
    check(
      "ekklesia_core_security_audit_actor_check",
      sql`${table.actorKind} in ('account', 'device', 'operator', 'system', 'module', 'anonymous', 'database') and (${table.actorId} is null or length(${table.actorId}) between 1 and 200)`,
    ),
    check(
      "ekklesia_core_security_audit_authority_check",
      sql`${table.authority} is null or ${table.authority} in ('role', 'grant', 'relationship', 'request', 'emergency', 'recovery', 'setup', 'operator', 'self')`,
    ),
    check(
      "ekklesia_core_security_audit_operator_check",
      sql`(${table.operatorLabel} is null and ${table.operatorSystemUser} is null) or (${table.actorKind} = 'operator' and coalesce(length(${table.operatorLabel}), 1) between 1 and 200 and coalesce(length(${table.operatorSystemUser}), 1) between 1 and 200)`,
    ),
    check(
      "ekklesia_core_security_audit_target_check",
      sql`(${table.targetKind} is null and ${table.targetId} is null) or (${table.targetKind} in ('account', 'role', 'assignment', 'grant', 'permission', 'invitation', 'access-request', 'emergency-grant', 'appointment', 'custodianship-gap', 'device', 'pairing-request', 'room', 'module', 'module-configuration', 'installation', 'audit') and (${table.targetId} is null or length(${table.targetId}) between 1 and 200))`,
    ),
    check(
      "ekklesia_core_security_audit_identifiers_check",
      sql`(${table.actorSessionId} is null or length(${table.actorSessionId}) between 1 and 200) and (${table.subjectAccountId} is null or length(${table.subjectAccountId}) between 1 and 200) and (${table.permissionId} is null or length(${table.permissionId}) between 1 and 200) and (${table.scope} is null or length(${table.scope}) between 1 and 200) and (${table.idempotencyKey} is null or length(${table.idempotencyKey}) between 1 and 200)`,
    ),
    check(
      "ekklesia_core_security_audit_protection_level_check",
      sql`${table.protectionLevel} is null or ${table.protectionLevel} in ('public', 'internal', 'sensitive', 'safeguarding')`,
    ),
    check(
      "ekklesia_core_security_audit_metadata_check",
      sql`jsonb_typeof(${table.metadata}) = 'object' and octet_length(${table.metadata}::text) <= 2048`,
    ),
    check(
      "ekklesia_core_security_audit_correlation_check",
      sql`${table.correlationId} is null or ${table.correlationId} ~ '^[A-Za-z0-9._:-]{1,64}$'`,
    ),
    check(
      "ekklesia_core_security_audit_client_check",
      sql`(${table.clientNetwork} is null or (family(${table.clientNetwork}) = 4 and masklen(${table.clientNetwork}) = 24) or (family(${table.clientNetwork}) = 6 and masklen(${table.clientNetwork}) = 56)) and (${table.clientKind} is null or length(${table.clientKind}) between 1 and 64)`,
    ),
    check(
      "ekklesia_core_security_audit_retention_check",
      sql`${table.retentionClass} in ('routine', 'failure-detail', 'administrative', 'protected')`,
    ),
  ],
);

/**
 * The sealed chain: one row per sealed record, `seq` 1, 2, 3, … with no gap (ADR 0080 §6).
 * `link_hash = SHA-256(prev_link_hash ‖ seq ‖ record_hash)`, the first `prev_link_hash` derived from
 * the installation identifier. `record_id` deliberately has no foreign key: pruning (a later slice)
 * removes records by policy and keeps their links, so the verifier can tell pruned from missing.
 * Links are never pruned.
 */
export const ekklesiaCoreSecurityAuditLink = pgTable(
  "ekklesia_core_security_audit_link",
  {
    seq: bigint("seq", { mode: "number" }).primaryKey(),
    recordId: uuid("record_id").notNull(),
    retentionClass: text("retention_class").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true, precision: 6 }).notNull(),
    recordHash: bytea("record_hash").notNull(),
    prevLinkHash: bytea("prev_link_hash").notNull(),
    linkHash: bytea("link_hash").notNull(),
    sealedAt: timestamp("sealed_at", { withTimezone: true, precision: 6 }).notNull(),
  },
  (table) => [
    uniqueIndex("ekklesia_core_security_audit_link_record_key").on(table.recordId),
    check("ekklesia_core_security_audit_link_seq_check", sql`${table.seq} >= 1`),
    check(
      "ekklesia_core_security_audit_link_hash_check",
      sql`octet_length(${table.recordHash}) = 32 and octet_length(${table.prevLinkHash}) = 32 and octet_length(${table.linkHash}) = 32`,
    ),
    check(
      "ekklesia_core_security_audit_link_retention_check",
      sql`${table.retentionClass} in ('routine', 'failure-detail', 'administrative', 'protected')`,
    ),
  ],
);

/**
 * The sealer's progress: one row, read and written only through Core's shared snapshot-window
 * reader (`core/src/events/`, plan task 7). `reader` is its identity column; `done_snapshot`,
 * `target_snapshot`, `window_key`, and `generation` are the reader's four fixed columns. The sealer
 * starts at the beginning of history, `1:1:`. `latest_snapshot` is the newest window target, for
 * restore check B; `restore_detected_at` is the durable marker restore check A sets from inside the
 * append function (ADR 0075 §3, ADR 0080 §7).
 */
export const ekklesiaCoreSecurityAuditSealer = pgTable(
  "ekklesia_core_security_audit_sealer",
  {
    reader: text("reader").primaryKey(),
    doneSnapshot: pgSnapshot("done_snapshot"),
    targetSnapshot: pgSnapshot("target_snapshot"),
    windowKey: jsonb("window_key"),
    generation: bigint("generation", { mode: "number" }).notNull().default(0),
    latestSnapshot: pgSnapshot("latest_snapshot"),
    restoreDetectedAt: timestamp("restore_detected_at", { withTimezone: true }),
  },
  (table) => [
    check("ekklesia_core_security_audit_sealer_reader_check", sql`${table.reader} = 'sealer'`),
  ],
);

/**
 * The digest of every audit function, recorded by the migration that created it (ADR 0080 §6,
 * layer 2). `pnpm doctor` and the sealer recompute each digest and stop sealing on a mismatch.
 */
export const ekklesiaCoreSecurityAuditFunction = pgTable(
  "ekklesia_core_security_audit_function",
  {
    name: text("name").primaryKey(),
    definitionSha256: text("definition_sha256").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      "ekklesia_core_security_audit_function_digest_check",
      sql`${table.definitionSha256} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);

/**
 * The consistency baseline (ADR 0086 §5): the security state that existed when migration 0017 first
 * gave it records, so the consistency check (ADR 0080 §6) does not report it as missing its creation
 * record. One row per legacy row: `device` (a device id) or `module-decision` (a module id). The
 * migration inserts the rows before it creates the triggers that refuse every later insert, update,
 * delete, and truncate, and records their count and digest in one sealed
 * `audit.consistency.baseline` record that verification compares the table with. Nothing created
 * after the migration can ever be added.
 */
export const ekklesiaCoreSecurityAuditBaseline = pgTable(
  "ekklesia_core_security_audit_baseline",
  {
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.key] }),
    check(
      "ekklesia_core_security_audit_baseline_kind_check",
      sql`${table.kind} in ('device', 'module-decision')`,
    ),
  ],
);

/**
 * The checkpoints (ADR 0080 §6; Stage 2 implementation plan, task 12): one row per checkpoint the
 * audit worker made, in `number` order. Each names a sealed link (`seq`, `link_hash`), the worker's
 * time (`at`, which it chose and signed, at microsecond precision), and, when a signing key is
 * configured, the key's fingerprint and the Ed25519 signature over the installation, `seq`,
 * `link_hash`, `at`, and `key_id` (`core/src/audit/checkpoint-format.ts`). The private key is never
 * here. Rows are inserted only by `ekklesia_core_security_audit_record_checkpoint`, which checks the
 * worker's claim and that the link exists; triggers refuse every update, delete, and truncate.
 *
 * A checkpoint here proves nothing about completeness: whoever removes the newest records can remove
 * the newest checkpoints too. Only an anchor kept outside the database can (ADR 0080 §6).
 */
export const ekklesiaCoreSecurityAuditCheckpoint = pgTable(
  "ekklesia_core_security_audit_checkpoint",
  {
    number: bigint("number", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    linkHash: bytea("link_hash").notNull(),
    at: timestamp("at", { withTimezone: true, precision: 6 }).notNull(),
    keyId: text("key_id"),
    signature: bytea("signature"),
    recordedAt: timestamp("recorded_at", { withTimezone: true, precision: 6 }).notNull(),
  },
  (table) => [
    uniqueIndex("ekklesia_core_security_audit_checkpoint_seq_at_key").on(table.seq, table.at),
    check("ekklesia_core_security_audit_checkpoint_seq_check", sql`${table.seq} >= 1`),
    check(
      "ekklesia_core_security_audit_checkpoint_hash_check",
      sql`octet_length(${table.linkHash}) = 32`,
    ),
    check(
      "ekklesia_core_security_audit_checkpoint_signature_check",
      sql`(${table.keyId} is null and ${table.signature} is null) or (${table.keyId} ~ '^[0-9a-f]{64}$' and octet_length(${table.signature}) = 64)`,
    ),
  ],
);

/**
 * The audit worker's claim (ADR 0075 §3's claim and fencing, for the checkpointer): one row, whose
 * `generation` the worker's claim function increments while its session holds the checkpointer's
 * advisory lock. A checkpoint is recorded only under the current generation, so a worker that lost
 * its claim cannot record one.
 */
export const ekklesiaCoreSecurityAuditCheckpointer = pgTable(
  "ekklesia_core_security_audit_checkpointer",
  {
    id: text("id").primaryKey().default("singleton"),
    generation: bigint("generation", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    check(
      "ekklesia_core_security_audit_checkpointer_singleton_check",
      sql`${table.id} = 'singleton'`,
    ),
    check(
      "ekklesia_core_security_audit_checkpointer_generation_check",
      sql`${table.generation} >= 0`,
    ),
  ],
);

export const securityAuditSchema = {
  installation: ekklesiaCoreInstallation,
  securityAudit: ekklesiaCoreSecurityAudit,
  securityAuditBaseline: ekklesiaCoreSecurityAuditBaseline,
  securityAuditCheckpoint: ekklesiaCoreSecurityAuditCheckpoint,
  securityAuditCheckpointer: ekklesiaCoreSecurityAuditCheckpointer,
  securityAuditFunction: ekklesiaCoreSecurityAuditFunction,
  securityAuditLink: ekklesiaCoreSecurityAuditLink,
  securityAuditSealer: ekklesiaCoreSecurityAuditSealer,
};
