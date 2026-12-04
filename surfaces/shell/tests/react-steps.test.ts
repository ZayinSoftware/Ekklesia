import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

/**
 * The guard that keeps one timed-out shell test from failing the tests after it (issue #180).
 *
 * The first part drives the guard directly, as an abandoned test body and the hooks around it would.
 * The last test runs a fixture file through Vitest itself, with the same shared root and remount loop
 * as the real files and a test that genuinely times out, and checks that only that test fails.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shellRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("browser test steps", () => {
  it("runs a step while its test is running", async () => {
    beginSteps();
    let ran = false;
    await act(async () => {
      ran = true;
    });
    await endSteps();
    expect(ran).toBe(true);
  });

  it("refuses a step once its test has ended", async () => {
    beginSteps();
    await endSteps();
    let ran = false;
    await expect(
      act(async () => {
        ran = true;
      }),
    ).rejects.toThrow("already ended");
    expect(ran).toBe(false);
  });

  it("waits for a step in flight, stops it, and only then tears down", async () => {
    beginSteps();
    const order: string[] = [];
    let finish: () => void = () => undefined;
    const abandoned = act(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      order.push("step finished");
    });
    const outcome = abandoned.then(
      () => "continued",
      (error: Error) => error.message,
    );
    const ending = endSteps(() => order.push("teardown"));
    await Promise.resolve();
    expect(order).toEqual([]);
    finish();
    await ending;
    expect(order).toEqual(["step finished", "teardown"]);
    expect(await outcome).toContain("already ended");
  });

  it("ends steps under fake timers, because it never waits on a timer itself", async () => {
    vi.useFakeTimers();
    try {
      beginSteps();
      await act(async () => undefined);
      await endSteps();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the next test's steps run after the last one ended", async () => {
    beginSteps();
    await endSteps();
    beginSteps();
    let ran = false;
    await act(async () => {
      ran = true;
    });
    await endSteps();
    expect(ran).toBe(true);
  });

  it("keeps the tests after a timed-out one independent, in Vitest itself", async () => {
    const vitest = path.join(shellRoot, "node_modules", ".bin", "vitest");
    const { stdout } = await promisify(execFile)(
      vitest,
      ["run", "--config", "tests/fixtures/timeout-cascade/vitest.config.ts", "--reporter=json"],
      { cwd: shellRoot, maxBuffer: 16 * 1024 * 1024 },
    ).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
    const report = JSON.parse(stdout) as {
      testResults: {
        assertionResults: { title: string; status: string; duration?: number }[];
      }[];
    };
    const results = report.testResults.flatMap((file) => file.assertionResults);
    expect(results.map((result) => `${result.status}: ${result.title}`)).toEqual([
      "failed: times out in the middle of remounting the shared root",
      "passed: renders into its own root afterwards",
      "passed: still finds its own screen intact",
      "passed: and so does the one after that",
    ]);
    // It failed by running past the fixture's 300 ms limit: a timeout, not an assertion.
    expect(results[0]?.duration ?? 0).toBeGreaterThanOrEqual(300);
  }, 60_000); // It runs a whole Vitest process: an integration-style test, with its own limit.
});
