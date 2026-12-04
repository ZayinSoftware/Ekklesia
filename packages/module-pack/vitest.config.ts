import { defineConfig } from "vitest/config";

/**
 * Some of these tests do real work: they pack and verify a whole module package, build with a real
 * bundler, or spawn tools. Alone they finish in a few seconds, but `pnpm verify` runs every package's
 * tests in parallel and CI runners are shared, so the same test can take several times longer. Vitest's
 * 5 s default made them fail at random and cost a full re-run (issue #114). A generous per-test limit still
 * catches a hang; it only stops a busy machine from failing a correct test.
 */
export default defineConfig({
  test: {
    testTimeout: 60_000,
  },
});
