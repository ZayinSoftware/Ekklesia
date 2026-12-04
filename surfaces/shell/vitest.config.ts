import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "happy-dom",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    passWithNoTests: false,
    // DOM tests that mount the whole shell. Alone the slowest takes about 0.3 s, but on the shared CI
    // runner, while `pnpm verify` and three other jobs saturate its CPUs, one of 0.1 s took 5.7 s and
    // failed at Vitest's 5 s default (issue #180). 20 s is about 3.5 times the worst stall CI has
    // shown, and still fails a genuine hang quickly. Lighter than the 60 s of the suites that spawn
    // Git and bundlers (issue #114); `tests/vitest-timeouts.test.ts` keeps both in place. The hook
    // limit matches: `afterEach` waits for a timed-out test's step still in flight
    // (`tests/support/react-steps.ts`).
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
