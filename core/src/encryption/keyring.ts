import { type KeyObject, randomUUID } from "node:crypto";
import { type EncryptionEnvironment, encryptionActivationFor } from "./activation.js";
import { recordEncryptionKeyCreated, recordEncryptionKeyRotated } from "./audit.js";
import { encryptionKey, generateKeyBytes } from "./cipher.js";
import { openStoredDomainKey } from "./domain-key.js";
import { type EncryptionDomain, encryptionDomainName } from "./domains.js";
import {
  EncryptionError,
  type EncryptionUnavailableReason,
  encryptionUnavailable,
  isEncryptionError,
} from "./errors.js";
import { createKeyCache, type KeyCache } from "./key-cache.js";
import { type ConnectEncryptionKeys, createKeyConnection } from "./key-connection.js";
import {
  createKeyCheck,
  type StoredKeyIdentity,
  unwrapKey,
  wrapKey,
  wrappingAad,
} from "./key-wrapping.js";
import { type EncryptionKeyProvider, EncryptionProviderError } from "./provider.js";
import {
  DATA_KEY_MAX_USES,
  type DataKeyLimits,
  type EncryptionQueryable,
  insertDataKey,
  insertDomainKey,
  readActiveDomainKey,
  readEncryptionSetup,
  readKey,
  readRootKeys,
  readStoredDomainKeys,
  reserveDataKeyUses,
  retireActiveDataKey,
  type StoredKey,
  type StoredRootKey,
} from "./store.js";

/**
 * The keys this process may use now (ADR 0081 §2–§4): finds them, unwraps them, keeps them in memory
 * for a few minutes, and makes and rotates data keys.
 *
 * **Its database work is its own.** Every statement runs on a connection of its own
 * (`key-connection.ts`), and commits before the caller's transaction does. A caller's rollback
 * therefore never returns reserved uses, or undoes a key another process already encrypts under.
 *
 * **It never replaces a key.** A domain gets its first key once, when it is first used. A key that is
 * missing, damaged, or wrapped by a root key this host does not hold makes its domain unavailable,
 * and nothing here generates another in its place: that would orphan everything already encrypted.
 */

export interface KeyringOptions {
  /** Opens the connection key work runs on: never one from a pool. */
  readonly connect: ConnectEncryptionKeys;
  /** `undefined` when this host has no key directory configured. */
  readonly provider: EncryptionKeyProvider | undefined;
  readonly environment: EncryptionEnvironment;
  /** Told once each time encrypted data becomes unavailable because of a key that should be there. */
  readonly onKeysUnavailable?: (reason: EncryptionUnavailableReason) => void;
  readonly now?: () => number;
  /** Tests shorten these; nothing else sets them. */
  readonly limits?: Partial<KeyringLimits>;
}

export interface KeyringLimits extends DataKeyLimits {
  /** How long an unwrapped key, and the root key's check, are trusted without looking again. */
  readonly keyLifetimeMs: number;
  /** How long a failed check is remembered, so that a broken setup is not retried on every call. */
  readonly failureLifetimeMs: number;
  /** How many keys of each kind are kept in memory, the least recently used leaving first. */
  readonly cachedDataKeys: number;
}

export const KEYRING_LIMITS: KeyringLimits = Object.freeze({
  block: 128,
  cachedDataKeys: 500,
  failureLifetimeMs: 10_000,
  keyLifetimeMs: 5 * 60_000,
  maxAgeMs: 365 * 24 * 60 * 60_000,
  maxUses: DATA_KEY_MAX_USES,
});

/** A key ready to encrypt or decrypt with. */
export interface UsableKey {
  readonly id: string;
  readonly key: KeyObject;
}

interface CachedKey extends UsableKey {
  readonly stored: StoredKey;
  /** `placeOf` its domain. */
  readonly place: string;
}

/** A block of uses this process reserved under one data key, which it names and does not hold: it is
 * good only while the key is in memory. */
interface Reservation {
  readonly keyId: string;
  remaining: number;
}

export interface Keyring {
  /** Resolves when encrypted data can be read and written, and otherwise throws why it cannot. */
  assertAvailable(): Promise<void>;
  /** The data key to encrypt one value in `domain` with. One use of it is already counted. */
  encryptingKey(domain: EncryptionDomain): Promise<UsableKey>;
  /** The data key an envelope names, or `undefined` when that key belongs to another domain. */
  decryptingKey(domain: EncryptionDomain, id: string): Promise<UsableKey | undefined>;
  /** The domains whose key does not open, or whose check value does not verify. Every domain's key is
   * tried, none is kept, and nobody's data is read. */
  damagedDomains(): Promise<readonly string[]>;
  /** What this process holds in memory now. */
  held(): { readonly keys: number; readonly reservations: number };
}

/** Why a key could not be used. A failed unwrap means a damaged row or a changed one. */
function unavailableFrom(error: unknown): EncryptionError {
  if (isEncryptionError(error, "ENCRYPTION_UNAVAILABLE")) return error;
  if (error instanceof EncryptionProviderError) return encryptionUnavailable(error.unavailable);
  if (isEncryptionError(error, "INTEGRITY_FAILURE")) return encryptionUnavailable("key-corrupt");
  return encryptionUnavailable("database");
}

/** The reasons that mean a key is recorded and cannot be used, which is never ordinary. */
const KEY_FAULTS: ReadonlySet<EncryptionUnavailableReason> = new Set([
  "not-configured",
  "root-missing",
  "root-mismatch",
  "provider-unavailable",
  "key-corrupt",
]);

/** A domain's name in memory: the same id under another class is another domain. */
function placeOf(
  domain: Pick<EncryptionDomain, "id" | "owner"> & { readonly dataClass: string },
): string {
  return `${encryptionDomainName(domain)}:${domain.dataClass}`;
}

function domainOf(stored: StoredKey): Pick<EncryptionDomain, "id" | "owner"> {
  return { id: stored.domain, owner: stored.owner };
}

export function createKeyring(options: KeyringOptions): Keyring {
  const { provider, environment } = options;
  const now = options.now ?? (() => Date.now());
  const limits: KeyringLimits = Object.freeze({ ...KEYRING_LIMITS, ...options.limits });
  if (
    limits.block < 1 ||
    limits.maxUses > DATA_KEY_MAX_USES ||
    limits.maxUses % limits.block !== 0
  ) {
    throw new RangeError("A data key's limit must be a whole number of reservation blocks.");
  }

  const connection = createKeyConnection(options.connect);
  const memory = { capacity: limits.cachedDataKeys, lifetimeMs: limits.keyLifetimeMs, now };
  const reservations = new Map<string, Reservation>();
  const refills = new Map<string, Promise<void>>();
  const domainKeys = createKeyCache<CachedKey>(memory);
  const dataKeys = createKeyCache<CachedKey>({
    ...memory,
    onLeave: ({ id, place }) => {
      // The uses left in its block stay spent.
      if (reservations.get(place)?.keyId === id) reservations.delete(place);
    },
  });
  let readiness:
    | { readonly expiresAt: number; readonly result: StoredRootKey | EncryptionError }
    | undefined;
  let reported: EncryptionUnavailableReason | undefined;

  const reportFault = (reason: EncryptionUnavailableReason): void => {
    if (!KEY_FAULTS.has(reason) || reported === reason) return;
    reported = reason;
    options.onKeysUnavailable?.(reason);
  };

  const unusable = (reason: EncryptionUnavailableReason): EncryptionError => {
    reportFault(reason);
    return encryptionUnavailable(reason);
  };

  /** The active root key, checked: active encryption, and the very key the database names. */
  const checkRoot = async (db: EncryptionQueryable): Promise<StoredRootKey> => {
    const setup = environment === "production" ? await readEncryptionSetup(db) : undefined;
    if (!encryptionActivationFor(environment, setup).active) {
      throw encryptionUnavailable("not-activated");
    }
    const root = (await readRootKeys(db)).at(-1);
    if (root === undefined) {
      throw encryptionUnavailable("no-root-key");
    }
    if (provider === undefined) {
      throw encryptionUnavailable("not-configured");
    }
    const held = (await provider.describe()).find((version) => version.version === root.version);
    if (held === undefined || root.provider !== provider.kind) {
      throw encryptionUnavailable("root-missing");
    }
    if (held.fingerprint !== root.fingerprint) {
      throw encryptionUnavailable("root-mismatch");
    }
    return root;
  };

  /** The last check's result, while it is recent enough: throws if it was a failure. */
  const recentRoot = (): StoredRootKey | undefined => {
    if (readiness === undefined || readiness.expiresAt <= now()) return undefined;
    if (readiness.result instanceof EncryptionError) throw readiness.result;
    return readiness.result;
  };

  const root = async (db: EncryptionQueryable): Promise<StoredRootKey> => {
    const recent = recentRoot();
    if (recent !== undefined) return recent;
    try {
      const result = await checkRoot(db);
      readiness = { expiresAt: now() + limits.keyLifetimeMs, result };
      reported = undefined;
      return result;
    } catch (error) {
      const result = unusable(unavailableFrom(error).reason ?? "database");
      readiness = { expiresAt: now() + limits.failureLifetimeMs, result };
      throw result;
    }
  };

  const remember = (cache: KeyCache<CachedKey>, stored: StoredKey, key: KeyObject): CachedKey => {
    const place = placeOf({ ...domainOf(stored), dataClass: stored.dataClass });
    const entry = Object.freeze({ id: stored.id, key, place, stored });
    cache.set(stored.id, entry);
    return entry;
  };

  /** A domain key, unwrapped by the root and checked against its key-check value. */
  const openDomainKey = async (db: EncryptionQueryable, stored: StoredKey): Promise<CachedKey> => {
    const hit = domainKeys.get(stored.id);
    if (hit !== undefined) return hit;
    const held = await root(db);
    if (provider === undefined) throw unusable("not-configured");
    return remember(domainKeys, stored, await openStoredDomainKey(stored, held, provider));
  };

  const openDataKey = async (db: EncryptionQueryable, stored: StoredKey): Promise<CachedKey> => {
    const hit = dataKeys.get(stored.id);
    if (hit !== undefined) return hit;
    const parent =
      domainKeys.get(stored.wrappedBy)?.stored ?? (await readKey(db, stored.wrappedBy));
    if (
      parent === undefined ||
      parent.purpose !== "domain" ||
      parent.owner !== stored.owner ||
      parent.domain !== stored.domain ||
      parent.dataClass !== stored.dataClass
    ) {
      throw unusable("key-corrupt");
    }
    const domainKey = await openDomainKey(db, parent);
    const bytes = unwrapKey(domainKey.key, stored.wrappedKey, wrappingAad(stored));
    try {
      return remember(dataKeys, stored, encryptionKey(bytes));
    } finally {
      bytes.fill(0);
    }
  };

  const inTransaction = async <T>(db: EncryptionQueryable, work: () => Promise<T>): Promise<T> => {
    await db.query("BEGIN");
    try {
      const result = await work();
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  };

  /** The domain's active key, made once if the domain has never had one. */
  const activeDomainKey = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
  ): Promise<StoredKey> => {
    const existing = await readActiveDomainKey(db, domain);
    if (existing !== undefined) return existing;
    const held = await root(db);
    if (provider === undefined) throw unusable("not-configured");
    const identity: StoredKeyIdentity = {
      dataClass: domain.dataClass,
      domain: domain.id,
      id: randomUUID(),
      owner: domain.owner,
      purpose: "domain",
      version: 1,
      wrappedBy: held.id,
    };
    const bytes = generateKeyBytes();
    try {
      const wrappedKey = await provider.wrap(held.version, bytes, wrappingAad(identity));
      const checkValue = createKeyCheck(encryptionKey(bytes), identity.id);
      await inTransaction(db, async () => {
        // Another process may have made it since: then its key stands and this one is dropped.
        if (await insertDomainKey(db, { ...identity, checkValue, state: "active", wrappedKey })) {
          await recordEncryptionKeyCreated(db, domain, identity);
        }
      });
    } finally {
      bytes.fill(0);
    }
    const created = await readActiveDomainKey(db, domain);
    if (created === undefined) throw encryptionUnavailable("database");
    return created;
  };

  /**
   * Makes the domain's next data key, unless another process just did. Holding the domain key's row,
   * so one process at a time decides. The old key is retired, never removed: it still decrypts.
   */
  const rotateDataKey = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
  ): Promise<StoredKey> => {
    const domainKey = await openDomainKey(db, await activeDomainKey(db, domain));
    return inTransaction(db, async () => {
      const locked = await readActiveDomainKey(db, domain, { lock: true });
      if (locked?.id !== domainKey.id) throw encryptionUnavailable("database");
      const already = await reserveDataKeyUses(db, domain, limits);
      if (already !== undefined) return already;
      const previous = await retireActiveDataKey(db, domain);
      const identity: StoredKeyIdentity = {
        dataClass: domain.dataClass,
        domain: domain.id,
        id: randomUUID(),
        owner: domain.owner,
        purpose: "data",
        version: previous + 1,
        wrappedBy: domainKey.id,
      };
      const bytes = generateKeyBytes();
      try {
        const stored: StoredKey = {
          ...identity,
          checkValue: undefined,
          state: "active",
          wrappedKey: wrapKey(domainKey.key, bytes, wrappingAad(identity)),
        };
        await insertDataKey(db, stored, limits.block);
        await (previous === 0 ? recordEncryptionKeyCreated : recordEncryptionKeyRotated)(
          db,
          domain,
          identity,
        );
        return stored;
      } finally {
        bytes.fill(0);
      }
    });
  };

  const refill = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    place: string,
  ): Promise<void> => {
    await root(db);
    const stored =
      (await reserveDataKeyUses(db, domain, limits)) ?? (await rotateDataKey(db, domain));
    // Counted before it is opened: uses reserved under a key that then fails to open are spent.
    const { id } = await openDataKey(db, stored);
    reservations.set(place, { keyId: id, remaining: limits.block });
  };

  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (isEncryptionError(error) && error.code !== "INTEGRITY_FAILURE") throw error;
      throw unusable(unavailableFrom(error).reason ?? "database");
    }
  };

  return Object.freeze({
    assertAvailable: () =>
      guarded(async () => {
        if (recentRoot() === undefined) await connection.run(root);
      }),

    encryptingKey: (domain: EncryptionDomain) =>
      guarded(async () => {
        const place = placeOf(domain);
        for (;;) {
          // As for decrypting: a key is used only while the root key's check is recent.
          if (recentRoot() === undefined) await connection.run(root);
          const reservation = reservations.get(place);
          const key = reservation === undefined ? undefined : dataKeys.get(reservation.keyId);
          if (reservation !== undefined && reservation.remaining > 0 && key !== undefined) {
            // Counted here, with no await between the check and the use.
            reservation.remaining -= 1;
            return key;
          }
          // One refill at a time per domain; everyone waiting then takes from what it reserved.
          let refilling = refills.get(place);
          if (refilling === undefined) {
            refilling = connection
              .run((db) => refill(db, domain, place))
              .finally(() => refills.delete(place));
            refills.set(place, refilling);
          }
          await refilling;
        }
      }),

    decryptingKey: (domain: EncryptionDomain, id: string) =>
      guarded(async () => {
        const hit = recentRoot() === undefined ? undefined : dataKeys.get(id);
        const belongs = (stored: StoredKey): boolean =>
          stored.purpose === "data" &&
          stored.owner === domain.owner &&
          stored.domain === domain.id &&
          stored.dataClass === domain.dataClass;
        if (hit !== undefined) return belongs(hit.stored) ? hit : undefined;
        return connection.run(async (db) => {
          await root(db);
          // Whoever waited before this may have opened it.
          const stored = dataKeys.get(id)?.stored ?? (await readKey(db, id));
          if (stored === undefined) {
            throw new EncryptionError("ENCRYPTION_KEY_MISSING");
          }
          return belongs(stored) ? openDataKey(db, stored) : undefined;
        });
      }),

    damagedDomains: () =>
      guarded(() =>
        connection.run(async (db) => {
          const held = await root(db);
          if (provider === undefined) throw unusable("not-configured");
          const damaged = new Set<string>();
          for (const stored of await readStoredDomainKeys(db)) {
            try {
              await openStoredDomainKey(stored, held, provider);
            } catch (error) {
              if (!isEncryptionError(error, "INTEGRITY_FAILURE")) throw error;
              damaged.add(encryptionDomainName(domainOf(stored)));
            }
          }
          // Recorded once, as when a damaged key is first needed.
          if (damaged.size > 0) reportFault("key-corrupt");
          return Object.freeze([...damaged]);
        }),
      ),

    held: () =>
      Object.freeze({
        keys: domainKeys.size + dataKeys.size,
        reservations: reservations.size,
      }),
  });
}
