import type { EncryptionSetup } from "./activation.js";
import { encryptionKey } from "./cipher.js";
import type { EncryptionUnavailableReason } from "./errors.js";
import { keyCheckVerifies, unwrapKey, wrappingAad } from "./key-wrapping.js";
import { type EncryptionKeyProvider, EncryptionProviderError } from "./provider.js";
import {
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

export interface EncryptionDiagnosis {
  readonly setup: EncryptionSetup;
  readonly root: RootKeyFinding;
  readonly domainKeys: number;
  readonly dataKeys: number;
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
    const held = (await provider.describe()).find((entry) => entry.version === version);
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

/**
 * Every domain and data key, opened as the service would open it, and no value of anyone's: the wrap
 * tells a changed or damaged key, and a domain key's check value a wrong one (ADR 0081 §3).
 */
async function damagedDomains(
  keys: readonly StoredKey[],
  root: StoredRootKey,
  provider: EncryptionKeyProvider,
): Promise<readonly string[]> {
  const damaged = new Set<string>();
  const opened = new Map<string, ReturnType<typeof encryptionKey>>();
  for (const key of keys) {
    const name = `${key.owner}:${key.domain}`;
    try {
      if (key.purpose === "domain") {
        if (key.wrappedBy !== root.id) throw new TypeError("Wrapped by another root key.");
        const bytes = await provider.unwrap(root.version, key.wrappedKey, wrappingAad(key));
        const domainKey = encryptionKey(bytes);
        bytes.fill(0);
        if (key.checkValue === undefined || !keyCheckVerifies(domainKey, key.id, key.checkValue)) {
          throw new TypeError("The key-check value does not verify.");
        }
        opened.set(key.id, domainKey);
      } else {
        const parent = opened.get(key.wrappedBy);
        if (parent === undefined) throw new TypeError("Its domain key does not open.");
        unwrapKey(parent, key.wrappedKey, wrappingAad(key)).fill(0);
      }
    } catch {
      damaged.add(name);
    }
  }
  return Object.freeze([...damaged]);
}

/** Reads the whole state of platform encryption, and changes nothing. */
export async function diagnoseEncryption(
  db: EncryptionQueryable,
  provider: EncryptionKeyProvider | undefined,
): Promise<EncryptionDiagnosis> {
  const setup = await readEncryptionSetup(db);
  const root = (await readRootKeys(db)).at(-1);
  const keys = await readStoredKeys(db);
  const finding = await findRoot(root, provider);
  return Object.freeze({
    damagedDomains:
      finding.state === "held" && root !== undefined && provider !== undefined
        ? await damagedDomains(keys, root, provider)
        : Object.freeze([]),
    dataKeys: keys.filter((key) => key.purpose === "data").length,
    domainKeys: keys.filter((key) => key.purpose === "domain").length,
    root: finding,
    setup,
  });
}
