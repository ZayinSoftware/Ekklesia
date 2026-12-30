import { type EncryptionSetup, NO_ENCRYPTION_SETUP } from "./activation.js";
import { encryptionKey } from "./cipher.js";
import { openStoredDomainKey } from "./domain-key.js";
import type { EncryptionUnavailableReason } from "./errors.js";
import { unwrapKey, wrappingAad } from "./key-wrapping.js";
import { type LedgerReading, readLedger } from "./ledger.js";
import type { LedgerFile } from "./ledger-file.js";
import { type LedgerHead, ledgerHead } from "./ledger-format.js";
import { openLedgerSeals } from "./ledger-key.js";
import type { LedgerCopy, LedgerProblem } from "./ledger-reconcile.js";
import { countDestructions, type DestructionCounts } from "./ledger-store.js";
import { type EncryptionKeyProvider, EncryptionProviderError } from "./provider.js";
import {
  countDestroyedKeys,
  type EncryptionQueryable,
  readEncryptionSetup,
  readRootKeys,
  readStoredKeys,
  type StoredKey,
  type StoredRootKey,
} from "./store.js";

/** The root key as the database records it, against what this host holds. */
export type RootKeyFinding =
  /** No root key was ever created: nothing is encrypted. */
  | { readonly state: "none" }
  | { readonly state: "held"; readonly version: number; readonly fingerprint: string }
  | {
      readonly state: "unusable";
      readonly version: number;
      readonly fingerprint: string;
      readonly reason: EncryptionUnavailableReason;
      /** The provider's own code, when it gave one. */
      readonly code: string | undefined;
    };

/** The destroyed-key ledger (ADR 0081 §9), as its copies compare now. */
export type LedgerDiagnosis =
  /** No root key was ever created, so there is no ledger. */
  | { readonly state: "none" }
  /** Its seals can be checked only with the root key. */
  | { readonly state: "unchecked" }
  | {
      readonly state: "verified";
      readonly head: LedgerHead;
      readonly destroyedKeys: number;
      /** False when a copy is behind or damaged: the next start makes it match. */
      readonly copiesMatch: boolean;
      /** Keys the ledger lists and the database still holds: a restored backup brought them back, and
       * the next start destroys them again. */
      readonly toDestroyAgain: number;
      /** The database's copy holds an entry this installation did not write. */
      readonly copyAltered: boolean;
      /** Audit records that name a destroyed key without this installation's seal. */
      readonly unsealedRecords: number;
    }
  | {
      readonly state: LedgerProblem;
      readonly head: LedgerHead;
      readonly missingThrough: number | undefined;
      /** The file's own state. */
      readonly file: LedgerCopy["state"];
    }
  | { readonly state: "unreadable"; readonly code: string | undefined };

export interface EncryptionDiagnosis {
  readonly setup: EncryptionSetup;
  readonly root: RootKeyFinding;
  readonly domainKeys: number;
  /** Every other key that still exists: those that encrypt values, and lookup keys. */
  readonly dataKeys: number;
  readonly destroyedKeys: number;
  readonly ledger: LedgerDiagnosis;
  /** Deletions whose keys are not destroyed yet. */
  readonly destructions: DestructionCounts;
  /** The domains with a key that does not open, or whose check value does not verify. Empty when the
   * root key is unusable, because then no key can be checked. */
  readonly damagedDomains: readonly string[];
}

async function findRoot(
  root: StoredRootKey | undefined,
  provider: EncryptionKeyProvider | undefined,
): Promise<RootKeyFinding> {
  if (root === undefined) return Object.freeze({ state: "none" });
  const { fingerprint, version } = root;
  const unusable = (reason: EncryptionUnavailableReason, code?: string): RootKeyFinding =>
    Object.freeze({ code, fingerprint, reason, state: "unusable", version });
  if (provider === undefined) return unusable("not-configured");
  try {
    const [held] = await provider.describe(version);
    if (held === undefined) return unusable("root-missing");
    return held.fingerprint === fingerprint
      ? Object.freeze({ fingerprint, state: "held", version })
      : unusable("root-mismatch");
  } catch (error) {
    return error instanceof EncryptionProviderError
      ? unusable(error.unavailable, error.code)
      : unusable("provider-unavailable");
  }
}

/** What an installation that never encrypted anything reads as, whether or not its migrations ran. */
export const NOTHING_ENCRYPTED: EncryptionDiagnosis = Object.freeze({
  damagedDomains: Object.freeze([]),
  dataKeys: 0,
  destroyedKeys: 0,
  destructions: Object.freeze({ held: 0, overdue: 0, pending: 0 }),
  domainKeys: 0,
  ledger: Object.freeze({ state: "none" as const }),
  root: Object.freeze({ state: "none" as const }),
  setup: NO_ENCRYPTION_SETUP,
});

/**
 * Every key, opened as the service would open it, and no value of anyone's: the wrap tells a changed
 * or damaged key, and a domain key's check value a wrong one (ADR 0081 §3). `keys` lists each key after
 * the one that wraps it.
 */
async function damagedDomains(
  keys: readonly StoredKey[],
  root: StoredRootKey,
  provider: EncryptionKeyProvider,
): Promise<readonly string[]> {
  const damaged = new Set<string>();
  const opened = new Map<string, Awaited<ReturnType<typeof openStoredDomainKey>>>();
  for (const key of keys) {
    try {
      if (key.purpose === "domain") {
        opened.set(key.id, await openStoredDomainKey(key, root, provider));
        continue;
      }
      const parent = opened.get(key.wrappedBy);
      if (parent === undefined) throw new TypeError("The key that wraps it does not open.");
      const bytes = unwrapKey(parent, key.wrappedKey, wrappingAad(key));
      // Besides the domain keys, only these wrap others.
      if (key.purpose === "subject") opened.set(key.id, encryptionKey(bytes));
      bytes.fill(0);
    } catch {
      damaged.add(`${key.owner}:${key.domain}`);
    }
  }
  return Object.freeze([...damaged]);
}

async function diagnoseLedger(
  db: EncryptionQueryable,
  file: LedgerFile | undefined,
  provider: EncryptionKeyProvider | undefined,
  root: RootKeyFinding,
  keys: readonly StoredKey[],
): Promise<LedgerDiagnosis> {
  if (root.state === "none") return Object.freeze({ state: "none" });
  if (file === undefined || provider === undefined) {
    return Object.freeze({ code: undefined, state: "unreadable" });
  }
  if (root.state === "unusable") return Object.freeze({ state: "unchecked" });
  let reading: LedgerReading;
  try {
    reading = await readLedger(db, file, await openLedgerSeals(db, provider));
  } catch (error) {
    if (!(error instanceof EncryptionProviderError)) throw error;
    return Object.freeze({ code: error.code, state: "unreadable" });
  }
  const { audit, database, finding, primary } = reading;
  const head = ledgerHead(finding.chain);
  if (finding.problem !== undefined) {
    return Object.freeze({
      file: primary.state,
      head,
      missingThrough: finding.missingThrough?.seq,
      state: finding.problem,
    });
  }
  const destroyed = new Set(
    finding.chain.flatMap((entry) => (entry.kind === "key" ? [entry.keyId] : [])),
  );
  const holdsAll = (copy: LedgerCopy) =>
    copy.state === "verified" && copy.entries.length === finding.chain.length;
  return Object.freeze({
    copyAltered: database.state === "altered",
    copiesMatch: holdsAll(primary) && holdsAll(database),
    destroyedKeys: destroyed.size,
    head,
    state: "verified",
    toDestroyAgain: keys.filter((key) => destroyed.has(key.id)).length,
    unsealedRecords: audit.unsealed,
  });
}

/** Reads the whole state of platform encryption, and changes nothing. */
export async function diagnoseEncryption(
  db: EncryptionQueryable,
  provider: EncryptionKeyProvider | undefined,
  ledger: LedgerFile | undefined,
): Promise<EncryptionDiagnosis> {
  const setup = await readEncryptionSetup(db);
  const root = (await readRootKeys(db)).at(-1);
  const keys = await readStoredKeys(db);
  const finding = await findRoot(root, provider);
  const domainKeys = keys.filter((key) => key.purpose === "domain").length;
  return Object.freeze({
    damagedDomains:
      finding.state === "held" && root !== undefined && provider !== undefined
        ? await damagedDomains(keys, root, provider)
        : Object.freeze([]),
    dataKeys: keys.length - domainKeys,
    destroyedKeys: await countDestroyedKeys(db),
    destructions: await countDestructions(db),
    domainKeys,
    ledger: await diagnoseLedger(db, ledger, provider, finding, keys),
    root: finding,
    setup,
  });
}
