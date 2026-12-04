import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCursor, readWindowBatch, type SnapshotWindow, windowOf } from "../src/events/index.js";
import { EVENT_CONSUMER_CURSOR, EVENT_LOG_SOURCE } from "../src/events/log.js";
import {
  auditRecords,
  connect,
  dropEventInstallations,
  type EventInstallation,
  errorOf,
  eventInstallation,
  insertLegacyUser,
  insertUser,
  renameUser,
  rows,
  waitUntilBlocked,
} from "./support/event-installation.js";

/**
 * The dispatcher's delivery-state transitions against real PostgreSQL, as the runtime role (ADR 0085
 * §4–§5 and its task 11 acceptance criteria; plan task 11). Every call here is plain SQL, the way any
 * code holding the runtime role could make it: these functions are the boundary, so they are tested
 * without the dispatcher in front of them.
 */

afterAll(dropEventInstallations);

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli");
const LOCK_NAMESPACE = 1_500_000_011;

interface Claimed {
  readonly id: number;
  readonly generation: string;
  /** The claim's dedicated session, holding the consumer's advisory lock. */
  readonly session: Client;
}

async function register(install: EventInstallation, moduleId: string): Promise<number> {
  const result = await rows<{ id: number }>(
    install.runtime,
    "SELECT ekklesia_core_event_register_consumer($1, 'account-events') AS id",
    [moduleId],
  );
  return result[0]?.id as number;
}

async function claim(install: EventInstallation, id: number): Promise<Claimed> {
  const session = await connect(install.url);
  await session.query("SELECT pg_advisory_lock($1::integer, $2::integer)", [LOCK_NAMESPACE, id]);
  const result = await rows<{ generation: string }>(
    session,
    "SELECT ekklesia_core_event_claim($1)::text AS generation",
    [id],
  );
  return { id, generation: result[0]?.generation as string, session };
}

async function sql(client: Client, text: string, values: unknown[] = []): Promise<unknown> {
  const result = await rows<{ value: unknown }>(client, `SELECT ${text} AS value`, values);
  return result[0]?.value;
}

/** A consumer that has reconciled and is delivering from now on. */
async function delivering(install: EventInstallation, moduleId: string): Promise<Claimed> {
  const consumer = await claim(install, await register(install, moduleId));
  await sql(install.runtime, "ekklesia_core_event_begin_reconciliation($1, $2)", [
    consumer.id,
    consumer.generation,
  ]);
  await sql(install.runtime, "ekklesia_core_event_finish_reconciliation($1, $2)", [
    consumer.id,
    consumer.generation,
  ]);
  return consumer;
}

async function beginWindow(install: EventInstallation, consumer: Claimed): Promise<void> {
  await sql(install.runtime, "ekklesia_core_event_begin_window($1, $2)", [
    consumer.id,
    consumer.generation,
  ]);
}

/** The window's remaining events, read with the shared reader against the consumer's cursor. */
async function remaining(
  install: EventInstallation,
  consumer: Claimed,
): Promise<{ stream: string; version: number; type: string }[]> {
  const state = await readCursor(install.runtime, EVENT_CONSUMER_CURSOR, [String(consumer.id)]);
  const window = windowOf(state) as SnapshotWindow;
  const batch = await readWindowBatch(install.runtime, EVENT_LOG_SOURCE, window, { limit: 1000 });
  return batch.items.map((item) => ({
    stream: item.key[0] as string,
    version: Number(item.key[1]),
    type: item.row.type as string,
  }));
}

async function consumerRow(install: EventInstallation, id: number) {
  return (
    await rows<{
      state: string;
      pause_reason: string | null;
      paused_state: string | null;
      window_key: string[] | null;
      consecutive_failures: number;
      generation: string;
      next_attempt_at: Date | null;
    }>(
      install.runtime,
      `SELECT state, pause_reason, paused_state, window_key, consecutive_failures,
              generation::text, next_attempt_at
         FROM ekklesia_core_event_consumer WHERE id = $1`,
      [id],
    )
  )[0];
}

async function deferredRows(install: EventInstallation, id: number) {
  return rows<{
    stream: string;
    from_version: string;
    through_version: string;
    state: string;
    attempts: number;
    next_attempt_at: Date | null;
    last_error_code: string | null;
  }>(
    install.runtime,
    `SELECT stream, from_version::text, through_version::text, state, attempts, next_attempt_at,
            last_error_code
       FROM ekklesia_core_event_deferred_stream WHERE consumer_id = $1 ORDER BY stream`,
    [id],
  );
}

async function databaseNow(client: Client): Promise<Date> {
  return (await rows<{ now: Date }>(client, "SELECT now() AS now"))[0]?.now as Date;
}

describe("the runtime role writes delivery state only through Core's transitions (ADR 0085 §4.1)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("direct");
  }, 120_000);
  afterAll(async () => install?.close());

  it("refuses every direct write to the consumer, deferred-stream, delivery, and retention tables with 42501", async () => {
    const consumer = await delivering(install, "direct");
    const statements = [
      "INSERT INTO ekklesia_core_event_consumer (module_id, subscription_id) VALUES ('forged', 'x')",
      `UPDATE ekklesia_core_event_consumer SET window_key = NULL WHERE id = ${consumer.id}`,
      `UPDATE ekklesia_core_event_consumer SET generation = generation + 1 WHERE id = ${consumer.id}`,
      `DELETE FROM ekklesia_core_event_consumer WHERE id = ${consumer.id}`,
      `INSERT INTO ekklesia_core_event_deferred_stream (consumer_id, stream, from_version, through_version, state, first_failure_at) VALUES (${consumer.id}, 'account:x', 1, 1, 'retrying', now())`,
      "DELETE FROM ekklesia_core_event_deferred_stream",
      "UPDATE ekklesia_core_event_delivery SET restore_detected_at = NULL",
      "UPDATE ekklesia_core_event_delivery SET latest_snapshot = '1:1:'",
      "INSERT INTO ekklesia_core_event_retention_snapshot (snapshot) VALUES (pg_current_snapshot())",
      "DELETE FROM ekklesia_core_event_retention_snapshot",
      "TRUNCATE ekklesia_core_event_retention_snapshot",
      `SELECT 1 FROM ekklesia_core_event_consumer WHERE id = ${consumer.id} FOR UPDATE`,
    ];
    for (const statement of statements) {
      expect((await errorOf(() => install.runtime.query(statement))).code, statement).toBe("42501");
    }
  });

  it("refuses the internal helpers to the runtime role: only the transitions are callable", async () => {
    for (const statement of [
      "SELECT ekklesia_core_event_backoff(1)",
      "SELECT ekklesia_core_event_checked_snapshot()",
      "SELECT ekklesia_core_event_audit(NULL, true, 'events.rebaseline', 'installation', NULL, NULL, '{}')",
      "SELECT ekklesia_core_event_lock_consumer(1, 1)",
      "SELECT ekklesia_core_event_lock_consumer_unfenced(1)",
      "SELECT ekklesia_core_event_fail('E1F01')",
    ]) {
      expect((await errorOf(() => install.runtime.query(statement))).code, statement).toBe("42501");
    }
  });

  it("refuses TRUNCATE of the retention snapshots to the owner, by trigger", async () => {
    const error = await errorOf(() =>
      install.owner.query("TRUNCATE ekklesia_core_event_retention_snapshot"),
    );
    expect(error.message).toContain("TRUNCATE");
  });
});

describe("claim, fencing, and the window (ADR 0075 §3; ADR 0085 §4.2)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("window");
  }, 120_000);
  afterAll(async () => install?.close());

  it("refuses a claim from a session that does not hold the consumer's lock", async () => {
    const id = await register(install, "unlocked");
    const error = await errorOf(() =>
      install.runtime.query("SELECT ekklesia_core_event_claim($1)", [id]),
    );
    expect(error.code).toBe("E1C01");
  });

  it("refuses a stale generation on every claimer transition", async () => {
    const consumer = await delivering(install, "stale");
    // A second claim (here, after the first session's lock is released) supersedes the first.
    await consumer.session.end();
    const second = await claim(install, consumer.id);
    for (const call of [
      ["ekklesia_core_event_begin_window($1, $2)", [consumer.id, consumer.generation]],
      ["ekklesia_core_event_complete_window($1, $2)", [consumer.id, consumer.generation]],
      ["ekklesia_core_event_fence($1, $2)", [consumer.id, consumer.generation]],
      [
        "ekklesia_core_event_acknowledge($1, $2, 'account:x', 1, true)",
        [consumer.id, consumer.generation],
      ],
      ["ekklesia_core_event_resume($1, $2, now())", [consumer.id, consumer.generation]],
    ] as const) {
      const error = await errorOf(() => sql(install.runtime, call[0], [...call[1]]));
      expect(error.code, call[0]).toBe("E1F01");
    }
    await second.session.end();
  });

  it("acknowledges only the window's next event, one per call, and completes only an exhausted window", async () => {
    const consumer = await delivering(install, "next");
    await insertUser(install.runtime, "next-a");
    await insertUser(install.runtime, "next-b");
    await renameUser(install.runtime, "next-a", "A two");
    await beginWindow(install, consumer);
    const events = await remaining(install, consumer);
    expect(events.map((event) => `${event.stream}:${event.version}`)).toEqual([
      "account:next-a:1",
      "account:next-a:2",
      "account:next-b:1",
    ]);
    // Skipping ahead, a later version, an unknown event, and completing early are all refused.
    for (const [stream, version] of [
      ["account:next-b", 1],
      ["account:next-a", 2],
      ["account:nobody", 1],
    ] as const) {
      const error = await errorOf(() =>
        sql(install.runtime, "ekklesia_core_event_acknowledge($1, $2, $3, $4, true)", [
          consumer.id,
          consumer.generation,
          stream,
          version,
        ]),
      );
      expect(error.code).toBe("E1W01");
    }
    const early = await errorOf(() =>
      sql(install.runtime, "ekklesia_core_event_complete_window($1, $2)", [
        consumer.id,
        consumer.generation,
      ]),
    );
    expect(early.code).toBe("E1W01");
    // A second window cannot replace the one in progress.
    expect((await errorOf(() => beginWindow(install, consumer))).code).toBe("E1W01");

    for (const event of events) {
      await sql(install.runtime, "ekklesia_core_event_acknowledge($1, $2, $3, $4, true)", [
        consumer.id,
        consumer.generation,
        event.stream,
        event.version,
      ]);
    }
    await sql(install.runtime, "ekklesia_core_event_complete_window($1, $2)", [
      consumer.id,
      consumer.generation,
    ]);
    const after = await readCursor(install.runtime, EVENT_CONSUMER_CURSOR, [String(consumer.id)]);
    expect(after.target).toBeNull();
    expect(after.windowKey).toBeNull();
  });

  it("never accepts a snapshot: no transition takes one, and the window's target is taken inside", async () => {
    const signatures = await rows<{ signature: string }>(
      install.runtime,
      `SELECT p.oid::regprocedure::text AS signature
         FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname LIKE 'ekklesia_core_event_%' AND p.prosecdef`,
    );
    expect(signatures.length).toBeGreaterThan(20);
    for (const { signature } of signatures) {
      expect(signature).not.toContain("pg_snapshot");
      expect(signature).not.toContain("xid8");
    }
  });
});

describe("the reconciler fence (ADR 0020; ADR 0075 §3)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("fence");
  }, 120_000);
  afterAll(async () => install?.close());

  it("admits only the current attempt under the current claim, and holds transitions off through a locked commit", async () => {
    const consumer = await claim(install, await register(install, "fenced"));
    await sql(install.runtime, "ekklesia_core_event_begin_reconciliation($1, $2)", [
      consumer.id,
      consumer.generation,
    ]);
    const fence = (client: Client, generation: string, attempt: number, lock = true) =>
      sql(client, "ekklesia_core_event_reconcile_fence($1, $2, $3, NULL, $4)", [
        consumer.id,
        generation,
        attempt,
        lock,
      ]);
    // The current attempt is 0: admitted; another attempt, or a stale generation, is refused.
    await fence(install.runtime, consumer.generation, 0);
    expect((await errorOf(() => fence(install.runtime, consumer.generation, 1))).code).toBe(
      "E1S01",
    );
    expect(
      (await errorOf(() => fence(install.runtime, String(Number(consumer.generation) - 1), 0)))
        .code,
    ).toBe("E1F01");
    // The unlocked check (as a transaction begins) refuses the same way, and takes no lock.
    await fence(install.runtime, consumer.generation, 0, false);
    expect((await errorOf(() => fence(install.runtime, consumer.generation, 1, false))).code).toBe(
      "E1S01",
    );
    // While a reconciler's transaction holds the locked fence (taken just before its commit), the
    // attempt cannot be ended under it.
    await install.second.query("BEGIN");
    await fence(install.second, consumer.generation, 0);
    const failing = sql(
      install.runtime,
      "ekklesia_core_event_reconcile_failure($1, $2, 'reconciler-deadline', now())",
      [consumer.id, consumer.generation],
    );
    await waitUntilBlocked(install.pool, install.runtime);
    await install.second.query("COMMIT");
    await failing;
    // Attempt 0 is over: its fence now refuses, and after the finish so does every attempt's.
    expect((await errorOf(() => fence(install.runtime, consumer.generation, 0))).code).toBe(
      "E1S01",
    );
    await fence(install.runtime, consumer.generation, 1);
    await sql(install.runtime, "ekklesia_core_event_finish_reconciliation($1, $2)", [
      consumer.id,
      consumer.generation,
    ]);
    expect((await errorOf(() => fence(install.runtime, consumer.generation, 1))).code).toBe(
      "E1S01",
    );
    await consumer.session.end();
  });
});

describe("the shared-role limit is stated, not assumed away (ADR 0085 §4.4)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("shared");
  }, 120_000);
  afterAll(async () => install?.close());

  it("lets runtime SQL naming another consumer perform only that consumer's transitions, one event per call", async () => {
    const victim = await delivering(install, "victim");
    for (const id of ["shared-a", "shared-b", "shared-c"]) {
      await insertUser(install.runtime, id);
    }
    await beginWindow(install, victim);
    const events = await remaining(install, victim);
    expect(events).toHaveLength(3);

    // Another connection, the same role: the generation is readable, so it names the consumer.
    const intruder = install.second;
    const generation = (await consumerRow(install, victim.id))?.generation;
    // It cannot write the row, rewind the cursor, or move more than one event per call.
    expect(
      (
        await errorOf(() =>
          intruder.query(
            "UPDATE ekklesia_core_event_consumer SET window_key = NULL WHERE id = $1",
            [victim.id],
          ),
        )
      ).code,
    ).toBe("42501");
    expect(
      (
        await errorOf(() =>
          sql(intruder, "ekklesia_core_event_acknowledge($1, $2, $3, $4, false)", [
            victim.id,
            generation,
            events[2]?.stream,
            events[2]?.version,
          ]),
        )
      ).code,
    ).toBe("E1W01");
    // But repeated calls do advance it, without its handler: an unaudited skip in effect.
    for (const event of events) {
      await sql(intruder, "ekklesia_core_event_acknowledge($1, $2, $3, $4, false)", [
        victim.id,
        generation,
        event.stream,
        event.version,
      ]);
    }
    expect(await remaining(install, victim)).toEqual([]);
    expect(
      await auditRecords(install.runtime, ["events.stream.skip", "events.consumer.convert"]),
    ).toEqual([]);
  });

  it("lets it claim a consumer no dispatcher holds, fencing the real one out", async () => {
    const consumer = await delivering(install, "fenced-out");
    await consumer.session.end();
    const intruder = await claim(install, consumer.id);
    const error = await errorOf(() => beginWindow(install, consumer));
    expect(error.code).toBe("E1F01");
    await intruder.session.end();
  });
});

describe("failures, the retry schedule, and parking (ADR 0085 §5) under an injected clock", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("retry");
  }, 120_000);
  afterAll(async () => install?.close());

  async function failNext(consumer: Claimed, now: Date, code = "handler-failed") {
    const [event] = await remaining(install, consumer);
    return sql(install.runtime, "ekklesia_core_event_defer($1, $2, $3, $4, $5, $6)", [
      consumer.id,
      consumer.generation,
      event?.stream,
      event?.version,
      code,
      now.toISOString(),
    ]);
  }

  it("defers a failing stream at 30 s ±20 %, retries doubling to at most 1 h, and parks at 12 attempts", async () => {
    const consumer = await delivering(install, "schedule");
    await insertUser(install.runtime, "schedule-a");
    await beginWindow(install, consumer);
    const clock = new Date("2030-01-01T00:00:00.000Z");
    expect(await failNext(consumer, clock)).toBe("deferred");
    let [row] = await deferredRows(install, consumer.id);
    expect(row?.state).toBe("retrying");
    expect(row?.attempts).toBe(1);
    const firstDelay = (row?.next_attempt_at?.getTime() ?? 0) - clock.getTime();
    expect(firstDelay).toBeGreaterThanOrEqual(24_000);
    expect(firstDelay).toBeLessThanOrEqual(36_000);

    const delays: number[] = [];
    let outcome: unknown;
    for (let attempt = 2; attempt <= 12; attempt += 1) {
      outcome = await sql(
        install.runtime,
        "ekklesia_core_event_replay_failure($1, $2, 'account:schedule-a', 1, 'handler-failed', $3)",
        [consumer.id, consumer.generation, clock.toISOString()],
      );
      [row] = await deferredRows(install, consumer.id);
      if (row?.next_attempt_at) {
        delays.push(row.next_attempt_at.getTime() - clock.getTime());
      }
    }
    // Attempts 2..11 are scheduled, doubling from 60 s and capped at one hour; the 12th parks.
    expect(delays).toHaveLength(10);
    delays.forEach((delay, index) => {
      const base = Math.min(30_000 * 2 ** (index + 1), 3_600_000);
      expect(delay).toBeGreaterThanOrEqual(Math.floor(base * 0.8) - 1);
      expect(delay).toBeLessThanOrEqual(Math.min(base * 1.2, 3_600_000) + 1);
    });
    expect(Math.max(...delays)).toBeLessThanOrEqual(3_600_000);
    expect(outcome).toBe("parked");
    expect(row?.state).toBe("parked");
    expect(row?.attempts).toBe(12);
    expect(row?.next_attempt_at).toBeNull();
    expect(row?.last_error_code).toBe("handler-failed");
  });

  it("parks at 24 hours after the first failure, whichever comes first", async () => {
    const consumer = await delivering(install, "dayold");
    await insertUser(install.runtime, "dayold-a");
    await beginWindow(install, consumer);
    const started = await databaseNow(install.runtime);
    await failNext(consumer, started);
    const outcome = await sql(
      install.runtime,
      "ekklesia_core_event_replay_failure($1, $2, 'account:dayold-a', 1, 'handler-deadline', $3)",
      [consumer.id, consumer.generation, new Date(started.getTime() + 86_400_000).toISOString()],
    );
    expect(outcome).toBe("parked");
    expect((await deferredRows(install, consumer.id))[0]?.attempts).toBe(2);
  });

  it("records failure codes from a fixed set only", async () => {
    const consumer = await delivering(install, "codes");
    await insertUser(install.runtime, "codes-a");
    await beginWindow(install, consumer);
    for (const code of ["TypeError: x is undefined", "handler failed", "", "secret-token-abc"]) {
      const error = await errorOf(() => failNext(consumer, new Date(), code));
      expect(error.code, code).toBe("E1V01");
    }
  });

  it("pauses the consumer on the fifth consecutive failure, leaving the event in place, and resumes after backoff", async () => {
    const consumer = await delivering(install, "failing");
    for (let index = 1; index <= 6; index += 1) {
      await insertUser(install.runtime, `failing-${index}`);
    }
    await beginWindow(install, consumer);
    const clock = new Date("2030-02-01T00:00:00.000Z");
    const outcomes: unknown[] = [];
    for (let index = 1; index <= 5; index += 1) {
      outcomes.push(await failNext(consumer, clock));
    }
    expect(outcomes).toEqual(["deferred", "deferred", "deferred", "deferred", "paused-failing"]);
    // Four deferred streams, not five: the pause neither deferred nor acknowledged the fifth event.
    expect(await deferredRows(install, consumer.id)).toHaveLength(4);
    const paused = await consumerRow(install, consumer.id);
    expect(paused).toMatchObject({ state: "paused", pause_reason: "failing" });
    expect(paused?.window_key).toEqual(["account:failing-4", "1"]);
    expect((await remaining(install, consumer))[0]?.stream).toBe("account:failing-5");
    // No resume before the backoff is due; at it, delivery resumes at the same event.
    expect(
      (
        await errorOf(() =>
          sql(install.runtime, "ekklesia_core_event_resume($1, $2, $3)", [
            consumer.id,
            consumer.generation,
            clock.toISOString(),
          ]),
        )
      ).code,
    ).toBe("E1S01");
    await sql(install.runtime, "ekklesia_core_event_resume($1, $2, $3)", [
      consumer.id,
      consumer.generation,
      new Date(clock.getTime() + 3_600_000).toISOString(),
    ]);
    expect(await consumerRow(install, consumer.id)).toMatchObject({ state: "delivering" });
    expect((await remaining(install, consumer))[0]?.stream).toBe("account:failing-5");
  });
});

describe("the deferred-state bounds hold at the transition, under concurrency (ADR 0085 §5)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("bounds");
  }, 120_000);
  afterAll(async () => install?.close());

  it("pauses at 100 deferred streams without deferring, acknowledging, or dropping the event; replays continue; resumes below the limit", async () => {
    const consumer = await delivering(install, "limit");
    const values = Array.from(
      { length: 101 },
      (_, index) => `limit-${String(index).padStart(3, "0")}`,
    );
    await install.runtime.query(
      `INSERT INTO ekklesia_core_user (id, name, email)
       SELECT v, 'Name', v || '@example.org' FROM unnest($1::text[]) AS v`,
      [values],
    );
    await beginWindow(install, consumer);
    const clock = new Date("2030-03-01T00:00:00.000Z");
    // The owner resets the consecutive count between failures (a test shortcut for successes in
    // between), so only the limit trips.
    for (let index = 0; index < 100; index += 1) {
      const [event] = await remaining(install, consumer);
      expect(
        await sql(
          install.runtime,
          "ekklesia_core_event_defer($1, $2, $3, $4, 'handler-failed', $5)",
          [consumer.id, consumer.generation, event?.stream, event?.version, clock.toISOString()],
        ),
      ).toBe("deferred");
      await install.owner.query(
        "UPDATE ekklesia_core_event_consumer SET consecutive_failures = 0 WHERE id = $1",
        [consumer.id],
      );
    }
    expect(await deferredRows(install, consumer.id)).toHaveLength(100);
    const [last] = await remaining(install, consumer);
    expect(last?.stream).toBe("account:limit-100");

    // Two callers race for the 101st deferral with the same generation: the row lock serializes
    // them, so at most one transition decides, and the bound holds.
    await install.runtime.query("BEGIN");
    await install.second.query("BEGIN");
    const first = sql(
      install.runtime,
      "ekklesia_core_event_defer($1, $2, $3, $4, 'handler-failed', $5)",
      [consumer.id, consumer.generation, last?.stream, last?.version, clock.toISOString()],
    );
    const racing = sql(
      install.second,
      "ekklesia_core_event_defer($1, $2, $3, $4, 'handler-failed', $5)",
      [consumer.id, consumer.generation, last?.stream, last?.version, clock.toISOString()],
    ).then(
      (value) => ({ value }),
      (error: { code?: string }) => ({ error: error.code }),
    );
    expect(await first).toBe("paused-deferred-limit");
    await waitUntilBlocked(install.pool, install.second);
    await install.runtime.query("COMMIT");
    expect(await racing).toEqual({ error: "E1S01" });
    await install.second.query("ROLLBACK");

    expect(await deferredRows(install, consumer.id)).toHaveLength(100);
    expect(await consumerRow(install, consumer.id)).toMatchObject({
      state: "paused",
      pause_reason: "deferred-limit",
      window_key: ["account:limit-099", "1"],
    });
    expect((await remaining(install, consumer))[0]?.stream).toBe("account:limit-100");

    // Still at the limit, the pause cannot end; a replay (allowed while paused) frees a slot.
    expect(
      (
        await errorOf(() =>
          sql(install.runtime, "ekklesia_core_event_resume($1, $2, now())", [
            consumer.id,
            consumer.generation,
          ]),
        )
      ).code,
    ).toBe("E1S01");
    await sql(
      install.runtime,
      "ekklesia_core_event_replay_acknowledge($1, $2, 'account:limit-000', 1)",
      [consumer.id, consumer.generation],
    );
    await sql(install.runtime, "ekklesia_core_event_resume($1, $2, now())", [
      consumer.id,
      consumer.generation,
    ]);
    expect(await consumerRow(install, consumer.id)).toMatchObject({ state: "delivering" });
    expect((await remaining(install, consumer))[0]?.stream).toBe("account:limit-100");
  });

  it("converts a stream past 100 owed versions to reconciliation-required, audited, before releasing anything", async () => {
    const consumer = await delivering(install, "versions");
    await insertUser(install.runtime, "versions-a");
    await beginWindow(install, consumer);
    let [event] = await remaining(install, consumer);
    await sql(
      install.runtime,
      "ekklesia_core_event_defer($1, $2, $3, $4, 'handler-failed', now())",
      [consumer.id, consumer.generation, event?.stream, event?.version],
    );
    await sql(install.runtime, "ekklesia_core_event_complete_window($1, $2)", [
      consumer.id,
      consumer.generation,
    ]);
    for (let index = 0; index < 100; index += 1) {
      await renameUser(install.runtime, "versions-a", `Name ${index}`);
    }
    await beginWindow(install, consumer);
    const outcomes: unknown[] = [];
    for (;;) {
      [event] = await remaining(install, consumer);
      if (event === undefined) {
        break;
      }
      outcomes.push(
        await sql(install.runtime, "ekklesia_core_event_extend_deferral($1, $2, $3, $4)", [
          consumer.id,
          consumer.generation,
          event.stream,
          event.version,
        ]),
      );
    }
    // Versions 2..100 extend the range to 100 owed; version 101 would be the 101st, so it converts.
    expect(outcomes.filter((outcome) => outcome === "extended")).toHaveLength(99);
    expect(outcomes[99]).toBe("converted");
    const [row] = await deferredRows(install, consumer.id);
    expect(row).toMatchObject({
      state: "reconciliation-required",
      from_version: "1",
      through_version: "101",
    });
    const [record] = await auditRecords(install.runtime, ["events.consumer.convert"]);
    expect(record).toMatchObject({
      actor_kind: "system",
      target_kind: "module",
      target_id: "versions",
      subject_account_id: "versions-a",
      metadata: {
        subscription: "account-events",
        reason: "version-bound",
        fromVersion: 1,
        throughVersion: 101,
      },
    });
  });
});

describe("operator transitions write their audit record in the same transaction (ADR 0085 §4.6)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("operator");
  }, 120_000);
  afterAll(async () => install?.close());

  async function parked(moduleId: string, account: string): Promise<Claimed> {
    const consumer = await delivering(install, moduleId);
    await insertUser(install.runtime, account);
    await renameUser(install.runtime, account, "Again");
    await beginWindow(install, consumer);
    const [event] = await remaining(install, consumer);
    await sql(
      install.runtime,
      "ekklesia_core_event_defer($1, $2, $3, $4, 'handler-failed', now())",
      [consumer.id, consumer.generation, event?.stream, event?.version],
    );
    await sql(install.runtime, "ekklesia_core_event_extend_deferral($1, $2, $3, 2)", [
      consumer.id,
      consumer.generation,
      `account:${account}`,
    ]);
    // Park it through the budget, under the injected clock.
    await sql(
      install.runtime,
      "ekklesia_core_event_replay_failure($1, $2, $3, 1, 'handler-failed', now() + interval '2 days')",
      [consumer.id, consumer.generation, `account:${account}`],
    );
    return consumer;
  }

  const envelope = (action: string, metadata: Record<string, unknown>) =>
    JSON.stringify({
      source: "core",
      category: "platform",
      action,
      actionVersion: 1,
      outcome: "succeeded",
      actor: { kind: "operator" },
      authority: "operator",
      operatorLabel: { label: "test operator", systemUser: "tester" },
      metadata,
      retentionClass: "administrative",
    });

  it("refuses a skip without its record, or with a record for another action, and changes nothing", async () => {
    const consumer = await parked("skip-refused", "skip-refused-a");
    for (const given of [
      null,
      envelope("events.consumer.pause", {}),
      "[]",
      '{"source":"module"}',
    ]) {
      const error = await errorOf(() =>
        sql(
          install.runtime,
          "ekklesia_core_event_operator_skip($1, 'account:skip-refused-a', 1, $2::jsonb)",
          [consumer.id, given],
        ),
      );
      expect(error.code).toBe("E1A01");
    }
    expect((await deferredRows(install, consumer.id))[0]).toMatchObject({
      from_version: "1",
      state: "parked",
    });
    expect(await auditRecords(install.runtime, ["events.stream.skip"])).toEqual([]);
  });

  it("skips exactly the named head version, even called directly, and records the version and module", async () => {
    const consumer = await parked("skip", "skip-a");
    // A stale view of the head is refused.
    const stale = await errorOf(() =>
      sql(
        install.runtime,
        "ekklesia_core_event_operator_skip($1, 'account:skip-a', 2, $2::jsonb)",
        [
          consumer.id,
          envelope("events.stream.skip", { subscription: "account-events", version: 2 }),
        ],
      ),
    );
    expect(stale.code).toBe("E1W01");
    // The caller's metadata does not decide what is recorded: the transition does.
    await sql(
      install.runtime,
      "ekklesia_core_event_operator_skip($1, 'account:skip-a', 1, $2::jsonb)",
      [
        consumer.id,
        envelope("events.stream.skip", { subscription: "something-else", version: 999 }),
      ],
    );
    expect((await deferredRows(install, consumer.id))[0]).toMatchObject({
      from_version: "2",
      through_version: "2",
      state: "parked",
    });
    const records = await auditRecords(install.runtime, ["events.stream.skip"]);
    expect(records).toEqual([
      {
        action: "events.stream.skip",
        actor_kind: "operator",
        target_kind: "module",
        target_id: "skip",
        subject_account_id: "skip-a",
        operator_label: "test operator",
        metadata: { subscription: "account-events", version: 1 },
      },
    ]);
  });

  it("writes the skip's own record even when the caller reuses another record's idempotency key", async () => {
    const consumer = await parked("skip-reuse", "skip-reuse-a");
    // A record already holding the key, appended through the audit's own function.
    await install.runtime.query("SELECT ekklesia_core_security_audit_append($1::jsonb)", [
      JSON.stringify({
        ...JSON.parse(
          envelope("events.stream.skip", { subscription: "account-events", version: 1 }),
        ),
        target: { kind: "module", id: "skip-reuse" },
        idempotencyKey: "reused-key",
      }),
    ]);
    const existing = (await auditRecords(install.runtime, ["events.stream.skip"])).length;
    await sql(
      install.runtime,
      "ekklesia_core_event_operator_skip($1, 'account:skip-reuse-a', 1, $2::jsonb)",
      [
        consumer.id,
        JSON.stringify({
          ...JSON.parse(
            envelope("events.stream.skip", { subscription: "account-events", version: 1 }),
          ),
          idempotencyKey: "reused-key",
        }),
      ],
    );
    // A second record with the same key would be dropped by the append function: the transition
    // never passes the caller's key on, so its record is always its own.
    const records = await auditRecords(install.runtime, ["events.stream.skip"]);
    expect(records).toHaveLength(existing + 1);
    const keys = await rows<{ key: string | null }>(
      install.runtime,
      "SELECT idempotency_key AS key FROM ekklesia_core_security_audit WHERE action = 'events.stream.skip'",
    );
    expect(keys.filter((row) => row.key === "reused-key")).toHaveLength(1);
  });

  it("retries a parked stream with a fresh budget, and refuses one that is not parked", async () => {
    const consumer = await parked("retry", "retry-a");
    await sql(
      install.runtime,
      "ekklesia_core_event_operator_retry($1, 'account:retry-a', $2::jsonb)",
      [
        consumer.id,
        envelope("events.stream.retry", { subscription: "account-events", version: 1 }),
      ],
    );
    expect((await deferredRows(install, consumer.id))[0]).toMatchObject({
      state: "retrying",
      attempts: 0,
    });
    const again = await errorOf(() =>
      sql(install.runtime, "ekklesia_core_event_operator_retry($1, 'account:retry-a', $2::jsonb)", [
        consumer.id,
        envelope("events.stream.retry", { subscription: "account-events", version: 1 }),
      ]),
    );
    expect(again.code).toBe("E1S01");
    expect(await auditRecords(install.runtime, ["events.stream.retry"])).toHaveLength(1);
  });

  it("pauses and resumes a consumer, recording both, and keeps what the pause returns to", async () => {
    const consumer = await delivering(install, "pause");
    await sql(install.runtime, "ekklesia_core_event_operator_pause($1, $2::jsonb)", [
      consumer.id,
      envelope("events.consumer.pause", { subscription: "account-events" }),
    ]);
    expect(await consumerRow(install, consumer.id)).toMatchObject({
      state: "paused",
      pause_reason: "operator",
      paused_state: "delivering",
    });
    // The dispatcher cannot resume an operator's pause.
    expect(
      (
        await errorOf(() =>
          sql(install.runtime, "ekklesia_core_event_resume($1, $2, now() + interval '1 day')", [
            consumer.id,
            consumer.generation,
          ]),
        )
      ).code,
    ).toBe("E1S01");
    await sql(install.runtime, "ekklesia_core_event_operator_resume($1, $2::jsonb)", [
      consumer.id,
      envelope("events.consumer.resume", {
        subscription: "account-events",
        previousReason: "operator",
      }),
    ]);
    expect(await consumerRow(install, consumer.id)).toMatchObject({
      state: "delivering",
      pause_reason: null,
    });
    const records = await auditRecords(install.runtime, [
      "events.consumer.pause",
      "events.consumer.resume",
    ]);
    expect(records.map((record) => record.action)).toEqual([
      "events.consumer.pause",
      "events.consumer.resume",
    ]);
  });

  it("records a request to reconcile, which the claimer then begins", async () => {
    const consumer = await delivering(install, "reconcile");
    expect(
      (
        await errorOf(() =>
          sql(install.runtime, "ekklesia_core_event_begin_reconciliation($1, $2)", [
            consumer.id,
            consumer.generation,
          ]),
        )
      ).code,
    ).toBe("E1S01");
    await sql(install.runtime, "ekklesia_core_event_operator_reconcile($1, $2::jsonb)", [
      consumer.id,
      envelope("events.consumer.reconcile", { subscription: "account-events" }),
    ]);
    await sql(install.runtime, "ekklesia_core_event_begin_reconciliation($1, $2)", [
      consumer.id,
      consumer.generation,
    ]);
    expect(await consumerRow(install, consumer.id)).toMatchObject({ state: "reconciling" });
    expect(await auditRecords(install.runtime, ["events.consumer.reconcile"])).toHaveLength(1);
  });
});

describe("restore detection, re-baseline, retention, and expiry (ADR 0075 §3)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("restore");
  }, 120_000);
  afterAll(async () => install?.close());

  const operatorRebaseline = (reason: string) =>
    JSON.stringify({
      source: "core",
      category: "platform",
      action: "events.rebaseline",
      actionVersion: 1,
      outcome: "succeeded",
      actor: { kind: "operator" },
      authority: "operator",
      metadata: { reason, consumers: 0, events: 0 },
      retentionClass: "administrative",
    });

  it("refuses the automatic re-baseline while no restore is detected, and accepts an operator's at any time", async () => {
    const consumer = await delivering(install, "rebaseline-any");
    const refused = await errorOf(() =>
      sql(install.runtime, "ekklesia_core_event_rebaseline('restore-detected', NULL)"),
    );
    expect(refused.code).toBe("E1S01");
    expect(
      (await errorOf(() => sql(install.runtime, "ekklesia_core_event_rebaseline('repair', NULL)")))
        .code,
    ).toBe("E1A01");
    await insertUser(install.runtime, "rebaseline-any-a");
    expect(
      await sql(install.runtime, "ekklesia_core_event_rebaseline('repair', $1::jsonb)", [
        operatorRebaseline("repair"),
      ]),
    ).toBeGreaterThanOrEqual(1);
    // Every consumer reconciles; its old claim is fenced out; every committed event is frozen.
    expect(await consumerRow(install, consumer.id)).toMatchObject({ state: "reconciling" });
    expect((await errorOf(() => beginWindow(install, consumer))).code).toBe("E1F01");
    expect(
      await rows(install.runtime, "SELECT 1 FROM ekklesia_core_event WHERE xid <> '2'::xid8"),
    ).toEqual([]);
    const [record] = await auditRecords(install.runtime, ["events.rebaseline"]);
    expect(record).toMatchObject({
      actor_kind: "operator",
      target_kind: "installation",
      metadata: { reason: "repair" },
    });
  });

  it("fails delivery closed on the restore marker, and re-baselines automatically with Core as the actor", async () => {
    const consumer = await delivering(install, "restored");
    // A restore onto another cluster, simulated as check A would leave it: the marker is set.
    await install.owner.query(
      "UPDATE ekklesia_core_event_delivery SET restore_detected_at = now() WHERE id = 'singleton'",
    );
    expect((await errorOf(() => beginWindow(install, consumer))).code).toBe("E1R01");
    expect((await errorOf(() => sql(install.runtime, "ekklesia_core_event_prune(10)"))).code).toBe(
      "E1R01",
    );
    expect(
      (await errorOf(() => sql(install.runtime, "ekklesia_core_event_record_retention_snapshot()")))
        .code,
    ).toBe("E1R01");
    await sql(install.runtime, "ekklesia_core_event_rebaseline('restore-detected', NULL)");
    const delivery = await rows<{ restored: boolean; count: string }>(
      install.runtime,
      "SELECT restore_detected_at IS NOT NULL AS restored, rebaseline_count::text AS count FROM ekklesia_core_event_delivery",
    );
    expect(delivery[0]?.restored).toBe(false);
    const records = await auditRecords(install.runtime, ["events.rebaseline"]);
    expect(records.at(-1)).toMatchObject({
      actor_kind: "system",
      metadata: { reason: "restore-detected" },
    });
  });

  it("fails closed on check B: an event whose id is ahead of this cluster", async () => {
    const consumer = await delivering(install, "ahead");
    await insertUser(install.runtime, "ahead-a");
    // A restored event whose old transaction id this cluster has not reached yet.
    await install.owner.query(
      "UPDATE ekklesia_core_event SET xid = (pg_current_xact_id()::text::bigint + 1000000)::text::xid8 WHERE stream = 'account:ahead-a'",
    );
    expect((await errorOf(() => beginWindow(install, consumer))).code).toBe("E1R01");
    // Check B is a detected restore, so the automatic re-baseline is accepted, and clears it.
    await sql(install.runtime, "ekklesia_core_event_rebaseline('restore-detected', NULL)");
    await consumer.session.end();
    const consumerAgain = await claim(install, consumer.id);
    await sql(install.runtime, "ekklesia_core_event_begin_reconciliation($1, $2)", [
      consumerAgain.id,
      consumerAgain.generation,
    ]);
    await sql(install.runtime, "ekklesia_core_event_finish_reconciliation($1, $2)", [
      consumerAgain.id,
      consumerAgain.generation,
    ]);
    await beginWindow(install, consumerAgain);
    // The restored event was frozen: it is never delivered.
    expect(await remaining(install, consumerAgain)).toEqual([]);
  });

  it("prunes past the retention window, keeps every owed event, expires a consumer behind it, and converts at the ceiling", async () => {
    const consumer = await delivering(install, "retention");
    const behind = await delivering(install, "behind");
    await insertUser(install.runtime, "retention-owed");
    await insertUser(install.runtime, "retention-free");
    expect(await sql(install.runtime, "ekklesia_core_event_record_retention_snapshot()")).toBe(
      true,
    );
    // At most one every five minutes, whoever asks.
    expect(await sql(install.runtime, "ekklesia_core_event_record_retention_snapshot()")).toBe(
      false,
    );
    // One consumer passes both events after that snapshot: one handled, one deferred and owed.
    await beginWindow(install, consumer);
    for (const event of await remaining(install, consumer)) {
      if (event.stream === "account:retention-owed") {
        await sql(
          install.runtime,
          "ekklesia_core_event_defer($1, $2, $3, $4, 'handler-failed', now())",
          [consumer.id, consumer.generation, event.stream, event.version],
        );
      } else {
        await sql(install.runtime, "ekklesia_core_event_acknowledge($1, $2, $3, $4, true)", [
          consumer.id,
          consumer.generation,
          event.stream,
          event.version,
        ]);
      }
    }
    await sql(install.runtime, "ekklesia_core_event_complete_window($1, $2)", [
      consumer.id,
      consumer.generation,
    ]);
    // Nothing is older than the window yet.
    expect(await sql(install.runtime, "ekklesia_core_event_prune(1000)")).toBe("0");

    // The database's clock is the only clock retention uses: the snapshot is aged as the owner.
    await install.owner.query(
      "UPDATE ekklesia_core_event_retention_snapshot SET recorded_at = now() - interval '91 days'",
    );
    expect(
      Number(await sql(install.runtime, "ekklesia_core_event_prune(1000)")),
    ).toBeGreaterThanOrEqual(1);
    const left = await rows<{ stream: string }>(
      install.runtime,
      "SELECT stream FROM ekklesia_core_event WHERE stream LIKE 'account:retention-%' ORDER BY stream",
    );
    expect(left.map((row) => row.stream)).toEqual(["account:retention-owed"]);

    // The consumer that had passed everything pruned is current; the other is expired, and must
    // reconcile before it receives anything newer.
    expect((await errorOf(() => beginWindow(install, behind))).code).toBe("E1X01");
    await beginWindow(install, consumer);

    // Past the ceiling (the window again), the owed stream converts, audited, and is released only
    // by a later run.
    await install.owner.query(
      "UPDATE ekklesia_core_event_deferred_stream SET first_failure_at = now() - interval '91 days'",
    );
    expect(await sql(install.runtime, "ekklesia_core_event_prune(1000)")).toBe("0");
    expect((await deferredRows(install, consumer.id))[0]?.state).toBe("reconciliation-required");
    expect((await auditRecords(install.runtime, ["events.consumer.convert"])).at(-1)).toMatchObject(
      { metadata: { reason: "time-ceiling" }, subject_account_id: "retention-owed" },
    );
    expect(
      Number(await sql(install.runtime, "ekklesia_core_event_prune(1000)")),
    ).toBeGreaterThanOrEqual(1);
    expect(
      await rows(
        install.runtime,
        "SELECT 1 FROM ekklesia_core_event WHERE stream = 'account:retention-owed'",
      ),
    ).toEqual([]);
  });
});

describe("operator commands, as the CLI runs them (ADR 0085 §4.6)", () => {
  let install: EventInstallation;
  beforeAll(async () => {
    install = await eventInstallation("commands");
  }, 120_000);
  afterAll(async () => install?.close());

  const context = { operatorLabel: "Sam (sexton)", systemUser: "ekklesia" };

  it("refuses an unknown consumer, a stream that is not parked, and a stale head, and records nothing", async () => {
    const operations = await import("../src/events/operations.js");
    const consumer = await delivering(install, "commands");
    await insertUser(install.runtime, "cmd-a");
    await renameUser(install.runtime, "cmd-a", "Again");
    await beginWindow(install, consumer);
    const [event] = await remaining(install, consumer);
    await sql(
      install.runtime,
      "ekklesia_core_event_defer($1, $2, $3, $4, 'handler-failed', now())",
      [consumer.id, consumer.generation, event?.stream, event?.version],
    );
    const reference = { moduleId: "commands", subscriptionId: "account-events" };
    await expect(
      operations.pauseEventConsumer(install.pool, { ...reference, moduleId: "nobody" }, context),
    ).rejects.toMatchObject({ code: "EVENT_DELIVERY_NOT_FOUND" });
    await expect(
      operations.skipParkedEvent(
        install.pool,
        { ...reference, stream: "account:cmd-a", version: 1 },
        context,
      ),
    ).rejects.toMatchObject({ code: "EVENT_DELIVERY_STATE_INVALID" });
    await expect(
      operations.retryParkedStream(
        install.pool,
        { ...reference, stream: "account:cmd-a" },
        context,
      ),
    ).rejects.toMatchObject({ code: "EVENT_DELIVERY_STATE_INVALID" });
    await sql(
      install.runtime,
      "ekklesia_core_event_replay_failure($1, $2, 'account:cmd-a', 1, 'handler-failed', now() + interval '2 days')",
      [consumer.id, consumer.generation],
    );
    await expect(
      operations.skipParkedEvent(
        install.pool,
        { ...reference, stream: "account:cmd-a", version: 2 },
        context,
      ),
    ).rejects.toMatchObject({ code: "EVENT_DELIVERY_NOT_NEXT" });
    expect(
      await auditRecords(install.runtime, [
        "events.stream.skip",
        "events.stream.retry",
        "events.consumer.pause",
      ]),
    ).toEqual([]);

    await operations.skipParkedEvent(
      install.pool,
      { ...reference, stream: "account:cmd-a", version: 1 },
      context,
    );
    const [record] = await auditRecords(install.runtime, ["events.stream.skip"]);
    expect(record).toMatchObject({
      actor_kind: "operator",
      operator_label: "Sam (sexton)",
      target_id: "commands",
      subject_account_id: "cmd-a",
      metadata: { subscription: "account-events", version: 1 },
    });
    // The overview the list command and Doctor read shows the state, with no payload.
    const overview = await operations.readEventDeliveryOverview(install.runtime);
    const listed = overview.consumers.find((entry) => entry.moduleId === "commands");
    // The stream owed only the version skipped, so its row is gone.
    expect(listed?.deferred).toEqual({ retrying: 0, parked: 0, "reconciliation-required": 0 });
    expect(JSON.stringify(overview)).not.toContain("payload");
  });

  it("retries and skips by --stream-account-encoded, exactly the stream named, from the CLI (ADR 0100 §8)", async () => {
    // Two parked streams whose Accounts look alike in a URL: `.` (encoded `Lg`) and the literal `Lg`.
    const consumer = await delivering(install, "encoded-commands");
    // One event each (its creation), deferred in the window's order, then parked.
    await insertLegacyUser(install, ".");
    await insertUser(install.runtime, "Lg");
    await beginWindow(install, consumer);
    for (let index = 0; index < 2; index += 1) {
      const [event] = await remaining(install, consumer);
      expect(["account:.", "account:Lg"]).toContain(event?.stream);
      await sql(
        install.runtime,
        "ekklesia_core_event_defer($1, $2, $3, $4, 'handler-failed', now())",
        [consumer.id, consumer.generation, event?.stream, event?.version],
      );
    }
    const heads = Object.fromEntries(
      (await deferredRows(install, consumer.id)).map((row) => [row.stream, row.from_version]),
    );
    for (const stream of ["account:.", "account:Lg"]) {
      await sql(
        install.runtime,
        "ekklesia_core_event_replay_failure($1, $2, $3, $4, 'handler-failed', now() + interval '2 days')",
        [consumer.id, consumer.generation, stream, heads[stream]],
      );
    }
    const states = async () =>
      Object.fromEntries(
        (await deferredRows(install, consumer.id)).map((row) => [row.stream, row.state]),
      );
    expect(await states()).toEqual({ "account:.": "parked", "account:Lg": "parked" });
    const cli = (args: string) =>
      spawnSync(
        "bash",
        [
          "-c",
          `node "${path.join(dist, "events.js")}" ${args} --module encoded-commands --operator t`,
        ],
        {
          encoding: "utf8",
          env: { DATABASE_URL: install.url, NODE_ENV: "development", PATH: process.env.PATH ?? "" },
        },
      );
    // Both options, or a value that isn't canonical: refused before any database work.
    for (const args of [
      "retry --stream account:Lg --stream-account-encoded Lg",
      "retry --stream-account-encoded Lh",
    ]) {
      const refused = cli(args);
      expect(refused.status, args).toBe(2);
    }
    expect(await states()).toEqual({ "account:.": "parked", "account:Lg": "parked" });
    // The list shows the encoded option beside `.`'s stream, and none beside `Lg`'s.
    const listed = spawnSync(
      "bash",
      ["-c", `node "${path.join(dist, "events.js")}" list --streams`],
      {
        encoding: "utf8",
        env: { DATABASE_URL: install.url, NODE_ENV: "development", PATH: process.env.PATH ?? "" },
      },
    );
    expect(listed.stdout).toMatch(/ {4}account:\.: parked .* · --stream-account-encoded Lg\n/u);
    expect(listed.stdout).toMatch(/ {4}account:Lg: parked [^\n]*attempt\(s\)[^\n]*\n/u);
    expect(listed.stdout).not.toMatch(/account:Lg: [^\n]*--stream-account-encoded/u);

    const retried = cli("retry --stream-account-encoded Lg");
    expect(retried.status, retried.stderr).toBe(0);
    expect((await states())["account:Lg"]).toBe("parked");
    expect((await states())["account:."]).not.toBe("parked");
    const [retry] = (await auditRecords(install.runtime, ["events.stream.retry"])).slice(-1);
    expect(retry).toMatchObject({ subject_account_id: ".", target_id: "encoded-commands" });

    // The literal `Lg` names the other stream, never decoded.
    const skipped = cli(`skip --stream account:Lg --version ${heads["account:Lg"]}`);
    expect(skipped.status, skipped.stderr).toBe(0);
    const [skip] = (await auditRecords(install.runtime, ["events.stream.skip"])).slice(-1);
    expect(skip).toMatchObject({ subject_account_id: "Lg", target_id: "encoded-commands" });
  });

  it("re-baselines on an operator's request with its reason, and refuses a reason it does not know", async () => {
    const operations = await import("../src/events/operations.js");
    await expect(
      operations.rebaselineEventLog(install.pool, "because" as "other", context),
    ).rejects.toMatchObject({ code: "EVENT_DELIVERY_ARGUMENT_INVALID" });
    expect(
      await operations.rebaselineEventLog(install.pool, "restore", context),
    ).toBeGreaterThanOrEqual(1);
    const [record] = (await auditRecords(install.runtime, ["events.rebaseline"])).slice(-1);
    expect(record).toMatchObject({ actor_kind: "operator", metadata: { reason: "restore" } });
  });
});
