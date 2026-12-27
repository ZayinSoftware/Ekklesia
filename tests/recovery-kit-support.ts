import { createHash, createHmac, hkdfSync } from "node:crypto";

/**
 * The recovery kit (ADR 0135 §7) computed independently of the installer, with Node's own HKDF and
 * HMAC: what a page or another tool would have to compute to read one.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const SALT = "ekklesia-recovery-kit-v1";

export function base32(bytes: Uint8Array): string {
  let bits = "";
  for (const byte of bytes) {
    bits += byte.toString(2).padStart(8, "0");
  }
  return (bits.match(/.{5}/gu) ?? []).map((five) => ALPHABET[Number.parseInt(five, 2)]).join("");
}

/** Multiplication in GF(32), by x^5 + x^2 + 1. */
function multiply(left: number, right: number): number {
  let product = 0;
  for (let bit = 4; bit >= 0; bit -= 1) {
    product <<= 1;
    if (product & 32) {
      product ^= 37;
    }
    if ((right >> bit) & 1) {
      product ^= left;
    }
  }
  return product;
}

/** A group's fourth character: 8a + 4b + 2c + its place, 0 to 7. */
export function groupCheck(three: string, place: number): string {
  const [a = 0, b = 0, c = 0] = Array.from(three, (character) => ALPHABET.indexOf(character));
  return ALPHABET[multiply(8, a) ^ multiply(4, b) ^ multiply(2, c) ^ place] ?? "";
}

/** A kit's code from its 24 random characters. */
export function kitCode(random: string): string {
  return (random.match(/.{3}/gu) ?? [])
    .map((three, place) => `${three}${groupCheck(three, place)}`)
    .join("");
}

export const kitGrouped = (code: string) => code.replace(/(.{4})(?!$)/gu, "$1-");
export const kitGroups = (code: string): string[] => code.match(/.{4}/gu) ?? [];

function derive(code: string, label: string, length: number): Buffer {
  return Buffer.from(hkdfSync("sha256", code, SALT, label, length));
}

/** R, R′, K and the keys repository's REST password, as a kit's code gives them. */
export function kitKeys(code: string) {
  const key = (label: string) => base32(derive(code, label, 25));
  return {
    data: key("data"),
    anchors: key("anchors"),
    keys: key("keys"),
    rest: key("keys-rest"),
  };
}

export interface KitRecord {
  kit: number;
  made: string;
  installation: string;
  computer: string;
  data: string;
  anchors: string;
  keys: string;
  /** The keys repository's directory beside the kits' records: `ekklesia`, or a later kit's own. */
  keysPlace?: string;
  signingKey: string;
}

/** The kit's record on the backup share. */
export function kitRecord(code: string, record: KitRecord): string {
  const body = [
    "ekklesia-recovery-kit-record-v1",
    `kit=${record.kit}`,
    `made=${record.made}`,
    `installation=${record.installation}`,
    `computer=${record.computer}`,
    `data=${record.data}`,
    `anchors=${record.anchors}`,
    `keys=${record.keys}`,
    `keys-place=${record.keysPlace ?? "ekklesia"}`,
    `signing-key=${record.signingKey}`,
    "",
  ].join("\n");
  const mac = createHmac("sha256", derive(code, "record", 32))
    .update(body)
    .digest("hex");
  return `${body}mac=${mac}\n`;
}

/** The check code the installation keeps while an enrollment is unfinished. */
export function recoveryCheck(value: string): string {
  const digest = createHash("sha256").update(`ekklesia recovery check ${value}`).digest();
  return base32(digest.subarray(0, 5)).slice(0, 6);
}
