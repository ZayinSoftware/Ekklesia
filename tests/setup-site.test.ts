import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { releasesWithPage } from "../scripts/build-setup-site.ts";
import { repositoryRoot } from "./release-test-support.ts";

const run = promisify(execFile);

describe("which releases have a page of their own (ADR 0135 §4)", () => {
  let root = "";
  const commits: Record<string, string> = {};
  const git = async (...args: string[]) =>
    (
      await run("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], {
        cwd: root,
      })
    ).stdout.trim();
  const commit = async (message: string) => {
    await git("add", "--all");
    await git("commit", "--quiet", "--allow-empty", "--no-gpg-sign", "--message", message);
    return git("rev-parse", "HEAD");
  };
  /** A release commit, as the release workflow makes it: one commit on top of one of main's. */
  const release = async (tag: string) => {
    await git("checkout", "--quiet", "--detach", "main");
    commits[tag] = await commit(`Release ${tag}`);
    await git("tag", tag);
    await git("checkout", "--quiet", "main");
  };

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "setup-site-"));
    await git("init", "--quiet", "--initial-branch", "main");
    await commit("Before the setup page");
    await release("v0.2.11");
    await mkdir(path.join(root, "surfaces", "setup"), { recursive: true });
    await writeFile(path.join(root, "surfaces", "setup", "package.json"), "{}\n");
    await commit("The setup page");
    await release("v0.2.12");
    await release("v0.2.9");
    await release("v0.2.10");
    await git("checkout", "--quiet", "-b", "elsewhere");
    await commit("Not on main");
    commits["v9.9.9"] = await commit("A release of something that was never on main");
    await git("tag", "v9.9.9");
    await git("checkout", "--quiet", "main");
  });
  afterAll(() => rm(root, { force: true, recursive: true }));

  const published = (...tags: string[]) => tags.map((tag_name) => ({ draft: false, tag_name }));

  it("takes each published release whose commit has the page, in order", async () => {
    expect(
      await releasesWithPage(root, published("v0.2.12", "v0.2.11", "v0.2.9", "v0.2.10"), "main"),
    ).toEqual(
      ["0.2.9", "0.2.10", "0.2.12"].map((version) => ({ commit: commits[`v${version}`], version })),
    );
  });

  it("passes over drafts and tags that are no release's", async () => {
    const releases = [
      { draft: true, tag_name: "v0.2.12" },
      ...published("latest", "0.2.12", "v0.2", "v0.2.12-rc.1", "v0.2.12/../x"),
    ];
    expect(await releasesWithPage(root, releases, "main")).toEqual([]);
  });

  it("refuses a release that was not made from main, and one without its tag", async () => {
    await expect(releasesWithPage(root, published("v9.9.9"), "main")).rejects.toThrow(
      "was not made from main",
    );
    await expect(releasesWithPage(root, published("v0.2.13"), "main")).rejects.toThrow("no tag");
  });
});

interface Job {
  if?: string;
  permissions?: Record<string, string>;
  steps: { uses?: string; run?: string }[];
}

describe("the workflow that publishes the page", () => {
  const text = () =>
    readFile(path.join(repositoryRoot, ".github/workflows/setup-page.yml"), "utf8");
  const workflow = async () =>
    parse(await text()) as {
      on: Record<string, { branches?: string[] } | null>;
      permissions: Record<string, string>;
      jobs: Record<"build" | "deploy", Job>;
    };

  it("publishes main and nothing else", async () => {
    const { jobs, on } = await workflow();
    expect(Object.keys(on).sort()).toEqual(["push", "workflow_dispatch", "workflow_run"]);
    expect(on.push?.branches).toEqual(["main"]);
    expect(jobs.build.if).toContain("github.ref == 'refs/heads/main'");
    expect(await text()).not.toMatch(/head_sha|head_branch|secrets\./u);
  });

  it("gives the job that runs packages' code nothing to write with, and the other no code", async () => {
    const { jobs, permissions } = await workflow();
    expect(permissions).toEqual({});
    expect(Object.keys(jobs)).toEqual(["build", "deploy"]);
    expect(jobs.build.permissions).toEqual({ contents: "read", pages: "read" });
    expect(jobs.deploy.permissions).toEqual({ "id-token": "write", pages: "write" });
    expect(jobs.deploy.steps).toHaveLength(1);
    expect(jobs.deploy.steps[0]?.run).toBeUndefined();
    expect(jobs.deploy.steps[0]?.uses).toMatch(/^actions\/deploy-pages@/u);
  });

  it("publishes only once GitHub Pages is switched on", async () => {
    const { jobs } = await workflow();
    expect(jobs.deploy.if).toBe("needs.build.outputs.published == 'true'");
  });

  it("pins every action by commit", async () => {
    const uses = [...(await text()).matchAll(/uses: (\S+)@(\S+)/gu)];
    expect(uses).toHaveLength(4);
    for (const use of uses) {
      expect(use[2], use[1]).toMatch(/^[0-9a-f]{40}$/u);
    }
  });
});
