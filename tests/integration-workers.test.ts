import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkIntegrationRun,
  formatRunSummary,
  INTEGRATION_WEIGHTS,
  type IntegrationPlan,
  IntegrationWorkersError,
  MAX_INTEGRATION_WORKERS,
  main,
  planIntegrationWorkers,
  validateConfiguredFiles,
  validateWeights,
  validateWorkerCount,
  type WorkerReport,
  weightsFromReports,
} from "../scripts/integration-workers.ts";

/**
 * The parallel live integration run (issue #298; docs/development/testing.md, "Parallel workers"):
 * how files are planned onto workers, how a finished run is checked, and what the script refuses
 * before it touches Docker. The run's lifecycle against real Docker is proven by
 * scripts/test-integration-workers.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const execFileAsync = promisify(execFile);

function problemsOf(action: () => unknown): readonly string[] {
  try {
    action();
  } catch (error) {
    if (error instanceof IntegrationWorkersError) {
      return error.problems;
    }
    throw error;
  }
  throw new Error("expected an IntegrationWorkersError");
}

const files = ["a.integration.ts", "b.integration.ts", "c.integration.ts", "d.integration.ts"];
const weights = new Map([
  ["a.integration.ts", 10],
  ["b.integration.ts", 9],
  ["c.integration.ts", 2],
  ["d.integration.ts", 1],
]);

function report(
  workdir: string,
  results: readonly { file: string; status?: string; tests?: readonly string[] }[],
): WorkerReport {
  const assertions = results.flatMap((result) => result.tests ?? ["passed"]);
  return {
    numFailedTestSuites: results.filter((result) => (result.status ?? "passed") !== "passed")
      .length,
    numFailedTests: assertions.filter((status) => status === "failed").length,
    numPassedTests: assertions.filter((status) => status === "passed").length,
    numPendingTests: assertions.filter((status) => status === "skipped").length,
    numTodoTests: 0,
    success: results.every((result) => (result.status ?? "passed") === "passed"),
    testResults: results.map((result, index) => ({
      assertionResults: (result.tests ?? ["passed"]).map((status) => ({ status })),
      endTime: 2_000 + index * 1_000,
      name: path.join(workdir, result.file),
      startTime: 1_000 + index * 1_000,
      status: result.status ?? "passed",
    })),
  };
}

describe("planning the parallel integration run", () => {
  it("puts every configured file in exactly one worker, longest first to the least loaded", () => {
    const plan = planIntegrationWorkers(files, weights, 2);
    expect(plan.groups.map((group) => group.files)).toEqual([
      ["a.integration.ts", "d.integration.ts"],
      ["b.integration.ts", "c.integration.ts"],
    ]);
    expect(plan.groups.map((group) => group.expectedSeconds)).toEqual([11, 11]);
    expect(plan.groups.flatMap((group) => group.files).sort()).toEqual([...files].sort());
    expect(plan.files).toEqual(files);
  });

  it("gives one input one plan, whatever order the weights were read in", () => {
    const reversed = new Map([...weights].reverse());
    expect(planIntegrationWorkers(files, reversed, 3)).toEqual(
      planIntegrationWorkers(files, weights, 3),
    );
    // Equal weights fall back to path order, and ties to the lowest-numbered worker.
    const even = new Map(files.map((file) => [file, 5]));
    expect(planIntegrationWorkers(files, even, 2).groups.map((group) => group.files)).toEqual([
      ["a.integration.ts", "c.integration.ts"],
      ["b.integration.ts", "d.integration.ts"],
    ]);
  });

  it("never plans a worker without files, and needs no weights for one worker", () => {
    expect(planIntegrationWorkers(files.slice(0, 2), weights, 8).groups).toHaveLength(2);
    const serial = planIntegrationWorkers(files, undefined, 1);
    expect(serial.groups).toEqual([{ expectedSeconds: 4, files, worker: 1 }]);
    expect(problemsOf(() => planIntegrationWorkers(files, undefined, 2))).toEqual([
      `${INTEGRATION_WEIGHTS} is required to plan more than one worker.`,
    ]);
  });

  it("refuses worker counts outside 1 to the maximum", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, MAX_INTEGRATION_WORKERS + 1]) {
      expect(problemsOf(() => validateWorkerCount(bad))).toHaveLength(1);
    }
    expect(validateWorkerCount(MAX_INTEGRATION_WORKERS)).toBe(MAX_INTEGRATION_WORKERS);
  });

  it("refuses a configuration a filter could not select exactly", () => {
    expect(problemsOf(() => validateConfiguredFiles(["core/tests/*.integration.ts"]))).toEqual([
      "core/tests/*.integration.ts: not an explicit relative path; parallel workers need one per file.",
    ]);
    expect(
      problemsOf(() => validateConfiguredFiles(["a.integration.ts", "a.integration.ts"])),
    ).toEqual(["a.integration.ts: configured more than once."]);
    expect(
      problemsOf(() => validateConfiguredFiles(["x/a.integration.ts", "y/x/a.integration.ts"])),
    ).toEqual([
      "x/a.integration.ts: contained in y/x/a.integration.ts, so a filter for it would select both.",
    ]);
    expect(problemsOf(() => validateConfiguredFiles(["/abs/a.integration.ts"]))).toHaveLength(1);
    expect(problemsOf(() => validateConfiguredFiles(["../a.integration.ts"]))).toHaveLength(1);
    expect(problemsOf(() => validateConfiguredFiles([]))).toEqual([
      "The integration configuration selects no files.",
    ]);
  });

  it("refuses weights that do not cover exactly the configured files", () => {
    expect(
      problemsOf(() =>
        validateWeights(["a.integration.ts", "b.integration.ts"], {
          "a.integration.ts": 0,
          "z.integration.ts": 3,
        }),
      ),
    ).toEqual([
      `a.integration.ts: no expected seconds in ${INTEGRATION_WEIGHTS}.`,
      `b.integration.ts: no expected seconds in ${INTEGRATION_WEIGHTS}.`,
      `z.integration.ts: in ${INTEGRATION_WEIGHTS} but not configured.`,
    ]);
    expect(problemsOf(() => validateWeights(files, []))).toHaveLength(1);
  });
});

describe("checking a finished parallel run", () => {
  const workdir = "/work";
  const plan: IntegrationPlan = planIntegrationWorkers(files, weights, 2);
  const good = () =>
    new Map<number, WorkerReport | undefined>([
      [
        1,
        report(workdir, [
          { file: "a.integration.ts" },
          { file: "d.integration.ts", tests: ["skipped"] },
        ]),
      ],
      [2, report(workdir, [{ file: "b.integration.ts" }, { file: "c.integration.ts" }])],
    ]);

  it("passes when every file ran once, in its planned worker, and passed or was skipped", () => {
    const summary = checkIntegrationRun(files, plan, good(), workdir);
    expect(summary).toMatchObject({
      files: 4,
      passedFiles: 3,
      passedTests: 3,
      skippedFiles: 1,
      skippedTests: 1,
    });
    expect(formatRunSummary(summary)).toContain("every selected file ran exactly once");
  });

  it("fails a missing worker", () => {
    const reports = good();
    reports.set(2, undefined);
    expect(problemsOf(() => checkIntegrationRun(files, plan, reports, workdir))).toEqual([
      "Worker 2 wrote no report: it did not finish.",
    ]);
  });

  it("fails an omitted file, a file in the wrong worker, and a file run twice", () => {
    const reports = good();
    reports.set(1, report(workdir, [{ file: "a.integration.ts" }, { file: "b.integration.ts" }]));
    expect(problemsOf(() => checkIntegrationRun(files, plan, reports, workdir))).toEqual([
      "b.integration.ts: ran in worker 1, which was not planned to run it.",
      "d.integration.ts: planned for worker 1, but it did not run.",
      "b.integration.ts: ran 2 times (workers 1, 2).",
    ]);
  });

  it("fails a failed test, a file that did not load, and a worker that reported failure", () => {
    const reports = good();
    reports.set(
      2,
      report(workdir, [
        { file: "b.integration.ts", tests: ["passed", "failed"] },
        { file: "c.integration.ts", status: "failed", tests: [] },
      ]),
    );
    expect(problemsOf(() => checkIntegrationRun(files, plan, reports, workdir))).toEqual([
      "Worker 2 reported failure.",
      "Worker 2 reported failed tests or suites.",
      "c.integration.ts: did not pass in worker 2.",
    ]);
  });

  it("fails a plan that does not hold the configuration exactly", () => {
    const short: IntegrationPlan = {
      files,
      groups: [plan.groups[0] as IntegrationPlan["groups"][0]],
    };
    const reports = good();
    reports.delete(2);
    expect(problemsOf(() => checkIntegrationRun(files, short, reports, workdir))).toEqual([
      "The plan does not hold every configured file exactly once.",
      "b.integration.ts: configured, but no worker ran it.",
      "c.integration.ts: configured, but no worker ran it.",
    ]);
  });

  it("derives refreshed weights from a run's reports", () => {
    expect(weightsFromReports(files, [...good().values()] as WorkerReport[], workdir)).toEqual({
      "a.integration.ts": 1,
      "b.integration.ts": 1,
      "c.integration.ts": 1,
      "d.integration.ts": 1,
    });
  });
});

describe("the repository's own parallel integration configuration", () => {
  it("holds an expected time for exactly the configured suites", async () => {
    const config = await readFile(
      path.join(repositoryRoot, "vitest.migrations.integration.config.ts"),
      "utf8",
    );
    const configured = [...config.matchAll(/"([^"]+\.integration\.ts)"/gu)].map(
      (match) => match[1] as string,
    );
    const parsed = JSON.parse(
      await readFile(path.join(repositoryRoot, INTEGRATION_WEIGHTS), "utf8"),
    );
    expect(Object.keys(parsed).sort()).toEqual([...configured].sort());
    const validated = validateWeights(validateConfiguredFiles(configured), parsed);
    for (let workers = 1; workers <= MAX_INTEGRATION_WORKERS; workers++) {
      const plan = planIntegrationWorkers(configured, validated, workers);
      expect(plan.groups.flatMap((group) => group.files).sort()).toEqual([...configured].sort());
    }
  });

  it("plans and writes a worker's file list from the command line", async () => {
    const out = await mkdtemp(path.join(tmpdir(), "ekklesia-plan-"));
    try {
      const status = await main([
        "plan",
        "--workdir",
        repositoryRoot,
        "--workers",
        "3",
        "--out",
        out,
      ]);
      expect(status).toBe(0);
      expect((await readFile(path.join(out, "workers"), "utf8")).trim()).toBe("3");
      const listed = (
        await Promise.all(
          [1, 2, 3].map(async (worker) =>
            readFile(path.join(out, `worker-${worker}.files`), "utf8"),
          ),
        )
      )
        .flatMap((text) => text.trim().split("\n"))
        .sort();
      const plan = JSON.parse(
        await readFile(path.join(out, "plan.json"), "utf8"),
      ) as IntegrationPlan;
      expect(listed).toEqual([...plan.files].sort());
      expect(
        await main(["plan", "--workdir", repositoryRoot, "--workers", "0", "--out", out]),
      ).toBe(1);
      expect(await main(["bogus", "--workdir", repositoryRoot])).toBe(2);
    } finally {
      await rm(out, { force: true, recursive: true });
    }
  });
});

describe("the integration script's worker setting", () => {
  const temporary: string[] = [];
  afterEach(async () => {
    for (const directory of temporary.splice(0)) {
      await rm(directory, { force: true, recursive: true });
    }
  });

  /** Runs the script with stand-ins for docker and pnpm that only record being called. */
  async function run(environment: Record<string, string>, ...arguments_: string[]) {
    const bin = await mkdtemp(path.join(tmpdir(), "ekklesia-workers-bin-"));
    temporary.push(bin);
    const calls = path.join(bin, "calls");
    for (const tool of ["docker", "pnpm"]) {
      await writeFile(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >>"${calls}"\nexit 97\n`);
      await chmod(path.join(bin, tool), 0o755);
    }
    try {
      await execFileAsync(
        "bash",
        [path.join(repositoryRoot, "scripts/test-migrations-integration.sh"), ...arguments_],
        {
          env: { ...process.env, ...environment, PATH: `${bin}:${process.env.PATH ?? ""}` },
        },
      );
      return { calls: await readFile(calls, "utf8").catch(() => ""), code: 0, stderr: "" };
    } catch (error) {
      const failed = error as { code?: number; stderr?: string };
      return {
        calls: await readFile(calls, "utf8").catch(() => ""),
        code: failed.code ?? -1,
        stderr: failed.stderr ?? "",
      };
    }
  }

  it("refuses an invalid worker count before it touches Docker", async () => {
    for (const value of ["0", "-1", "abc", "2.5", "01", "9", " 3"]) {
      const result = await run({ EKKLESIA_INTEGRATION_WORKERS: value });
      expect(result.code, value).toBe(2);
      expect(result.stderr, value).toContain(
        "EKKLESIA_INTEGRATION_WORKERS must be a whole number from 1 to 8.",
      );
      expect(result.calls, value).toBe("");
    }
  });

  it("runs a targeted run on one worker, and says so when more were asked for", async () => {
    const result = await run({ EKKLESIA_INTEGRATION_WORKERS: "4" }, "core/tests/x.integration.ts");
    expect(result.stderr).toContain("A targeted run (with arguments) uses one worker");
    // It went on to the Docker checks (the stand-in fails them), so the value was accepted.
    expect(result.calls).toContain("docker compose version");
  });
});

describe("the worker lifecycle self-test's diagnostics (#347)", () => {
  it("describes leftovers by type, name, creation time and state only, and the run's cleanup lines", async () => {
    const script = await readFile(
      path.join(repositoryRoot, "scripts", "test-integration-workers.sh"),
      "utf8",
    );
    const start = script.indexOf("describe_leftovers() {");
    const describeLeftovers = script.slice(start, script.indexOf("\n}\n", start));
    expect(start).toBeGreaterThan(0);
    // Labels, names, times and states: never an environment, a command, or other configuration.
    for (const format of describeLeftovers.match(/--format '[^']*'/gu) ?? []) {
      expect(format, format).not.toMatch(/Env|Config\.|Command|Args|Cmd|Mounts|Options|Driver/u);
    }
    // From the run's log, only its own fixed cleanup messages.
    expect(describeLeftovers).toContain(
      "grep -E '^Removed [0-9]+ integration stack|cleanup failed' \"$log\"",
    );
    // Every clean check describes what it found before it fails; diagnostics change no pass condition.
    const assertClean = script.slice(script.indexOf("assert_clean() {"));
    expect(assertClean.indexOf("describe_leftovers")).toBeLessThan(assertClean.indexOf("fail "));
    expect(script).toContain("if ((remaining > 0)); then\n    describe_leftovers");
    // The cancellation cases record when they signalled and when the run exited.
    expect(script.match(/case_timing="signalled /gu)?.length).toBe(2);
  });
});
