import type { EncryptionDomain, EncryptionSubject } from "./domains.js";
import {
  type LedgerEntry,
  type LedgerKeyEntry,
  type LedgerSeals,
  parseLedgerLine,
  readLedgerLines,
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

/** The database's copy, checked. It never counts as missing: an empty one is a copy with no entry. */
export async function readLedgerCopy(
  db: EncryptionQueryable,
  seals: LedgerSeals,
): Promise<LedgerCopy> {
  const { rows } = await db.query(
    "SELECT seq, key_id, entry FROM ekklesia_core_destroyed_key ORDER BY seq",
  );
  const { entries, state } = readLedgerLines(
    rows.map((row) => row.entry as string),
    seals,
  );
  // The columns beside an entry only repeat it, for queries.
  const repeated = entries.findIndex(
    (entry, index) =>
      Number(rows[index]?.seq) !== entry.seq ||
      (rows[index]?.key_id ?? undefined) !== (entry.kind === "key" ? entry.keyId : undefined),
  );
  return Object.freeze(
    repeated === -1
      ? { entries, name: "database", state }
      : { entries: Object.freeze(entries.slice(0, repeated)), name: "database", state: "damaged" },
  );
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
      metadata.seal,
    ].join(" "),
  );
  return entry?.kind === "key" ? entry : undefined;
}

export interface AuditedDestructions {
  readonly entries: readonly LedgerKeyEntry[];
  /** How many records name a destroyed key without a seal of this installation's: they count for
   * nothing. */
  readonly unsealed: number;
}

/** The entries the audit's records of destroyed keys carry (ADR 0081 §9, *Audit*). */
export async function readAuditedDestructions(
  db: EncryptionQueryable,
  seals: LedgerSeals,
): Promise<AuditedDestructions> {
  const { rows } = await db.query(
    "SELECT metadata FROM ekklesia_core_security_audit WHERE source = 'core' AND action = 'encryption.key.destroy' AND outcome = 'succeeded' ORDER BY position",
  );
  const entries = rows.flatMap((row) => {
    const entry = auditEntry(row.metadata as Record<string, unknown>);
    return entry !== undefined && seals.verify(entry) ? [entry] : [];
  });
  return Object.freeze({
    entries: Object.freeze(entries),
    unsealed: rows.length - entries.length,
  });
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
  "state = 'destroyed', destroyed_at = now(), destroying_at = NULL, wrapped_key = NULL, check_value = NULL, subject_type = NULL, subject_id = NULL, record_id = NULL";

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
  return entry?.kind === "key" ? entry : undefined;
}

/** What a deletion destroys the keys of. */
export type DestructionTarget =
  | { readonly kind: "subject"; readonly subject: EncryptionSubject }
  | { readonly kind: "record" | "object"; readonly recordId: string };

/** A deletion's request as its row holds it: what it is about is sealed (`destruction-seal.ts`). */
export interface StoredDestruction {
  readonly id: string;
  readonly token: string;
  readonly sealed: string;
}

export interface PendingDestruction extends StoredDestruction {
  /** It was decided: no legal hold covered it then, and none placed later stops it (ADR 0168 §3). */
  readonly decided: boolean;
}

/** Marks a deletion's keys for destruction, in the deletion's own transaction. A second request for
 * the same data adds nothing. */
export async function insertDestruction(
  db: EncryptionQueryable,
  { id, sealed, token }: StoredDestruction,
): Promise<void> {
  await db.query(
    "INSERT INTO ekklesia_core_key_destruction (id, token, sealed_target) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    [id, token, sealed],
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
    "SELECT token, sealed_target, decided_at IS NOT NULL AS decided FROM ekklesia_core_key_destruction WHERE id = $1 AND completed_at IS NULL FOR UPDATE",
    [id],
  );
  const row = rows[0];
  return row === undefined
    ? undefined
    : Object.freeze({
        decided: row.decided === true,
        id,
        sealed: row.sealed_target as string,
        token: row.token as string,
      });
}

/** Notes that a legal hold keeps the keys. */
export async function holdDestruction(db: EncryptionQueryable, id: string): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key_destruction SET held_at = coalesce(held_at, now()) WHERE id = $1",
    [id],
  );
}

/** Decides a destruction, for good, and marks the keys it covers, so that whoever places a hold on
 * anything they protect finds that out (`isDestructionDecided`). */
export async function decideDestruction(
  db: EncryptionQueryable,
  id: string,
  keyIds: readonly string[],
): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key SET destroying_at = now() WHERE id = ANY($1::uuid[]) AND destroying_at IS NULL",
    [keyIds],
  );
  await db.query(
    "UPDATE ekklesia_core_key_destruction SET decided_at = now(), held_at = NULL WHERE id = $1",
    [id],
  );
}

/** Completes a destruction. Its row then holds nothing of whose keys they were, not even sealed. */
export async function completeDestruction(
  db: EncryptionQueryable,
  id: string,
  keysDestroyed: number,
): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key_destruction SET completed_at = now(), keys_destroyed = $2, held_at = NULL, token = NULL, sealed_target = NULL WHERE id = $1",
    [id, keysDestroyed],
  );
}

/** Whether a committed deletion covers any of these, by their tokens. */
export async function isDestructionPending(
  db: EncryptionQueryable,
  tokens: readonly string[],
): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT EXISTS (SELECT 1 FROM ekklesia_core_key_destruction WHERE token = ANY ($1::text[])) AS pending",
    [tokens],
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

/** The keys of one subject, record, or object, and the values the condition needs. A subject's include
 * the keys of the records that belong to that subject alone. */
function keysOf(
  { dataClass, id, owner }: EncryptionDomain,
  target: DestructionTarget,
): { readonly condition: string; readonly values: readonly string[] } {
  return {
    condition: `owner = $1 AND domain = $2 AND data_class = $3 AND state <> 'destroyed' AND ${
      target.kind === "subject"
        ? "subject_type = $4 AND subject_id = $5"
        : "purpose = $4 AND record_id = $5"
    }`,
    values: [
      owner,
      id,
      dataClass,
      ...(target.kind === "subject"
        ? [target.subject.type, target.subject.id]
        : [target.kind, target.recordId]),
    ],
  };
}

/** The keys a destruction covers that still exist, whatever their state. */
export async function readKeysToDestroy(
  db: EncryptionQueryable,
  request: { readonly domain: EncryptionDomain; readonly target: DestructionTarget },
): Promise<readonly { readonly id: string; readonly purpose: LedgerKeyEntry["purpose"] }[]> {
  const { condition, values } = keysOf(request.domain, request.target);
  const { rows } = await db.query(
    `SELECT id, purpose FROM ekklesia_core_key WHERE ${condition} ORDER BY created_at, id`,
    [...values],
  );
  return rows.map((row) => ({
    id: row.id as string,
    purpose: row.purpose as LedgerKeyEntry["purpose"],
  }));
}

/**
 * Whether the destruction of a key that protects this data was decided already (ADR 0168 §3). Whoever
 * places a legal hold asks this **after** taking the hold registry's lock and before the hold counts: if
 * so, the hold comes too late, and says so instead of promising anything.
 */
export async function isDestructionDecided(
  db: EncryptionQueryable,
  data: { readonly domain: EncryptionDomain; readonly target: DestructionTarget },
): Promise<boolean> {
  const { condition, values } = keysOf(data.domain, data.target);
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM ekklesia_core_key WHERE ${condition} AND destroying_at IS NOT NULL) AS decided`,
    [...values],
  );
  return rows[0]?.decided === true;
}
