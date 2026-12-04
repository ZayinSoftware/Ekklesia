import { randomBytes } from "node:crypto";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPrivilegeReconciliationSql } from "../src/database/index.js";
import {
  advanceWindow,
  appendSeesRestore,
  asPgSnapshot,
  BEGINNING_OF_HISTORY,
  beginWindow,
  checkSnapshotFeatureFloor,
  claimSnapshotReader,
  completeWindow,
  defineSnapshotCursor,
  defineSnapshotSource,
  fence,
  type PgSnapshot,
  RESTORE_CHECK_A_EXPRESSION,
  readCursor,
  readWindowBatch,
  restartCursor,
  SNAPSHOT_READER_POSTGRES_FLOOR,
  SNAPSHOT_WINDOW_MAXIMUM_BATCH,
  SnapshotReaderError,
  type SnapshotSession,
  type SnapshotWindow,
  takeCheckedSnapshot,
  verifySnapshotCursor,
  verifySnapshotSource,
  windowOf,
  withSnapshotTransaction,
} from "../src/events/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/**
 * Task 7 of the Stage 2 implementation plan: the shared snapshot-window reader against real
 * PostgreSQL. Every concurrency case steps its transactions explicitly on separate connections, so
 * commit order is chosen by the test, never by timing. The tables are fixtures shaped like ADR 0075's
 * event log (`(stream, stream_version)` keys) and ADR 0080's audit store (`position` keys); no Core
 * migration is involved, and nothing here exists in a real installation.
 */

const trackedDatabases = new Set<string>();

/**
 * The runtime role's URL (ADR 0084): the reader runs as the API's sealer does. The fixture tables
 * are the owner's, created as a module migration would create them and granted by the same
 * reconciliation, under the prefix `fixture_`.
 */
function databaseUrl(name: string, applicationName: string): string {
  const parsed = new URL(restrictedDatabaseFor(name).runtimeUrl);
  parsed.searchParams.set("application_name", applicationName);
  return parsed.toString();
}

const fixturePrefixes = ["fixture_"];

const fixtureSchema = `
  CREATE TABLE fixture_head (stream text COLLATE "C" PRIMARY KEY, last_version bigint NOT NULL);
  CREATE TABLE fixture_log (
    position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    stream text COLLATE "C" NOT NULL,
    stream_version bigint NOT NULL,
    xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
    payload text NOT NULL,
    PRIMARY KEY (stream, stream_version)
  );
  CREATE INDEX fixture_log_xid ON fixture_log (xid);
  CREATE TABLE fixture_cursor (
    reader text PRIMARY KEY,
    done_snapshot pg_snapshot,
    target_snapshot pg_snapshot,
    window_key jsonb,
    generation bigint NOT NULL DEFAULT 0
  );
  CREATE TABLE fixture_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    latest_snapshot pg_snapshot,
    restore_detected boolean NOT NULL DEFAULT false
  );
  INSERT INTO fixture_state DEFAULT VALUES;
  CREATE TABLE fixture_effect (
    reader text NOT NULL,
    stream text NOT NULL,
    stream_version bigint NOT NULL,
    generation bigint NOT NULL,
    UNIQUE (reader, stream, stream_version)
  );
  CREATE TABLE fixture_unrelated (note text);
  -- The append path ADR 0075 §3 describes, as a fixture: the stream head's row lock orders versions
  -- by commit, and restore check A runs on every append without ever failing it.
  CREATE FUNCTION fixture_append(p_stream text, p_payload text) RETURNS bigint
  LANGUAGE plpgsql AS $$
  DECLARE
    v bigint;
    latest_snapshot pg_snapshot;
  BEGIN
    INSERT INTO fixture_head (stream, last_version) VALUES (p_stream, 1)
      ON CONFLICT (stream) DO UPDATE SET last_version = fixture_head.last_version + 1
      RETURNING last_version INTO v;
    INSERT INTO fixture_log (stream, stream_version, payload) VALUES (p_stream, v, p_payload);
    SELECT s.latest_snapshot INTO latest_snapshot FROM fixture_state s;
    IF latest_snapshot IS NOT NULL AND ${RESTORE_CHECK_A_EXPRESSION} THEN
      UPDATE fixture_state SET restore_detected = true;
    END IF;
    RETURN v;
  END $$;
`;

const source = defineSnapshotSource({
  table: { schema: "public", name: "fixture_log" },
  xidColumn: "xid",
  keyColumns: [
    { name: "stream", type: "text" },
    { name: "stream_version", type: "bigint" },
  ],
  columns: ["position", "payload"],
});

/** The audit sealer's shape (ADR 0080 §6): one key, the position. */
const positionSource = defineSnapshotSource({
  table: { schema: "public", name: "fixture_log" },
  xidColumn: "xid",
  keyColumns: [{ name: "position", type: "bigint" }],
  columns: ["stream", "stream_version"],
});

const cursor = defineSnapshotCursor({
  table: { schema: "public", name: "fixture_cursor" },
  identityColumns: ["reader"],
});

interface Scenario {
  readonly name: string;
  readonly pool: Pool;
  readonly clients: Client[];
  url(applicationName: string): string;
  client(applicationName?: string): Promise<Client>;
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<T[]>;
  /** Runs DDL as the owner role, which alone may change the schema (ADR 0084). */
  asOwner(text: string): Promise<void>;
}

let scenario: Scenario;

beforeEach(async () => {
  const name = `ekk_snap_${process.pid}_${randomBytes(5).toString("hex")}`;
  trackedDatabases.add(name);
  const restricted = await createRestrictedDatabase(name, fixturePrefixes);
  const owner = new Client({ connectionString: restricted.ownerUrl });
  owner.on("error", () => undefined);
  await owner.connect();
  try {
    await owner.query("BEGIN");
    await owner.query(fixtureSchema);
    await owner.query(
      createPrivilegeReconciliationSql({
        modulePrefixes: fixturePrefixes,
        runtimeRole: restricted.roles.runtime,
        sealerRole: restricted.roles.sealer,
      }),
    );
    await owner.query("COMMIT");
  } finally {
    await owner.end();
  }
  await assertRestrictedRuntime(restricted.runtimeUrl);
  const pool = new Pool({ connectionString: databaseUrl(name, "snapshot-reader-pool"), max: 8 });
  pool.on("error", () => undefined);
  const clients: Client[] = [];
  scenario = {
    name,
    pool,
    clients,
    url: (applicationName) => databaseUrl(name, applicationName),
    async client(applicationName = "snapshot-reader-step") {
      const client = new Client({ connectionString: databaseUrl(name, applicationName) });
      client.on("error", () => undefined);
      await client.connect();
      clients.push(client);
      return client;
    },
    async query(text, values = []) {
      return (await pool.query(text, values)).rows;
    },
    async asOwner(text) {
      const owner = new Client({ connectionString: restricted.ownerUrl });
      owner.on("error", () => undefined);
      await owner.connect();
      try {
        await owner.query(text);
      } finally {
        await owner.end();
      }
    },
  };
  await addReader("a");
});

afterEach(async () => {
  for (const client of scenario.clients) {
    try {
      await client.end();
    } catch {
      // Already ended by the scenario.
    }
  }
  await scenario.pool.end();
  await dropRestrictedDatabase(scenario.name);
  trackedDatabases.delete(scenario.name);
});

afterAll(async () => {
  for (const name of [...trackedDatabases]) {
    await dropRestrictedDatabase(name);
  }
}, 120_000);

async function addReader(reader: string, done: PgSnapshot | null = BEGINNING_OF_HISTORY) {
  await scenario.query(
    "INSERT INTO fixture_cursor (reader, done_snapshot) VALUES ($1, $2::pg_snapshot)",
    [reader, done],
  );
}

async function append(stream: string, payload = "p", on?: SnapshotSession): Promise<string> {
  const target = on ?? scenario.pool;
  const result = await target.query<{ version: string }>(
    "SELECT fixture_append($1, $2)::text AS version",
    [stream, payload],
  );
  return `${stream}:${result.rows[0]?.version}`;
}

async function latestSnapshot(session: SnapshotSession): Promise<PgSnapshot | null> {
  const rows = await session.query<{ latest: string | null }>(
    "SELECT latest_snapshot::text AS latest FROM fixture_state",
  );
  const latest = rows.rows[0]?.latest ?? null;
  return latest === null ? null : asPgSnapshot(latest);
}

/** Starts a window as ADR 0075's dispatcher will: fenced, recording the target as `latestSnapshot`. */
async function begin(reader: string, generation = "0", from = source): Promise<SnapshotWindow> {
  return withSnapshotTransaction(scenario.pool, async (session) => {
    const window = await beginWindow(session, from, cursor, [reader], generation, {
      latestSnapshot: await latestSnapshot(session),
    });
    await session.query("UPDATE fixture_state SET latest_snapshot = $1::pg_snapshot", [
      window.target,
    ]);
    return window;
  });
}

interface DrainOptions {
  readonly limit?: number;
  /** Acknowledge each batch in one transaction instead of each row. */
  readonly perBatch?: boolean;
  readonly generation?: string;
  readonly onBatch?: (size: number) => void;
}

/**
 * Deals with every row of a window and completes it: each row's effect and the fenced
 * acknowledgement commit together, as ADR 0075's main pass and ADR 0080's sealer require.
 */
async function drain(reader: string, window: SnapshotWindow, options: DrainOptions = {}) {
  const generation = options.generation ?? "0";
  const delivered: string[] = [];
  let current = window;
  for (;;) {
    const batch = await withSnapshotTransaction(scenario.pool, (session) =>
      readWindowBatch(session, source, current, { limit: options.limit ?? 100 }),
    );
    options.onBatch?.(batch.items.length);
    const groups = options.perBatch ? [batch.items] : batch.items.map((item) => [item]);
    for (const group of groups) {
      const last = group.at(-1);
      if (last === undefined) {
        continue;
      }
      current = await withSnapshotTransaction(scenario.pool, async (session) => {
        for (const item of group) {
          await session.query(
            "INSERT INTO fixture_effect (reader, stream, stream_version, generation) VALUES ($1, $2, $3, $4)",
            [reader, item.row.stream, item.row.stream_version, generation],
          );
        }
        return advanceWindow(session, source, cursor, [reader], generation, current, last.key);
      });
      delivered.push(...group.map((item) => `${item.row.stream}:${item.row.stream_version}`));
    }
    if (batch.exhausted) {
      break;
    }
  }
  await withSnapshotTransaction(scenario.pool, (session) =>
    completeWindow(session, source, cursor, [reader], generation, current),
  );
  return delivered;
}

async function window(reader: string, options: DrainOptions = {}) {
  return drain(reader, await begin(reader, options.generation), options);
}

async function effects(reader: string): Promise<string[]> {
  const rows = await scenario.query<{ id: string }>(
    "SELECT stream || ':' || stream_version AS id FROM fixture_effect WHERE reader = $1 ORDER BY stream COLLATE \"C\", stream_version",
    [reader],
  );
  return rows.map((row) => row.id);
}

async function waitUntilBlocked(applicationName: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await scenario.query<{ blocked: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock') AS blocked",
      [applicationName],
    );
    if (rows[0]?.blocked) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The stepped transaction never blocked.");
}

/** The number of sessions open under `applicationName`, once it settles at `expected` (a closed
 * client's backend exits just after the socket closes). */
async function connections(applicationName: string, expected: number): Promise<number> {
  let count = Number.NaN;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const rows = await scenario.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1",
      [applicationName],
    );
    count = Number(rows[0]?.count);
    if (count === expected) {
      return count;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return count;
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<SnapshotReaderError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SnapshotReaderError);
  expect((error as SnapshotReaderError).code).toBe(code);
  return error as SnapshotReaderError;
}

function claimOptions(reader: string, applicationName: string, key = 1) {
  return {
    connect: () => scenario.client(applicationName),
    kind: "event-consumer" as const,
    key,
    cursor,
    identity: [reader],
  };
}

describe("snapshot-window reader (Stage 2 task 7, ADR 0075 §3)", () => {
  it("accepts the live fixture tables and this server's version", async () => {
    await withSnapshotTransaction(scenario.pool, async (session) => {
      await verifySnapshotSource(session, source);
      await verifySnapshotSource(session, positionSource);
      await verifySnapshotCursor(session, cursor);
      expect(await checkSnapshotFeatureFloor(session)).toBeGreaterThanOrEqual(
        SNAPSHOT_READER_POSTGRES_FLOOR,
      );
    });
  });

  it("refuses a source whose order is not the same on every server, or whose columns drifted", async () => {
    await scenario.asOwner(`
      CREATE TABLE drifted (stream text NOT NULL, stream_version bigint NOT NULL, xid bigint NOT NULL);
      GRANT SELECT ON drifted TO "${restrictedDatabaseFor(scenario.name).roles.runtime}";
    `);
    const drifted = (overrides: Partial<Parameters<typeof defineSnapshotSource>[0]>) =>
      defineSnapshotSource({
        table: { schema: "public", name: "drifted" },
        xidColumn: "xid",
        keyColumns: [{ name: "stream", type: "text" }],
        columns: [],
        ...overrides,
      });
    for (const definition of [
      drifted({}),
      drifted({ keyColumns: [{ name: "stream_version", type: "integer" }] }),
      defineSnapshotSource({ ...source, columns: ["missing"] }),
      defineSnapshotSource({ ...source, table: { schema: "public", name: "absent" } }),
    ]) {
      await expectCode(
        withSnapshotTransaction(scenario.pool, (session) =>
          verifySnapshotSource(session, definition),
        ),
        "SNAPSHOT_READER_SOURCE_INVALID",
      );
    }
  });

  it("an empty window completes, and moves done to its target", async () => {
    const opened = await begin("a");
    expect(await drain("a", opened)).toEqual([]);
    const state = await withSnapshotTransaction(scenario.pool, (s) => readCursor(s, cursor, ["a"]));
    expect(state).toMatchObject({ done: opened.target, target: null, windowKey: null });
  });

  it("reads a window in stable key order, in bounded batches, each row exactly once", async () => {
    const appended: string[] = [];
    const streams = ["m", "b", "z", "a", "q"];
    for (let index = 0; index < 400; index += 1) {
      appended.push(await append(streams[(index * 7) % streams.length] as string));
    }
    const sizes: number[] = [];
    const delivered = await window("a", { limit: 37, onBatch: (size) => sizes.push(size) });
    const expected = [...appended].sort((left, right) => {
      const [ls, lv] = left.split(":") as [string, string];
      const [rs, rv] = right.split(":") as [string, string];
      return ls === rs ? Number(lv) - Number(rv) : ls < rs ? -1 : 1;
    });
    expect(delivered).toEqual(expected);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(37);
    expect(await effects("a")).toEqual(expected);
  });

  it("bounds a large window to the batch limit, and refuses a larger one", async () => {
    await scenario.query(`
      INSERT INTO fixture_log (stream, stream_version, payload)
      SELECT 'bulk-' || (n % 50), n, repeat('x', 64) FROM generate_series(1, 10000) AS n
    `);
    const sizes: number[] = [];
    const delivered = await window("a", {
      limit: SNAPSHOT_WINDOW_MAXIMUM_BATCH,
      perBatch: true,
      onBatch: (size) => sizes.push(size),
    });
    expect(delivered).toHaveLength(10_000);
    expect(new Set(delivered).size).toBe(10_000);
    expect(Math.max(...sizes)).toBe(SNAPSHOT_WINDOW_MAXIMUM_BATCH);
    const opened = await begin("a");
    for (const limit of [0, SNAPSHOT_WINDOW_MAXIMUM_BATCH + 1, 1.5]) {
      await expectCode(
        withSnapshotTransaction(scenario.pool, (s) =>
          readWindowBatch(s, source, opened, { limit }),
        ),
        "SNAPSHOT_READER_DEFINITION_INVALID",
      );
    }
  });

  it("out-of-order commit by position: a lower position committed late is delivered once, next window", async () => {
    const t1 = await scenario.client();
    const t2 = await scenario.client();
    await t1.query("BEGIN");
    const late = await append("s1", "late", t1); // lower position, stays open
    await t2.query("BEGIN");
    const early = await append("s2", "early", t2); // higher position
    await t2.query("COMMIT");
    expect(await window("a")).toEqual([early]);
    await t1.query("COMMIT");
    expect(await window("a")).toEqual([late]);
    expect(await window("a")).toEqual([]);
    expect(await effects("a")).toEqual([late, early]);
  });

  it("out-of-order commit by transaction id: an older transaction appending later is not passed by", async () => {
    const t1 = await scenario.client();
    const t2 = await scenario.client();
    await t2.query("BEGIN");
    await t2.query("INSERT INTO fixture_unrelated VALUES ('takes an id first')");
    await t1.query("BEGIN");
    const one = await append("x", "t1", t1); // lower position, larger transaction id
    const two = await append("y", "t2", t2); // higher position, smaller transaction id
    const ids = await scenario.query<{ stream: string; xid: string }>(
      "SELECT stream, xid::text AS xid FROM fixture_log ORDER BY position",
    );
    expect(ids).toEqual([]); // neither is committed yet
    await t2.query("COMMIT");
    expect(await window("a")).toEqual([two]);
    await t1.query("COMMIT");
    const committed = await scenario.query<{ stream: string; xid: string; position: string }>(
      "SELECT stream, xid::text AS xid, position::text AS position FROM fixture_log ORDER BY position",
    );
    expect(committed.map((row) => row.stream)).toEqual(["x", "y"]);
    expect(BigInt(committed[1]?.xid as string)).toBeLessThan(BigInt(committed[0]?.xid as string));
    expect(await window("a")).toEqual([one]);
    expect(await effects("a")).toEqual([one, two]);
  });

  it("a transaction open when the window began stays out of it even if it commits mid-window", async () => {
    await append("before");
    const t1 = await scenario.client();
    await t1.query("BEGIN");
    const midway = await append("midway", "open at target", t1);
    // A later transaction completes, so T1's id is below the target's xmax and in its in-progress
    // list: only the target snapshot, not the read's own, keeps T1 out of this window.
    await append("later");
    const opened = await begin("a");
    const [t1Xid] = await t1
      .query<{ xid: string }>("SELECT pg_current_xact_id()::text AS xid")
      .then((r) => r.rows);
    expect(opened.target.split(":")[2]?.split(",")).toContain(t1Xid?.xid);
    await t1.query("COMMIT"); // committed now, but after the window's target was taken
    const batch = await withSnapshotTransaction(scenario.pool, (s) =>
      readWindowBatch(s, source, opened),
    );
    expect(batch.items.map((item) => item.row.stream)).toEqual(["before", "later"]);
    expect(await drain("a", opened)).toEqual(["before:1", "later:1"]);
    expect(await window("a")).toEqual([midway]);
  });

  it("fence alone refuses a superseded generation, for writes that are not on the cursor row", async () => {
    const claim = await claimSnapshotReader(claimOptions("a", "fence-only"));
    const current = claim?.generation as string;
    await withSnapshotTransaction(scenario.pool, (s) => fence(s, cursor, ["a"], current));
    for (const stale of ["0", String(BigInt(current) - 1n)]) {
      await expectCode(
        withSnapshotTransaction(scenario.pool, async (s) => {
          await s.query("INSERT INTO fixture_unrelated VALUES ('a deferred-row write')");
          await fence(s, cursor, ["a"], stale);
        }),
        "SNAPSHOT_READER_FENCED",
      );
    }
    expect(await scenario.query("SELECT * FROM fixture_unrelated")).toEqual([]);
    await claim?.release();
  });

  it("keeps a stream's versions in order across windows when appends to it contend", async () => {
    const t1 = await scenario.client();
    const t2 = await scenario.client("snapshot-reader-waiter");
    await t2.query("BEGIN");
    await t2.query("INSERT INTO fixture_unrelated VALUES ('the waiter holds the smaller id')");
    await t1.query("BEGIN");
    expect(await append("acct", "v1", t1)).toBe("acct:1");
    const waiting = append("acct", "v2", t2);
    await waitUntilBlocked("snapshot-reader-waiter");
    expect(await window("a")).toEqual([]);
    await t1.query("COMMIT");
    expect(await waiting).toBe("acct:2");
    expect(await window("a")).toEqual(["acct:1"]);
    await t2.query("COMMIT");
    expect(await window("a")).toEqual(["acct:2"]);
  });

  it("a window's membership is fixed by its snapshots while other transactions insert and modify rows", async () => {
    for (const stream of ["c", "d", "e", "f"]) {
      await append(stream);
    }
    const opened = await begin("a");
    const first = await withSnapshotTransaction(scenario.pool, (s) =>
      readWindowBatch(s, source, opened, { limit: 2 }),
    );
    expect(first.items.map((item) => item.row.stream)).toEqual(["c", "d"]);
    // Concurrent writers: rows before and after the resume key, and a change to a row in the window.
    const before = await append("a-before");
    const after = await append("z-after");
    await scenario.query("UPDATE fixture_log SET payload = 'modified' WHERE stream = 'e'");
    const rest = await withSnapshotTransaction(scenario.pool, (s) =>
      readWindowBatch(s, source, { ...opened, after: first.items[1]?.key ?? null }, { limit: 10 }),
    );
    expect(rest.items.map((item) => item.row.stream)).toEqual(["e", "f"]);
    expect(rest.items[0]?.row.payload).toBe("modified");
    expect(rest.exhausted).toBe(true);
    expect(await drain("a", opened)).toEqual(["c:1", "d:1", "e:1", "f:1"]);
    expect(await window("a")).toEqual([before, after]);
  });

  it("a rolled-back append is never read, and a rolled-back acknowledgement is retried, never skipped", async () => {
    const t1 = await scenario.client();
    await t1.query("BEGIN");
    await append("gone", "rolled back", t1);
    await t1.query("ROLLBACK");
    const kept = await append("gone", "kept");
    expect(kept).toBe("gone:1"); // no version gap
    await append("next");
    const opened = await begin("a");
    const batch = await withSnapshotTransaction(scenario.pool, (s) =>
      readWindowBatch(s, source, opened),
    );
    const head = batch.items[0];
    expect(head).toBeDefined();
    // The handler fails after its effect and the acknowledgement: both roll back together.
    await expect(
      withSnapshotTransaction(scenario.pool, async (session) => {
        await session.query(
          "INSERT INTO fixture_effect (reader, stream, stream_version, generation) VALUES ('a', 'gone', 1, 0)",
        );
        await advanceWindow(session, source, cursor, ["a"], "0", opened, head?.key ?? []);
        throw new Error("handler failed");
      }),
    ).rejects.toThrow("handler failed");
    expect(await effects("a")).toEqual([]);
    const state = await withSnapshotTransaction(scenario.pool, (s) => readCursor(s, cursor, ["a"]));
    expect(state.windowKey).toBeNull();
    // A statement error the caller swallowed can never commit progress.
    await expectCode(
      withSnapshotTransaction(scenario.pool, async (session) => {
        await advanceWindow(session, source, cursor, ["a"], "0", opened, head?.key ?? []);
        await session.query("SELECT 1 / 0").catch(() => undefined);
      }),
      "SNAPSHOT_READER_TRANSACTION_FAILED",
    );
    expect(await drain("a", windowOf(state) ?? opened)).toEqual(["gone:1", "next:1"]);
    expect(await effects("a")).toEqual(["gone:1", "next:1"]);
  });

  it("refuses to replace a window in progress, or to complete one with rows left", async () => {
    await append("r");
    await append("s");
    const opened = await begin("a");
    await expectCode(begin("a"), "SNAPSHOT_READER_WINDOW_STATE_INVALID");
    await expectCode(
      withSnapshotTransaction(scenario.pool, (s) =>
        completeWindow(s, source, cursor, ["a"], "0", opened),
      ),
      "SNAPSHOT_READER_WINDOW_STATE_INVALID",
    );
    await addReader("unstarted", null);
    await expectCode(begin("unstarted"), "SNAPSHOT_READER_WINDOW_STATE_INVALID");
    await expectCode(
      withSnapshotTransaction(scenario.pool, (s) => readCursor(s, cursor, ["nobody"])),
      "SNAPSHOT_READER_CURSOR_MISSING",
    );
  });

  it("crash mid-window: the next claimer resumes the same window from its key, losing nothing", async () => {
    const appended: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      appended.push(await append(`w${index}`));
    }
    const claimA = await claimSnapshotReader(claimOptions("a", "reader-a"));
    expect(claimA).toBeDefined();
    const generationA = claimA?.generation as string;
    let current = await begin("a", generationA);
    const batch = await withSnapshotTransaction(scenario.pool, (s) =>
      readWindowBatch(s, source, current),
    );
    for (const item of batch.items.slice(0, 3)) {
      current = await withSnapshotTransaction(scenario.pool, async (session) => {
        await session.query(
          "INSERT INTO fixture_effect (reader, stream, stream_version, generation) VALUES ('a', $1, $2, $3)",
          [item.row.stream, item.row.stream_version, generationA],
        );
        return advanceWindow(session, source, cursor, ["a"], generationA, current, item.key);
      });
    }
    // The fourth row is in flight: its effect is written but not committed when the process dies.
    const inFlight = await scenario.client("reader-a-handler");
    await inFlight.query("BEGIN");
    await inFlight.query(
      "INSERT INTO fixture_effect (reader, stream, stream_version, generation) VALUES ('a', 'w3', 1, $1)",
      [generationA],
    );
    await scenario.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name IN ('reader-a', 'reader-a-handler')",
    );
    const claimB = await claimSnapshotReader(claimOptions("a", "reader-b"));
    expect(claimB).toBeDefined();
    expect(BigInt(claimB?.generation as string)).toBe(BigInt(generationA) + 1n);
    await expectCode(claimA?.assertHeld() as Promise<void>, "SNAPSHOT_READER_CLAIM_LOST");
    expect(claimA?.lost).toBe(true);
    const resumed = await withSnapshotTransaction(scenario.pool, (s) =>
      readCursor(s, cursor, ["a"]),
    );
    const resumedWindow = windowOf(resumed);
    expect(resumedWindow?.target).toBe(current.target);
    expect(resumedWindow?.after).toEqual(["w2", "1"]);
    const rest = await drain("a", resumedWindow as SnapshotWindow, {
      generation: claimB?.generation as string,
    });
    expect(rest).toEqual(appended.slice(3));
    expect(await effects("a")).toEqual(appended);
    await claimA?.release();
    await claimB?.release();
  });

  it("two readers: only one claims, and a stale holder's progress and effects roll back", async () => {
    await append("f1");
    await append("f2");
    const claimA = await claimSnapshotReader(claimOptions("a", "fence-a"));
    expect(claimA).toBeDefined();
    expect(await claimSnapshotReader(claimOptions("a", "fence-b"))).toBeUndefined();
    expect(await connections("fence-b", 0)).toBe(0);
    await claimA?.assertHeld();

    const generationA = claimA?.generation as string;
    const opened = await begin("a", generationA);
    const batch = await withSnapshotTransaction(scenario.pool, (s) =>
      readWindowBatch(s, source, opened),
    );

    // A loses its lock without noticing (its session ends); B claims and moves the generation on.
    await scenario.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'fence-a'",
    );
    const claimB = await claimSnapshotReader(claimOptions("a", "fence-b"));
    expect(claimB).toBeDefined();
    await expectCode(claimA?.assertHeld() as Promise<void>, "SNAPSHOT_READER_CLAIM_LOST");

    // A still finishes its handler: its effect and its acknowledgement roll back together.
    await expectCode(
      withSnapshotTransaction(scenario.pool, async (session) => {
        await session.query(
          "INSERT INTO fixture_effect (reader, stream, stream_version, generation) VALUES ('a', 'f1', 1, $1)",
          [generationA],
        );
        await advanceWindow(
          session,
          source,
          cursor,
          ["a"],
          generationA,
          opened,
          batch.items[0]?.key ?? [],
        );
      }),
      "SNAPSHOT_READER_FENCED",
    );
    expect(await effects("a")).toEqual([]);
    expect(await drain("a", opened, { generation: claimB?.generation as string })).toEqual([
      "f1:1",
      "f2:1",
    ]);
    await claimA?.release();
    await claimB?.release();
  });

  it("a claim waits for the stale holder's open transaction, then sees its progress", async () => {
    await append("g1");
    await append("g2");
    const claimA = await claimSnapshotReader(claimOptions("a", "wait-a"));
    const generationA = claimA?.generation as string;
    const opened = await begin("a", generationA);
    const batch = await withSnapshotTransaction(scenario.pool, (s) =>
      readWindowBatch(s, source, opened),
    );
    await claimA?.release(); // A's lock is gone, but its transaction below is already fenced in.
    const holder = await scenario.client();
    await holder.query("BEGIN");
    await fence(holder, cursor, ["a"], generationA);
    const advanced = await advanceWindow(
      holder,
      source,
      cursor,
      ["a"],
      generationA,
      opened,
      batch.items[0]?.key ?? [],
    );
    const claiming = claimSnapshotReader(claimOptions("a", "wait-b"));
    await waitUntilBlocked("wait-b");
    await holder.query("COMMIT");
    const claimB = await claiming;
    const state = await withSnapshotTransaction(scenario.pool, (s) => readCursor(s, cursor, ["a"]));
    expect(state.windowKey).toEqual(advanced.after);
    expect(state.generation).toBe(claimB?.generation);
    await claimB?.release();
  });

  it("a long-running transaction delays nobody else's rows, and its own arrive after it commits", async () => {
    const long = await scenario.client();
    await long.query("BEGIN");
    const slow = await append("long", "slow", long);
    const delivered: string[] = [];
    for (let round = 0; round < 3; round += 1) {
      const quick = await append(`quick${round}`);
      expect(await window("a")).toEqual([quick]);
      delivered.push(quick);
    }
    const state = await withSnapshotTransaction(scenario.pool, (s) => readCursor(s, cursor, ["a"]));
    // The prefilter's range is held back by the open transaction (ADR 0075 §3's stated cost).
    const longXid = await long.query<{ xid: string }>("SELECT pg_current_xact_id()::text AS xid");
    expect(BigInt(state.done?.split(":")[0] as string)).toBeLessThanOrEqual(
      BigInt(longXid.rows[0]?.xid as string),
    );
    await long.query("COMMIT");
    expect(await window("a")).toEqual([slow]);
  });

  it("concurrent readers each read every committed row exactly once while writers append", async () => {
    await addReader("b");
    // Four writers contending for the same six streams, so versions are ordered by the head lock.
    const writers = Array.from({ length: 4 }, (_, writer) =>
      (async () => {
        for (let index = 0; index < 60; index += 1) {
          await append(`acct${(index + writer) % 6}`);
        }
      })(),
    );
    let finished = false;
    const written = Promise.allSettled(writers).finally(() => {
      finished = true;
    });
    const read = async (reader: string) => {
      const seen: string[] = [];
      while (!finished) {
        seen.push(...(await window(reader, { limit: 7 })));
      }
      seen.push(...(await window(reader, { limit: 7 })));
      return seen;
    };
    const [a, b] = await Promise.all([read("a"), read("b")]);
    await written;
    await Promise.all(writers);
    const all = await scenario.query<{ id: string }>(
      "SELECT stream || ':' || stream_version AS id FROM fixture_log",
    );
    expect(all).toHaveLength(240);
    for (const seen of [a, b]) {
      expect(new Set(seen).size).toBe(seen.length);
      expect([...seen].sort()).toEqual(all.map((row) => row.id).sort());
      const last = new Map<string, number>();
      for (const id of seen) {
        const [stream, version] = id.split(":") as [string, string];
        expect(Number(version)).toBe((last.get(stream) ?? 0) + 1);
        last.set(stream, Number(version));
      }
    }
  });

  it("serves the audit sealer's shape: one position key", async () => {
    await append("p1");
    await append("p2");
    const opened = await begin("a", "0", positionSource);
    const batch = await withSnapshotTransaction(scenario.pool, (s) =>
      readWindowBatch(s, positionSource, opened),
    );
    expect(batch.items.map((item) => item.key)).toEqual([["1"], ["2"]]);
    expect(batch.items.map((item) => item.row.stream)).toEqual(["p1", "p2"]);
  });

  it("restore check A never fires on this cluster, and fires for ids from another", async () => {
    for (let index = 0; index < 5; index += 1) {
      await append(`ra${index}`);
      await window("a");
    }
    const marker = async () =>
      (
        await scenario.query<{ restored: boolean }>(
          "SELECT restore_detected AS restored FROM fixture_state",
        )
      )[0]?.restored;
    expect(await marker()).toBe(false);
    expect(
      await withSnapshotTransaction(scenario.pool, async (s) =>
        appendSeesRestore(s, await latestSnapshot(s)),
      ),
    ).toBe(false);
    // Snapshots recorded by a cluster far ahead of this one, as a logical restore leaves them.
    const ahead = await scenario.query<{ snapshot: string }>(
      "SELECT (pg_snapshot_xmax(pg_current_snapshot())::text::bigint + 1000000)::text AS snapshot",
    );
    const future = asPgSnapshot(`${ahead[0]?.snapshot}:${ahead[0]?.snapshot}:`);
    await scenario.query("UPDATE fixture_state SET latest_snapshot = $1::pg_snapshot", [future]);
    await append("after-restore");
    expect(await marker()).toBe(true);
    expect(
      await withSnapshotTransaction(scenario.pool, async (s) => {
        await s.query("INSERT INTO fixture_unrelated VALUES ('appending')");
        return appendSeesRestore(s, future);
      }),
    ).toBe(true);
  });

  it("restore check B fails closed before a window when ids are ahead of this cluster", async () => {
    await append("ok");
    expect(await window("a")).toEqual(["ok:1"]);
    const before = await withSnapshotTransaction(scenario.pool, (s) =>
      readCursor(s, cursor, ["a"]),
    );
    const ahead = await scenario.query<{ xid: string }>(
      "SELECT (pg_snapshot_xmax(pg_current_snapshot())::text::bigint + 1000000)::text AS xid",
    );
    // A restored row whose old id this cluster has not reached yet.
    await scenario.query(
      "INSERT INTO fixture_log (stream, stream_version, payload, xid) VALUES ('restored', 1, 'p', $1::xid8)",
      [ahead[0]?.xid],
    );
    await expectCode(begin("a"), "SNAPSHOT_READER_RESTORE_DETECTED");
    await scenario.query("DELETE FROM fixture_log WHERE stream = 'restored'");
    // A recorded snapshot from a cluster that was further ahead.
    const future = asPgSnapshot(`${ahead[0]?.xid}:${ahead[0]?.xid}:`);
    await expectCode(
      withSnapshotTransaction(scenario.pool, (s) => takeCheckedSnapshot(s, source, future)),
      "SNAPSHOT_READER_RESTORE_DETECTED",
    );
    const after = await withSnapshotTransaction(scenario.pool, (s) => readCursor(s, cursor, ["a"]));
    expect(after).toEqual(before);
  });

  it("restarting a cursor discards its window and starts from the given snapshot, fenced", async () => {
    await append("old");
    const opened = await begin("a");
    const head = await withSnapshotTransaction(scenario.pool, (s) =>
      takeCheckedSnapshot(s, source, null),
    );
    await withSnapshotTransaction(scenario.pool, (s) => restartCursor(s, cursor, ["a"], "0", head));
    const state = await withSnapshotTransaction(scenario.pool, (s) => readCursor(s, cursor, ["a"]));
    expect(state).toMatchObject({ done: head, target: null, windowKey: null });
    expect(opened.target).toBeDefined();
    await append("new");
    expect(await window("a")).toEqual(["new:1"]);
    await expectCode(
      withSnapshotTransaction(scenario.pool, (s) => restartCursor(s, cursor, ["a"], "7", null)),
      "SNAPSHOT_READER_FENCED",
    );
  });

  it("owns its connections: released claims close, failed claims close, and the pool is returned", async () => {
    const claim = await claimSnapshotReader(claimOptions("a", "owned"));
    expect(await connections("owned", 1)).toBe(1);
    await claim?.release();
    await claim?.release();
    expect(await connections("owned", 0)).toBe(0);
    await expectCode(
      claimSnapshotReader(claimOptions("nobody", "missing-cursor")),
      "SNAPSHOT_READER_CURSOR_MISSING",
    );
    expect(await connections("missing-cursor", 0)).toBe(0);
    // The lock was released: another claim succeeds at once.
    const again = await claimSnapshotReader(claimOptions("a", "owned-again"));
    expect(again).toBeDefined();
    await again?.release();
    // A pooled client is refused, and destroyed rather than returned holding anything.
    const pooled = await scenario.pool.connect();
    await expectCode(
      claimSnapshotReader({
        ...claimOptions("a", "pooled"),
        connect: async () => pooled as unknown as Client,
      }),
      "SNAPSHOT_READER_DEFINITION_INVALID",
    );
    // Work that throws is rolled back and its client returned; the pool ends with nothing checked out.
    await expect(
      withSnapshotTransaction(scenario.pool, async (s) => {
        await s.query("INSERT INTO fixture_unrelated VALUES ('rolled back')");
        throw new Error("work failed");
      }),
    ).rejects.toThrow("work failed");
    expect(await scenario.query("SELECT * FROM fixture_unrelated")).toEqual([]);
    expect(scenario.pool.waitingCount).toBe(0);
    expect(scenario.pool.idleCount).toBe(scenario.pool.totalCount);
  });

  it("never lets a driver message, SQL, or value reach its errors", async () => {
    await scenario.asOwner("DROP TABLE fixture_log CASCADE");
    const error = await expectCode(
      withSnapshotTransaction(scenario.pool, (s) => takeCheckedSnapshot(s, source, null)),
      "SNAPSHOT_READER_QUERY_FAILED",
    );
    expect(error.message).toBe("A snapshot reader database operation failed.");
    expect(error.stack).toBe(`SnapshotReaderError: ${error.message}`);
    expect(JSON.stringify(error)).not.toMatch(/fixture_log|relation|SELECT/iu);
  });
});
