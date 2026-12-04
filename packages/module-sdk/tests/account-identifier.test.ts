import { describe, expect, it } from "vitest";
import {
  decodeEkklesiaUserId,
  ekklesiaUserIdReference,
  encodeEkklesiaUserId,
  isEkklesiaUserId,
  isPlainEkklesiaUserId,
} from "../src/index.js";

describe("the SDK exports the Account identifier predicate (ADR 0100, step 273b)", () => {
  it("validates exactly, never trimming", () => {
    expect(isEkklesiaUserId("a")).toBe(true);
    expect(isEkklesiaUserId(`${String.fromCodePoint(0xa0)}a`)).toBe(true);
    expect(isEkklesiaUserId(String.fromCodePoint(0x1f464).repeat(128))).toBe(true);
    expect(isEkklesiaUserId("")).toBe(false);
    expect(isEkklesiaUserId(`a${String.fromCharCode(0xd800)}`)).toBe(false);
    expect(isEkklesiaUserId(`a${String.fromCharCode(0)}`)).toBe(false);
    expect(isEkklesiaUserId("a".repeat(129))).toBe(false);
  });
});

describe("the SDK exports the Account identifier's URL form (ADR 0100 §8, step 273c)", () => {
  it("gives each identifier one URL form, and decodes strictly", () => {
    expect(isPlainEkklesiaUserId("u_ada")).toBe(true);
    expect(isPlainEkklesiaUserId(".")).toBe(false);
    expect(ekklesiaUserIdReference("u_ada")).toEqual({ form: "plain", value: "u_ada" });
    expect(ekklesiaUserIdReference(":Lg")).toEqual({ form: "encoded", value: "Okxn" });
    expect(encodeEkklesiaUserId(`${String.fromCodePoint(0xa0)}a`)).toBe("wqBh");
    expect(() => encodeEkklesiaUserId("Lg")).toThrow(TypeError);
    expect(decodeEkklesiaUserId("Lg")).toBe(".");
    expect(decodeEkklesiaUserId("Lh")).toBeUndefined();
    expect(decodeEkklesiaUserId("TGc")).toBeUndefined();
  });
});
