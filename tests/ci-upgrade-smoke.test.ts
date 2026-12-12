import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The upgrade-path harness (Stage 2 implementation plan, task 1) is wired into CI where the plan put
 * it: the existing deploy smoke runs an `upgrade` scenario, and the PostgreSQL integration suite runs
 * the in-process upgrade test. Neither adds a job, and neither may quietly stop running.
 */

interface Job {
  strategy?: { matrix?: Record<string, string[]> };
  steps: { name?: string; run?: string; if?: string; env?: Record<string, string> }[];
}
const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");

describe("the upgrade path in CI", () => {
  it("runs the upgrade scenario inside the same-origin deploy smoke job, after the fresh install", async () => {
    const jobs = (parse(await read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> })
      .jobs;
    const job = jobs["deploy-smoke"];
    expect(job?.strategy?.matrix?.topology).toContain("same-origin");
    const runs = job?.steps.map((step) => step.run ?? "") ?? [];
    const fresh = runs.indexOf("bash scripts/smoke-deploy.sh");
    const upgrade = job?.steps.findIndex(
      (step) =>
        step.run === "bash scripts/smoke-deploy.sh" &&
        step.env?.EKKLESIA_SMOKE_SCENARIO === "upgrade",
    );
    expect(fresh).toBeGreaterThanOrEqual(0);
    expect(upgrade).toBeGreaterThan(fresh);
    expect(job?.steps[upgrade ?? 0]?.if).toBe(
      "matrix.topology == 'same-origin' && needs.commit-under-test.outputs.already_passed != 'true'",
    );
    // No job of its own: the runner runs about two jobs at once.
    expect(Object.keys(jobs).some((id) => id.includes("upgrade"))).toBe(false);
  });

  it("restores the frozen fixture before any migration, and installs the pinned Signage release", async () => {
    const script = await read("scripts/smoke-deploy.sh");
    const restore = script.indexOf('<"$upgrade_fixture/database.sql"');
    // The first apply, as the owner role through `migrations` (ADR 0084); `migrate` holds the runtime
    // role and is only ever shown to be refused.
    const firstApply = script.indexOf("migrations node core/dist/cli/apply-migrations.js");
    const conversion = script.indexOf("provision_roles ||", restore);
    expect(restore).toBeGreaterThan(0);
    expect(conversion).toBeGreaterThan(restore);
    expect(firstApply).toBeGreaterThan(conversion);
    expect(script).not.toMatch(
      /run --rm --no-deps migrate node core\/dist\/cli\/apply-migrations\.js >/u,
    );
    expect(script).toContain('upgrade_fixture="core/tests/fixtures/upgrade-0.2.8"');
    expect(script).toContain("$(cat scripts/fixtures/upgrade-0.2.8/signage-0.2.0.sha256)");
    expect(script).toContain('sha256sum -c --quiet "${package_archive}.sha256"');
    // The Better Auth 1.7 predeployment check runs on the restored database.
    expect(script).toContain("group by 1, 2 having count(*) > 1");
  });

  it("runs the in-process upgrade test in the PostgreSQL integration suite", async () => {
    const config = await read("vitest.migrations.integration.config.ts");
    expect(config).toContain('"apps/api/tests/upgrade-0.2.8.integration.ts"');
  });
});
