import type { DestructionRequest } from "./destruction.js";
import { coreEncryptionDomain, type EncryptionDomain } from "./domains.js";
import { openEnvelope, parseEnvelope, sealEnvelope } from "./envelope.js";
import type { UsableKey } from "./key-wrapping.js";
import type { DestructionTarget } from "./ledger-store.js";
import { exactLookupValue, lookupToken } from "./lookup.js";

/**
 * How a deletion's request waits: sealed, whoever and whatever it is about. Its row shows that
 * something waits, since when, and whether a legal hold keeps it, and nothing of whose it is or which
 * kind of record. A hold can keep it for years, in every backup, and in a small church one deletion
 * standing in one row would join what the encrypted rows keep apart.
 *
 * Its token is what a new key for the same thing is refused by. It is made with a key used for nothing
 * else, so it is the same as no token in any other table.
 */
export const DESTRUCTION_DOMAIN = coreEncryptionDomain("encryption.destructions", "sensitive");
export const DESTRUCTION_FIELD = "target";
/** The field whose lookup key seals the ledger's entries (ADR 0168 §1). A lookup key only makes HMACs, is
 * wrapped again with its domain, and is never replaced or destroyed, so an old entry always verifies.
 * It is made with the first root key: every backup that holds an encrypted value holds it too. */
export const LEDGER_FIELD = "ledger";

const place = (id: string) => ({
  field: DESTRUCTION_FIELD,
  owner: DESTRUCTION_DOMAIN.owner,
  recordId: id,
});

export function destructionToken(
  key: UsableKey,
  { dataClass, id, owner }: EncryptionDomain,
  target: DestructionTarget,
): string {
  const whose =
    target.kind === "subject" ? [target.subject.type, target.subject.id] : [target.recordId];
  const value = exactLookupValue("ekklesia:key-destruction:v1", [
    owner,
    id,
    dataClass,
    target.kind,
    ...whose,
  ]);
  return lookupToken(key.key, key.id, place(""), value);
}

export function sealDestruction(key: UsableKey, id: string, request: DestructionRequest): string {
  const { deletionId, domain, target } = request;
  return sealEnvelope(key.key, key.id, place(id), JSON.stringify({ deletionId, domain, target }));
}

export function openDestruction(key: UsableKey, id: string, sealed: string): DestructionRequest {
  // Only `sealDestruction` writes this, and only for this row: anything else does not open.
  return JSON.parse(openEnvelope(key.key, parseEnvelope(sealed), place(id))) as DestructionRequest;
}
