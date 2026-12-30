import type { KeyObject } from "node:crypto";
import { encryptionKey } from "./cipher.js";
import { EncryptionError } from "./errors.js";
import { keyCheckVerifies, wrappingAad } from "./key-wrapping.js";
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
