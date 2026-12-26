import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The screens' tests ask for a DOM themselves; the page's own build runs in Node.
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    passWithNoTests: false,
    // As in the shell, whose DOM tests stalled for seconds on a loaded CI runner (issue #180).
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
