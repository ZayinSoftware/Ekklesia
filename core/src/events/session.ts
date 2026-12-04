import type { Pool, PoolClient, QueryResultRow } from "pg";
import { SnapshotReaderError } from "./errors.js";

/**
 * The one thing every snapshot-reader operation needs: a PostgreSQL session inside a transaction
 * its **caller** opened, and will commit or roll back. No operation here begins, commits, or rolls
 * back a transaction, so the caller decides what commits together: for the event dispatcher, a
 * module handler's effects and the fenced acknowledgement (ADR 0075 §3); for the audit sealer, a
 * batch of links and its progress (ADR 0080 §6). A `pg` client checked out of a pool, or a
 * dedicated client, satisfies it.
 */
export interface SnapshotSession {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ readonly rows: Row[]; readonly rowCount: number | null }>;
}

/** Runs one statement, turning any driver failure into a sanitized `SNAPSHOT_READER_QUERY_FAILED`. */
export async function runQuery<Row extends QueryResultRow>(
  session: SnapshotSession,
  text: string,
  values: unknown[] = [],
): Promise<readonly Row[]> {
  try {
    const result = await session.query<Row>(text, values);
    return result.rows;
  } catch {
    throw new SnapshotReaderError("SNAPSHOT_READER_QUERY_FAILED");
  }
}

/**
 * Runs `work` in one `READ COMMITTED` transaction on a client checked out of `pool`, and owns that
 * client for exactly as long: it commits when `work` resolves, rolls back when it rejects, and
 * always returns the client. A client whose rollback failed, or that broke, is destroyed rather than
 * returned to the pool in an unknown state.
 *
 * `READ COMMITTED` is PostgreSQL's default and the isolation ADR 0075's append path requires; the
 * reader's own guarantees come from stored snapshots, not from the transaction's isolation. The
 * error `work` threw is rethrown unchanged; a failure to begin or commit becomes
 * `SNAPSHOT_READER_TRANSACTION_FAILED`.
 */
export async function withSnapshotTransaction<T>(
  pool: Pool,
  work: (session: SnapshotSession) => Promise<T>,
): Promise<T> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new SnapshotReaderError("SNAPSHOT_READER_TRANSACTION_FAILED");
  }
  let destroy = false;
  try {
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    } catch {
      destroy = true;
      throw new SnapshotReaderError("SNAPSHOT_READER_TRANSACTION_FAILED");
    }
    let value: T;
    try {
      value = await work(client);
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        destroy = true;
      }
      throw error;
    }
    let committed: boolean;
    try {
      // PostgreSQL answers COMMIT of an aborted transaction with ROLLBACK, not an error: a failed
      // statement whose error `work` swallowed must never read as committed progress.
      committed = (await client.query("COMMIT")).command === "COMMIT";
    } catch {
      destroy = true;
      throw new SnapshotReaderError("SNAPSHOT_READER_TRANSACTION_FAILED");
    }
    if (!committed) {
      throw new SnapshotReaderError("SNAPSHOT_READER_TRANSACTION_FAILED");
    }
    return value;
  } finally {
    client.release(destroy);
  }
}
