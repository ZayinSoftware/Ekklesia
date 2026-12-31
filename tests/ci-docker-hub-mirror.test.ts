import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * Docker Hub limits anonymous pulls per source address, and GitHub's hosted runners share addresses,
 * so a required check could fail for a reason outside the code (#117). Every CI job that uses Docker
 * first points the runner's daemon at a Docker Hub mirror, before anything else touches Docker. The
 * mirror can't change a byte, because every image is pinned by digest (tests/deploy.test.ts holds
 * the Compose files to that), and the daemon falls back to Docker Hub when the mirror can't help.
 */

const execFileAsync = promisify(execFile);
const script = path.join(repositoryRoot, "scripts", "ci-docker-hub-mirror.sh");
const mirrorStep = "bash scripts/ci-docker-hub-mirror.sh";

interface Step {
  uses?: string;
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

/** Runs the script's `--print-merged` mode, which only reads and prints. */
async function merged(input: string): Promise<unknown> {
  const child = execFileAsync("bash", [script, "--print-merged"]);
  child.child.stdin?.end(input);
  return JSON.parse((await child).stdout);
}

describe("CI pulls Docker Hub images through a mirror (#117)", () => {
  it("points every job that uses Docker at the mirror, and no other job", async () => {
    const withMirror = Object.entries(await jobs())
      .filter(([, job]) => job.steps.some((step) => step.run === mirrorStep))
      .map(([id]) => id)
      .sort();
    expect(withMirror).toEqual(
      [
        "deploy-smoke",
        "deploy-smoke-split",
        "image-build",
        "infrastructure-smoke",
        "installer-part",
        "migration-smoke",
        "package-publication",
        "release-automation",
        "storage-part",
      ].sort(),
    );
  });

  it("does it straight after checkout, before any other step can start a container", async () => {
    for (const [id, job] of Object.entries(await jobs())) {
      const at = job.steps.findIndex((step) => step.run === mirrorStep);
      if (at === -1) {
        continue;
      }
      expect(job.steps[at - 1]?.uses, id).toMatch(/^actions\/checkout@[0-9a-f]{40}$/u);
      // Only the notice that a queue run reused a passing run comes first, and it starts nothing
      // (ADR 0120).
      expect(at, id).toBe(2);
      expect(job.steps[0]?.run, id).toMatch(/^echo "Not run again \(ADR 0120\)/u);
      expect(
        job.steps.filter((step) => step.run === mirrorStep),
        id,
      ).toHaveLength(1);
    }
  });

  it("leaves the jobs that never use Docker alone", async () => {
    const all = await jobs();
    for (const id of [
      "verify-part",
      "verify",
      "package-release",
      "installer",
      "storage-encryption",
    ]) {
      expect(
        all[id]?.steps.map((step) => step.run ?? ""),
        id,
      ).not.toContain(mirrorStep);
    }
  });

  it("adds the mirror and keeps every setting the runner's daemon already has", async () => {
    const runner = {
      "exec-opts": ["native.cgroupdriver=cgroupfs"],
      "cgroup-parent": "/actions_job",
    };
    expect(await merged(JSON.stringify(runner))).toEqual({
      ...runner,
      "registry-mirrors": ["https://mirror.gcr.io"],
    });
  });

  it("adds it once, however often it runs, and keeps a mirror already there", async () => {
    const once = await merged(JSON.stringify({ "registry-mirrors": ["https://other.example"] }));
    expect(once).toEqual({
      "registry-mirrors": ["https://other.example", "https://mirror.gcr.io"],
    });
    expect(await merged(JSON.stringify(once))).toEqual(once);
  });

  it("starts from nothing when the runner has no daemon configuration", async () => {
    for (const input of ["", "\n", "null"]) {
      expect(await merged(input), JSON.stringify(input)).toEqual({
        "registry-mirrors": ["https://mirror.gcr.io"],
      });
    }
  });

  it("refuses to reconfigure Docker outside GitHub Actions, changing nothing", async () => {
    const env = { ...process.env };
    delete env.GITHUB_ACTIONS;
    await expect(execFileAsync("bash", [script], { env })).rejects.toMatchObject({
      code: 2,
      stderr: expect.stringContaining("outside GitHub Actions"),
    });
  });

  it("logs in nowhere and reads no secret", async () => {
    const text = await readFile(script, "utf8");
    expect(text).not.toMatch(/docker\s+login|secrets\.|_TOKEN|PASSWORD/u);
  });

  it("gives the installer's own BuildKit builders the same mirror, in CI only", async () => {
    // The script hands the mirror's host name to the job's later steps, once it is configured.
    const text = await readFile(script, "utf8");
    const handed = text.indexOf(
      `printf 'EKKLESIA_TEST_REGISTRY_MIRROR=%s\\n' "\${mirror#https://}" >>"$GITHUB_ENV"`,
    );
    expect(handed).toBeGreaterThan(text.indexOf("the daemon came back without the mirror"));
    // The installer suite writes it where buildx looks when the installer creates a builder.
    const installer = await readFile(
      path.join(repositoryRoot, "deploy", "ekklesia-install"),
      "utf8",
    );
    expect(installer).toContain('export BUILDX_CONFIG="${etc_root}/.buildx"');
    const suite = await readFile(path.join(repositoryRoot, "scripts", "test-installer.sh"), "utf8");
    const block = suite.slice(
      suite.indexOf('if [[ -n "${EKKLESIA_TEST_REGISTRY_MIRROR:-}" ]]; then'),
      suite.indexOf(
        "fi\n",
        suite.indexOf('if [[ -n "${EKKLESIA_TEST_REGISTRY_MIRROR:-}" ]]; then'),
      ),
    );
    expect(block).toContain('put "${etc_root}/.buildx/buildkitd.default.toml"');
    expect(block).toContain(`printf '[registry."docker.io"]\\n  mirrors = ["%s"]\\n'`);
    // Before anything in any part installs: ahead of the first part's block.
    expect(suite.indexOf(block)).toBeLessThan(suite.indexOf("if runs_part "));
    // The name is checked before it reaches the file.
    expect(block.indexOf("=~ ^[a-z0-9]")).toBeLessThan(block.indexOf("put "));
    // The installer itself reads no mirror setting.
    expect(installer).not.toMatch(/EKKLESIA_TEST_REGISTRY_MIRROR|mirror\.gcr\.io|buildkitd/u);
  });
});
