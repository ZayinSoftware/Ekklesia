import { encryptionKey } from "./cipher.js";
import { DESTRUCTION_DOMAIN, LEDGER_FIELD } from "./destruction-seal.js";
import { openStoredDomainKey } from "./domain-key.js";
import { isEncryptionError } from "./errors.js";
import { unwrapKey, wrappingAad } from "./key-wrapping.js";
import { type LedgerSeals, ledgerSeals } from "./ledger-format.js";
import type { EncryptionKeyProvider } from "./provider.js";
import { type EncryptionQueryable, readKey, readLookupKey, readRootKeys } from "./store.js";

/**
 * The ledger's seals (ADR 0168 §1) for whoever only looks at it: Doctor, and `pnpm encryption:ledger --
 * show`. It makes no key. A key that is missing or does not open gives seals that verify nothing; a root
 * key that cannot be used throws the provider's own error.
 */
export async function openLedgerSeals(
  db: EncryptionQueryable,
  provider: EncryptionKeyProvider,
): Promise<LedgerSeals> {
  const root = (await readRootKeys(db)).at(-1);
  const stored = await readLookupKey(db, DESTRUCTION_DOMAIN, LEDGER_FIELD);
  const above = stored === undefined ? undefined : await readKey(db, stored.wrappedBy);
  if (root === undefined || stored === undefined || above === undefined)
    return ledgerSeals(undefined);
  if (above.state === "destroyed") return ledgerSeals(undefined);
  try {
    const wrapping = await openStoredDomainKey(above, root, provider);
    const bytes = unwrapKey(wrapping, stored.wrappedKey, wrappingAad(stored));
    try {
      return ledgerSeals(encryptionKey(bytes));
    } finally {
      bytes.fill(0);
    }
  } catch (error) {
    if (!isEncryptionError(error, "INTEGRITY_FAILURE")) throw error;
    return ledgerSeals(undefined);
  }
}
