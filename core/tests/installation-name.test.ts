import { describe, expect, it } from "vitest";
import {
  INSTALLATION_NAME_MAX_CODE_POINTS,
  INSTALLATION_NAME_REFUSAL_MESSAGES,
  parseInstallationName,
} from "../src/installation/name.js";

/**
 * The church's name (ADR 0102 §9). Legitimate international names are accepted as written; only
 * characters that are never part of a name and can split a header or reorder text are refused.
 */

function parsed(value: unknown): string {
  const result = parseInstallationName(value);
  return result.ok ? result.value : result.code;
}

describe("names churches really have", () => {
  it.each([
    ["Grace Community Church"],
    ["St. Mary's Parish"],
    ['The "Upper Room" Fellowship'],
    ["Christ Church & St. Luke"],
    ["Iglesia Bautista Bíblica"],
    ["Église réformée de l'Oratoire"],
    ["Evangelische Kirchengemeinde Köln-Mülheim"],
    ["Ἐκκλησία τοῦ Θεοῦ"],
    ["Церковь Христа"],
    ["כנסיית הבשורה"],
    ["كنيسة القديس مرقس"],
    ["주님의교회"],
    ["東京キリスト教会"],
    ["ਮਸੀਹੀ ਕਲੀਸੀਆ"],
    ["सेंट थॉमस चर्च"],
    ["Church of the Nazarene — Westside"],
    ["Back\\slash / Forward"],
    ["<b>Not markup</b>"],
  ])("accepts %s unchanged", (name) => {
    expect(parsed(name)).toBe(name);
  });

  it("keeps the joiners and direction marks some scripts need", () => {
    const persian = "کلیسای\u200Cانجیلی"; // ZWNJ
    const devanagari = "क्\u200Dष"; // ZWJ
    const mixed = "Church \u200Fעברית\u200E 2"; // RLM, LRM
    expect(parsed(persian)).toBe(persian);
    expect(parsed(devanagari)).toBe(devanagari);
    expect(parsed(mixed)).toBe(mixed);
  });

  it("stores one form of a name however it was typed (NFC), trimmed", () => {
    expect(parsed("  Église  ")).toBe("Église");
    expect(parsed("E\u0301glise")).toBe("Église");
  });
});

describe("refusals", () => {
  it("refuses an empty or blank name, and anything that is not text", () => {
    expect(parsed("")).toBe("INSTALLATION_NAME_EMPTY");
    expect(parsed(" \t ")).toBe("INSTALLATION_NAME_EMPTY");
    expect(parsed(null)).toBe("INSTALLATION_NAME_EMPTY");
    expect(parsed(42)).toBe("INSTALLATION_NAME_EMPTY");
  });

  it.each([
    ["a line feed, which would split a mail header", "Grace\nBcc: someone@example.com"],
    ["a carriage return", "Grace\rChurch"],
    ["a tab", "Grace\tChurch"],
    ["a NUL", "Grace\u0000Church"],
    ["a C1 control", "Grace\u0085Church"],
    ["the line separator", "Grace\u2028Church"],
    ["the paragraph separator", "Grace\u2029Church"],
    ["a right-to-left override", "Grace \u202Ehcruhc"],
    ["a left-to-right embedding", "Grace \u202AChurch"],
    ["a first-strong isolate", "Grace \u2068Church\u2069"],
    ["a noncharacter", "Grace\uFFFFChurch"],
    ["an unpaired surrogate", "Grace\uD800Church"],
  ])("refuses %s", (_label, name) => {
    expect(parsed(name)).toBe("INSTALLATION_NAME_INVALID_CHARACTER");
  });

  it("counts length in code points, after normalizing and trimming", () => {
    const longest = "教".repeat(INSTALLATION_NAME_MAX_CODE_POINTS);
    expect(parsed(longest)).toBe(longest);
    expect(parsed(`  ${longest}  `)).toBe(longest);
    expect(parsed(`${longest}会`)).toBe("INSTALLATION_NAME_TOO_LONG");
    // Astral characters are two UTF-16 units but one code point each.
    const astral = "𝔊".repeat(INSTALLATION_NAME_MAX_CODE_POINTS);
    expect(parsed(astral)).toBe(astral);
  });

  it("never repeats the input in a refusal message", () => {
    for (const message of Object.values(INSTALLATION_NAME_REFUSAL_MESSAGES)) {
      expect(message).not.toMatch(/Grace|Bcc/u);
    }
  });
});
