import { type EncryptionSetup, NO_ENCRYPTION_SETUP } from "./activation.js";
import { ENCRYPTION_ALGORITHM, LOOKUP_ALGORITHM } from "./cipher.js";
import type { EncryptedDataClass, EncryptionDomain, EncryptionSubject } from "./domains.js";
import type { StoredKeyIdentity, StoredKeyPurpose } from "./key-wrapping.js";

/**
 * Every statement Core runs on its key table and its setup row (ADR 0081 §3). Keys appear here only
 * wrapped: no statement carries a key that is not, or a value anyone encrypted (§2, "Never in SQL").
 */

/** A pool, or a client inside a transaction. */
export interface EncryptionQueryable {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{
    readonly rows: readonly Record<string, unknown>[];
    readonly rowCount: number | null;
  }>;
}

/** At most this many encryptions under one key (ADR 0081 §2). */
export const DATA_KEY_MAX_USES = 2 ** 30;

export interface StoredRootKey {
  readonly id: string;
  readonly version: number;
  readonly provider: string;
  readonly fingerprint: string;
}

export type StoredKeyState = "active" | "retired" | "destroyed";

interface StoredKeyRow extends StoredKeyIdentity {
  readonly dataClass: EncryptedDataClass;
}

/** A key that still exists. */
export interface StoredKey extends StoredKeyRow {
  readonly state: "active" | "retired";
  readonly wrappedKey: string;
  /** Domain keys only. */
  readonly checkValue: string | undefined;
}

/** What is left of a destroyed key: which it was, never whose. */
export interface StoredTombstone extends StoredKeyRow {
  readonly state: "destroyed";
}

/** What one value's key belongs to: the domain, one subject, one record, or one stored object. */
export type KeyTarget =
  | { readonly purpose: "data" }
  | { readonly purpose: "subject"; readonly subject: EncryptionSubject }
  | {
      readonly purpose: "record" | "object";
      readonly recordId: string;
      /** The one subject the record is about, if it is about exactly one. */
      readonly subject: EncryptionSubject | undefined;
    };

const KEY_COLUMNS =
  "id, purpose, owner, domain, data_class, version, state, wrapped_by, wrapped_key, check_value, subject_type, subject_id, record_id, field_id";

const optional = (value: unknown): string | undefined => (value as string | null) ?? undefined;

function keyRow(row: Record<string, unknown>): StoredKeyRow {
  return {
    dataClass: row.data_class as EncryptedDataClass,
    domain: row.domain as string,
    fieldId: optional(row.field_id),
    id: row.id as string,
    owner: row.owner as string,
    purpose: row.purpose as StoredKeyPurpose,
    recordId: optional(row.record_id),
    subjectId: optional(row.subject_id),
    subjectType: optional(row.subject_type),
    version: row.version as number,
    wrappedBy: row.wrapped_by as string,
  };
}

function storedKey(row: Record<string, unknown>): StoredKey {
  return Object.freeze({
    ...keyRow(row),
    checkValue: optional(row.check_value),
    state: row.state as StoredKey["state"],
    wrappedKey: row.wrapped_key as string,
  });
}

function first(rows: readonly Record<string, unknown>[]): StoredKey | undefined {
  return rows[0] === undefined ? undefined : storedKey(rows[0]);
}

export async function readEncryptionSetup(db: EncryptionQueryable): Promise<EncryptionSetup> {
  const { rows } = await db.query(
    "SELECT recovery_kit_copies, key_set_backup_recorded_at IS NOT NULL AS backup, signing_key_recorded_at IS NOT NULL AS signing, activated_at IS NOT NULL AS activated FROM ekklesia_core_encryption_setup",
  );
  const row = rows[0];
  return row === undefined
    ? NO_ENCRYPTION_SETUP
    : Object.freeze({
        activated: row.activated === true,
        keySetBackupRecorded: row.backup === true,
        recoveryKitCopies: Number(row.recovery_kit_copies),
        signingKeyRecorded: row.signing === true,
      });
}

/** The root key versions the database records, oldest first. The last one is the active one. */
export async function readRootKeys(db: EncryptionQueryable): Promise<readonly StoredRootKey[]> {
  const { rows } = await db.query(
    "SELECT id, version, provider, fingerprint FROM ekklesia_core_key WHERE purpose = 'root' ORDER BY version",
  );
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        fingerprint: row.fingerprint as string,
        id: row.id as string,
        provider: row.provider as string,
        version: row.version as number,
      }),
    ),
  );
}

/**
 * Whether `id` is the active root key, holding its row until the transaction ends. A rotation of the
 * root key waits for it, and so wraps the domain key this transaction makes as well.
 */
export async function lockActiveRootKey(
  db: EncryptionQueryable,
  id: string,
  strength: "SHARE" | "UPDATE",
): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT id FROM ekklesia_core_key WHERE purpose = 'root' AND state = 'active' AND id = $1 FOR ${strength}`,
    [id],
  );
  return rows.length === 1;
}

export async function insertRootKey(db: EncryptionQueryable, root: StoredRootKey): Promise<void> {
  await db.query(
    "INSERT INTO ekklesia_core_key (id, purpose, version, algorithm, provider, fingerprint) VALUES ($1, 'root', $2, $3, $4, $5)",
    [root.id, root.version, ENCRYPTION_ALGORITHM, root.provider, root.fingerprint],
  );
}

/** Marks one active key as no longer used for anything new. It still decrypts, or unwraps. */
export async function retireKey(db: EncryptionQueryable, id: string): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key SET state = 'retired', retired_at = now() WHERE id = $1 AND state = 'active'",
    [id],
  );
}

/** A key, the tombstone it left, or `undefined` when no such key was ever here. */
export async function readKey(
  db: EncryptionQueryable,
  id: string,
): Promise<StoredKey | StoredTombstone | undefined> {
  const { rows } = await db.query(
    `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE id = $1 AND purpose <> 'root'`,
    [id],
  );
  const row = rows[0];
  if (row === undefined) return undefined;
  return row.state === "destroyed"
    ? Object.freeze({ ...keyRow(row), state: "destroyed" as const })
    : storedKey(row);
}

/** The state of each of `ids` that has a row. */
export async function readKeyStates(
  db: EncryptionQueryable,
  ids: readonly string[],
): Promise<ReadonlyMap<string, StoredKeyState>> {
  const { rows } = await db.query(
    "SELECT id, state FROM ekklesia_core_key WHERE id = ANY($1::uuid[])",
    [ids],
  );
  return new Map(rows.map((row) => [row.id as string, row.state as StoredKeyState]));
}

const DOMAIN_MATCH = "owner = $1 AND domain = $2 AND data_class = $3";

function domainValues(domain: EncryptionDomain): [string, string, string] {
  return [domain.owner, domain.id, domain.dataClass];
}

/** The domain's active key. `lock` holds its row until the transaction ends, so that one process at a
 * time makes, rotates, or destroys keys in the domain. */
export async function readActiveDomainKey(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
  options: { readonly lock?: boolean } = {},
): Promise<StoredKey | undefined> {
  return first(
    (
      await db.query(
        `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE purpose = 'domain' AND state = 'active' AND ${DOMAIN_MATCH}${options.lock === true ? " FOR UPDATE" : ""}`,
        domainValues(domain),
      )
    ).rows,
  );
}

/** The classes a domain has keys in, by its owner and id. */
export async function readDomainClasses(
  db: EncryptionQueryable,
  owner: string,
  id: string,
): Promise<readonly EncryptedDataClass[]> {
  const { rows } = await db.query(
    "SELECT DISTINCT data_class FROM ekklesia_core_key WHERE purpose = 'domain' AND state <> 'destroyed' AND owner = $1 AND domain = $2 ORDER BY data_class",
    [owner, id],
  );
  return rows.map((row) => row.data_class as EncryptedDataClass);
}

const INSERT_KEY =
  "INSERT INTO ekklesia_core_key (id, purpose, owner, domain, data_class, version, algorithm, wrapped_by, wrapped_key, check_value, subject_type, subject_id, record_id, field_id, uses_reserved) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)";

function keyValues(key: StoredKey, uses: number): unknown[] {
  return [
    key.id,
    key.purpose,
    key.owner,
    key.domain,
    key.dataClass,
    key.version,
    key.purpose === "lookup" ? LOOKUP_ALGORITHM : ENCRYPTION_ALGORITHM,
    key.wrappedBy,
    key.wrappedKey,
    key.checkValue ?? null,
    key.subjectType ?? null,
    key.subjectId ?? null,
    key.recordId ?? null,
    key.fieldId ?? null,
    uses,
  ];
}

/** Stores a key, with its first uses already reserved. */
export async function insertKey(db: EncryptionQueryable, key: StoredKey, uses = 0): Promise<void> {
  await db.query(INSERT_KEY, keyValues(key, uses));
}

/** Stores a domain's first key, unless it has one: then nothing changes and this returns `false`. */
export async function insertFirstDomainKey(
  db: EncryptionQueryable,
  key: StoredKey,
): Promise<boolean> {
  const { rowCount } = await db.query(`${INSERT_KEY} ON CONFLICT DO NOTHING`, keyValues(key, 0));
  return rowCount === 1;
}

export interface DataKeyLimits {
  /** How many encryptions a process reserves at a time. */
  readonly block: number;
  /** How many a key may have in all. A whole number of blocks. */
  readonly maxUses: number;
  /** How long a domain's shared data key is used. A subject's or record's key has no age limit: it
   * encrypts very little, and lives as long as they do. */
  readonly maxAgeMs: number;
}

/** The part of a key's identity that names what it belongs to, as SQL after the domain's three
 * parameters. */
function targetMatch(target: KeyTarget): { readonly sql: string; readonly values: string[] } {
  switch (target.purpose) {
    case "data":
      return { sql: "purpose = 'data'", values: [] };
    case "subject":
      return {
        sql: "purpose = 'subject' AND subject_type = $4 AND subject_id = $5",
        values: [target.subject.type, target.subject.id],
      };
    default:
      return { sql: "purpose = $4 AND record_id = $5", values: [target.purpose, target.recordId] };
  }
}

/**
 * Reserves one block of uses under a target's active key, by one atomic conditional update (ADR 0081
 * §2), and returns that key. `undefined` when it has no active key, when no whole block is left under
 * it, or when a shared data key is older than a year: the caller then makes the next one.
 */
export async function reserveKeyUses(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
  target: KeyTarget,
  limits: DataKeyLimits,
): Promise<StoredKey | undefined> {
  const { sql, values } = targetMatch(target);
  const next = values.length + 4;
  return first(
    (
      await db.query(
        `UPDATE ekklesia_core_key SET uses_reserved = uses_reserved + $${next}::bigint WHERE ${DOMAIN_MATCH} AND ${sql} AND state = 'active' AND uses_reserved + $${next}::bigint <= $${next + 1}::bigint AND (purpose <> 'data' OR created_at > now() - $${next + 2}::bigint * interval '1 millisecond') RETURNING ${KEY_COLUMNS}`,
        [...domainValues(domain), ...values, limits.block, limits.maxUses, limits.maxAgeMs],
      )
    ).rows,
  );
}

/** Retires a target's active key, if it has one, and returns its newest version: 0 when it never had
 * a key. The domain key's row must be locked. */
export async function retireTargetKey(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
  target: KeyTarget,
): Promise<number> {
  const { sql, values } = targetMatch(target);
  const { rows } = await db.query(
    `UPDATE ekklesia_core_key SET state = 'retired', retired_at = coalesce(retired_at, now()) WHERE ${DOMAIN_MATCH} AND ${sql} AND state <> 'destroyed' RETURNING version`,
    [...domainValues(domain), ...values],
  );
  return rows.reduce((newest, row) => Math.max(newest, Number(row.version)), 0);
}

/** A field's active lookup key. */
export async function readLookupKey(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
  field: string,
): Promise<StoredKey | undefined> {
  return first(
    (
      await db.query(
        `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE ${DOMAIN_MATCH} AND purpose = 'lookup' AND field_id = $4 AND state = 'active'`,
        [...domainValues(domain), field],
      )
    ).rows,
  );
}

/** Every domain key, for the check at startup. */
export async function readStoredDomainKeys(db: EncryptionQueryable): Promise<readonly StoredKey[]> {
  const { rows } = await db.query(
    `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE purpose = 'domain' AND state <> 'destroyed' ORDER BY owner, domain, data_class, version`,
  );
  return Object.freeze(rows.map(storedKey));
}

/** Every key that still exists, except root keys, each after the key that wraps it: for the checks
 * that open every one. */
export async function readStoredKeys(db: EncryptionQueryable): Promise<readonly StoredKey[]> {
  const { rows } = await db.query(
    `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE purpose <> 'root' AND state <> 'destroyed' ORDER BY owner, domain, data_class, CASE purpose WHEN 'domain' THEN 0 WHEN 'record' THEN 2 WHEN 'object' THEN 2 ELSE 1 END, version, id`,
  );
  return Object.freeze(rows.map(storedKey));
}

export async function countDestroyedKeys(db: EncryptionQueryable): Promise<number> {
  const { rows } = await db.query(
    "SELECT count(*)::integer AS destroyed FROM ekklesia_core_key WHERE state = 'destroyed'",
  );
  return Number(rows[0]?.destroyed ?? 0);
}

/** Every domain key that still exists, holding their rows until the transaction ends. */
export async function lockDomainKeys(db: EncryptionQueryable): Promise<readonly StoredKey[]> {
  const { rows } = await db.query(
    `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE purpose = 'domain' AND state <> 'destroyed' ORDER BY owner, domain, data_class, version FOR UPDATE`,
  );
  return Object.freeze(rows.map(storedKey));
}

/** Up to `limit` of a domain's keys that an earlier version of its domain key still wraps. */
export async function readKeysToRewrap(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
  limit: number,
): Promise<readonly StoredKey[]> {
  const { rows } = await db.query(
    `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE ${DOMAIN_MATCH} AND purpose <> 'domain' AND state <> 'destroyed' AND wrapped_by IN (SELECT parent.id FROM ekklesia_core_key AS parent WHERE parent.purpose = 'domain' AND parent.state = 'retired' AND parent.owner = $1 AND parent.domain = $2 AND parent.data_class = $3) ORDER BY id LIMIT $4 FOR UPDATE`,
    [...domainValues(domain), limit],
  );
  return Object.freeze(rows.map(storedKey));
}

/** Puts a key's new wrapping in place of the old one. */
export async function replaceKeyWrapping(
  db: EncryptionQueryable,
  key: Pick<StoredKey, "id" | "wrappedBy" | "wrappedKey">,
): Promise<void> {
  await db.query(
    "UPDATE ekklesia_core_key SET wrapped_by = $2, wrapped_key = $3 WHERE id = $1 AND state <> 'destroyed'",
    [key.id, key.wrappedBy, key.wrappedKey],
  );
}

/** Retires every key that encrypts values in a domain, so that what is written next gets a new one. */
export async function retireValueKeys(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE ekklesia_core_key SET state = 'retired', retired_at = now() WHERE ${DOMAIN_MATCH} AND purpose IN ('data', 'subject', 'record', 'object') AND state = 'active'`,
    domainValues(domain),
  );
  return rowCount ?? 0;
}

/** Runs `work` in a transaction of its own on a connection nothing else is using. */
export async function inKeyTransaction<T>(
  db: EncryptionQueryable,
  work: () => Promise<T>,
): Promise<T> {
  await db.query("BEGIN");
  try {
    const result = await work();
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
