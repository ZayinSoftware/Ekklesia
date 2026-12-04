import { defineConfig } from "vitest/config";

/** The package train publication suite, run only by `scripts/test-package-publication.sh` against
 * the disposable Gitea it starts. */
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
