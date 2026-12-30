import type { Hash } from "node:crypto";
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

/** The legal hold registry's: whoever looks at the holds before a destruction, and whoever places one. */
export const HOLD_LOCK_NAMESPACE = 1_500_000_017;
export const HOLD_LOCK_KEY = 1;

const LOCK = "SELECT pg_advisory_xact_lock($1::integer, $2::integer)";

/** Held until the transaction ends. */
export async function lockLedger(db: EncryptionQueryable): Promise<void> {
  await db.query(LOCK, [LEDGER_LOCK_NAMESPACE, LEDGER_LOCK_KEY]);
}

/** Held until the transaction ends. */
export async function lockHolds(db: EncryptionQueryable): Promise<void> {
  await db.query(LOCK, [HOLD_LOCK_NAMESPACE, HOLD_LOCK_KEY]);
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

/** SHA-256, in hex, of everything the database's copy holds, the columns beside an entry included. */
export async function readLedgerCopyDigest(db: EncryptionQueryable): Promise<string> {
  const { rows } = await db.query(
    "SELECT encode(sha256(convert_to(coalesce(string_agg(seq || ' ' || coalesce(key_id::text, '-') || ' ' || entry || E'\\n', '' ORDER BY seq), ''), 'UTF8')), 'hex') AS digest FROM ekklesia_core_destroyed_key",
  );
  return rows[0]?.digest as string;
}

/** Goes on with the same digest for a copy that holds `entries` as well. */
export function digestLedgerCopy(hash: Hash, entries: readonly LedgerEntry[]): Hash {
  for (const entry of entries) {
    hash.update(`${entry.seq} ${entry.kind === "key" ? entry.keyId : "-"} ${entry.line}\n`);
  }
  return hash;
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
 * anything they protect finds that out (`readKeysToHold`). */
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

/**
 * Completes a destruction. What was destroyed is gone from its row at once, sealed as it was. The token
 * stays for `DELETION_REMEMBERED_MS`: whoever was still working with the data gets no new key for it.
 */
export async function completeDestruction(
  db: EncryptionQueryable,
  id: string,
  keysDestroyed: number,
): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key_destruction SET completed_at = now(), keys_destroyed = $2, held_at = NULL, sealed_target = NULL WHERE id = $1",
    [id, keysDestroyed],
  );
}

/**
 * How long a deletion is remembered after its keys were destroyed: far longer than a request runs, or a
 * key stays in a process's memory (`KEYRING_LIMITS`). After that nothing says any more that it was
 * asked for, and the same id could be written about anew, under a new key.
 */
export const DELETION_REMEMBERED_MS = 60 * 60_000;

/** Forgets the deletions whose keys were destroyed longer ago than that. */
export async function forgetDeletions(db: EncryptionQueryable): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key_destruction SET token = NULL WHERE token IS NOT NULL AND completed_at < now() - $1::bigint * interval '1 millisecond'",
    [DELETION_REMEMBERED_MS],
  );
}

export interface EncryptionBoundary {
  /** Of the tokens asked for, those of a committed deletion. */
  readonly deleted: ReadonlySet<string>;
  /** Of the keys asked for, those that still exist. */
  readonly existing: ReadonlySet<string>;
}

/** What new values may not be encrypted for, or under, any more. One statement, so that a destruction
 * that completes meanwhile is seen by its token or by its key. */
export async function readEncryptionBoundary(
  db: EncryptionQueryable,
  tokens: readonly string[],
  keyIds: readonly string[] = [],
): Promise<EncryptionBoundary> {
  const { rows } = await db.query(
    `SELECT ARRAY(SELECT token FROM ekklesia_core_key_destruction WHERE token = ANY ($1::text[])) AS deleted,
            ARRAY(SELECT id::text FROM ekklesia_core_key WHERE id = ANY ($2::uuid[]) AND state <> 'destroyed') AS existing`,
    [tokens, keyIds],
  );
  return Object.freeze({
    deleted: new Set(rows[0]?.deleted as string[]),
    existing: new Set(rows[0]?.existing as string[]),
  });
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
 * What a legal hold placed now would still keep of one thing (ADR 0168 §3). **It speaks only of the keys
 * that still exist**, and of no key that was destroyed before:
 *
 * - `what-remains`: every key that still exists for it, and none of them is being destroyed;
 * - `partly`: some of them. The destruction of the others was decided;
 * - `too-late`: none. The destruction of all of them was decided;
 * - `missing`: no key exists for it. It was destroyed, or there never was one. Core cannot tell which,
 *   because nothing it keeps says whose a destroyed key was.
 *
 * So `what-remains` for a person never says that all of their records are still there. A record that
 * matters is asked about by itself.
 */
export type HoldCoverage = "what-remains" | "partly" | "too-late" | "missing";

/** A key that still exists for something a hold is asked for. */
export interface KeyToHold {
  readonly id: string;
  /** Its destruction was decided. */
  readonly decided: boolean;
}

/** The transaction holds the hold registry's lock, so no destruction is decided meanwhile. */
export async function readKeysToHold(
  db: EncryptionQueryable,
  data: { readonly domain: EncryptionDomain; readonly target: DestructionTarget },
): Promise<readonly KeyToHold[]> {
  const { condition, values } = keysOf(data.domain, data.target);
  const { rows } = await db.query(
    `SELECT id, destroying_at IS NOT NULL AS decided FROM ekklesia_core_key WHERE ${condition}`,
    [...values],
  );
  return rows.map((row) => ({ decided: row.decided === true, id: row.id as string }));
}

/** What a hold keeps of one thing for which `existing` keys are left, `lost` of them being destroyed. */
export function holdCoverageOf(existing: number, lost: number): HoldCoverage {
  if (existing === 0) return "missing";
  if (lost === 0) return "what-remains";
  return lost === existing ? "too-late" : "partly";
}

/** Whether each statement of this transaction sees what was committed before that statement. In a
 * stricter one, waiting for a lock does not show what was decided meanwhile. */
export async function seesWhatCommits(db: EncryptionQueryable): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT current_setting('transaction_isolation') = 'read committed' AS sees",
  );
  return rows[0]?.sees === true;
}
