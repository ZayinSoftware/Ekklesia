import { describe, expect, it, vi } from "vitest";
import { IMPORT_SAFETY_TEST_TIMEOUT_MS } from "./support/import-safety.js";

const poolConstructor = vi.hoisted(() => vi.fn());

vi.mock("pg", () => ({ Pool: poolConstructor }));

/**
 * The check behind "Confirm it's you" (ADR 0135 §8): what it reads, without a database.
 * Whose sign-in is an owner's, and what the command says of it, is proved on real PostgreSQL by
 * `core/tests/owner-password-reset.integration.ts`.
 */
describe("verify-owner-sign-in CLI", () => {
  it(
    "reads nothing and connects to nothing merely by being imported",
    async () => {
      await expect(import("../src/cli/verify-owner-sign-in.js")).resolves.toBeDefined();
      expect(poolConstructor).not.toHaveBeenCalled();
    },
    IMPORT_SAFETY_TEST_TIMEOUT_MS,
  );

  it("takes an address and a password, each ended by a NUL, and nothing else", async () => {
    const { readOwnerSignIn } = await import("../src/cli/verify-owner-sign-in.js");
    expect(readOwnerSignIn("pat@example.org\0seven quiet\nlanterns \0")).toEqual({
      email: "pat@example.org",
      password: "seven quiet\nlanterns ",
    });
    for (const input of [
      "",
      "pat@example.org",
      "pat@example.org\0",
      "pat@example.org\0\0",
      "\0seven quiet lanterns\0",
      "pat@example.org\0seven quiet lanterns",
      "pat@example.org\0seven quiet lanterns\0more",
      "pat@example.org\0seven quiet lanterns\0more\0",
    ]) {
      expect(readOwnerSignIn(input), JSON.stringify(input)).toBeUndefined();
    }
  });
});
