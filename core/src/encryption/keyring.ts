import { type KeyObject, randomUUID } from "node:crypto";
import { type EncryptionEnvironment, encryptionActivationFor } from "./activation.js";
import { recordEncryptionKeyCreated, recordEncryptionKeyRotated } from "./audit.js";
import { encryptionKey, generateKeyBytes } from "./cipher.js";
import { type EncryptionDomain, encryptionDomainName } from "./domains.js";
import {
  EncryptionError,
  type EncryptionUnavailableReason,
  encryptionUnavailable,
  isEncryptionError,
} from "./errors.js";
import { type ConnectEncryptionKeys, createKeyConnection } from "./key-connection.js";
import {
  createKeyCheck,
  keyCheckVerifies,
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
  /** How many data keys are kept in memory, the least recently used leaving first. */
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
  readonly expiresAt: number;
}

/** A block of uses this process reserved under one data key. */
interface Reservation {
  readonly key: UsableKey;
  readonly expiresAt: number;
  remaining: number;
}

interface DomainWriter {
  reservation?: Reservation;
  refill?: Promise<void>;
}

export interface Keyring {
  /** Resolves when encrypted data can be read and written, and otherwise throws why it cannot. */
  assertAvailable(): Promise<void>;
  /** The data key to encrypt one value in `domain` with. One use of it is already counted. */
  encryptingKey(domain: EncryptionDomain): Promise<UsableKey>;
  /** The data key an envelope names, or `undefined` when that key belongs to another domain. */
  decryptingKey(domain: EncryptionDomain, id: string): Promise<UsableKey | undefined>;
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
  const domainKeys = new Map<string, CachedKey>();
  const dataKeys = new Map<string, CachedKey>();
  const writers = new Map<string, DomainWriter>();
  let readiness:
    | { readonly expiresAt: number; readonly result: StoredRootKey | EncryptionError }
    | undefined;
  let reported: EncryptionUnavailableReason | undefined;

  const unusable = (reason: EncryptionUnavailableReason): EncryptionError => {
    if (KEY_FAULTS.has(reason) && reported !== reason) {
      reported = reason;
      options.onKeysUnavailable?.(reason);
    }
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

  const cached = (cache: Map<string, CachedKey>, id: string): CachedKey | undefined => {
    const entry = cache.get(id);
    if (entry === undefined) return undefined;
    cache.delete(id);
    if (entry.expiresAt <= now()) return undefined;
    // Put back last: the first entry is always the least recently used.
    cache.set(id, entry);
    return entry;
  };

  const remember = (cache: Map<string, CachedKey>, stored: StoredKey, bytes: Buffer): CachedKey => {
    try {
      const entry = Object.freeze({
        expiresAt: now() + limits.keyLifetimeMs,
        id: stored.id,
        key: encryptionKey(bytes),
        stored,
      });
      cache.set(stored.id, entry);
      while (cache.size > limits.cachedDataKeys) {
        cache.delete(cache.keys().next().value as string);
      }
      return entry;
    } finally {
      bytes.fill(0);
    }
  };

  /** A domain key, unwrapped by the root and checked against its key-check value. */
  const openDomainKey = async (db: EncryptionQueryable, stored: StoredKey): Promise<CachedKey> => {
    const hit = cached(domainKeys, stored.id);
    if (hit !== undefined) return hit;
    const held = await root(db);
    if (provider === undefined || stored.wrappedBy !== held.id) {
      throw unusable("key-corrupt");
    }
    const entry = remember(
      domainKeys,
      stored,
      await provider.unwrap(held.version, stored.wrappedKey, wrappingAad(stored)),
    );
    if (
      stored.checkValue === undefined ||
      !keyCheckVerifies(entry.key, stored.id, stored.checkValue)
    ) {
      domainKeys.delete(stored.id);
      throw unusable("key-corrupt");
    }
    return entry;
  };

  const openDataKey = async (db: EncryptionQueryable, stored: StoredKey): Promise<CachedKey> => {
    const hit = cached(dataKeys, stored.id);
    if (hit !== undefined) return hit;
    const parent =
      cached(domainKeys, stored.wrappedBy)?.stored ?? (await readKey(db, stored.wrappedBy));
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
    return remember(
      dataKeys,
      stored,
      unwrapKey(domainKey.key, stored.wrappedKey, wrappingAad(stored)),
    );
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
    writer: DomainWriter,
  ): Promise<void> => {
    await root(db);
    const stored =
      (await reserveDataKeyUses(db, domain, limits)) ?? (await rotateDataKey(db, domain));
    // Counted before it is opened: uses reserved under a key that then fails to open are spent.
    const key = await openDataKey(db, stored);
    writer.reservation = {
      expiresAt: now() + limits.keyLifetimeMs,
      key,
      remaining: limits.block,
    };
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
        const name = `${encryptionDomainName(domain)}:${domain.dataClass}`;
        const writer = writers.get(name) ?? {};
        writers.set(name, writer);
        for (;;) {
          const reservation = writer.reservation;
          if (
            reservation !== undefined &&
            reservation.remaining > 0 &&
            reservation.expiresAt > now()
          ) {
            // Counted here, with no await between the check and the use.
            reservation.remaining -= 1;
            return reservation.key;
          }
          // One refill at a time per domain; everyone waiting then takes from what it reserved.
          recentRoot();
          writer.refill ??= connection
            .run((db) => refill(db, domain, writer))
            .finally(() => {
              delete writer.refill;
            });
          await writer.refill;
        }
      }),

    decryptingKey: (domain: EncryptionDomain, id: string) =>
      guarded(async () => {
        const hit = recentRoot() === undefined ? undefined : cached(dataKeys, id);
        const belongs = (stored: StoredKey): boolean =>
          stored.purpose === "data" &&
          stored.owner === domain.owner &&
          stored.domain === domain.id &&
          stored.dataClass === domain.dataClass;
        if (hit !== undefined) return belongs(hit.stored) ? hit : undefined;
        return connection.run(async (db) => {
          await root(db);
          // Whoever waited before this may have opened it.
          const stored = cached(dataKeys, id)?.stored ?? (await readKey(db, id));
          if (stored === undefined) {
            throw new EncryptionError("ENCRYPTION_KEY_MISSING");
          }
          return belongs(stored) ? openDataKey(db, stored) : undefined;
        });
      }),
  });
}
