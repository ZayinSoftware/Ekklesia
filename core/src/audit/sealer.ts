import type { Client, Pool, PoolClient } from "pg";
import {
  advanceWindow,
  beginWindow,
  checkSnapshotFeatureFloor,
  claimSnapshotReader,
  completeWindow,
  defineSnapshotCursor,
  defineSnapshotSource,
  fence,
  isSnapshotReaderError,
  type PgSnapshot,
  readWindowBatch,
  type SnapshotCursorDefinition,
  type SnapshotReaderClaim,
  type SnapshotSession,
  type SnapshotSourceDefinition,
  type SnapshotWindow,
  verifySnapshotCursor,
  verifySnapshotSource,
  windowOf,
  withSnapshotTransaction,
} from "../events/index.js";
import {
  STORED_SECURITY_AUDIT_RECORD_COLUMNS,
  type StoredSecurityAuditRecord,
  securityAuditGenesisHash,
  securityAuditLinkHash,
  securityAuditRecordHash,
} from "./canonical.js";
import { SecurityAuditError } from "./errors.js";
import {
  checkSecurityAuditIntegrity,
  type SecurityAuditIntegrityProblem,
  summarizeSecurityAuditIntegrityProblem,
} from "./integrity.js";

/**
 * The security audit sealer (ADR 0080 §6 and §7; Stage 2 implementation plan, task 8).
 *
 * It reads newly committed records with Core's **one** snapshot-window reader (`core/src/events/`,
 * task 7) — its claim, generation fencing, windows, and restore check B — and implements none of its
 * own. Each batch's links are inserted, and the window advanced, in **one** fenced transaction, so a
 * batch's links and its progress commit together or not at all: a crash rolls the batch back, and
 * the next holder repeats it. A record committed late by a long transaction belongs to a later window
 * (ADR 0075 §3), so it is sealed exactly once, never skipped.
 *
 * It **stops sealing**, sealing nothing, when:
 * - an audit trigger is missing, disabled, or not `ENABLE ALWAYS`, or an audit function changed
 *   (ADR 0080 §6, layer 2);
 * - restore check A's marker is set, or check B fails: the database was restored onto another
 *   cluster. It then **re-baselines** (ADR 0080 §6, "exactly as in ADR 0075", automatically as
 *   ADR 0075 §3 decides): one bounded sweep seals, in position order, every committed record that has
 *   no link, in batches; then one `REPEATABLE READ` transaction seals what is left and calls
 *   `ekklesia_core_security_audit_rebaseline`, which refuses unless nothing visible is unsealed,
 *   rewrites every record's reader `xid` to 2, restarts the cursor at that transaction's snapshot,
 *   clears the marker, and records `audit.restore.detected`. Every record visible in the new cursor
 *   is therefore linked exactly once, and one committed later is sealed by the next window. The
 *   chain's hashes never include `xid`, so nothing sealed changes.
 *
 * Appends never wait for it: it takes no lock an append takes (ADR 0080 §5).
 */

/** The sealer's one lock key within its namespace (`SNAPSHOT_READER_LOCK_NAMESPACES["audit-sealer"]`). */
export const SECURITY_AUDIT_SEALER_LOCK_KEY = 1;
export const SECURITY_AUDIT_SEALER_IDENTITY = Object.freeze(["sealer"]);
export const SECURITY_AUDIT_SEAL_BATCH = 200;
export const SECURITY_AUDIT_SEAL_MAX_BATCHES = 50;

const schemaPattern = /^[a-z_][a-z0-9_]{0,62}$/u;

export interface SecurityAuditStoreDefinitions {
  readonly source: SnapshotSourceDefinition;
  readonly cursor: SnapshotCursorDefinition;
}

/**
 * The reader's definitions for the audit's tables, in the schema they were created in. Resolves to
 * `undefined` when the audit migration has not been applied.
 */
export async function resolveSecurityAuditStore(
  session: SnapshotSession,
): Promise<SecurityAuditStoreDefinitions | undefined> {
  let schema: unknown;
  try {
    const result = await session.query<{ schema: string | null }>(
      `SELECT n.nspname AS schema
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.oid = to_regclass('ekklesia_core_security_audit_sealer')`,
    );
    schema = result.rows[0]?.schema;
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  if (schema === undefined || schema === null) {
    return undefined;
  }
  if (typeof schema !== "string" || !schemaPattern.test(schema)) {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  return Object.freeze({
    source: defineSnapshotSource({
      table: { schema, name: "ekklesia_core_security_audit" },
      xidColumn: "xid",
      keyColumns: [{ name: "position", type: "bigint" }],
      columns: ["id"],
    }),
    cursor: defineSnapshotCursor({
      table: { schema, name: "ekklesia_core_security_audit_sealer" },
      identityColumns: ["reader"],
    }),
  });
}

export type SecurityAuditSealPass =
  | { readonly status: "sealed"; readonly sealed: number }
  | { readonly status: "idle"; readonly sealed: number }
  | {
      readonly status: "integrity-failed";
      readonly problems: readonly SecurityAuditIntegrityProblem[];
    }
  | { readonly status: "restore-detected" }
  | { readonly status: "rebaselined"; readonly swept: number; readonly rewritten: number };

export interface SealSecurityAuditOptions {
  readonly pool: Pool;
  readonly claim: SnapshotReaderClaim;
  readonly store: SecurityAuditStoreDefinitions;
  /** Records per batch: 1 to 1 000. */
  readonly batchSize?: number;
  /** Batches per pass, so one pass is bounded. */
  readonly maxBatches?: number;
  /**
   * Whether a detected restore onto another cluster re-baselines in this pass (the default, as
   * ADR 0075 §3 decides). False leaves sealing stopped with `restore-detected`, for tests.
   */
  readonly rebaseline?: boolean;
}

interface SealerRow {
  latest: PgSnapshot | null;
  restoreDetected: boolean;
}

async function sealerRow(session: SnapshotSession): Promise<SealerRow> {
  const result = await session.query<{ latest: string | null; restored: boolean }>(
    `SELECT latest_snapshot::text AS latest, restore_detected_at IS NOT NULL AS restored
       FROM "ekklesia_core_security_audit_sealer" WHERE reader = 'sealer'`,
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  return { latest: row.latest as PgSnapshot | null, restoreDetected: row.restored };
}

async function installationGenesis(session: SnapshotSession): Promise<Buffer> {
  const result = await session.query<{ id: string }>(
    `SELECT installation_id::text AS id FROM "ekklesia_core_installation" WHERE id = 'singleton'`,
  );
  const id = result.rows[0]?.id;
  if (typeof id !== "string") {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  return securityAuditGenesisHash(id);
}

/** Whether any record is not yet covered by `done`, as far as this transaction can see. */
async function anythingAfter(session: SnapshotSession, done: PgSnapshot): Promise<boolean> {
  const result = await session.query<{ pending: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM "ekklesia_core_security_audit"
        WHERE xid >= pg_snapshot_xmin($1::pg_snapshot)
          AND NOT pg_visible_in_snapshot(xid, $1::pg_snapshot)
     ) AS pending`,
    [done],
  );
  return result.rows[0]?.pending === true;
}

/**
 * Appends one link per record, in the order given, after the chain's current head, in the caller's
 * transaction. The unique index on `record_id` refuses a second link for any record.
 */
async function linkRecords(
  session: SnapshotSession,
  records: readonly StoredSecurityAuditRecord[],
  genesis: Buffer,
): Promise<void> {
  if (records.length === 0) {
    return;
  }
  const head = await session.query<{ seq: string; link_hash: Buffer }>(
    // Ordered by the bigint column itself: an `ORDER BY seq` would sort the text alias, "9" after "10".
    `SELECT l.seq::text AS seq, l.link_hash FROM "ekklesia_core_security_audit_link" AS l
      ORDER BY l.seq DESC LIMIT 1`,
  );
  let seq = BigInt(head.rows[0]?.seq ?? "0");
  let previous = head.rows[0]?.link_hash ?? genesis;
  const links = records.map((record) => {
    seq += 1n;
    const recordHash = securityAuditRecordHash(record);
    const linkHash = securityAuditLinkHash(previous, seq, recordHash);
    const link = {
      seq: seq.toString(),
      recordId: record.id,
      recordHash: recordHash.toString("hex"),
      prevLinkHash: previous.toString("hex"),
      linkHash: linkHash.toString("hex"),
    };
    previous = linkHash;
    return link;
  });
  await session.query(
    `INSERT INTO "ekklesia_core_security_audit_link"
       (seq, record_id, retention_class, occurred_at, record_hash, prev_link_hash, link_hash, sealed_at)
     SELECT l.seq, l.record_id, a.retention_class, a.occurred_at,
            decode(l.record_hash, 'hex'), decode(l.prev_link_hash, 'hex'), decode(l.link_hash, 'hex'),
            clock_timestamp()
       FROM unnest($1::bigint[], $2::uuid[], $3::text[], $4::text[], $5::text[])
            AS l(seq, record_id, record_hash, prev_link_hash, link_hash)
       JOIN "ekklesia_core_security_audit" AS a ON a.id = l.record_id
      ORDER BY l.seq`,
    [
      links.map((link) => link.seq),
      links.map((link) => link.recordId),
      links.map((link) => link.recordHash),
      links.map((link) => link.prevLinkHash),
      links.map((link) => link.linkHash),
    ],
  );
}

/** Committed records with no link, by position: the sweep's next batch. */
async function unsealedRecords(
  session: SnapshotSession,
  limit: number,
): Promise<StoredSecurityAuditRecord[]> {
  const result = await session.query<StoredSecurityAuditRecord>(
    `SELECT ${STORED_SECURITY_AUDIT_RECORD_COLUMNS}
       FROM "ekklesia_core_security_audit" AS a
      WHERE NOT EXISTS (SELECT 1 FROM "ekklesia_core_security_audit_link" AS l WHERE l.record_id = a.id)
      ORDER BY a."position"
      LIMIT $1`,
    [limit],
  );
  return result.rows;
}

/** Runs `work` in one `REPEATABLE READ` transaction: the re-baseline's final step needs one snapshot. */
async function withRepeatableRead<T>(
  pool: Pool,
  work: (session: SnapshotSession) => Promise<T>,
): Promise<T> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  let destroy = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    let value: T;
    try {
      value = await work(client);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {
        destroy = true;
      });
      throw error;
    }
    if ((await client.query("COMMIT")).command !== "COMMIT") {
      throw new SecurityAuditError("SECURITY_AUDIT_STORE_INCONSISTENT");
    }
    return value;
  } catch (error) {
    if (error instanceof SecurityAuditError || isSnapshotReaderError(error)) {
      throw error;
    }
    destroy = true;
    throw new SecurityAuditError("SECURITY_AUDIT_REBASELINE_FAILED");
  } finally {
    client.release(destroy);
  }
}

/**
 * The re-baseline after a restore onto another cluster: the bounded sweep, then the one final
 * transaction. Fenced by the sealer's claim throughout. Safe to repeat: a crash leaves either the
 * swept links (which the next attempt keeps) or the completed re-baseline.
 */
async function rebaselineSealer(
  options: SealSecurityAuditOptions,
  genesis: Buffer,
  limit: number,
  maxBatches: number,
): Promise<SecurityAuditSealPass> {
  const { cursor } = options.store;
  const identity = SECURITY_AUDIT_SEALER_IDENTITY;
  const generation = options.claim.generation;
  let swept = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    await options.claim.assertHeld();
    const outcome = await withSnapshotTransaction(options.pool, async (session) => {
      await fence(session, cursor, identity, generation);
      const records = await unsealedRecords(session, limit + 1);
      if (records.length > limit) {
        await linkRecords(session, records.slice(0, limit), genesis);
        return { linked: limit, more: true };
      }
      return { linked: 0, more: false };
    });
    swept += outcome.linked;
    if (!outcome.more) {
      await options.claim.assertHeld();
      const result = await withRepeatableRead(options.pool, async (session) => {
        await fence(session, cursor, identity, generation);
        const records = await unsealedRecords(session, limit + 1);
        if (records.length > limit) {
          return undefined;
        }
        await linkRecords(session, records, genesis);
        const rebaselined = await session.query<{ rewritten: string }>(
          "SELECT ekklesia_core_security_audit_rebaseline($1::bigint)::text AS rewritten",
          [generation],
        );
        return { linked: records.length, rewritten: Number(rebaselined.rows[0]?.rewritten ?? 0) };
      });
      if (result !== undefined) {
        return Object.freeze({
          status: "rebaselined",
          swept: swept + result.linked,
          rewritten: result.rewritten,
        });
      }
    }
  }
  // Records keep arriving faster than one pass sweeps: still stopped, and the next pass continues.
  return Object.freeze({ status: "restore-detected" });
}

interface BatchOutcome {
  readonly sealed: number;
  readonly windowOpen: boolean;
  readonly restoreDetected: boolean;
}

/** One fenced transaction: open a window if none is open, seal its next batch, and record progress. */
async function sealBatch(
  session: SnapshotSession,
  options: SealSecurityAuditOptions,
  genesis: Buffer,
  limit: number,
): Promise<BatchOutcome> {
  const { source, cursor } = options.store;
  const identity = SECURITY_AUDIT_SEALER_IDENTITY;
  const generation = options.claim.generation;
  const state = await fence(session, cursor, identity, generation);
  const row = await sealerRow(session);
  if (row.restoreDetected) {
    return { sealed: 0, windowOpen: false, restoreDetected: true };
  }

  let window: SnapshotWindow | null = windowOf(state);
  if (window === null) {
    if (state.done === null || !(await anythingAfter(session, state.done))) {
      return { sealed: 0, windowOpen: false, restoreDetected: false };
    }
    // Restore check B runs in the statement that takes the target (task 7).
    window = await beginWindow(session, source, cursor, identity, generation, {
      latestSnapshot: row.latest,
    });
    await session.query(
      `UPDATE "ekklesia_core_security_audit_sealer" SET latest_snapshot = $1::pg_snapshot WHERE reader = 'sealer'`,
      [window.target],
    );
  }

  const batch = await readWindowBatch(session, source, window, { limit });
  let sealed = 0;
  if (batch.items.length > 0) {
    const positions = batch.items.map((item) => item.key[0] as string);
    const records = await session.query<StoredSecurityAuditRecord & { position: string }>(
      `SELECT a."position"::text AS "position", ${STORED_SECURITY_AUDIT_RECORD_COLUMNS}
         FROM "ekklesia_core_security_audit" AS a
        WHERE a."position" = ANY ($1::bigint[])
        ORDER BY a."position"`,
      [positions],
    );
    if (
      records.rows.length !== positions.length ||
      records.rows.some((record, index) => record.position !== positions[index])
    ) {
      throw new SecurityAuditError("SECURITY_AUDIT_STORE_INCONSISTENT");
    }
    await linkRecords(session, records.rows, genesis);
    const last = batch.items[batch.items.length - 1];
    if (last === undefined) {
      throw new SecurityAuditError("SECURITY_AUDIT_STORE_INCONSISTENT");
    }
    window = await advanceWindow(session, source, cursor, identity, generation, window, last.key);
    sealed = records.rows.length;
  }
  if (batch.exhausted) {
    await completeWindow(session, source, cursor, identity, generation, window);
    return { sealed, windowOpen: false, restoreDetected: false };
  }
  return { sealed, windowOpen: true, restoreDetected: false };
}

/**
 * One bounded sealing pass, for the holder of the sealer's claim. Checks every audit protection
 * first (`checkSecurityAuditIntegrity`: the triggers, functions, recorded digests, and anything else
 * acting on the protected tables, against this release), and seals nothing if any has changed, so
 * no link ever vouches for records written while a protection was off.
 */
export async function sealSecurityAudit(
  options: SealSecurityAuditOptions,
): Promise<SecurityAuditSealPass> {
  const limit = options.batchSize ?? SECURITY_AUDIT_SEAL_BATCH;
  const maxBatches = options.maxBatches ?? SECURITY_AUDIT_SEAL_MAX_BATCHES;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1_000 ||
    !Number.isSafeInteger(maxBatches) ||
    maxBatches < 1
  ) {
    throw new SecurityAuditError("SECURITY_AUDIT_RECORD_INVALID");
  }
  await options.claim.assertHeld();

  const { integrity, genesis } = await withSnapshotTransaction(options.pool, async (session) => ({
    integrity: await checkSecurityAuditIntegrity(session),
    genesis: await installationGenesis(session),
  }));
  if (!integrity.ok) {
    return Object.freeze({ status: "integrity-failed", problems: integrity.problems });
  }

  let sealed = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    let outcome: BatchOutcome;
    try {
      outcome = await withSnapshotTransaction(options.pool, (session) =>
        sealBatch(session, options, genesis, limit),
      );
    } catch (error) {
      if (isSnapshotReaderError(error, "SNAPSHOT_READER_RESTORE_DETECTED")) {
        return options.rebaseline === false
          ? Object.freeze({ status: "restore-detected" })
          : rebaselineSealer(options, genesis, limit, maxBatches);
      }
      throw error;
    }
    if (outcome.restoreDetected) {
      return options.rebaseline === false
        ? Object.freeze({ status: "restore-detected" })
        : rebaselineSealer(options, genesis, limit, maxBatches);
    }
    sealed += outcome.sealed;
    if (outcome.sealed === 0 && !outcome.windowOpen) {
      break;
    }
  }
  return Object.freeze({ status: sealed > 0 ? "sealed" : "idle", sealed });
}

export interface SecurityAuditSealerOptions {
  readonly pool: Pool;
  /** Opens a new, unconnected-or-connected dedicated client: never one from a pool. */
  readonly connect: () => Promise<Client>;
  readonly intervalMs?: number;
  readonly batchSize?: number;
  /** One sanitized line per change of state. Defaults to `console.error`. */
  readonly log?: (line: string) => void;
  /**
   * Called after every pass with its outcome: a pass status (`sealed`, `idle`, `rebaselined`,
   * `integrity-failed`, `restore-detected`), `not-held`, `store-missing`, or `error:<code>`. The audit
   * worker's readiness is built from it (ADR 0084 P4), so a stopped sealer is never reported healthy.
   */
  readonly onPass?: (outcome: string) => void;
}

export interface SecurityAuditSealer {
  /** Runs one pass now (claiming first if needed), for tests and shutdown. */
  passNow(): Promise<SecurityAuditSealPass | "not-held" | "store-missing">;
  stop(): Promise<void>;
}

const problemSummary = (problems: readonly SecurityAuditIntegrityProblem[]): string =>
  problems.map(summarizeSecurityAuditIntegrityProblem).join(", ");

/**
 * Runs the sealer in this process: one pass every `intervalMs` (default 5 s), while holding the
 * claim. Only one process in an installation holds it; the others wait and take over if it stops.
 * Every failure is logged as one fixed line, once per change, and the worker keeps trying: the
 * actions being audited never depend on it.
 */
export function startSecurityAuditSealer(options: SecurityAuditSealerOptions): SecurityAuditSealer {
  const intervalMs = options.intervalMs ?? 5_000;
  const log = options.log ?? ((line: string) => console.error(line));
  let claim: SnapshotReaderClaim | undefined;
  let store: SecurityAuditStoreDefinitions | undefined;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let lastState = "";

  const report = (state: string, line: string) => {
    if (state !== lastState) {
      lastState = state;
      log(line);
    }
  };

  const release = async () => {
    const held = claim;
    claim = undefined;
    await held?.release();
  };

  const pass = async (): Promise<SecurityAuditSealPass | "not-held" | "store-missing"> => {
    if (store === undefined) {
      store = await withSnapshotTransaction(options.pool, async (session) => {
        const resolved = await resolveSecurityAuditStore(session);
        if (resolved !== undefined) {
          await checkSnapshotFeatureFloor(session);
          await verifySnapshotSource(session, resolved.source);
          await verifySnapshotCursor(session, resolved.cursor);
        }
        return resolved;
      });
      if (store === undefined) {
        return "store-missing";
      }
    }
    if (claim === undefined || claim.lost) {
      await release();
      claim = await claimSnapshotReader({
        connect: options.connect,
        cursor: store.cursor,
        identity: SECURITY_AUDIT_SEALER_IDENTITY,
        key: SECURITY_AUDIT_SEALER_LOCK_KEY,
        kind: "audit-sealer",
      });
      if (claim === undefined) {
        return "not-held";
      }
    }
    return sealSecurityAudit({
      pool: options.pool,
      claim,
      store,
      ...(options.batchSize === undefined ? {} : { batchSize: options.batchSize }),
    });
  };

  const guarded = async (): Promise<SecurityAuditSealPass | "not-held" | "store-missing"> => {
    try {
      const result = await pass();
      if (result === "store-missing") {
        report(
          result,
          "Security audit sealing is waiting: the audit store is not installed. Apply migrations.",
        );
      } else if (result === "not-held") {
        report(result, "Security audit sealing is running in another process.");
      } else if (result.status === "integrity-failed") {
        report(
          `integrity:${problemSummary(result.problems)}`,
          `CRITICAL: security audit sealing stopped: an audit protection changed (${problemSummary(result.problems)}). Run pnpm doctor.`,
        );
      } else if (result.status === "restore-detected") {
        report(
          "restore",
          "CRITICAL: security audit sealing stopped: the database appears to have been restored onto another PostgreSQL cluster. Records are still written and wait unsealed. Run pnpm doctor.",
        );
      } else if (result.status === "rebaselined") {
        report(
          `rebaselined:${result.swept}:${result.rewritten}`,
          `CRITICAL: a restore onto another PostgreSQL cluster was detected; the security audit sealer swept ${result.swept} unsealed record(s), re-baselined, and recorded audit.restore.detected. Verify the audit with every retained anchor before reopening (pnpm audit:verify -- --anchors …).`,
        );
      } else {
        report("sealing", "Security audit sealing is running.");
      }
      options.onPass?.(typeof result === "string" ? result : result.status);
      return result;
    } catch (error) {
      await release().catch(() => undefined);
      const code =
        error instanceof SecurityAuditError || isSnapshotReaderError(error)
          ? (error as { code: string }).code
          : "SECURITY_AUDIT_SEALER_FAILED";
      report(`error:${code}`, `Security audit sealing failed and will retry (${code}).`);
      options.onPass?.(`error:${code}`);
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
      await running.catch(() => undefined);
      await release();
    },
  });
}
