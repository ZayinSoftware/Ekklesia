import { createHash, createHmac, type KeyObject } from "node:crypto";
import { boundData } from "./cipher.js";
import { EncryptionError } from "./errors.js";

/**
 * Lookup tokens (ADR 0081 §5): what an owner stores beside an encrypted value to find it again by
 * equality, without storing the value: `ekt1.<keyRef>.<HMAC-SHA-256, base64url>`.
 *
 * Each field has a lookup key of its own, which encrypts nothing. A token is bound to its owner and
 * field as well, so the same value gives different tokens in two fields.
 *
 * **What a token gives away.** Two rows with the same token have the same value, and whoever holds the
 * key can test a guess. So a token is deleted with its row, and never kept once its subject is.
 */
export const LOOKUP_TOKEN_PREFIX = "ekt1.";
/** The longest value a token is made of, in UTF-16 units. Longer text is never looked up whole. */
export const LOOKUP_VALUE_MAX_LENGTH = 1_000;

/**
 * The one spelling a value is compared in: Unicode NFKC, lower case, and no white space around it.
 * What else counts as the same (the spaces in a phone number, say) is its owner's to decide first.
 */
export function normalizeLookupValue(value: unknown): string {
  if (typeof value !== "string" || !value.isWellFormed()) {
    throw new EncryptionError("ENCRYPTION_INPUT_INVALID");
  }
  const normalized = value.normalize("NFKC").toLowerCase().normalize("NFKC").trim();
  if (normalized.length === 0 || normalized.length > LOOKUP_VALUE_MAX_LENGTH) {
    throw new EncryptionError("ENCRYPTION_INPUT_INVALID");
  }
  return normalized;
}

/**
 * What a token for something with several parts, or for an exact id, is made of. A lookup compares in
 * one normalized spelling, in which two ids that differ only in case would be one, so the token is made
 * of a digest instead, with every part in its own place. `label` names the use.
 */
export function exactLookupValue(label: string, parts: readonly string[]): string {
  return createHash("sha256").update(boundData(label, parts)).digest("hex");
}

export function lookupToken(
  key: KeyObject,
  keyRef: string,
  place: { readonly owner: string; readonly field: string },
  normalized: string,
): string {
  const mac = createHmac("sha256", key)
    .update(boundData("ekklesia:lookup-token:v1", [place.owner, place.field, keyRef, normalized]))
    .digest("base64url");
  return `${LOOKUP_TOKEN_PREFIX}${keyRef}.${mac}`;
}
