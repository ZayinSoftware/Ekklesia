import type { Pool, PoolClient } from "pg";
import {
  checkSecurityAuditIntegrity,
  isEventLogIntegrityProblem,
  type SecurityAuditIntegrityProblem,
} from "../audit/integrity.js";
import { type EventDeliveryOverview, readEventDeliveryOverview } from "./operations.js";
import {
  defineSnapshotCursor,
  defineSnapshotSource,
  type SnapshotCursorDefinition,
  type SnapshotSourceDefinition,
} from "./definitions.js";

/**
 * The platform event log's storage (ADR 0075 slice 2, as amended by ADR 0085 §2 and §3; Stage 2
 * implementation plan, task 10). Core-internal, like the reader it is built for.
 *
 * Events are appended **only** by the definer capture trigger on `ekklesia_core_user`
 * (`core/drizzle/0013_event_log.sql`), in the transaction that changed the Account. Core's code has no
 * way to append one, and needs none: there is no application producer (ADR 0085 §2.4). The
 * dispatcher (task 11, `./dispatcher.ts`) claims consumers with `EVENT_CONSUMER_CURSOR` and reads
 * windows of `EVENT_LOG_SOURCE` through the shared snapshot reader.
 */

/** The log as the snapshot reader reads it: windows in `(stream, stream_version)` order. */
export const EVENT_LOG_SOURCE: SnapshotSourceDefinition = defineSnapshotSource({
  table: { schema: "public", name: "ekklesia_core_event" },
  xidColumn: "xid",
  keyColumns: [
    { name: "stream", type: "text" },
    { name: "stream_version", type: "bigint" },
  ],
  columns: ["id", "type", "version", "occurred_at", "payload"],
});

/**
 * One cursor row per consumer (ADR 0075 §3), named by its integer id, the key its claim locks. The
 * cursor is **function-backed** (ADR 0085 §4.3): the runtime role holds `SELECT` only on the consumer
 * table, so the reader's writes go through the delivery functions of migration 0014, which apply the
 * reader's own predicates. The reader's reads are unchanged. A consumer's module and subscription
 * identify it to the dispatcher, which looks up its id.
 */
export const EVENT_CONSUMER_CURSOR: SnapshotCursorDefinition = defineSnapshotCursor({
  table: { schema: "public", name: "ekklesia_core_event_consumer" },
  identityColumns: ["id"],
  transitions: {
    claim: "ekklesia_core_event_claim",
    fence: "ekklesia_core_event_fence",
    beginWindow: "ekklesia_core_event_begin_window",
    advanceWindow: "ekklesia_core_event_acknowledge",
    completeWindow: "ekklesia_core_event_complete_window",
  },
});

/** The stream every account event is appended to (ADR 0075 §4). */
export function accountEventStream(accountId: string): `account:${string}` {
  return `account:${accountId}`;
}

/**
 * What `pnpm doctor` reports about the event log (`events.log`). Read-only. Counts and the names of
 * Core's own protections only: never an event, a payload, a stream, or an Account identifier.
 */
export interface EventLogDiagnosis {
  /** False until migration 0013 has been applied. */
  readonly installed: boolean;
  readonly events: number;
  readonly streams: number;
  readonly consumers: number;
  readonly deferredStreams: number;
  /** Whether the one delivery row exists. Without it, restore check A cannot run, and the capture
   * trigger refuses every change that would append an event. */
  readonly deliveryStatePresent: boolean;
  /** Restore check A's durable marker (ADR 0075 §3). */
  readonly restoreDetected: boolean;
  readonly rebaselines: number;
  /** The protection check's problems that concern the event log (ADR 0085 §2.6). */
  readonly protectionProblems: readonly SecurityAuditIntegrityProblem[];
  /** Delivery to consumers (plan task 11), or null before migration 0014 is applied. */
  readonly delivery: EventDeliveryOverview | null;
}

/** A sanitized failure to read the event log: never a driver message, SQL, or a cause. */
export class EventLogDiagnosisError extends Error {
  readonly code = "EVENT_LOG_UNAVAILABLE";

  constructor() {
    super("The event log could not be read safely.");
    this.name = "EventLogDiagnosisError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

const notInstalled: EventLogDiagnosis = Object.freeze({
  installed: false,
  events: 0,
  streams: 0,
  consumers: 0,
  deferredStreams: 0,
  deliveryStatePresent: false,
  restoreDetected: false,
  rebaselines: 0,
  protectionProblems: Object.freeze([]),
  delivery: null,
});

export async function readEventLogDiagnosis(pool: Pool): Promise<EventLogDiagnosis> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new EventLogDiagnosisError();
  }
  try {
    const installed = await client.query<{ installed: boolean }>(
      "SELECT to_regclass('ekklesia_core_event_delivery') IS NOT NULL AS installed",
    );
    if (installed.rows[0]?.installed !== true) {
      return notInstalled;
    }
    const counts = await client.query<{
      events: string;
      streams: string;
      consumers: string;
      deferred: string;
      present: boolean;
      restored: boolean | null;
      rebaselines: string | null;
    }>(
      `SELECT (SELECT count(*) FROM "ekklesia_core_event")::text AS events,
              (SELECT count(*) FROM "ekklesia_core_event_stream")::text AS streams,
              (SELECT count(*) FROM "ekklesia_core_event_consumer")::text AS consumers,
              (SELECT count(*) FROM "ekklesia_core_event_deferred_stream")::text AS deferred,
              d.id IS NOT NULL AS present,
              d.restore_detected_at IS NOT NULL AS restored,
              d.rebaseline_count::text AS rebaselines
         FROM (SELECT 1) AS one
         LEFT JOIN "ekklesia_core_event_delivery" AS d ON d.id = 'singleton'`,
    );
    const row = counts.rows[0];
    const integrity = await checkSecurityAuditIntegrity(client);
    const delivery = await readEventDeliveryOverview(client);
    return Object.freeze({
      installed: true,
      events: Number(row?.events ?? "0"),
      streams: Number(row?.streams ?? "0"),
      consumers: Number(row?.consumers ?? "0"),
      deferredStreams: Number(row?.deferred ?? "0"),
      deliveryStatePresent: row?.present === true,
      restoreDetected: row?.restored === true,
      rebaselines: Number(row?.rebaselines ?? "0"),
      protectionProblems: Object.freeze(integrity.problems.filter(isEventLogIntegrityProblem)),
      delivery: delivery.installed ? delivery : null,
    });
  } catch {
    throw new EventLogDiagnosisError();
  } finally {
    client.release();
  }
}
