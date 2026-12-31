import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { databaseRoleNames } from "../src/database/index.js";
import {
  advanceWindow,
  beginWindow,
  claimSnapshotReader,
  completeWindow,
  fence,
  readCursor,
  readWindowBatch,
  restartCursor,
  type SnapshotReaderClaim,
  SnapshotReaderError,
  type SnapshotWindow,
  windowOf,
  withSnapshotTransaction,
} from "../src/events/index.js";
import { EVENT_CONSUMER_CURSOR, EVENT_LOG_SOURCE } from "../src/events/log.js";
import {
  connect,
  dropEventInstallations,
  type EventInstallation,
  eventInstallation,
  insertUser,
  renameUser,
  rows,
  waitUntilBlocked,
} from "./support/event-installation.js";

/**
 * Task 7's shared reader against the event consumer's **function-backed** cursor (ADR 0085 §4.3):
 * the same reader API its fixture suite (`snapshot-reader.integration.ts`) exercises, here over the
 * real event log and a consumer whose every write goes through migration 0014's functions, as the
 * runtime role. The cases mirror the fixture suite's; they are a second suite rather than the same
 * file, because this cursor is bound to Core's own log and its functions, so its rows are appended
 * by changing Accounts. What differs by design: one acknowledgement moves exactly one event, so a
 * batch cannot be acknowledged at once, and a restart is refused (only reconciliation and the
 * re-baseline restart this cursor).
 */

afterAll(dropEventInstallations);

let install: EventInstallation;
let consumerId: number;
const claims: SnapshotReaderClaim[] = [];

beforeEach(async () => {
  for (const claim of claims.splice(0)) {
    await claim.release();
  }
  await install?.close();
  install = await eventInstallation("reader");
  await install.owner.query(`
    CREATE TABLE reader_effect (stream text NOT NULL, version bigint NOT NULL, generation bigint NOT NULL,
      UNIQUE (stream, version));
    GRANT SELECT, INSERT ON reader_effect TO "${databaseRoleNames(install.name).runtime}";`);
  consumerId = (
    await rows<{ id: number }>(
      install.runtime,
      "SELECT ekklesia_core_event_register_consumer('reader', 'account-events') AS id",
    )
  )[0]?.id as number;
  // Give the consumer its starting point, as its first reconciliation does.
  const claim = await claimOf();
  await rows(install.runtime, "SELECT ekklesia_core_event_begin_reconciliation($1, $2)", [
    consumerId,
    claim.generation,
  ]);
  await rows(install.runtime, "SELECT ekklesia_core_event_finish_reconciliation($1, $2)", [
    consumerId,
    claim.generation,
  ]);
  await claim.release();
}, 120_000);

afterAll(async () => {
  for (const claim of claims.splice(0)) {
    await claim.release();
  }
  await install?.close();
});

const identity = () => [String(consumerId)];

async function claimOf(): Promise<SnapshotReaderClaim> {
  const claim = await claimSnapshotReader({
    connect: () => connect(install.url),
    cursor: EVENT_CONSUMER_CURSOR,
    identity: identity(),
    key: consumerId,
    kind: "event-consumer",
  });
  if (claim === undefined) {
    throw new Error("The consumer could not be claimed.");
  }
  claims.push(claim);
  return claim;
}

async function begin(generation: string): Promise<SnapshotWindow> {
  return withSnapshotTransaction(install.pool, (session) =>
    beginWindow(session, EVENT_LOG_SOURCE, EVENT_CONSUMER_CURSOR, identity(), generation, {
      latestSnapshot: null,
    }),
  );
}

/** Deals with every row of a window, one acknowledgement per row with its effect, then completes. */
async function drain(window: SnapshotWindow, generation: string): Promise<string[]> {
  const delivered: string[] = [];
  let current = window;
  for (;;) {
    const batch = await readWindowBatch(install.pool, EVENT_LOG_SOURCE, current, { limit: 2 });
    for (const item of batch.items) {
      current = await withSnapshotTransaction(install.pool, async (session) => {
        await session.query(
          "INSERT INTO reader_effect (stream, version, generation) VALUES ($1, $2, $3)",
          [item.row.stream, item.row.stream_version, generation],
        );
        return advanceWindow(
          session,
          EVENT_LOG_SOURCE,
          EVENT_CONSUMER_CURSOR,
          identity(),
          generation,
          current,
          item.key,
        );
      });
      delivered.push(`${String(item.row.stream).slice(8)}:${item.row.stream_version}`);
    }
    if (batch.exhausted) {
      break;
    }
  }
  await withSnapshotTransaction(install.pool, (session) =>
    completeWindow(
      session,
      EVENT_LOG_SOURCE,
      EVENT_CONSUMER_CURSOR,
      identity(),
      generation,
      current,
    ),
  );
  return delivered;
}

async function effects(): Promise<string[]> {
  return (
    await rows<{ id: string }>(
      install.runtime,
      `SELECT substr(stream, 9) || ':' || version AS id FROM reader_effect
        ORDER BY stream COLLATE "C", version`,
    )
  ).map((row) => row.id);
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(SnapshotReaderError);
  await promise.catch((error: SnapshotReaderError) => expect(error.code).toBe(code));
}

describe("the shared reader over the event consumer's function-backed cursor (ADR 0085 §4.3)", () => {
  it("an empty window completes, and moves done to its target", async () => {
    const claim = await claimOf();
    const window = await begin(claim.generation);
    expect(await drain(window, claim.generation)).toEqual([]);
    const state = await readCursor(install.runtime, EVENT_CONSUMER_CURSOR, identity());
    expect(state.done).toBe(window.target);
    expect(state.target).toBeNull();
  });

  it("reads a window in stable key order, in bounded batches, each row exactly once", async () => {
    await insertUser(install.runtime, "b");
    await insertUser(install.runtime, "a");
    await renameUser(install.runtime, "a", "A two");
    const claim = await claimOf();
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual([
      "a:1",
      "a:2",
      "b:1",
    ]);
    expect(await effects()).toEqual(["a:1", "a:2", "b:1"]);
  });

  it("out-of-order commit by position: a lower position committed late is delivered once, next window", async () => {
    const claim = await claimOf();
    await install.runtime.query("BEGIN");
    await insertUser(install.runtime, "t1");
    await insertUser(install.second, "t2");
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual(["t2:1"]);
    await install.runtime.query("COMMIT");
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual(["t1:1"]);
    expect(await effects()).toEqual(["t1:1", "t2:1"]);
  });

  it("out-of-order commit by transaction id: an older transaction appending later is not passed by", async () => {
    const claim = await claimOf();
    await install.second.query("BEGIN");
    await install.second.query("SELECT pg_current_xact_id()");
    await install.runtime.query("BEGIN");
    await insertUser(install.runtime, "x1");
    await insertUser(install.second, "x2");
    await install.second.query("COMMIT");
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual(["x2:1"]);
    await install.runtime.query("COMMIT");
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual(["x1:1"]);
  });

  it("keeps a stream's versions in order across windows when appends to it contend", async () => {
    await insertUser(install.runtime, "s");
    const claim = await claimOf();
    await drain(await begin(claim.generation), claim.generation);
    await install.second.query("BEGIN");
    await install.second.query("SELECT pg_current_xact_id()");
    await install.runtime.query("BEGIN");
    await renameUser(install.runtime, "s", "first");
    const blocked = renameUser(install.second, "s", "second");
    await waitUntilBlocked(install.pool, install.second);
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual([]);
    await install.runtime.query("COMMIT");
    await blocked;
    await install.second.query("COMMIT");
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual(["s:2", "s:3"]);
  });

  it("a rolled-back append is never read, and a rolled-back acknowledgement is retried, never skipped", async () => {
    await install.runtime.query("BEGIN");
    await insertUser(install.runtime, "gone");
    await install.runtime.query("ROLLBACK");
    await insertUser(install.runtime, "kept");
    const claim = await claimOf();
    const window = await begin(claim.generation);
    const [item] = (await readWindowBatch(install.pool, EVENT_LOG_SOURCE, window)).items;
    // The acknowledgement's transaction rolls back: nothing moved, and the same row comes again.
    await expect(
      withSnapshotTransaction(install.pool, async (session) => {
        await advanceWindow(
          session,
          EVENT_LOG_SOURCE,
          EVENT_CONSUMER_CURSOR,
          identity(),
          claim.generation,
          window,
          item?.key ?? [],
        );
        throw new Error("the handler failed after acknowledging");
      }),
    ).rejects.toThrow();
    expect(await drain(window, claim.generation)).toEqual(["kept:1"]);
  });

  it("refuses to replace a window in progress, to complete one with rows left, to skip ahead, or to restart", async () => {
    await insertUser(install.runtime, "r1");
    await insertUser(install.runtime, "r2");
    const claim = await claimOf();
    const window = await begin(claim.generation);
    await expectCode(begin(claim.generation), "SNAPSHOT_READER_WINDOW_STATE_INVALID");
    await expectCode(
      withSnapshotTransaction(install.pool, (session) =>
        completeWindow(
          session,
          EVENT_LOG_SOURCE,
          EVENT_CONSUMER_CURSOR,
          identity(),
          claim.generation,
          window,
        ),
      ),
      "SNAPSHOT_READER_WINDOW_STATE_INVALID",
    );
    // One acknowledgement moves exactly one row: naming the second row first is refused.
    await expectCode(
      withSnapshotTransaction(install.pool, (session) =>
        advanceWindow(
          session,
          EVENT_LOG_SOURCE,
          EVENT_CONSUMER_CURSOR,
          identity(),
          claim.generation,
          window,
          ["account:r2", "1"],
        ),
      ),
      "SNAPSHOT_READER_WINDOW_STATE_INVALID",
    );
    await expectCode(
      withSnapshotTransaction(install.pool, (session) =>
        restartCursor(session, EVENT_CONSUMER_CURSOR, identity(), claim.generation, null),
      ),
      "SNAPSHOT_READER_DEFINITION_INVALID",
    );
  });

  it("crash mid-window: the next claimer resumes the same window from its key, losing nothing", async () => {
    for (const id of ["c1", "c2", "c3"]) {
      await insertUser(install.runtime, id);
    }
    const first = await claimOf();
    const window = await begin(first.generation);
    const [item] = (await readWindowBatch(install.pool, EVENT_LOG_SOURCE, window, { limit: 1 }))
      .items;
    await withSnapshotTransaction(install.pool, async (session) => {
      await session.query(
        "INSERT INTO reader_effect (stream, version, generation) VALUES ($1, $2, $3)",
        [item?.row.stream, item?.row.stream_version, first.generation],
      );
      return advanceWindow(
        session,
        EVENT_LOG_SOURCE,
        EVENT_CONSUMER_CURSOR,
        identity(),
        first.generation,
        window,
        item?.key ?? [],
      );
    });
    await first.release();
    const second = await claimOf();
    const resumed = windowOf(await readCursor(install.runtime, EVENT_CONSUMER_CURSOR, identity()));
    expect(resumed?.target).toBe(window.target);
    expect(await drain(resumed as SnapshotWindow, second.generation)).toEqual(["c2:1", "c3:1"]);
    expect(await effects()).toEqual(["c1:1", "c2:1", "c3:1"]);
  });

  it("two readers: only one claims, and a stale holder's progress and effects roll back", async () => {
    await insertUser(install.runtime, "two");
    const holder = await claimOf();
    expect(
      await claimSnapshotReader({
        connect: () => connect(install.url),
        cursor: EVENT_CONSUMER_CURSOR,
        identity: identity(),
        key: consumerId,
        kind: "event-consumer",
      }),
    ).toBeUndefined();
    const window = await begin(holder.generation);
    await holder.release();
    const next = await claimOf();
    const [item] = (await readWindowBatch(install.pool, EVENT_LOG_SOURCE, window)).items;
    await expectCode(
      withSnapshotTransaction(install.pool, async (session) => {
        await session.query(
          "INSERT INTO reader_effect (stream, version, generation) VALUES ($1, $2, $3)",
          [item?.row.stream, item?.row.stream_version, holder.generation],
        );
        return advanceWindow(
          session,
          EVENT_LOG_SOURCE,
          EVENT_CONSUMER_CURSOR,
          identity(),
          holder.generation,
          window,
          item?.key ?? [],
        );
      }),
      "SNAPSHOT_READER_FENCED",
    );
    expect(await effects()).toEqual([]);
    expect(await drain(window, next.generation)).toEqual(["two:1"]);
  });

  it("fence alone refuses a superseded generation, for writes that are not on the cursor row", async () => {
    const stale = await claimOf();
    await stale.release();
    await claimOf();
    await expectCode(
      withSnapshotTransaction(install.pool, (session) =>
        fence(session, EVENT_CONSUMER_CURSOR, identity(), stale.generation),
      ),
      "SNAPSHOT_READER_FENCED",
    );
  });

  it("a long-running transaction delays nobody else's rows, and its own arrive after it commits", async () => {
    const claim = await claimOf();
    await install.second.query("BEGIN");
    await insertUser(install.second, "slow");
    await insertUser(install.runtime, "fast");
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual(["fast:1"]);
    await install.second.query("COMMIT");
    expect(await drain(await begin(claim.generation), claim.generation)).toEqual(["slow:1"]);
  });

  it("restore check B fails closed before a window when ids are ahead of this cluster", async () => {
    await insertUser(install.runtime, "ahead");
    await install.owner.query(
      "UPDATE ekklesia_core_event SET xid = (pg_current_xact_id()::text::bigint + 1000000)::text::xid8",
    );
    const claim = await claimOf();
    await expectCode(begin(claim.generation), "SNAPSHOT_READER_RESTORE_DETECTED");
  });

  it("owns its connections: a released claim closes its dedicated connection", async () => {
    const claim = await claimOf();
    const before = await rows<{ n: string }>(
      install.runtime,
      "SELECT count(*)::text AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = 1500000011::oid",
    );
    expect(before[0]?.n).toBe("1");
    await claim.release();
    const after = await rows<{ n: string }>(
      install.runtime,
      "SELECT count(*)::text AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = 1500000011::oid",
    );
    expect(after[0]?.n).toBe("0");
  });
});
