import { describe, expect, it } from "vitest";
import {
  identityVerificationOptions,
  RESET_PASSWORD_IDENTIFIER_PREFIX,
  STORED_RESET_PASSWORD_IDENTIFIER_PREFIX,
  storedResetPasswordIdentifier,
} from "../src/identity/reset-token.js";

/**
 * ADR 0121 §1: the form a password-reset row's identifier is stored in. The integration suites prove
 * it through Better Auth and PostgreSQL; this pins the form itself.
 */
describe("a reset link's stored form (ADR 0121)", () => {
  it("is the prefix and the unpadded base64url SHA-256 of the identifier Better Auth names", async () => {
    // Computed independently: `printf %s 'reset-password:Ab3dEf6hIj9kLm2nOp5qRs8t' | openssl dgst
    // -sha256 -binary | base64 | tr '+/' '-_' | tr -d '='`.
    expect(await storedResetPasswordIdentifier("reset-password:Ab3dEf6hIj9kLm2nOp5qRs8t")).toBe(
      "reset-password-sha256:tHzLunVkrZxj3j64zecABQlZKf21Hj8YJg3x6gIcZhQ",
    );
  });

  it("never starts with the prefix Better Auth looks a presented token up by", async () => {
    // Better Auth falls back to `reset-password:<presented token>` when the hashed lookup finds
    // nothing, so a stored form under that prefix could be presented as a token.
    expect(
      STORED_RESET_PASSWORD_IDENTIFIER_PREFIX.startsWith(RESET_PASSWORD_IDENTIFIER_PREFIX),
    ).toBe(false);
    for (const token of ["", "a", "Ab3dEf6hIj9kLm2nOp5qRs8t", "reset-password:x"]) {
      const stored = await storedResetPasswordIdentifier(
        `${RESET_PASSWORD_IDENTIFIER_PREFIX}${token}`,
      );
      expect(stored.startsWith(RESET_PASSWORD_IDENTIFIER_PREFIX)).toBe(false);
      expect(stored).toMatch(/^reset-password-sha256:[A-Za-z0-9_-]{43}$/u);
    }
  });

  it("is chosen for reset identifiers only: every other verification identifier is stored as given", async () => {
    const { storeIdentifier } = identityVerificationOptions();
    expect(storeIdentifier.default).toBe("plain");
    expect(Object.keys(storeIdentifier.overrides)).toEqual([RESET_PASSWORD_IDENTIFIER_PREFIX]);
    expect(
      await storeIdentifier.overrides[RESET_PASSWORD_IDENTIFIER_PREFIX]?.hash("reset-password:abc"),
    ).toBe(await storedResetPasswordIdentifier("reset-password:abc"));
  });
});
