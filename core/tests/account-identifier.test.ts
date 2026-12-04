import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_ID_CREATION_PATTERN,
  AccountIdentifierNotExactError,
  accountIdentifierForDisplay,
  meetsAccountIdCreationRule,
  olderModuleContractsMishandle,
  requireExactAccountId,
} from "../src/identity/account-identifier.js";

// Identifiers are built from code points, so no invisible character is ever written raw (ADR 0100's
// notation: `[U+00A0]a` is U+00A0 followed by `a`).
const cp = (...points: number[]) => String.fromCodePoint(...points);
const NBSP_A = `${cp(0xa0)}a`;
const BOM_A = `${cp(0xfeff)}a`;
const LONE_SURROGATE = `a${String.fromCharCode(0xd800)}b`;
const WITH_NUL = `a${String.fromCharCode(0)}b`;
const ASTRAL = cp(0x1f464);

/**
 * The contract modules bundled before 273b, exactly as published through 0.2.10
 * (`packages/contracts/src/identity.ts` before 273b): the oracle for what an older module build does.
 * Core itself never depends on Zod, so the contracts package's own copy is borrowed for this test.
 */
/** Just the part of Zod's API this test uses (Core has no Zod types of its own). */
interface SafeParser {
  safeParse(value: unknown): { readonly success: boolean; readonly data?: unknown };
}
interface ZodStrings {
  string(): { trim(): { min(length: number): { max(length: number): SafeParser } } };
}
const { z } = createRequire(new URL("../../packages/contracts/package.json", import.meta.url))(
  "zod",
) as { z: ZodStrings };
const PRE_273B_CONTRACT = z.string().trim().min(1).max(128);
const olderBuildKeepsUnchanged = (value: string) => {
  const parsed = PRE_273B_CONTRACT.safeParse(value);
  return parsed.success && parsed.data === value;
};

describe("Core's sanitized refusal for stored and produced identifiers (ADR 0100, step 273b)", () => {
  it.each([
    ["a generated identifier", "Qx7Rk2Lm9Pz4Wn8Ts1Vb6Yc3Hd5Jf0Ga"],
    ["U+00A0 before, as itself", NBSP_A],
    ["a leading U+FEFF, as itself", BOM_A],
    ["128 astral characters", ASTRAL.repeat(128)],
    ["a dot", "."],
    ["U+FFFD typed as itself", `a${cp(0xfffd)}b`],
  ])("accepts %s, unchanged", (_label, value) => {
    expect(requireExactAccountId(value)).toBe(value);
  });

  it.each([
    ["a lone surrogate", LONE_SURROGATE],
    ["U+0000", WITH_NUL],
    ["an empty string", ""],
    ["129 code points", "a".repeat(129)],
    ["a number", 1],
    ["null", null],
  ])("refuses %s with a sanitized error", (_label, value) => {
    expect(() => requireExactAccountId(value)).toThrow(AccountIdentifierNotExactError);
  });

  it("names nothing of the refused value in its error", () => {
    let caught: unknown;
    try {
      requireExactAccountId(`secret-looking value${String.fromCharCode(0)}`);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AccountIdentifierNotExactError);
    expect(String((caught as Error).message)).not.toContain("secret");
    expect((caught as AccountIdentifierNotExactError).code).toBe("ACCOUNT_IDENTIFIER_NOT_EXACT");
  });
});

describe("the creation rule, for new identifiers only (ADR 0100 decision 3)", () => {
  it("is the accepted pattern", () => {
    expect(ACCOUNT_ID_CREATION_PATTERN.source).toBe("^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$");
  });

  it.each([
    "Qx7Rk2Lm9Pz4Wn8Ts1Vb6Yc3Hd5Jf0Ga",
    "a",
    "0",
    "a-b_c",
    `a${"b".repeat(127)}`,
    "550e8400-e29b-41d4-a716-446655440000",
  ])("accepts %s", (value) => {
    expect(meetsAccountIdCreationRule(value)).toBe(true);
  });

  it.each([
    ["a leading hyphen, which a shell reads as an option", "-a"],
    ["a leading underscore", "_a"],
    ["a dot", "."],
    ["two dots", ".."],
    ["129 characters", `a${"b".repeat(128)}`],
    ["a space", "a b"],
    ["U+00A0 before", NBSP_A],
    ["a non-ASCII letter", `caf${cp(0xe9)}`],
    ["a slash", "a/b"],
    ["a trailing newline, which a lax `$` would allow", "a\n"],
    ["empty", ""],
  ])("refuses %s", (_label, value) => {
    expect(meetsAccountIdCreationRule(value)).toBe(false);
  });
});

describe("what a module built before 273b mishandles (ADR 0100 design §9)", () => {
  /** A seeded generator over code points a trim or a UTF-16 count would treat differently. */
  function generated(seed: number, runs: number): string[] {
    let state = seed >>> 0;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const points = [
      0x61, 0x20, 0x09, 0x0a, 0xa0, 0x85, 0x2028, 0x3000, 0xfeff, 0x200b, 0x1f464, 0xe9, 0x301,
    ];
    const values: string[] = [];
    for (let run = 0; run < runs; run += 1) {
      const length = 1 + Math.floor(next() * 128);
      let value = "";
      for (let index = 0; index < length; index += 1) {
        value += cp(points[Math.floor(next() * points.length)] ?? 0x61);
      }
      values.push(value);
    }
    return values;
  }

  it("agrees with the pre-273b contract itself, on every valid identifier", () => {
    const values = [
      ...generated(0x0273b, 4000),
      "a",
      NBSP_A,
      BOM_A,
      " ",
      "   ",
      "a ",
      ASTRAL.repeat(64),
      ASTRAL.repeat(65),
      ASTRAL.repeat(128),
      "a".repeat(128),
      `${"a".repeat(127)}${ASTRAL}`,
      `${cp(0x200b)}a`, // U+200B isn't whitespace to trim()
      `${cp(0x85)}a`, // nor is U+0085
    ];
    for (const value of values) {
      const label = [...value].map((c) => c.codePointAt(0)?.toString(16)).join(" ");
      expect(olderModuleContractsMishandle(requireExactAccountId(value)), label).toBe(
        !olderBuildKeepsUnchanged(value),
      );
    }
  });

  it("names the cases the design names: whitespace at an end, and 65 to 128 astral characters", () => {
    for (const value of [
      NBSP_A,
      BOM_A,
      `a${cp(0x3000)}`,
      " a",
      "a\n",
      ASTRAL.repeat(65),
      ASTRAL.repeat(128),
    ]) {
      expect(olderModuleContractsMishandle(requireExactAccountId(value))).toBe(true);
    }
    for (const value of ["a", "Ab", `caf${cp(0xe9)}`, ".", ASTRAL.repeat(64), `a${cp(0x200b)}`]) {
      expect(olderModuleContractsMishandle(requireExactAccountId(value))).toBe(false);
    }
  });
});

describe("an identifier on a terminal line, shown safely (ADR 0099 decision 7)", () => {
  it("shows each hidden character as its code point, and everything else as itself", () => {
    expect(accountIdentifierForDisplay("u_sam")).toBe("u_sam");
    expect(accountIdentifierForDisplay(`${String.fromCodePoint(0xa0)}a`)).toBe("[U+00A0]a");
    expect(accountIdentifierForDisplay(`a${String.fromCodePoint(0x1b)}[31mb`)).toBe(
      "a[U+001B][31mb",
    );
    expect(accountIdentifierForDisplay(`a${String.fromCodePoint(0x202e)}b`)).toBe("a[U+202E]b");
    expect(accountIdentifierForDisplay(`${String.fromCodePoint(0xfeff)}a`)).toBe("[U+FEFF]a");
    expect(accountIdentifierForDisplay(`a${String.fromCodePoint(0x9b)}b`)).toBe("a[U+009B]b");
    expect(accountIdentifierForDisplay(`caf${String.fromCodePoint(0xe9)}.:/`)).toBe(
      `caf${String.fromCodePoint(0xe9)}.:/`,
    );
    for (const value of [`${String.fromCodePoint(0x1b)}`, `a${String.fromCodePoint(0x85)}`]) {
      // Nothing a terminal acts on survives.
      const shown = [...accountIdentifierForDisplay(value)].map((c) => c.codePointAt(0) ?? 0);
      expect(shown.some((code) => code < 0x20 || (code >= 0x7f && code <= 0x9f))).toBe(false);
    }
  });
});
