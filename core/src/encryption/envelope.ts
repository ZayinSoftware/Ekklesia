import type { KeyObject } from "node:crypto";
import {
  boundData,
  ENCRYPTION_NONCE_BYTES,
  ENCRYPTION_TAG_BYTES,
  openBytes,
  type SealedBytes,
  sealBytes,
  strictBase64url,
} from "./cipher.js";
import { EncryptionError } from "./errors.js";

/**
 * The stored form of an encrypted value (ADR 0081 §2): `ekx1.<keyRef>.<nonce>.<ciphertext+tag>`, in
 * a `text` column. `keyRef` is the id of the data key in `ekklesia_core_key`; the nonce and the
 * ciphertext are base64url. The prefix lets tools recognize ciphertext without decrypting it.
 */
export const ENVELOPE_PREFIX = "ekx1.";

const keyRefPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Where a value belongs. Logical ids the owner declares, never a table's or column's name, so a
 * renamed column still decrypts (ADR 0081 §7). */
export interface EnvelopePlace {
  /** `core`, or `module:<id>`. */
  readonly owner: string;
  readonly field: string;
  readonly recordId: string;
}

export interface ParsedEnvelope extends SealedBytes {
  readonly keyRef: string;
}

/** Whether a stored value claims to be an envelope. It may still be damaged. */
export function isEnvelope(value: string): boolean {
  return value.startsWith(ENVELOPE_PREFIX);
}

/**
 * Reads an envelope's parts. A value without the prefix is `ENCRYPTION_NOT_AN_ENVELOPE`; one with
 * the prefix that does not parse was damaged, and is `INTEGRITY_FAILURE`.
 */
export function parseEnvelope(value: string): ParsedEnvelope {
  if (typeof value !== "string" || !isEnvelope(value)) {
    throw new EncryptionError("ENCRYPTION_NOT_AN_ENVELOPE");
  }
  const parts = value.slice(ENVELOPE_PREFIX.length).split(".");
  const [keyRef, nonceText, sealedText] = parts;
  if (
    parts.length !== 3 ||
    keyRef === undefined ||
    nonceText === undefined ||
    sealedText === undefined ||
    !keyRefPattern.test(keyRef)
  ) {
    throw new EncryptionError("INTEGRITY_FAILURE");
  }
  const nonce = strictBase64url(nonceText);
  const sealed = strictBase64url(sealedText);
  if (
    nonce === undefined ||
    sealed === undefined ||
    nonce.length !== ENCRYPTION_NONCE_BYTES ||
    sealed.length < ENCRYPTION_TAG_BYTES
  ) {
    throw new EncryptionError("INTEGRITY_FAILURE");
  }
  return { keyRef, nonce, sealed };
}

/** The envelope's AAD: its version, owner, field, record, and key reference (ADR 0081 §2). */
function envelopeAad(place: EnvelopePlace, keyRef: string): Buffer {
  return boundData("ekklesia:envelope:v1", [place.owner, place.field, place.recordId, keyRef]);
}

/** Encrypts `value` for one place, under the data key `keyRef` names. */
export function sealEnvelope(
  key: KeyObject,
  keyRef: string,
  place: EnvelopePlace,
  value: string,
): string {
  const plaintext = Buffer.from(value, "utf8");
  try {
    const { nonce, sealed } = sealBytes(key, plaintext, envelopeAad(place, keyRef));
    return `${ENVELOPE_PREFIX}${keyRef}.${nonce.toString("base64url")}.${sealed.toString("base64url")}`;
  } finally {
    plaintext.fill(0);
  }
}

/** Decrypts an envelope for the place it is read from, or `INTEGRITY_FAILURE`: a changed envelope,
 * and one copied from another record, field, or owner, fail alike. */
export function openEnvelope(
  key: KeyObject,
  envelope: ParsedEnvelope,
  place: EnvelopePlace,
): string {
  const plaintext = openBytes(key, envelope, envelopeAad(place, envelope.keyRef));
  try {
    return plaintext.toString("utf8");
  } finally {
    plaintext.fill(0);
  }
}
