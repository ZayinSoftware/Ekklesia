import {
  createCipheriv,
  createDecipheriv,
  createSecretKey,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { EncryptionError } from "./errors.js";

/**
 * AES-256-GCM as ADR 0081 §2 uses it, and nothing else in Core calls a cipher for stored data.
 *
 * - Every key is 256 random bits, made for one purpose.
 * - Every encryption, of a value or of a key, takes a fresh random 96-bit nonce from the operating
 *   system's generator. A nonce is never a counter and never derived.
 * - Every ciphertext is bound to its place by additional authenticated data (AAD). The AAD is built
 *   by `boundData`, which length-prefixes each part, so no two different lists of parts can encode to
 *   the same bytes, and starts with a label naming its use, so a ciphertext made for one use never
 *   opens as another.
 * - A tag that does not verify is always `INTEGRITY_FAILURE`. Nothing partial is ever returned.
 */
export const ENCRYPTION_ALGORITHM = "aes-256-gcm";
/** What a lookup key is for: tokens to compare, never encryption (ADR 0081 §5). */
export const LOOKUP_ALGORITHM = "hmac-sha-256";
export const ENCRYPTION_KEY_BYTES = 32;
export const ENCRYPTION_NONCE_BYTES = 12;
export const ENCRYPTION_TAG_BYTES = 16;

export interface SealedBytes {
  readonly nonce: Buffer;
  /** The ciphertext, then its 16-byte tag. */
  readonly sealed: Buffer;
}

/** The AAD for one use: a label, then the parts that place the ciphertext. */
export function boundData(label: string, parts: readonly string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const part of [label, ...parts]) {
    const bytes = Buffer.from(part, "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    chunks.push(length, bytes);
  }
  return Buffer.concat(chunks);
}

/** 32 new random bytes. The caller fills them with zeros once it holds a key object or has wrapped
 * them. JavaScript cannot promise no other copy exists (ADR 0081 §4). */
export function generateKeyBytes(): Buffer {
  return randomBytes(ENCRYPTION_KEY_BYTES);
}

/** A key held as a `KeyObject`, which no log or JSON prints. Copies `bytes`. */
export function encryptionKey(bytes: Uint8Array): KeyObject {
  if (bytes.byteLength !== ENCRYPTION_KEY_BYTES) {
    throw new EncryptionError("INTEGRITY_FAILURE");
  }
  return createSecretKey(bytes);
}

export function sealBytes(key: KeyObject, plaintext: Uint8Array, aad: Uint8Array): SealedBytes {
  const nonce = randomBytes(ENCRYPTION_NONCE_BYTES);
  const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, nonce, {
    authTagLength: ENCRYPTION_TAG_BYTES,
  });
  cipher.setAAD(aad);
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  return { nonce, sealed };
}

/** The plaintext, or `INTEGRITY_FAILURE`. */
export function openBytes(key: KeyObject, value: SealedBytes, aad: Uint8Array): Buffer {
  const { nonce, sealed } = value;
  if (nonce.length !== ENCRYPTION_NONCE_BYTES || sealed.length < ENCRYPTION_TAG_BYTES) {
    throw new EncryptionError("INTEGRITY_FAILURE");
  }
  const end = sealed.length - ENCRYPTION_TAG_BYTES;
  try {
    const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, nonce, {
      authTagLength: ENCRYPTION_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(end));
    const opened = decipher.update(sealed.subarray(0, end));
    // `final` verifies the tag, and throws when it does not match: `opened` is then dropped.
    return Buffer.concat([opened, decipher.final()]);
  } catch {
    throw new EncryptionError("INTEGRITY_FAILURE");
  }
}

/** Base64url without padding, or `undefined` for anything Node would decode leniently: another
 * alphabet, padding, white space, or stray trailing bits. One value has one spelling. */
export function strictBase64url(text: string): Buffer | undefined {
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : undefined;
}
