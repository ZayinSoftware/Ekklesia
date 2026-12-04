/**
 * Account identifiers, and how one travels in a URL (ADR 0100, steps 273b and 273c).
 *
 * **One file, two packages.** `@ekklesia/contracts` and `@ekklesia/module-ui-sdk` each hold this file
 * byte for byte (`src/account-identifier-transport.ts`), so that the server and the browser apply one
 * rule. A repository test fails when the copies differ. It imports nothing, and uses only what every
 * browser and Node provide (`TextEncoder`, a fatal `TextDecoder`): no `Buffer`, no `atob`, and no
 * `String.prototype.isWellFormed`, which older display browsers lack.
 *
 * **The identifier** (273b): a string, well-formed (no lone surrogate), free of U+0000, of 1 to 128
 * code points, used exactly as given.
 *
 * **Its URL form** (273c). An identifier is never changed to travel; only its representation differs:
 * - **plain** identifiers (`^[A-Za-z0-9_-]{1,128}$`, which every generated one is) travel as
 *   themselves, in today's URLs;
 * - **every other** identifier travels as its UTF-8 bytes in canonical, unpadded base64url, in a
 *   separate encoded namespace of its own (`/api/v1/encoded-accounts/<encoded>`,
 *   `?encodedUserId=<encoded>`). For example `.` is `Lg`, `..` is `Li4`, `a/b` is `YS9i`, U+00A0
 *   then `a` is `wqBh`, U+FEFF then `a` is `77u_YQ`, and the literal identifier `:Lg` is `Okxn`.
 *
 * The position says which form a value is in, never its text, and no lookup decides it, so a
 * reference means the same whichever Accounts exist. Every identifier has exactly one URL form: a
 * plain identifier is refused in the encoded namespace. The encoded form is a representation only:
 * never stored, recorded, shown as the identifier, or treated as an alias.
 */

/** The most code points an Account identifier may hold (ADR 0100 decision 1). */
export const EKKLESIA_USER_ID_MAX_CODE_POINTS = 128;

/** A plain identifier: one that travels in a URL as itself (ADR 0100 decision 4). */
export const EKKLESIA_USER_ID_PLAIN_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** The longest encoded form: 512 bytes (128 code points of 4 bytes) in unpadded base64url. */
export const ENCODED_EKKLESIA_USER_ID_MAX_LENGTH = 683;

/** The most bytes an encoded form may carry. */
export const ENCODED_EKKLESIA_USER_ID_MAX_BYTES = 512;

/**
 * Whether `value` is an Account identifier by the contract's rule, as a plain boolean guard. Checked
 * code unit by code unit, so that it needs nothing newer than ES2015 from the runtime.
 */
export function isEkklesiaUserIdString(value: unknown): value is string {
  // 128 code points are at most 256 UTF-16 units, so a longer string is refused before it is read.
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    return false;
  }
  let codePoints = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit === 0) {
      return false;
    }
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) {
        return false;
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
    codePoints += 1;
  }
  return codePoints <= EKKLESIA_USER_ID_MAX_CODE_POINTS;
}

/** Whether `value` is a plain identifier, which travels in a URL as itself. Every plain value is
 * also an identifier. */
export function isPlainEkklesiaUserId(value: unknown): value is string {
  return typeof value === "string" && EKKLESIA_USER_ID_PLAIN_PATTERN.test(value);
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Each base64url character's 6-bit value, or -1 for any other character. */
const VALUES: readonly number[] = (() => {
  const values: number[] = new Array(128).fill(-1);
  for (let index = 0; index < ALPHABET.length; index += 1) {
    values[ALPHABET.charCodeAt(index)] = index;
  }
  return values;
})();

// Typed from the constructors: a Node program without the DOM library declares them as values only.
let utf8Encoder: InstanceType<typeof TextEncoder> | undefined;
let utf8Decoder: InstanceType<typeof TextDecoder> | undefined;

/** Created on first use, never at import: this file is in every module and display bundle. */
function encoder(): InstanceType<typeof TextEncoder> {
  utf8Encoder ??= new TextEncoder();
  return utf8Encoder;
}

/** Fatal, so an invalid byte is refused rather than replaced; `ignoreBOM`, so a leading U+FEFF is
 * kept rather than dropped (which would turn U+FEFF then `a` into `a`, another Account). */
function decoder(): InstanceType<typeof TextDecoder> {
  utf8Decoder ??= new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return utf8Decoder;
}

function base64url(bytes: Uint8Array): string {
  let text = "";
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const triple =
      ((bytes[index] ?? 0) << 16) | ((bytes[index + 1] ?? 0) << 8) | (bytes[index + 2] ?? 0);
    text +=
      ALPHABET.charAt((triple >> 18) & 63) +
      ALPHABET.charAt((triple >> 12) & 63) +
      ALPHABET.charAt((triple >> 6) & 63) +
      ALPHABET.charAt(triple & 63);
  }
  const left = bytes.length - index;
  if (left === 1) {
    const one = bytes[index] ?? 0;
    text += ALPHABET.charAt(one >> 2) + ALPHABET.charAt((one & 3) << 4);
  } else if (left === 2) {
    const pair = ((bytes[index] ?? 0) << 8) | (bytes[index + 1] ?? 0);
    text +=
      ALPHABET.charAt(pair >> 10) +
      ALPHABET.charAt((pair >> 4) & 63) +
      ALPHABET.charAt((pair & 15) << 2);
  }
  return text;
}

/**
 * The encoded form of an identifier that isn't plain. Validated first: `TextEncoder` would silently
 * turn a lone surrogate into U+FFFD, so it never sees one. A plain identifier has no encoded form
 * (it travels as itself), so it is refused too, as is anything that isn't an identifier.
 */
export function encodeEkklesiaUserId(value: string): string {
  if (!isEkklesiaUserIdString(value) || isPlainEkklesiaUserId(value)) {
    throw new TypeError("Only an Account identifier that isn't plain has an encoded form.");
  }
  return base64url(encoder().encode(value));
}

/** Why an encoded value was refused, in the order the checks run. For tests and diagnostics; never
 * shown with the value. */
export type EncodedEkklesiaUserIdRefusal =
  | "length"
  | "padding"
  | "alphabet"
  | "form"
  | "noncanonical"
  | "bytes"
  | "utf-8"
  | "contract"
  | "plain";

/** The identifier an encoded value names, or why it names none. Bounded and strict: every check
 * runs before any database access, in this order, and the first failure decides. */
export function readEncodedEkklesiaUserId(
  encoded: unknown,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly refusal: EncodedEkklesiaUserIdRefusal } {
  const refuse = (refusal: EncodedEkklesiaUserIdRefusal) => ({ ok: false, refusal }) as const;
  // 1. A non-empty value, within the bound, before anything is decoded.
  if (
    typeof encoded !== "string" ||
    encoded.length === 0 ||
    encoded.length > ENCODED_EKKLESIA_USER_ID_MAX_LENGTH
  ) {
    return refuse("length");
  }
  // 2. No padding, and 3. only the base64url alphabet (never the standard one's `+` and `/`).
  for (let index = 0; index < encoded.length; index += 1) {
    const unit = encoded.charCodeAt(index);
    if (unit === 0x3d) {
      return refuse("padding");
    }
    if (unit >= 128 || (VALUES[unit] ?? -1) < 0) {
      return refuse("alphabet");
    }
  }
  // 4. A length unpadded base64url can have: never one more than a multiple of 4.
  if (encoded.length % 4 === 1) {
    return refuse("form");
  }
  // 5. Canonical: the last character's unused low bits are zero, so no second spelling (`Lh` for
  // `Lg`) decodes to the same bytes.
  const tail = encoded.length % 4;
  const last = VALUES[encoded.charCodeAt(encoded.length - 1)] ?? 0;
  if ((tail === 2 && (last & 15) !== 0) || (tail === 3 && (last & 3) !== 0)) {
    return refuse("noncanonical");
  }
  const bytes = new Uint8Array(Math.floor((encoded.length * 6) / 8));
  // 6. At most 512 bytes. Implied by check 1 today (683 characters carry at most 512 bytes), and
  // kept so that the byte bound holds by itself, whatever the character bound becomes.
  if (bytes.length > ENCODED_EKKLESIA_USER_ID_MAX_BYTES) {
    return refuse("bytes");
  }
  let buffer = 0;
  let bits = 0;
  let written = 0;
  for (let index = 0; index < encoded.length; index += 1) {
    buffer = (buffer << 6) | (VALUES[encoded.charCodeAt(index)] ?? 0);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[written] = (buffer >> bits) & 255;
      written += 1;
    }
  }
  // 7. Strict UTF-8, keeping a leading U+FEFF.
  let value: string;
  try {
    value = decoder().decode(bytes);
  } catch {
    return refuse("utf-8");
  }
  // 8. The identifier contract, and 9. not plain, so that no identifier has two URL forms.
  if (!isEkklesiaUserIdString(value)) {
    return refuse("contract");
  }
  if (isPlainEkklesiaUserId(value)) {
    return refuse("plain");
  }
  return { ok: true, value };
}

/** The identifier an encoded value names, or `undefined`: never another value. */
export function decodeEkklesiaUserId(encoded: unknown): string | undefined {
  const read = readEncodedEkklesiaUserId(encoded);
  return read.ok ? read.value : undefined;
}

/** How an identifier travels in a URL. */
export interface EkklesiaUserIdReference {
  /** `plain` positions carry the identifier itself; `encoded` positions carry `value`. */
  readonly form: "plain" | "encoded";
  readonly value: string;
}

/** An identifier's one URL form: itself when plain, its encoded form otherwise. Throws for anything
 * that isn't an identifier. */
export function ekklesiaUserIdReference(value: string): EkklesiaUserIdReference {
  if (!isEkklesiaUserIdString(value)) {
    throw new TypeError("Only an Account identifier has a URL form.");
  }
  return isPlainEkklesiaUserId(value)
    ? Object.freeze({ form: "plain", value })
    : Object.freeze({ form: "encoded", value: encodeEkklesiaUserId(value) });
}
