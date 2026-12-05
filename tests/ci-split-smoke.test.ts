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
 * The checks `main` requires of a pull request: branch protection, which the release guard reads at
 * release time (`requiredContexts` in `scripts/release.ts`). Kept equal to it by hand.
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

/** What Gitea shows a job as: its `name` (or id), plus its matrix value when it has one axis of one or more values. */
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

  it("lists the long smoke jobs right after verify, ahead of the short jobs that would take their runner slots", async () => {
    const order = Object.keys(await workflow());
    expect(order.slice(0, 2)).toEqual(["verify", "deploy-smoke-split"]);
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
    expect(script).toContain("all | restarts | lifecycle | upgrade) ;;");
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
