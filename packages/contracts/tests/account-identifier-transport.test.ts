import { describe, expect, it } from "vitest";
import {
  ENCODED_EKKLESIA_USER_ID_MAX_LENGTH,
  type EncodedEkklesiaUserIdRefusal,
  isEkklesiaUserIdString,
  readEncodedEkklesiaUserId,
} from "../src/account-identifier-transport.js";
import {
  decodeEkklesiaUserId,
  EKKLESIA_USER_ID_MAX_CODE_POINTS,
  ekklesiaUserIdReference,
  encodeEkklesiaUserId,
  isEkklesiaUserId,
  isPlainEkklesiaUserId,
} from "../src/index.js";

/**
 * An Account identifier's URL form (ADR 0100 decision 4, step 273c): the identifier itself when
 * plain, canonical unpadded base64url of its UTF-8 bytes otherwise. Identifiers are built from code
 * points, so nothing here depends on how a file or a terminal shows them. Node's own base64url is
 * the oracle; the codec itself never uses it.
 */

const cp = (...points: number[]) => String.fromCodePoint(...points);
const unit = (code: number) => String.fromCharCode(code);
const ASTRAL = cp(0x1f464);
const oracle = (value: string) => Buffer.from(value, "utf8").toString("base64url");
const refusal = (encoded: unknown): EncodedEkklesiaUserIdRefusal | "accepted" => {
  const read = readEncodedEkklesiaUserId(encoded);
  return read.ok ? "accepted" : read.refusal;
};

/** A small, seeded generator: the same run every time. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Code points weighted toward the ones a URL, a proxy, or a transform would change. */
const POOLS: readonly (readonly number[])[] = [
  [0x61, 0x41, 0x5a, 0x7a, 0x30, 0x39, 0x5f, 0x2d],
  [0x2e, 0x2f, 0x5c, 0x25, 0x3a, 0x3f, 0x23, 0x2b, 0x20, 0x7e, 0x3d, 0x26, 0x40, 0x3b],
  [0x09, 0x0a, 0x0d, 0x85, 0xa0, 0x2028, 0x3000, 0xfeff],
  [0x01, 0x1b, 0x7f, 0x9f, 0x200b, 0x200e, 0x202e, 0x2066, 0xfffd],
  [0xe9, 0x65, 0x301, 0x130, 0x131, 0xdf, 0x1e9e],
  [0x1f464, 0x1f600, 0x10000, 0x10ffff, 0x1d400],
];

function identifier(next: () => number, length: number): string {
  let value = "";
  for (let index = 0; index < length; index += 1) {
    const pool = POOLS[Math.floor(next() * POOLS.length)] ?? POOLS[0];
    value += cp(pool?.[Math.floor(next() * (pool?.length ?? 1))] ?? 0x61);
  }
  return value;
}

const describeCodePoints = (value: string) =>
  [...value].map((c) => c.codePointAt(0)?.toString(16)).join(" ");

describe("an Account identifier's URL form (ADR 0100 decision 4)", () => {
  it("encodes the brief's examples exactly", () => {
    const examples: readonly (readonly [string, string])[] = [
      [".", "Lg"],
      ["..", "Li4"],
      ["a/b", "YS9i"],
      [`${cp(0xa0)}a`, "wqBh"],
      [`${cp(0xfeff)}a`, "77u_YQ"],
      [":Lg", "Okxn"],
    ];
    for (const [value, encoded] of examples) {
      expect(encodeEkklesiaUserId(value), describeCodePoints(value)).toBe(encoded);
      expect(decodeEkklesiaUserId(encoded)).toBe(value);
      expect(ekklesiaUserIdReference(value)).toEqual({ form: "encoded", value: encoded });
    }
  });

  it("keeps a plain identifier plain, distinct from the encoded value spelled the same", () => {
    expect(isPlainEkklesiaUserId("Lg")).toBe(true);
    expect(ekklesiaUserIdReference("Lg")).toEqual({ form: "plain", value: "Lg" });
    // In the encoded namespace, `Lg` is `.`, another Account entirely.
    expect(decodeEkklesiaUserId("Lg")).toBe(".");
    expect(() => encodeEkklesiaUserId("Lg")).toThrow(TypeError);
    for (const plain of ["a", "A", "0", "_", "-", "u_ada", "a".repeat(128), "x".repeat(32)]) {
      expect(isPlainEkklesiaUserId(plain), plain).toBe(true);
      expect(ekklesiaUserIdReference(plain)).toEqual({ form: "plain", value: plain });
      expect(() => encodeEkklesiaUserId(plain)).toThrow(TypeError);
    }
  });

  it("calls plain exactly the ASCII letters, digits, underscore and hyphen, 1 to 128 of them", () => {
    for (const notPlain of [
      "",
      "a".repeat(129),
      ".",
      "a.b",
      "a b",
      "a~b",
      "a+b",
      "a%41",
      `${cp(0xa0)}a`,
      `a${cp(0x130)}`,
      `${ASTRAL}`,
      `a\n`,
    ]) {
      expect(isPlainEkklesiaUserId(notPlain), JSON.stringify(notPlain)).toBe(false);
    }
    expect(isPlainEkklesiaUserId(42)).toBe(false);
    expect(isPlainEkklesiaUserId(["a"])).toBe(false);
  });

  it("refuses to encode a value that isn't an identifier, before TextEncoder could replace it", () => {
    for (const invalid of [
      "",
      unit(0xd800),
      `a${unit(0xdc00)}`,
      `a${unit(0)}`,
      "é".repeat(129),
      ASTRAL.repeat(129),
    ]) {
      expect(() => encodeEkklesiaUserId(invalid)).toThrow(TypeError);
      expect(() => ekklesiaUserIdReference(invalid)).toThrow(TypeError);
    }
  });

  it("round-trips every identifier, with one URL form each, equal to the oracle", () => {
    const next = random(0x273c);
    let encodedCount = 0;
    for (let run = 0; run < 4000; run += 1) {
      const value = identifier(next, 1 + Math.floor(next() * EKKLESIA_USER_ID_MAX_CODE_POINTS));
      const context = `run ${run}: ${describeCodePoints(value)}`;
      expect(isEkklesiaUserId(value), context).toBe(true);
      const reference = ekklesiaUserIdReference(value);
      if (isPlainEkklesiaUserId(value)) {
        expect(reference, context).toEqual({ form: "plain", value });
        continue;
      }
      encodedCount += 1;
      expect(reference.form, context).toBe("encoded");
      expect(reference.value, context).toBe(oracle(value));
      expect(reference.value, context).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(reference.value.length, context).toBeLessThanOrEqual(
        ENCODED_EKKLESIA_USER_ID_MAX_LENGTH,
      );
      // No encoded form starts with `-` or `_` (both would need a UTF-8 lead byte of 0xF8 or
      // more), so one never reads as a command-line option.
      expect(reference.value[0], context).not.toMatch(/[-_]/);
      expect(decodeEkklesiaUserId(reference.value), context).toBe(value);
    }
    expect(encodedCount).toBeGreaterThan(3000);
  });

  it("decodes only canonical forms: whatever it accepts re-encodes to exactly the input", () => {
    const next = random(0x683);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_=+/.%~ ";
    let accepted = 0;
    for (let run = 0; run < 20000; run += 1) {
      const length = 1 + Math.floor(next() * 12);
      let candidate = "";
      for (let index = 0; index < length; index += 1) {
        candidate += alphabet[Math.floor(next() * (next() < 0.9 ? 64 : alphabet.length))];
      }
      const decoded = decodeEkklesiaUserId(candidate);
      if (decoded === undefined) {
        continue;
      }
      accepted += 1;
      expect(isEkklesiaUserId(decoded), candidate).toBe(true);
      expect(isPlainEkklesiaUserId(decoded), candidate).toBe(false);
      expect(encodeEkklesiaUserId(decoded), candidate).toBe(candidate);
    }
    expect(accepted).toBeGreaterThan(100);
  });

  it("refuses every encoded value whose unused trailing bits aren't zero", () => {
    const next = random(0xb175);
    for (let run = 0; run < 2000; run += 1) {
      const value = identifier(next, 1 + Math.floor(next() * 40));
      if (isPlainEkklesiaUserId(value)) {
        continue;
      }
      const encoded = encodeEkklesiaUserId(value);
      const tail = encoded.length % 4;
      if (tail === 0) {
        continue;
      }
      const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const last = alphabet.indexOf(encoded.charAt(encoded.length - 1));
      const unused = tail === 2 ? 15 : 3;
      for (let bits = 1; bits <= unused; bits += 1) {
        const altered = `${encoded.slice(0, -1)}${alphabet.charAt(last | bits)}`;
        if (altered === encoded) {
          continue;
        }
        expect(refusal(altered), `${encoded} as ${altered}`).toBe("noncanonical");
        // Node's lenient decoder would have read the same bytes, which is the alias refused here.
        expect(Buffer.from(altered, "base64url").toString("utf8")).toBe(value);
      }
    }
  });

  it("checks in order, the first failure deciding", () => {
    const cases: readonly (readonly [unknown, EncodedEkklesiaUserIdRefusal | "accepted"])[] = [
      // 1. length, before anything is decoded
      ["", "length"],
      [undefined, "length"],
      [42, "length"],
      [["Lg"], "length"],
      ["A".repeat(684), "length"],
      ["=".repeat(684), "length"],
      // 2. padding
      ["Lg==", "padding"],
      ["Lg=", "padding"],
      ["=", "padding"],
      ["Li4=", "padding"],
      // 3. the base64url alphabet only: not the standard one's `+` and `/`, nor `%`, `.` or `~`
      ["77u/YQ", "alphabet"],
      ["+-", "alphabet"],
      ["%4Cg", "alphabet"],
      ["L%67", "alphabet"],
      ["Lg.", "alphabet"],
      ["L~", "alphabet"],
      ["L g", "alphabet"],
      [`L${cp(0xe9)}`, "alphabet"],
      [`L${ASTRAL}`, "alphabet"],
      [`Lg${unit(0)}`, "alphabet"],
      // 4. a length unpadded base64url can have
      ["L", "form"],
      ["Li4uL", "form"],
      // 5. canonical trailing bits
      ["Lh", "noncanonical"],
      ["Lv", "noncanonical"],
      ["Li5", "noncanonical"],
      ["Li7", "noncanonical"],
      // 7. strict UTF-8: an invalid byte, an overlong form, an encoded surrogate, a truncated sequence
      ["_w", "utf-8"],
      ["gA", "utf-8"],
      ["wK8", "utf-8"],
      ["7aCA", "utf-8"],
      ["8J-R", "utf-8"],
      // 8. the contract: U+0000, and 129 code points
      ["AA", "contract"],
      ["YQA", "contract"],
      [oracle("é".repeat(129)), "contract"],
      // 9. a plain identifier has only its plain form
      ["YWJj", "plain"],
      [oracle("a".repeat(128)), "plain"],
      [oracle("Lg"), "plain"],
      // and accepted
      ["Lg", "accepted"],
      ["77u_YQ", "accepted"],
      ["8J-RpA", "accepted"],
    ];
    for (const [input, expected] of cases) {
      expect(refusal(input), JSON.stringify(input)).toBe(expected);
    }
  });

  it("accepts 683 characters, the longest encoded form, and refuses 684 before decoding", () => {
    const longest = ASTRAL.repeat(128);
    const encoded = encodeEkklesiaUserId(longest);
    expect(encoded.length).toBe(ENCODED_EKKLESIA_USER_ID_MAX_LENGTH);
    expect(encoded.length).toBe(683);
    expect(decodeEkklesiaUserId(encoded)).toBe(longest);
    // One more valid character is refused for its length, not for what it would decode to.
    expect(refusal(`${encoded}A`)).toBe("length");
    expect(refusal(`${encoded}AA`)).toBe("length");
    // Cut short by one character, it names no identifier.
    expect(refusal(`${encoded.slice(0, 682)}`)).not.toBe("accepted");
  });

  it("keeps a leading U+FEFF, which a default decoder would drop as a byte-order mark", () => {
    const withMark = `${cp(0xfeff)}a`;
    expect(decodeEkklesiaUserId("77u_YQ")).toBe(withMark);
    expect(decodeEkklesiaUserId("77u_YQ")).not.toBe("a");
    expect(decodeEkklesiaUserId("77u_77u_YQ")).toBe(`${cp(0xfeff)}${cp(0xfeff)}a`);
    expect(decodeEkklesiaUserId(oracle(cp(0xfeff)))).toBe(cp(0xfeff));
    // A default decoder is what this guards against.
    expect(new TextDecoder().decode(Buffer.from("77u_YQ", "base64url"))).toBe("a");
  });

  it("never replaces a byte: what decodes is exactly the bytes, or nothing", () => {
    expect(decodeEkklesiaUserId(oracle(cp(0xfffd)))).toBe(cp(0xfffd));
    for (const bytes of [[0xff], [0xc0, 0x80], [0xe2, 0x82], [0xf4, 0x90, 0x80, 0x80], [0x80]]) {
      const encoded = Buffer.from(bytes).toString("base64url");
      expect(decodeEkklesiaUserId(encoded), encoded).toBeUndefined();
    }
  });

  it("decodes the same encoded value the same way every time, after any refusal", () => {
    expect(decodeEkklesiaUserId("_w")).toBeUndefined();
    expect(decodeEkklesiaUserId("77u_YQ")).toBe(`${cp(0xfeff)}a`);
    expect(decodeEkklesiaUserId("8J-R")).toBeUndefined();
    expect(decodeEkklesiaUserId("8J-RpA")).toBe(ASTRAL);
    expect(decodeEkklesiaUserId("77u_YQ")).toBe(`${cp(0xfeff)}a`);
  });
});

describe("the identifier rule, checked code unit by code unit", () => {
  it("agrees with the ES2024 oracle on every string", () => {
    const next = random(0x5eed);
    const units = [0x61, 0x2e, 0, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xd83d, 0xdc64, 0xfeff, 0xa0];
    for (let run = 0; run < 20000; run += 1) {
      const length = Math.floor(next() * (next() < 0.1 ? 300 : 8));
      let value = "";
      for (let index = 0; index < length; index += 1) {
        value += unit(units[Math.floor(next() * units.length)] ?? 0x61);
      }
      const expected =
        value.length > 0 &&
        value.isWellFormed() &&
        !value.includes(unit(0)) &&
        [...value].length <= EKKLESIA_USER_ID_MAX_CODE_POINTS;
      expect(isEkklesiaUserIdString(value), JSON.stringify(value)).toBe(expected);
      expect(isEkklesiaUserId(value), JSON.stringify(value)).toBe(expected);
    }
  });
});
