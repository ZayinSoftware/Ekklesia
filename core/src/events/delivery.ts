import type { ModuleAccessKind } from "../database/module-roles.js";
import type { SnapshotSession } from "./session.js";

/**
 * The dispatcher's delivery-state transitions (ADR 0075 slice 3, as amended by ADR 0085 §4–§5; Stage
 * 2 implementation plan, task 11), as Core calls them. Each is one `SECURITY DEFINER` function of
 * migration 0014 (`core/drizzle/0014_event_delivery.sql`), run on a session inside a transaction its
 * caller owns, so a transition commits with whatever the caller commits beside it: for an
 * acknowledgement, the handler's own effects.
 *
 * **Core-internal**, like the reader. Nothing here is exported to modules, and no module context
 * carries a consumer id, a generation, a claim, a cursor, or a snapshot (ADR 0085 §1).
 *
 * **What the functions guarantee, and what they do not** (ADR 0085 §4.4). They enforce valid steps of
 * the state machine, fenced by the claimer's generation; one event per acknowledgement, always the
 * window's next; snapshots taken inside, never accepted; the deferred-state bounds under the
 * consumer's row lock; and an audit record with every skip, conversion, re-baseline, and operator
 * action. The forms that take a consumer's id do **not** authenticate the caller: any SQL running as the
 * runtime role can call them naming any consumer. A module's own login may only call the forms that take
 * the module from the login (ADR 0153 §4). An acknowledgement is therefore not evidence that a handler ran.
 */

export type EventDeliveryErrorCode =
  | "EVENT_DELIVERY_FENCED"
  | "EVENT_DELIVERY_NOT_NEXT"
  | "EVENT_DELIVERY_STATE_INVALID"
  | "EVENT_DELIVERY_EXPIRED"
  | "EVENT_DELIVERY_RESTORE_DETECTED"
  | "EVENT_DELIVERY_STATE_MISSING"
  | "EVENT_DELIVERY_CLAIM_NOT_HELD"
  | "EVENT_DELIVERY_AUDIT_REQUIRED"
  | "EVENT_DELIVERY_ARGUMENT_INVALID"
  | "EVENT_DELIVERY_NOT_FOUND"
  | "EVENT_DELIVERY_QUERY_FAILED";

const messages: Readonly<Record<EventDeliveryErrorCode, string>> = Object.freeze({
  EVENT_DELIVERY_FENCED: "The consumer's claim has been superseded; nothing was recorded.",
  EVENT_DELIVERY_NOT_NEXT:
    "That is not the next event for this consumer, or its window is not in the required state.",
  EVENT_DELIVERY_STATE_INVALID: "The consumer is not in a state that allows this.",
  EVENT_DELIVERY_EXPIRED: "The consumer is expired and must reconcile before any newer event.",
  EVENT_DELIVERY_RESTORE_DETECTED:
    "A restore onto another PostgreSQL cluster was detected; delivery and pruning are stopped until the event log is re-baselined.",
  EVENT_DELIVERY_STATE_MISSING: "The event log's delivery state is missing.",
  EVENT_DELIVERY_CLAIM_NOT_HELD: "This session does not hold the consumer's claim.",
  EVENT_DELIVERY_AUDIT_REQUIRED: "This change needs a valid audit record, and none was written.",
  EVENT_DELIVERY_ARGUMENT_INVALID: "A delivery argument is invalid.",
  EVENT_DELIVERY_NOT_FOUND: "No such consumer or deferred stream.",
  EVENT_DELIVERY_QUERY_FAILED: "An event delivery database operation failed.",
});

/** The SQLSTATEs migration 0014's functions raise, by code. */
const sqlStates: Readonly<Record<string, EventDeliveryErrorCode>> = Object.freeze({
  E1F01: "EVENT_DELIVERY_FENCED",
  E1W01: "EVENT_DELIVERY_NOT_NEXT",
  E1S01: "EVENT_DELIVERY_STATE_INVALID",
  E1X01: "EVENT_DELIVERY_EXPIRED",
  E1R01: "EVENT_DELIVERY_RESTORE_DETECTED",
  E1D01: "EVENT_DELIVERY_STATE_MISSING",
  E1C01: "EVENT_DELIVERY_CLAIM_NOT_HELD",
  E1A01: "EVENT_DELIVERY_AUDIT_REQUIRED",
  E1V01: "EVENT_DELIVERY_ARGUMENT_INVALID",
  E1N01: "EVENT_DELIVERY_NOT_FOUND",
});

/**
 * The only error a transition raises here: a fixed code and message, never a driver message, SQL, a
 * value, or a cause (as `core/src/migrations/runner.ts`).
 */
export class EventDeliveryError extends Error {
  readonly code: EventDeliveryErrorCode;

  constructor(code: EventDeliveryErrorCode) {
    super(messages[code]);
    this.name = "EventDeliveryError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export function isEventDeliveryError(
  error: unknown,
  code?: EventDeliveryErrorCode,
): error is EventDeliveryError {
  return error instanceof EventDeliveryError && (code === undefined || error.code === code);
}

/** The code for a database error raised by a transition, or `EVENT_DELIVERY_QUERY_FAILED`. */
export function eventDeliveryErrorFrom(error: unknown): EventDeliveryError {
  if (error instanceof EventDeliveryError) {
    return error;
  }
  const state = (error as { code?: unknown } | null)?.code;
  return new EventDeliveryError(
    (typeof state === "string" ? sqlStates[state] : undefined) ?? "EVENT_DELIVERY_QUERY_FAILED",
  );
}

async function call<Row extends Record<string, unknown>>(
  session: SnapshotSession,
  text: string,
  values: unknown[],
): Promise<Row | undefined> {
  try {
    return (await session.query<Row>(text, values)).rows[0];
  } catch (error) {
    throw eventDeliveryErrorFrom(error);
  }
}

/** The bounds and schedule of ADR 0085 §5, as migration 0014 enforces them. Fixed in this release. */
export const EVENT_DELIVERY_LIMITS = Object.freeze({
  /** The first retry's delay; each later one doubles. */
  initialRetryMs: 30_000,
  /** No retry waits longer. */
  maximumRetryMs: 3_600_000,
  /** ± this fraction of jitter, capped at the maximum. */
  retryJitter: 0.2,
  /** A deferred stream parks after this many attempts… */
  parkAfterAttempts: 12,
  /** …or this long after its first failure, whichever comes first. */
  parkAfterMs: 86_400_000,
  /** Deferred streams one consumer may hold, in any state, before it pauses (`deferred-limit`). */
  deferredStreamsPerConsumer: 100,
  /** Versions one deferred stream may owe before it becomes `reconciliation-required`. */
  versionsPerDeferredStream: 100,
  /** Consecutive handler failures, in different streams, that pause a consumer (`failing`). */
  consecutiveFailuresToPause: 5,
  /** Consumers one process delivers to at once; each claim holds a dedicated connection. */
  concurrentConsumers: 4,
  /** How long events are kept (ADR 0075 §3), and the ceiling on an owed stream. */
  retentionMs: 90 * 86_400_000,
});

/** Sanitized failure codes a transition records. Never a message, stack, or payload. */
export type HandlerFailureCode =
  | "handler-failed"
  | "handler-deadline"
  | "transaction-failed"
  | "payload-invalid";
export type ReplayFailureCode = HandlerFailureCode | "event-missing";
export type ReconcilerFailureCode = "reconciler-failed" | "reconciler-deadline";

export type DeferOutcome = "deferred" | "paused-failing" | "paused-deferred-limit";
export type ExtendOutcome = "extended" | "converted";
export type ReplayFailureOutcome = "retrying" | "parked";

export const eventDelivery = Object.freeze({
  async registerConsumer(
    session: SnapshotSession,
    moduleId: string,
    subscriptionId: string,
  ): Promise<number> {
    const row = await call<{ id: number }>(
      session,
      "SELECT ekklesia_core_event_register_consumer($1, $2) AS id",
      [moduleId, subscriptionId],
    );
    if (typeof row?.id !== "number") {
      throw new EventDeliveryError("EVENT_DELIVERY_QUERY_FAILED");
    }
    return row.id;
  },

  async acknowledge(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
    version: number,
    handled: boolean,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_acknowledge($1::integer, $2::bigint, $3::text, $4::bigint, $5::boolean)",
      [consumer, generation, stream, version, handled],
    );
  },

  async defer(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
    version: number,
    error: HandlerFailureCode,
    now: Date,
  ): Promise<DeferOutcome> {
    const row = await call<{ outcome: DeferOutcome }>(
      session,
      "SELECT ekklesia_core_event_defer($1::integer, $2::bigint, $3::text, $4::bigint, $5::text, $6::timestamptz) AS outcome",
      [consumer, generation, stream, version, error, now.toISOString()],
    );
    return row?.outcome as DeferOutcome;
  },

  async extendDeferral(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
    version: number,
  ): Promise<ExtendOutcome> {
    const row = await call<{ outcome: ExtendOutcome }>(
      session,
      "SELECT ekklesia_core_event_extend_deferral($1::integer, $2::bigint, $3::text, $4::bigint) AS outcome",
      [consumer, generation, stream, version],
    );
    return row?.outcome as ExtendOutcome;
  },

  async replayAcknowledge(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
    version: number,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_replay_acknowledge($1::integer, $2::bigint, $3::text, $4::bigint)",
      [consumer, generation, stream, version],
    );
  },

  async replayFailure(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
    version: number,
    error: ReplayFailureCode,
    now: Date,
  ): Promise<ReplayFailureOutcome> {
    const row = await call<{ outcome: ReplayFailureOutcome }>(
      session,
      "SELECT ekklesia_core_event_replay_failure($1::integer, $2::bigint, $3::text, $4::bigint, $5::text, $6::timestamptz) AS outcome",
      [consumer, generation, stream, version, error, now.toISOString()],
    );
    return row?.outcome as ReplayFailureOutcome;
  },

  async resume(session: SnapshotSession, consumer: number, generation: string, now: Date) {
    await call(
      session,
      "SELECT ekklesia_core_event_resume($1::integer, $2::bigint, $3::timestamptz)",
      [consumer, generation, now.toISOString()],
    );
  },

  async beginReconciliation(
    session: SnapshotSession,
    consumer: number,
    generation: string,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_begin_reconciliation($1::integer, $2::bigint)",
      [consumer, generation],
    );
  },

  async reconcileFailure(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    error: ReconcilerFailureCode,
    now: Date,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_reconcile_failure($1::integer, $2::bigint, $3::text, $4::timestamptz)",
      [consumer, generation, error, now.toISOString()],
    );
  },

  async finishReconciliation(
    session: SnapshotSession,
    consumer: number,
    generation: string,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_finish_reconciliation($1::integer, $2::bigint)",
      [consumer, generation],
    );
  },

  /**
   * The fence of one reconciler transaction (ADR 0020; ADR 0075 §3): unlocked when it begins, and
   * `lock`ed immediately before it commits. Refused unless the claim, the reconciliation, and the
   * attempt are all current; locked, it holds every transition off through that commit.
   */
  async reconcileFence(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    attempt: number,
    stream: string | null,
    lock: boolean,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_reconcile_fence($1::integer, $2::bigint, $3::integer, $4::text, $5::boolean)",
      [consumer, generation, attempt, stream, lock],
    );
  },

  /** The attempt a reconciliation is on: the consumer's, or one stream's. Read under the fence. */
  async reconcileAttempt(
    session: SnapshotSession,
    consumer: number,
    stream: string | null,
  ): Promise<number> {
    const row = await call<{ attempt: number }>(
      session,
      stream === null
        ? "SELECT reconcile_attempts AS attempt FROM ekklesia_core_event_consumer WHERE id = $1"
        : "SELECT attempts AS attempt FROM ekklesia_core_event_deferred_stream WHERE consumer_id = $1 AND stream = $2",
      stream === null ? [consumer] : [consumer, stream],
    );
    if (typeof row?.attempt !== "number") {
      throw new EventDeliveryError("EVENT_DELIVERY_NOT_FOUND");
    }
    return row.attempt;
  },

  async beginStreamReconciliation(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_begin_stream_reconciliation($1::integer, $2::bigint, $3::text)",
      [consumer, generation, stream],
    );
  },

  async streamReconcileFailure(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
    error: ReconcilerFailureCode,
    now: Date,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_stream_reconcile_failure($1::integer, $2::bigint, $3::text, $4::text, $5::timestamptz)",
      [consumer, generation, stream, error, now.toISOString()],
    );
  },

  async finishStreamReconciliation(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
  ): Promise<void> {
    await call(
      session,
      "SELECT ekklesia_core_event_finish_stream_reconciliation($1::integer, $2::bigint, $3::text)",
      [consumer, generation, stream],
    );
  },

  async recordRetentionSnapshot(session: SnapshotSession): Promise<boolean> {
    const row = await call<{ recorded: boolean }>(
      session,
      "SELECT ekklesia_core_event_record_retention_snapshot() AS recorded",
      [],
    );
    return row?.recorded === true;
  },

  async prune(session: SnapshotSession, limit: number): Promise<number> {
    const row = await call<{ deleted: string }>(
      session,
      "SELECT ekklesia_core_event_prune($1::integer)::text AS deleted",
      [limit],
    );
    return Number(row?.deleted ?? "0");
  },
});

/** The transitions that commit together with a module's own change, on that module's connection. */
export interface ModuleTransactionDelivery {
  /** Acknowledges an event the module's handler handled. */
  acknowledge(
    session: SnapshotSession,
    consumer: number,
    generation: string,
    stream: string,
    version: number,
  ): Promise<void>;
  replayAcknowledge: (typeof eventDelivery)["replayAcknowledge"];
  reconcileFence: (typeof eventDelivery)["reconcileFence"];
}

/**
 * Those transitions, for how modules reach the database (ADR 0153 §4). A module's login may call only
 * the forms that refuse any consumer but its own. Where modules share one database role, they are the
 * dispatcher's.
 */
export function moduleTransactionDelivery(access: ModuleAccessKind): ModuleTransactionDelivery {
  if (access === "shared") {
    return Object.freeze({
      acknowledge: (session, consumer, generation, stream, version) =>
        eventDelivery.acknowledge(session, consumer, generation, stream, version, true),
      reconcileFence: eventDelivery.reconcileFence,
      replayAcknowledge: eventDelivery.replayAcknowledge,
    } satisfies ModuleTransactionDelivery);
  }
  return Object.freeze({
    acknowledge: async (session, consumer, generation, stream, version) => {
      await call(
        session,
        "SELECT public.ekklesia_core_module_event_acknowledge($1::integer, $2::bigint, $3::text, $4::bigint)",
        [consumer, generation, stream, version],
      );
    },
    reconcileFence: async (session, consumer, generation, attempt, stream, lock) => {
      await call(
        session,
        "SELECT public.ekklesia_core_module_event_reconcile_fence($1::integer, $2::bigint, $3::integer, $4::text, $5::boolean)",
        [consumer, generation, attempt, stream, lock],
      );
    },
    replayAcknowledge: async (session, consumer, generation, stream, version) => {
      await call(
        session,
        "SELECT public.ekklesia_core_module_event_replay_acknowledge($1::integer, $2::bigint, $3::text, $4::bigint)",
        [consumer, generation, stream, version],
      );
    },
  } satisfies ModuleTransactionDelivery);
}
