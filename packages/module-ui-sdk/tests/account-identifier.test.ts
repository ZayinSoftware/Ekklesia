import { describe, expect, it } from "vitest";
import {
  decodeEkklesiaUserId,
  EKKLESIA_USER_ID_MAX_CODE_POINTS,
  ekklesiaUserIdReference,
  encodeEkklesiaUserId,
  isEkklesiaUserId,
  isPlainEkklesiaUserId,
} from "../src/index.js";

/**
 * The browser SDK publishes the same rule and URL form as `@ekklesia/contracts` (ADR 0100, steps
 * 273b and 273c), from the same file; `@ekklesia/contracts`' tests cover it in depth.
 */
describe("the module UI SDK exports the Account identifier rule and URL form", () => {
  it("validates exactly, never trimming", () => {
    expect(EKKLESIA_USER_ID_MAX_CODE_POINTS).toBe(128);
    expect(isEkklesiaUserId("a")).toBe(true);
    expect(isEkklesiaUserId(`${String.fromCodePoint(0xa0)}a`)).toBe(true);
    expect(isEkklesiaUserId(String.fromCodePoint(0x1f464).repeat(128))).toBe(true);
    expect(isEkklesiaUserId("")).toBe(false);
    expect(isEkklesiaUserId(`a${String.fromCharCode(0xd800)}`)).toBe(false);
    expect(isEkklesiaUserId(`a${String.fromCharCode(0)}`)).toBe(false);
    expect(isEkklesiaUserId("a".repeat(129))).toBe(false);
  });

  it("gives each identifier one URL form, and decodes strictly", () => {
    expect(ekklesiaUserIdReference("u_ada")).toEqual({ form: "plain", value: "u_ada" });
    expect(ekklesiaUserIdReference(".")).toEqual({ form: "encoded", value: "Lg" });
    expect(isPlainEkklesiaUserId("Lg")).toBe(true);
    expect(encodeEkklesiaUserId(`${String.fromCodePoint(0xfeff)}a`)).toBe("77u_YQ");
    expect(decodeEkklesiaUserId("77u_YQ")).toBe(`${String.fromCodePoint(0xfeff)}a`);
    expect(decodeEkklesiaUserId("Lh")).toBeUndefined();
    expect(decodeEkklesiaUserId("Lg==")).toBeUndefined();
    expect(decodeEkklesiaUserId("77u/YQ")).toBeUndefined();
    expect(decodeEkklesiaUserId("YWJj")).toBeUndefined();
  });
});
