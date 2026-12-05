import { defineConfig } from "vitest/config";

/** The real npm CLI against the npm staging shim and a disposable Verdaccio, run only by
 * `scripts/test-npm-staging.sh`, which starts them. */
export default defineConfig({
  test: {
    fileParallelism: false,
    hookTimeout: 60_000,
    include: ["tests/npm-staging.integration.ts"],
    passWithNoTests: false,
    sequence: { concurrent: false },
    testTimeout: 180_000,
  },
});
