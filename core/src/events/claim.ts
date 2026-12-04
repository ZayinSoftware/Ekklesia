import type { Client } from "pg";
import {
  CURSOR_COLUMNS,
  checkIdentity,
  quoteIdentifier,
  quoteTable,
  type SnapshotCursorDefinition,
  transitionKey,
} from "./definitions.js";
import { SnapshotReaderError } from "./errors.js";

/**
 * ADR 0075 §3's claim: exactly one process reads for a given cursor at a time. It holds a
 * session-level advisory lock (`pg_try_advisory_lock`) on a connection dedicated to it, never a
 * pooled one, and claiming increments the cursor's `generation`, the fencing token every progress
 * change checks (`./window.ts`). A process that dies, or whose connection drops, loses the lock with
 * its session, and the next claimer continues from the stored cursor. A process that lost its lock
 * without noticing still cannot record progress: its generation no longer matches.
 *
 * Advisory locks use PostgreSQL's two-key space, `(namespace, key)`, with one namespace per kind of
 * reader. The namespaces are distinct from every other Core lock: the migration runner's
 * (1_162_562_380, two-key), platform-owner bootstrap's (1_500_000_001) and the initial owner's
 * (1_500_000_003), both two-key, and the grant serializer's, which uses the separate single-key
 * space. Advisory locks are per database.
 */
export const SNAPSHOT_READER_LOCK_NAMESPACES = Object.freeze({
  /** An event consumer (ADR 0075 §3), keyed by its consumer row's integer id. */
  "event-consumer": 1_500_000_011,
  /** The security audit sealer (ADR 0080 §6), which has one key. */
  "audit-sealer": 1_500_000_012,
});

export type SnapshotReaderKind = keyof typeof SNAPSHOT_READER_LOCK_NAMESPACES;

export interface ClaimSnapshotReaderOptions {
  /**
   * Opens the connection the claim holds. It must be a connection of its own, never one checked out
   * of a pool: the claim owns it from the moment it is returned, and always closes it on release or
   * failure. A pooled client is refused.
   */
  readonly connect: () => Promise<Client>;
  readonly kind: SnapshotReaderKind;
  /** The reader's 32-bit lock key within its kind, for example an event consumer row's id. */
  readonly key: number;
  readonly cursor: SnapshotCursorDefinition;
  readonly identity: readonly string[];
}

export interface SnapshotReaderClaim {
  /** The fencing token this claim made: decimal text of the cursor's new `generation`. */
  readonly generation: string;
  /** True once the claim's connection has failed or ended. Progress is still safe: it is fenced. */
  readonly lost: boolean;
  /** Confirms on the claim's own connection that its lock is still held, or `SNAPSHOT_READER_CLAIM_LOST`. */
  assertHeld(): Promise<void>;
  /** Releases the lock and closes the connection. Idempotent, and never throws. */
  release(): Promise<void>;
}

const int32Minimum = -(2 ** 31);
const int32Maximum = 2 ** 31 - 1;

async function closeQuietly(client: Client): Promise<void> {
  try {
    await client.end();
  } catch {
    // The connection is gone either way, and with it every session-level lock it held.
  }
}

/**
 * Tries to claim a reader. Resolves to the claim, or to `undefined` when another session holds it
 * (the lock was not waited for). Throws `SNAPSHOT_READER_CURSOR_MISSING` when the cursor row does
 * not exist, and `SNAPSHOT_READER_CLAIM_FAILED` for any connection or database failure; in every
 * case but success the connection is closed.
 */
export async function claimSnapshotReader(
  options: ClaimSnapshotReaderOptions,
): Promise<SnapshotReaderClaim | undefined> {
  const namespace = SNAPSHOT_READER_LOCK_NAMESPACES[options.kind];
  if (
    namespace === undefined ||
    !Number.isSafeInteger(options.key) ||
    options.key < int32Minimum ||
    options.key > int32Maximum ||
    typeof options.connect !== "function"
  ) {
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }
  const identity = checkIdentity(options.cursor, options.identity);
  const key = options.key;
  const transitions = options.cursor.transitions;
  if (transitions !== undefined && transitionKey(options.cursor, identity) !== key) {
    // A function-backed cursor is named by its claim key: the two must be the same row.
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }

  let client: Client;
  try {
    client = await options.connect();
  } catch {
    throw new SnapshotReaderError("SNAPSHOT_READER_CLAIM_FAILED");
  }
  if (typeof (client as unknown as { release?: unknown }).release === "function") {
    // A pooled client: the lock would outlive this claim on a connection the pool hands to others.
    (client as unknown as { release: (destroy: boolean) => void }).release(true);
    throw new SnapshotReaderError("SNAPSHOT_READER_DEFINITION_INVALID");
  }

  let lost = false;
  const markLost = () => {
    lost = true;
  };
  client.on("error", markLost);
  client.on("end", markLost);

  let generation: string;
  try {
    const acquired = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock($1::integer, $2::integer) AS acquired",
      [namespace, key],
    );
    if (acquired.rows[0]?.acquired !== true) {
      await closeQuietly(client);
      return undefined;
    }
    let row: { generation: string } | undefined;
    if (transitions === undefined) {
      const where = options.cursor.identityColumns
        .map((column, index) => `${quoteIdentifier(column)} = $${index + 1}`)
        .join(" AND ");
      const generationColumn = quoteIdentifier(CURSOR_COLUMNS.generation);
      const claimed = await client.query<{ generation: string }>(
        `UPDATE ${quoteTable(options.cursor.table)}
            SET ${generationColumn} = ${generationColumn} + 1
          WHERE ${where}
          RETURNING ${generationColumn}::text AS generation`,
        [...identity],
      );
      row = claimed.rows[0];
    } else {
      // The cursor's own claim function: it checks this session holds the lock just taken, and
      // increments the generation the runtime role cannot write itself (ADR 0085 §4).
      try {
        const claimed = await client.query<{ generation: string }>(
          `SELECT ${quoteIdentifier(transitions.claim)}($1::integer)::text AS generation`,
          [key],
        );
        row = claimed.rows[0];
      } catch (error) {
        if ((error as { code?: unknown }).code === "E1N01") {
          row = undefined;
        } else {
          throw error;
        }
      }
    }
    if (row === undefined) {
      await closeQuietly(client);
      throw new SnapshotReaderError("SNAPSHOT_READER_CURSOR_MISSING");
    }
    generation = row.generation;
  } catch (error) {
    await closeQuietly(client);
    if (error instanceof SnapshotReaderError) {
      throw error;
    }
    throw new SnapshotReaderError("SNAPSHOT_READER_CLAIM_FAILED");
  }

  let released = false;
  return Object.freeze({
    generation,
    get lost() {
      return lost || released;
    },
    async assertHeld() {
      if (lost || released) {
        throw new SnapshotReaderError("SNAPSHOT_READER_CLAIM_LOST");
      }
      try {
        const result = await client.query<{ held: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_catalog.pg_locks
              WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
                AND classid = $1::integer::oid AND objid = $2::integer::oid AND objsubid = 2
           ) AS held`,
          [namespace, key],
        );
        if (result.rows[0]?.held !== true) {
          throw new SnapshotReaderError("SNAPSHOT_READER_CLAIM_LOST");
        }
      } catch {
        lost = true;
        throw new SnapshotReaderError("SNAPSHOT_READER_CLAIM_LOST");
      }
    },
    async release() {
      if (released) {
        return;
      }
      released = true;
      if (!lost) {
        try {
          await client.query("SELECT pg_advisory_unlock($1::integer, $2::integer)", [
            namespace,
            key,
          ]);
        } catch {
          // Closing the session below releases the lock regardless.
        }
      }
      await closeQuietly(client);
    },
  } satisfies SnapshotReaderClaim);
}
