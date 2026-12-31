import { join } from "node:path";
import type { Client, Pool, PoolClient } from "pg";
import type { SecurityAuditAnchorKind } from "./assurance.js";
import {
  STORED_SECURITY_AUDIT_RECORD_COLUMNS,
  type StoredSecurityAuditRecord,
  securityAuditGenesisHash,
  securityAuditLinkHash,
  securityAuditRecordHash,
} from "./canonical.js";
import {
  readSecurityAuditAnchorFile,
  readSecurityAuditGapAcknowledgements,
  removeStaleSecurityAuditTemporaryFiles,
  retainSecurityAuditCheckpointFile,
  SECURITY_AUDIT_CHECKPOINT_FILE,
  writeSecurityAuditCheckpointFile,
} from "./checkpoint-file.js";
import {
  compareSecurityAuditCheckpoints,
  formatSecurityAuditCheckpointTime,
  type SecurityAuditAnchorFile,
  type SecurityAuditCheckpoint,
  signSecurityAuditCheckpoint,
  verifySecurityAuditCheckpointSignature,
} from "./checkpoint-format.js";
import { SecurityAuditError } from "./errors.js";
import {
  checkSecurityAuditIntegrity,
  type SecurityAuditIntegrityProblem,
  summarizeSecurityAuditIntegrityProblem,
} from "./integrity.js";
import type { SecurityAuditSigningKey } from "./signing-key.js";
import { checkpointFromRow, SECURITY_AUDIT_CHECKPOINT_COLUMNS } from "./verify.js";
import { appendSecurityAuditRecordWith } from "./writer.js";

/**
 * The audit worker's checkpointer (ADR 0080 §6; ADR 0084 §6; Stage 2 implementation plan, task 12).
 * It runs **only in the audit worker** (`core/src/cli/audit-worker.ts`), the one process the signing
 * key is mounted into; the API never runs it and never opens the key (#197).
 *
 * **When.** It checks every minute and records a checkpoint when the newest one is at least 15 minutes
 * old and new links were sealed since, when it is a day old whatever was sealed, at start when links
 * are newer than it, and at an orderly shutdown when links are newer than it.
 *
 * **What it signs, and what it refuses to.** It is not a signing oracle for whatever the database
 * shows. Before each checkpoint it re-verifies the chain from its last anchor to the head it signs:
 * the link the host's checkpoint file names must still be in the database with the same hash, and
 * every link and record after it must recompute. A rewritten chain, or one whose protections changed
 * (the #189 check), is never signed.
 *
 * **Database, then file.** The checkpoint commits in the database first (fenced by the worker's claim),
 * then the checkpoint file is replaced atomically. A crash in between leaves the file behind, and the
 * next pass copies across the database's checkpoints that verify. A file ahead of, or disagreeing
 * with, the database is therefore evidence, never a crash artefact: the worker records
 * `audit.restore.detected` once (with the range as a lower bound), and **stops signing** until an
 * operator acknowledges that record (`pnpm audit:acknowledge-gap`, run where the audit directory is
 * writable): both the database's `audit.gap.acknowledge` and the marker on this host are required, so
 * a row written by anything holding the database role resumes nothing. Only then is the file moved, never
 * deleted, into `retained/`, where Doctor and `pnpm audit:verify` keep reading it, and a new file is
 * started. Sealing continues throughout, as the worker's other job, so new records are not lost.
 *
 * **One worker.** A session advisory lock (namespace 1 500 000 013, key 1) on a connection of its own,
 * plus a generation the claim function increments: a worker that lost its claim cannot record a
 * checkpoint, and checks that it still holds the claim before replacing the file, which it never
 * replaces with an older one.
 *
 * **Taking the claim back (#154).** When the claim's connection ends or fails (a database restart
 * ends every session, and its advisory locks with them), the worker does not wait for its next
 * minute's pass: it tries again after 1 s, then 2, 4 and 8, and every 10 s while the database stays
 * unreachable, so the claim is held again within seconds of the database's return. The lock still
 * decides who holds it: a worker that finds another holding it waits for its usual pass.
 */

export const SECURITY_AUDIT_CHECKPOINTER_LOCK_NAMESPACE = 1_500_000_013;
export const SECURITY_AUDIT_CHECKPOINTER_LOCK_KEY = 1;
export const SECURITY_AUDIT_CHECKPOINT_INTERVAL_MS = 15 * 60_000;
export const SECURITY_AUDIT_CHECKPOINT_DAILY_MS = 24 * 60 * 60_000;
export const SECURITY_AUDIT_CHECKPOINT_PASS_MS = 60_000;
/** After the claim is lost, the first try to take it back; each further try waits twice as long. */
export const SECURITY_AUDIT_CHECKPOINT_RECLAIM_MS = 1_000;
/** The longest wait between tries to take back a lost claim (never more than the pass interval). */
export const SECURITY_AUDIT_CHECKPOINT_RECLAIM_MAX_MS = 10_000;
/** The newest checkpoints the file keeps: older ones stay in the database and in retained files. */
export const SECURITY_AUDIT_CHECKPOINT_FILE_KEEP = 256;

export type SecurityAuditCheckpointPass =
  | {
      readonly status: "checkpointed";
      readonly checkpoint: SecurityAuditCheckpoint;
      readonly fileWritten: boolean;
    }
  | { readonly status: "idle"; readonly reason: "empty" | "not-due"; readonly fileWritten: boolean }
  | { readonly status: "not-held" }
  | { readonly status: "store-missing" }
  | {
      readonly status: "integrity-failed";
      readonly problems: readonly SecurityAuditIntegrityProblem[];
    }
  | {
      readonly status: "restore-gap";
      /** True when the database holds an acknowledgement but this host has no marker for it. */
      readonly acknowledgedInDatabaseOnly: boolean;
      readonly recordId: string;
      readonly anchorSeq: string;
      readonly databaseHead: string | null;
      readonly consistentThrough: string | null;
    }
  | { readonly status: "chain-problem"; readonly firstSeq: string };

export interface SecurityAuditCheckpointerOptions {
  readonly pool: Pool;
  /** Opens a dedicated client for the claim: never one from a pool. */
  readonly connect: () => Promise<Client>;
  /** The loaded signing key, or null to record unsigned checkpoints (reduced assurance). */
  readonly signingKey: SecurityAuditSigningKey | null;
  /** The audit data directory for the checkpoint file, or null for none (reduced assurance). */
  readonly directory: string | null;
  readonly now?: () => Date;
  readonly checkpointIntervalMs?: number;
  readonly dailyIntervalMs?: number;
  readonly passIntervalMs?: number;
  /** The first wait before taking back a lost claim (default 1 s); it doubles up to `reclaimMaxMs`. */
  readonly reclaimMs?: number;
  /** The longest wait between tries to take back a lost claim (default 10 s). */
  readonly reclaimMaxMs?: number;
  /** Delay before the first pass (default 0: checkpoint any newer links at start). */
  readonly firstPassDelayMs?: number;
  /** One sanitized line per change of state. Defaults to `console.error`. */
  readonly log?: (line: string) => void;
  /** Called after every pass with its status, or `error:<code>`: the audit worker's readiness. */
  readonly onPass?: (outcome: string) => void;
}

export interface SecurityAuditCheckpointer {
  /** Runs one pass now (claiming first if needed); `shutdown` checkpoints any newer links. */
  passNow(reason?: "shutdown"): Promise<SecurityAuditCheckpointPass>;
  /** Stops, with a final checkpoint of any newer links, and releases the claim. */
  stop(): Promise<void>;
}

interface Claim {
  readonly client: Client;
  readonly generation: string;
  lost: boolean;
  /** Set once the claim is taken, and cleared before this worker lets it go itself. */
  held: boolean;
}

/**
 * Takes the claim on a connection of its own, or returns undefined when another worker holds it.
 * `onLost` is called once if that connection ends or fails while the claim is held, but not when this
 * worker lets the claim go itself.
 */
async function claimCheckpointer(
  connect: () => Promise<Client>,
  onLost: () => void,
): Promise<Claim | undefined> {
  let client: Client;
  try {
    client = await connect();
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  const claim: Claim = { client, generation: "", lost: false, held: false };
  const lost = () => {
    const wasHeld = claim.held && !claim.lost;
    claim.lost = true;
    if (wasHeld) {
      onLost();
    }
  };
  client.on("error", lost);
  client.on("end", lost);
  try {
    const acquired = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock($1::integer, $2::integer) AS acquired",
      [SECURITY_AUDIT_CHECKPOINTER_LOCK_NAMESPACE, SECURITY_AUDIT_CHECKPOINTER_LOCK_KEY],
    );
    if (acquired.rows[0]?.acquired !== true) {
      await client.end().catch(() => undefined);
      return undefined;
    }
    const claimed = await client.query<{ generation: string }>(
      "SELECT ekklesia_core_security_audit_checkpointer_claim()::text AS generation",
    );
    const generation = claimed.rows[0]?.generation;
    if (typeof generation !== "string") {
      throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
    }
    return Object.assign(claim, { generation, held: true });
  } catch (error) {
    await client.end().catch(() => undefined);
    if (error instanceof SecurityAuditError) {
      throw error;
    }
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
}

async function assertHeld(claim: Claim): Promise<void> {
  if (claim.lost) {
    throw new SecurityAuditError("SECURITY_AUDIT_CLAIM_LOST");
  }
  try {
    const held = await claim.client.query<{ held: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_locks
                       WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted
                         AND classid = $1::oid AND objid = $2::oid AND objsubid = 2) AS held`,
      [SECURITY_AUDIT_CHECKPOINTER_LOCK_NAMESPACE, SECURITY_AUDIT_CHECKPOINTER_LOCK_KEY],
    );
    if (held.rows[0]?.held !== true) {
      throw new SecurityAuditError("SECURITY_AUDIT_CLAIM_LOST");
    }
  } catch (error) {
    claim.lost = true;
    throw error instanceof SecurityAuditError
      ? error
      : new SecurityAuditError("SECURITY_AUDIT_CLAIM_LOST");
  }
}

async function readOnly<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  let destroy = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    try {
      return await work(client);
    } finally {
      await client.query("ROLLBACK").catch(() => {
        destroy = true;
      });
    }
  } catch (error) {
    destroy = true;
    if (error instanceof SecurityAuditError) {
      throw error;
    }
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  } finally {
    client.release(destroy);
  }
}

async function writing<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  let destroy = false;
  try {
    await client.query("BEGIN");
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
      throw new SecurityAuditError("SECURITY_AUDIT_CHECKPOINT_FAILED");
    }
    return value;
  } catch (error) {
    if (!(error instanceof SecurityAuditError)) {
      destroy = true;
    }
    throw error;
  } finally {
    client.release(destroy);
  }
}

async function checkpointerInstalled(client: PoolClient): Promise<boolean> {
  const rows = await client.query<{ installed: boolean }>(
    "SELECT to_regclass('ekklesia_core_security_audit_checkpointer') IS NOT NULL AS installed",
  );
  return rows.rows[0]?.installed === true;
}

interface DatabaseState {
  readonly installationId: string;
  readonly head: { readonly seq: bigint; readonly linkHash: string } | null;
  readonly checkpoints: readonly SecurityAuditCheckpoint[];
}

async function readState(client: PoolClient): Promise<DatabaseState> {
  const installation = await client.query<{ id: string }>(
    `SELECT installation_id::text AS id FROM "ekklesia_core_installation" WHERE id = 'singleton'`,
  );
  const installationId = installation.rows[0]?.id;
  if (typeof installationId !== "string") {
    throw new SecurityAuditError("SECURITY_AUDIT_STORE_UNAVAILABLE");
  }
  const head = await client.query<{ seq: string; link_hash: Buffer }>(
    `SELECT l.seq::text AS seq, l.link_hash FROM "ekklesia_core_security_audit_link" AS l
      ORDER BY l.seq DESC LIMIT 1`,
  );
  // The newest checkpoints only: the file keeps that many, and the newest decides what is due.
  const rows = await client.query<Parameters<typeof checkpointFromRow>[0]>(
    `SELECT * FROM (
       SELECT c.number, ${SECURITY_AUDIT_CHECKPOINT_COLUMNS}
         FROM "ekklesia_core_security_audit_checkpoint" AS c
        ORDER BY c.number DESC LIMIT $1) AS newest
      ORDER BY newest.number`,
    [SECURITY_AUDIT_CHECKPOINT_FILE_KEEP],
  );
  const headRow = head.rows[0];
  return {
    installationId,
    head:
      headRow === undefined
        ? null
        : { seq: BigInt(headRow.seq), linkHash: headRow.link_hash.toString("hex") },
    checkpoints: rows.rows
      .map(checkpointFromRow)
      .filter((checkpoint): checkpoint is SecurityAuditCheckpoint => checkpoint !== undefined),
  };
}

/** The stored link hashes at the given sequence numbers. */
async function linkHashesAt(
  client: PoolClient,
  seqs: readonly string[],
): Promise<Map<string, string>> {
  if (seqs.length === 0) {
    return new Map();
  }
  const rows = await client.query<{ seq: string; link_hash: Buffer }>(
    `SELECT l.seq::text AS seq, l.link_hash FROM "ekklesia_core_security_audit_link" AS l
      WHERE l.seq = ANY ($1::bigint[])`,
    [seqs],
  );
  return new Map(rows.rows.map((row) => [row.seq, row.link_hash.toString("hex")]));
}

/**
 * Recomputes links `from` (exclusive) through `through`, starting from `previous`. Returns the first
 * sequence number that does not verify, or null.
 */
async function verifyRange(
  client: PoolClient,
  from: bigint,
  previous: Buffer,
  through: bigint,
): Promise<string | null> {
  let expected = from + 1n;
  let prior = previous;
  while (expected <= through) {
    const links = await client.query<{
      seq: string;
      record_id: string;
      record_hash: Buffer;
      prev_link_hash: Buffer;
      link_hash: Buffer;
    }>(
      `SELECT l.seq::text AS seq, l.record_id::text AS record_id, l.record_hash, l.prev_link_hash, l.link_hash
         FROM "ekklesia_core_security_audit_link" AS l
        WHERE l.seq >= $1::bigint AND l.seq <= $2::bigint ORDER BY l.seq LIMIT 1000`,
      [expected.toString(), through.toString()],
    );
    if (links.rows.length === 0) {
      return expected.toString();
    }
    const records = await client.query<StoredSecurityAuditRecord>(
      `SELECT ${STORED_SECURITY_AUDIT_RECORD_COLUMNS}
         FROM "ekklesia_core_security_audit" AS a WHERE a."id" = ANY ($1::uuid[])`,
      [links.rows.map((link) => link.record_id)],
    );
    const byId = new Map(records.rows.map((record) => [record.id, record]));
    for (const link of links.rows) {
      const seq = BigInt(link.seq);
      const record = byId.get(link.record_id);
      if (
        seq !== expected ||
        !link.prev_link_hash.equals(prior) ||
        !securityAuditLinkHash(link.prev_link_hash, seq, link.record_hash).equals(link.link_hash) ||
        record === undefined ||
        !securityAuditRecordHash(record).equals(link.record_hash)
      ) {
        return expected.toString();
      }
      prior = link.link_hash;
      expected = seq + 1n;
    }
  }
  return null;
}

function anchorIdempotencyKey(anchor: SecurityAuditCheckpoint): string {
  return `audit.restore.detected:anchor:${anchor.seq}:${anchor.linkHash.slice(0, 16)}`;
}

/** The restore record for this anchor, and the acknowledgements recorded for it. */
async function gapRecord(
  client: PoolClient,
  anchor: SecurityAuditCheckpoint,
): Promise<{ readonly id: string; readonly acknowledgements: readonly string[] } | undefined> {
  const rows = await client.query<{ id: string; acknowledgements: string[] | null }>(
    `SELECT d.id::text AS id,
            (SELECT array_agg(a.id::text) FROM "ekklesia_core_security_audit" AS a
              WHERE a.action = 'audit.gap.acknowledge' AND a.outcome = 'succeeded'
                AND a.source = 'core' AND a.caused_by = d.id) AS acknowledgements
       FROM "ekklesia_core_security_audit" AS d
      WHERE d.source = 'core' AND d.module_id IS NULL AND d.idempotency_key = $1`,
    [anchorIdempotencyKey(anchor)],
  );
  const row = rows.rows[0];
  return row === undefined
    ? undefined
    : { id: row.id, acknowledgements: row.acknowledgements ?? [] };
}

/** Records `audit.restore.detected` for a host anchor the database does not reach. Idempotent. */
export async function recordSecurityAuditAnchorGap(
  client: PoolClient | { query: PoolClient["query"] },
  anchor: SecurityAuditCheckpoint,
  facts: {
    readonly databaseHead: bigint | null;
    readonly consistentThrough: bigint | null;
    readonly anchorKind: SecurityAuditAnchorKind;
  },
): Promise<string> {
  const anchorSeq = BigInt(anchor.seq);
  const head = facts.databaseHead ?? 0n;
  const from = facts.consistentThrough ?? 0n;
  const missing = anchorSeq - (head < anchorSeq ? (head > from ? head : from) : from);
  const safe = (value: bigint) => (value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : 0);
  return appendSecurityAuditRecordWith(client, {
    action: "audit.restore.detected",
    actor: { kind: "system" },
    idempotencyKey: anchorIdempotencyKey(anchor),
    metadata: {
      evidence: "anchor",
      databaseHead: safe(head),
      anchorSeq: safe(anchorSeq),
      anchorAt: anchor.at,
      anchorKind: facts.anchorKind,
      ...(facts.consistentThrough === null
        ? {}
        : { consistentThrough: safe(facts.consistentThrough) }),
      missingAtLeast: safe(missing > 0n ? missing : 1n),
    },
  });
}

function isDatabaseCode(error: unknown, ...codes: string[]): boolean {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && codes.includes(code);
}

/** What `checkSecurityAuditStandby` found: ready, or the first reason why not, as an outcome code. */
export type SecurityAuditStandby =
  | "ready"
  | "store-missing"
  | "integrity-failed"
  | "checkpoint-file"
  | "restore-gap"
  | "chain-problem";

/**
 * What the signer checks before it signs anything, without writing anything: no claim, no record, no
 * file. For an audit worker that waits while a change can still be undone (ADR 0152 §6). It says whether
 * the signer could go on from here: every protection is in place, the database reaches the newest
 * checkpoint in this host's file, and the chain verifies from there to its end.
 */
export async function checkSecurityAuditStandby(options: {
  readonly pool: Pool;
  /** The audit data directory, or null for none. Only read. */
  readonly directory: string | null;
}): Promise<SecurityAuditStandby> {
  if (!(await readOnly(options.pool, checkpointerInstalled))) {
    return "store-missing";
  }
  const integrity = await readOnly(options.pool, (client) => checkSecurityAuditIntegrity(client));
  if (!integrity.ok) {
    return "integrity-failed";
  }
  const file =
    options.directory === null
      ? null
      : await readSecurityAuditAnchorFile(join(options.directory, SECURITY_AUDIT_CHECKPOINT_FILE));
  return readOnly(options.pool, async (client) => {
    const { installationId, head } = await readState(client);
    let from = { seq: 0n, linkHash: securityAuditGenesisHash(installationId) };
    if (file !== null && file.status !== "missing") {
      if (file.status === "unreadable" || file.file.installationId !== installationId) {
        return "checkpoint-file";
      }
      const newest = file.file.checkpoints[file.file.checkpoints.length - 1];
      if (newest !== undefined) {
        const stored = await linkHashesAt(client, [newest.seq]);
        if (stored.get(newest.seq) !== newest.linkHash) {
          return "restore-gap";
        }
        from = { seq: BigInt(newest.seq), linkHash: Buffer.from(newest.linkHash, "hex") };
      }
    }
    const broken =
      head === null || head.seq <= from.seq
        ? null
        : await verifyRange(client, from.seq, from.linkHash, head.seq);
    return broken === null ? "ready" : "chain-problem";
  });
}

/**
 * Starts the checkpointer: one pass now, then one every `passIntervalMs` (default 1 min). Only one
 * worker in an installation holds the claim; the others wait and take over if it stops.
 */
export function startSecurityAuditCheckpointer(
  options: SecurityAuditCheckpointerOptions,
): SecurityAuditCheckpointer {
  const now = options.now ?? (() => new Date());
  const interval = options.checkpointIntervalMs ?? SECURITY_AUDIT_CHECKPOINT_INTERVAL_MS;
  const daily = options.dailyIntervalMs ?? SECURITY_AUDIT_CHECKPOINT_DAILY_MS;
  const passEvery = options.passIntervalMs ?? SECURITY_AUDIT_CHECKPOINT_PASS_MS;
  const reclaimFirst = Math.min(
    options.reclaimMs ?? SECURITY_AUDIT_CHECKPOINT_RECLAIM_MS,
    passEvery,
  );
  const reclaimMax = Math.min(
    Math.max(options.reclaimMaxMs ?? SECURITY_AUDIT_CHECKPOINT_RECLAIM_MAX_MS, reclaimFirst),
    passEvery,
  );
  const log = options.log ?? ((line: string) => console.error(line));
  const key = options.signingKey;
  const directory = options.directory;
  let claim: Claim | undefined;
  let stopped = false;
  let started = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let lastState = "";
  /** What this process has itself verified, under its current claim. */
  let verified: { seq: bigint; linkHash: string } | null = null;
  /** Tries since the claim was lost, or the database could not be reached; 0 when neither (#154). */
  let reclaiming = 0;
  /** The claim's connection ended while held, and no pass has tried to take a claim since (#154). */
  let lossPending = false;

  const report = (state: string, line: string) => {
    if (state !== lastState) {
      lastState = state;
      log(line);
    }
  };

  const release = async () => {
    const held = claim;
    claim = undefined;
    verified = null;
    if (held !== undefined) {
      // Let go on purpose: its connection's end is not a loss to recover from.
      held.held = false;
      await held.client.end().catch(() => undefined);
    }
  };

  /** The checkpoint file, read; an unreadable or foreign one is retained and treated as absent. */
  const readFile = async (installationId: string): Promise<SecurityAuditAnchorFile | null> => {
    if (directory === null) {
      return null;
    }
    const read = await readSecurityAuditAnchorFile(join(directory, SECURITY_AUDIT_CHECKPOINT_FILE));
    if (read.status === "missing") {
      return null;
    }
    if (read.status === "unreadable") {
      const retained = await retainSecurityAuditCheckpointFile(directory, "unreadable", now());
      log(
        `CRITICAL: the audit checkpoint file could not be read (${read.code}); it was kept as retained/${retained ?? "?"} and a new one is started.`,
      );
      return null;
    }
    if (read.file.installationId !== installationId) {
      const retained = await retainSecurityAuditCheckpointFile(directory, "divergent", now());
      log(
        `CRITICAL: the audit checkpoint file belongs to another installation; it was kept as retained/${retained ?? "?"} and a new one is started.`,
      );
      return null;
    }
    return read.file;
  };

  /**
   * Database checkpoints the file may take back after a crash: signed by this worker's key, with a
   * valid signature, or unsigned when no key is configured. Anything else in the database (a row
   * recorded by something else that took the claim) is never copied into the host's evidence.
   */
  const acceptable = (installationId: string, checkpoint: SecurityAuditCheckpoint): boolean =>
    key === null
      ? checkpoint.keyId === null
      : checkpoint.keyId === key.keyId &&
        verifySecurityAuditCheckpointSignature(installationId, checkpoint, key.rawPublicKey);

  const writeFile = async (
    installationId: string,
    previous: SecurityAuditAnchorFile | null,
    checkpoints: readonly SecurityAuditCheckpoint[],
    current: Claim,
  ): Promise<boolean> => {
    if (directory === null) {
      return false;
    }
    const unique = new Map<string, SecurityAuditCheckpoint>();
    for (const checkpoint of [...(previous?.checkpoints ?? []), ...checkpoints]) {
      unique.set(`${checkpoint.seq}\u0000${checkpoint.at}`, checkpoint);
    }
    const newest = [...unique.values()].sort(compareSecurityAuditCheckpoints);
    const kept = newest.slice(-SECURITY_AUDIT_CHECKPOINT_FILE_KEEP);
    const last = kept[kept.length - 1];
    if (last === undefined) {
      return false;
    }
    // Never replace the file with older evidence, nor after losing the claim.
    const onDisk = await readSecurityAuditAnchorFile(
      join(directory, SECURITY_AUDIT_CHECKPOINT_FILE),
    );
    if (onDisk.status === "ok") {
      const diskNewest = onDisk.file.checkpoints[onDisk.file.checkpoints.length - 1];
      if (diskNewest !== undefined && compareSecurityAuditCheckpoints(diskNewest, last) >= 0) {
        return false;
      }
    }
    await assertHeld(current);
    const keys = new Map((previous?.signingKeys ?? []).map((entry) => [entry.keyId, entry]));
    if (key !== null) {
      keys.set(key.keyId, { keyId: key.keyId, publicKey: key.publicKey });
    }
    await writeSecurityAuditCheckpointFile(directory, {
      installationId,
      signingKeys: [...keys.values()].slice(-16),
      checkpoints: kept,
    });
    return true;
  };

  const pass = async (reason?: "shutdown"): Promise<SecurityAuditCheckpointPass> => {
    if (!(await readOnly(options.pool, checkpointerInstalled))) {
      // Nothing to take back while there is no store.
      lossPending = false;
      return Object.freeze({ status: "store-missing" });
    }
    if (claim === undefined || claim.lost) {
      await release();
      // This pass takes a claim, or finds another worker holding it: either way any earlier loss is
      // dealt with. Losing the claim taken here is a new loss.
      lossPending = false;
      claim = await claimCheckpointer(options.connect, () => lostClaim());
      if (claim === undefined) {
        return Object.freeze({ status: "not-held" });
      }
    }
    const current = claim;
    await assertHeld(current);
    if (!started && directory !== null) {
      await removeStaleSecurityAuditTemporaryFiles(directory);
    }
    const startup = !started;
    started = true;

    const integrity = await readOnly(options.pool, (client) => checkSecurityAuditIntegrity(client));
    if (!integrity.ok) {
      return Object.freeze({ status: "integrity-failed", problems: integrity.problems });
    }

    const state = await readOnly(options.pool, readState);
    const { installationId } = state;
    const file = await readFile(installationId);
    const fileCheckpoints = file?.checkpoints ?? [];
    const fileNewest = fileCheckpoints[fileCheckpoints.length - 1] ?? null;

    // 1. Does the database still reach the file's newest anchor, with the same link?
    let baseline: { seq: bigint; linkHash: Buffer } = {
      seq: 0n,
      linkHash: securityAuditGenesisHash(installationId),
    };
    if (fileNewest !== null) {
      const stored = await readOnly(options.pool, (client) =>
        linkHashesAt(
          client,
          fileCheckpoints.map((checkpoint) => checkpoint.seq),
        ),
      );
      if (stored.get(fileNewest.seq) !== fileNewest.linkHash) {
        let consistentThrough: SecurityAuditCheckpoint | null = null;
        for (const checkpoint of fileCheckpoints) {
          if (stored.get(checkpoint.seq) === checkpoint.linkHash) {
            consistentThrough = checkpoint;
          }
        }
        const gap = await writing(options.pool, async (client) => {
          const existing = await gapRecord(client, fileNewest);
          if (existing !== undefined) {
            return existing;
          }
          const id = await recordSecurityAuditAnchorGap(client, fileNewest, {
            databaseHead: state.head?.seq ?? null,
            consistentThrough: consistentThrough === null ? null : BigInt(consistentThrough.seq),
            anchorKind: "host-checkpoint-file",
          });
          return { id, acknowledgements: [] as readonly string[] };
        });
        // Both acknowledgements: the database's record, and the marker on this host, which nothing
        // holding only the database role, and nothing in the API process, can write.
        // The marker must name one of this gap's acknowledgement records exactly.
        const marker =
          directory === null
            ? undefined
            : (await readSecurityAuditGapAcknowledgements(directory)).get(gap.id);
        const onHost =
          marker !== undefined && marker !== null && gap.acknowledgements.includes(marker);
        if (!onHost) {
          return Object.freeze({
            status: "restore-gap",
            acknowledgedInDatabaseOnly: gap.acknowledgements.length > 0,
            recordId: gap.id,
            anchorSeq: fileNewest.seq,
            databaseHead: state.head === null ? null : state.head.seq.toString(),
            consistentThrough: consistentThrough?.seq ?? null,
          });
        }
        // Acknowledged: keep the evidence where verification still reads it, and start anew.
        const retained =
          directory === null
            ? null
            : await retainSecurityAuditCheckpointFile(directory, "restore-gap", now());
        log(
          `The acknowledged restore gap's checkpoint file was kept as retained/${retained ?? "?"}; checkpoints resume from the database's head.`,
        );
        verified = null;
        return pass(reason);
      }
      baseline = { seq: BigInt(fileNewest.seq), linkHash: Buffer.from(fileNewest.linkHash, "hex") };
    }
    if (verified !== null && verified.seq > baseline.seq) {
      const still = await readOnly(options.pool, (client) =>
        linkHashesAt(client, [verified?.seq.toString() ?? "0"]),
      );
      if (still.get(verified.seq.toString()) === verified.linkHash) {
        baseline = { seq: verified.seq, linkHash: Buffer.from(verified.linkHash, "hex") };
      } else {
        verified = null;
      }
    }

    // 2. Database checkpoints the file is missing (a crash between the two writes).
    const catchUp = state.checkpoints.filter(
      (checkpoint) =>
        acceptable(installationId, checkpoint) &&
        (fileNewest === null || compareSecurityAuditCheckpoints(checkpoint, fileNewest) > 0),
    );

    // 3. Is a new checkpoint due?
    const head = state.head;
    const last = state.checkpoints[state.checkpoints.length - 1] ?? null;
    const at = now();
    const lastAt = last === null ? null : Date.parse(last.at);
    const newer = head !== null && (last === null || head.seq > BigInt(last.seq));
    const due =
      head !== null &&
      (last === null ||
        (newer && (startup || reason === "shutdown")) ||
        (newer && lastAt !== null && at.getTime() - lastAt >= interval) ||
        (lastAt !== null && at.getTime() - lastAt >= daily));

    // 4. Verify through everything about to be vouched for.
    let through = 0n;
    for (const checkpoint of catchUp) {
      const seq = BigInt(checkpoint.seq);
      through = seq > through ? seq : through;
    }
    if (due && head !== null && head.seq > through) {
      through = head.seq;
    }
    if (through > baseline.seq) {
      const firstBad = await readOnly(options.pool, (client) =>
        verifyRange(client, baseline.seq, baseline.linkHash, through),
      );
      if (firstBad !== null) {
        verified = null;
        return Object.freeze({ status: "chain-problem", firstSeq: firstBad });
      }
      const verifiedHash = await readOnly(options.pool, (client) =>
        linkHashesAt(client, [through.toString()]),
      );
      const hash = verifiedHash.get(through.toString());
      verified = hash === undefined ? null : { seq: through, linkHash: hash };
    }
    // A checkpoint this key signed that no longer matches its link means the chain changed under it:
    // nothing more is signed, and the stale one is never copied into the host's evidence.
    if (catchUp.length > 0) {
      const stored = await readOnly(options.pool, (client) =>
        linkHashesAt(
          client,
          catchUp.map((checkpoint) => checkpoint.seq),
        ),
      );
      const stale = catchUp.find(
        (checkpoint) => stored.get(checkpoint.seq) !== checkpoint.linkHash,
      );
      if (stale !== undefined) {
        verified = null;
        return Object.freeze({ status: "chain-problem", firstSeq: stale.seq });
      }
    }
    const catchUpVerified = catchUp.filter((checkpoint) => {
      const seq = BigInt(checkpoint.seq);
      return seq <= (verified?.seq ?? baseline.seq);
    });

    if (!due || head === null) {
      const fileWritten =
        catchUpVerified.length > 0
          ? await writeFile(installationId, file, catchUpVerified, current)
          : false;
      return Object.freeze({
        status: "idle",
        reason: head === null ? "empty" : "not-due",
        fileWritten,
      });
    }

    // 5. Record it: database first.
    const atTime = lastAt !== null && at.getTime() <= lastAt ? new Date(lastAt + 1) : at;
    const fields = {
      seq: head.seq.toString(),
      linkHash: head.linkHash,
      at: formatSecurityAuditCheckpointTime(atTime),
    };
    const checkpoint: SecurityAuditCheckpoint =
      key === null
        ? { ...fields, keyId: null, signature: null }
        : signSecurityAuditCheckpoint(installationId, fields, key);
    try {
      await writing(options.pool, async (client) => {
        await client.query(
          `SELECT ekklesia_core_security_audit_record_checkpoint(
             $1::bigint, $2::bigint, decode($3, 'hex'), $4::timestamptz, $5::text,
             CASE WHEN $6::text IS NULL THEN NULL ELSE decode($6::text, 'base64') END)`,
          [
            current.generation,
            checkpoint.seq,
            checkpoint.linkHash,
            checkpoint.at,
            checkpoint.keyId,
            checkpoint.signature,
          ],
        );
      });
    } catch (error) {
      if (isDatabaseCode(error, "E2F01", "E2C01")) {
        await release();
        return Object.freeze({ status: "not-held" });
      }
      throw error instanceof SecurityAuditError
        ? error
        : new SecurityAuditError("SECURITY_AUDIT_CHECKPOINT_FAILED");
    }

    // 6. Then the file.
    const fileWritten = await writeFile(
      installationId,
      file,
      [...catchUpVerified, checkpoint],
      current,
    );
    return Object.freeze({ status: "checkpointed", checkpoint, fileWritten });
  };

  const guarded = async (reason?: "shutdown"): Promise<SecurityAuditCheckpointPass> => {
    try {
      const result = await pass(reason);
      switch (result.status) {
        case "store-missing":
          report(result.status, "Audit checkpoints are waiting: the audit store is not installed.");
          break;
        case "not-held":
          report(result.status, "Audit checkpoints are made by another audit worker.");
          break;
        case "integrity-failed": {
          const problems = result.problems.map(summarizeSecurityAuditIntegrityProblem).join(", ");
          report(
            `integrity:${problems}`,
            `CRITICAL: audit checkpoints stopped: an audit protection changed (${problems}). Nothing is signed until it is restored. Run pnpm doctor.`,
          );
          break;
        }
        case "restore-gap":
          report(
            `gap:${result.recordId}:${result.acknowledgedInDatabaseOnly}`,
            result.acknowledgedInDatabaseOnly
              ? `CRITICAL: audit.restore.detected ${result.recordId} is acknowledged in the database, but not on this host. Anyone holding the database role could write that row; checkpoints stay stopped until the acknowledgement is made where the audit directory is writable (the audit service).`
              : `CRITICAL: the database does not reach this server's audit checkpoint file: links through sequence ${result.anchorSeq} existed (the database's head is ${result.databaseHead ?? "empty"}). Recorded as audit.restore.detected ${result.recordId}. Checkpoints are stopped until an operator acknowledges it: pnpm audit:acknowledge-gap -- --record ${result.recordId} --reason … --operator ….`,
          );
          break;
        case "chain-problem":
          report(
            `chain:${result.firstSeq}`,
            `CRITICAL: audit checkpoints stopped: the chain no longer verifies from the last checkpoint (first at sequence ${result.firstSeq}). Nothing is signed. Run pnpm audit:verify.`,
          );
          break;
        default:
          report(
            key === null ? "running-unsigned" : "running",
            key === null
              ? "Audit checkpoints are running UNSIGNED: no signing key is configured, so they prove nothing against anyone who can write the database."
              : `Audit checkpoints are running, signed by key ${key.keyId}.`,
          );
      }
      // Holding the claim again, or another worker holds it, or there is nothing to claim yet: the
      // usual pass interval from here. Unless the claim was lost while this pass ran, after the pass
      // last checked it (during its final write, say): then it is taken back soon, as on any loss.
      reclaiming = lossPending ? Math.max(reclaiming, 1) : 0;
      options.onPass?.(result.status);
      return result;
    } catch (error) {
      await release().catch(() => undefined);
      const code =
        error instanceof SecurityAuditError ? error.code : "SECURITY_AUDIT_CHECKPOINT_FAILED";
      // The database went away, or the claim with it: try again soon, backing off while it stays away.
      if (code === "SECURITY_AUDIT_STORE_UNAVAILABLE" || code === "SECURITY_AUDIT_CLAIM_LOST") {
        reclaiming += 1;
      }
      report(`error:${code}`, `Audit checkpoints failed and will retry (${code}).`);
      options.onPass?.(`error:${code}`);
      throw error;
    }
  };

  /** The wait before the next scheduled pass: the pass interval, or sooner while taking a claim back. */
  const nextDelay = () =>
    reclaiming === 0 ? passEvery : Math.min(reclaimMax, reclaimFirst * 2 ** (reclaiming - 1));

  // Every pass, scheduled or asked for, runs after the one before it: never two at once. Only one
  // timer is ever pending: scheduling again replaces it.
  const schedule = (delay: number) => {
    if (stopped) {
      return;
    }
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      const next = running.then(
        () => guarded(),
        () => guarded(),
      );
      running = next.catch(() => undefined).finally(() => schedule(nextDelay()));
    }, delay);
    timer.unref?.();
  };

  // The claim's connection ended or failed while held, as every connection does when the database
  // restarts: take it back soon instead of at the next minute's pass (#154). A pass in progress
  // schedules the next one itself when it ends, from the same state.
  function lostClaim() {
    if (stopped) {
      return;
    }
    lossPending = true;
    reclaiming = Math.max(reclaiming, 1);
    schedule(nextDelay());
  }

  schedule(options.firstPassDelayMs ?? 0);

  return Object.freeze({
    passNow: (reason?: "shutdown") => {
      const next = running.then(
        () => guarded(reason),
        () => guarded(reason),
      );
      running = next.catch(() => undefined);
      return next;
    },
    stop: async () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      await running.catch(() => undefined);
      await guarded("shutdown").catch(() => undefined);
      await release();
    },
  });
}
