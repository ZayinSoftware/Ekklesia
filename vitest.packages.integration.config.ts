import { defineConfig } from "vitest/config";

/** The package train publication suite: the real npm CLI against the npm staging shim and a
 * disposable Verdaccio, run only by `scripts/test-package-publication.sh`, which starts them. */
export default defineConfig({
  test: {
    fileParallelism: false,
    hookTimeout: 60_000,
    include: ["tests/package-publication.integration.ts"],
    passWithNoTests: false,
    sequence: { concurrent: false },
    testTimeout: 180_000,
  },
});
