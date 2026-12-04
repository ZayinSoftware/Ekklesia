import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import {
  bundleRef,
  classifyRelease,
  createReleaseBundle,
  git,
  keepOrAttachRecord,
  maintainersFromFile,
  makeReleaseCommit,
  obtainReleaseCommit,
  type PlanInput,
  planRelease,
  type ReleasePlan,
  ReleaseRefusal,
  recordProblems,
  releaseCommitProblems,
  sha256,
} from "../scripts/release.ts";
import { versionedTreeProblems } from "../scripts/release-version.ts";
import {
  BASE_VERSION,
  CI_CONTEXTS,
  copyVersionedFiles,
  environmentFor,
  type FakeServer,
  greenStatuses,
  runGit,
  type SeededRepository,
  seedRepository,
  startFakeServer,
} from "./release-test-support.ts";

let root: string;
let repository: SeededRepository;
let server: FakeServer;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ekklesia-release-test-"));
  server = await startFakeServer();
});
afterAll(async () => {
  await server.close();
  await rm(root, { force: true, recursive: true });
});
beforeEach(async () => {
  // A fresh history, server state, and checkout for every test: nothing leaks between them.
  repository = await seedRepository(await mkdtemp(path.join(root, "case-")));
  server.state.releases.length = 0;
  server.state.failPaths = {};
  server.state.files = {};
  server.state.requests.length = 0;
  server.state.requiredContexts = CI_CONTEXTS.map((context) => `${context} (pull_request)`);
  server.state.statuses = { [repository.main]: greenStatuses() };
  for (const entry of PUBLIC_PACKAGES)
    server.state.registry[entry.name] = ["0.2.0", "0.2.5", "0.2.6"];
});
afterEach(() => undefined);

const input = (overrides: Partial<PlanInput> = {}): PlanInput => ({
  actor: "Zayin_Admin",
  dryRun: false,
  notes: "",
  prerelease: true,
  ref: "refs/heads/main",
  runId: "42",
  sha: repository.main,
  title: "",
  version: "0.2.8",
  ...overrides,
});

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ReleaseRefusal);
    return (error as Error).message;
  }
  throw new Error("expected the release to be refused");
}

describe("who may release, and from where", () => {
  it("reads a maintainers file: one login a line, comments and blanks ignored", () => {
    expect(maintainersFromFile("# who\nZayin_Admin  # the maintainer\n\n  other \n")).toEqual([
      "Zayin_Admin",
      "other",
    ]);
  });

  it("allows a listed maintainer on main", async () => {
    const plan = await planRelease(environmentFor(server, repository), input());
    expect(plan.mode).toBe("fresh");
    expect(plan.base).toBe(repository.main);
    expect(plan.tag).toBe("v0.2.8");
    expect(plan.branch).toBe("release/v0.2.8");
  });

  it("refuses someone who is not listed, before anything else is read", async () => {
    server.state.requests.length = 0;
    const message = await refusal(
      planRelease(environmentFor(server, repository), input({ actor: "someone-else" })),
    );
    expect(message).toMatch(/"someone-else" is not listed in \.github\/release-maintainers\.txt/u);
  });

  it("refuses an empty actor and a missing maintainers file", async () => {
    expect(
      await refusal(planRelease(environmentFor(server, repository), input({ actor: "" }))),
    ).toMatch(/not listed/u);
    await rm(path.join(repository.checkout, ".github/release-maintainers.txt"));
    expect(await refusal(planRelease(environmentFor(server, repository), input()))).toMatch(
      /not listed/u,
    );
  });

  it("refuses a release from any ref but main", async () => {
    const message = await refusal(
      planRelease(environmentFor(server, repository), input({ ref: "refs/heads/feature/x" })),
    );
    expect(message).toMatch(/runs only on main, not refs\/heads\/feature\/x/u);
    expect(
      await refusal(
        planRelease(environmentFor(server, repository), input({ ref: "refs/pull/3/merge" })),
      ),
    ).toMatch(/runs only on main/u);
  });

  it("lets a dry run be rehearsed on another branch, noting CI it cannot judge there", async () => {
    server.state.statuses = {};
    const plan = await planRelease(
      environmentFor(server, repository),
      input({ dryRun: true, ref: "refs/heads/feature/x" }),
    );
    expect(plan.dryRun).toBe(true);
    expect(plan.warnings.join("\n")).toMatch(/dry run on refs\/heads\/feature\/x/u);
  });

  it("refuses when main has moved since the run checked it out", async () => {
    const message = await refusal(
      planRelease(
        environmentFor(server, repository),
        input({ sha: repository.tags["v0.2.7"] as string }),
      ),
    );
    expect(message).toMatch(/main is at .* but this run checked out/u);
  });
});

describe("which versions may be released", () => {
  it("refuses an invalid version", async () => {
    for (const version of ["v0.2.8", "0.2", "0.2.8-rc.1", ""]) {
      expect(
        await refusal(planRelease(environmentFor(server, repository), input({ version }))),
      ).toMatch(/not a release version/u);
    }
  });

  it("refuses an existing tag, even one that was never published (v0.2.7)", async () => {
    const message = await refusal(
      planRelease(environmentFor(server, repository), input({ version: "0.2.7" })),
    );
    expect(message).toMatch(
      /Tag v0\.2\.7 already exists and no release\/v0\.2\.7 branch records it/u,
    );
  });

  it("refuses a downgrade, and a version that skips ahead", async () => {
    expect(
      await refusal(planRelease(environmentFor(server, repository), input({ version: "0.2.3" }))),
    ).toMatch(/not above the latest known version/u);
    expect(
      await refusal(planRelease(environmentFor(server, repository), input({ version: "0.2.9" }))),
    ).toMatch(/next release of the 0\.2 line is 0\.2\.8/u);
  });

  it("refuses a version that a package already has on the registry without a release branch", async () => {
    server.state.registry["@ekklesia/contracts"] = ["0.2.6", "0.2.8"];
    const message = await refusal(planRelease(environmentFor(server, repository), input()));
    expect(message).toMatch(/@ekklesia\/contracts already has version 0\.2\.8 on the registry/u);
    expect(message).toMatch(/never overwritten/u);
  });

  it("reads the public registry anonymously: a repository-scoped token is refused there", async () => {
    // The fake server answers 401 to any credentialed registry read, as Gitea does for such a token.
    const plan = await planRelease(environmentFor(server, repository), input());
    expect(plan.mode).toBe("fresh");
    expect(server.state.requests.some((entry) => entry.startsWith("GET /registry/"))).toBe(true);
  });

  it("accepts a registry where one package has never been published", async () => {
    delete server.state.registry["@ekklesia/ui"];
    const plan = await planRelease(environmentFor(server, repository), input());
    expect(plan.mode).toBe("fresh");
  });

  it("refuses a version outside main's development line: a new line needs a reviewed pull request", async () => {
    expect(
      await refusal(planRelease(environmentFor(server, repository), input({ version: "0.3.0" }))),
    ).toMatch(/not in the 0\.2 line that main is developed in/u);
  });
});

describe("CI on the commit being released", () => {
  it("refuses a commit whose required checks have not all passed", async () => {
    server.state.statuses[repository.main] = {
      ...greenStatuses(),
      "CI / deploy-smoke-split (restarts) (push)": "failure",
    };
    const message = await refusal(planRelease(environmentFor(server, repository), input()));
    expect(message).toMatch(/"CI \/ deploy-smoke-split \(restarts\) \(push\)" is failure/u);
  });

  it("refuses a commit unless both halves of the split smoke passed, and needs no aggregate check", async () => {
    for (const half of ["restarts", "lifecycle"]) {
      server.state.statuses[repository.main] = {
        ...greenStatuses(),
        [`CI / deploy-smoke-split (${half}) (push)`]: "failure",
      };
      expect(await refusal(planRelease(environmentFor(server, repository), input()))).toContain(
        `"CI / deploy-smoke-split (${half}) (push)" is failure`,
      );
    }
    // Every required check green, and no `deploy-smoke (split)` status at all: nothing is missing.
    server.state.statuses[repository.main] = greenStatuses();
    expect(Object.keys(greenStatuses())).not.toContain("CI / deploy-smoke (split) (push)");
    await expect(planRelease(environmentFor(server, repository), input())).resolves.toBeDefined();
  });

  it("refuses a commit with a required check missing, and one still pending", async () => {
    const statuses = greenStatuses();
    delete statuses["CI / verify (push)"];
    statuses["CI / image-build (push)"] = "pending";
    server.state.statuses[repository.main] = statuses;
    const message = await refusal(planRelease(environmentFor(server, repository), input()));
    expect(message).toMatch(/"CI \/ verify \(push\)" is missing/u);
    expect(message).toMatch(/"CI \/ image-build \(push\)" is pending/u);
  });

  it("derives the checks from what main requires, not from a list in this tool", async () => {
    server.state.requiredContexts = [
      ...server.state.requiredContexts,
      "CI / brand-new-job (pull_request)",
    ];
    const message = await refusal(planRelease(environmentFor(server, repository), input()));
    expect(message).toMatch(/"CI \/ brand-new-job \(push\)" is missing/u);
  });

  it("refuses when main requires nothing to read, rather than assuming CI passed", async () => {
    server.state.requiredContexts = [];
    expect(await refusal(planRelease(environmentFor(server, repository), input()))).toMatch(
      /no required status checks/u,
    );
  });

  it("refuses, with a sanitized message, when the server cannot be read", async () => {
    server.state.failPaths["/api/v1/repos/Zayin/Ekklesia/commits"] = 500;
    const message = await refusal(planRelease(environmentFor(server, repository), input()));
    expect(message).toMatch(
      /CI status could not be read: GET \/api\/v1\/repos\/Zayin\/Ekklesia\/commits\/[0-9a-f]+\/status failed with HTTP 500/u,
    );
    expect(message).not.toContain("test-token-never-printed");
  });

  it("never prints the credential, whatever fails", async () => {
    server.state.failPaths["/registry"] = 503;
    try {
      await planRelease(environmentFor(server, repository), input());
      throw new Error("expected a failure");
    } catch (error) {
      expect((error as Error).message).not.toContain("test-token-never-printed");
      expect((error as Error).message).toMatch(/failed with HTTP 503/u);
    }
  });
});

describe("what state a version is in", () => {
  const base = {
    branchCommit: undefined,
    publishedPackages: [],
    release: undefined,
    tagCommit: undefined,
    version: "0.2.8",
  };

  it("is fresh when nothing of it exists", () => {
    expect(classifyRelease(base)).toEqual({ mode: "fresh" });
  });

  it("resumes a release this automation began: its branch exists", () => {
    expect(classifyRelease({ ...base, branchCommit: "a".repeat(40) })).toEqual({ mode: "resume" });
    expect(
      classifyRelease({
        ...base,
        branchCommit: "a".repeat(40),
        publishedPackages: ["@ekklesia/contracts"],
        release: { draft: true },
        tagCommit: "a".repeat(40),
      }),
    ).toEqual({ mode: "resume" });
  });

  it("refuses a tag, a published release, or published packages it has no record of", () => {
    for (const observed of [
      { ...base, tagCommit: "a".repeat(40) },
      { ...base, release: { draft: false } },
      { ...base, publishedPackages: ["@ekklesia/ui"] },
    ]) {
      expect("problems" in classifyRelease(observed)).toBe(true);
    }
  });

  it("refuses a tag and a branch that disagree: neither is ever moved", () => {
    const result = classifyRelease({
      ...base,
      branchCommit: "a".repeat(40),
      tagCommit: "b".repeat(40),
    });
    expect("problems" in result && result.problems[0]).toMatch(
      /must agree; neither is ever moved/u,
    );
  });

  it("refuses a release that is already complete", () => {
    const result = classifyRelease({
      ...base,
      branchCommit: "a".repeat(40),
      release: { draft: false },
      tagCommit: "a".repeat(40),
    });
    expect("problems" in result && result.problems[0]).toMatch(/already released/u);
  });
});

describe("resuming a release", () => {
  async function recordCommitOnBranch(version: string): Promise<string> {
    const plan = await planRelease(environmentFor(server, repository), input({ version }));
    const result = await makeReleaseCommit(
      environmentFor(server, repository),
      plan,
      path.join(root, "out"),
    );
    await runGit(repository.checkout, [
      "push",
      "--quiet",
      repository.origin,
      `${result.commit}:refs/heads/release/v${version}`,
    ]);
    return result.commit;
  }

  it("resumes from the recorded commit, whose parent it releases", async () => {
    const commit = await recordCommitOnBranch("0.2.8");
    // Main moves on after the release was recorded: the recorded commit still stands.
    await writeFile(path.join(repository.checkout, "later.txt"), "later\n");
    await runGit(repository.checkout, ["add", "later.txt"]);
    await runGit(repository.checkout, [
      "commit",
      "--quiet",
      "-m",
      "Merge pull request 'Later' (#9) from x into main",
    ]);
    await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
    const newMain = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
    server.state.statuses[repository.main] = greenStatuses();

    const plan = await planRelease(environmentFor(server, repository), input({ sha: newMain }));
    expect(plan.mode).toBe("resume");
    expect(plan.existingCommit).toBe(commit);
    expect(plan.base).toBe(repository.main);
  });

  it("finishes after the tag was pushed but the release was never published (a draft)", async () => {
    const commit = await recordCommitOnBranch("0.2.8");
    await runGit(repository.checkout, [
      "push",
      "--quiet",
      repository.origin,
      `${commit}:refs/tags/v0.2.8`,
    ]);
    server.state.releases.push({
      assets: [],
      body: "",
      draft: true,
      id: 1,
      name: "x",
      prerelease: true,
      tag_name: "v0.2.8",
    });
    const plan = await planRelease(environmentFor(server, repository), input());
    expect(plan.mode).toBe("resume");
  });

  it("refuses to resume once the release is published", async () => {
    const commit = await recordCommitOnBranch("0.2.8");
    await runGit(repository.checkout, [
      "push",
      "--quiet",
      repository.origin,
      `${commit}:refs/tags/v0.2.8`,
    ]);
    server.state.releases.push({
      assets: [],
      body: "",
      draft: false,
      id: 1,
      name: "x",
      prerelease: true,
      tag_name: "v0.2.8",
    });
    expect(await refusal(planRelease(environmentFor(server, repository), input()))).toMatch(
      /already released/u,
    );
  });
});

describe("release notes", () => {
  it("uses the notes and title the maintainer typed, with \\n as a new line", async () => {
    const plan = await planRelease(
      environmentFor(server, repository),
      input({ notes: "Line one\\nLine two", title: "Ekklesia v0.2.8 — Smarter Module Navigation" }),
    );
    expect(plan.notes).toEqual({
      body: "Line one\nLine two",
      source: "inputs",
      title: "Ekklesia v0.2.8 — Smarter Module Navigation",
    });
  });

  it("uses a draft release prepared in Gitea, without another pull request", async () => {
    server.state.releases.push({
      assets: [],
      body: "# Written in the Gitea UI\n\nBy a person.",
      draft: true,
      id: 7,
      name: "Ekklesia v0.2.8 — Prepared",
      prerelease: true,
      tag_name: "v0.2.8",
    });
    const plan = await planRelease(environmentFor(server, repository), input());
    expect(plan.notes.source).toBe("draft");
    expect(plan.notes.title).toBe("Ekklesia v0.2.8 — Prepared");
    expect(plan.notes.body).toContain("By a person.");
  });

  it("lets typed notes override a draft's", async () => {
    server.state.releases.push({
      assets: [],
      body: "draft body",
      draft: true,
      id: 7,
      name: "d",
      prerelease: true,
      tag_name: "v0.2.8",
    });
    const plan = await planRelease(environmentFor(server, repository), input({ notes: "typed" }));
    expect(plan.notes.body).toBe("typed");
    expect(plan.notes.source).toBe("inputs");
  });

  it("generates starter notes from merged pull requests since the last PUBLISHED release, and invents nothing", async () => {
    const plan = await planRelease(environmentFor(server, repository), input());
    expect(plan.notes.source).toBe("generated");
    // v0.2.7 was tagged but never published, so its pull request is still part of the next release.
    expect(plan.notes.body).toContain("- Smarter module navigation (#2)");
    expect(plan.notes.body).toContain("- Release automation (#3)");
    expect(plan.notes.body).not.toContain("Prepare 0.2.6");
    expect(plan.notes.body).toContain("Edit this release in Gitea to refine them");
    expect(plan.notes.title).toBe("Ekklesia v0.2.8");
  });

  it("marks the release a pre-release unless told otherwise", async () => {
    expect((await planRelease(environmentFor(server, repository), input())).prerelease).toBe(true);
    expect(
      (await planRelease(environmentFor(server, repository), input({ prerelease: false })))
        .prerelease,
    ).toBe(false);
  });
});

describe("the release commit", () => {
  async function plan(): Promise<ReleasePlan> {
    return planRelease(environmentFor(server, repository), input());
  }

  it("is the base commit plus the version edit and nothing else", async () => {
    const env = environmentFor(server, repository);
    const result = await makeReleaseCommit(env, await plan(), path.join(root, "out-a"));
    // The fixture is a tree that is NOT yet at the version, so this is the edit path (not a commit of
    // main that already carries it).
    expect(result).toMatchObject({ created: true, source: "edit" });
    expect(result.parent).toBe(repository.main);
    expect(result.changed).toHaveLength(15);
    const changed = (
      await runGit(repository.checkout, ["diff", "--name-only", repository.main, result.commit])
    ).split("\n");
    expect(changed).toHaveLength(15);
    expect(changed).toContain("package.json");
    expect(await runGit(repository.checkout, ["show", `${result.commit}:package.json`])).toContain(
      '"version": "0.2.8"',
    );
    expect(
      await runGit(repository.checkout, ["show", `${repository.main}:package.json`]),
    ).toContain('"version": "0.2.0-development"');
    expect(
      await releaseCommitProblems(env, result.commit, "0.2.8", { ancestorOf: repository.main }),
    ).toEqual([]);
  });

  it("changes no ref: nothing is pushed or moved by making it", async () => {
    const env = environmentFor(server, repository);
    const before = await runGit(repository.origin, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
    ]);
    await makeReleaseCommit(env, await plan(), path.join(root, "out-b"));
    expect(
      await runGit(repository.origin, ["for-each-ref", "--format=%(refname) %(objectname)"]),
    ).toBe(before);
    expect(await runGit(repository.checkout, ["status", "--porcelain"])).toBe("");
  });

  async function tampered(
    edit: (directory: string) => Promise<void>,
    parent = repository.main,
  ): Promise<string> {
    const scratch = await mkdtemp(path.join(root, "tamper-"));
    await runGit(repository.checkout, ["worktree", "add", "--quiet", "--detach", scratch, parent]);
    const { applyVersionBump } = await import("../scripts/release-version.ts");
    await applyVersionBump(scratch, "0.2.8");
    await edit(scratch);
    await runGit(scratch, ["add", "--all"]);
    const tree = await runGit(scratch, ["write-tree"]);
    const commit = await runGit(scratch, ["commit-tree", tree, "-p", parent, "-m", "tampered"]);
    await runGit(repository.checkout, ["worktree", "remove", "--force", scratch]);
    return commit;
  }

  it("is refused when it carries anything beyond the version edit", async () => {
    const env = environmentFor(server, repository);
    const commit = await tampered(async (directory) =>
      writeFile(path.join(directory, "smuggled.txt"), "x\n"),
    );
    expect(
      (await releaseCommitProblems(env, commit, "0.2.8", { ancestorOf: repository.main })).join(
        "\n",
      ),
    ).toMatch(/not exactly its parent with the version edit applied/u);
  });

  it("is refused when a package was left at the old version", async () => {
    const env = environmentFor(server, repository);
    const commit = await tampered(async (directory) => {
      const file = path.join(directory, "packages/ui/package.json");
      await writeFile(
        file,
        (await readFile(file, "utf8")).replace('"version": "0.2.8"', '"version": "0.2.6"'),
      );
    });
    const problems = (
      await releaseCommitProblems(env, commit, "0.2.8", { ancestorOf: repository.main })
    ).join("\n");
    expect(problems).toMatch(/@ekklesia\/ui is version 0\.2\.6/u);
  });

  it("is refused when its parent is not in main's history", async () => {
    const env = environmentFor(server, repository);
    const orphan = await runGit(repository.checkout, [
      "commit-tree",
      `${repository.main}^{tree}`,
      "-m",
      "unrelated",
    ]);
    await runGit(repository.checkout, ["update-ref", "refs/heads/offside", orphan]);
    const commit = await tampered(async () => undefined, orphan);
    expect(
      (await releaseCommitProblems(env, commit, "0.2.8", { ancestorOf: repository.main })).join(
        "\n",
      ),
    ).toMatch(/parent .* is not in main's history/u);
  });

  it("is refused when it has two parents (a merge)", async () => {
    const env = environmentFor(server, repository);
    const tree = await runGit(repository.checkout, ["rev-parse", `${repository.main}^{tree}`]);
    const merge = await runGit(repository.checkout, [
      "commit-tree",
      tree,
      "-p",
      repository.main,
      "-p",
      repository.tags["v0.2.7"] as string,
      "-m",
      "merge",
    ]);
    expect(
      await releaseCommitProblems(env, merge, "0.2.8", { ancestorOf: repository.main }),
    ).toEqual([expect.stringMatching(/exactly one parent/u)]);
  });

  it("is made the same way twice from the same base (same tree), so a retry cannot differ in content", async () => {
    const env = environmentFor(server, repository);
    const one = await makeReleaseCommit(env, await plan(), path.join(root, "out-c"));
    const two = await makeReleaseCommit(env, await plan(), path.join(root, "out-d"));
    expect(two.tree).toBe(one.tree);
  });

  it("is verified, not rebuilt, when resuming: a bad recorded commit stops the release", async () => {
    const env = environmentFor(server, repository);
    const bad = await tampered(async (directory) =>
      writeFile(path.join(directory, "smuggled.txt"), "x\n"),
    );
    await runGit(repository.checkout, [
      "push",
      "--quiet",
      repository.origin,
      `${bad}:refs/heads/release/v0.2.8`,
    ]);
    // The recorded commit is verified as soon as the release is planned, not rebuilt or trusted.
    expect(await refusal(planRelease(env, input()))).toMatch(
      /not exactly its parent with the version edit applied/u,
    );
  });
});

describe("a new minor line: a reviewed change moves main's development line, the workflow releases it", () => {
  async function mainAtLine(
    line: string,
    edit?: (directory: string) => Promise<void>,
  ): Promise<string> {
    const { applyVersionBump, developmentVersionOf } = await import(
      "../scripts/release-version.ts"
    );
    await applyVersionBump(repository.checkout, developmentVersionOf(line));
    await edit?.(repository.checkout);
    await runGit(repository.checkout, ["add", "--all"]);
    await runGit(repository.checkout, [
      "commit",
      "--quiet",
      "-m",
      `Merge pull request 'Prepare the ${line} line' (#4) from prepare into main`,
    ]);
    await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
    const sha = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
    server.state.statuses[sha] = greenStatuses();
    return sha;
  }

  it("is refused while main still develops the old line", async () => {
    expect(
      await refusal(planRelease(environmentFor(server, repository), input({ version: "0.3.0" }))),
    ).toMatch(/not in the 0\.2 line/u);
  });

  it("is released by the version edit once main develops the 0.3 line, and main keeps stating 0.3.0-development", async () => {
    const sha = await mainAtLine("0.3");
    const env = environmentFor(server, repository);
    const plan = await planRelease(env, input({ sha, version: "0.3.0" }));
    expect(plan).toMatchObject({ base: sha, mode: "fresh", versionSource: "edit" });
    const result = await makeReleaseCommit(env, plan, path.join(root, "out-line"));
    expect(result).toMatchObject({ created: true, parent: sha, source: "edit" });
    expect(await runGit(repository.checkout, ["show", `${result.commit}:package.json`])).toContain(
      '"version": "0.3.0"',
    );
    expect(await runGit(repository.checkout, ["show", `${sha}:package.json`])).toContain(
      '"version": "0.3.0-development"',
    );
    // Only the next of the new line: never its later patch, and never the old line from it.
    expect(await refusal(planRelease(env, input({ sha, version: "0.3.1" })))).toMatch(
      /next release of the 0\.3 line is 0\.3\.0/u,
    );
    expect(await refusal(planRelease(env, input({ sha, version: "0.2.8" })))).toMatch(
      /not in the 0\.3 line/u,
    );
  });

  it("refuses a main whose files state a release version: main never carries one (ADR 0082)", async () => {
    const { applyVersionBump } = await import("../scripts/release-version.ts");
    await applyVersionBump(repository.checkout, "0.2.8");
    await runGit(repository.checkout, [
      "commit",
      "--quiet",
      "-am",
      "Merge pull request 'Set 0.2.8' (#5) from x into main",
    ]);
    await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
    const sha = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
    server.state.statuses[sha] = greenStatuses();
    expect(
      await refusal(
        planRelease(environmentFor(server, repository), input({ sha, version: "0.2.8" })),
      ),
    ).toMatch(/main does not state a development version/u);
  });

  it("is refused when the line's files do not agree", async () => {
    const sha = await mainAtLine("0.3", async (directory) => {
      const file = path.join(directory, "packages/ui/package.json");
      await writeFile(
        file,
        (await readFile(file, "utf8")).replace(
          '"version": "0.3.0-development"',
          '"version": "0.2.0-development"',
        ),
      );
    });
    const env = environmentFor(server, repository);
    const plan = await planRelease(env, input({ sha, version: "0.3.0" }));
    expect(await refusal(makeReleaseCommit(env, plan, path.join(root, "out-bad")))).toMatch(
      /@ekklesia\/ui .* is version 0\.2\.0-development/u,
    );
  });
});

describe("notes after a release whose commit is not in main's history", () => {
  it("lists only what merged after that release, fetching its objects when the checkout lacks them", async () => {
    const env = environmentFor(server, repository);
    const plan = await planRelease(env, input());
    const made = await makeReleaseCommit(env, plan, path.join(root, "out-notes"));
    // 0.2.8 is released: a tag on the release commit, whose parent is main's tip, and published.
    await runGit(repository.checkout, [
      "push",
      "--quiet",
      repository.origin,
      `${made.commit}:refs/tags/v0.2.8`,
    ]);
    for (const entry of PUBLIC_PACKAGES) server.state.registry[entry.name] = ["0.2.6", "0.2.8"];
    // Main moves on.
    await writeFile(path.join(repository.checkout, "later.txt"), "later\n");
    await runGit(repository.checkout, ["add", "later.txt"]);
    await runGit(repository.checkout, [
      "commit",
      "--quiet",
      "-m",
      "Merge pull request 'Later work' (#9) from x into main",
    ]);
    await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
    const tip = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
    server.state.statuses[tip] = greenStatuses();

    // A fresh checkout, as a workflow run has: it has never seen the release commit.
    const fresh = path.join(root, `fresh-${Date.now()}`);
    await runGit(root, ["clone", "--quiet", "--no-tags", `file://${repository.origin}`, fresh]);
    await runGit(fresh, ["cat-file", "-e", `${made.commit}^{commit}`]).then(
      () => {
        throw new Error("the fresh checkout should not hold the release commit");
      },
      () => undefined,
    );
    expect(made).toMatchObject({ created: true, source: "edit" });
    const later = await planRelease(
      environmentFor(server, repository, { workdir: fresh }),
      input({ sha: tip, version: "0.2.9" }),
    );
    expect(later.notes.source).toBe("generated");
    expect(later.notes.body).toContain("- Later work (#9)");
    expect(later.notes.body).not.toContain("Release automation (#3)");
  });
});

describe("the fixtures do not depend on the version of the checkout the tests run in", () => {
  // The release workflow runs these tests on the release commit, whose files already say the version
  // being released. They must behave exactly as on main.
  async function sourceAt(version: string): Promise<string> {
    const source = await mkdtemp(path.join(root, "source-"));
    await runGit(source, ["init", "--quiet"]);
    await copyVersionedFiles(source);
    const { applyVersionBump } = await import("../scripts/release-version.ts");
    const current = String(
      JSON.parse(await readFile(path.join(source, "package.json"), "utf8")).version,
    );
    if (current !== version) await applyVersionBump(source, version);
    return source;
  }

  it.each([
    ["the release commit being released (0.2.8)", "0.2.8"],
    ["main's own version", BASE_VERSION],
    ["a later release", "0.2.40"],
    ["a minor line's first release", "0.3.0"],
    ["another line's development version", "0.3.0-development"],
    ["a version below the base", "0.1.0"],
  ])("seeds the same base repository from a source at %s", async (_label, version) => {
    const source = await sourceAt(version);
    const seeded = await seedRepository(await mkdtemp(path.join(root, "case-")), { source });
    const manifest = JSON.parse(await readFile(path.join(seeded.checkout, "package.json"), "utf8"));
    expect(manifest.version).toBe(BASE_VERSION);
    expect(await versionedTreeProblems(seeded.checkout, BASE_VERSION)).toEqual([]);
  });

  it("releases 0.2.8 as a fresh version edit even when the checkout already says 0.2.8", async () => {
    const source = await sourceAt("0.2.8");
    const seeded = await seedRepository(await mkdtemp(path.join(root, "case-")), { source });
    server.state.statuses = { [seeded.main]: greenStatuses() };
    const env = environmentFor(server, seeded);
    const plan = await planRelease(env, { ...input(), sha: seeded.main });
    expect(plan).toMatchObject({ mode: "fresh", versionSource: "edit" });
    const made = await makeReleaseCommit(env, plan, path.join(root, "out-shifted"));
    expect(made).toMatchObject({ created: true, source: "edit" });
    expect(made.changed).toHaveLength(15);
    // And the commit is not one the checkout already holds: a fresh clone has never seen it.
    const fresh = path.join(root, `fresh-shifted-${Date.now()}`);
    await runGit(root, ["clone", "--quiet", "--no-tags", `file://${seeded.origin}`, fresh]);
    await expect(runGit(fresh, ["cat-file", "-e", `${made.commit}^{commit}`])).rejects.toThrow();
  });
});

describe("getting the release commit into the publish job's checkout", () => {
  // The prepare job makes the release commit; the publish job starts from a FRESH checkout that has
  // never seen it, and on a fresh release `release/v<version>` does not exist yet. (The first real
  // release failed here: no bundle was made, and the fallback fetched the branch that did not exist.)
  async function prepared() {
    const env = environmentFor(server, repository);
    const plan = await planRelease(env, input());
    const out = await mkdtemp(path.join(root, "handoff-"));
    const made = await makeReleaseCommit(env, plan, out);
    const state = { branch: plan.branch, commit: made.commit, version: plan.version };
    return { made, out, state };
  }
  async function publishCheckout(): Promise<ReturnType<typeof environmentFor>> {
    const fresh = path.join(root, `publish-${Math.random().toString(36).slice(2)}`);
    await runGit(root, ["clone", "--quiet", "--no-tags", `file://${repository.origin}`, fresh]);
    return environmentFor(server, repository, { workdir: fresh });
  }
  const has = (env: ReturnType<typeof environmentFor>, commit: string) =>
    runGit(env.workdir, ["cat-file", "-e", `${commit}^{commit}`]).then(
      () => true,
      () => false,
    );

  it("makes a real, verifiable bundle holding exactly the release commit", async () => {
    const { made, out } = await prepared();
    const bundle = path.join(out, "release.bundle");
    expect(
      await runGit(repository.checkout, ["bundle", "verify", bundle]).then(
        () => true,
        () => false,
      ),
    ).toBe(true);
    const heads = await runGit(repository.checkout, ["bundle", "list-heads", bundle]);
    expect(heads).toBe(`${made.commit} ${bundleRef("0.2.8")}`);
    // The temporary ref that named the commit is gone: nothing is left behind in the checkout.
    expect(await runGit(repository.checkout, ["for-each-ref", "refs/release-bundle"])).toBe("");
  });

  it("brings the commit into a fresh checkout from the bundle when the release branch does not exist", async () => {
    const { made, out, state } = await prepared();
    const env = await publishCheckout();
    expect(await has(env, made.commit)).toBe(false);
    // Fresh release: the server has no release/v0.2.8.
    expect(await runGit(repository.origin, ["for-each-ref", "refs/heads/release"])).toBe("");
    expect(await obtainReleaseCommit(env, state, out, undefined)).toBe("bundle");
    expect(await has(env, made.commit)).toBe(true);
    expect(await runGit(env.workdir, ["rev-parse", `${made.commit}^{tree}`])).toBe(made.tree);
  });

  it("does nothing when the commit is already there", async () => {
    const { made, out, state } = await prepared();
    expect(
      await obtainReleaseCommit(environmentFor(server, repository), state, out, undefined),
    ).toBe("present");
    // Main's own commit (a release of a version main already carries) is in every checkout.
    const mainState = { ...state, commit: repository.main };
    expect(await obtainReleaseCommit(await publishCheckout(), mainState, out, undefined)).toBe(
      "present",
    );
    expect(made.created).toBe(true);
  });

  it("recovers an interrupted release from the branch it already pushed, when there is no bundle", async () => {
    const { made, out, state } = await prepared();
    await rm(path.join(out, "release.bundle"));
    // This checkout was taken before the branch was pushed, so it does not hold the commit.
    const env = await publishCheckout();
    await runGit(repository.checkout, [
      "push",
      "--quiet",
      repository.origin,
      `${made.commit}:refs/heads/${state.branch}`,
    ]);
    expect(await has(env, made.commit)).toBe(false);
    expect(await obtainReleaseCommit(env, state, out, made.commit)).toBe("branch");
    expect(await has(env, made.commit)).toBe(true);
  });

  it("stops with a clear message, and does not fetch a branch that is not there, when neither exists", async () => {
    const { made, out, state } = await prepared();
    await rm(path.join(out, "release.bundle"));
    const env = await publishCheckout();
    const message = await refusal(obtainReleaseCommit(env, state, out, undefined));
    expect(message).toMatch(
      /is not in this checkout, the artifact holds no release\.bundle, and release\/v0\.2\.8 does not exist/u,
    );
    expect(message).not.toMatch(/couldn't find remote ref/u);
    expect(await has(env, made.commit)).toBe(false);
  });

  it("reports a corrupt bundle as a failure, in Git's own words, rather than guessing the branch is absent", async () => {
    const { out, state } = await prepared();
    await writeFile(path.join(out, "release.bundle"), "not a bundle\n");
    const env = await publishCheckout();
    await expect(obtainReleaseCommit(env, state, out, undefined)).rejects.toThrow(
      /git fetch failed/u,
    );
  });

  it("refuses a bundle that carries a different commit than the one that was verified", async () => {
    const { out, state } = await prepared();
    // Another commit under the same ref name: nothing but the verified commit is accepted.
    const other = await runGit(repository.checkout, [
      "commit-tree",
      `${repository.main}^{tree}`,
      "-p",
      repository.main,
      "-m",
      "other",
    ]);
    await createReleaseBundle(
      environmentFor(server, repository),
      { commit: other, parent: repository.main },
      "0.2.8",
      path.join(out, "release.bundle"),
    );
    const env = await publishCheckout();
    expect(await refusal(obtainReleaseCommit(env, state, out, undefined))).toMatch(
      /is not the release commit that was verified/u,
    );
  });

  it("reports an unreachable server as a failure when it has to fetch the branch, never as an absent branch", async () => {
    const { made, out, state } = await prepared();
    await rm(path.join(out, "release.bundle"));
    const env = await publishCheckout();
    const broken = { ...env, gitRemote: path.join(root, "no-such-repository.git") };
    await expect(obtainReleaseCommit(broken, state, out, made.commit)).rejects.toThrow(
      /git fetch failed/u,
    );
    await expect(obtainReleaseCommit(broken, state, out, made.commit)).rejects.not.toThrow(
      /does not exist on the server/u,
    );
  });

  it("does not hide a bundle that cannot be made: the release stops in the prepare job", async () => {
    const env = environmentFor(server, repository);
    const bogus = "0".repeat(40);
    await expect(
      createReleaseBundle(
        env,
        { commit: bogus, parent: repository.main },
        "0.2.8",
        path.join(root, "never.bundle"),
      ),
    ).rejects.toThrow(/git update-ref failed|git bundle failed/u);
    expect(await runGit(repository.checkout, ["for-each-ref", "refs/release-bundle"])).toBe("");
  });
});

describe("the publication record, across retries", () => {
  const state = { commit: "a".repeat(40), manifestSha256: "b".repeat(64), version: "0.2.8" };
  const record = (overrides: Record<string, unknown> = {}) =>
    Buffer.from(
      JSON.stringify({
        packageTrain: {
          manifestSha256: state.manifestSha256,
          revision: state.commit,
          version: state.version,
        },
        ...overrides,
      }),
    );

  it("accepts the tool's record for this release, and refuses anything else", () => {
    expect(recordProblems(record(), state, "x")).toEqual([]);
    for (const bad of [
      record({
        packageTrain: {
          manifestSha256: state.manifestSha256,
          revision: state.commit,
          version: "0.2.7",
        },
      }),
      record({
        packageTrain: {
          manifestSha256: "c".repeat(64),
          revision: state.commit,
          version: state.version,
        },
      }),
      record({
        packageTrain: {
          manifestSha256: state.manifestSha256,
          revision: "d".repeat(40),
          version: state.version,
        },
      }),
      Buffer.from("{}"),
      Buffer.from("not json"),
    ]) {
      expect(recordProblems(bad, state, "x"), String(bad)).toHaveLength(1);
    }
  });

  it("keeps the first record on the release: a rerun's record has other bytes and is not required to match", async () => {
    // The first attempt attached its record; a rerun publishes nothing new, so its record differs.
    const first = record({ completedAt: "first", packages: [{ outcome: "published" }] });
    const rerun = record({ completedAt: "second", packages: [{ outcome: "already-present" }] });
    expect(sha256(first)).not.toBe(sha256(rerun));
    server.state.files["/files/record.json"] = first.toString();
    const release = {
      assets: [
        {
          browser_download_url: `${server.url}/files/record.json`,
          id: 1,
          name: "publication-record.json",
          size: first.length,
        },
      ],
      body: "",
      draft: true,
      id: 3,
      name: "x",
      prerelease: true,
      tag_name: "v0.2.8",
    };
    const env = environmentFor(server, repository);
    expect(await keepOrAttachRecord(env, release, state, rerun)).toBe("kept");
    // With none on the release yet, this run's is attached.
    expect(await keepOrAttachRecord(env, { ...release, assets: [] }, state, rerun)).toBe("attach");
  });

  it("refuses a record on the release that belongs to another release, rather than keeping it", async () => {
    server.state.files["/files/other.json"] = record({
      packageTrain: {
        manifestSha256: state.manifestSha256,
        revision: state.commit,
        version: "0.2.7",
      },
    }).toString();
    const release = {
      assets: [
        {
          browser_download_url: `${server.url}/files/other.json`,
          id: 1,
          name: "publication-record.json",
          size: 1,
        },
      ],
      body: "",
      draft: true,
      id: 3,
      name: "x",
      prerelease: true,
      tag_name: "v0.2.8",
    };
    expect(
      await refusal(
        keepOrAttachRecord(environmentFor(server, repository), release, state, record()),
      ),
    ).toMatch(/publication-record\.json on the release is not the publication record of 0\.2\.8/u);
  });
});

describe("what a failed Git command says", () => {
  it("passes on the server's whole reason for refusing a push, not just its first line", async () => {
    // A server refusing a tag explains itself after a bare "remote:" line.
    const hook = path.join(repository.origin, "hooks", "pre-receive");
    await writeFile(
      hook,
      '#!/bin/sh\necho "" >&2\necho "Forbidden: tag v0.2.8 is protected; only listed users may create it" >&2\necho "token test-token-never-printed" >&2\nexit 1\n',
      { mode: 0o755 },
    );
    const env = environmentFor(server, repository);
    const failure = await git(env, [
      "push",
      "--quiet",
      repository.origin,
      `${repository.main}:refs/tags/v0.2.8`,
    ]).then(
      () => "",
      (error: Error) => error.message,
    );
    expect(failure).toMatch(
      /git push failed: .*Forbidden: tag v0\.2\.8 is protected; only listed users may create it/u,
    );
    expect(failure).not.toContain("test-token-never-printed");
    expect(failure).toContain("***");
  });
});

describe("CI evidence for the commit being released", () => {
  const PULL = CI_CONTEXTS.map((context) => `${context} (pull_request)`);
  const green = (contexts: string[]) =>
    Object.fromEntries(contexts.map((context) => [context, "success"]));

  /** Merges a pull request into main the way Gitea does (a merge commit), and pushes it. `behind` means
   * main moved after the pull request was branched, so the merge is not what the pull request tested. */
  async function mergePullRequest(options: { behind?: boolean; ff?: boolean } = {}) {
    const cwd = repository.checkout;
    await runGit(cwd, ["checkout", "--quiet", "-b", "pr", "main"]);
    await writeFile(path.join(cwd, "pr.txt"), "pr\n");
    await runGit(cwd, ["add", "pr.txt"]);
    await runGit(cwd, ["commit", "--quiet", "-m", "A pull request"]);
    const head = await runGit(cwd, ["rev-parse", "HEAD"]);
    await runGit(cwd, ["checkout", "--quiet", "main"]);
    if (options.behind) {
      await writeFile(path.join(cwd, "other.txt"), "other\n");
      await runGit(cwd, ["add", "other.txt"]);
      await runGit(cwd, [
        "commit",
        "--quiet",
        "-m",
        "Merge pull request 'Another' (#8) from y into main",
      ]);
    }
    await runGit(cwd, [
      "merge",
      "--quiet",
      ...(options.ff
        ? ["--ff-only"]
        : ["--no-ff", "-m", "Merge pull request 'A pull request' (#9) from pr into main"]),
      "pr",
    ]);
    await runGit(cwd, ["push", "--quiet", "origin", "main"]);
    const merged = await runGit(cwd, ["rev-parse", "HEAD"]);
    return { head, merged };
  }
  const planAt = (sha: string) =>
    planRelease(environmentFor(server, repository), { ...input(), sha });
  const statusCalls = () => server.state.requests.filter((entry) => entry.includes("/status"));

  it("accepts the merged pull request's own green run when the merge is byte-identical, without waiting for a push run", async () => {
    const { head, merged } = await mergePullRequest();
    expect(await runGit(repository.checkout, ["rev-parse", `${merged}^{tree}`])).toBe(
      await runGit(repository.checkout, ["rev-parse", `${head}^{tree}`]),
    );
    server.state.statuses = { [head]: green(PULL) }; // nothing at all on the merge commit yet
    const plan = await planAt(merged);
    expect(plan.ciEvidence).toMatch(
      /the pull request's own run on [0-9a-f]{8}, whose files are exactly [0-9a-f]{8}'s/u,
    );
  });

  it("also accepts it while the push run is still going (pending, or only some checks reported)", async () => {
    const { head, merged } = await mergePullRequest();
    server.state.statuses = {
      [head]: green(PULL),
      [merged]: { "CI / verify (push)": "success", "CI / image-build (push)": "pending" },
    };
    expect((await planAt(merged)).ciEvidence).toMatch(/pull request's own run/u);
  });

  it("never overrides a push run that FAILED on the same files: that contradiction needs a person", async () => {
    const { head, merged } = await mergePullRequest();
    server.state.statuses = {
      [head]: green(PULL),
      [merged]: { ...greenStatuses(), "CI / deploy-smoke-split (lifecycle) (push)": "failure" },
    };
    const message = await refusal(planAt(merged));
    expect(message).toMatch(/"CI \/ deploy-smoke-split \(lifecycle\) \(push\)" is failure/u);
    server.state.statuses[merged] = { ...greenStatuses(), "CI / verify (push)": "error" };
    expect(await refusal(planAt(merged))).toMatch(/"CI \/ verify \(push\)" is error/u);
  });

  it("requires the push run when the merge is NOT what the pull request tested (it was behind main)", async () => {
    const { head, merged } = await mergePullRequest({ behind: true });
    expect(await runGit(repository.checkout, ["rev-parse", `${merged}^{tree}`])).not.toBe(
      await runGit(repository.checkout, ["rev-parse", `${head}^{tree}`]),
    );
    server.state.statuses = { [head]: green(PULL) };
    const message = await refusal(planAt(merged));
    expect(message).toMatch(/"CI \/ verify \(push\)" is missing/u);
  });

  it("requires every one of main's checks to have passed on the pull request, not most of them", async () => {
    const { head, merged } = await mergePullRequest();
    for (const broken of [
      { ...green(PULL), "CI / package-publication (pull_request)": "failure" },
      { ...green(PULL), "CI / verify (pull_request)": "pending" },
      Object.fromEntries(
        Object.entries(green(PULL)).filter(
          ([context]) => context !== "CI / image-build (pull_request)",
        ),
      ),
    ]) {
      server.state.statuses = { [head]: broken };
      expect(await refusal(planAt(merged))).toMatch(/CI has not passed on/u);
    }
  });

  it("accepts a fast-forwarded main whose own commit carries the pull request's results", async () => {
    const { merged } = await mergePullRequest({ ff: true });
    server.state.statuses = { [merged]: green(PULL) };
    expect((await planAt(merged)).ciEvidence).toMatch(/the pull request's own run on [0-9a-f]{8}/u);
  });

  it("asks nothing more of a commit whose own push run is green", async () => {
    server.state.requests.length = 0;
    const plan = await planAt(repository.main);
    expect(plan.ciEvidence).toBe(`the push run on ${repository.main.slice(0, 8)}`);
    expect(statusCalls()).toHaveLength(1);
  });

  it("does not trust an ordinary commit with no results at all", async () => {
    server.state.statuses = {};
    expect(await refusal(planAt(repository.main))).toMatch(/"CI \/ verify \(push\)" is missing/u);
  });

  it("does not take another commit's green run for this one's: only a parent with identical files counts", async () => {
    const { merged } = await mergePullRequest();
    // Green results on an unrelated commit (the old main) must not stand in for the merge.
    server.state.statuses = { [repository.main]: green(PULL) };
    expect(await refusal(planAt(merged))).toMatch(/CI has not passed on/u);
  });
});

describe("hashing", () => {
  it("is SHA-256 of the bytes", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(CI_CONTEXTS).toHaveLength(11);
  });
});
