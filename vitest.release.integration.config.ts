import { defineConfig } from "vitest/config";

/** The release automation suite, run only by `scripts/test-release-automation.sh`, which starts the
 * disposable Verdaccio behind the npm staging shim and hands it the tree to release. */
export default defineConfig({
  test: {
    fileParallelism: false,
    hookTimeout: 120_000,
    include: ["tests/release.integration.ts"],
    passWithNoTests: false,
    sequence: { concurrent: false },
    testTimeout: 600_000,
  },
});
