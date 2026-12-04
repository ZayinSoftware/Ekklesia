import { quoteIdentifier, quoteTable, type SnapshotSourceDefinition } from "./definitions.js";
import { SnapshotReaderError } from "./errors.js";
import { runQuery, type SnapshotSession } from "./session.js";
import { asPgSnapshot, type PgSnapshot } from "./snapshot.js";

/**
 * ADR 0075 §3's two restore checks. Stored transaction ids and snapshots belong to the cluster that
 * issued them; a logical restore onto another cluster can move ids backwards. Both checks are
 * impossible on the cluster that wrote the snapshots, so neither can fire falsely there.
 *
 * `latestSnapshot` is the most recent snapshot a reader recorded (any window's `target`, or a
 * retention snapshot). The store that owns it (the event log's installation state, ADR 0075 slice 2)
 * updates it whenever a reader records a target; nothing on the append path writes it.
 */

/**
 * **Check A**, the predicate an append function evaluates in the appending transaction:
 *
 * ```sql
 * pg_visible_in_snapshot(pg_current_xact_id(), latest_snapshot)
 * ```
 *
 * True means the appending transaction is visible in a snapshot taken before it began, which only a
 * different cluster can produce. The append still succeeds; it sets the store's durable *restore
 * detected* marker in the same transaction. Append functions are SQL (`core/drizzle`), so they embed
 * this expression; this function evaluates the same expression for Core code and tests.
 */
export const RESTORE_CHECK_A_EXPRESSION =
  "pg_visible_in_snapshot(pg_current_xact_id(), latest_snapshot)";

export async function appendSeesRestore(
  session: SnapshotSession,
  latestSnapshot: PgSnapshot | null,
): Promise<boolean> {
  if (latestSnapshot === null) {
    return false;
  }
  const rows = await runQuery<{ restored: boolean }>(
    session,
    "SELECT pg_visible_in_snapshot(pg_current_xact_id(), $1::pg_snapshot) AS restored",
    [asPgSnapshot(latestSnapshot)],
  );
  return rows[0]?.restored === true;
}

/**
 * **Check B**, and the snapshot it guards, in **one statement**: the snapshot that is about to become
 * a window's `target` (or a retention snapshot) is the statement's own snapshot, and in that same
 * snapshot no stored row has `xid >= xmax(current)` and `xmax(latestSnapshot) <= xmax(current)`.
 * On the original cluster every committed id is below the current `xmax`, and `xmax` never moves
 * backwards, so a violation means the ids came from another cluster: the reader fails closed with
 * `SNAPSHOT_READER_RESTORE_DETECTED` before any window could deliver out of order.
 */
export async function takeCheckedSnapshot(
  session: SnapshotSession,
  source: SnapshotSourceDefinition,
  latestSnapshot: PgSnapshot | null,
): Promise<PgSnapshot> {
  const xid = quoteIdentifier(source.xidColumn);
  const rows = await runQuery<{ snapshot: string; ahead: boolean; behind: boolean }>(
    session,
    `SELECT current.snapshot::text AS snapshot,
            EXISTS (
              SELECT 1 FROM ${quoteTable(source.table)}
               WHERE ${xid} >= pg_snapshot_xmax(current.snapshot)
            ) AS ahead,
            COALESCE(pg_snapshot_xmax($1::pg_snapshot) > pg_snapshot_xmax(current.snapshot), false)
              AS behind
       FROM (SELECT pg_current_snapshot() AS snapshot) AS current`,
    [latestSnapshot === null ? null : asPgSnapshot(latestSnapshot)],
  );
  const row = rows[0];
  if (row === undefined) {
    throw new SnapshotReaderError("SNAPSHOT_READER_QUERY_FAILED");
  }
  if (row.ahead || row.behind) {
    throw new SnapshotReaderError("SNAPSHOT_READER_RESTORE_DETECTED");
  }
  return asPgSnapshot(row.snapshot);
}
