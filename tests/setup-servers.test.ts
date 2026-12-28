import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The guided setup's acceptance runs (scripts/test-setup-servers.sh) need virtual machines, which this
 * suite has none of. What it can keep true is what they are run with, and that they can do nothing but run.
 */
const read = (file: string): Promise<string> => readFile(path.join(repositoryRoot, file), "utf8");

interface Workflow {
  jobs: Record<
    string,
    {
      permissions: Record<string, string>;
      steps: { if?: string; name?: string; run?: string; uses?: string }[];
      strategy: { matrix: { run: string[] } };
    }
  >;
  on: Record<string, unknown>;
  permissions: Record<string, string>;
}
const workflow = async (): Promise<Workflow> =>
  parse(await read(".github/workflows/setup-servers.yml")) as Workflow;

describe("the guided setup's acceptance runs", () => {
  it("go through every run that the script knows", async () => {
    const script = await read("scripts/test-setup-servers.sh");
    const known = /^case "\$\{1:-\}" in\n([a-z |]+)\) scenario=/mu.exec(script)?.[1];
    expect((await workflow()).jobs.servers?.strategy.matrix.run).toEqual(known?.split(" | "));
    const told = spawnSync("bash", ["scripts/test-setup-servers.sh", "something-else"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });
    expect(told).toMatchObject({
      status: 2,
      stderr: expect.stringContaining("replace | move | upgrade"),
    });
  });

  it("run every night, by hand, and when they change themselves, with read access alone", async () => {
    const { jobs, on, permissions } = await workflow();
    expect(Object.keys(on).sort()).toEqual(["pull_request", "schedule", "workflow_dispatch"]);
    // No other pull request waits for them.
    const { paths } = on.pull_request as { paths: string[] };
    expect(paths).toContain("surfaces/setup/scripts/person.mjs");
    for (const own of paths) {
      expect(own).toMatch(/setup-(?:servers|release|lab)|person\.mjs$/u);
    }
    expect(permissions).toEqual({});
    expect(Object.keys(jobs)).toEqual(["release", "servers"]);
    for (const { permissions: granted } of Object.values(jobs)) {
      expect(granted).toEqual({ contents: "read" });
    }
    expect(await read(".github/workflows/setup-servers.yml")).not.toMatch(/secrets\.|id-token/u);
  });

  it("take every tool from Ubuntu's own archive, and leave nothing behind (#204)", async () => {
    const steps = (await workflow()).jobs.servers?.steps ?? [];
    const lines = steps.flatMap(({ run = "" }) => run.split("\n"));
    const installs = lines.filter((line) => /\bapt-get\b/u.test(line));
    expect(installs).toHaveLength(2);
    for (const line of installs) {
      expect(line).toMatch(/^sudo apt-get "\$\{apt_sources\[@\]\}" (update|install) /u);
    }
    expect(steps.at(-1)).toMatchObject({ if: "always()", run: "bash scripts/ci-sweep.sh --job" });
  });

  it("start servers and storage from what is pinned, and name everything as this run's", async () => {
    const lab = await read("scripts/lib/setup-lab.sh");
    expect(lab).toMatch(
      /^lab_server_image=https:\/\/cloud-images\.ubuntu\.com\/releases\/\S+\/release-\d{8}\/\S+\.img$/mu,
    );
    expect(lab).toMatch(/^lab_server_digest=[0-9a-f]{64}$/mu);
    // What the stand-in for GitHub changes in a release's installer, and what is changed on the server that
    // is upgraded: each is one line of the shipped code.
    const once = async (file: string, line: RegExp) =>
      expect((await read(file)).match(line), `${file}: ${line}`).toHaveLength(1);
    await once("deploy/scripts/release-authorization.mjs", /^ {4}"--format",$/gmu);
    await once(
      "deploy/ekklesia-install",
      /^ {4}"\$\{options\[@\]\}" --entrypoint node "\$node_image" \/run\/release\//gmu,
    );
    expect(await read("scripts/setup-lab-storage.Dockerfile")).toMatch(
      /^FROM ubuntu:24\.04@sha256:[0-9a-f]{64}$/mu,
    );
    const made = [...lab.matchAll(/docker (?:run|build|network create) (?:[^\n]*\\\n)*[^\n]*/gu)];
    expect(made).toHaveLength(7);
    for (const [command] of made) {
      expect(command).toContain('--label "${EKKLESIA_CI_LABEL}=${lab_project}"');
    }
  });
});
