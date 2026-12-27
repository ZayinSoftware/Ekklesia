import type { EncryptionDomain, EncryptionSubject } from "./domains.js";
import {
  LedgerDamagedError,
  type LedgerEntry,
  type LedgerKeyEntry,
  parseLedgerLine,
  verifyLedgerChain,
} from "./ledger-format.js";
import type { LedgerCopy } from "./ledger-reconcile.js";
import type { EncryptionQueryable } from "./store.js";

/**
 * What key destruction keeps in PostgreSQL (ADR 0081 §9; ADR 0083 §1): the deletions still waiting
 * for their keys to be destroyed, the database's copy of the ledger, the audit's own evidence, and
 * the tombstones.
 */

/** PostgreSQL's two-key advisory space, distinct from every other Core lock: one process at a time
 * writes the ledger, wherever it runs. */
export const LEDGER_LOCK_NAMESPACE = 1_500_000_016;
export const LEDGER_LOCK_KEY = 1;

/** Held until the transaction ends. */
export async function lockLedger(db: EncryptionQueryable): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [
    LEDGER_LOCK_NAMESPACE,
    LEDGER_LOCK_KEY,
  ]);
}

/** The database's copy, verified. It never counts as missing: an empty one is a copy with no entry. */
export async function readLedgerCopy(db: EncryptionQueryable): Promise<LedgerCopy> {
  const { rows } = await db.query("SELECT entry FROM ekklesia_core_destroyed_key ORDER BY seq");
  try {
    const entries = verifyLedgerChain(rows.map((row) => parseLedgerLine(row.entry as string)));
    return Object.freeze({ entries, name: "database", state: "verified" });
  } catch (error) {
    if (!(error instanceof LedgerDamagedError)) throw error;
    return Object.freeze({ entries: Object.freeze([]), name: "database", state: "damaged" });
  }
}

/** The newest entry the database's copy has, or 0. */
export async function readLedgerCopyLength(db: EncryptionQueryable): Promise<number> {
  const { rows } = await db.query(
    "SELECT coalesce(max(seq), 0) AS seq FROM ekklesia_core_destroyed_key",
  );
  return Number(rows[0]?.seq ?? 0);
}

/** The entry one audit record carries, or `undefined` for a record that does not hold a whole one. */
function auditEntry(metadata: Record<string, unknown>): LedgerKeyEntry | undefined {
  const name = String(metadata.domain);
  const separator = name.lastIndexOf(":");
  try {
    const entry = parseLedgerLine(
      [
        metadata.sequence,
        metadata.destroyedAt,
        "key",
        metadata.keyId,
        metadata.purpose,
        name.slice(0, separator),
        name.slice(separator + 1),
        metadata.dataClass,
        metadata.previousHead,
        metadata.chainHead,
      ].join(" "),
    );
    return entry.kind === "key" ? entry : undefined;
  } catch {
    return undefined;
  }
}

/** The entries the audit's records of destroyed keys carry (ADR 0081 §9, *Audit*). */
export async function readAuditedDestructions(
  db: EncryptionQueryable,
): Promise<readonly LedgerKeyEntry[]> {
  const { rows } = await db.query(
    "SELECT metadata FROM ekklesia_core_security_audit WHERE source = 'core' AND action = 'encryption.key.destroy' AND outcome = 'succeeded' ORDER BY position",
  );
  return Object.freeze(
    rows.flatMap((row) => auditEntry(row.metadata as Record<string, unknown>) ?? []),
  );
}

export async function appendLedgerCopy(
  db: EncryptionQueryable,
  entries: readonly LedgerEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  await db.query(
    "INSERT INTO ekklesia_core_destroyed_key (seq, key_id, entry) SELECT * FROM unnest($1::bigint[], $2::uuid[], $3::text[])",
    [
      entries.map((entry) => entry.seq),
      entries.map((entry) => (entry.kind === "key" ? entry.keyId : null)),
      entries.map((entry) => entry.line),
    ],
  );
}

/** Makes the database's copy hold exactly `entries`. */
export async function replaceLedgerCopy(
  db: EncryptionQueryable,
  entries: readonly LedgerEntry[],
): Promise<void> {
  await db.query("DELETE FROM ekklesia_core_destroyed_key");
  await appendLedgerCopy(db, entries);
}

const ERASED =
  "state = 'destroyed', destroyed_at = now(), wrapped_key = NULL, check_value = NULL, subject_type = NULL, subject_id = NULL, record_id = NULL";

/** Erases the material, and whose it was, of `ids`. Returns the ids that still existed. */
export async function eraseKeys(
  db: EncryptionQueryable,
  ids: readonly string[],
): Promise<readonly string[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query(
    `UPDATE ekklesia_core_key SET ${ERASED} WHERE id = ANY($1::uuid[]) AND purpose <> 'root' AND state <> 'destroyed' RETURNING id`,
    [ids],
  );
  return rows.map((row) => row.id as string);
}

/** Erases every key that the database's copy of the ledger lists and that is still here: what a
 * restored backup brought back (ADR 0081 §9, step 4). */
export async function eraseListedKeys(db: EncryptionQueryable): Promise<readonly string[]> {
  const { rows } = await db.query(
    `UPDATE ekklesia_core_key AS key SET ${ERASED} FROM ekklesia_core_destroyed_key AS listed WHERE listed.key_id = key.id AND key.purpose <> 'root' AND key.state <> 'destroyed' RETURNING key.id`,
  );
  return rows.map((row) => row.id as string);
}

/** The ledger's entry for a key that has no row here at all. */
export async function readLedgerCopyEntry(
  db: EncryptionQueryable,
  keyId: string,
): Promise<LedgerKeyEntry | undefined> {
  const { rows } = await db.query(
    "SELECT entry FROM ekklesia_core_destroyed_key WHERE key_id = $1 LIMIT 1",
    [keyId],
  );
  if (rows[0] === undefined) return undefined;
  const entry = parseLedgerLine(rows[0].entry as string);
  return entry.kind === "key" ? entry : undefined;
}

/** What a deletion destroys the keys of. */
export type DestructionTarget =
  | { readonly kind: "subject"; readonly subject: EncryptionSubject }
  | { readonly kind: "record" | "object"; readonly recordId: string };

export interface PendingDestruction {
  readonly id: string;
  readonly deletionId: string;
  readonly domain: EncryptionDomain;
  readonly target: DestructionTarget;
  readonly held: boolean;
}

/** Marks a deletion's keys for destruction, in the deletion's own transaction. A second request for
 * the same data adds nothing. */
export async function insertDestruction(
  db: EncryptionQueryable,
  request: Omit<PendingDestruction, "held">,
): Promise<void> {
  const { domain, target } = request;
  await db.query(
    "INSERT INTO ekklesia_core_key_destruction (id, deletion_id, owner, domain, data_class, scope, subject_type, subject_id, record_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING",
    [
      request.id,
      request.deletionId,
      domain.owner,
      domain.id,
      domain.dataClass,
      target.kind,
      target.kind === "subject" ? target.subject.type : null,
      target.kind === "subject" ? target.subject.id : null,
      target.kind === "subject" ? null : target.recordId,
    ],
  );
}

/** The committed deletions whose keys are not destroyed yet, oldest first. */
export async function readPendingDestructions(db: EncryptionQueryable): Promise<readonly string[]> {
  const { rows } = await db.query(
    "SELECT id FROM ekklesia_core_key_destruction WHERE completed_at IS NULL ORDER BY requested_at, id",
  );
  return Object.freeze(rows.map((row) => row.id as string));
}

/** One pending destruction, holding its row until the transaction ends. `undefined` when another
 * process completed it. */
export async function lockPendingDestruction(
  db: EncryptionQueryable,
  id: string,
): Promise<PendingDestruction | undefined> {
  const { rows } = await db.query(
    "SELECT id, deletion_id, owner, domain, data_class, scope, subject_type, subject_id, record_id, held_at IS NOT NULL AS held FROM ekklesia_core_key_destruction WHERE id = $1 AND completed_at IS NULL FOR UPDATE",
    [id],
  );
  const row = rows[0];
  if (row === undefined) return undefined;
  const target: DestructionTarget =
    row.scope === "subject"
      ? {
          kind: "subject",
          subject: { id: row.subject_id as string, type: row.subject_type as string },
        }
      : { kind: row.scope as "record" | "object", recordId: row.record_id as string };
  return Object.freeze({
    deletionId: row.deletion_id as string,
    domain: Object.freeze({
      dataClass: row.data_class as EncryptionDomain["dataClass"],
      id: row.domain as string,
      owner: row.owner as string,
    }),
    held: row.held === true,
    id: row.id as string,
    target,
  });
}

/** Notes that a legal hold keeps the keys. */
export async function holdDestruction(db: EncryptionQueryable, id: string): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key_destruction SET held_at = coalesce(held_at, now()) WHERE id = $1",
    [id],
  );
}

/** Completes a destruction. Its row then no longer says whose keys they were. */
export async function completeDestruction(
  db: EncryptionQueryable,
  id: string,
  keysDestroyed: number,
): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key_destruction SET completed_at = now(), keys_destroyed = $2, held_at = NULL, subject_type = NULL, subject_id = NULL, record_id = NULL WHERE id = $1",
    [id, keysDestroyed],
  );
}

/** Whether a committed deletion covers a value's key: the subject's, the record's, or the object's. */
export async function isDestructionPending(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
  belongsTo: {
    readonly subject: EncryptionSubject | undefined;
    readonly record: { readonly kind: "record" | "object"; readonly id: string } | undefined;
  },
): Promise<boolean> {
  const { record, subject } = belongsTo;
  const { rows } = await db.query(
    "SELECT EXISTS (SELECT 1 FROM ekklesia_core_key_destruction WHERE completed_at IS NULL AND owner = $1 AND domain = $2 AND data_class = $3 AND ((scope = 'subject' AND subject_type = $4 AND subject_id = $5) OR (scope = $6 AND record_id = $7))) AS pending",
    [
      domain.owner,
      domain.id,
      domain.dataClass,
      subject?.type ?? null,
      subject?.id ?? null,
      record?.kind ?? null,
      record?.id ?? null,
    ],
  );
  return rows[0]?.pending === true;
}

export interface DestructionCounts {
  readonly pending: number;
  readonly held: number;
  /** Pending and not held for more than an hour, when a worker should have completed them. */
  readonly overdue: number;
}

export async function countDestructions(db: EncryptionQueryable): Promise<DestructionCounts> {
  const { rows } = await db.query(
    "SELECT count(*) FILTER (WHERE held_at IS NULL)::integer AS pending, count(held_at)::integer AS held, count(*) FILTER (WHERE held_at IS NULL AND requested_at < now() - interval '1 hour')::integer AS overdue FROM ekklesia_core_key_destruction WHERE completed_at IS NULL",
  );
  const row = rows[0];
  return Object.freeze({
    held: Number(row?.held ?? 0),
    overdue: Number(row?.overdue ?? 0),
    pending: Number(row?.pending ?? 0),
  });
}

/** The keys a destruction covers that still exist, whatever their state. A subject's include the keys
 * of the records that belong to that subject alone. */
export async function readKeysToDestroy(
  db: EncryptionQueryable,
  request: Pick<PendingDestruction, "domain" | "target">,
): Promise<readonly { readonly id: string; readonly purpose: LedgerKeyEntry["purpose"] }[]> {
  const { domain, target } = request;
  const { rows } = await db.query(
    `SELECT id, purpose FROM ekklesia_core_key WHERE owner = $1 AND domain = $2 AND data_class = $3 AND state <> 'destroyed' AND ${
      target.kind === "subject"
        ? "subject_type = $4 AND subject_id = $5"
        : "purpose = $4 AND record_id = $5"
    } ORDER BY created_at, id`,
    [
      domain.owner,
      domain.id,
      domain.dataClass,
      ...(target.kind === "subject"
        ? [target.subject.type, target.subject.id]
        : [target.kind, target.recordId]),
    ],
  );
  return rows.map((row) => ({
    id: row.id as string,
    purpose: row.purpose as LedgerKeyEntry["purpose"],
  }));
}
