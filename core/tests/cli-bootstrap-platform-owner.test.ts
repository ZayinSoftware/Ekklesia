import { describe, expect, it, vi } from "vitest";
import { IMPORT_SAFETY_TEST_TIMEOUT_MS } from "./support/import-safety.js";

const poolConstructor = vi.hoisted(() => vi.fn());

vi.mock("pg", () => ({ Pool: poolConstructor }));

describe("bootstrap-platform-owner CLI import safety", () => {
  const originalEnv = { ...process.env };

  it(
    "does not read DATABASE_URL, connect to PostgreSQL, or run bootstrap merely by importing the module",
    async () => {
      delete process.env.DATABASE_URL;

      // Under Vitest, process.argv[1] is never this file's own path, so isDirectExecution() is
      // false the same way it naturally is for apps/api/src/server.ts under its own test suite —
      // no argv manipulation is needed to prove the guard holds.
      await expect(import("../src/cli/bootstrap-platform-owner.js")).resolves.toBeDefined();

      expect(poolConstructor).not.toHaveBeenCalled();

      process.env = originalEnv;
    },
    IMPORT_SAFETY_TEST_TIMEOUT_MS,
  );
});
