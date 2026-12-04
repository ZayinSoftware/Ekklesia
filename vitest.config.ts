import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
    },
    include: ["tests/**/*.test.ts"],
    // The release, packaging, and workflow tests spawn Git and other tools; on a loaded shared runner
    // they take several times longer than alone, and the 5 s default failed correct tests at random
    // (issue #114). A hang is still caught.
    testTimeout: 60_000,
    passWithNoTests: false,
  },
});
