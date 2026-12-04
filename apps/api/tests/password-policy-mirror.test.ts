import {
  PASSWORD_CHECK_FAILED_MESSAGE,
  PASSWORD_GUIDANCE,
  PASSWORD_MAX_CODE_POINTS,
  PASSWORD_MIN_CODE_POINTS,
  PASSWORD_REFUSAL_MESSAGES,
} from "@ekklesia/core/identity";
import {
  HOST_PASSWORD_GUIDANCE,
  HOST_PASSWORD_MAX_LENGTH,
  HOST_PASSWORD_MIN_LENGTH,
  HostAuthError,
  hostPasswordLength,
} from "@ekklesia/shell";
import { describe, expect, it } from "vitest";

/**
 * The shell may not import Core (surfaces consume public API contracts only), so it mirrors the
 * password policy's bounds and words for live feedback (ADR 0101 §8, DESIGN §7.6). This keeps the
 * mirror equal to Core: the server stays authoritative, and the browser never says something else.
 */
describe("the shell's password mirror equals Core's policy", () => {
  it("has the same bounds, counted the same way", () => {
    expect(HOST_PASSWORD_MIN_LENGTH).toBe(PASSWORD_MIN_CODE_POINTS);
    expect(HOST_PASSWORD_MAX_LENGTH).toBe(PASSWORD_MAX_CODE_POINTS);
    expect(hostPasswordLength("😀🎉")).toBe(2);
    expect(hostPasswordLength(`cafe${String.fromCodePoint(0x0301)}`)).toBe(4);
  });

  it("says the same words for every code", () => {
    const shellCode = {
      PASSWORD_COMMON: "AUTH_PASSWORD_COMMON",
      PASSWORD_COMPROMISED: "AUTH_PASSWORD_COMPROMISED",
      PASSWORD_PREDICTABLE: "AUTH_PASSWORD_PREDICTABLE",
      PASSWORD_TOO_LONG: "AUTH_PASSWORD_TOO_LONG",
      PASSWORD_TOO_SHORT: "AUTH_PASSWORD_TOO_SHORT",
    } as const;
    for (const [code, message] of Object.entries(PASSWORD_REFUSAL_MESSAGES)) {
      expect(new HostAuthError(shellCode[code as keyof typeof shellCode]).message, code).toBe(
        message,
      );
    }
    expect(new HostAuthError("AUTH_PASSWORD_CHECK_FAILED").message).toBe(
      PASSWORD_CHECK_FAILED_MESSAGE,
    );
    expect(HOST_PASSWORD_GUIDANCE).toBe(PASSWORD_GUIDANCE);
  });
});
