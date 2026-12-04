import { describe, expect, it } from "vitest";
import {
  normalizeSignInEmail,
  parseSignInEmail,
  SIGN_IN_EMAIL_MAX_LENGTH,
} from "../src/identity/index.js";

/**
 * Identity's one sign-in email normalization, shared by `accountIdForEmail` and the exact-email lookup
 * (ADR 0097 §3), and the lookup's single-address shape.
 */
describe("normalizeSignInEmail", () => {
  it("trims, then lower-cases, as Better Auth stores addresses", () => {
    expect(normalizeSignInEmail("  Sam.Rivera@Example.TEST \n")).toBe("sam.rivera@example.test");
  });
});

describe("parseSignInEmail", () => {
  it("returns one address, normalized", () => {
    expect(parseSignInEmail(" Sam@Example.test ")).toBe("sam@example.test");
    expect(parseSignInEmail("o'brien+lists@sub.example.org")).toBe("o'brien+lists@sub.example.org");
  });

  it("keeps pattern characters as ordinary text, never a wildcard", () => {
    expect(parseSignInEmail("s%m@example.test")).toBe("s%m@example.test");
    expect(parseSignInEmail("s_m@example.test")).toBe("s_m@example.test");
    expect(parseSignInEmail("*@example.test")).toBe("*@example.test");
  });

  it("refuses anything that is not exactly one address", () => {
    for (const value of [
      undefined,
      null,
      42,
      ["sam@example.test"],
      "",
      "sam",
      "sam@",
      "@example.test",
      "sam@example",
      "sam@@example.test",
      "sam@ex ample.test",
      "sam\u0000@example.test",
      "a@b.c, d@e.f",
      `${"a".repeat(SIGN_IN_EMAIL_MAX_LENGTH)}@example.test`,
    ]) {
      expect(parseSignInEmail(value), JSON.stringify(value)).toBeUndefined();
    }
  });
});
