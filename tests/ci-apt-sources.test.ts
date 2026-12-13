import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * A CI job that installs packages takes them from Ubuntu's own archive alone (#204). GitHub's runner
 * image also configures third-party sources, packages.microsoft.com among them; when one of those
 * refuses, a plain `apt-get update` exits 100 and fails the job before any test runs, and in a merge
 * queue run that dequeues the pull request.
 */

interface Step {
  name?: string;
  run?: string;
}
interface Job {
  steps: Step[];
}
const jobs = async () =>
  (
    parse(await readFile(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, Job>;
    }
  ).jobs;

describe("packages in CI come from Ubuntu's own archive (#204)", () => {
  it("never runs apt-get with the runner's every source", async () => {
    const commands = Object.values(await jobs()).flatMap((job) =>
      job.steps.flatMap((step) =>
        (step.run ?? "").split("\n").filter((line) => /\bapt-get\b/u.test(line)),
      ),
    );
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      expect(command).toMatch(/^\s*sudo apt-get "\$\{apt_sources\[@\]\}" (update|install) /u);
    }
  });

  it("names Ubuntu's source alone, and stops if the runner has none", async () => {
    const step = (await jobs())["storage-encryption"]?.steps.find(
      (candidate) => candidate.name === "Install the tools that build the test storage",
    );
    const run = step?.run ?? "";
    expect(run).toContain(
      'apt_sources=(-o "Dir::Etc::sourcelist=/dev/null" -o "Dir::Etc::sourceparts=${ubuntu_only}")',
    );
    expect(run).toContain('cp /etc/apt/sources.list.d/ubuntu.sources "$ubuntu_only/"');
    expect(run.indexOf("test -f /etc/apt/sources.list.d/ubuntu.sources ||")).toBeGreaterThan(-1);
    expect(run.indexOf("test -f /etc/apt/sources.list.d/ubuntu.sources ||")).toBeLessThan(
      run.indexOf("apt-get"),
    );
    // Only what was copied there: nothing else is put in the directory apt reads.
    expect(run.match(/\$ubuntu_only\//gu)).toHaveLength(1);
  });
});
