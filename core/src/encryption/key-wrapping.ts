import type { KeyObject } from "node:crypto";
import { boundData, openBytes, sealBytes, strictBase64url } from "./cipher.js";
import { EncryptionError } from "./errors.js";

/**
 * Keys stored in PostgreSQL are always wrapped: encrypted by the key above them (ADR 0081 §2 and
 * §3), as `ekw1.<nonce>.<ciphertext+tag>`. The AAD binds a wrapped key to its own row: its id, its
 * purpose, its domain, its version, and the key that wraps it. Copied to another row, it does not
 * unwrap.
 */
const WRAPPED_KEY_PREFIX = "ekw1";

/** What a key is for (ADR 0081 §3: purposes never mix). */
export type StoredKeyPurpose = "domain" | "data";

export interface StoredKeyIdentity {
  readonly id: string;
  readonly purpose: StoredKeyPurpose;
  readonly owner: string;
  readonly domain: string;
  readonly dataClass: string;
  readonly version: number;
  readonly wrappedBy: string;
}

export function wrappingAad(key: StoredKeyIdentity): Buffer {
  return boundData("ekklesia:key-wrap:v1", [
    key.id,
    key.purpose,
    key.owner,
    key.domain,
    key.dataClass,
    String(key.version),
    key.wrappedBy,
  ]);
}

export function wrapKey(wrappingKey: KeyObject, key: Uint8Array, aad: Uint8Array): string {
  const { nonce, sealed } = sealBytes(wrappingKey, key, aad);
  return `${WRAPPED_KEY_PREFIX}.${nonce.toString("base64url")}.${sealed.toString("base64url")}`;
}

/** The key, or `INTEGRITY_FAILURE` when the row was changed or the wrapping key is another. */
export function unwrapKey(wrappingKey: KeyObject, wrapped: string, aad: Uint8Array): Buffer {
  const [prefix, nonceText, sealedText, ...rest] = wrapped.split(".");
  if (prefix !== WRAPPED_KEY_PREFIX || rest.length > 0) {
    throw new EncryptionError("INTEGRITY_FAILURE");
  }
  const nonce = strictBase64url(nonceText ?? "");
  const sealed = strictBase64url(sealedText ?? "");
  if (nonce === undefined || sealed === undefined) {
    throw new EncryptionError("INTEGRITY_FAILURE");
  }
  return openBytes(wrappingKey, { nonce, sealed }, aad);
}

/**
 * A domain key's check value (ADR 0081 §3): a fixed text encrypted under it. It lets Core and Doctor
 * tell a wrong or damaged key from a good one without decrypting anyone's data.
 */
const KEY_CHECK_TEXT = "ekklesia key check";

function keyCheckAad(keyId: string): Buffer {
  return boundData("ekklesia:key-check:v1", [keyId]);
}

export function createKeyCheck(key: KeyObject, keyId: string): string {
  return wrapKey(key, Buffer.from(KEY_CHECK_TEXT, "utf8"), keyCheckAad(keyId));
}

export function keyCheckVerifies(key: KeyObject, keyId: string, check: string): boolean {
  try {
    return unwrapKey(key, check, keyCheckAad(keyId)).toString("utf8") === KEY_CHECK_TEXT;
  } catch {
    return false;
  }
}
