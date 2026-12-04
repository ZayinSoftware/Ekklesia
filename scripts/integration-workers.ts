/**
 * Plans and checks the parallel live integration run (issue #298; docs/development/testing.md,
 * "Parallel workers").
 *
 *   node scripts/integration-workers.ts plan --workdir DIR --workers N --out RUN_DIR
 *   node scripts/integration-workers.ts check --workdir DIR --run RUN_DIR
 *   node scripts/integration-workers.ts weights --workdir DIR --run RUN_DIR
 *
 * `scripts/test-migrations-integration.sh` gives each worker its own disposable PostgreSQL cluster
 * and runs each worker as an ordinary, serial `vitest run` over the files planned for it. A worker
 * is given only its own cluster's endpoint and credentials, so which cluster a suite uses does not
 * depend on how Vitest schedules anything. (Test isolation, not a security boundary.)
 *
 * `plan` splits the files `vitest.migrations.integration.config.ts` selects, deterministically:
 * longest expected time first, each to the worker expected to finish soonest, ties to the lowest
 * worker, using the expected seconds in `scripts/lib/integration-file-weights.json`. Weights only
 * balance the workers; which files run comes from the configuration alone.
 *
 * `check` holds a finished run to the configuration and to the plan: each selected file ran exactly
 * once, in the worker planned for it, and passed or was skipped by its own condition. A worker
 * without a report is a missing worker, and fails the run like a failed test.
 *
 * `weights` prints a refreshed weights file from a run's reports.
 */
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MAX_INTEGRATION_WORKERS = 8;
export const INTEGRATION_CONFIG = "vitest.migrations.integration.config.ts";
export const INTEGRATION_WEIGHTS = "scripts/lib/integration-file-weights.json";

export class IntegrationWorkersError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join("\n"));
    this.name = "IntegrationWorkersError";
    this.problems = problems;
  }
}

export interface IntegrationPlanGroup {
  /** 1-based, as the script and its log name it. */
  readonly worker: number;
  readonly files: readonly string[];
  readonly expectedSeconds: number;
}

export interface IntegrationPlan {
  /** Every selected file, in configuration order. */
  readonly files: readonly string[];
  /** Only workers with at least one file: never more than there are files. */
  readonly groups: readonly IntegrationPlanGroup[];
}

const globCharacters = /[*?[\]{}!]/u;

/**
 * The configured files, validated for planning: explicit relative paths (no globs), each once, and
 * none contained in another. Vitest matches a command-line filter as a substring of a file's path,
 * so one path inside another would also select the other.
 */
export function validateConfiguredFiles(files: readonly unknown[]): readonly string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const file of files) {
    if (typeof file !== "string" || file.trim() === "") {
      problems.push("The integration configuration names a file that is not a path.");
      continue;
    }
    if (globCharacters.test(file) || path.isAbsolute(file) || file.includes("..")) {
      problems.push(`${file}: not an explicit relative path; parallel workers need one per file.`);
      continue;
    }
    if (seen.has(file)) {
      problems.push(`${file}: configured more than once.`);
      continue;
    }
    seen.add(file);
    valid.push(file);
  }
  for (const file of valid) {
    for (const other of valid) {
      if (file !== other && other.includes(file)) {
        problems.push(`${file}: contained in ${other}, so a filter for it would select both.`);
      }
    }
  }
  if (valid.length === 0 && problems.length === 0) {
    problems.push("The integration configuration selects no files.");
  }
  if (problems.length > 0) {
    throw new IntegrationWorkersError(problems);
  }
  return Object.freeze(valid);
}

/** The weights, validated against the configured files: one finite, positive number for each. */
export function validateWeights(
  files: readonly string[],
  weights: unknown,
): ReadonlyMap<string, number> {
  const problems: string[] = [];
  if (typeof weights !== "object" || weights === null || Array.isArray(weights)) {
    throw new IntegrationWorkersError([`${INTEGRATION_WEIGHTS} is not a JSON object.`]);
  }
  const entries = new Map(Object.entries(weights as Record<string, unknown>));
  const result = new Map<string, number>();
  for (const file of files) {
    const value = entries.get(file);
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      problems.push(`${file}: no expected seconds in ${INTEGRATION_WEIGHTS}.`);
    } else {
      result.set(file, value);
    }
  }
  for (const key of entries.keys()) {
    if (!files.includes(key)) {
      problems.push(`${key}: in ${INTEGRATION_WEIGHTS} but not configured.`);
    }
  }
  if (problems.length > 0) {
    throw new IntegrationWorkersError(problems);
  }
  return result;
}

export function validateWorkerCount(workers: number): number {
  if (!Number.isInteger(workers) || workers < 1 || workers > MAX_INTEGRATION_WORKERS) {
    throw new IntegrationWorkersError([
      `The worker count must be a whole number from 1 to ${MAX_INTEGRATION_WORKERS}.`,
    ]);
  }
  return workers;
}

/**
 * Longest expected time first, each file to the worker expected to finish soonest; ties go to the
 * lower-numbered worker, and equal weights are ordered by path, so one input always gives one plan.
 * With one worker there is nothing to balance, and weights are not needed.
 */
export function planIntegrationWorkers(
  files: readonly string[],
  weights: ReadonlyMap<string, number> | undefined,
  requestedWorkers: number,
): IntegrationPlan {
  const workers = Math.min(validateWorkerCount(requestedWorkers), files.length);
  if (workers > 1 && weights === undefined) {
    throw new IntegrationWorkersError([
      `${INTEGRATION_WEIGHTS} is required to plan more than one worker.`,
    ]);
  }
  const weightOf = (file: string) => weights?.get(file) ?? 1;
  const bins = Array.from({ length: workers }, (_, index) => ({
    expected: 0,
    files: [] as string[],
    worker: index + 1,
  }));
  const ordered = [...files].sort((a, b) => weightOf(b) - weightOf(a) || (a < b ? -1 : 1));
  for (const file of ordered) {
    let target = bins[0] as (typeof bins)[number];
    for (const bin of bins) {
      if (bin.expected < target.expected) {
        target = bin;
      }
    }
    target.files.push(file);
    target.expected += weightOf(file);
  }
  return Object.freeze({
    files: Object.freeze([...files]),
    groups: Object.freeze(
      bins.map((bin) =>
        Object.freeze({
          expectedSeconds: Math.round(bin.expected * 10) / 10,
          // Configuration order within a worker, so a worker's file list reads like the config.
          files: Object.freeze(files.filter((file) => bin.files.includes(file))),
          worker: bin.worker,
        }),
      ),
    ),
  });
}

/** The parts of Vitest's JSON report the check reads. */
export interface WorkerReport {
  readonly success?: unknown;
  readonly numFailedTests?: unknown;
  readonly numFailedTestSuites?: unknown;
  readonly numPassedTests?: unknown;
  readonly numPendingTests?: unknown;
  readonly numTodoTests?: unknown;
  readonly testResults?: readonly {
    readonly name?: unknown;
    readonly status?: unknown;
    readonly startTime?: unknown;
    readonly endTime?: unknown;
    readonly assertionResults?: readonly { readonly status?: unknown }[];
  }[];
}

export interface WorkerSummary {
  readonly worker: number;
  readonly files: number;
  readonly passedFiles: number;
  readonly skippedFiles: number;
  readonly passedTests: number;
  readonly skippedTests: number;
  readonly seconds: number;
}

export interface RunSummary {
  readonly workers: readonly WorkerSummary[];
  readonly files: number;
  readonly passedFiles: number;
  readonly skippedFiles: number;
  readonly passedTests: number;
  readonly skippedTests: number;
}

const skippedStatuses = new Set(["skipped", "pending", "todo"]);
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * Holds a finished run to the configuration and the plan. Every problem is collected, so one failed
 * check names everything that went wrong, not only the first thing.
 */
export function checkIntegrationRun(
  configuredFiles: readonly string[],
  plan: IntegrationPlan,
  reports: ReadonlyMap<number, WorkerReport | undefined>,
  workdir: string,
): RunSummary {
  const problems: string[] = [];
  const planned = plan.groups.flatMap((group) => group.files);
  const sortedPlanned = [...planned].sort();
  const sortedConfigured = [...configuredFiles].sort();
  if (
    sortedPlanned.length !== sortedConfigured.length ||
    sortedPlanned.some((file, index) => file !== sortedConfigured[index])
  ) {
    problems.push("The plan does not hold every configured file exactly once.");
  }

  const ranIn = new Map<string, number[]>();
  const summaries: WorkerSummary[] = [];
  for (const group of plan.groups) {
    const report = reports.get(group.worker);
    if (report === undefined || !Array.isArray(report.testResults)) {
      problems.push(`Worker ${group.worker} wrote no report: it did not finish.`);
      continue;
    }
    if (report.success !== true) {
      problems.push(`Worker ${group.worker} reported failure.`);
    }
    if (count(report.numFailedTests) > 0 || count(report.numFailedTestSuites) > 0) {
      problems.push(`Worker ${group.worker} reported failed tests or suites.`);
    }
    let passedFiles = 0;
    let skippedFiles = 0;
    let first = Number.POSITIVE_INFINITY;
    let last = 0;
    const reported = new Set<string>();
    for (const result of report.testResults) {
      const name =
        typeof result.name === "string"
          ? path.relative(workdir, result.name).split(path.sep).join("/")
          : "";
      if (reported.has(name)) {
        problems.push(`${name}: reported twice by worker ${group.worker}.`);
      }
      reported.add(name);
      ranIn.set(name, [...(ranIn.get(name) ?? []), group.worker]);
      if (!group.files.includes(name)) {
        problems.push(`${name}: ran in worker ${group.worker}, which was not planned to run it.`);
      }
      if (result.status !== "passed") {
        problems.push(`${name}: did not pass in worker ${group.worker}.`);
      }
      const assertions: readonly { readonly status?: unknown }[] = Array.isArray(
        result.assertionResults,
      )
        ? result.assertionResults
        : [];
      if (
        assertions.length > 0 &&
        assertions.every((assertion) => skippedStatuses.has(String(assertion.status)))
      ) {
        skippedFiles += 1;
      } else {
        passedFiles += 1;
      }
      if (typeof result.startTime === "number") first = Math.min(first, result.startTime);
      if (typeof result.endTime === "number") last = Math.max(last, result.endTime);
    }
    for (const file of group.files) {
      if (!reported.has(file)) {
        problems.push(`${file}: planned for worker ${group.worker}, but it did not run.`);
      }
    }
    summaries.push(
      Object.freeze({
        files: reported.size,
        passedFiles,
        passedTests: count(report.numPassedTests),
        seconds: Number.isFinite(first) && last > first ? Math.round(last - first) / 1000 : 0,
        skippedFiles,
        skippedTests: count(report.numPendingTests) + count(report.numTodoTests),
        worker: group.worker,
      }),
    );
  }
  for (const [file, workers] of ranIn) {
    if (workers.length > 1) {
      problems.push(`${file}: ran ${workers.length} times (workers ${workers.join(", ")}).`);
    }
  }
  for (const file of configuredFiles) {
    if (!ranIn.has(file) && planned.includes(file)) {
      // Already named above for its worker; this only guards the configuration's own list.
      continue;
    }
    if (!ranIn.has(file)) {
      problems.push(`${file}: configured, but no worker ran it.`);
    }
  }
  if (problems.length > 0) {
    throw new IntegrationWorkersError([...new Set(problems)]);
  }
  const sum = (key: keyof Omit<WorkerSummary, "worker" | "seconds">) =>
    summaries.reduce((total, summary) => total + summary[key], 0);
  return Object.freeze({
    files: sum("files"),
    passedFiles: sum("passedFiles"),
    passedTests: sum("passedTests"),
    skippedFiles: sum("skippedFiles"),
    skippedTests: sum("skippedTests"),
    workers: Object.freeze(summaries),
  });
}

export function formatRunSummary(summary: RunSummary): string {
  const lines = [`Integration workers: ${summary.workers.length}, each with its own PostgreSQL.`];
  for (const worker of summary.workers) {
    lines.push(
      `  worker ${worker.worker}: ${worker.files} files (${worker.passedFiles} passed, ${worker.skippedFiles} skipped), ` +
        `${worker.passedTests + worker.skippedTests} tests (${worker.passedTests} passed, ${worker.skippedTests} skipped), ${worker.seconds.toFixed(1)} s`,
    );
  }
  lines.push(
    `  all: ${summary.files} files (${summary.passedFiles} passed, ${summary.skippedFiles} skipped), ` +
      `${summary.passedTests + summary.skippedTests} tests (${summary.passedTests} passed, ${summary.skippedTests} skipped); ` +
      "every selected file ran exactly once.",
  );
  return lines.join("\n");
}

/** Expected seconds per file from a run's reports, rounded up to a tenth, for the weights file. */
export function weightsFromReports(
  configuredFiles: readonly string[],
  reports: readonly WorkerReport[],
  workdir: string,
): Record<string, number> {
  const measured = new Map<string, number>();
  for (const report of reports) {
    for (const result of report.testResults ?? []) {
      if (typeof result.name !== "string") continue;
      const name = path.relative(workdir, result.name).split(path.sep).join("/");
      const seconds =
        typeof result.startTime === "number" && typeof result.endTime === "number"
          ? (result.endTime - result.startTime) / 1000
          : 0;
      measured.set(name, seconds);
    }
  }
  const weights: Record<string, number> = {};
  for (const file of [...configuredFiles].sort()) {
    weights[file] = Math.max(0.1, Math.ceil((measured.get(file) ?? 1) * 10) / 10);
  }
  return weights;
}

async function loadConfiguredFiles(workdir: string): Promise<readonly string[]> {
  const module = (await import(pathToFileURL(path.join(workdir, INTEGRATION_CONFIG)).href)) as {
    readonly default?: { readonly test?: { readonly include?: unknown } };
  };
  const include = module.default?.test?.include;
  if (!Array.isArray(include)) {
    throw new IntegrationWorkersError([`${INTEGRATION_CONFIG} has no test.include list.`]);
  }
  const files = validateConfiguredFiles(include);
  const missing: string[] = [];
  for (const file of files) {
    try {
      await access(path.join(workdir, file));
    } catch {
      missing.push(`${file}: configured, but there is no such file.`);
    }
  }
  if (missing.length > 0) {
    throw new IntegrationWorkersError(missing);
  }
  return files;
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8"));
}

async function loadWeights(workdir: string, files: readonly string[]) {
  let parsed: unknown;
  try {
    parsed = await readJson(path.join(workdir, INTEGRATION_WEIGHTS));
  } catch {
    return undefined;
  }
  return validateWeights(files, parsed);
}

async function loadReports(run: string, plan: IntegrationPlan) {
  const reports = new Map<number, WorkerReport | undefined>();
  for (const group of plan.groups) {
    try {
      reports.set(
        group.worker,
        (await readJson(path.join(run, `worker-${group.worker}.json`))) as WorkerReport,
      );
    } catch {
      reports.set(group.worker, undefined);
    }
  }
  return reports;
}

function option(arguments_: readonly string[], name: string): string {
  const index = arguments_.indexOf(name);
  const value = index >= 0 ? arguments_[index + 1] : undefined;
  if (value === undefined || value.startsWith("--")) {
    throw new IntegrationWorkersError([`${name} is required.`]);
  }
  return value;
}

export async function main(arguments_: readonly string[]): Promise<number> {
  const [command, ...rest] = arguments_;
  try {
    const workdir = path.resolve(option(rest, "--workdir"));
    const files = await loadConfiguredFiles(workdir);
    if (command === "plan") {
      const workersText = option(rest, "--workers");
      const workers = /^[1-9][0-9]*$/u.test(workersText) ? Number(workersText) : Number.NaN;
      validateWorkerCount(workers);
      const out = option(rest, "--out");
      // Required for more than one worker; with one, only used to print the expected time.
      const weights = await loadWeights(workdir, files);
      const plan = planIntegrationWorkers(files, weights, workers);
      await mkdir(out, { recursive: true });
      await writeFile(path.join(out, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
      for (const group of plan.groups) {
        await writeFile(
          path.join(out, `worker-${group.worker}.files`),
          `${group.files.join("\n")}\n`,
        );
      }
      await writeFile(path.join(out, "workers"), `${plan.groups.length}\n`);
      console.log(
        `Planned ${plan.groups.length} worker(s) for ${files.length} files: ` +
          plan.groups
            .map(
              (group) =>
                `worker ${group.worker} ${group.files.length} files (~${Math.round(group.expectedSeconds)} s)`,
            )
            .join(", "),
      );
      return 0;
    }
    if (command === "check" || command === "weights") {
      const run = option(rest, "--run");
      const plan = (await readJson(path.join(run, "plan.json"))) as IntegrationPlan;
      const reports = await loadReports(run, plan);
      if (command === "weights") {
        const present = [...reports.values()].filter((report) => report !== undefined);
        console.log(JSON.stringify(weightsFromReports(files, present, workdir), null, 2));
        return 0;
      }
      console.log(formatRunSummary(checkIntegrationRun(files, plan, reports, workdir)));
      return 0;
    }
    console.error("usage: integration-workers.ts plan|check|weights --workdir DIR ...");
    return 2;
  } catch (error) {
    if (error instanceof IntegrationWorkersError) {
      console.error(`Integration workers: ${error.problems.length} problem(s):`);
      for (const problem of error.problems) {
        console.error(`  - ${problem}`);
      }
      return 1;
    }
    // Anything unexpected is reported without its message, which could carry a path or a value.
    console.error("Integration workers: the plan or check could not be completed.");
    return 1;
  }
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  process.exitCode = await main(process.argv.slice(2));
}

export const integrationWorkersScript = fileURLToPath(import.meta.url);
