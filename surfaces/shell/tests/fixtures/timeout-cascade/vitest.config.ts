import { defineConfig } from "vitest/config";

/**
 * Runs only `cascade.fixture.tsx`, for `tests/react-steps.test.ts` (issue #180). Its first test
 * genuinely times out at this deliberately short limit; the rest must be unaffected.
 */
export default defineConfig({
  test: {
    environment: "happy-dom",
    include: ["tests/fixtures/timeout-cascade/*.fixture.tsx"],
    root: new URL("../../..", import.meta.url).pathname,
    testTimeout: 300,
    hookTimeout: 10_000,
  },
});
