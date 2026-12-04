import {
  CURSOR_COLUMNS,
  checkIdentity,
  quoteIdentifier,
  quoteTable,
  type SnapshotCursorDefinition,
  type SnapshotKeyColumn,
  type SnapshotSourceDefinition,
  transitionKey,
} from "./definitions.js";
import { SnapshotReaderError, type SnapshotReaderErrorCode } from "./errors.js";
import { takeCheckedSnapshot } from "./restore.js";
import { runQuery, type SnapshotSession } from "./session.js";
import { asPgSnapshot, type PgSnapshot } from "./snapshot.js";

/**
 * ADR 0075 §3's snapshot windows, implemented once for every Core reader (the event dispatcher and
 * the audit sealer, ADR 0080 §7).
 *
 * A reader's progress is `done`: every row whose transaction is visible in `done` has been dealt
 * with. A window is the rows whose transaction is visible in `target` and not in `done`, where
 * `target` is recorded before anything is read. Membership depends only on the two stored
 * snapshots, never on when a query runs, so a window read in many batches, interrupted, resumed by
 * another process, or retried, always has exactly the same rows. Each committed row belongs to
 * exactly one window: the first whose `target` was taken after its transaction committed. A
 * transaction still open when `target` was taken lands in a later window, however early its id or
 * position, and a rolled-back one leaves no row.
 *
 * Every operation runs on a session inside a transaction its caller owns (`./session.ts`). Every
 * operation that changes progress is **fenced**: it changes the cursor row only while the row's
 * `generation` is the caller's, and raises `SNAPSHOT_READER_FENCED` otherwise, so the caller's whole
 * transaction rolls back. A reader whose claim was superseded can never record progress.
 */

/** One key value per key column, as text: a `bigint` or `integer` key in decimal. */
export type SnapshotWindowKey = readonly string[];

export interface SnapshotCursorState {
  readonly done: PgSnapshot | null;
  readonly target: PgSnapshot | null;
  readonly windowKey: SnapshotWindowKey | null;
  /** Decimal text of the `bigint` fencing token. */
  readonly generation: string;
}

/** A window in progress: what `readWindowBatch` reads, and where it resumes. */
export interface SnapshotWindow {
  readonly done: PgSnapshot;
  readonly target: PgSnapshot;
  /** The key of the last row dealt with, or null at the window's start. */
  readonly after: SnapshotWindowKey | null;
}

export interface SnapshotWindowItem {
  readonly key: SnapshotWindowKey;
  /** The source's `columns` and key columns, as PostgreSQL returned them. */
  readonly row: Readonly<Record<string, unknown>>;
}

export interface SnapshotWindowBatch {
  readonly items: readonly SnapshotWindowItem[];
  /** True when no row of the window lies after the last item: the window may be completed. */
  readonly exhausted: boolean;
}

/** The default and the largest number of rows one batch holds, so a reader's memory is bounded. */
export const SNAPSHOT_WINDOW_DEFAULT_BATCH = 100;
export const SNAPSHOT_WINDOW_MAXIMUM_BATCH = 1_000;

const generationPattern = /^(0|[1-9][0-9]{0,18})$/u;

function checkGeneration(generation: unknown): string {
  if (typeof generation !== "string" || !generationPattern.test(generation)) {
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }
  return generation;
}

const integerPattern = /^-?(0|[1-9][0-9]{0,18})$/u;

function checkKey(columns: readonly SnapshotKeyColumn[], key: unknown): SnapshotWindowKey {
  if (!Array.isArray(key) || key.length !== columns.length) {
    throw new SnapshotReaderError("SNAPSHOT_READER_WINDOW_STATE_INVALID");
  }
  return Object.freeze(
    key.map((value, index) => {
      const column = columns[index] as SnapshotKeyColumn;
      if (typeof value !== "string" || (column.type !== "text" && !integerPattern.test(value))) {
        throw new SnapshotReaderError("SNAPSHOT_READER_WINDOW_STATE_INVALID");
      }
      return value;
    }),
  );
}

function keyOf(
  columns: readonly SnapshotKeyColumn[],
  row: Record<string, unknown>,
): SnapshotWindowKey {
  return checkKey(
    columns,
    columns.map((column) => {
      const value = row[column.name];
      return typeof value === "number" || typeof value === "bigint" ? String(value) : value;
    }),
  );
}

function identityCondition(cursor: SnapshotCursorDefinition, firstParameter: number): string {
  return cursor.identityColumns
    .map((column, index) => `${quoteIdentifier(column)} = $${firstParameter + index}`)
    .join(" AND ");
}

function stateOf(row: {
  done: string | null;
  target: string | null;
  window_key: unknown;
  generation: string;
}): SnapshotCursorState {
  const windowKey = row.window_key;
  if (
    windowKey !== null &&
    (!Array.isArray(windowKey) || windowKey.some((value) => typeof value !== "string"))
  ) {
    throw new SnapshotReaderError("SNAPSHOT_READER_WINDOW_STATE_INVALID");
  }
  return Object.freeze({
    done: row.done === null ? null : asPgSnapshot(row.done),
    target: row.target === null ? null : asPgSnapshot(row.target),
    windowKey: windowKey === null ? null : Object.freeze([...(windowKey as string[])]),
    generation: checkGeneration(row.generation),
  });
}

const stateColumns = `${quoteIdentifier(CURSOR_COLUMNS.done)}::text AS done,
  ${quoteIdentifier(CURSOR_COLUMNS.target)}::text AS target,
  ${quoteIdentifier(CURSOR_COLUMNS.windowKey)} AS window_key,
  ${quoteIdentifier(CURSOR_COLUMNS.generation)}::text AS generation`;

/**
 * The reader's error for a function-backed cursor's refusal, by the SQLSTATE its functions raise
 * (`core/drizzle/0014_event_delivery.sql`). Anything else is a sanitized query failure.
 */
const transitionRefusals: Readonly<Record<string, SnapshotReaderErrorCode>> = Object.freeze({
  E1F01: "SNAPSHOT_READER_FENCED",
  E1W01: "SNAPSHOT_READER_WINDOW_STATE_INVALID",
  E1S01: "SNAPSHOT_READER_WINDOW_STATE_INVALID",
  E1X01: "SNAPSHOT_READER_WINDOW_STATE_INVALID",
  E1R01: "SNAPSHOT_READER_RESTORE_DETECTED",
  E1N01: "SNAPSHOT_READER_CURSOR_MISSING",
});

/** Calls one of a function-backed cursor's functions, mapping its refusals to the reader's errors. */
async function callTransition<Row extends Record<string, unknown>>(
  session: SnapshotSession,
  text: string,
  values: unknown[],
): Promise<readonly Row[]> {
  try {
    return (await session.query<Row>(text, values)).rows;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const mapped = typeof code === "string" ? transitionRefusals[code] : undefined;
    throw new SnapshotReaderError(mapped ?? "SNAPSHOT_READER_QUERY_FAILED");
  }
}

/** Reads a cursor row as it is, unlocked and unfenced: for resuming, diagnostics, and tests. */
export async function readCursor(
  session: SnapshotSession,
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
): Promise<SnapshotCursorState> {
  const values = checkIdentity(cursor, identity);
  const rows = await runQuery<{
    done: string | null;
    target: string | null;
    window_key: unknown;
    generation: string;
  }>(
    session,
    `SELECT ${stateColumns} FROM ${quoteTable(cursor.table)} WHERE ${identityCondition(cursor, 1)}`,
    [...values],
  );
  const row = rows[0];
  if (row === undefined) {
    throw new SnapshotReaderError("SNAPSHOT_READER_CURSOR_MISSING");
  }
  return stateOf(row);
}

/**
 * Locks the cursor row for the rest of the caller's transaction, and only if its generation is
 * still `generation`; otherwise `SNAPSHOT_READER_FENCED`. Every progress change below begins with
 * it. A transaction whose own writes are not on the cursor row (a deferred stream's replay,
 * ADR 0075 §3) calls it first, which fences those writes too: a claim cannot increment the
 * generation until this transaction ends, and a claim that already did makes it fail.
 */
export async function fence(
  session: SnapshotSession,
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
  generation: string,
): Promise<SnapshotCursorState> {
  const values = checkIdentity(cursor, identity);
  type CursorRow = {
    done: string | null;
    target: string | null;
    window_key: unknown;
    generation: string;
  };
  const rows =
    cursor.transitions === undefined
      ? await runQuery<CursorRow>(
          session,
          `SELECT ${stateColumns} FROM ${quoteTable(cursor.table)}
            WHERE ${identityCondition(cursor, 2)}
              AND ${quoteIdentifier(CURSOR_COLUMNS.generation)} = $1::bigint
            FOR UPDATE`,
          [checkGeneration(generation), ...values],
        )
      : await callTransition<CursorRow>(
          session,
          `SELECT done, target, window_key, generation
             FROM ${quoteIdentifier(cursor.transitions.fence)}($1::integer, $2::bigint)`,
          [transitionKey(cursor, values), checkGeneration(generation)],
        );
  const row = rows[0];
  if (row === undefined) {
    throw new SnapshotReaderError("SNAPSHOT_READER_FENCED");
  }
  return stateOf(row);
}

async function writeCursor(
  session: SnapshotSession,
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
  generation: string,
  next: { done: PgSnapshot | null; target: PgSnapshot | null; windowKey: SnapshotWindowKey | null },
): Promise<void> {
  const values = checkIdentity(cursor, identity);
  const rows = await runQuery(
    session,
    `UPDATE ${quoteTable(cursor.table)}
        SET ${quoteIdentifier(CURSOR_COLUMNS.done)} = $2::pg_snapshot,
            ${quoteIdentifier(CURSOR_COLUMNS.target)} = $3::pg_snapshot,
            ${quoteIdentifier(CURSOR_COLUMNS.windowKey)} = $4::jsonb
      WHERE ${identityCondition(cursor, 5)}
        AND ${quoteIdentifier(CURSOR_COLUMNS.generation)} = $1::bigint
      RETURNING 1`,
    [
      checkGeneration(generation),
      next.done,
      next.target,
      next.windowKey === null ? null : JSON.stringify(next.windowKey),
      ...values,
    ],
  );
  if (rows.length !== 1) {
    throw new SnapshotReaderError("SNAPSHOT_READER_FENCED");
  }
}

/** The window the cursor row records, or null between windows. */
export function windowOf(state: SnapshotCursorState): SnapshotWindow | null {
  if (state.target === null) {
    return null;
  }
  if (state.done === null) {
    throw new SnapshotReaderError("SNAPSHOT_READER_WINDOW_STATE_INVALID");
  }
  return Object.freeze({ done: state.done, target: state.target, after: state.windowKey });
}

export interface BeginWindowOptions {
  /** The store's `latestSnapshot` (ADR 0075 §3), for restore check B. Null before any was recorded. */
  readonly latestSnapshot: PgSnapshot | null;
}

/**
 * Starts a window, fenced: records `target := pg_current_snapshot()`, taken in the same statement
 * as restore check B and before anything of the window is read. The caller records the returned
 * `target` as the store's `latestSnapshot` in the same transaction.
 *
 * A window already in progress is never replaced (`SNAPSHOT_READER_WINDOW_STATE_INVALID`): it is
 * resumed with `windowOf`, because its rows may already be partly dealt with. A cursor with no
 * `done` has no starting point yet (an event consumer before its first reconciliation).
 */
export async function beginWindow(
  session: SnapshotSession,
  source: SnapshotSourceDefinition,
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
  generation: string,
  options: BeginWindowOptions,
): Promise<SnapshotWindow> {
  const state = await fence(session, cursor, identity, generation);
  if (state.target !== null || state.done === null) {
    throw new SnapshotReaderError("SNAPSHOT_READER_WINDOW_STATE_INVALID");
  }
  if (cursor.transitions !== undefined) {
    // The function takes `target` itself, with check B against the store's own latest snapshot,
    // and records it as that latest snapshot: the caller's `latestSnapshot` is not used.
    const begun = await callTransition<{ target: string }>(
      session,
      `SELECT ${quoteIdentifier(cursor.transitions.beginWindow)}($1::integer, $2::bigint) AS target`,
      [transitionKey(cursor, identity), checkGeneration(generation)],
    );
    return Object.freeze({ done: state.done, target: asPgSnapshot(begun[0]?.target), after: null });
  }
  const target = await takeCheckedSnapshot(session, source, options.latestSnapshot);
  await writeCursor(session, cursor, identity, generation, {
    done: state.done,
    target,
    windowKey: null,
  });
  return Object.freeze({ done: state.done, target, after: null });
}

export interface ReadWindowBatchOptions {
  /** At most this many rows; 1 to `SNAPSHOT_WINDOW_MAXIMUM_BATCH`, default `SNAPSHOT_WINDOW_DEFAULT_BATCH`. */
  readonly limit?: number;
}

function sourceQuery(source: SnapshotSourceDefinition, after: SnapshotWindowKey | null) {
  const xid = quoteIdentifier(source.xidColumn);
  const keys = source.keyColumns.map((column) => quoteIdentifier(column.name));
  const selected = [
    ...new Set([...source.columns, ...source.keyColumns.map((column) => column.name)]),
  ].map((name) => `${quoteIdentifier(name)}`);
  // $1 done, $2 target, $3 limit, then the resume key.
  const resume =
    after === null
      ? ""
      : `AND (${keys.join(", ")}) > (${source.keyColumns
          .map((column, index) => `$${4 + index}::${column.type}`)
          .join(", ")})`;
  return `SELECT ${selected.join(", ")}
            FROM ${quoteTable(source.table)}
           WHERE ${xid} >= pg_snapshot_xmin($1::pg_snapshot)
             AND ${xid} < pg_snapshot_xmax($2::pg_snapshot)
             AND pg_visible_in_snapshot(${xid}, $2::pg_snapshot)
             AND NOT pg_visible_in_snapshot(${xid}, $1::pg_snapshot)
             ${resume}
           ORDER BY ${keys.join(", ")}
           LIMIT $3`;
}

/**
 * Reads the next rows of a window, after `window.after`, in key order. Read-only and unfenced:
 * reading is safe to repeat, and only recording progress is fenced. The two `xid` range conditions
 * are the cheap index prefilter (ADR 0075 §3); they drop only rows the visibility conditions would.
 */
export async function readWindowBatch(
  session: SnapshotSession,
  source: SnapshotSourceDefinition,
  window: SnapshotWindow,
  options: ReadWindowBatchOptions = {},
): Promise<SnapshotWindowBatch> {
  const limit = options.limit ?? SNAPSHOT_WINDOW_DEFAULT_BATCH;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > SNAPSHOT_WINDOW_MAXIMUM_BATCH) {
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }
  const after = window.after === null ? null : checkKey(source.keyColumns, window.after);
  // One row more than asked, to know without a second query whether the window continues.
  const rows = await runQuery<Record<string, unknown>>(session, sourceQuery(source, after), [
    asPgSnapshot(window.done),
    asPgSnapshot(window.target),
    limit + 1,
    ...(after ?? []),
  ]);
  const items = rows
    .slice(0, limit)
    .map((row) =>
      Object.freeze({ key: keyOf(source.keyColumns, row), row: Object.freeze({ ...row }) }),
    );
  return Object.freeze({ items: Object.freeze(items), exhausted: rows.length <= limit });
}

/**
 * Records, fenced, that the window's rows up to and including `key` have been dealt with, in the
 * caller's transaction: commit it with whatever dealing with them meant (a handler's effects, a
 * batch of links), so the two commit together or not at all. Refuses a window other than the one
 * the cursor records.
 */
export async function advanceWindow(
  session: SnapshotSession,
  source: SnapshotSourceDefinition,
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
  generation: string,
  window: SnapshotWindow,
  key: SnapshotWindowKey,
): Promise<SnapshotWindow> {
  const checked = checkKey(source.keyColumns, key);
  const state = await fence(session, cursor, identity, generation);
  if (state.target !== window.target || state.done !== window.done) {
    throw new SnapshotReaderError("SNAPSHOT_READER_WINDOW_STATE_INVALID");
  }
  if (cursor.transitions !== undefined) {
    // One row only, and only the window's next: the function recomputes it with the reader's own
    // predicate and refuses any other key (ADR 0085 §4.2).
    const keyParameters = source.keyColumns
      .map((column, index) => `$${3 + index}::${column.type}`)
      .join(", ");
    await callTransition(
      session,
      `SELECT ${quoteIdentifier(cursor.transitions.advanceWindow)}($1::integer, $2::bigint, ${keyParameters})`,
      [transitionKey(cursor, identity), checkGeneration(generation), ...checked],
    );
    return Object.freeze({ done: window.done, target: window.target, after: checked });
  }
  await writeCursor(session, cursor, identity, generation, {
    done: window.done,
    target: window.target,
    windowKey: checked,
  });
  return Object.freeze({ done: window.done, target: window.target, after: checked });
}

/**
 * Sets a reader's starting point, fenced: `done := start`, with no window in progress. For the
 * steps that replace a reader's position rather than advance it: a new consumer's or an expired
 * one's reconciliation completing at its `reconcileHead`, and the re-baseline clearing a consumer
 * (`start` null) (ADR 0075 §3). A window in progress is discarded, which is what those steps
 * require: reconciliation already covers its rows.
 */
export async function restartCursor(
  session: SnapshotSession,
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
  generation: string,
  start: PgSnapshot | null,
): Promise<void> {
  if (cursor.transitions !== undefined) {
    // A function-backed cursor restarts only through its owner's own transitions.
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }
  await fence(session, cursor, identity, generation);
  await writeCursor(session, cursor, identity, generation, {
    done: start === null ? null : asPgSnapshot(start),
    target: null,
    windowKey: null,
  });
}

/**
 * Ends the window, fenced: `done := target`, and clears `target` and `window_key`. Only an exhausted
 * window ends: the remaining rows are checked in the same transaction, and a window with rows left
 * after its recorded key is refused (`SNAPSHOT_READER_WINDOW_STATE_INVALID`).
 */
export async function completeWindow(
  session: SnapshotSession,
  source: SnapshotSourceDefinition,
  cursor: SnapshotCursorDefinition,
  identity: readonly string[],
  generation: string,
  window: SnapshotWindow,
): Promise<PgSnapshot> {
  const state = await fence(session, cursor, identity, generation);
  if (state.target !== window.target || state.done !== window.done) {
    throw new SnapshotReaderError("SNAPSHOT_READER_WINDOW_STATE_INVALID");
  }
  const remaining = await readWindowBatch(
    session,
    source,
    { done: window.done, target: window.target, after: state.windowKey },
    { limit: 1 },
  );
  if (remaining.items.length > 0) {
    throw new SnapshotReaderError("SNAPSHOT_READER_WINDOW_STATE_INVALID");
  }
  if (cursor.transitions !== undefined) {
    // The function checks again, itself, that nothing is left in the window.
    await callTransition(
      session,
      `SELECT ${quoteIdentifier(cursor.transitions.completeWindow)}($1::integer, $2::bigint)`,
      [transitionKey(cursor, identity), checkGeneration(generation)],
    );
    return window.target;
  }
  await writeCursor(session, cursor, identity, generation, {
    done: window.target,
    target: null,
    windowKey: null,
  });
  return window.target;
}
