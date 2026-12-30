import { type KeyObject, randomUUID } from "node:crypto";
import type { SecurityAuditOperator } from "../audit/operations.js";
import { type EncryptionEnvironment, encryptionActivationFor } from "./activation.js";
import { recordEncryptionKeyCreated, recordEncryptionKeyRotated } from "./audit.js";
import { encryptionKey, generateKeyBytes } from "./cipher.js";
import {
  assertDestructionRequest,
  assertDestructionTarget,
  completeKeyDestructions,
  type DestructionPass,
  type DestructionRequest,
  requestKeyDestruction,
} from "./destruction.js";
import {
  DESTRUCTION_DOMAIN,
  DESTRUCTION_FIELD,
  destructionToken,
  LEDGER_FIELD,
  openDestruction,
  sealDestruction,
} from "./destruction-seal.js";
import { makeDomainKey, makeLookupKey, newKeyIdentity, openStoredDomainKey } from "./domain-key.js";
import { type EncryptionDomain, encryptionDomainName } from "./domains.js";
import { parseEnvelope } from "./envelope.js";
import {
  EncryptionError,
  type EncryptionUnavailableReason,
  encryptionUnavailable,
  isEncryptionError,
} from "./errors.js";
import type { HeldData, HoldCheck } from "./holds.js";
import { createKeyCache, type KeyCache } from "./key-cache.js";
import { type ConnectEncryptionKeys, createKeyConnection } from "./key-connection.js";
import {
  isValueKeyPurpose,
  type StoredKeyIdentity,
  type StoredKeyPurpose,
  type UsableKey,
  unwrapKey,
  wrapKey,
  wrappingAad,
} from "./key-wrapping.js";
import { createKeyLedger, type LedgerEvidenceInput, type LedgerReconciliation } from "./ledger.js";
import type { LedgerFile } from "./ledger-file.js";
import { ledgerSeals } from "./ledger-format.js";
import type { LedgerFinding, LedgerProblem } from "./ledger-reconcile.js";
import {
  type DestructionTarget,
  type HoldCoverage,
  holdCoverageOf,
  lockHolds,
  readEncryptionBoundary,
  readKeysToHold,
  seesWhatCommits,
  type StoredDestruction,
} from "./ledger-store.js";
import { type EncryptionKeyProvider, EncryptionProviderError } from "./provider.js";
import {
  DATA_KEY_MAX_USES,
  type DataKeyLimits,
  type EncryptionQueryable,
  inKeyTransaction,
  insertFirstDomainKey,
  insertKey,
  type KeyTarget,
  lockActiveRootKey,
  readActiveDomainKey,
  readEncryptionSetup,
  readKey,
  readKeyStates,
  readKeysToRewrap,
  readLookupKey,
  readRootKeys,
  readStoredDomainKeys,
  replaceKeyWrapping,
  reserveKeyUses,
  retireKey,
  retireTargetKey,
  retireValueKeys,
  type StoredKey,
  type StoredKeyState,
  type StoredRootKey,
} from "./store.js";

/**
 * The keys this process may use now (ADR 0081 §2–§5, §8, §9): finds them, unwraps them, keeps them in
 * memory for a few minutes, and makes, rotates, and destroys them.
 *
 * **Its database work is its own.** Every statement runs on a connection of its own
 * (`key-connection.ts`), and commits before the caller's transaction does. A caller's rollback
 * therefore never returns reserved uses, or undoes a key another process already encrypts under. The
 * one exception is asking for a destruction, which belongs in the deletion's own transaction.
 *
 * **Nothing is read before the destroyed-key ledger is reconciled** (§9): the first use of any key
 * compares the ledger's copies, finishes destructions a stopped process left, and erases again
 * whatever a restored backup brought back. Each time the root key is looked at again, so are the copies,
 * and if either changed, all of that is done again.
 *
 * **Nothing new is encrypted past a deletion** (ADR 0168 §4). Whatever was encrypted for one person or
 * record is handed out only after the database said that no deletion that covers it had committed, asked
 * **once it was encrypted**, whichever process deletes and wherever the key came from.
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
  /** The destroyed-key ledger's file, in the same directory. */
  readonly ledger: LedgerFile | undefined;
  readonly holds: HoldCheck;
  readonly environment: EncryptionEnvironment;
  /** Told once each time encrypted data becomes unavailable because of a key that should be there. */
  readonly onKeysUnavailable?: (reason: EncryptionUnavailableReason) => void;
  /** Told once each time the destroyed-key ledger cannot be trusted. */
  readonly onLedgerProblem?: (finding: LedgerFinding & { readonly problem: LedgerProblem }) => void;
  readonly now?: () => number;
  /** Tests shorten these; nothing else sets them. */
  readonly limits?: Partial<KeyringLimits>;
}

export interface KeyringLimits extends DataKeyLimits {
  /** How long an unwrapped key, the root key's check, and the ledger's are trusted without looking
   * again. */
  readonly keyLifetimeMs: number;
  /** How long a failed check is remembered, so that a broken setup is not retried on every call. */
  readonly failureLifetimeMs: number;
  /** How many keys of each kind are kept in memory, the least recently used leaving first. */
  readonly cachedDataKeys: number;
  /** How many keys one transaction wraps again when a domain key is rotated. */
  readonly rewrapBatch: number;
  /** How long finishing a deletion waits for a lock (`destruction.ts`). */
  readonly destructionLockMs: number;
}

export const KEYRING_LIMITS: KeyringLimits = Object.freeze({
  block: 128,
  cachedDataKeys: 500,
  destructionLockMs: 10_000,
  failureLifetimeMs: 10_000,
  keyLifetimeMs: 5 * 60_000,
  maxAgeMs: 365 * 24 * 60 * 60_000,
  maxUses: DATA_KEY_MAX_USES,
  rewrapBatch: 200,
});

interface CachedKey extends UsableKey {
  readonly stored: StoredKey;
}

/** A block of uses this process reserved under one key, which it names and does not hold: it is good
 * only while the key is in memory. */
interface Reservation {
  readonly keyId: string;
  remaining: number;
}

/** One new value, encrypted for one person or record and not handed out yet. */
interface KeyUse {
  readonly domain: EncryptionDomain;
  readonly target: KeyTarget;
  readonly keyId: string;
}

/** The answer for an envelope whose key was destroyed. */
const KEY_DESTROYED = Object.freeze({ destroyed: true } as const);

export interface DomainRotation {
  /** The domain key's new version, or `undefined` when an earlier rotation was only finished, or the
   * domain has no key yet. */
  readonly version: number | undefined;
  /** How many keys were wrapped again. */
  readonly rewrapped: number;
}

export interface Keyring {
  /** Resolves when encrypted data can be read and written, and otherwise throws why it cannot. */
  assertAvailable(): Promise<void>;
  /**
   * Encrypts one value: `work` gets the key for what the value belongs to, with one use of it counted, and
   * what it returns is handed out only if no deletion that covers the value had committed by then (ADR
   * 0168 §4). Otherwise it is thrown away and this rejects with `ENCRYPTION_KEY_DESTROYED`. The key is for
   * `work` alone, and for that one value: whatever is encrypted with it elsewhere is not asked about.
   */
  encrypt<T>(
    domain: EncryptionDomain,
    target: KeyTarget,
    work: (key: UsableKey) => T | Promise<T>,
  ): Promise<T>;
  /** The key an envelope names, or that it was destroyed. `undefined` when it belongs to another
   * domain, or never encrypts. */
  decryptingKey(
    domain: EncryptionDomain,
    id: string,
  ): Promise<UsableKey | { readonly destroyed: true } | undefined>;
  /** The key that makes one field's lookup tokens. */
  lookupKey(domain: EncryptionDomain, field: string): Promise<UsableKey>;
  /** The states of keys, read now and never from memory. */
  keyStates(ids: readonly string[]): Promise<ReadonlyMap<string, StoredKeyState>>;
  /** Encrypts under whatever key is active now, not one this process reserved uses of before. */
  forgetReservations(): void;
  /** Phase one of a destruction, in the deletion's own transaction (`destruction.ts`). */
  requestDestruction(transaction: EncryptionQueryable, request: DestructionRequest): Promise<void>;
  /** Phase two, for every deletion that has committed. */
  completeDestructions(): Promise<DestructionPass>;
  /** What a legal hold placed in this transaction still keeps of each thing (`holds.ts`). */
  holdCoverage(
    transaction: EncryptionQueryable,
    data: readonly HeldData[],
  ): Promise<readonly HoldCoverage[]>;
  /**
   * Gives a domain a new domain key and wraps the domain's keys again under it. `replaceKeys` also
   * retires every key that encrypts there, after a suspected compromise: what is written next gets new
   * keys. When an earlier rotation was cut short, this finishes that one, and starts none.
   */
  rotateDomain(
    domain: EncryptionDomain,
    options: { readonly replaceKeys: boolean; readonly operator: SecurityAuditOperator },
  ): Promise<DomainRotation>;
  /** Reconciles the ledger with evidence, or an acceptance, an operator gives. */
  reconcileLedger(
    input: LedgerEvidenceInput & { readonly accept?: SecurityAuditOperator },
  ): Promise<LedgerReconciliation & { readonly keysErased: number }>;
  /** The domains with a domain key that does not open, or whose check value does not verify. Every
   * domain key is tried, none is kept, and nobody's data is read. */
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

/** The reasons that mean a key is recorded and cannot be used, which is never ordinary. A ledger
 * that cannot be trusted is told apart, with what was found. */
const KEY_FAULTS: ReadonlySet<EncryptionUnavailableReason> = new Set([
  "not-configured",
  "root-missing",
  "root-mismatch",
  "provider-unavailable",
  "key-corrupt",
]);

/** What a key encrypts for, as one name: one record's key and another's are never the same. */
function targetName(
  domain: Pick<EncryptionDomain, "id" | "owner"> & { readonly dataClass: string },
  target: {
    readonly purpose: StoredKeyPurpose;
    readonly subject?: { readonly type: string; readonly id: string } | undefined;
    readonly recordId?: string | undefined;
  },
): string {
  // JSON keeps two different ids from ever giving one name.
  return JSON.stringify([
    encryptionDomainName(domain),
    domain.dataClass,
    target.purpose,
    ...(target.purpose === "subject" ? [target.subject?.type, target.subject?.id] : []),
    ...(target.recordId === undefined ? [] : [target.recordId]),
  ]);
}

function domainOf(stored: Pick<StoredKey, "dataClass" | "domain" | "owner">) {
  return { dataClass: stored.dataClass, id: stored.domain, owner: stored.owner };
}

/** The `targetName` a stored key encrypts for. */
function storedTargetName(stored: StoredKey): string {
  const { purpose, recordId, subjectId, subjectType } = stored;
  return targetName(domainOf(stored), {
    purpose,
    recordId,
    subject:
      subjectId === undefined || subjectType === undefined
        ? undefined
        : { id: subjectId, type: subjectType },
  });
}

function subjectOf(target: KeyTarget) {
  return target.purpose === "data" ? undefined : target.subject;
}

const lookupKeyName = (domain: EncryptionDomain, field: string): string =>
  JSON.stringify([encryptionDomainName(domain), domain.dataClass, field]);

export function createKeyring(options: KeyringOptions): Keyring {
  const { environment, holds, provider } = options;
  const now = options.now ?? (() => Date.now());
  const limits: KeyringLimits = Object.freeze({ ...KEYRING_LIMITS, ...options.limits });
  if (
    limits.block < 1 ||
    limits.maxUses > DATA_KEY_MAX_USES ||
    limits.maxUses % limits.block !== 0
  ) {
    throw new RangeError("A key's limit must be a whole number of reservation blocks.");
  }

  const connection = createKeyConnection(options.connect);
  let reported: EncryptionUnavailableReason | undefined;
  const ledger =
    options.ledger === undefined
      ? undefined
      : createKeyLedger({
          file: options.ledger,
          now,
          seals: async (db) =>
            ledgerSeals((await existingLookupKey(db, DESTRUCTION_DOMAIN, LEDGER_FIELD))?.key),
          onProblem: (finding) => {
            const reason: EncryptionUnavailableReason = `ledger-${finding.problem}`;
            if (reported !== reason) {
              reported = reason;
              options.onLedgerProblem?.(finding);
            }
          },
        });
  const memory = { capacity: limits.cachedDataKeys, lifetimeMs: limits.keyLifetimeMs, now };
  const reservations = new Map<string, Reservation>();
  const refills = new Map<string, Promise<void>>();
  /** The next question about deletions, and whoever waits for its answer. */
  let asking:
    | { readonly uses: KeyUse[]; readonly refused: Promise<ReadonlySet<KeyUse>> }
    | undefined;
  const domainKeys = createKeyCache<CachedKey>(memory);
  const valueKeys = createKeyCache<CachedKey>({
    ...memory,
    onLeave: ({ id, stored }) => {
      // The uses left in its block stay spent.
      const name = storedTargetName(stored);
      if (reservations.get(name)?.keyId === id) reservations.delete(name);
    },
  });
  const lookupKeys = createKeyCache<CachedKey>(memory);
  let readiness:
    | { readonly expiresAt: number; readonly result: StoredRootKey | EncryptionError }
    | undefined;
  let reconciled = false;
  /** The root key while it is checked and trusted for one thing only: reconciling the ledger and
   * finishing destructions, before anything else may be read. */
  let finishingUnder: StoredRootKey | undefined;

  const finishing = async <T>(held: StoredRootKey, work: () => Promise<T>): Promise<T> => {
    finishingUnder = held;
    try {
      return await work();
    } finally {
      finishingUnder = undefined;
    }
  };

  const reportFault = (reason: EncryptionUnavailableReason): void => {
    if (!KEY_FAULTS.has(reason) || reported === reason) return;
    reported = reason;
    options.onKeysUnavailable?.(reason);
  };

  const unusable = (reason: EncryptionUnavailableReason): EncryptionError => {
    reportFault(reason);
    return encryptionUnavailable(reason);
  };

  /** Leaves no trace of destroyed keys in memory. */
  const forget = (ids: readonly string[]): void => {
    const gone = new Set(ids);
    for (const cache of [domainKeys, valueKeys, lookupKeys]) {
      cache.deleteWhere((entry) => gone.has(entry.id));
    }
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
    const [held] = await provider.describe(root.version);
    if (held === undefined || root.provider !== provider.kind) {
      throw encryptionUnavailable("root-missing");
    }
    if (held.fingerprint !== root.fingerprint) {
      throw encryptionUnavailable("root-mismatch");
    }
    return root;
  };

  const usableLedger = () => {
    if (ledger === undefined) throw encryptionUnavailable("not-configured");
    return ledger;
  };

  const finishDestructions = async (db: EncryptionQueryable): Promise<DestructionPass> => {
    const pass = await completeKeyDestructions(db, {
      holds,
      ledger: usableLedger(),
      lockTimeoutMs: limits.destructionLockMs,
      open: openWaiting,
    });
    forget(pass.destroyed);
    return pass;
  };

  /** Finishes and repeats every destruction (ADR 0081 §9, step 4; ADR 0083 §1, step 3). */
  const applyDestructions = async (
    db: EncryptionQueryable,
  ): Promise<{ readonly pass: DestructionPass; readonly again: readonly string[] }> => {
    const pass = await finishDestructions(db);
    const again = await usableLedger().eraseListed(db);
    forget(again);
    return { again, pass };
  };

  /** The last check's result, while it is recent enough: throws if it was a failure. */
  const recentRoot = (): StoredRootKey | undefined => {
    if (readiness === undefined || readiness.expiresAt <= now()) return undefined;
    if (readiness.result instanceof EncryptionError) throw readiness.result;
    return readiness.result;
  };

  const root = async (db: EncryptionQueryable): Promise<StoredRootKey> => {
    if (finishingUnder !== undefined) return finishingUnder;
    const recent = recentRoot();
    if (recent !== undefined) return recent;
    try {
      const result = await checkRoot(db);
      if (reconciled) reconciled = await usableLedger().isUnchanged(db);
      if (!reconciled) {
        await finishing(result, async () => {
          await usableLedger().reconcile(db);
          await applyDestructions(db);
        });
        reconciled = true;
      }
      readiness = { expiresAt: now() + limits.keyLifetimeMs, result };
      reported = undefined;
      return result;
    } catch (error) {
      const result = unusable(unavailableFrom(error).reason ?? "database");
      readiness = { expiresAt: now() + limits.failureLifetimeMs, result };
      throw result;
    }
  };

  /** The root key that wraps a domain key. Rotating the root wraps every domain key again, so another
   * than the one checked before means it was rotated since. */
  const rootWrapping = async (
    db: EncryptionQueryable,
    stored: StoredKey,
  ): Promise<StoredRootKey> => {
    const held = await root(db);
    if (stored.wrappedBy === held.id) return held;
    if (finishingUnder !== undefined) {
      finishingUnder = await checkRoot(db);
      return finishingUnder;
    }
    readiness = undefined;
    return root(db);
  };

  const remember = (
    cache: KeyCache<CachedKey>,
    stored: StoredKey,
    key: KeyObject,
    name = stored.id,
  ): CachedKey => {
    const entry = Object.freeze({ id: stored.id, key, stored });
    cache.set(name, entry);
    return entry;
  };

  /** A domain key, unwrapped by the root and checked against its key-check value. */
  const openDomainKey = async (db: EncryptionQueryable, stored: StoredKey): Promise<CachedKey> => {
    const hit = domainKeys.get(stored.id);
    if (hit !== undefined) return hit;
    const held = await rootWrapping(db, stored);
    if (provider === undefined) throw unusable("not-configured");
    return remember(domainKeys, stored, await openStoredDomainKey(stored, held, provider));
  };

  /** Whether `parent` may wrap `stored`: its own domain's key, or, for a record or an object, the key
   * of the one subject it belongs to. */
  const mayWrap = (parent: StoredKey, stored: StoredKey): boolean =>
    parent.owner === stored.owner &&
    parent.domain === stored.domain &&
    parent.dataClass === stored.dataClass &&
    (parent.purpose === "domain" ||
      (parent.purpose === "subject" &&
        (stored.purpose === "record" || stored.purpose === "object") &&
        parent.subjectType === stored.subjectType &&
        parent.subjectId === stored.subjectId));

  /** The key's bytes, unwrapped by the key above it. The caller fills them with zeros. */
  const unwrapStored = async (db: EncryptionQueryable, stored: StoredKey): Promise<Buffer> => {
    const parent =
      (domainKeys.get(stored.wrappedBy) ?? valueKeys.get(stored.wrappedBy))?.stored ??
      (await readKey(db, stored.wrappedBy));
    if (parent === undefined || parent.state === "destroyed" || !mayWrap(parent, stored)) {
      throw unusable("key-corrupt");
    }
    const wrapping =
      parent.purpose === "domain" ? await openDomainKey(db, parent) : await openKey(db, parent);
    return unwrapKey(wrapping.key, stored.wrappedKey, wrappingAad(stored));
  };

  /** As `unwrapStored`, ready to use. */
  const usableKey = async (db: EncryptionQueryable, stored: StoredKey): Promise<KeyObject> => {
    const bytes = await unwrapStored(db, stored);
    try {
      return encryptionKey(bytes);
    } finally {
      bytes.fill(0);
    }
  };

  /** A key that encrypts values. */
  const openKey = async (db: EncryptionQueryable, stored: StoredKey): Promise<CachedKey> =>
    valueKeys.get(stored.id) ?? remember(valueKeys, stored, await usableKey(db, stored));

  /** A new domain key, wrapped by the active root key, whose row the transaction already holds. */
  const nextDomainKey = async (
    held: StoredRootKey,
    domain: EncryptionDomain,
    version: number,
  ): Promise<StoredKey> => {
    if (provider === undefined) throw unusable("not-configured");
    return makeDomainKey(domain, version, held, provider);
  };

  /** Runs `work` in a transaction in which `held` stays the active root key. */
  const underActiveRoot = async <T>(
    db: EncryptionQueryable,
    work: (held: StoredRootKey) => Promise<T>,
  ): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      const held = await root(db);
      const done = await inKeyTransaction(db, async () =>
        (await lockActiveRootKey(db, held.id, "SHARE")) ? { value: await work(held) } : undefined,
      );
      if (done !== undefined) return done.value;
      // The root key was rotated since it was checked.
      if (attempt > 0) throw unusable("root-missing");
      readiness = undefined;
    }
  };

  /** The domain's active key, made once if the domain has never had one. */
  const activeDomainKey = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
  ): Promise<StoredKey> => {
    const existing = await readActiveDomainKey(db, domain);
    if (existing !== undefined) return existing;
    await underActiveRoot(db, async (held) => {
      const key = await nextDomainKey(held, domain, 1);
      // Another process may have made it since: then its key stands and this one is dropped.
      if (await insertFirstDomainKey(db, key)) await recordEncryptionKeyCreated(db, domain, key);
    });
    const created = await readActiveDomainKey(db, domain);
    if (created === undefined) throw encryptionUnavailable("database");
    return created;
  };

  /** Runs `work` in a transaction that holds the domain key's row, so that one process at a time makes
   * or destroys keys in the domain. */
  const underDomainKey = async <T>(
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    work: (domainKey: CachedKey) => Promise<T>,
  ): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      const domainKey = await openDomainKey(db, await activeDomainKey(db, domain));
      const done = await inKeyTransaction(db, async () =>
        (await readActiveDomainKey(db, domain, { lock: true }))?.id === domainKey.id
          ? { value: await work(domainKey) }
          : undefined,
      );
      if (done !== undefined) return done.value;
      // The domain key was rotated since it was read.
      if (attempt > 0) throw encryptionUnavailable("database");
    }
  };

  /** One field's lookup key, if it has one. Only reads, so it can run inside a transaction. */
  const existingLookupKey = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    field: string,
  ): Promise<CachedKey | undefined> => {
    const name = lookupKeyName(domain, field);
    const opened = lookupKeys.get(name);
    if (opened !== undefined) return opened;
    const stored = await readLookupKey(db, domain, field);
    return stored === undefined
      ? undefined
      : remember(lookupKeys, stored, await usableKey(db, stored), name);
  };

  /** As `existingLookupKey`, and makes it when it is first needed: never inside a transaction. */
  const openLookupKey = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    field: string,
  ): Promise<CachedKey> => {
    const existing = await existingLookupKey(db, domain, field);
    if (existing !== undefined) return existing;
    const stored = await underDomainKey(db, domain, async (domainKey) => {
      const already = await readLookupKey(db, domain, field);
      if (already !== undefined) return already;
      const made = makeLookupKey(domain, field, domainKey);
      await insertKey(db, made);
      await recordEncryptionKeyCreated(db, domain, made);
      return made;
    });
    return remember(lookupKeys, stored, await usableKey(db, stored), lookupKeyName(domain, field));
  };

  /** The tokens of the deletions that would cover a target: none for the domain's shared key. */
  const deletionTokens = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    target: KeyTarget,
  ): Promise<readonly string[]> => {
    if (target.purpose === "data") return [];
    const { subject } = target;
    const covering: DestructionTarget[] = [];
    if (subject !== undefined) covering.push({ kind: "subject", subject });
    if (target.purpose !== "subject") {
      covering.push({ kind: target.purpose, recordId: target.recordId });
    }
    const key = await existingLookupKey(db, DESTRUCTION_DOMAIN, DESTRUCTION_FIELD);
    // Without that key, nobody's deletion was ever asked for: it is saved before the first one commits.
    return key === undefined ? [] : covering.map((one) => destructionToken(key, domain, one));
  };

  /** Refuses anything new for what a committed deletion covers (ADR 0083 §1; ADR 0168 §4). */
  const refuseIfDeleted = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    target: KeyTarget,
  ): Promise<void> => {
    const tokens = await deletionTokens(db, domain, target);
    if (tokens.length === 0) return;
    if ((await readEncryptionBoundary(db, tokens)).deleted.size > 0) {
      throw new EncryptionError("ENCRYPTION_KEY_DESTROYED");
    }
  };

  /**
   * Makes a target's next key, unless another process just did. The old key is retired, never
   * removed: it still decrypts.
   */
  const makeNextKey = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    target: KeyTarget,
  ): Promise<StoredKey> => {
    const subject = subjectOf(target);
    // A record that belongs to one subject alone gets a key under that subject's key.
    const above =
      (target.purpose === "record" || target.purpose === "object") && subject !== undefined
        ? await openKey(db, await reservedKey(db, domain, { purpose: "subject", subject }))
        : undefined;
    return underDomainKey(db, domain, async (domainKey) => {
      await refuseIfDeleted(db, domain, target);
      if (above !== undefined && (await readKey(db, above.id))?.state === "destroyed") {
        throw new EncryptionError("ENCRYPTION_KEY_DESTROYED");
      }
      const already = await reserveKeyUses(db, domain, target, limits);
      if (already !== undefined) return already;
      const previous = await retireTargetKey(db, domain, target);
      const wrapping = above ?? domainKey;
      const identity = newKeyIdentity(domain, target.purpose, previous + 1, wrapping.id, {
        recordId:
          target.purpose === "record" || target.purpose === "object" ? target.recordId : undefined,
        subjectId: subject?.id,
        subjectType: subject?.type,
      });
      const bytes = generateKeyBytes();
      try {
        const stored: StoredKey = {
          ...identity,
          checkValue: undefined,
          state: "active",
          wrappedKey: wrapKey(wrapping.key, bytes, wrappingAad(identity)),
        };
        await insertKey(db, stored, limits.block);
        if (target.purpose === "data") {
          await (previous === 0 ? recordEncryptionKeyCreated : recordEncryptionKeyRotated)(
            db,
            domain,
            identity,
          );
        }
        return stored;
      } finally {
        bytes.fill(0);
      }
    });
  };

  /** A target's active key, with one block of uses reserved under it. */
  const reservedKey = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    target: KeyTarget,
  ): Promise<StoredKey> => {
    await refuseIfDeleted(db, domain, target);
    const stored =
      (await reserveKeyUses(db, domain, target, limits)) ?? (await makeNextKey(db, domain, target));
    const subject = subjectOf(target);
    if (stored.subjectType !== subject?.type || stored.subjectId !== subject?.id) {
      // The record's key belongs to another subject, or to none: its owner contradicts itself.
      throw new EncryptionError("ENCRYPTION_INPUT_INVALID");
    }
    return stored;
  };

  const refill = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
    target: KeyTarget,
  ): Promise<void> => {
    await root(db);
    // Counted before it is opened: uses reserved under a key that then fails to open are spent.
    const { id } = await openKey(db, await reservedKey(db, domain, target));
    reservations.set(targetName(domain, target), { keyId: id, remaining: limits.block });
  };

  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (isEncryptionError(error) && error.code !== "INTEGRITY_FAILURE") throw error;
      throw unusable(unavailableFrom(error).reason ?? "database");
    }
  };

  /**
   * Refuses to hand out what was just encrypted, when a deletion that covers it has committed or its key
   * is gone, whichever process did that. **Asked after the encryption and never before:** a deletion can
   * commit between any earlier answer and the end of the encryption. So whatever is handed out was
   * encrypted, to its last byte, before such a deletion committed. No lock is held for it, and no deletion
   * waits.
   *
   * What is encrypted at one moment is asked about in one statement, which starts after all of it was.
   */
  const refusePastDeletion = async (use: KeyUse): Promise<void> => {
    if (asking === undefined) {
      const uses: KeyUse[] = [];
      const refused = connection.run(async (db) => {
        await root(db);
        const tokens = new Map<KeyUse, readonly string[]>();
        for (let next = uses.shift(); next !== undefined; next = uses.shift()) {
          tokens.set(next, await deletionTokens(db, next.domain, next.target));
        }
        // Whoever comes from here on asks again.
        asking = undefined;
        const boundary = await readEncryptionBoundary(
          db,
          [...tokens.values()].flat(),
          [...tokens.keys()].map(({ keyId }) => keyId),
        );
        forget(
          [...tokens.keys()].flatMap(({ keyId }) => (boundary.existing.has(keyId) ? [] : [keyId])),
        );
        return new Set(
          [...tokens].flatMap(([asked, its]) =>
            boundary.existing.has(asked.keyId) && !its.some((one) => boundary.deleted.has(one))
              ? []
              : [asked],
          ),
        );
      });
      const mine = { refused, uses };
      asking = mine;
      // Also when it failed before it asked anything.
      const settled = () => {
        if (asking === mine) asking = undefined;
      };
      refused.then(settled, settled);
    }
    asking.uses.push(use);
    if (!(await asking.refused).has(use)) return;
    // It is thrown away, and nothing more is encrypted under that key here. If a hold keeps the key, it
    // can still be read with.
    reservations.delete(targetName(use.domain, use.target));
    throw new EncryptionError("ENCRYPTION_KEY_DESTROYED");
  };

  const keyToEncrypt = (domain: EncryptionDomain, target: KeyTarget): Promise<UsableKey> =>
    guarded(async () => {
      const name = targetName(domain, target);
      for (;;) {
        // As for decrypting: a key is used only while the root key's check is recent.
        if (recentRoot() === undefined) await connection.run(root);
        const reservation = reservations.get(name);
        const key = reservation === undefined ? undefined : valueKeys.get(reservation.keyId);
        if (reservation !== undefined && reservation.remaining > 0 && key !== undefined) {
          // Counted here, with no await since the check.
          reservation.remaining -= 1;
          return key;
        }
        // One refill at a time for each target; everyone waiting then takes from what it reserved.
        let refilling = refills.get(name);
        if (refilling === undefined) {
          refilling = connection
            .run((db) => refill(db, domain, target))
            .finally(() => refills.delete(name));
          refills.set(name, refilling);
        }
        await refilling;
      }
    });

  const encrypt = async <T>(
    domain: EncryptionDomain,
    target: KeyTarget,
    work: (key: UsableKey) => T | Promise<T>,
  ): Promise<T> => {
    const key = await keyToEncrypt(domain, target);
    const result = await work(key);
    // No deletion covers the domain's shared key.
    if (target.purpose !== "data") {
      await guarded(() => refusePastDeletion({ domain, keyId: key.id, target }));
    }
    return result;
  };

  const ownLookupKey = (domain: EncryptionDomain, field: string): Promise<UsableKey> =>
    guarded(async () => {
      const hit =
        recentRoot() === undefined ? undefined : lookupKeys.get(lookupKeyName(domain, field));
      if (hit !== undefined) return hit;
      return connection.run(async (db) => {
        await root(db);
        return openLookupKey(db, domain, field);
      });
    });

  const belongs = (
    domain: EncryptionDomain,
    stored: Pick<StoredKeyIdentity, "dataClass" | "domain" | "owner" | "purpose">,
  ): boolean =>
    isValueKeyPurpose(stored.purpose) &&
    stored.owner === domain.owner &&
    stored.domain === domain.id &&
    stored.dataClass === domain.dataClass;

  /** What a deletion's request is about. A row that was changed, or whose key is damaged, cannot say
   * whose keys must go, and then nothing encrypted is read (ADR 0081 §9). It makes no key: this runs in
   * the transaction that destroys some. */
  const openWaiting = async (
    db: EncryptionQueryable,
    { id, sealed, token }: StoredDestruction,
  ): Promise<DestructionRequest> => {
    const { keyRef } = parseEnvelope(sealed);
    const stored = valueKeys.get(keyRef)?.stored ?? (await readKey(db, keyRef));
    if (
      stored === undefined ||
      stored.state === "destroyed" ||
      !belongs(DESTRUCTION_DOMAIN, stored)
    ) {
      throw new EncryptionError("INTEGRITY_FAILURE");
    }
    const request = openDestruction(await openKey(db, stored), id, sealed);
    const lookup = await existingLookupKey(db, DESTRUCTION_DOMAIN, DESTRUCTION_FIELD);
    if (
      lookup === undefined ||
      destructionToken(lookup, request.domain, request.target) !== token
    ) {
      throw new EncryptionError("INTEGRITY_FAILURE");
    }
    return request;
  };

  /** Wraps a domain's keys again under its active domain key, one batch in each transaction, until no
   * earlier version wraps any. */
  const rewrapDomain = async (
    db: EncryptionQueryable,
    domain: EncryptionDomain,
  ): Promise<number> => {
    for (let rewrapped = 0; ; ) {
      const batch = await underDomainKey(db, domain, async (domainKey) => {
        const keys = await readKeysToRewrap(db, domain, limits.rewrapBatch);
        for (const stored of keys) {
          const bytes = await unwrapStored(db, stored);
          try {
            const wrappedBy = domainKey.id;
            await replaceKeyWrapping(db, {
              id: stored.id,
              wrappedBy,
              wrappedKey: wrapKey(domainKey.key, bytes, wrappingAad({ ...stored, wrappedBy })),
            });
          } finally {
            bytes.fill(0);
          }
        }
        return keys.length;
      });
      rewrapped += batch;
      if (batch < limits.rewrapBatch) return rewrapped;
    }
  };

  return Object.freeze({
    assertAvailable: () =>
      guarded(async () => {
        if (recentRoot() === undefined) await connection.run(root);
      }),

    encrypt,

    decryptingKey: (domain: EncryptionDomain, id: string) =>
      guarded(async () => {
        const hit = recentRoot() === undefined ? undefined : valueKeys.get(id);
        if (hit !== undefined) return belongs(domain, hit.stored) ? hit : undefined;
        return connection.run(async (db) => {
          await root(db);
          // Whoever waited before this may have opened it.
          const stored = valueKeys.get(id)?.stored ?? (await readKey(db, id));
          if (stored === undefined) {
            // A backup of the files can be newer than the database's: the ledger still knows the key.
            // Only what was verified of it counts, never what a row says now (ADR 0168 §2).
            const listed = usableLedger().destroyed().get(id);
            if (listed === undefined) throw new EncryptionError("ENCRYPTION_KEY_MISSING");
            return belongs(domain, listed) ? KEY_DESTROYED : undefined;
          }
          if (!belongs(domain, stored)) return undefined;
          return stored.state === "destroyed" ? KEY_DESTROYED : openKey(db, stored);
        });
      }),

    lookupKey: ownLookupKey,

    keyStates: (ids: readonly string[]) =>
      guarded(() =>
        connection.run(async (db) => {
          await root(db);
          return readKeyStates(db, ids);
        }),
      ),

    forgetReservations(): void {
      reservations.clear();
    },

    requestDestruction: async (transaction: EncryptionQueryable, request: DestructionRequest) => {
      assertDestructionRequest(request);
      const id = randomUUID();
      const lookup = await ownLookupKey(DESTRUCTION_DOMAIN, DESTRUCTION_FIELD);
      const token = destructionToken(lookup, request.domain, request.target);
      const key = await keyToEncrypt(DESTRUCTION_DOMAIN, { purpose: "data" });
      const sealed = sealDestruction(key, id, request);
      // Not on this connection: it belongs to the deletion.
      await requestKeyDestruction(transaction, holds, request, { id, sealed, token });
    },

    completeDestructions: () =>
      guarded(() =>
        connection.run(async (db) => {
          await root(db);
          try {
            const { again, pass } = await applyDestructions(db);
            return Object.freeze({
              ...pass,
              destroyed: Object.freeze([...pass.destroyed, ...again]),
            });
          } catch (error) {
            // The ledger cannot be trusted any more: nothing else is read or written before its copies
            // agree again.
            if (unavailableFrom(error).reason?.startsWith("ledger-") === true) {
              reconciled = false;
              readiness = undefined;
            }
            throw error;
          }
        }),
      ),

    holdCoverage: async (transaction: EncryptionQueryable, data: readonly HeldData[]) => {
      for (const { target } of data) assertDestructionTarget(target);
      // The ledger is read again for this answer, however recently that was done: what a restored
      // database brought back is erased first, and never taken for something a hold could still keep.
      // Before the lock, because nothing under it waits for the key connection. Whatever is entered
      // after this was decided first, and the decision is seen below.
      const destroyed = await guarded(() =>
        connection.run(async (db) => {
          readiness = undefined;
          await root(db);
          return usableLedger().destroyed();
        }),
      );
      await lockHolds(transaction);
      if (!(await seesWhatCommits(transaction))) {
        throw new EncryptionError("ENCRYPTION_INPUT_INVALID");
      }
      const answers: HoldCoverage[] = [];
      for (const one of data) {
        const keys = await readKeysToHold(transaction, one);
        // A key that the ledger lists is no key a hold can keep, whatever its row says.
        const lost = keys.filter(({ decided, id }) => decided || destroyed.has(id));
        if (lost.some(({ decided }) => !decided)) {
          // Somebody put it back while this process runs: it is erased before anything else is read.
          reconciled = false;
          readiness = undefined;
        }
        answers.push(holdCoverageOf(keys.length, lost.length));
      }
      return Object.freeze(answers);
    },

    rotateDomain: (
      domain: EncryptionDomain,
      rotation: { readonly replaceKeys: boolean; readonly operator: SecurityAuditOperator },
    ) =>
      guarded(() =>
        connection.run(async (db) => {
          await root(db);
          if ((await readActiveDomainKey(db, domain)) === undefined) {
            return Object.freeze({ rewrapped: 0, version: undefined });
          }
          const unfinished = await rewrapDomain(db, domain);
          if (unfinished > 0) {
            return Object.freeze({ rewrapped: unfinished, version: undefined });
          }
          const version = await underActiveRoot(db, async (held) => {
            const current = await readActiveDomainKey(db, domain, { lock: true });
            if (current === undefined) throw encryptionUnavailable("database");
            await retireKey(db, current.id);
            const next = await nextDomainKey(held, domain, current.version + 1);
            await insertKey(db, next);
            await recordEncryptionKeyRotated(db, domain, next, rotation.operator);
            if (rotation.replaceKeys) await retireValueKeys(db, domain);
            return next.version;
          });
          if (rotation.replaceKeys) reservations.clear();
          return Object.freeze({ rewrapped: await rewrapDomain(db, domain), version });
        }),
      ),

    reconcileLedger: (input: LedgerEvidenceInput & { readonly accept?: SecurityAuditOperator }) =>
      guarded(() =>
        connection.run(async (db) => {
          const held = await checkRoot(db);
          const { erased, result } = await finishing(held, async () => {
            // Without its key, what the ledger holds cannot be told from what anyone wrote. Only an
            // operator who accepts that may have a new one made.
            if (input.accept !== undefined) {
              await openLookupKey(db, DESTRUCTION_DOMAIN, LEDGER_FIELD);
            }
            return {
              result: await usableLedger().reconcile(db, input),
              erased: await applyDestructions(db),
            };
          });
          reconciled = true;
          readiness = undefined;
          return Object.freeze({ ...result, keysErased: erased.again.length });
        }),
      ),

    damagedDomains: () =>
      guarded(() =>
        connection.run((db) =>
          // The root key cannot be rotated meanwhile, which would look like damage.
          underActiveRoot(db, async (held) => {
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
      ),

    held: () =>
      Object.freeze({
        keys: domainKeys.size + valueKeys.size + lookupKeys.size,
        reservations: reservations.size,
      }),
  });
}
