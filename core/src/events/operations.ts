import type { Pool } from "pg";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "../audit/writer.js";
import { EventDeliveryError, eventDeliveryErrorFrom } from "./delivery.js";
import { type SnapshotSession, withSnapshotTransaction } from "./session.js";

/**
 * Operator inspection and actions on event delivery (ADR 0075 §3, *Operator inspection*; ADR 0085
 * §4.6 and §5; plan task 11). Host commands only, never HTTP: `pnpm events:*`
 * (`core/src/cli/events.ts`) call these, and Doctor reads the same overview.
 *
 * **What authorizes an operator action, stated plainly** (ADR 0085 §4.6). Stage 2 has no authenticated
 * operator identity for host commands. Running one shows only that someone had shell access to the
 * host and its runtime database credential. Each action therefore:
 * - is explicit (named consumer, a reason, and for a skip the exact version being skipped, so a skip
 *   of a head that has changed since it was read is refused);
 * - writes its audit record in the same transaction as the change, through the transition itself, so
 *   it cannot commit without one; the record's operator label and system user are the caller's,
 *   **unverified** (ADR 0080 §2);
 * - never erases an obligation silently: a skip removes exactly one parked version and says so; a
 *   re-baseline sends every consumer to reconcile; nothing claims that events were delivered.
 */

export interface EventOperatorContext {
  /** A label the operator gives (`--operator`), unverified. */
  readonly operatorLabel?: string | undefined;
  /** The operating-system user the command ran as, unverified. */
  readonly systemUser?: string | undefined;
  readonly correlationId?: string | undefined;
}

export type EventConsumerState = "delivering" | "reconciling" | "paused";
export type EventPauseReason = "failing" | "deferred-limit" | "operator";
export type DeferredStreamState = "retrying" | "parked" | "reconciliation-required";

export interface DeferredStreamView {
  readonly stream: string;
  readonly fromVersion: number;
  readonly throughVersion: number;
  readonly state: DeferredStreamState;
  readonly since: string;
  readonly attempts: number;
  readonly firstFailureAt: string;
  readonly nextAttemptAt: string | null;
  readonly lastErrorCode: string | null;
}

export interface EventConsumerView {
  readonly id: number;
  readonly moduleId: string;
  readonly subscriptionId: string;
  readonly state: EventConsumerState;
  readonly pauseReason: EventPauseReason | null;
  /** What a pause returns to. */
  readonly pausedState: "delivering" | "reconciling" | null;
  readonly since: string;
  readonly expired: boolean;
  readonly reconcileRequested: boolean;
  readonly reconcileAttempts: number;
  readonly consecutiveFailures: number;
  readonly nextAttemptAt: string | null;
  readonly lastErrorCode: string | null;
  /** Committed events this consumer's `done` does not yet cover, counted up to `LAG_COUNT_LIMIT`;
   * null while it has no starting point (a new or reconciling consumer). An estimate (ADR 0075 §3):
   * deferred streams' owed events are counted separately. */
  readonly lag: number | null;
  readonly deferred: Readonly<Record<DeferredStreamState, number>>;
}

export interface EventDeliveryOverview {
  readonly installed: boolean;
  readonly deliveryStatePresent: boolean;
  readonly restoreDetected: boolean;
  readonly rebaselines: number;
  /** Seconds the oldest transaction visible to this role has been open, keeping the scan range wide. */
  readonly oldestTransactionSeconds: number | null;
  readonly consumers: readonly EventConsumerView[];
}

/** Lag is counted, never scanned without bound. */
export const LAG_COUNT_LIMIT = 10_000;

/** The reconciler's retry budget is the deferred stream's (ADR 0085 §5): past it, Doctor warns. */
export function reconcilerPastBudget(
  consumer: Pick<EventConsumerView, "state" | "reconcileAttempts">,
): boolean {
  return consumer.state === "reconciling" && consumer.reconcileAttempts >= 12;
}

const iso = (value: unknown): string | null =>
  value === null || value === undefined ? null : new Date(value as string).toISOString();

export async function readEventDeliveryOverview(
  session: SnapshotSession,
): Promise<EventDeliveryOverview> {
  const installed = await session.query<{ installed: boolean }>(
    "SELECT to_regclass('ekklesia_core_event_retention_snapshot') IS NOT NULL AS installed",
  );
  if (installed.rows[0]?.installed !== true) {
    return Object.freeze({
      installed: false,
      deliveryStatePresent: false,
      restoreDetected: false,
      rebaselines: 0,
      oldestTransactionSeconds: null,
      consumers: Object.freeze([]),
    });
  }
  const delivery = await session.query<{
    present: boolean;
    restored: boolean | null;
    rebaselines: string | null;
    oldest: string | null;
  }>(
    `SELECT d.id IS NOT NULL AS present, d.restore_detected_at IS NOT NULL AS restored,
            d.rebaseline_count::text AS rebaselines,
            (SELECT floor(extract(epoch FROM now() - min(a.xact_start)))::text
               FROM pg_stat_activity AS a
              WHERE a.datname = current_database() AND a.backend_xmin IS NOT NULL
                AND a.pid <> pg_backend_pid()) AS oldest
       FROM (SELECT 1) AS one
       LEFT JOIN ekklesia_core_event_delivery AS d ON d.id = 'singleton'`,
  );
  const consumers = await session.query<{
    id: number;
    module_id: string;
    subscription_id: string;
    state: EventConsumerState;
    pause_reason: EventPauseReason | null;
    paused_state: "delivering" | "reconciling" | null;
    state_since: string;
    expired: boolean;
    reconcile_requested: boolean;
    reconcile_attempts: number;
    consecutive_failures: number;
    next_attempt_at: string | null;
    last_error_code: string | null;
    lag: string | null;
    retrying: string;
    parked: string;
    reconciliation: string;
  }>(
    `SELECT c.id, c.module_id, c.subscription_id, c.state, c.pause_reason, c.paused_state,
            c.state_since, c.reconcile_requested_at IS NOT NULL AS reconcile_requested,
            c.reconcile_attempts, c.consecutive_failures, c.next_attempt_at, c.last_error_code,
            coalesce((SELECT d.pruned_through IS NOT NULL
                             AND (c.done_snapshot IS NULL
                                  OR pg_snapshot_xmax(d.pruned_through) > pg_snapshot_xmin(c.done_snapshot))
                        FROM ekklesia_core_event_delivery AS d WHERE d.id = 'singleton'), false) AS expired,
            CASE WHEN c.done_snapshot IS NULL THEN NULL ELSE (
              SELECT count(*)::text FROM (
                SELECT 1 FROM ekklesia_core_event AS e
                 WHERE e.xid >= pg_snapshot_xmin(c.done_snapshot)
                   AND NOT pg_visible_in_snapshot(e.xid, c.done_snapshot)
                 LIMIT ${LAG_COUNT_LIMIT}) AS behind) END AS lag,
            (SELECT count(*)::text FROM ekklesia_core_event_deferred_stream AS s
              WHERE s.consumer_id = c.id AND s.state = 'retrying') AS retrying,
            (SELECT count(*)::text FROM ekklesia_core_event_deferred_stream AS s
              WHERE s.consumer_id = c.id AND s.state = 'parked') AS parked,
            (SELECT count(*)::text FROM ekklesia_core_event_deferred_stream AS s
              WHERE s.consumer_id = c.id AND s.state = 'reconciliation-required') AS reconciliation
       FROM ekklesia_core_event_consumer AS c
      ORDER BY c.module_id, c.subscription_id`,
  );
  const row = delivery.rows[0];
  return Object.freeze({
    installed: true,
    deliveryStatePresent: row?.present === true,
    restoreDetected: row?.restored === true,
    rebaselines: Number(row?.rebaselines ?? "0"),
    oldestTransactionSeconds:
      row?.oldest === null || row?.oldest === undefined ? null : Number(row.oldest),
    consumers: Object.freeze(
      consumers.rows.map((consumer) =>
        Object.freeze({
          id: consumer.id,
          moduleId: consumer.module_id,
          subscriptionId: consumer.subscription_id,
          state: consumer.state,
          pauseReason: consumer.pause_reason,
          pausedState: consumer.paused_state,
          since: iso(consumer.state_since) as string,
          expired: consumer.expired,
          reconcileRequested: consumer.reconcile_requested,
          reconcileAttempts: consumer.reconcile_attempts,
          consecutiveFailures: consumer.consecutive_failures,
          nextAttemptAt: iso(consumer.next_attempt_at),
          lastErrorCode: consumer.last_error_code,
          lag: consumer.lag === null ? null : Number(consumer.lag),
          deferred: Object.freeze({
            retrying: Number(consumer.retrying),
            parked: Number(consumer.parked),
            "reconciliation-required": Number(consumer.reconciliation),
          }),
        }),
      ),
    ),
  });
}

/** One consumer's deferred streams, for the operator's list command only: these name Accounts by
 * their identifier (the stream), which Doctor never shows. */
export async function readDeferredStreams(
  session: SnapshotSession,
  consumerId: number,
): Promise<readonly DeferredStreamView[]> {
  const result = await session.query<{
    stream: string;
    from_version: string;
    through_version: string;
    state: DeferredStreamState;
    state_since: string;
    attempts: number;
    first_failure_at: string;
    next_attempt_at: string | null;
    last_error_code: string | null;
  }>(
    `SELECT stream, from_version::text, through_version::text, state, state_since, attempts,
            first_failure_at, next_attempt_at, last_error_code
       FROM ekklesia_core_event_deferred_stream WHERE consumer_id = $1 ORDER BY stream`,
    [consumerId],
  );
  return Object.freeze(
    result.rows.map((row) =>
      Object.freeze({
        stream: row.stream,
        fromVersion: Number(row.from_version),
        throughVersion: Number(row.through_version),
        state: row.state,
        since: iso(row.state_since) as string,
        attempts: row.attempts,
        firstFailureAt: iso(row.first_failure_at) as string,
        nextAttemptAt: iso(row.next_attempt_at),
        lastErrorCode: row.last_error_code,
      }),
    ),
  );
}

interface ConsumerRow {
  readonly id: number;
  readonly moduleId: string;
  readonly subscriptionId: string;
  readonly pauseReason: EventPauseReason | null;
}

async function findConsumer(
  session: SnapshotSession,
  moduleId: string,
  subscriptionId: string,
): Promise<ConsumerRow> {
  const result = await session.query<{
    id: number;
    module_id: string;
    subscription_id: string;
    pause_reason: EventPauseReason | null;
  }>(
    `SELECT id, module_id, subscription_id, pause_reason FROM ekklesia_core_event_consumer
      WHERE module_id = $1 AND subscription_id = $2`,
    [moduleId, subscriptionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new EventDeliveryError("EVENT_DELIVERY_NOT_FOUND");
  }
  return {
    id: row.id,
    moduleId: row.module_id,
    subscriptionId: row.subscription_id,
    pauseReason: row.pause_reason,
  };
}

function accountOf(stream: string): string | undefined {
  return stream.startsWith("account:") ? stream.slice("account:".length) : undefined;
}

function operatorEnvelope(
  context: EventOperatorContext,
  input: Omit<SecurityAuditRecordInput, "actor" | "authority" | "operatorLabel" | "correlationId">,
): string {
  const label =
    context.operatorLabel === undefined && context.systemUser === undefined
      ? undefined
      : {
          ...(context.operatorLabel === undefined ? {} : { label: context.operatorLabel }),
          ...(context.systemUser === undefined ? {} : { systemUser: context.systemUser }),
        };
  return JSON.stringify(
    buildSecurityAuditEnvelope({
      ...input,
      actor: { kind: "operator" },
      authority: "operator",
      ...(label === undefined ? {} : { operatorLabel: label }),
      ...(context.correlationId === undefined ? {} : { correlationId: context.correlationId }),
    }),
  );
}

async function transition(session: SnapshotSession, text: string, values: unknown[]) {
  try {
    return (await session.query<Record<string, unknown>>(text, values)).rows[0];
  } catch (error) {
    throw eventDeliveryErrorFrom(error);
  }
}

export interface ConsumerReference {
  readonly moduleId: string;
  readonly subscriptionId: string;
}

/** Pauses a consumer until an operator resumes it. Delivery stops at the next transition. */
export async function pauseEventConsumer(
  pool: Pool,
  reference: ConsumerReference,
  context: EventOperatorContext,
): Promise<void> {
  await withSnapshotTransaction(pool, async (session) => {
    const consumer = await findConsumer(session, reference.moduleId, reference.subscriptionId);
    await transition(session, "SELECT ekklesia_core_event_operator_pause($1::integer, $2::jsonb)", [
      consumer.id,
      operatorEnvelope(context, {
        action: "events.consumer.pause",
        targetId: consumer.moduleId,
        metadata: { subscription: consumer.subscriptionId },
      }),
    ]);
  });
}

/** Ends any pause. Delivery resumes at the event it stopped at; nothing is skipped. */
export async function resumeEventConsumer(
  pool: Pool,
  reference: ConsumerReference,
  context: EventOperatorContext,
): Promise<void> {
  await withSnapshotTransaction(pool, async (session) => {
    const consumer = await findConsumer(session, reference.moduleId, reference.subscriptionId);
    await transition(
      session,
      "SELECT ekklesia_core_event_operator_resume($1::integer, $2::jsonb)",
      [
        consumer.id,
        operatorEnvelope(context, {
          action: "events.consumer.resume",
          targetId: consumer.moduleId,
          metadata: {
            subscription: consumer.subscriptionId,
            previousReason: consumer.pauseReason ?? "operator",
          },
        }),
      ],
    );
  });
}

/** Asks the dispatcher to reconcile a consumer before any newer event. */
export async function requestEventConsumerReconciliation(
  pool: Pool,
  reference: ConsumerReference,
  context: EventOperatorContext,
): Promise<void> {
  await withSnapshotTransaction(pool, async (session) => {
    const consumer = await findConsumer(session, reference.moduleId, reference.subscriptionId);
    await transition(
      session,
      "SELECT ekklesia_core_event_operator_reconcile($1::integer, $2::jsonb)",
      [
        consumer.id,
        operatorEnvelope(context, {
          action: "events.consumer.reconcile",
          targetId: consumer.moduleId,
          metadata: { subscription: consumer.subscriptionId },
        }),
      ],
    );
  });
}

async function headOf(
  session: SnapshotSession,
  consumerId: number,
  stream: string,
): Promise<number> {
  const result = await session.query<{ from_version: string }>(
    "SELECT from_version::text FROM ekklesia_core_event_deferred_stream WHERE consumer_id = $1 AND stream = $2",
    [consumerId, stream],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new EventDeliveryError("EVENT_DELIVERY_NOT_FOUND");
  }
  return Number(row.from_version);
}

/** Retries a parked stream now, with a fresh retry budget. */
export async function retryParkedStream(
  pool: Pool,
  reference: ConsumerReference & { readonly stream: string },
  context: EventOperatorContext,
): Promise<void> {
  await withSnapshotTransaction(pool, async (session) => {
    const consumer = await findConsumer(session, reference.moduleId, reference.subscriptionId);
    const head = await headOf(session, consumer.id, reference.stream);
    const subject = accountOf(reference.stream);
    await transition(
      session,
      "SELECT ekklesia_core_event_operator_retry($1::integer, $2::text, $3::jsonb)",
      [
        consumer.id,
        reference.stream,
        operatorEnvelope(context, {
          action: "events.stream.retry",
          targetId: consumer.moduleId,
          ...(subject === undefined ? {} : { subjectAccountId: subject }),
          metadata: { subscription: consumer.subscriptionId, version: head },
        }),
      ],
    );
  });
}

/**
 * Skips exactly one parked event, `version`, which must still be the stream's head. The consumer's
 * obligation for it is left undone, and the audit record says so (ADR 0075 §3; ADR 0085 §4.6).
 */
export async function skipParkedEvent(
  pool: Pool,
  reference: ConsumerReference & { readonly stream: string; readonly version: number },
  context: EventOperatorContext,
): Promise<void> {
  if (!Number.isSafeInteger(reference.version) || reference.version < 1) {
    throw new EventDeliveryError("EVENT_DELIVERY_ARGUMENT_INVALID");
  }
  await withSnapshotTransaction(pool, async (session) => {
    const consumer = await findConsumer(session, reference.moduleId, reference.subscriptionId);
    const subject = accountOf(reference.stream);
    await transition(
      session,
      "SELECT ekklesia_core_event_operator_skip($1::integer, $2::text, $3::bigint, $4::jsonb)",
      [
        consumer.id,
        reference.stream,
        reference.version,
        operatorEnvelope(context, {
          action: "events.stream.skip",
          targetId: consumer.moduleId,
          ...(subject === undefined ? {} : { subjectAccountId: subject }),
          metadata: { subscription: consumer.subscriptionId, version: reference.version },
        }),
      ],
    );
  });
}

export type OperatorRebaselineReason = "restore" | "repair" | "other";

/**
 * Re-baselines the event log (ADR 0075 §3, *Recovery*): always safe, and always costs every consumer
 * a reconciliation. Returns how many consumers were sent to reconcile.
 */
export async function rebaselineEventLog(
  pool: Pool,
  reason: OperatorRebaselineReason,
  context: EventOperatorContext,
): Promise<number> {
  if (!["restore", "repair", "other"].includes(reason)) {
    throw new EventDeliveryError("EVENT_DELIVERY_ARGUMENT_INVALID");
  }
  return withSnapshotTransaction(pool, async (session) => {
    const row = await transition(
      session,
      "SELECT ekklesia_core_event_rebaseline($1::text, $2::jsonb) AS consumers",
      [
        reason,
        operatorEnvelope(context, {
          action: "events.rebaseline",
          metadata: { reason, consumers: 0, events: 0 },
        }),
      ],
    );
    return Number(row?.consumers ?? 0);
  });
}

/**
 * The dispatcher's own re-baseline when restore check A or B fires (ADR 0075 §3: automatic, because
 * detection is definitive and the remedy only costs a reconciliation). Recorded with Core as the actor
 * and the reason `restore-detected`, which the transition accepts only while a restore is detected.
 */
export async function rebaselineAfterDetectedRestore(session: SnapshotSession): Promise<number> {
  const row = await transition(
    session,
    "SELECT ekklesia_core_event_rebaseline('restore-detected', NULL) AS consumers",
    [],
  );
  return Number(row?.consumers ?? 0);
}
