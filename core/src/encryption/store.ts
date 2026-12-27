import { type EncryptionSetup, NO_ENCRYPTION_SETUP } from "./activation.js";
import { ENCRYPTION_ALGORITHM } from "./cipher.js";
import type { EncryptedDataClass, EncryptionDomain } from "./domains.js";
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

/** At most this many encryptions under one data key (ADR 0081 §2). */
export const DATA_KEY_MAX_USES = 2 ** 30;

export interface StoredRootKey {
  readonly id: string;
  readonly version: number;
  readonly provider: string;
  readonly fingerprint: string;
}

export interface StoredKey extends StoredKeyIdentity {
  readonly state: "active" | "retired";
  readonly wrappedKey: string;
  /** Domain keys only. */
  readonly checkValue: string | undefined;
}

const KEY_COLUMNS =
  "id, purpose, owner, domain, data_class, version, state, wrapped_by, wrapped_key, check_value";

function storedKey(row: Record<string, unknown>): StoredKey {
  return Object.freeze({
    checkValue: (row.check_value as string | null) ?? undefined,
    dataClass: row.data_class as EncryptedDataClass,
    domain: row.domain as string,
    id: row.id as string,
    owner: row.owner as string,
    purpose: row.purpose as StoredKeyPurpose,
    state: row.state as StoredKey["state"],
    version: row.version as number,
    wrappedBy: row.wrapped_by as string,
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

/** The root key versions the database records, oldest first. */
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

export async function insertRootKey(db: EncryptionQueryable, root: StoredRootKey): Promise<void> {
  await db.query(
    "INSERT INTO ekklesia_core_key (id, purpose, version, algorithm, provider, fingerprint) VALUES ($1, 'root', $2, $3, $4, $5)",
    [root.id, root.version, ENCRYPTION_ALGORITHM, root.provider, root.fingerprint],
  );
}

export async function readKey(db: EncryptionQueryable, id: string): Promise<StoredKey | undefined> {
  return first(
    (
      await db.query(
        `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE id = $1 AND purpose IN ('domain', 'data')`,
        [id],
      )
    ).rows,
  );
}

const DOMAIN_MATCH = "owner = $1 AND domain = $2 AND data_class = $3";

function domainValues(domain: EncryptionDomain): [string, string, string] {
  return [domain.owner, domain.id, domain.dataClass];
}

/** The domain's active key. `lock` holds its row until the transaction ends, so that one process at a
 * time makes or rotates the domain's data keys. */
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

/** Stores a domain key, unless the domain has one: then nothing changes and this returns `false`. */
export async function insertDomainKey(
  db: EncryptionQueryable,
  key: StoredKey & { readonly checkValue: string },
): Promise<boolean> {
  const { rowCount } = await db.query(
    "INSERT INTO ekklesia_core_key (id, purpose, owner, domain, data_class, version, algorithm, wrapped_by, wrapped_key, check_value) VALUES ($1, 'domain', $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING",
    [
      key.id,
      key.owner,
      key.domain,
      key.dataClass,
      key.version,
      ENCRYPTION_ALGORITHM,
      key.wrappedBy,
      key.wrappedKey,
      key.checkValue,
    ],
  );
  return rowCount === 1;
}

export interface DataKeyLimits {
  /** How many encryptions a process reserves at a time. */
  readonly block: number;
  /** How many a data key may have in all. A whole number of blocks. */
  readonly maxUses: number;
  readonly maxAgeMs: number;
}

/**
 * Reserves one block of uses under the domain's active data key, by one atomic conditional update
 * (ADR 0081 §2), and returns that key. `undefined` when there is no active data key, when no whole
 * block is left under it, or when it is older than a year: the caller then rotates.
 */
export async function reserveDataKeyUses(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
  limits: DataKeyLimits,
): Promise<StoredKey | undefined> {
  return first(
    (
      await db.query(
        `UPDATE ekklesia_core_key SET uses_reserved = uses_reserved + $4::bigint WHERE purpose = 'data' AND state = 'active' AND ${DOMAIN_MATCH} AND uses_reserved + $4::bigint <= $5::bigint AND created_at > now() - $6::bigint * interval '1 millisecond' RETURNING ${KEY_COLUMNS}`,
        [...domainValues(domain), limits.block, limits.maxUses, limits.maxAgeMs],
      )
    ).rows,
  );
}

/** Retires the domain's active data key, if it has one, and returns the domain's newest version: 0
 * when it never had a data key. The domain row must be locked. */
export async function retireActiveDataKey(
  db: EncryptionQueryable,
  domain: EncryptionDomain,
): Promise<number> {
  await db.query(
    `UPDATE ekklesia_core_key SET state = 'retired', retired_at = now() WHERE purpose = 'data' AND state = 'active' AND ${DOMAIN_MATCH}`,
    domainValues(domain),
  );
  const { rows } = await db.query(
    `SELECT coalesce(max(version), 0) AS version FROM ekklesia_core_key WHERE purpose = 'data' AND ${DOMAIN_MATCH}`,
    domainValues(domain),
  );
  return Number(rows[0]?.version ?? 0);
}

/** Stores a new data key with its first block already reserved. */
export async function insertDataKey(
  db: EncryptionQueryable,
  key: StoredKey,
  block: number,
): Promise<void> {
  await db.query(
    "INSERT INTO ekklesia_core_key (id, purpose, owner, domain, data_class, version, algorithm, wrapped_by, wrapped_key, uses_reserved) VALUES ($1, 'data', $2, $3, $4, $5, $6, $7, $8, $9)",
    [
      key.id,
      key.owner,
      key.domain,
      key.dataClass,
      key.version,
      ENCRYPTION_ALGORITHM,
      key.wrappedBy,
      key.wrappedKey,
      block,
    ],
  );
}

/** Every domain key, for the check at startup. */
export async function readStoredDomainKeys(db: EncryptionQueryable): Promise<readonly StoredKey[]> {
  const { rows } = await db.query(
    `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE purpose = 'domain' ORDER BY owner, domain, data_class, version`,
  );
  return Object.freeze(rows.map(storedKey));
}

/** Every domain and data key, for the checks that verify each one. */
export async function readStoredKeys(db: EncryptionQueryable): Promise<readonly StoredKey[]> {
  const { rows } = await db.query(
    `SELECT ${KEY_COLUMNS} FROM ekklesia_core_key WHERE purpose IN ('domain', 'data') ORDER BY owner, domain, data_class, purpose DESC, version`,
  );
  return Object.freeze(rows.map(storedKey));
}
