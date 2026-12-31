import {
  type AccountEvent,
  type AccountEventType,
  accountEventPayloadSchemas,
  isEkklesiaUserId,
  type ModuleDatabaseExecutor,
} from "@ekklesia/contracts";
import type { Client, Pool } from "pg";
import type { ModuleAccessKind } from "../database/module-roles.js";
import {
  createFencedModuleDatabaseExecutor,
  ModuleDeliveryDeadlineError,
  type ModuleDeliverySession,
  runModuleDeliveryTransaction,
} from "../modules/database-abi.js";
import type { AccountEventSubscription } from "../modules/runtime.js";
import { createAccountStatusLookup } from "./account-status.js";
import { claimSnapshotReader, type SnapshotReaderClaim } from "./claim.js";
import { verifySnapshotCursor, verifySnapshotSource } from "./definitions.js";
import {
  EVENT_DELIVERY_LIMITS,
  EventDeliveryError,
  eventDelivery,
  eventDeliveryErrorFrom,
  type HandlerFailureCode,
  isEventDeliveryError,
  moduleTransactionDelivery,
} from "./delivery.js";
import { isSnapshotReaderError } from "./errors.js";
import { EVENT_CONSUMER_CURSOR, EVENT_LOG_SOURCE } from "./log.js";
import { rebaselineAfterDetectedRestore } from "./operations.js";
import { checkSnapshotFeatureFloor } from "./postgres-version.js";
import { type SnapshotSession, withSnapshotTransaction } from "./session.js";
import {
  beginWindow,
  completeWindow,
  readCursor,
  readWindowBatch,
  type SnapshotWindow,
  windowOf,
} from "./window.js";

/**
 * The platform event dispatcher (ADR 0075 §3 and slice 3, as amended by ADR 0085 §4–§6; Stage 2
 * implementation plan, task 11): delivers Core's account events to the running modules that declare
 * them, at least once, in order within each Account's stream, with each handler's database effects
 * committed together with the delivery's acknowledgement.
 *
 * **How it reads.** Through task 7's shared snapshot reader only: windows of `EVENT_LOG_SOURCE`, and
 * each consumer's function-backed cursor, `EVENT_CONSUMER_CURSOR`, claimed with an advisory lock on a
 * dedicated connection and fenced by its generation. Every change of delivery state is one of
 * migration 0014's transitions (`./delivery.ts`), so the runtime role never writes a consumer, a
 * deferred stream, or the delivery row itself.
 *
 * **One pass**, for each consumer with work, at most `EVENT_DELIVERY_LIMITS.concurrentConsumers` at
 * once in this process, each under its own claim:
 * 1. a consumer that must reconcile (new, expired, re-baselined, or asked to by an operator)
 *    reconciles, and receives nothing newer until its reconciler has resolved;
 * 2. a paused consumer resumes when its pause is due to end (`failing` after its backoff,
 *    `deferred-limit` below the limit); an operator's pause ends only by the operator;
 * 3. deferred streams whose retry is due replay, in version order, under the same claim (replays
 *    continue while a bound has paused the consumer); a `reconciliation-required` stream reconciles
 *    its one Account;
 * 4. the main pass delivers the current window, event by event: a handler and its acknowledgement in
 *    one transaction; a failure defers that one stream; a stream already deferred is held, not
 *    delivered; an event type the module does not consume is acknowledged without a handler.
 *
 * Maintenance runs beside it: a retention snapshot, pruning, and, when a restore onto another cluster
 * is detected, the re-baseline (automatic, as ADR 0075 §3 decides; `automaticRebaseline: false`
 * leaves it to the operator's `pnpm events:rebaseline`).
 *
 * **What it never does.** It never drops, skips, or acknowledges an event it did not deliver or hold
 * (an event type the module did not declare is acknowledged, and the module never receives it); it
 * never blocks an Account change; and a failing module only slows itself.
 */

export interface EventDispatcherOptions {
  readonly pool: Pool;
  /** Opens a dedicated client for a claim: never one from a pool. */
  readonly connect: () => Promise<Client>;
  /** The running modules' subscriptions (`StartedModuleRuntime.accountEventSubscriptions`). */
  readonly subscriptions: readonly AccountEventSubscription[];
  /** Each module's own Database ABI v1 executor: its handlers' transactions run on it. */
  readonly executorFor: (moduleId: string) => ModuleDatabaseExecutor;
  /** How those executors reach the database (`moduleDatabaseAccess`). */
  readonly moduleAccess: ModuleAccessKind;
  /** The dispatcher's clock, for retry scheduling only. Tests inject one. */
  readonly clock?: () => Date;
  /** How often a pass runs while there is nothing to do. Default 1 s. */
  readonly intervalMs?: number;
  /** ADR 0020's deadline for a handler. Default 10 s. */
  readonly handlerDeadlineMs?: number;
  /** A reconciler's deadline. Default 5 minutes. */
  readonly reconcilerDeadlineMs?: number;
  /** How often maintenance (retention snapshot, pruning) runs. Default 1 minute. */
  readonly maintenanceIntervalMs?: number;
  /** Consumers delivering at once; at most `EVENT_DELIVERY_LIMITS.concurrentConsumers`. */
  readonly concurrency?: number;
  /** Events one consumer handles per turn before the next consumer's turn. Default 500. */
  readonly turnBudget?: number;
  /**
   * Whether a detected restore re-baselines automatically (ADR 0075 §3). The single place that
   * decision is taken: false leaves delivery and pruning stopped until an operator re-baselines.
   */
  readonly automaticRebaseline?: boolean;
  /** One sanitized line per change of state. Defaults to `console.error`. */
  readonly log?: (line: string) => void;
}

export interface EventDispatcherPass {
  readonly delivered: number;
  readonly deferred: number;
  readonly reconciled: number;
  readonly restoreDetected: boolean;
}

export interface EventDispatcher {
  /** Runs one pass now, after any pass in flight: for tests and operators. */
  passNow(): Promise<EventDispatcherPass>;
  /** Stops after the pass in flight; releases every claim. */
  stop(): Promise<void>;
}

const DEFAULTS = Object.freeze({
  intervalMs: 1_000,
  handlerDeadlineMs: 10_000,
  reconcilerDeadlineMs: 300_000,
  maintenanceIntervalMs: 60_000,
  turnBudget: 500,
  pruneBatch: 1_000,
  pruneBatches: 10,
});

interface ConsumerEntry {
  readonly subscription: AccountEventSubscription;
  id: number | undefined;
  claim: SnapshotReaderClaim | undefined;
}

interface ConsumerStatus {
  readonly state: "delivering" | "reconciling" | "paused";
  readonly pauseReason: "failing" | "deferred-limit" | "operator" | null;
  readonly nextAttemptAt: Date | null;
  readonly reconcileHead: boolean;
  readonly requested: boolean;
  readonly expired: boolean;
  readonly windowOpen: boolean;
  readonly pending: boolean;
  readonly replayDue: boolean;
  readonly deferredCount: number;
}

/** Thrown by Core's own completion of a delivery transaction, so it is never mistaken for the
 * handler's failure. */
class CompletionFailure extends Error {
  readonly failure: EventDeliveryError;

  constructor(failure: EventDeliveryError) {
    super(failure.message);
    this.name = "CompletionFailure";
    this.failure = failure;
  }
}

/** The consumer can make no more progress this turn: its claim was superseded, it must reconcile,
 * or delivery is stopped for a detected restore. */
class TurnOver extends Error {
  readonly reason: "fenced" | "restore" | "reconcile" | "paused";

  constructor(reason: "fenced" | "restore" | "reconcile" | "paused") {
    super(reason);
    this.reason = reason;
  }
}

function deliveryFailureCode(error: unknown): HandlerFailureCode {
  if (error instanceof ModuleDeliveryDeadlineError) {
    return "handler-deadline";
  }
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "ModuleDatabaseError" &&
    (error as { code?: unknown }).code === "MODULE_DATABASE_TRANSACTION_FAILED"
  ) {
    return "transaction-failed";
  }
  return "handler-failed";
}

/**
 * Waits for `work` until its deadline, or until `abort` is called (the dispatcher stopping),
 * whichever comes first; both reject with `ModuleDeliveryDeadlineError`. This bounds **waiting**
 * only: an in-process promise cannot be cancelled (ADR 0020). What bounds a reconciler's **effects**
 * is its fenced executor, which the caller closes as soon as this settles.
 */
async function withDeadline<T>(
  work: () => Promise<T>,
  deadlineMs: number,
  abort: (cancel: () => void) => () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unregister: () => void = () => undefined;
  const running = Promise.resolve().then(work);
  running.catch(() => undefined);
  try {
    return await Promise.race([
      running,
      new Promise<never>((_, reject) => {
        const cancel = () => reject(new ModuleDeliveryDeadlineError());
        timer = setTimeout(cancel, deadlineMs);
        unregister = abort(cancel);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    unregister();
  }
}

interface StoredEvent {
  readonly id: string;
  readonly stream: string;
  readonly version: number;
  readonly type: string;
  readonly schemaVersion: number;
  readonly occurredAt: string;
  readonly payload: unknown;
}

/**
 * The event to deliver, or `undefined` for one that can't be delivered exactly (`payload-invalid`,
 * which defers that stream through the usual retries and parking).
 *
 * Its Account is named exactly (ADR 0100 §2): the payload's `accountId` is delivered as stored, by the
 * exact contract. It must satisfy that contract, the stream must name the same Account, and the
 * payload schema must give back the same value. A stored identifier outside the contract (only a row
 * inserted directly before migration 0013 can be one) is never delivered, nor one that disagrees with
 * its stream.
 */
function eventOf(stored: StoredEvent): AccountEvent | undefined {
  const storedAccountId =
    typeof stored.payload === "object" && stored.payload !== null
      ? (stored.payload as { readonly accountId?: unknown }).accountId
      : undefined;
  if (!isEkklesiaUserId(storedAccountId) || stored.stream !== `account:${storedAccountId}`) {
    return undefined;
  }
  const schema = (
    accountEventPayloadSchemas as Record<
      string,
      { safeParse(value: unknown): { success: boolean; data?: unknown } }
    >
  )[stored.type];
  const parsed = schema?.safeParse(stored.payload);
  if (
    parsed === undefined ||
    !parsed.success ||
    (parsed.data as { readonly accountId?: unknown }).accountId !== storedAccountId
  ) {
    return undefined;
  }
  return Object.freeze({
    id: stored.id,
    stream: stored.stream as `account:${string}`,
    streamVersion: stored.version,
    type: stored.type as AccountEventType,
    version: stored.schemaVersion,
    occurredAt: stored.occurredAt,
    payload: Object.freeze(parsed.data),
  }) as AccountEvent;
}

function storedFromRow(row: Readonly<Record<string, unknown>>): StoredEvent {
  return {
    id: String(row.id),
    stream: String(row.stream),
    version: Number(row.stream_version),
    type: String(row.type),
    schemaVersion: Number(row.version),
    occurredAt: new Date(row.occurred_at as string).toISOString(),
    payload: row.payload,
  };
}

export function startEventDispatcher(options: EventDispatcherOptions): EventDispatcher {
  const pool = options.pool;
  const clock = options.clock ?? (() => new Date());
  const intervalMs = options.intervalMs ?? DEFAULTS.intervalMs;
  const handlerDeadlineMs = options.handlerDeadlineMs ?? DEFAULTS.handlerDeadlineMs;
  const reconcilerDeadlineMs = options.reconcilerDeadlineMs ?? DEFAULTS.reconcilerDeadlineMs;
  const maintenanceIntervalMs = options.maintenanceIntervalMs ?? DEFAULTS.maintenanceIntervalMs;
  const concurrency = Math.min(
    Math.max(1, options.concurrency ?? EVENT_DELIVERY_LIMITS.concurrentConsumers),
    EVENT_DELIVERY_LIMITS.concurrentConsumers,
  );
  const turnBudget = options.turnBudget ?? DEFAULTS.turnBudget;
  const automaticRebaseline = options.automaticRebaseline ?? true;
  const log = options.log ?? ((line: string) => console.error(line));
  const entries: ConsumerEntry[] = options.subscriptions.map((subscription) => ({
    subscription,
    id: undefined,
    claim: undefined,
  }));
  const reconcilerLookup = createAccountStatusLookup(pool);
  const inModuleTransaction = moduleTransactionDelivery(options.moduleAccess);

  let verified = false;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let lastMaintenance = Number.NEGATIVE_INFINITY;
  const lastState = new Map<string, string>();

  const report = (key: string, state: string, line: string) => {
    if (lastState.get(key) !== state) {
      lastState.set(key, state);
      log(line);
    }
  };

  const core = <T>(work: (session: SnapshotSession) => Promise<T>) =>
    withSnapshotTransaction(pool, work);

  const release = async (entry: ConsumerEntry) => {
    const held = entry.claim;
    entry.claim = undefined;
    await held?.release();
  };

  async function prepare(): Promise<void> {
    if (!verified) {
      await core(async (session) => {
        await checkSnapshotFeatureFloor(session);
        await verifySnapshotSource(session, EVENT_LOG_SOURCE);
        await verifySnapshotCursor(session, EVENT_CONSUMER_CURSOR);
      });
      verified = true;
    }
    for (const entry of entries) {
      if (entry.id === undefined) {
        entry.id = await core((session) =>
          eventDelivery.registerConsumer(
            session,
            entry.subscription.moduleId,
            entry.subscription.subscriptionId,
          ),
        );
      }
    }
  }

  /** Detects and handles a restore; returns whether delivery must stop this pass. */
  async function onRestoreDetected(): Promise<boolean> {
    if (!automaticRebaseline) {
      report(
        "restore",
        "on",
        "CRITICAL: event delivery stopped: the database appears to have been restored onto another PostgreSQL cluster. Run pnpm events:rebaseline -- --reason restore.",
      );
      return true;
    }
    try {
      const consumers = await core(rebaselineAfterDetectedRestore);
      for (const entry of entries) {
        await release(entry);
      }
      report(
        "restore",
        "rebaselined",
        `CRITICAL: a restore onto another PostgreSQL cluster was detected; the event log was re-baselined and ${consumers} consumer(s) will reconcile before any newer event.`,
      );
    } catch (error) {
      const code = eventDeliveryErrorFrom(error).code;
      report(
        "restore",
        `failed:${code}`,
        `CRITICAL: the event log could not be re-baselined (${code}).`,
      );
    }
    return true;
  }

  async function maintain(): Promise<boolean> {
    const now = Date.now();
    if (now - lastMaintenance < maintenanceIntervalMs) {
      return false;
    }
    lastMaintenance = now;
    try {
      await core((session) => eventDelivery.recordRetentionSnapshot(session));
      for (let batch = 0; batch < DEFAULTS.pruneBatches; batch += 1) {
        const deleted = await core((session) => eventDelivery.prune(session, DEFAULTS.pruneBatch));
        if (deleted < DEFAULTS.pruneBatch) {
          break;
        }
      }
      report("maintenance", "ok", "Event log retention is running.");
      return false;
    } catch (error) {
      const failure = eventDeliveryErrorFrom(error);
      if (failure.code === "EVENT_DELIVERY_RESTORE_DETECTED") {
        return onRestoreDetected();
      }
      report(
        "maintenance",
        `error:${failure.code}`,
        `Event log retention failed and will retry (${failure.code}).`,
      );
      return false;
    }
  }

  async function status(id: number): Promise<ConsumerStatus | undefined> {
    const result = await pool.query<{
      state: ConsumerStatus["state"];
      pause_reason: ConsumerStatus["pauseReason"];
      next_attempt_at: Date | null;
      reconcile_head: boolean;
      requested: boolean;
      expired: boolean;
      window_open: boolean;
      pending: boolean;
      replay_due: boolean;
      deferred: string;
    }>(
      `SELECT c.state, c.pause_reason, c.next_attempt_at,
              c.reconcile_head IS NOT NULL AS reconcile_head,
              c.reconcile_requested_at IS NOT NULL AS requested,
              coalesce((SELECT d.pruned_through IS NOT NULL
                               AND (c.done_snapshot IS NULL
                                    OR pg_snapshot_xmax(d.pruned_through) > pg_snapshot_xmin(c.done_snapshot))
                          FROM ekklesia_core_event_delivery AS d WHERE d.id = 'singleton'), false) AS expired,
              c.target_snapshot IS NOT NULL AS window_open,
              c.done_snapshot IS NOT NULL AND EXISTS (
                SELECT 1 FROM ekklesia_core_event AS e
                 WHERE e.xid >= pg_snapshot_xmin(c.done_snapshot)
                   AND NOT pg_visible_in_snapshot(e.xid, c.done_snapshot)) AS pending,
              EXISTS (SELECT 1 FROM ekklesia_core_event_deferred_stream AS s
                       WHERE s.consumer_id = c.id AND s.state IN ('retrying', 'reconciliation-required')
                         AND s.next_attempt_at <= $2) AS replay_due,
              (SELECT count(*) FROM ekklesia_core_event_deferred_stream AS s
                WHERE s.consumer_id = c.id)::text AS deferred
         FROM ekklesia_core_event_consumer AS c WHERE c.id = $1`,
      [id, clock().toISOString()],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      state: row.state,
      pauseReason: row.pause_reason,
      nextAttemptAt: row.next_attempt_at,
      reconcileHead: row.reconcile_head,
      requested: row.requested,
      expired: row.expired,
      windowOpen: row.window_open,
      pending: row.pending,
      replayDue: row.replay_due,
      deferredCount: Number(row.deferred),
    };
  }

  function hasWork(current: ConsumerStatus): boolean {
    const due =
      current.nextAttemptAt === null || current.nextAttemptAt.getTime() <= clock().getTime();
    switch (current.state) {
      case "reconciling":
        return due;
      case "delivering":
        return (
          current.requested ||
          current.expired ||
          current.windowOpen ||
          current.pending ||
          current.replayDue
        );
      case "paused":
        if (current.pauseReason === "operator") {
          return false;
        }
        return (
          current.replayDue ||
          current.expired ||
          (current.pauseReason === "failing" && current.nextAttemptAt !== null && due) ||
          (current.pauseReason === "deferred-limit" &&
            current.deferredCount < EVENT_DELIVERY_LIMITS.deferredStreamsPerConsumer)
        );
    }
  }

  /** Maps a Core failure during a turn: the consumer's turn ends, or the error is rethrown. */
  function endTurn(error: unknown): never {
    const failure = error instanceof CompletionFailure ? error.failure : error;
    if (failure instanceof TurnOver) {
      throw failure;
    }
    if (
      isEventDeliveryError(failure, "EVENT_DELIVERY_FENCED") ||
      isSnapshotReaderError(failure, "SNAPSHOT_READER_FENCED") ||
      isSnapshotReaderError(failure, "SNAPSHOT_READER_CLAIM_LOST")
    ) {
      throw new TurnOver("fenced");
    }
    if (
      isEventDeliveryError(failure, "EVENT_DELIVERY_RESTORE_DETECTED") ||
      isSnapshotReaderError(failure, "SNAPSHOT_READER_RESTORE_DETECTED")
    ) {
      throw new TurnOver("restore");
    }
    if (isEventDeliveryError(failure, "EVENT_DELIVERY_EXPIRED")) {
      throw new TurnOver("reconcile");
    }
    if (isEventDeliveryError(failure, "EVENT_DELIVERY_STATE_INVALID")) {
      // The consumer's state changed under this turn, as when an operator pauses it while a handler
      // runs: the transition refused, the handler's effects rolled back, and the next pass sees it.
      throw new TurnOver("paused");
    }
    throw failure;
  }

  /** Reconciler attempts in flight, cancelled together when the dispatcher stops. */
  const cancellations = new Set<() => void>();
  const onAbort = (cancel: () => void) => {
    if (stopped) {
      // An attempt that starts after `stop()` cancelled the others ends at once too.
      cancel();
      return () => undefined;
    }
    cancellations.add(cancel);
    return () => cancellations.delete(cancel);
  };

  /**
   * One reconciliation attempt, bounded (ADR 0020; ADR 0075 §3). The reconciler gets an executor of
   * its own whose every transaction begins with `fence`, so its effects commit only while this is
   * still the current attempt under this claim. When the attempt ends (resolved, failed, past its
   * deadline, or the dispatcher stopping), the executor is closed before anything is recorded:
   * later calls are refused, and a transaction still open is rolled back, never committed. Resolves
   * with nothing on success, or the sanitized failure code.
   */
  async function runReconciler(
    entry: ConsumerEntry,
    scope: Parameters<AccountEventSubscription["reconciler"]>[0],
    fence: (session: ModuleDeliverySession, lock: boolean) => Promise<void>,
  ): Promise<"reconciler-failed" | "reconciler-deadline" | undefined> {
    const attempt = createFencedModuleDatabaseExecutor(
      options.executorFor(entry.subscription.moduleId),
      { fence },
    );
    try {
      await withDeadline(
        async () =>
          entry.subscription.reconciler(scope, {
            accounts: reconcilerLookup,
            database: attempt.executor,
          }),
        reconcilerDeadlineMs,
        onAbort,
      );
      return undefined;
    } catch (error) {
      return error instanceof ModuleDeliveryDeadlineError
        ? "reconciler-deadline"
        : "reconciler-failed";
    } finally {
      attempt.close();
    }
  }

  async function reconcile(
    entry: ConsumerEntry,
    generation: string,
    tally: { reconciled: number },
  ): Promise<void> {
    const id = entry.id as number;
    let attempt = 0;
    try {
      attempt = await core(async (session) => {
        await eventDelivery.beginReconciliation(session, id, generation);
        return eventDelivery.reconcileAttempt(session, id, null);
      });
    } catch (error) {
      endTurn(eventDeliveryErrorFrom(error));
    }
    const failure = await runReconciler(entry, Object.freeze({ kind: "all" }), (session, lock) =>
      inModuleTransaction.reconcileFence(session, id, generation, attempt, null, lock),
    );
    if (failure !== undefined) {
      const code = failure;
      await core((session) =>
        eventDelivery.reconcileFailure(session, id, generation, code, clock()),
      ).catch(endTurn);
      report(
        `consumer:${id}`,
        `reconcile-failed:${code}`,
        `Event consumer ${entry.subscription.moduleId}/${entry.subscription.subscriptionId}: its reconciler failed and will retry (${code}).`,
      );
      throw new TurnOver("paused");
    }
    await core((session) => eventDelivery.finishReconciliation(session, id, generation)).catch(
      endTurn,
    );
    tally.reconciled += 1;
  }

  async function readStreamEvents(stream: string, from: number, through: number) {
    const result = await pool.query<Record<string, unknown>>(
      `SELECT id::text, stream, stream_version, type, version, occurred_at, payload
         FROM ekklesia_core_event
        WHERE stream = $1 AND stream_version BETWEEN $2 AND $3
        ORDER BY stream_version`,
      [stream, from, through],
    );
    return result.rows.map(storedFromRow);
  }

  /**
   * Runs one handler and Core's completion in one transaction. Resolves true when it committed;
   * false when the handler failed (nothing committed; `failure` holds the sanitized code).
   */
  async function deliver(
    entry: ConsumerEntry,
    event: AccountEvent,
    complete: (session: ModuleDeliverySession) => Promise<void>,
  ): Promise<{ committed: true } | { committed: false; code: HandlerFailureCode }> {
    const handler = entry.subscription.handlers.get(event.type);
    if (handler === undefined) {
      throw new EventDeliveryError("EVENT_DELIVERY_ARGUMENT_INVALID");
    }
    try {
      await runModuleDeliveryTransaction(options.executorFor(entry.subscription.moduleId), {
        deadlineMs: handlerDeadlineMs,
        work: async (transaction, session) =>
          handler(
            event,
            transaction,
            Object.freeze({
              accounts: createAccountStatusLookup(session, {
                access: options.moduleAccess,
                moduleId: entry.subscription.moduleId,
              }),
            }),
          ),
        complete: async (session) => {
          try {
            await complete(session);
          } catch (error) {
            throw new CompletionFailure(eventDeliveryErrorFrom(error));
          }
        },
      });
      return { committed: true };
    } catch (error) {
      if (error instanceof CompletionFailure) {
        throw error;
      }
      return { committed: false, code: deliveryFailureCode(error) };
    }
  }

  function consumes(entry: ConsumerEntry, stored: StoredEvent): boolean {
    const wanted = entry.subscription.versions.get(stored.type as AccountEventType);
    return wanted !== undefined && wanted === stored.schemaVersion;
  }

  async function replay(entry: ConsumerEntry, generation: string): Promise<void> {
    const id = entry.id as number;
    const due = await pool.query<{
      stream: string;
      from_version: string;
      through_version: string;
      state: string;
    }>(
      `SELECT stream, from_version::text, through_version::text, state
         FROM ekklesia_core_event_deferred_stream
        WHERE consumer_id = $1 AND state IN ('retrying', 'reconciliation-required')
          AND next_attempt_at <= $2
        ORDER BY next_attempt_at, stream LIMIT 100`,
      [id, clock().toISOString()],
    );
    for (const row of due.rows) {
      if (row.state === "reconciliation-required") {
        await reconcileStream(entry, generation, row.stream);
        continue;
      }
      const events = await readStreamEvents(
        row.stream,
        Number(row.from_version),
        Number(row.through_version),
      );
      let expected = Number(row.from_version);
      for (const stored of events) {
        if (stored.version !== expected) {
          break;
        }
        const ok = await replayOne(entry, generation, stored);
        if (!ok) {
          break;
        }
        expected += 1;
      }
      if (expected <= Number(row.through_version) && events.every((e) => e.version !== expected)) {
        // A version the deferred row owes is missing from the log: recorded, never skipped.
        await core((session) =>
          eventDelivery.replayFailure(
            session,
            id,
            generation,
            row.stream,
            expected,
            "event-missing",
            clock(),
          ),
        ).catch((error) => {
          if (!isEventDeliveryError(eventDeliveryErrorFrom(error), "EVENT_DELIVERY_NOT_NEXT")) {
            endTurn(eventDeliveryErrorFrom(error));
          }
        });
      }
    }
  }

  async function replayOne(
    entry: ConsumerEntry,
    generation: string,
    stored: StoredEvent,
  ): Promise<boolean> {
    const id = entry.id as number;
    const position = [id, generation, stored.stream, stored.version] as const;
    if (!consumes(entry, stored)) {
      await core((session) => eventDelivery.replayAcknowledge(session, ...position)).catch(endTurn);
      return true;
    }
    const event = eventOf(stored);
    const outcome =
      event === undefined
        ? ({ committed: false, code: "payload-invalid" } as const)
        : await deliver(entry, event, (session) =>
            inModuleTransaction.replayAcknowledge(session, ...position),
          ).catch(endTurn);
    if (outcome.committed) {
      return true;
    }
    const result = await core((session) =>
      eventDelivery.replayFailure(
        session,
        id,
        generation,
        stored.stream,
        stored.version,
        outcome.code,
        clock(),
      ),
    ).catch(endTurn);
    if (result === "parked") {
      report(
        `consumer:${id}`,
        `parked:${stored.stream.length}`,
        `Event consumer ${entry.subscription.moduleId}/${entry.subscription.subscriptionId}: a deferred stream is parked and needs an operator (${outcome.code}). Run pnpm events:list.`,
      );
    }
    return false;
  }

  async function reconcileStream(entry: ConsumerEntry, generation: string, stream: string) {
    const id = entry.id as number;
    const attempt = await core(async (session) => {
      await eventDelivery.beginStreamReconciliation(session, id, generation, stream);
      return eventDelivery.reconcileAttempt(session, id, stream);
    }).catch(endTurn);
    const accountId = stream.slice("account:".length);
    // Never hand a module a stream name that isn't an Account identifier (ADR 0100 §2): the stream's
    // reconciliation fails as a reconciler failure, and retries, rather than reach the module.
    const failure = !isEkklesiaUserId(accountId)
      ? ("reconciler-failed" as const)
      : await runReconciler(
          entry,
          Object.freeze({ kind: "account", accountId }) as Parameters<
            AccountEventSubscription["reconciler"]
          >[0],
          (session, lock) =>
            inModuleTransaction.reconcileFence(session, id, generation, attempt, stream, lock),
        );
    if (failure !== undefined) {
      const code = failure;
      await core((session) =>
        eventDelivery.streamReconcileFailure(session, id, generation, stream, code, clock()),
      ).catch(endTurn);
      return;
    }
    await core((session) =>
      eventDelivery.finishStreamReconciliation(session, id, generation, stream),
    ).catch(endTurn);
  }

  async function mainPass(
    entry: ConsumerEntry,
    generation: string,
    tally: { delivered: number; deferred: number },
  ): Promise<void> {
    const id = entry.id as number;
    const identity = [String(id)];
    let handled = 0;
    while (handled < turnBudget) {
      const state = await readCursor(pool, EVENT_CONSUMER_CURSOR, identity);
      let window: SnapshotWindow | null = windowOf(state);
      if (window === null) {
        try {
          window = await core((session) =>
            beginWindow(session, EVENT_LOG_SOURCE, EVENT_CONSUMER_CURSOR, identity, generation, {
              latestSnapshot: null,
            }),
          );
        } catch (error) {
          endTurn(error);
        }
      }
      const batch = await readWindowBatch(pool, EVENT_LOG_SOURCE, window, {
        limit: Math.min(100, turnBudget - handled),
      });
      for (const item of batch.items) {
        const stored = storedFromRow(item.row);
        await deliverMain(entry, generation, stored, tally);
        handled += 1;
      }
      if (batch.exhausted) {
        const current = await readCursor(pool, EVENT_CONSUMER_CURSOR, identity);
        const open = windowOf(current);
        if (open === null) {
          return;
        }
        try {
          await core((session) =>
            completeWindow(
              session,
              EVENT_LOG_SOURCE,
              EVENT_CONSUMER_CURSOR,
              identity,
              generation,
              open,
            ),
          );
        } catch (error) {
          endTurn(error);
        }
        if (batch.items.length === 0) {
          return;
        }
      }
    }
  }

  async function deliverMain(
    entry: ConsumerEntry,
    generation: string,
    stored: StoredEvent,
    tally: { delivered: number; deferred: number },
  ): Promise<void> {
    const id = entry.id as number;
    const deferred = await pool.query(
      "SELECT 1 FROM ekklesia_core_event_deferred_stream WHERE consumer_id = $1 AND stream = $2",
      [id, stored.stream],
    );
    if ((deferred.rowCount ?? 0) > 0) {
      // Held, never delivered ahead of the versions this stream still owes (ADR 0075 §3).
      const outcome = await core((session) =>
        eventDelivery.extendDeferral(session, id, generation, stored.stream, stored.version),
      ).catch(endTurn);
      if (outcome === "converted") {
        report(
          `consumer:${id}`,
          `converted:${stored.stream.length}:${stored.version}`,
          `Event consumer ${entry.subscription.moduleId}/${entry.subscription.subscriptionId}: a deferred stream reached its version bound and will reconcile that Account.`,
        );
      }
      tally.deferred += 1;
      return;
    }
    const position = [id, generation, stored.stream, stored.version] as const;
    if (!consumes(entry, stored)) {
      await core((session) => eventDelivery.acknowledge(session, ...position, false)).catch(
        endTurn,
      );
      return;
    }
    const event = eventOf(stored);
    const outcome =
      event === undefined
        ? ({ committed: false, code: "payload-invalid" } as const)
        : await deliver(entry, event, (session) =>
            inModuleTransaction.acknowledge(session, ...position),
          ).catch(endTurn);
    if (outcome.committed) {
      tally.delivered += 1;
      return;
    }
    const result = await core((session) =>
      eventDelivery.defer(
        session,
        id,
        generation,
        stored.stream,
        stored.version,
        outcome.code,
        clock(),
      ),
    ).catch(endTurn);
    tally.deferred += 1;
    if (result !== "deferred") {
      report(
        `consumer:${id}`,
        result,
        `Event consumer ${entry.subscription.moduleId}/${entry.subscription.subscriptionId} is paused (${result === "paused-failing" ? "failing" : "deferred-limit"}). Delivery resumes at the same event; nothing is skipped.`,
      );
      throw new TurnOver("paused");
    }
  }

  async function turn(
    entry: ConsumerEntry,
    tally: { delivered: number; deferred: number; reconciled: number },
  ): Promise<"restore" | undefined> {
    const id = entry.id as number;
    const before = await status(id);
    if (before === undefined || !hasWork(before)) {
      return undefined;
    }
    if (entry.claim === undefined || entry.claim.lost) {
      await release(entry);
      entry.claim = await claimSnapshotReader({
        connect: options.connect,
        cursor: EVENT_CONSUMER_CURSOR,
        identity: [String(id)],
        key: id,
        kind: "event-consumer",
      });
      if (entry.claim === undefined) {
        return undefined;
      }
    }
    const generation = entry.claim.generation;
    try {
      for (let step = 0; step < 4; step += 1) {
        const current = await status(id);
        if (current === undefined || !hasWork(current)) {
          break;
        }
        if (current.state === "reconciling") {
          await reconcile(entry, generation, tally);
          continue;
        }
        if (current.state === "paused") {
          if (current.expired) {
            await reconcile(entry, generation, tally);
            continue;
          }
          if (current.replayDue) {
            await replay(entry, generation);
          }
          const now = clock();
          if (
            (current.pauseReason === "failing" &&
              current.nextAttemptAt !== null &&
              current.nextAttemptAt.getTime() <= now.getTime()) ||
            (current.pauseReason === "deferred-limit" &&
              ((await status(id))?.deferredCount ?? Number.POSITIVE_INFINITY) <
                EVENT_DELIVERY_LIMITS.deferredStreamsPerConsumer)
          ) {
            await core((session) => eventDelivery.resume(session, id, generation, now)).catch(
              endTurn,
            );
            continue;
          }
          break;
        }
        if (current.requested || current.expired) {
          await reconcile(entry, generation, tally);
          continue;
        }
        if (current.replayDue) {
          await replay(entry, generation);
        }
        await mainPass(entry, generation, tally);
        break;
      }
      if ((await status(id))?.state === "delivering") {
        report(
          `consumer:${id}`,
          "delivering",
          `Event consumer ${entry.subscription.moduleId}/${entry.subscription.subscriptionId} is delivering.`,
        );
      }
    } catch (error) {
      if (error instanceof TurnOver) {
        if (error.reason === "fenced") {
          await release(entry);
        }
        if (error.reason === "restore") {
          return "restore";
        }
        return undefined;
      }
      await release(entry);
      const code =
        isEventDeliveryError(error) || isSnapshotReaderError(error)
          ? (error as { code: string }).code
          : "EVENT_DISPATCHER_FAILED";
      report(
        `consumer:${id}`,
        `error:${code}`,
        `Event consumer ${entry.subscription.moduleId}/${entry.subscription.subscriptionId}: delivery failed and will retry (${code}).`,
      );
    }
    return undefined;
  }

  async function pass(): Promise<EventDispatcherPass> {
    const tally = { delivered: 0, deferred: 0, reconciled: 0 };
    // Retention and restore detection run whether or not any module consumes events: events are
    // pruned after the retention window either way (ADR 0075 §3).
    await prepare();
    if (await maintain()) {
      return { ...tally, restoreDetected: true };
    }
    if (entries.length === 0) {
      return { ...tally, restoreDetected: false };
    }
    let restore = false;
    const queue = [...entries];
    const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (;;) {
        const entry = queue.shift();
        if (entry === undefined || stopped) {
          return;
        }
        if ((await turn(entry, tally)) === "restore") {
          restore = true;
        }
        // A consumer holds its claim, and its dedicated connection, only for its turn.
        await release(entry);
      }
    });
    await Promise.all(workers);
    if (restore) {
      await onRestoreDetected();
    }
    return { ...tally, restoreDetected: restore };
  }

  const guarded = async (): Promise<EventDispatcherPass> => {
    try {
      return await pass();
    } catch (error) {
      for (const entry of entries) {
        await release(entry).catch(() => undefined);
      }
      const code =
        isEventDeliveryError(error) || isSnapshotReaderError(error)
          ? (error as { code: string }).code
          : "EVENT_DISPATCHER_FAILED";
      report("dispatcher", `error:${code}`, `Event delivery failed and will retry (${code}).`);
      throw error;
    }
  };

  const schedule = () => {
    if (stopped) {
      return;
    }
    timer = setTimeout(() => {
      running = guarded()
        .catch(() => undefined)
        .finally(schedule);
    }, intervalMs);
    timer.unref?.();
  };
  schedule();

  return Object.freeze({
    passNow: () => {
      const next = running.then(guarded, guarded);
      running = next.catch(() => undefined);
      return next;
    },
    stop: async () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      // A reconciler in flight is not waited for: its attempt ends now, recorded as failed and
      // retried by whichever process delivers next, and nothing it does afterwards commits.
      for (const cancel of [...cancellations]) {
        cancel();
      }
      await running.catch(() => undefined);
      for (const entry of entries) {
        await release(entry);
      }
    },
  });
}
