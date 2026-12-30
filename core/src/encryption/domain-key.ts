import { type KeyObject, randomUUID } from "node:crypto";
import { encryptionKey, generateKeyBytes } from "./cipher.js";
import type { EncryptionDomain } from "./domains.js";
import { EncryptionError } from "./errors.js";
import {
  createKeyCheck,
  keyCheckVerifies,
  type StoredKeyIdentity,
  type StoredKeyPurpose,
  type UsableKey,
  wrapKey,
  wrappingAad,
} from "./key-wrapping.js";
import type { EncryptionKeyProvider } from "./provider.js";
import type { StoredKey, StoredRootKey } from "./store.js";

/**
 * A stored domain key, unwrapped by the root key and proven by its check value (ADR 0081 §3), which
 * needs nobody's data. `INTEGRITY_FAILURE` when the row was changed or damaged, or another root key
 * wraps it; the provider's own error when the root key itself cannot be used.
 */
export async function openStoredDomainKey(
  stored: StoredKey,
  root: StoredRootKey,
  provider: EncryptionKeyProvider,
): Promise<KeyObject> {
  if (stored.wrappedBy !== root.id) throw new EncryptionError("INTEGRITY_FAILURE");
  const bytes = await provider.unwrap(root.version, stored.wrappedKey, wrappingAad(stored));
  try {
    const key = encryptionKey(bytes);
    if (stored.checkValue === undefined || !keyCheckVerifies(key, stored.id, stored.checkValue)) {
      throw new EncryptionError("INTEGRITY_FAILURE");
    }
    return key;
  } finally {
    bytes.fill(0);
  }
}

/** The identity of a key about to be made in `domain`. */
export function newKeyIdentity(
  domain: EncryptionDomain,
  purpose: StoredKeyPurpose,
  version: number,
  wrappedBy: string,
  belongsTo: Partial<
    Pick<StoredKeyIdentity, "fieldId" | "recordId" | "subjectId" | "subjectType">
  > = {},
): StoredKeyIdentity & Pick<StoredKey, "dataClass"> {
  return {
    dataClass: domain.dataClass,
    domain: domain.id,
    fieldId: belongsTo.fieldId,
    id: randomUUID(),
    owner: domain.owner,
    purpose,
    recordId: belongsTo.recordId,
    subjectId: belongsTo.subjectId,
    subjectType: belongsTo.subjectType,
    version,
    wrappedBy,
  };
}

/** A new domain key, wrapped by the root key the database names as active. Nothing is stored here. */
export async function makeDomainKey(
  domain: EncryptionDomain,
  version: number,
  root: StoredRootKey,
  provider: EncryptionKeyProvider,
): Promise<StoredKey> {
  const identity = newKeyIdentity(domain, "domain", version, root.id);
  const bytes = generateKeyBytes();
  try {
    return {
      ...identity,
      checkValue: createKeyCheck(encryptionKey(bytes), identity.id),
      state: "active",
      wrappedKey: await provider.wrap(root.version, bytes, wrappingAad(identity)),
    };
  } finally {
    bytes.fill(0);
  }
}

/** A new lookup key for one field, wrapped by its domain's key. Nothing is stored here. */
export function makeLookupKey(
  domain: EncryptionDomain,
  field: string,
  domainKey: UsableKey,
): StoredKey {
  const identity = newKeyIdentity(domain, "lookup", 1, domainKey.id, { fieldId: field });
  const bytes = generateKeyBytes();
  try {
    return {
      ...identity,
      checkValue: undefined,
      state: "active",
      wrappedKey: wrapKey(domainKey.key, bytes, wrappingAad(identity)),
    };
  } finally {
    bytes.fill(0);
  }
}
