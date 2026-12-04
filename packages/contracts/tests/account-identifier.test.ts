import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ACCOUNT_EVENT_TYPES,
  type AccountEventType,
  accountEventPayloadSchemas,
  createAuthenticatedPrincipal,
  createUserActor,
  EKKLESIA_USER_ID_MAX_CODE_POINTS,
  ekklesiaUserIdSchema,
  isEkklesiaUserId,
  parseEkklesiaUserId,
  safeParseEkklesiaUserId,
} from "../src/index.js";

/**
 * The exact Account identifier contract (ADR 0100 decision 1, step 273b). Identifiers are built from
 * code points, so nothing here depends on how a file or a terminal shows them.
 */

const cp = (...points: number[]) => String.fromCodePoint(...points);
const unit = (code: number) => String.fromCharCode(code);
const NUL = unit(0);
const ASTRAL = cp(0x1f464);

/** A small, seeded generator: the same run every time, and a failure prints its seed. */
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

/** Code points an identifier may hold, weighted toward the ones a transform would change. */
const POOLS: readonly (readonly number[])[] = [
  [0x61, 0x41, 0x5a, 0x7a, 0x30, 0x39, 0x5f, 0x2d, 0x2e, 0x2f, 0x25, 0x3a, 0x3f, 0x23, 0x2b],
  // whitespace by JavaScript's trim, PostgreSQL's [[:space:]], or neither
  [
    0x20, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0xa0, 0x1680, 0x2000, 0x200a, 0x2028, 0x2029, 0x202f,
    0x205f, 0x3000, 0xfeff,
  ],
  // controls, bidirectional and invisible characters, the replacement character
  [0x01, 0x1b, 0x7f, 0x9f, 0x200b, 0x200e, 0x202e, 0x2060, 0x2066, 0xfffd],
  // composed and decomposed letters, combining marks
  [0xe9, 0x65, 0x301, 0x130, 0x131, 0xdf, 0x1e9e],
  // astral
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

describe("the Account identifier contract is exact (ADR 0100 decision 1)", () => {
  it("accepts every well-formed value of 1 to 128 code points without U+0000, unchanged", () => {
    const next = random(0x273b);
    for (let run = 0; run < 3000; run += 1) {
      const length = 1 + Math.floor(next() * EKKLESIA_USER_ID_MAX_CODE_POINTS);
      const value = identifier(next, length);
      const context = `run ${run}: ${[...value].map((c) => c.codePointAt(0)?.toString(16)).join(" ")}`;
      expect(isEkklesiaUserId(value), context).toBe(true);
      expect(parseEkklesiaUserId(value), context).toBe(value);
      const parsed = safeParseEkklesiaUserId(value);
      expect(parsed.success && parsed.data === value, context).toBe(true);
      expect(createAuthenticatedPrincipal(value).userId, context).toBe(value);
      expect(createUserActor(value).userId, context).toBe(value);
    }
  });

  it("refuses every value over 128 code points, by code points, never UTF-16 units or bytes", () => {
    const next = random(0x129);
    for (let run = 0; run < 500; run += 1) {
      const value = identifier(next, 129 + Math.floor(next() * 200));
      expect(isEkklesiaUserId(value)).toBe(false);
      expect(safeParseEkklesiaUserId(value).success).toBe(false);
    }
  });

  it("counts code points at the boundary", () => {
    const accepted = [
      "a".repeat(128),
      ASTRAL.repeat(128), // 256 UTF-16 units, 512 UTF-8 bytes: the old contract refused it
      `${"a".repeat(127)}${ASTRAL}`,
      `${ASTRAL.repeat(64)}${"a".repeat(64)}`,
      ASTRAL.repeat(65), // 130 UTF-16 units
      "a",
      ASTRAL,
    ];
    for (const value of accepted) {
      expect(isEkklesiaUserId(value), `${[...value].length} code points`).toBe(true);
      expect(parseEkklesiaUserId(value)).toBe(value);
    }
    const refused = [
      "a".repeat(129),
      ASTRAL.repeat(129),
      `${"a".repeat(128)}${ASTRAL}`,
      `${ASTRAL.repeat(128)}a`,
    ];
    for (const value of refused) {
      expect(isEkklesiaUserId(value), `${[...value].length} code points`).toBe(false);
      expect(() => parseEkklesiaUserId(value)).toThrow();
    }
  });

  it("refuses a lone surrogate and U+0000 anywhere, and anything that isn't a non-empty string", () => {
    const refused: unknown[] = [
      "",
      unit(0xd800),
      unit(0xdc00),
      `a${unit(0xd83d)}`,
      `${unit(0xde00)}a`,
      `a${unit(0xdc00)}${unit(0xd800)}b`, // a reversed pair is two lone surrogates
      NUL,
      `a${NUL}`,
      `${NUL}a`,
      `a${NUL}b`,
      42,
      null,
      undefined,
      ["a"],
      { toString: () => "a" },
    ];
    for (const value of refused) {
      expect(isEkklesiaUserId(value)).toBe(false);
      expect(safeParseEkklesiaUserId(value).success).toBe(false);
    }
  });

  it("keeps apart every pair a transform would merge, each exactly as itself", () => {
    const pairs: readonly (readonly [string, string])[] = [
      ["a", `${cp(0xa0)}a`],
      ["a", `${cp(0xfeff)}a`],
      ["a", " a"],
      ["a", "a "],
      ["a", `a${cp(0x3000)}`],
      ["Ab", "ab"],
      [cp(0xe9), `e${cp(0x301)}`], // composed and decomposed
      ["a", `a${cp(0x200b)}`],
      ["a/b", "a%2Fb"],
      ["a b", "a+b"],
      ["aA", "a%41"],
      [".", "Lg"],
      [":Lg", "."],
      ["..", "."],
    ];
    for (const [left, right] of pairs) {
      expect(parseEkklesiaUserId(left)).toBe(left);
      expect(parseEkklesiaUserId(right)).toBe(right);
      expect(parseEkklesiaUserId(left)).not.toBe(parseEkklesiaUserId(right));
    }
  });

  it("accepts whitespace, controls, bidirectional characters, and U+FFFD, never interpreting them", () => {
    for (const value of [
      "   ",
      `${cp(0xa0)}`,
      `a${cp(0x1b)}b`,
      `a${cp(0x202e)}b`,
      `a${cp(0x2066)}b${cp(0x2069)}`,
      cp(0xfffd),
      `a${cp(0xfffd)}b`,
      ".",
      "..",
      "-a",
    ]) {
      expect(parseEkklesiaUserId(value)).toBe(value);
    }
  });

  it("is a refinement, never a transform: the schema's output is its input", () => {
    for (const value of [` ${cp(0xa0)}a${cp(0xfeff)} `, `e${cp(0x301)}`, "AB"]) {
      expect(ekklesiaUserIdSchema.parse(value)).toBe(value);
      expect(z.object({ id: ekklesiaUserIdSchema }).parse({ id: value }).id).toBe(value);
    }
  });

  it("carries every Account event's identifier exactly, refusing what the contract refuses", () => {
    const payload = (type: AccountEventType, accountId: unknown) =>
      type === "core.account.identity-changed"
        ? { accountId, changed: ["display-name"] }
        : { accountId };
    const valid = [`${cp(0xa0)}a`, ASTRAL.repeat(128), "a", `a${cp(0xfffd)}`, "."];
    for (const type of ACCOUNT_EVENT_TYPES) {
      for (const accountId of valid) {
        const parsed = accountEventPayloadSchemas[type].safeParse(payload(type, accountId));
        expect(parsed.success && parsed.data.accountId === accountId, type).toBe(true);
      }
      for (const accountId of ["", unit(0xd800), NUL, "a".repeat(129)]) {
        expect(accountEventPayloadSchemas[type].safeParse(payload(type, accountId)).success).toBe(
          false,
        );
      }
    }
  });
});
