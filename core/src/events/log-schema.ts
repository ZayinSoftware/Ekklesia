import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * The platform event log's tables (ADR 0075 §3 and slice 2, as amended by ADR 0085 §2 and §3; Stage 2
 * implementation plan, task 10). Core owns them; `core/drizzle/0013_event_log.sql` creates them with
 * the capture and refusal triggers that are the only way anything is written to them in task 10.
 *
 * - **Appending.** Only `ekklesia_core_event_capture_user()`, a `SECURITY DEFINER` trigger function on
 *   `ekklesia_core_user`, appends. There is no callable append function (ADR 0085 §2). The runtime role
 *   holds `SELECT` on every table here and nothing else (`core/src/database/privileges.ts`).
 * - **Delivery state.** The consumer, deferred-stream, and delivery tables are created now, empty
 *   except for the delivery row, so the dispatcher (task 11) builds on a fixed shape. Nothing writes a
 *   consumer or a deferred stream until task 11's fenced Core functions exist (ADR 0085 §4).
 * - **`TRUNCATE`** of every table here, and of `ekklesia_core_user`, is refused by `ENABLE ALWAYS`
 *   triggers (ADR 0085 §3).
 */

/** PostgreSQL's 64-bit transaction id (`pg_current_xact_id()`), as decimal text. */
const xid8 = customType<{ data: string; driverData: string }>({
  dataType: () => "xid8",
});

/** A stored snapshot (`pg_current_snapshot()`), as PostgreSQL's text form. */
const pgSnapshot = customType<{ data: string; driverData: string }>({
  dataType: () => "pg_snapshot",
});

/**
 * A stream key. `COLLATE "C"`, so `(stream, stream_version)` sorts the same on every server and the
 * unique index serves the snapshot reader's window order (`docs/development/snapshot-reader.md`).
 */
const streamKey = customType<{ data: string; driverData: string }>({
  dataType: () => 'text COLLATE "C"',
});

/**
 * One row per event (ADR 0075 §3, *What an event is*). `id` is the idempotency key. `stream_version`
 * is gap-free and in commit order within a stream, assigned from the stream head in the appending
 * transaction. `xid` is that transaction's id, for the snapshot reader only. `position` is an identity
 * value for indexing and display, never a cursor. `occurred_at` is the transaction's `now()`, and
 * informational only.
 */
export const ekklesiaCoreEvent = pgTable(
  "ekklesia_core_event",
  {
    position: bigint("position", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    id: uuid("id").notNull(),
    stream: streamKey("stream").notNull(),
    streamVersion: bigint("stream_version", { mode: "number" }).notNull(),
    xid: xid8("xid").notNull(),
    type: text("type").notNull(),
    version: integer("version").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true, precision: 6 }).notNull(),
    payload: jsonb("payload").notNull(),
  },
  (table) => [
    uniqueIndex("ekklesia_core_event_id_key").on(table.id),
    // A producer that bypassed the stream head fails loudly here instead of reordering a stream.
    uniqueIndex("ekklesia_core_event_stream_version_key").on(table.stream, table.streamVersion),
    index("ekklesia_core_event_xid_idx").on(table.xid),
    check("ekklesia_core_event_stream_version_check", sql`${table.streamVersion} >= 1`),
    check(
      "ekklesia_core_event_stream_check",
      sql`${table.stream} ~ '^[a-z][a-z0-9-]*:' and length(${table.stream}) between 3 and 200`,
    ),
    check(
      "ekklesia_core_event_type_check",
      sql`${table.type} ~ '^[a-z][a-z0-9-]*(\\.[a-z][a-z0-9-]*)+$' and length(${table.type}) <= 128`,
    ),
    check("ekklesia_core_event_version_check", sql`${table.version} between 1 and 1000`),
    check(
      "ekklesia_core_event_payload_check",
      sql`jsonb_typeof(${table.payload}) = 'object' and octet_length(${table.payload}::text) <= 1024`,
    ),
  ],
);

/**
 * One row per stream: the last version appended to it. Never pruned, so a stream's versions never
 * restart (ADR 0075 §3, *Ordering*). The appending transaction holds its row lock until it commits,
 * which is what puts a stream's versions in commit order.
 */
export const ekklesiaCoreEventStream = pgTable(
  "ekklesia_core_event_stream",
  {
    stream: streamKey("stream").primaryKey(),
    lastVersion: bigint("last_version", { mode: "number" }).notNull(),
  },
  (table) => [
    check("ekklesia_core_event_stream_last_version_check", sql`${table.lastVersion} >= 1`),
  ],
);

/**
 * One row per consumer: one subscription of one module, keyed by module id and subscription id, not
 * by module version (ADR 0075 §3, *Consumers and their persisted state*). `id` is the claim's advisory
 * lock key. The four cursor columns are the snapshot reader's fixed ones. `state`, its reason, and the
 * retry bookkeeping are ADR 0075's and ADR 0085 §5's. A new consumer starts `reconciling` (ADR 0075
 * §3, *Reconciliation*). Task 11 writes these rows, only through its fenced Core functions.
 */
export const ekklesiaCoreEventConsumer = pgTable(
  "ekklesia_core_event_consumer",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    moduleId: text("module_id").notNull(),
    subscriptionId: text("subscription_id").notNull(),
    doneSnapshot: pgSnapshot("done_snapshot"),
    targetSnapshot: pgSnapshot("target_snapshot"),
    windowKey: jsonb("window_key"),
    generation: bigint("generation", { mode: "number" }).notNull().default(0),
    state: text("state").notNull().default("reconciling"),
    pauseReason: text("pause_reason"),
    stateSince: timestamp("state_since", { withTimezone: true }).defaultNow().notNull(),
    reconcileHead: pgSnapshot("reconcile_head"),
    reconcileAttempts: integer("reconcile_attempts").notNull().default(0),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    // Task 11 (migration 0014): the state a pause returns to, an operator's pending request to
    // reconcile, and the reconciler's last sanitized failure code.
    pausedState: text("paused_state"),
    reconcileRequestedAt: timestamp("reconcile_requested_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
  },
  (table) => [
    uniqueIndex("ekklesia_core_event_consumer_subscription_key").on(
      table.moduleId,
      table.subscriptionId,
    ),
    check(
      "ekklesia_core_event_consumer_module_check",
      sql`${table.moduleId} ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and length(${table.moduleId}) <= 64`,
    ),
    check(
      "ekklesia_core_event_consumer_subscription_check",
      sql`${table.subscriptionId} ~ '^[a-z][a-z0-9._-]*$' and length(${table.subscriptionId}) <= 128`,
    ),
    check(
      "ekklesia_core_event_consumer_state_check",
      sql`(${table.state} in ('delivering', 'reconciling') and ${table.pauseReason} is null) or (${table.state} = 'paused' and ${table.pauseReason} in ('failing', 'deferred-limit', 'operator'))`,
    ),
    check(
      "ekklesia_core_event_consumer_counters_check",
      sql`${table.generation} >= 0 and ${table.reconcileAttempts} >= 0 and ${table.consecutiveFailures} >= 0`,
    ),
    check(
      "ekklesia_core_event_consumer_paused_state_check",
      sql`(${table.state} = 'paused') = (${table.pausedState} is not null) and (${table.pausedState} is null or ${table.pausedState} in ('delivering', 'reconciling'))`,
    ),
    check(
      "ekklesia_core_event_consumer_error_check",
      sql`${table.lastErrorCode} is null or ${table.lastErrorCode} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
  ],
);

/**
 * One row per failing stream per consumer, never one per event (ADR 0075 §3, *Per deferred stream*):
 * the versions the main pass has passed and this consumer has not handled. The error is a sanitized
 * code only, never a message. `reconciliation-required` is ADR 0085 §5's version bound and ADR 0075's
 * time ceiling. Task 11 writes these rows, only through its fenced Core functions.
 */
export const ekklesiaCoreEventDeferredStream = pgTable(
  "ekklesia_core_event_deferred_stream",
  {
    consumerId: integer("consumer_id").notNull(),
    stream: streamKey("stream").notNull(),
    fromVersion: bigint("from_version", { mode: "number" }).notNull(),
    throughVersion: bigint("through_version", { mode: "number" }).notNull(),
    state: text("state").notNull(),
    stateSince: timestamp("state_since", { withTimezone: true }).defaultNow().notNull(),
    attempts: integer("attempts").notNull().default(0),
    firstFailureAt: timestamp("first_failure_at", { withTimezone: true }).notNull(),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    // Task 11 (migration 0014): for a stream in scoped reconciliation, the last version of its
    // stream that had committed when the reconciler began. Versions after it are still owed.
    reconcileThroughVersion: bigint("reconcile_through_version", { mode: "number" }),
  },
  (table) => [
    primaryKey({
      columns: [table.consumerId, table.stream],
      name: "ekklesia_core_event_deferred_stream_pkey",
    }),
    foreignKey({
      columns: [table.consumerId],
      foreignColumns: [ekklesiaCoreEventConsumer.id],
      name: "ekklesia_core_event_deferred_stream_consumer_fk",
    }),
    check(
      "ekklesia_core_event_deferred_stream_versions_check",
      sql`${table.fromVersion} >= 1 and ${table.fromVersion} <= ${table.throughVersion}`,
    ),
    check(
      "ekklesia_core_event_deferred_stream_state_check",
      sql`${table.state} in ('retrying', 'parked', 'reconciliation-required')`,
    ),
    check("ekklesia_core_event_deferred_stream_attempts_check", sql`${table.attempts} >= 0`),
    check(
      "ekklesia_core_event_deferred_stream_reconcile_check",
      sql`${table.reconcileThroughVersion} is null or (${table.state} = 'reconciliation-required' and ${table.reconcileThroughVersion} >= 0)`,
    ),
    check(
      "ekklesia_core_event_deferred_stream_error_check",
      sql`${table.lastErrorCode} is null or ${table.lastErrorCode} ~ '^[a-z][a-z0-9-]{0,63}$'`,
    ),
  ],
);

/**
 * The installation-wide delivery state, one row (ADR 0075 slice 2): `latest_snapshot`, the most
 * recent snapshot the dispatcher recorded, which restore check A compares the appending transaction
 * with; the durable *restore detected* marker check A sets; and the re-baseline counter Doctor reports.
 * Only the capture function writes it in task 10, and only the marker.
 */
export const ekklesiaCoreEventDelivery = pgTable(
  "ekklesia_core_event_delivery",
  {
    id: text("id").primaryKey().default("singleton"),
    latestSnapshot: pgSnapshot("latest_snapshot"),
    restoreDetectedAt: timestamp("restore_detected_at", { withTimezone: true }),
    rebaselineCount: bigint("rebaseline_count", { mode: "number" }).notNull().default(0),
    // Task 11 (migration 0014): the retention snapshot the last pruning run deleted through
    // (ADR 0075 §3, *Retention*). A consumer whose `done` does not cover it is expired.
    prunedThrough: pgSnapshot("pruned_through"),
  },
  (table) => [
    check("ekklesia_core_event_delivery_singleton_check", sql`${table.id} = 'singleton'`),
    check("ekklesia_core_event_delivery_rebaseline_check", sql`${table.rebaselineCount} >= 0`),
  ],
);

/**
 * The snapshots retention prunes by (ADR 0075 §3, *Retention*): `pg_current_snapshot()`, recorded
 * periodically with the database's own clock. Pruning deletes the events visible in the newest one
 * older than the retention window. Written only by Core's definer functions (task 11).
 */
export const ekklesiaCoreEventRetentionSnapshot = pgTable(
  "ekklesia_core_event_retention_snapshot",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    snapshot: pgSnapshot("snapshot").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("ekklesia_core_event_retention_snapshot_recorded_idx").on(table.recordedAt)],
);
