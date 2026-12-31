import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The split deploy smoke runs as two parallel jobs to shorten CI (it was one job of about nine minutes,
 * the longest by far). Branch protection requires each half by its own check, so no aggregate job
 * stands for them. What must not change: every check name branch protection requires keeps being
 * reported, and the two halves together do every step the single run did.
 */

interface Job {
  name?: string;
  needs?: string | string[];
  if?: string;
  strategy?: { matrix?: Record<string, string[]> };
  env?: Record<string, string>;
  steps: { run?: string; env?: Record<string, string> }[];
}
const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");
const workflow = async () =>
  (parse(await read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> }).jobs;

/**
 * The checks `main` requires of a pull request: main's ruleset, which the release reads at release
 * time (`mainProtection` in `scripts/release-github.ts`). Kept equal to it by hand.
 */
const REQUIRED_CHECKS = [
  "verify",
  "infrastructure-smoke",
  "migration-smoke",
  "image-build",
  "deploy-smoke (same-origin)",
  "deploy-smoke-split (restarts)",
  "deploy-smoke-split (lifecycle)",
  "release-automation",
  "package-release",
  "package-publication",
  "installer",
  "storage-encryption",
];

/** Retired: the aggregate that stood for both halves until each half was required on its own. */
const RETIRED_CHECKS = ["deploy-smoke (split)"];

/** What GitHub shows a job as: its `name` (or id), plus its matrix value when it has one axis of one or more values. */
function displayedNames(jobs: Record<string, Job>): string[] {
  const names: string[] = [];
  for (const [id, job] of Object.entries(jobs)) {
    const axis = Object.values(job.strategy?.matrix ?? {})[0];
    if (axis === undefined) names.push(job.name ?? id);
    else for (const value of axis) names.push(`${job.name ?? id} (${value})`);
  }
  return names;
}

describe("the CI check names branch protection requires", () => {
  it("all still exist, so no pull request is left waiting on a check that is never reported", async () => {
    const names = displayedNames(await workflow());
    for (const required of REQUIRED_CHECKS) expect(names, required).toContain(required);
  });

  it("reports each half of the split smoke as its own required check, and no aggregate", async () => {
    const jobs = await workflow();
    expect(displayedNames({ "deploy-smoke-split": jobs["deploy-smoke-split"] as Job })).toEqual([
      "deploy-smoke-split (restarts)",
      "deploy-smoke-split (lifecycle)",
    ]);
    // A failed half fails its own required check, so nothing needs to wait on the halves to judge them.
    const names = displayedNames(jobs);
    for (const retired of RETIRED_CHECKS) expect(names, retired).not.toContain(retired);
    for (const [id, job] of Object.entries(jobs)) {
      const needs = job.needs === undefined ? [] : [job.needs].flat();
      expect(needs, id).not.toContain("deploy-smoke-split");
    }
  });

  it("runs every matrix leg to completion: one half failing does not hide the other's result", async () => {
    const strategy = (await workflow())["deploy-smoke-split"]?.strategy as Record<string, unknown>;
    expect(strategy["fail-fast"]).toBe(false);
  });

  it("gives each half its own stack name, so one's cleanup never removes the other's", async () => {
    const env = (await workflow())["deploy-smoke-split"]?.env;
    expect(env?.EKKLESIA_CI_JOB_KEY).toContain("matrix.scenario");
    expect(env?.EKKLESIA_SMOKE_TOPOLOGY).toBe("split");
    expect(env?.EKKLESIA_SMOKE_SCENARIO).toBe("${{ matrix.scenario }}");
  });

  it("lists the long smoke jobs right after verify and its parts, ahead of the short jobs that would take their runner slots", async () => {
    const order = Object.keys(await workflow());
    // `queue-reuse` runs alone first, and every other job waits for it (ADR 0120).
    expect(order.slice(0, 4)).toEqual([
      "queue-reuse",
      "verify-part",
      "verify",
      "deploy-smoke-split",
    ]);
  });
});

describe("the two halves of the split smoke do every step the single run did", () => {
  const STEPS_BY_HALF: Record<"restarts" | "lifecycle", string[]> = {
    restarts: [
      "Restarting the API process with the installed module and data intact",
      "Recreating the API container with the same module storage and database volumes",
    ],
    lifecycle: [
      "Disabling and re-enabling the module through the supported lifecycle command",
      "Removing the module from module storage and restarting: Core runs, its data stays",
      "Reinstalling the exact same package and restarting: the module returns with its previous data",
    ],
  };

  it("matches the workflow's matrix to the scenarios the script accepts", async () => {
    const script = await read("scripts/smoke-deploy.sh");
    const matrix = (await workflow())["deploy-smoke-split"]?.strategy?.matrix?.scenario ?? [];
    expect(matrix).toEqual(["restarts", "lifecycle"]);
    expect(script).toContain("all | restarts | lifecycle | upgrade | released) ;;");
    expect(script).toContain('scenario="${EKKLESIA_SMOKE_SCENARIO:-all}"');
  });

  it("guards each lifecycle step by exactly one half, and the first browser pass by `restarts`", async () => {
    const script = await read("scripts/smoke-deploy.sh");
    const restartsAt = script.indexOf("  if runs_scenario restarts; then\n    step ");
    const lifecycleAt = script.indexOf("  if runs_scenario lifecycle; then");
    expect(restartsAt).toBeGreaterThan(0);
    expect(lifecycleAt).toBeGreaterThan(restartsAt);
    for (const title of STEPS_BY_HALF.restarts) {
      const at = script.indexOf(`step "${title}"`);
      expect(at, title).toBeGreaterThan(restartsAt);
      expect(at, title).toBeLessThan(lifecycleAt);
    }
    for (const title of STEPS_BY_HALF.lifecycle) {
      expect(script.indexOf(`step "${title}"`), title).toBeGreaterThan(lifecycleAt);
    }
    expect(script).toMatch(
      /if runs_scenario restarts; then\n {4}run_browser_checks \|\| fail "browser checks failed\."\n {2}fi/u,
    );
  });

  it("defaults to everything, and refuses a half on the other topology or with the display-device run", async () => {
    const script = await read("scripts/smoke-deploy.sh");
    expect(script).toContain(
      'runs_scenario() { [[ "$scenario" == all || "$scenario" == "$1" ]]; }',
    );
    expect(script).toContain("applies to the split topology only");
    expect(script).toContain("EKKLESIA_SMOKE_DISPLAY_DEVICE runs the whole lifecycle");
  });
});

/**
 * `main` merges through a merge queue (ADR 0110). The queue merges a pull request only when every
 * check `main` requires has passed on the commit it would put on `main`, and every one of those checks
 * comes from this workflow. So the workflow must run when the queue asks for checks, and run there
 * exactly what it runs for a pull request: a required check that is never reported for a merge group
 * leaves the queue waiting until it times out, and a job that skipped itself there would count as
 * passing. The one exception is ADR 0120's: when a pull request run already passed every job on
 * exactly the queue commit's files, each job runs and reports success citing that run, without running
 * its steps again (tests/ci-already-passed.test.ts).
 */
describe("the merge queue gets every check branch protection requires", () => {
  interface Step {
    if?: string;
  }
  interface QueueJob {
    if?: string;
    steps: Step[];
  }
  interface Workflow {
    on: Record<string, { types?: string[]; branches?: string[] } | null>;
    concurrency?: { group?: string };
    jobs: Record<string, QueueJob>;
  }
  const whole = async () => parse(await read(".github/workflows/ci.yml")) as Workflow;

  it("runs when the merge queue asks for checks, as well as for pull requests and for main", async () => {
    const { on } = await whole();
    expect(Object.keys(on).sort()).toEqual(["merge_group", "pull_request", "push"]);
    expect(on.merge_group?.types).toEqual(["checks_requested"]);
    // main's own push run stays: a release counts it as CI evidence (ADR 0108 §3).
    expect(on.push?.branches).toEqual(["main"]);
  });

  it("decides by event only where ADR 0120 lets a merge group reuse a run, so it runs every job a pull request runs", async () => {
    const { jobs } = await whole();
    const conditions = Object.entries(jobs).flatMap(([id, job]) =>
      [job.if, ...job.steps.map((step) => step.if)]
        .filter((condition): condition is string => condition !== undefined)
        .map((condition) => [id, condition] as const),
    );
    expect(conditions.length).toBeGreaterThan(0);
    for (const [id, condition] of conditions) {
      if (id === "queue-reuse" && condition === "github.event_name == 'merge_group'") continue;
      expect(condition, id).not.toMatch(
        /github\.(?:event|event_name|ref|ref_name|head_ref|base_ref)\b/u,
      );
    }
    // Every job runs for a merge group, `queue-reuse` included: none is skipped by event.
    for (const [id, job] of Object.entries(jobs)) {
      expect(job.if ?? "", id).not.toMatch(/github\./u);
    }
    // Nor does anything read a pull request's own details, which a merge group does not have.
    expect(await read(".github/workflows/ci.yml")).not.toMatch(
      /github\.(?:event\.pull_request|head_ref|base_ref)\b/u,
    );
  });

  it("keeps each merge group's run apart from every other run: its concurrency group names the ref", async () => {
    // A merge group's ref is new for every group, so one queue run never cancels another's.
    expect((await whole()).concurrency?.group).toMatch(/\$\{\{ github\.ref \}\}/u);
  });
});
