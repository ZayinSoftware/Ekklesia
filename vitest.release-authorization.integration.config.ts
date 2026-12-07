import { defineConfig } from "vitest/config";

/** The release authorization's verifier, with the real pinned GitHub CLI and a test Sigstore
 * instance: run by `pnpm test:release-authorization`, which the release-automation job runs. */
export default defineConfig({
  test: {
    fileParallelism: false,
    hookTimeout: 300_000,
    include: ["tests/release-authorization.integration.ts"],
    passWithNoTests: false,
    testTimeout: 300_000,
  },
});
