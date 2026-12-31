import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AUTHORIZATION_PREDICATE_TYPE,
  AuthorizationError,
} from "../deploy/scripts/release-authorization.mjs";
import {
  PACKAGE_TRAIN_MANIFEST,
  type PackageTrainManifest,
  PUBLIC_PACKAGES,
  tarballName,
} from "../scripts/package-release.ts";
import {
  type Actors,
  AUTHORIZATION_BUNDLE,
  type AuthorizationVerifier,
  abandonRelease,
  artifactProblems,
  authorizationDecision,
  authorizationProblems,
  authorizationRef,
  authorizedFiles,
  belongsProblems,
  bundleRef,
  catchUpEvidence,
  checkFinished,
  claimOf,
  classifyRelease,
  createReleaseBundle,
  EARLIER_RELEASES_FILE,
  earlierAuthorizations,
  earlierReleasesFromFile,
  type Finishing,
  fetchMain,
  finalizeRelease,
  git,
  handedOnProblems,
  heldFile,
  type KeptCopy,
  keepAuthorization,
  keptCopyRuleProblems,
  maintainersFromFile,
  makeLatest,
  makeReleaseCommit,
  obtainReleaseCommit,
  PLAN_FORMAT,
  type PlanInput,
  PROMOTION_RECORD,
  PROVENANCE_RECORD,
  PUBLICATION_RECORD,
  planRelease,
  provenanceProblems,
  pullEvidence,
  pushEvidence,
  RELEASE_MANIFEST,
  type ReleaseEnvironment,
  type ReleaseManifest,
  type ReleasePlan,
  ReleaseRefusal,
  type ReleaseState,
  readKeptCopy,
  readRegistry,
  recordedAuthorizationPath,
  recordedManifestPath,
  recordRelease,
  releaseAuthorizationStatement,
  releaseCommitProblems,
  releaseFiles,
  releaseStates,
  STAGING_EVIDENCE,
  sealRelease,
  sha256,
  spentProblems,
  stagedPackagesSummary,
  subjectChecksums,
  tagsProblem,
  trustedEvidenceSha256,
  UNFINISHED_RELEASES_FILE,
  unavailableProblems,
  unfinishedReleasesFromFile,
  updateFacts,
  verifyAuthorizationRulesets,
} from "../scripts/release.ts";
import {
  anonymousBytes,
  pages,
  type ReleaseObject,
  refPatternMatches,
  releaseRefRulesetProblems,
  request,
  ServerError,
} from "../scripts/release-github.ts";
import { versionedTreeProblems } from "../scripts/release-version.ts";
import { writeReleaseDirectory } from "./package-train-fixture.ts";
import {
  BASE_VERSION,
  type Bench,
  CI_CHECKS,
  ci,
  copyVersionedFiles,
  environmentFor,
  MAINTAINER,
  PINNED_IMAGE,
  REPOSITORY,
  repositoryRoot,
  runGit,
  type SeededRepository,
  StandInRegistry,
  seedRepository,
  standInBundle,
  standInVerifier,
  startBench,
  UPDATE_FACTS,
} from "./release-test-support.ts";

/**
 * The release tool (scripts/release.ts, ADR 0070, ADR 0108) against an in-process fake GitHub with
 * the real repository's rulesets, and a stand-in registry. Never the real GitHub or npm.
 */

let root: string;
let bench: Bench;
let repository: SeededRepository;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ekklesia-release-test-"));
});
afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});
beforeEach(async () => {
  // A fresh GitHub, history, registry and checkout for every test: nothing leaks between them.
  bench = await startBench();
  repository = await seedRepository(bench, await mkdtemp(path.join(root, "case-")));
  ci(bench, repository.main);
});
afterEach(async () => {
  await bench.close();
});

const ACTORS: Actors = { actor: MAINTAINER, triggeringActor: MAINTAINER };

const input = (overrides: Partial<PlanInput> = {}): PlanInput => ({
  ...ACTORS,
  dryRun: false,
  notes: "",
  prerelease: true,
  ref: "refs/heads/main",
  runId: "42",
  sha: repository.main,
  // What the dry run's summary named: the commit this run checks out, unless a test says otherwise.
  sourceCommit: overrides.sha ?? repository.main,
  title: "",
  version: "0.2.11",
  ...overrides,
});

const env = (overrides: Partial<ReleaseEnvironment> = {}) =>
  environmentFor(bench, repository, overrides);
/** The release App's view: a writer, so it sees drafts. */
const appEnv = (overrides: Partial<ReleaseEnvironment> = {}) =>
  env({ token: bench.appToken, ...overrides });
/** An organization owner's view: the only one shown who may bypass a ruleset. */
const adminEnv = () => env({ token: bench.admin });
const VERIFY_RULESETS_HINT = `A repository administrator verifies them with \`node scripts/release.ts rulesets\` and sets the release environment's variable EKKLESIA_RELEASE_AUTHORIZATION_RULESETS to what it prints: see docs/development/releases.md, "Verifying the rulesets".`;

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ReleaseRefusal);
    return (error as Error).message;
  }
  throw new Error("expected the release to be refused");
}

const host = () => bench.origins.web.replace(/^http:\/\//u, "");
const remoteWith = (token: string) => `http://x-access-token:${token}@${host()}/${REPOSITORY}.git`;

/** Pushes `commit` to `ref` as the release App would. */
async function appPush(commit: string, ref: string): Promise<void> {
  await runGit(repository.checkout, [
    "push",
    "--quiet",
    remoteWith(bench.appToken),
    `${commit}:${ref}`,
  ]);
}

/** A reviewed change lands on main (the organization owner plays the reviewers), with green CI. */
async function advanceMain(file: string, title: string, options: { ci?: boolean } = {}) {
  await writeFile(path.join(repository.checkout, file), `${title}\n`);
  await runGit(repository.checkout, ["add", file]);
  await runGit(repository.checkout, ["commit", "--quiet", "-m", `${title} (#9)`]);
  await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
  const sha = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
  if (options.ci !== false) ci(bench, sha);
  return sha;
}

/** The maintainer's record (ADR 0108 §20) lands on main through a reviewed change, with green CI. */
async function recordOnMain(text: string, files: Record<string, Uint8Array> = {}): Promise<string> {
  await writeFile(path.join(repository.checkout, UNFINISHED_RELEASES_FILE), text);
  await runGit(repository.checkout, ["add", UNFINISHED_RELEASES_FILE]);
  for (const [file, bytes] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(repository.checkout, file)), { recursive: true });
    await writeFile(path.join(repository.checkout, file), bytes);
    await runGit(repository.checkout, ["add", file]);
  }
  await runGit(repository.checkout, [
    "commit",
    "--quiet",
    "-m",
    "Record an unfinished release (#9)",
  ]);
  await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
  const sha = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
  ci(bench, sha);
  return sha;
}

/** How main's record can land as something no run can read. */
type UnreadableRecord = "not UTF-8" | "directory" | "symbolic link";

/**
 * main's record lands through a reviewed change as something no run can read: bytes that are not
 * UTF-8, or a directory or a symbolic link where the file belongs. Each names 0.2.11 if read
 * loosely, so a run that took it for a missing record would let a resolved version through.
 */
async function unreadableRecordOnMain(shape: UnreadableRecord): Promise<string> {
  const file = path.join(repository.checkout, UNFINISHED_RELEASES_FILE);
  await rm(file, { force: true, recursive: true });
  if (shape === "not UTF-8") {
    await writeFile(file, Buffer.from("0.2.11 abandoned 2026-12-05 d\xe9fect\n", "latin1"));
  } else if (shape === "directory") {
    await mkdir(file);
    await writeFile(path.join(file, "0.2.11"), "0.2.11 abandoned 2026-12-05 defect\n");
  } else {
    await writeFile(path.join(path.dirname(file), "record"), "0.2.11 abandoned 2026-12-05 x\n");
    await symlink("record", file);
  }
  await runGit(repository.checkout, ["add", "--all", path.dirname(UNFINISHED_RELEASES_FILE)]);
  await runGit(repository.checkout, ["commit", "--quiet", "-m", `Record as ${shape} (#9)`]);
  await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
  const sha = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
  ci(bench, sha);
  return sha;
}
const UNREADABLE: readonly [UnreadableRecord, string][] = [
  ["not UTF-8", "is not UTF-8 text"],
  ["directory", "is not a regular file"],
  ["symbolic link", "is not a regular file"],
];

/** A release as an administrator makes one by hand on GitHub. */
async function adminRelease(body: Record<string, unknown>): Promise<ReleaseObject> {
  const response = await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases`, {
    body: JSON.stringify(body),
    headers: { Authorization: `Bearer ${bench.admin}`, "Content-Type": "application/json" },
    method: "POST",
  });
  expect(response.status).toBe(201);
  return (await response.json()) as ReleaseObject;
}

const repositoryState = () => bench.github.repositoryState(REPOSITORY);
/** The kept copy's two rulesets, as the bench's protect() made them. */
const rulesetIds = () => {
  const named = (name: string) =>
    repositoryState().rulesets.find((ruleset) => ruleset.name === name)?.id as number;
  return {
    created: named("release authorizations: created by the release App"),
    neverMoved: named("release authorizations: never moved"),
  };
};
const rulesetUpdatedAt = (id: number) =>
  repositoryState().rulesets.find((ruleset) => ruleset.id === id)?.updated_at as string;
/** A ruleset's last change as `release.ts rulesets` records it: in UTC, whoever reads it. */
const recordedUpdatedAt = (id: number) => new Date(rulesetUpdatedAt(id)).toISOString();
const draftsFor = (tag: string) =>
  repositoryState().releases.filter((release) => release.tagName === tag && release.draft);
const serverRefs = () =>
  runGit(repositoryState().gitDir, ["for-each-ref", "--format=%(refname) %(objectname)"]);

/** What anyone with Write can do to a draft's file by hand (ADR 0108 §17): delete it. */
async function deleteDraftAsset(state: Pick<ReleaseState, "tag">, name: string): Promise<void> {
  const asset = draftsFor(state.tag)[0]?.assets.find((entry) => entry.name === name);
  expect(asset, name).toBeDefined();
  const response = await fetch(
    `${bench.origins.api}/repos/${REPOSITORY}/releases/assets/${asset?.id}`,
    { headers: { Authorization: `Bearer ${bench.admin}` }, method: "DELETE" },
  );
  expect(response.status).toBe(204);
}

/** ...or put other bytes in its place, under the same name. */
async function replaceDraftAsset(
  state: Pick<ReleaseState, "tag">,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  await deleteDraftAsset(state, name);
  const response = await fetch(
    `${bench.origins.uploads}/repos/${REPOSITORY}/releases/${draftsFor(state.tag)[0]?.id}/assets?name=${encodeURIComponent(name)}`,
    { body: bytes, headers: { Authorization: `Bearer ${bench.admin}` }, method: "POST" },
  );
  expect(response.status).toBe(201);
}

describe("who may release, and from where", () => {
  it("reads a maintainers file: one login a line, comments and blanks ignored", () => {
    expect(maintainersFromFile("# who\nZayin_Admin  # the maintainer\n\n  other \n")).toEqual([
      "Zayin_Admin",
      "other",
    ]);
  });

  it("allows a listed maintainer on main", async () => {
    const plan = await planRelease(env(), input());
    expect(plan).toMatchObject({
      base: repository.main,
      branch: "release/v0.2.11",
      mode: "fresh",
      planFormat: PLAN_FORMAT,
      tag: "v0.2.11",
    });
  });

  it("refuses someone who is not listed", async () => {
    const message = await refusal(planRelease(env(), input({ actor: "someone-else" })));
    expect(message).toMatch(/"someone-else" is not listed in \.github\/release-maintainers\.txt/u);
  });

  it("refuses a run re-run by someone who is not listed, even when a maintainer started it", async () => {
    const message = await refusal(planRelease(env(), input({ triggeringActor: "a-writer" })));
    expect(message).toMatch(/triggered by "a-writer", who is not listed/u);
    expect(await refusal(planRelease(env(), input({ triggeringActor: "" })))).toMatch(
      /who triggered this attempt is unknown/u,
    );
  });

  it("refuses an empty actor and a missing maintainers file", async () => {
    expect(await refusal(planRelease(env(), input({ actor: "" })))).toMatch(/not listed/u);
    await rm(path.join(repository.checkout, ".github/release-maintainers.txt"));
    expect(await refusal(planRelease(env(), input()))).toMatch(/not listed/u);
  });

  it("releases only the Source commit the maintainer entered from the dry run's summary, and a dry run needs none", async () => {
    // A release must name it, in full; any case, surrounding spaces ignored.
    expect(await refusal(planRelease(env(), input({ sourceCommit: "" })))).toMatch(
      /A release needs its Source commit: run a dry run of this version first/u,
    );
    expect(
      await refusal(planRelease(env(), input({ sourceCommit: repository.main.slice(0, 12) }))),
    ).toMatch(/full 40-character commit/u);
    expect(await refusal(planRelease(env(), input({ sourceCommit: "0".repeat(40) })))).toMatch(
      /This run releases [0-9a-f]{12}, not the Source commit 000000000000/u,
    );
    const named = ` ${repository.main.toUpperCase()} `;
    expect((await planRelease(env(), input({ sourceCommit: named }))).base).toBe(repository.main);
    // A dry run names none, or checks the one it is given the same way.
    const dry = await planRelease(env(), input({ dryRun: true, sourceCommit: "" }));
    expect(dry.base).toBe(repository.main);
    expect(
      await refusal(planRelease(env(), input({ dryRun: true, sourceCommit: "0".repeat(40) }))),
    ).toMatch(/not the Source commit/u);

    // main moves after the dry run: the release run, on the new main, refuses the dry run's commit.
    const checked = dry.base;
    const later = await advanceMain("later.txt", "Later");
    expect(await refusal(planRelease(env(), input({ sha: later, sourceCommit: checked })))).toMatch(
      new RegExp(
        `This run releases ${later.slice(0, 12)}, not the Source commit ${checked.slice(0, 12)}: main has moved`,
        "u",
      ),
    );
  });

  it("refuses a release from any ref but main", async () => {
    expect(await refusal(planRelease(env(), input({ ref: "refs/heads/feature/x" })))).toMatch(
      /runs only on main, not refs\/heads\/feature\/x/u,
    );
    expect(await refusal(planRelease(env(), input({ ref: "refs/pull/3/merge" })))).toMatch(
      /runs only on main/u,
    );
  });

  it("lets a dry run be rehearsed on another branch, noting CI it cannot judge there", async () => {
    const plan = await planRelease(
      env(),
      input({ dryRun: true, ref: "refs/heads/feature/x", sha: repository.pulls[2] as string }),
    );
    expect(plan.dryRun).toBe(true);
    expect(plan.ci).toBeUndefined();
    expect(plan.warnings.join("\n")).toMatch(/dry run on refs\/heads\/feature\/x/u);
  });

  it("refuses when main has moved since the run checked it out", async () => {
    expect(
      await refusal(planRelease(env(), input({ sha: repository.pulls[2] as string }))),
    ).toMatch(/main is at .* but this run checked out/u);
  });
});

describe("which versions may be released", () => {
  it("refuses an invalid version", async () => {
    for (const version of ["v0.2.11", "0.2", "0.2.11-rc.1", ""]) {
      expect(await refusal(planRelease(env(), input({ version })))).toMatch(
        /not a release version/u,
      );
    }
  });

  it("counts the releases made before the move to GitHub (#6): 0.2.11 is next, 0.2.10 is taken", async () => {
    expect((await planRelease(env(), input())).known.earlier).toEqual(["0.2.9", "0.2.10"]);
    expect(await refusal(planRelease(env(), input({ version: "0.2.10" })))).toMatch(
      /0\.2\.10 already exists as a release made before the move to GitHub/u,
    );
    expect(await refusal(planRelease(env(), input({ version: "0.2.0" })))).toMatch(
      /not above the latest known version 0\.2\.10/u,
    );
    expect(await refusal(planRelease(env(), input({ version: "0.2.12" })))).toMatch(
      /next release of the 0\.2 line is 0\.2\.11/u,
    );
  });

  it("reads the real earlier-releases file: Core's archive up to 0.2.10, the spent 0.2.7 included", async () => {
    const { versions, problems } = earlierReleasesFromFile(
      await readFile(path.join(repositoryRoot, EARLIER_RELEASES_FILE), "utf8"),
    );
    expect(problems).toEqual([]);
    expect(versions).toHaveLength(14);
    expect(versions).toContain("0.2.7");
    expect(versions.at(-1)).toBe("0.2.10");
    expect(versions[0]).toBe("0.1.0");
  });

  it("refuses an earlier-releases file it cannot read as versions", async () => {
    await writeFile(
      path.join(repository.checkout, EARLIER_RELEASES_FILE),
      "0.2.9\nv0.2.10\n0.2.9\n",
    );
    const message = await refusal(planRelease(env(), input()));
    expect(message).toMatch(/lists "v0\.2\.10", which is not MAJOR\.MINOR\.PATCH/u);
    expect(message).toMatch(/lists 0\.2\.9 twice/u);
  });

  it("refuses an existing tag that has no release branch: that version is spent", async () => {
    await appPush(repository.main, "refs/tags/v0.2.11");
    expect(await refusal(planRelease(env(), input()))).toMatch(
      /Tag v0\.2\.11 already exists and no release\/v0\.2\.11 branch records it/u,
    );
    // A tag nobody resolved stops every other version too (ADR 0108 §20), until the maintainer
    // records it. Then the next one is 0.2.12: a spent tag counts as released.
    expect(await refusal(planRelease(env(), input({ version: "0.2.12" })))).toMatch(
      /v0\.2\.11 is still unresolved/u,
    );
    const main = await recordOnMain("0.2.11 abandoned 2026-12-05 tag made by hand\n");
    await expect(
      planRelease(env(), input({ sha: main, version: "0.2.12" })),
    ).resolves.toBeDefined();
  });

  it("refuses a version that a package already has on the registry without a release branch", async () => {
    bench.registry.publish("@ekklesia/contracts", "0.2.11", "sha512-x");
    const message = await refusal(planRelease(env(), input()));
    expect(message).toMatch(/@ekklesia\/contracts already has version 0\.2\.11 on the registry/u);
    expect(message).toMatch(/never overwritten/u);
  });

  it("reads the public registry anonymously", async () => {
    // The stand-in answers 401 to any credentialed read.
    expect((await planRelease(env(), input())).mode).toBe("fresh");
    expect(bench.registry.requests).toHaveLength(PUBLIC_PACKAGES.length);
  });

  it("refuses a version outside main's development line: a new line needs a reviewed pull request", async () => {
    expect(await refusal(planRelease(env(), input({ version: "0.3.0" })))).toMatch(
      /not in the 0\.2 line that main is developed in/u,
    );
  });
});

describe("CI on the commit being released, checked by identity (ADR 0108 §3)", () => {
  it("records what it accepted: main's push run, every required check by its run", async () => {
    const plan = await planRelease(env(), input());
    expect(plan.ci).toMatchObject({ checkedCommit: repository.main, kind: "push" });
    expect(plan.ci?.checks.map((check) => check.name).sort()).toEqual([...CI_CHECKS].sort());
    expect(plan.ciDescription).toBe(`main's push run on ${repository.main.slice(0, 8)}`);
    expect(plan.mainRules.map((rule) => rule.type)).toContain("required_status_checks");
  });

  it("refuses a commit whose required checks have not all passed", async () => {
    const sha = await advanceMain("a.txt", "A", { ci: false });
    ci(bench, sha, { conclusions: { "deploy-smoke-split (restarts)": "failure" } });
    expect(await refusal(planRelease(env(), input({ sha })))).toMatch(
      /"deploy-smoke-split \(restarts\)" is failure/u,
    );
  });

  it("refuses a commit with a required check missing, and one still running", async () => {
    const sha = await advanceMain("a.txt", "A", { ci: false });
    ci(bench, sha, { conclusions: { "image-build": null }, omit: ["verify"] });
    const message = await refusal(planRelease(env(), input({ sha })));
    expect(message).toMatch(/"verify" has no push run of \.github\/workflows\/ci\.yml/u);
    expect(message).toMatch(/"image-build" is in_progress/u);
  });

  it("lets a re-run's newer result decide", async () => {
    const sha = await advanceMain("a.txt", "A", { ci: false });
    ci(bench, sha, { conclusions: { verify: "failure" } });
    expect(await refusal(planRelease(env(), input({ sha })))).toMatch(/"verify" is failure/u);
    ci(bench, sha);
    await expect(planRelease(env(), input({ sha }))).resolves.toBeDefined();
  });

  it("does not count a check of the same name from another app", async () => {
    const sha = await advanceMain("a.txt", "A", { ci: false });
    ci(bench, sha, { app: { id: 4242, slug: "impostor" } });
    expect(await refusal(planRelease(env(), input({ sha })))).toMatch(
      /"verify" has no push run of \.github\/workflows\/ci\.yml/u,
    );
  });

  it("does not count a check of the same name from another workflow, or from a run elsewhere", async () => {
    const sha = await advanceMain("a.txt", "A", { ci: false });
    ci(bench, sha, { path: ".github/workflows/lookalike.yml" });
    ci(bench, sha, { branch: "not-main" });
    expect(await refusal(planRelease(env(), input({ sha })))).toMatch(/CI has not passed on/u);
  });

  it("derives the checks from what main's rules require, not from a list in this tool", async () => {
    bench.github.addRuleset(REPOSITORY, {
      include: ["~DEFAULT_BRANCH"],
      name: "one more check",
      rules: [
        {
          parameters: {
            required_status_checks: [{ context: "brand-new-job", integration_id: 15368 }],
          },
          type: "required_status_checks",
        },
      ],
      target: "branch",
    });
    expect(await refusal(planRelease(env(), input()))).toMatch(/"brand-new-job" has no push run/u);
  });

  it("refuses a required check another app must report: only GitHub Actions' checks count", async () => {
    bench.github.addRuleset(REPOSITORY, {
      include: ["~DEFAULT_BRANCH"],
      name: "third-party check",
      rules: [
        {
          parameters: { required_status_checks: [{ context: "scanner", integration_id: 999 }] },
          type: "required_status_checks",
        },
      ],
      target: "branch",
    });
    expect(await refusal(planRelease(env(), input()))).toMatch(/requires "scanner" from app 999/u);
  });

  it("refuses when main requires nothing to read, rather than assuming CI passed", async () => {
    await bench.close();
    bench = await startBench();
    repository = await seedRepository(bench, await mkdtemp(path.join(root, "bare-")), {
      protect: false,
    });
    ci(bench, repository.main);
    expect(await refusal(planRelease(env(), input()))).toMatch(/no required status checks/u);
  });

  it("refuses, with a sanitized message, when GitHub cannot be read", async () => {
    bench.github.addFault({
      fault: { kind: "status", status: 500 },
      path: `/repos/${REPOSITORY}/commits/*/check-runs`,
      role: "api",
      times: 5,
    });
    const message = await refusal(planRelease(env(), input()));
    expect(message).toMatch(
      /CI evidence could not be read: GET \/repos\/ZayinSoftware\/Ekklesia\/commits\/[0-9a-f]+\/check-runs failed with HTTP 500/u,
    );
    expect(message).not.toContain(bench.readToken);
  });

  it("never prints the credential, whatever fails", async () => {
    bench.registry.failPaths["/"] = 503;
    const message = await planRelease(env(), input()).then(
      () => "",
      (error: Error) => error.message,
    );
    expect(message).toMatch(/answered HTTP 503/u);
    expect(message).not.toContain(bench.readToken);
  });
});

describe("CI evidence from the pull request that was merged (ADR 0071)", () => {
  /**
   * A pull request opened, run and merged the way GitHub does it, in that order: its branch is
   * pushed, the pull request opened into `base`, `beforeMerge` runs (by default one green pull request
   * run on its head), and then it is merged and main pushed. `behind` means main moved after the pull
   * request was branched, so the merge is not what the pull request tested; `mainFirst` pushes a
   * commit to main on its own just before the merge.
   */
  async function mergePullRequest(
    options: {
      behind?: boolean;
      how?: "merge" | "ff" | "squash";
      base?: string;
      beforeMerge?: (head: string) => void;
      mainFirst?: { file: string; content: string };
    } = {},
  ) {
    const cwd = repository.checkout;
    await runGit(cwd, ["checkout", "--quiet", "-b", "pr", "main"]);
    await writeFile(path.join(cwd, "pr.txt"), "pr\n");
    await runGit(cwd, ["add", "pr.txt"]);
    await runGit(cwd, ["commit", "--quiet", "-m", "A pull request"]);
    const head = await runGit(cwd, ["rev-parse", "HEAD"]);
    await runGit(cwd, ["push", "--quiet", "origin", "pr"]);
    bench.github.addPullRequest(REPOSITORY, {
      baseRef: options.base ?? "main",
      headRef: "pr",
      headSha: head,
      number: 9,
      title: "A pull request",
    });
    (options.beforeMerge ?? ((sha: string) => pullRun(sha)))(head);
    await runGit(cwd, ["checkout", "--quiet", "main"]);
    if (options.mainFirst !== undefined) {
      await writeFile(path.join(cwd, options.mainFirst.file), options.mainFirst.content);
      await runGit(cwd, ["add", options.mainFirst.file]);
      await runGit(cwd, ["commit", "--quiet", "-m", "Another (#7)"]);
      await runGit(cwd, ["push", "--quiet", "origin", "main"]);
    }
    if (options.behind) {
      await writeFile(path.join(cwd, "other.txt"), "other\n");
      await runGit(cwd, ["add", "other.txt"]);
      await runGit(cwd, ["commit", "--quiet", "-m", "Another (#8)"]);
    }
    const how = options.how ?? "merge";
    if (how === "squash") {
      const tree = await runGit(cwd, ["rev-parse", `${head}^{tree}`]);
      const squash = await runGit(cwd, [
        "commit-tree",
        tree,
        "-p",
        "HEAD",
        "-m",
        "A pull request (#9)",
      ]);
      await runGit(cwd, ["reset", "--quiet", "--hard", squash]);
    } else {
      await runGit(cwd, [
        "merge",
        "--quiet",
        ...(how === "ff"
          ? ["--ff-only"]
          : [
              "--no-ff",
              "-m",
              `Merge pull request #9 from ${REPOSITORY.split("/")[0]}/pr\n\nA pull request`,
            ]),
        "pr",
      ]);
    }
    await runGit(cwd, ["push", "--quiet", "origin", "main"]);
    const merged = await runGit(cwd, ["rev-parse", "HEAD"]);
    bench.github.closePullRequest(REPOSITORY, 9, merged);
    return { head, merged };
  }
  const pullRun = (sha: string, options: Parameters<typeof ci>[2] = {}) =>
    ci(bench, sha, { branch: "pr", event: "pull_request", ...options });
  const planAt = (sha: string) => planRelease(env(), input({ sha }));

  it("accepts the merged pull request's own green run when the merge is byte-identical", async () => {
    const { head, merged } = await mergePullRequest();
    const plan = await planAt(merged);
    expect(plan.ciDescription).toMatch(
      /pull request #9's own run on [0-9a-f]{8}, whose files are exactly [0-9a-f]{8}'s/u,
    );
    expect(plan.ci).toMatchObject({
      checkedCommit: head,
      commit: merged,
      kind: "pull_request",
      pullRequest: 9,
    });
  });

  it("accepts a squash merge whose files are the pull request's, and a fast-forward", async () => {
    const squash = await mergePullRequest({ how: "squash" });
    expect((await planAt(squash.merged)).ci?.kind).toBe("pull_request");
  });

  it("accepts a fast-forwarded main whose own commit carries the pull request's results", async () => {
    const { head, merged } = await mergePullRequest({ how: "ff" });
    expect(merged).toBe(head);
    expect((await planAt(merged)).ci?.kind).toBe("pull_request");
  });

  it("also accepts it while the push run is still going", async () => {
    const { merged } = await mergePullRequest();
    ci(bench, merged, { conclusions: { "image-build": null } });
    expect((await planAt(merged)).ci?.kind).toBe("pull_request");
  });

  it("never overrides a push run that FAILED on the same files: that contradiction needs a person", async () => {
    const { merged } = await mergePullRequest();
    ci(bench, merged, { conclusions: { "deploy-smoke-split (lifecycle)": "failure" } });
    expect(await refusal(planAt(merged))).toMatch(/"deploy-smoke-split \(lifecycle\)" is failure/u);
  });

  it("requires the push run when the merge is NOT what the pull request tested (it was behind main)", async () => {
    const { merged } = await mergePullRequest({ behind: true });
    expect(await refusal(planAt(merged))).toMatch(/"verify" has no push run/u);
  });

  it.each([
    ["a push-event run on the head, which is not the pull request's", "push"],
    ["a run without one of main's checks", "omit"],
    ["a newer run where one did not pass, as GitHub's required checks go by the newest", "newer"],
  ] as const)("requires every one of main's checks to have passed on the pull request, with the right identity: refuses %s", async (_what, kind) => {
    const { merged } = await mergePullRequest({
      beforeMerge: (head) => {
        if (kind === "push") ci(bench, head, { branch: "pr" });
        if (kind === "omit") pullRun(head, { omit: ["image-build"] });
        if (kind === "newer") {
          pullRun(head);
          pullRun(head, { conclusions: { "package-publication": "failure" } });
        }
      },
    });
    expect(await refusal(planAt(merged))).toMatch(/CI has not passed on/u);
  });

  it("does not take another commit's green run for this one's", async () => {
    const { merged } = await mergePullRequest({ beforeMerge: () => pullRun(repository.main) });
    expect(await refusal(planAt(merged))).toMatch(/CI has not passed on/u);
  });

  it("asks nothing more of a commit whose own push run is green", async () => {
    bench.github.clearEvents();
    const plan = await planAt(repository.main);
    expect(plan.ci?.kind).toBe("push");
    expect(
      bench.github
        .events()
        .some((event) => event.kind === "request" && event.path.endsWith("/pulls")),
    ).toBe(false);
  });

  // A pull request run tests GitHub's merge of the head into its base as the base then stood, not
  // the head, and GitHub never says which commit that was. Only GitHub's records can show that it
  // was the head's files (#207); when they can't, main's push run decides.
  describe("counts a pull request run only when GitHub's records show it tested exactly these files (#207)", () => {
    it("not when the pull request was retargeted after its head arrived: its run may have merged another branch's commits", async () => {
      const { merged } = await mergePullRequest({
        base: "parent",
        beforeMerge: (head) => {
          pullRun(head);
          bench.github.retargetPullRequest(REPOSITORY, 9, "main");
        },
      });
      const message = await refusal(planAt(merged));
      expect(message).toMatch(/"verify" has no push run/u);
      expect(message).toMatch(
        /Pull request #9's run does not count: #9 was retargeted after [0-9a-f]{8} reached pr, so a run on [0-9a-f]{8} may have merged it into another branch\./u,
      );
    });

    it("not when another pull request from the same branch was open: the newest run on the head may be its", async () => {
      const { merged } = await mergePullRequest({
        beforeMerge: (head) => {
          bench.github.addPullRequest(REPOSITORY, {
            baseRef: "other",
            headRef: "pr",
            headSha: head,
            number: 10,
            title: "The same branch into another",
          });
          pullRun(head);
        },
      });
      expect(await refusal(planAt(merged))).toMatch(
        /Pull request #9's run does not count: #10, from the same branch, was open when or after [0-9a-f]{8} reached it/u,
      );
    });

    it("not when the head did not contain main as it stood just before the merge, even with the same files", async () => {
      // main gets the very same change first, so the merge's files are still the head's.
      const { head, merged } = await mergePullRequest({
        mainFirst: { content: "pr\n", file: "pr.txt" },
      });
      expect(await runGit(repository.checkout, ["rev-parse", `${merged}^{tree}`])).toBe(
        await runGit(repository.checkout, ["rev-parse", `${head}^{tree}`]),
      );
      expect(await refusal(planAt(merged))).toMatch(
        /Pull request #9's run does not count: its head [0-9a-f]{8} does not contain [0-9a-f]{8}, main just before [0-9a-f]{8}, so its run may have tested other files\./u,
      );
    });

    it("not a run that started after main reached the released commit", async () => {
      const { head, merged } = await mergePullRequest({ beforeMerge: () => {} });
      pullRun(head);
      expect(await refusal(planAt(merged))).toMatch(
        /Pull request #9's run does not count: no pull request run of \.github\/workflows\/ci\.yml on [0-9a-f]{8} started before main reached [0-9a-f]{8}\./u,
      );
    });

    it("not a run older than GitHub's first record of the head on its branch: the records show nothing about it", async () => {
      const { merged } = await mergePullRequest({
        beforeMerge: (head) => {
          pullRun(head);
          // GitHub's record of the branch no longer reaches back to the push the run came from: it
          // first shows the head there just after the run started.
          const state = bench.github.repositoryState(REPOSITORY);
          const started = Math.max(
            ...state.workflowRuns
              .filter((run) => run.head_sha === head)
              .map((run) => Date.parse(run.created_at)),
          );
          state.activity.forEach((entry, index) => {
            if (entry.ref === "refs/heads/pr" && entry.after === head) {
              state.activity[index] = { ...entry, timestamp: new Date(started + 1).toISOString() };
            }
          });
        },
      });
      const message = await refusal(planAt(merged));
      expect(message).toMatch(/"verify" has no push run/u);
      expect(message).toMatch(
        /Pull request #9's run does not count: Run [0-9]+ on [0-9a-f]{8} started before GitHub's first record of [0-9a-f]{8} reaching pr, so nothing shows what it merged\./u,
      );
    });

    it("not when GitHub has no record of main moving to the released commit", async () => {
      const { merged } = await mergePullRequest();
      bench.github.repositoryState(REPOSITORY).activity.length = 0;
      expect(await refusal(planAt(merged))).toMatch(
        /Pull request #9's run does not count: GitHub has no record of main moving to [0-9a-f]{8} from an earlier commit\./u,
      );
    });

    it("judges the newest run on its own: an older run's checks do not fill in one the newest lacks", async () => {
      const { merged } = await mergePullRequest({
        beforeMerge: (sha) => {
          pullRun(sha);
          pullRun(sha, { omit: ["verify"] });
        },
      });
      expect(await refusal(planAt(merged))).toMatch(
        /Pull request #9's run [0-9]+ does not count: "verify" has no pull_request run of \.github\/workflows\/ci\.yml\./u,
      );
    });
  });
});

describe("what state a version is in", () => {
  const base = {
    branchCommit: undefined,
    published: false,
    publishedPackages: [],
    recorded: undefined,
    tagCommit: undefined,
    version: "0.2.11",
  };
  const a = "a".repeat(40);

  it("is fresh when nothing of it exists, or only a draft with its notes", () => {
    expect(classifyRelease(base)).toEqual({ mode: "fresh" });
  });

  it("resumes a release this automation began: its branch exists, with or without its draft", () => {
    expect(classifyRelease({ ...base, branchCommit: a })).toEqual({ mode: "resume" });
    expect(
      classifyRelease({
        ...base,
        branchCommit: a,
        publishedPackages: ["@ekklesia/contracts"],
        tagCommit: a,
      }),
    ).toEqual({ mode: "resume" });
  });

  it("refuses a tag, a published release, or published packages it has no record of", () => {
    for (const observed of [
      { ...base, tagCommit: a },
      { ...base, published: true },
      { ...base, publishedPackages: ["@ekklesia/ui"] },
    ]) {
      expect("problems" in classifyRelease(observed)).toBe(true);
    }
  });

  it("refuses a tag and a branch that disagree: neither is ever moved", () => {
    const result = classifyRelease({ ...base, branchCommit: a, tagCommit: "b".repeat(40) });
    expect("problems" in result && result.problems[0]).toMatch(
      /must agree; neither is ever moved/u,
    );
  });

  it("refuses a release that is already published", () => {
    const result = classifyRelease({ ...base, branchCommit: a, published: true, tagCommit: a });
    expect("problems" in result && result.problems[0]).toMatch(/already released/u);
  });

  it("refuses a version the maintainer's record lists: it is spent (ADR 0108 §20)", () => {
    for (const recorded of ["abandoned", "withdrawn"] as const) {
      const result = classifyRelease({ ...base, branchCommit: a, recorded, tagCommit: a });
      expect("problems" in result && result.problems[0]).toMatch(
        new RegExp(
          `was ${recorded} \\(\\.github/unfinished-releases\\.txt\\)\\. The version is spent`,
          "u",
        ),
      );
    }
  });
});

describe("one release at a time, decided by durable state (ADR 0108 §19, §20)", () => {
  const release = (tag: string, fields: Partial<ReleaseObject> = {}): ReleaseObject => ({
    assets: [],
    body: "",
    draft: false,
    id: 1,
    immutable: true,
    name: tag,
    prerelease: true,
    tag_name: tag,
    ...fields,
  });
  const NAMES = ["@ekklesia/contracts", "@ekklesia/ui"];
  const registry = (
    versions: Record<string, string[]>,
    more: Partial<{
      distTags: Record<string, Record<string, string>>;
      deprecated: Record<string, Record<string, string>>;
    }> = {},
  ) => ({
    deprecated: more.deprecated ?? {},
    distTags: more.distTags ?? {},
    integrity: {},
    tarballs: {},
    versions,
  });
  const finishes: Finishing = { problems: [], undecided: false };
  const refused = (problem: string): Finishing => ({ problems: [problem], undecided: false });
  const unread = (problem: string): Finishing => ({ problems: [problem], undecided: true });
  const facts = (overrides: Partial<Parameters<typeof releaseStates>[0]> = {}) => ({
    branches: [],
    earlier: ["0.2.9", "0.2.10"],
    records: [],
    registry: registry({}),
    releases: [],
    tags: [],
    ...overrides,
    // Each release given is one an installer accepts, unless a test says otherwise.
    finishing:
      overrides.finishing ??
      new Map((overrides.releases ?? []).map((entry) => [entry.tag_name.slice(1), finishes])),
  });
  const withdrawn = {
    date: "2026-12-05",
    reason: "invalid provenance",
    resolution: "withdrawn" as const,
    version: "0.2.11",
  };

  it("counts a version from its tag, its release branch or any package on npm, never from a draft", () => {
    expect(releaseStates(facts({ tags: ["0.2.11"] })).unresolved).toEqual(["0.2.11"]);
    expect(releaseStates(facts({ branches: ["0.2.12"] })).unresolved).toEqual(["0.2.12"]);
    expect(
      releaseStates(
        facts({ registry: registry({ [NAMES[0] as string]: ["0.0.0-stage", "0.2.13"] }) }),
      ).unresolved,
    ).toEqual(["0.2.13"]);
    // A draft alone is notes someone prepared; deleting one resolves nothing.
    expect(
      releaseStates(facts({ releases: [release("v0.2.11", { draft: true, immutable: false })] }))
        .unresolved,
    ).toEqual([]);
    expect(
      releaseStates(
        facts({
          branches: ["0.2.11"],
          releases: [release("v0.2.11", { draft: true, immutable: false })],
        }),
      ).unresolved,
    ).toEqual(["0.2.11"]);
  });

  it("resolves a version only when finished or recorded; earlier releases are resolved", () => {
    const traced = { branches: ["0.2.11"], tags: ["0.2.10", "0.2.11"] };
    expect(releaseStates(facts({ ...traced, releases: [release("v0.2.11")] }))).toMatchObject({
      finished: ["0.2.11"],
      problems: [],
      unresolved: [],
    });
    // Published but not yet immutable is not finished: finalize is still waiting for it.
    expect(
      releaseStates(facts({ ...traced, releases: [release("v0.2.11", { immutable: false })] }))
        .unresolved,
    ).toEqual(["0.2.11"]);
    expect(
      releaseStates(facts({ ...traced, records: [{ ...withdrawn, resolution: "abandoned" }] })),
    ).toMatchObject({ problems: [], unresolved: [] });
  });

  it("counts a published release as finished only when an installer would accept it (#182)", () => {
    const traced = { branches: ["0.2.11"], tags: ["0.2.10", "0.2.11"] };
    // Its authorization does not verify, or its refs or history do not hold: not finished.
    expect(
      releaseStates(
        facts({
          ...traced,
          finishing: new Map([["0.2.11", refused("refs/heads/release/v0.2.11 does not exist")]]),
          releases: [release("v0.2.11")],
        }),
      ),
    ).toMatchObject({ finished: [], problems: [], unresolved: ["0.2.11"] });
    // Nor when that could not be checked.
    expect(
      releaseStates(
        facts({
          ...traced,
          finishing: new Map([["0.2.11", unread("its bundle could not be downloaded")]]),
          releases: [release("v0.2.11")],
        }),
      ),
    ).toMatchObject({ finished: [], problems: [], unresolved: ["0.2.11"] });
    // One that was never checked finishes nothing either.
    expect(
      releaseStates(facts({ ...traced, finishing: new Map(), releases: [release("v0.2.11")] })),
    ).toMatchObject({ finished: [], unresolved: ["0.2.11"] });
    // A check of another version's release finishes nothing for this one.
    expect(
      releaseStates(
        facts({
          ...traced,
          finishing: new Map([["0.2.12", finishes]]),
          releases: [release("v0.2.11")],
        }),
      ).unresolved,
    ).toEqual(["0.2.11"]);
  });

  it("checks every record against npm on every run", () => {
    const onNpm = registry(
      { [NAMES[0] as string]: ["0.2.11"], [NAMES[1] as string]: ["0.2.11"] },
      {
        deprecated: { [NAMES[0] as string]: { "0.2.11": "withdrawn: v0.2.11 was not completed" } },
        distTags: {
          [NAMES[0] as string]: { "ekklesia-staging": "0.2.11", latest: "0.0.0-stage" },
          [NAMES[1] as string]: { next: "0.2.11" },
        },
      },
    );
    const abandoned = releaseStates(
      facts({ records: [{ ...withdrawn, resolution: "abandoned" }], registry: onNpm }),
    ).problems;
    expect(abandoned).toEqual([expect.stringMatching(/as abandoned, but .* have it on npm/u)]);
    const problems = releaseStates(facts({ records: [withdrawn], registry: onNpm })).problems;
    // The staging tag may still name it; any other tag may not, and every public package is
    // deprecated.
    expect(problems).toEqual([
      expect.stringMatching(/@ekklesia\/ui@0\.2\.11 is not deprecated/u),
      expect.stringMatching(/@ekklesia\/ui's next tag names it/u),
    ]);
    // No version is both finished and recorded (ADR 0108 §20).
    expect(
      releaseStates(facts({ records: [withdrawn], releases: [release("v0.2.11")] })).problems,
    ).toEqual([
      expect.stringMatching(
        /its release is finished: an installer accepts it\. A finished release is never recorded/u,
      ),
    ]);
    // A published release an installer refuses does not finish its version, which the maintainer
    // may then record (#182).
    expect(
      releaseStates(
        facts({
          finishing: new Map([["0.2.11", refused("it does not carry one bundle")]]),
          records: [withdrawn],
          releases: [release("v0.2.11")],
        }),
      ).problems,
    ).toEqual([]);
    // Not while that could not be checked, or was not: evidence that cannot be read refuses.
    for (const finishing of [
      new Map([["0.2.11", unread("its bundle could not be downloaded as anyone downloads it")]]),
      new Map<string, Finishing>(),
    ]) {
      expect(
        releaseStates(facts({ finishing, records: [withdrawn], releases: [release("v0.2.11")] }))
          .problems,
      ).toEqual([
        expect.stringMatching(
          /records 0\.2\.11 as withdrawn, but whether its published release finishes it could not be checked.*Run again once it can be\./u,
        ),
      ]);
    }
    expect(
      releaseStates(facts({ records: [{ ...withdrawn, version: "0.2.10" }] })).problems,
    ).toEqual([expect.stringMatching(/earlier-releases\.txt lists it as released/u)]);
  });

  it("lets an unavailable record stand beside the published release it names, and only that (ADR 0118)", () => {
    const traced = { branches: ["0.2.11"], tags: ["0.2.10", "0.2.11"] };
    const unavailable = {
      date: "2026-12-10",
      manifestSha256: "a".repeat(64),
      reason: "published before finalize",
      resolution: "unavailable" as const,
      version: "0.2.11",
    };
    const early = release("v0.2.11", { id: 4821 });
    const notFinishing = new Map([["0.2.11", refused("it does not carry one bundle")]]);
    // Named, and an installer refuses it: the record stands and the version is resolved.
    expect(
      releaseStates(
        facts({
          ...traced,
          finishing: notFinishing,
          records: [{ ...unavailable, releaseId: 4821 }],
          releases: [early],
        }),
      ),
    ).toMatchObject({ finished: [], problems: [], unresolved: [] });
    // Not named: looked at first.
    expect(
      releaseStates(
        facts({ ...traced, finishing: notFinishing, records: [unavailable], releases: [early] }),
      ).problems,
    ).toEqual([
      expect.stringMatching(
        /a published release names v0\.2\.11 \(release 4821\), and the record does not name it/u,
      ),
    ]);
    // A second published release of the tag is another release nobody looked at.
    expect(
      releaseStates(
        facts({
          ...traced,
          finishing: notFinishing,
          records: [{ ...unavailable, releaseId: 4821 }],
          releases: [early, release("v0.2.11", { id: 4822, immutable: false })],
        }),
      ).problems,
    ).toEqual([expect.stringMatching(/\(release 4822\), and the record does not name it/u)]);
    // Named, but whether it finishes the version could not be checked: refused until it can be.
    for (const finishing of [
      new Map([["0.2.11", unread("its bundle could not be downloaded as anyone downloads it")]]),
      new Map<string, Finishing>(),
    ]) {
      expect(
        releaseStates(
          facts({
            ...traced,
            finishing,
            records: [{ ...unavailable, releaseId: 4821 }],
            releases: [early],
          }),
        ).problems,
      ).toEqual([
        expect.stringMatching(
          /records 0\.2\.11 as unavailable, but whether its published release finishes it could not be checked/u,
        ),
      ]);
    }
    // Named, and it finishes the version: a finished release is never recorded.
    expect(
      releaseStates(
        facts({ ...traced, records: [{ ...unavailable, releaseId: 4821 }], releases: [early] }),
      ).problems,
    ).toEqual([expect.stringMatching(/its release is finished: an installer accepts it/u)]);
    // A release ID no published release of the tag has: a draft, another tag's, or none at all.
    for (const releases of [
      [],
      [release("v0.2.11", { draft: true, id: 4821, immutable: false })],
      [release("v0.2.12", { id: 4821 })],
    ]) {
      expect(
        releaseStates(
          facts({ ...traced, records: [{ ...unavailable, releaseId: 4821 }], releases }),
        ).problems,
      ).toEqual([
        expect.stringMatching(
          /records 0\.2\.11 as unavailable and names release 4821, but no published release of v0\.2\.11 has that ID/u,
        ),
      ]);
    }
  });

  it("reads the maintainer's record, and refuses one it cannot read", () => {
    expect(
      unfinishedReleasesFromFile(
        "# version resolution date reason\n0.2.11 withdrawn 2026-12-05 invalid provenance\n0.2.12 abandoned 2026-12-06 defect found during approval\n",
      ),
    ).toEqual({
      problems: [],
      records: [
        withdrawn,
        {
          date: "2026-12-06",
          reason: "defect found during approval",
          resolution: "abandoned",
          version: "0.2.12",
        },
      ],
    });
    expect(
      unfinishedReleasesFromFile(
        "v0.2.11 withdrawn 2026-12-05 x\n0.2.11 deleted 2026-12-05 x\n0.2.11 withdrawn yesterday x\n0.2.11 withdrawn 2026-12-05\n0.2.11 abandoned 2026-13-40 x\n0.2.11 abandoned 2026-02-29 x\n0.2.12 abandoned 2026-12-05 a\n0.2.12 abandoned 2026-12-05 b\n",
      ).problems,
    ).toEqual([
      expect.stringMatching(/"v0\.2\.11 withdrawn/u),
      expect.stringMatching(/"0\.2\.11 deleted/u),
      expect.stringMatching(/"0\.2\.11 withdrawn yesterday/u),
      expect.stringMatching(/"0\.2\.11 withdrawn 2026-12-05"/u),
      expect.stringMatching(
        /"0\.2\.11 abandoned 2026-13-40 x", whose date 2026-13-40 is not a calendar date/u,
      ),
      expect.stringMatching(/whose date 2026-02-29 is not a calendar date/u),
      expect.stringMatching(/lists 0\.2\.12 twice/u),
    ]);
    // A leap day is a calendar date.
    expect(unfinishedReleasesFromFile("0.2.11 abandoned 2028-02-29 x\n").problems).toEqual([]);
  });

  it("reads an unavailable record with the release manifest it names, and refuses one without it", () => {
    const { problems, records } = unfinishedReleasesFromFile(
      `0.2.11 unavailable 2026-12-05 sha256:${"a".repeat(64)} its release was deleted\n0.2.12 abandoned 2026-12-06 defect\n0.2.13 unavailable 2026-12-06 its release was deleted\n0.2.14 unavailable 2026-12-06 sha256:${"A".repeat(64)} x\n`,
    );
    expect(records).toEqual([
      {
        date: "2026-12-05",
        manifestSha256: "a".repeat(64),
        reason: "its release was deleted",
        resolution: "unavailable",
        version: "0.2.11",
      },
      { date: "2026-12-06", reason: "defect", resolution: "abandoned", version: "0.2.12" },
    ]);
    expect(problems).toEqual([
      expect.stringMatching(
        /"0\.2\.13 unavailable 2026-12-06 its release was deleted", which is not "<version> unavailable <YYYY-MM-DD> sha256:<release manifest digest> \[release:<id>\] <reason>"/u,
      ),
      expect.stringMatching(/"0\.2\.14 unavailable/u),
    ]);
  });

  it("reads the published release an unavailable record names, and refuses a mistyped one (ADR 0118)", () => {
    const digest = "a".repeat(64);
    const { problems, records } = unfinishedReleasesFromFile(
      [
        `0.2.11 unavailable 2026-12-10 sha256:${digest} release:4821 published before finalize`,
        `0.2.12 unavailable 2026-12-10 sha256:${digest} release:0 published before finalize`,
        `0.2.13 unavailable 2026-12-10 sha256:${digest} release:12ab published before finalize`,
        `0.2.14 unavailable 2026-12-10 sha256:${digest} release:${"9".repeat(16)} too long`,
        `0.2.15 unavailable 2026-12-10 sha256:${digest} release: x`,
        "0.2.16 abandoned 2026-12-10 release:4821 an abandoned record names none",
        "",
      ].join("\n"),
    );
    expect(records).toEqual([
      {
        date: "2026-12-10",
        manifestSha256: digest,
        reason: "published before finalize",
        releaseId: 4821,
        resolution: "unavailable",
        version: "0.2.11",
      },
    ]);
    expect(problems.pop()).toMatch(
      /"0\.2\.16 abandoned .*", which names a release: only an "unavailable" record names one/u,
    );
    expect(problems).toEqual(
      ["0.2.12", "0.2.13", "0.2.14", "0.2.15"].map((version) =>
        expect.stringMatching(
          new RegExp(
            `"${version.replaceAll(".", "\\.")} .*", whose release:<id> is not a GitHub release ID\\.$`,
            "u",
          ),
        ),
      ),
    );
  });

  it("refuses every plan while main records a version unavailable without its authorization, so a deleted release never lets one through", async () => {
    const main = await recordOnMain(
      `0.2.8 unavailable 2026-12-05 sha256:${"a".repeat(64)} its release was deleted\n`,
    );
    const missing =
      /records 0\.2\.8 as unavailable, but main has no \.github\/release-authorizations\/v0\.2\.8\.sigstore\.json/u;
    expect(await refusal(planRelease(appEnv(), input({ sha: main })))).toMatch(missing);
    expect(await refusal(abandonRelease(appEnv(), "0.2.8", ACTORS))).toMatch(missing);
  });

  it("refuses to plan or abandon while the record cannot be read: it is never taken for a missing one", async () => {
    for (const [shape, said] of UNREADABLE) {
      const main = await unreadableRecordOnMain(shape);
      expect(await refusal(planRelease(appEnv(), input({ sha: main })))).toContain(
        `${UNFINISHED_RELEASES_FILE} in the checkout ${said}`,
      );
      expect(await refusal(abandonRelease(appEnv(), "0.2.11", ACTORS))).toContain(
        `${UNFINISHED_RELEASES_FILE} on main at ${main.slice(0, 8)} ${said}`,
      );
    }
  });

  it("refuses to plan a version while another is unresolved, whatever the credential and the drafts", async () => {
    await appPush(repository.main, "refs/heads/release/v0.2.8");
    for (const environment of [env(), appEnv()]) {
      expect(await refusal(planRelease(environment, input()))).toMatch(
        /v0\.2\.8 is still unresolved/u,
      );
    }
    // A draft made and deleted changes nothing.
    const draft = await adminRelease({ draft: true, tag_name: "v0.2.8" });
    await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases/${draft.id}`, {
      headers: { Authorization: `Bearer ${bench.admin}` },
      method: "DELETE",
    });
    expect(await refusal(planRelease(appEnv(), input()))).toMatch(/v0\.2\.8 is still unresolved/u);
    // The maintainer's record on main resolves it.
    const main = await recordOnMain("0.2.8 abandoned 2026-12-05 never staged\n");
    await expect(planRelease(appEnv(), input({ sha: main }))).resolves.toMatchObject({
      version: "0.2.11",
    });
  });

  it("refuses to plan while the maintainer's record disagrees with npm", async () => {
    await appPush(repository.main, "refs/heads/release/v0.2.8");
    bench.registry.publish("@ekklesia/ui", "0.2.8", "sha512-x");
    const main = await recordOnMain("0.2.8 abandoned 2026-12-05 never staged\n");
    expect(await refusal(planRelease(env(), input({ sha: main })))).toMatch(
      /records 0\.2\.8 as abandoned, but @ekklesia\/ui has it on npm/u,
    );
  });
});

describe("resuming a release", () => {
  async function recordCommitOnBranch(version: string): Promise<string> {
    const plan = await planRelease(env(), input({ version }));
    const result = await makeReleaseCommit(env(), plan, await mkdtemp(path.join(root, "out-")));
    await appPush(result.commit, `refs/heads/release/v${version}`);
    return result.commit;
  }

  it("resumes from the recorded commit, whose parent it releases, after main moved on", async () => {
    const commit = await recordCommitOnBranch("0.2.11");
    await adminRelease({ draft: true, tag_name: "v0.2.11" });
    const newMain = await advanceMain("later.txt", "Later");
    // The new run takes the Source commit its first run named: the recorded commit's parent.
    const plan = await planRelease(env(), input({ sha: newMain, sourceCommit: repository.main }));
    expect(plan).toMatchObject({ base: repository.main, existingCommit: commit, mode: "resume" });
    // main's new tip is not what a recorded version releases.
    expect(
      await refusal(planRelease(env(), input({ sha: newMain, sourceCommit: newMain }))),
    ).toMatch(/not the Source commit/u);
  });

  it("resumes after the tag was created and the draft exists", async () => {
    const commit = await recordCommitOnBranch("0.2.11");
    await appPush(commit, "refs/tags/v0.2.11");
    await adminRelease({ draft: true, tag_name: "v0.2.11" });
    expect((await planRelease(appEnv(), input())).mode).toBe("resume");
  });

  it("refuses to resume once the release is published", async () => {
    const commit = await recordCommitOnBranch("0.2.11");
    await appPush(commit, "refs/tags/v0.2.11");
    await adminRelease({ draft: false, tag_name: "v0.2.11" });
    expect(await refusal(planRelease(env(), input()))).toMatch(/already released/u);
  });

  it("resumes a version whose draft was deleted: a draft decides nothing (ADR 0108 §20)", async () => {
    const commit = await recordCommitOnBranch("0.2.11");
    await appPush(commit, "refs/tags/v0.2.11");
    expect((await planRelease(appEnv(), input())).mode).toBe("resume");
  });

  it("refuses a version the maintainer recorded: it is spent", async () => {
    const commit = await recordCommitOnBranch("0.2.11");
    await appPush(commit, "refs/tags/v0.2.11");
    const main = await recordOnMain("0.2.11 abandoned 2026-12-05 defect found during approval\n");
    expect(await refusal(planRelease(appEnv(), input({ sha: main })))).toMatch(
      /Version 0\.2\.11 was abandoned .* spent/u,
    );
  });

  it("verifies, never trusts, a recorded commit: a bad one stops the release", async () => {
    const plan = await planRelease(env(), input());
    const made = await makeReleaseCommit(env(), plan, await mkdtemp(path.join(root, "out-")));
    const scratch = await mkdtemp(path.join(root, "bad-"));
    await runGit(repository.checkout, [
      "worktree",
      "add",
      "--quiet",
      "--detach",
      scratch,
      made.commit,
    ]);
    await writeFile(path.join(scratch, "smuggled.txt"), "x\n");
    await runGit(scratch, ["add", "--all"]);
    const tree = await runGit(scratch, ["write-tree"]);
    const bad = await runGit(scratch, ["commit-tree", tree, "-p", repository.main, "-m", "bad"]);
    await runGit(repository.checkout, ["worktree", "remove", "--force", scratch]);
    await appPush(bad, "refs/heads/release/v0.2.11");
    expect(await refusal(planRelease(env(), input()))).toMatch(
      /not exactly its parent with the version edit applied/u,
    );
  });
});

describe("release notes", () => {
  it("uses the notes and title the maintainer typed, with \\n as a new line", async () => {
    const plan = await planRelease(
      env(),
      input({ notes: "Line one\\nLine two", title: "Ekklesia v0.2.11 — Smarter Navigation" }),
    );
    expect(plan.notes).toEqual({
      body: "Line one\nLine two",
      source: "inputs",
      title: "Ekklesia v0.2.11 — Smarter Navigation",
    });
  });

  it("uses a draft release prepared on GitHub, when the credential can see it", async () => {
    await adminRelease({
      body: "# Written on GitHub\n\nBy a person.",
      draft: true,
      name: "Ekklesia v0.2.11 — Prepared",
      tag_name: "v0.2.11",
    });
    const plan = await planRelease(appEnv(), input());
    expect(plan.notes).toMatchObject({ source: "draft", title: "Ekklesia v0.2.11 — Prepared" });
    expect(plan.notes.body).toContain("By a person.");
    expect((await planRelease(appEnv(), input({ notes: "typed" }))).notes).toMatchObject({
      body: "typed",
      source: "inputs",
    });
  });

  it("generates starter notes from GitHub's merge and squash subjects, inventing nothing", async () => {
    const plan = await planRelease(env(), input());
    expect(plan.notes.source).toBe("generated");
    expect(plan.notes.body).toContain("- Prepare the release tooling (#1)");
    expect(plan.notes.body).toContain("- Smarter module navigation (#2)");
    expect(plan.notes.body).toContain("- Release automation (#3)");
    expect(plan.notes.body).not.toContain("Merge pull request");
    expect(plan.notes.body).toContain("Edit this release on GitHub to refine them");
    expect(plan.notes.title).toBe("Ekklesia v0.2.11");
  });

  it("marks the release a pre-release unless told otherwise", async () => {
    expect((await planRelease(env(), input())).prerelease).toBe(true);
    expect((await planRelease(env(), input({ prerelease: false }))).prerelease).toBe(false);
  });
});

describe("the release commit", () => {
  const plan = () => planRelease(env(), input());
  const out = () => mkdtemp(path.join(root, "out-"));

  it("is the base commit plus the version edit and nothing else", async () => {
    const result = await makeReleaseCommit(env(), await plan(), await out());
    expect(result).toMatchObject({ created: true, parent: repository.main, source: "edit" });
    expect(result.changed).toHaveLength(18);
    const changed = (
      await runGit(repository.checkout, ["diff", "--name-only", repository.main, result.commit])
    ).split("\n");
    expect(changed).toHaveLength(18);
    expect(await runGit(repository.checkout, ["show", `${result.commit}:package.json`])).toContain(
      '"version": "0.2.11"',
    );
    expect(
      await releaseCommitProblems(env(), result.commit, "0.2.11", { ancestorOf: repository.main }),
    ).toEqual([]);
  });

  it("changes no ref on the server: nothing is pushed or moved by making it", async () => {
    const before = await serverRefs();
    await makeReleaseCommit(env(), await plan(), await out());
    expect(await serverRefs()).toBe(before);
    expect(await runGit(repository.checkout, ["status", "--porcelain"])).toBe("");
  });

  async function tampered(
    edit: (directory: string) => Promise<void>,
    parent = repository.main,
  ): Promise<string> {
    const scratch = await mkdtemp(path.join(root, "tamper-"));
    await runGit(repository.checkout, ["worktree", "add", "--quiet", "--detach", scratch, parent]);
    const { applyVersionBump } = await import("../scripts/release-version.ts");
    await applyVersionBump(scratch, "0.2.11");
    await edit(scratch);
    await runGit(scratch, ["add", "--all"]);
    const tree = await runGit(scratch, ["write-tree"]);
    const commit = await runGit(scratch, ["commit-tree", tree, "-p", parent, "-m", "tampered"]);
    await runGit(repository.checkout, ["worktree", "remove", "--force", scratch]);
    return commit;
  }
  const problemsOf = async (commit: string) =>
    (await releaseCommitProblems(env(), commit, "0.2.11", { ancestorOf: repository.main })).join(
      "\n",
    );

  it("is refused when it carries anything beyond the version edit", async () => {
    const commit = await tampered((directory) =>
      writeFile(path.join(directory, "smuggled.txt"), "x\n"),
    );
    expect(await problemsOf(commit)).toMatch(
      /not exactly its parent with the version edit applied/u,
    );
  });

  it("is refused when a package was left at another version", async () => {
    const commit = await tampered(async (directory) => {
      const file = path.join(directory, "packages/ui/package.json");
      await writeFile(
        file,
        (await readFile(file, "utf8")).replace('"version": "0.2.11"', '"version": "0.2.6"'),
      );
    });
    expect(await problemsOf(commit)).toMatch(/@ekklesia\/ui is version 0\.2\.6/u);
  });

  it("is refused when its parent is not in main's history", async () => {
    const orphan = await runGit(repository.checkout, [
      "commit-tree",
      `${repository.main}^{tree}`,
      "-m",
      "unrelated",
    ]);
    const commit = await tampered(async () => undefined, orphan);
    expect(await problemsOf(commit)).toMatch(/parent .* is not in main's history/u);
  });

  it("is refused when it has two parents (a merge)", async () => {
    const tree = await runGit(repository.checkout, ["rev-parse", `${repository.main}^{tree}`]);
    const merge = await runGit(repository.checkout, [
      "commit-tree",
      tree,
      "-p",
      repository.main,
      "-p",
      repository.pulls[2] as string,
      "-m",
      "merge",
    ]);
    expect(await problemsOf(merge)).toMatch(/exactly one parent/u);
  });

  it("is made the same way twice from the same base, so a retry cannot differ in content", async () => {
    const one = await makeReleaseCommit(env(), await plan(), await out());
    const two = await makeReleaseCommit(env(), await plan(), await out());
    expect(two.tree).toBe(one.tree);
  });

  it("is made and checked without Git's shared worktree list, which another run in the checkout may delete (#155)", async () => {
    // `git worktree remove` deletes `.git/worktrees` once it is empty, even while another run's
    // `worktree add` is creating its entry there. With a file in its place no worktree can be added
    // at all, so this passes only if making and checking the commit needs none.
    const gitDir = await runGit(repository.checkout, ["rev-parse", "--absolute-git-dir"]);
    await rm(path.join(gitDir, "worktrees"), { force: true, recursive: true });
    await writeFile(path.join(gitDir, "worktrees"), "not a directory\n");
    const head = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
    const result = await makeReleaseCommit(env(), await plan(), await out());
    expect(result).toMatchObject({ created: true, parent: repository.main, source: "edit" });
    expect(
      await releaseCommitProblems(env(), result.commit, "0.2.11", { ancestorOf: repository.main }),
    ).toEqual([]);
    // The checkout's own index, files and HEAD are untouched.
    expect(await runGit(repository.checkout, ["status", "--porcelain"])).toBe("");
    expect(await runGit(repository.checkout, ["rev-parse", "HEAD"])).toBe(head);
  });

  it("is checked by many runs at once in one checkout", async () => {
    const { commit } = await makeReleaseCommit(env(), await plan(), await out());
    const checks = await Promise.all(
      Array.from({ length: 8 }, () =>
        releaseCommitProblems(env(), commit, "0.2.11", { ancestorOf: repository.main }),
      ),
    );
    expect(checks).toEqual(Array.from({ length: 8 }, () => []));
  });
});

describe("a new minor line: a reviewed change moves main's development line, the workflow releases it", () => {
  async function mainAtLine(line: string, edit?: (directory: string) => Promise<void>) {
    const { applyVersionBump, developmentVersionOf } = await import(
      "../scripts/release-version.ts"
    );
    await applyVersionBump(repository.checkout, developmentVersionOf(line));
    await edit?.(repository.checkout);
    await runGit(repository.checkout, ["add", "--all"]);
    await runGit(repository.checkout, ["commit", "--quiet", "-m", `Prepare the ${line} line (#4)`]);
    await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
    const sha = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
    ci(bench, sha);
    return sha;
  }

  it("is released by the version edit once main develops the 0.3 line, and main keeps stating 0.3.0-development", async () => {
    const sha = await mainAtLine("0.3");
    const plan = await planRelease(env(), input({ sha, version: "0.3.0" }));
    expect(plan).toMatchObject({ base: sha, mode: "fresh", versionSource: "edit" });
    const result = await makeReleaseCommit(env(), plan, await mkdtemp(path.join(root, "out-")));
    expect(result).toMatchObject({ created: true, parent: sha, source: "edit" });
    expect(await runGit(repository.checkout, ["show", `${result.commit}:package.json`])).toContain(
      '"version": "0.3.0"',
    );
    expect(await refusal(planRelease(env(), input({ sha, version: "0.3.1" })))).toMatch(
      /next release of the 0\.3 line is 0\.3\.0/u,
    );
    expect(await refusal(planRelease(env(), input({ sha, version: "0.2.11" })))).toMatch(
      /not in the 0\.3 line/u,
    );
  });

  it("refuses a main whose files state a release version: main never carries one (ADR 0082)", async () => {
    const { applyVersionBump } = await import("../scripts/release-version.ts");
    await applyVersionBump(repository.checkout, "0.2.11");
    await runGit(repository.checkout, ["commit", "--quiet", "-am", "Set 0.2.11 (#5)"]);
    await runGit(repository.checkout, ["push", "--quiet", "origin", "main"]);
    const sha = await runGit(repository.checkout, ["rev-parse", "HEAD"]);
    ci(bench, sha);
    expect(await refusal(planRelease(env(), input({ sha })))).toMatch(
      /main does not state a development version/u,
    );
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
    const plan = await planRelease(env(), input({ sha, version: "0.3.0" }));
    expect(
      await refusal(makeReleaseCommit(env(), plan, await mkdtemp(path.join(root, "out-")))),
    ).toMatch(/@ekklesia\/ui .* is version 0\.2\.0-development/u);
  });
});

describe("notes after a release whose commit is not in main's history", () => {
  it("lists only what merged after the last published release, fetching its objects when the checkout lacks them", async () => {
    // A finished release (ADR 0108 §20): published, with the authorization of its sealed manifest.
    const prepared = await prepare();
    const made = { commit: prepared.state.commit };
    await appPush(made.commit, "refs/heads/release/v0.2.11");
    await appPush(made.commit, "refs/tags/v0.2.11");
    const draft = await adminRelease({ draft: true, tag_name: "v0.2.11" });
    const manifest = await readFile(path.join(prepared.out, RELEASE_MANIFEST));
    const bundle = standInBundle({
      predicate: { manifest: { sha256: sha256(manifest) }, version: "0.2.11" },
      predicateType: AUTHORIZATION_PREDICATE_TYPE,
    });
    for (const [name, bytes] of [
      [RELEASE_MANIFEST, manifest],
      [AUTHORIZATION_BUNDLE, bundle],
    ] as const) {
      const uploaded = await fetch(
        `${bench.origins.uploads}/repos/${REPOSITORY}/releases/${draft.id}/assets?name=${encodeURIComponent(name)}`,
        { body: bytes, headers: { Authorization: `Bearer ${bench.admin}` }, method: "POST" },
      );
      expect(uploaded.status).toBe(201);
    }
    const published = await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases/${draft.id}`, {
      body: JSON.stringify({ draft: false }),
      headers: { Authorization: `Bearer ${bench.admin}`, "Content-Type": "application/json" },
      method: "PATCH",
    });
    expect(published.status).toBe(200);
    const tip = await advanceMain("later.txt", "Later work");
    // A fresh checkout, as a workflow run has: it has never seen the release commit.
    const fresh = path.join(root, `fresh-${Date.now()}`);
    await runGit(root, [
      "clone",
      "--quiet",
      "--no-tags",
      "--single-branch",
      "--branch",
      "main",
      repository.adminRemote,
      fresh,
    ]);
    await expect(runGit(fresh, ["cat-file", "-e", `${made.commit}^{commit}`])).rejects.toThrow();
    const later = await planRelease(
      env({ workdir: fresh }),
      input({ sha: tip, version: "0.2.12" }),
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
    ["the release commit being released (0.2.11)", "0.2.11"],
    ["main's own version", BASE_VERSION],
    ["a later release", "0.2.40"],
    ["a minor line's first release", "0.3.0"],
    ["another line's development version", "0.3.0-development"],
    ["a version below the base", "0.1.0"],
  ])("seeds the same base repository from a source at %s", async (_label, version) => {
    const source = await sourceAt(version);
    await bench.close();
    bench = await startBench();
    const seeded = await seedRepository(bench, await mkdtemp(path.join(root, "case-")), { source });
    const manifest = JSON.parse(await readFile(path.join(seeded.checkout, "package.json"), "utf8"));
    expect(manifest.version).toBe(BASE_VERSION);
    expect(await versionedTreeProblems(seeded.checkout, BASE_VERSION)).toEqual([]);
  });
});

describe("getting the release commit into the publish job's checkout", () => {
  // The prepare job makes the release commit; the publish job starts from a FRESH checkout that has
  // never seen it, and on a fresh release `release/v<version>` does not exist yet.
  async function prepared() {
    const plan = await planRelease(env(), input());
    const out = await mkdtemp(path.join(root, "handoff-"));
    const made = await makeReleaseCommit(env(), plan, out);
    const state = { branch: plan.branch, commit: made.commit, version: plan.version };
    return { made, out, state };
  }
  async function publishCheckout(): Promise<ReleaseEnvironment> {
    const fresh = path.join(root, `publish-${Math.random().toString(36).slice(2)}`);
    await runGit(root, [
      "clone",
      "--quiet",
      "--no-tags",
      "--single-branch",
      "--branch",
      "main",
      repository.adminRemote,
      fresh,
    ]);
    return env({ token: bench.appToken, workdir: fresh });
  }
  const has = (environment: ReleaseEnvironment, commit: string) =>
    runGit(environment.workdir, ["cat-file", "-e", `${commit}^{commit}`]).then(
      () => true,
      () => false,
    );

  it("makes a real, verifiable bundle holding exactly the release commit", async () => {
    const { made, out } = await prepared();
    const bundle = path.join(out, "release.bundle");
    await runGit(repository.checkout, ["bundle", "verify", bundle]);
    expect(await runGit(repository.checkout, ["bundle", "list-heads", bundle])).toBe(
      `${made.commit} ${bundleRef("0.2.11")}`,
    );
    expect(await runGit(repository.checkout, ["for-each-ref", "refs/release-bundle"])).toBe("");
  });

  it("brings the commit into a fresh checkout from the bundle when the release branch does not exist", async () => {
    const { made, out, state } = await prepared();
    const publish = await publishCheckout();
    expect(await has(publish, made.commit)).toBe(false);
    expect(await obtainReleaseCommit(publish, state, out, undefined)).toBe("bundle");
    expect(await runGit(publish.workdir, ["rev-parse", `${made.commit}^{tree}`])).toBe(made.tree);
  });

  it("does nothing when the commit is already there", async () => {
    const { out, state } = await prepared();
    expect(await obtainReleaseCommit(env(), state, out, undefined)).toBe("present");
  });

  it("never reads FETCH_HEAD, so runs sharing a checkout cannot read each other's fetches", async () => {
    // Two records at once in one checkout once failed: one run's fetch rewrote FETCH_HEAD while the
    // other read it. Each fetch now lands in a private ref of its own, removed afterwards.
    const { made, out, state } = await prepared();
    const publish = await publishCheckout();
    const sentinel = path.join(publish.workdir, ".git", "FETCH_HEAD");
    await writeFile(sentinel, "untouched\n");
    expect(await Promise.all(Array.from({ length: 6 }, () => fetchMain(publish)))).toEqual(
      Array(6).fill(repository.main),
    );
    expect(await obtainReleaseCommit(publish, state, out, undefined)).toBe("bundle");
    expect(await has(publish, made.commit)).toBe(true);
    expect(await readFile(sentinel, "utf8")).toBe("untouched\n");
    expect(await runGit(publish.workdir, ["for-each-ref", "refs/ekklesia-release"])).toBe("");
  });

  it("recovers an interrupted release from the branch it already pushed, when there is no bundle", async () => {
    const { made, out, state } = await prepared();
    await rm(path.join(out, "release.bundle"));
    const publish = await publishCheckout();
    await appPush(made.commit, `refs/heads/${state.branch}`);
    expect(await obtainReleaseCommit(publish, state, out, made.commit)).toBe("branch");
    expect(await has(publish, made.commit)).toBe(true);
  });

  it("stops with a clear message when neither the bundle nor the branch exists", async () => {
    const { made, out, state } = await prepared();
    await rm(path.join(out, "release.bundle"));
    const publish = await publishCheckout();
    const message = await refusal(obtainReleaseCommit(publish, state, out, undefined));
    expect(message).toMatch(
      /is not in this checkout, the artifact holds no release\.bundle, and release\/v0\.2\.11 does not exist/u,
    );
    expect(await has(publish, made.commit)).toBe(false);
  });

  it("refuses a bundle that carries a different commit than the one that was verified", async () => {
    const { out, state } = await prepared();
    const other = await runGit(repository.checkout, [
      "commit-tree",
      `${repository.main}^{tree}`,
      "-p",
      repository.main,
      "-m",
      "other",
    ]);
    await createReleaseBundle(
      env(),
      { commit: other, parent: repository.main },
      "0.2.11",
      path.join(out, "release.bundle"),
    );
    expect(
      await refusal(obtainReleaseCommit(await publishCheckout(), state, out, undefined)),
    ).toMatch(/is not the release commit that was verified/u);
  });

  it("reports an unreachable server as a failure when it has to fetch the branch, never as an absent branch", async () => {
    const { made, out, state } = await prepared();
    await rm(path.join(out, "release.bundle"));
    const broken = { ...(await publishCheckout()), gitRemote: path.join(root, "no-such.git") };
    await expect(obtainReleaseCommit(broken, state, out, made.commit)).rejects.toThrow(
      /git fetch failed/u,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// A prepared release: plan, commit, a train built from the commit, seal
// ---------------------------------------------------------------------------------------------

interface Prepared {
  readonly plan: ReleasePlan;
  readonly state: ReleaseState;
  readonly out: string;
  readonly manifest: ReleaseManifest;
}

async function prepare(overrides: Partial<PlanInput> = {}): Promise<Prepared> {
  const plan = await planRelease(env(), input(overrides));
  const out = await mkdtemp(path.join(root, "prepared-"));
  const made = await makeReleaseCommit(env(), plan, out);
  const train = path.join(out, "package-train");
  const directory = path.join(train, `ekklesia-${plan.version}`);
  await mkdir(directory, { recursive: true });
  await writeReleaseDirectory(directory, { revision: made.commit, version: plan.version });
  const state = await sealRelease(env(), plan, made, out, train);
  const manifest = JSON.parse(
    await readFile(path.join(out, RELEASE_MANIFEST), "utf8"),
  ) as ReleaseManifest;
  return { manifest, out, plan, state };
}

const identity = (state: ReleaseState) => ({
  manifestSha256: state.manifestSha256,
  revision: state.commit,
  version: state.version,
});

function evidence(state: ReleaseState, staged: readonly string[]): Buffer {
  return Buffer.from(
    `${JSON.stringify({
      packageTrain: identity(state),
      packages: staged.map((name, index) => ({
        integrity: "sha512-x",
        name,
        stageId: `stage-${index}`,
        state: "staged",
        version: state.version,
      })),
      registry: "https://registry.npmjs.org/",
      stagingEvidence: 1,
      stagingTag: "ekklesia-staging",
    })}\n`,
  );
}

/** What npm holds once the maintainer approved the train and `promote` ran: by default, a release
 * on `latest`, or a pre-release on `next` with npm's placeholder keeping `latest` (ADR 0108 §7). */
/**
 * Publish one of the train's packages to the stand-in npm as npm serves it: the sealed tarball, the
 * bytes every authorization of the version names, under the integrity the manifest states.
 */
async function publishPackage(prepared: Prepared, name: string, tags: Record<string, string>) {
  const entry = prepared.manifest.packages.find((candidate) => candidate.name === name);
  if (entry === undefined) throw new Error(`${name} is not in the train`);
  const bytes = await readFile(
    path.join(prepared.out, prepared.state.trainDirectory, tarballName(entry.name, entry.version)),
  );
  bench.registry.publish(entry.name, entry.version, entry.integrity, tags, bytes);
}

async function publishTrain(
  prepared: Prepared,
  tags: Record<string, string> = prepared.state.prerelease
    ? { latest: "0.0.0-stage", next: prepared.state.version }
    : { latest: prepared.state.version },
) {
  for (const entry of prepared.manifest.packages) await publishPackage(prepared, entry.name, tags);
  const records = await mkdtemp(path.join(root, "records-"));
  const publication = path.join(records, PUBLICATION_RECORD);
  const promotion = path.join(records, PROMOTION_RECORD);
  const provenance = path.join(records, PROVENANCE_RECORD);
  // The staging evidence publish handed on: what `ready` keeps in the draft.
  const staging = path.join(records, STAGING_EVIDENCE);
  const authorization = path.join(records, AUTHORIZATION_BUNDLE);
  await writeFile(staging, evidence(prepared.state, []));
  await writeFile(
    publication,
    JSON.stringify({ packageTrain: identity(prepared.state), publicationRecord: 2 }),
  );
  await writeFile(
    provenance,
    JSON.stringify(provenanceRecord(prepared.state, {}, prepared.manifest)),
  );
  await writeFile(
    promotion,
    JSON.stringify({
      packageTrain: identity(prepared.state),
      prerelease: prepared.state.prerelease,
      promotionRecord: 1,
    }),
  );
  return { authorization, promotion, provenance, publication, staging };
}

type Records = Awaited<ReturnType<typeof publishTrain>>;

const evidencePaths = (records: Records) => ({
  provenanceRecord: records.provenance,
  publicationRecord: records.publication,
  stagingEvidence: records.staging,
});

/** What `authorize` signs for the release, and finalize's first step keeps (ADR 0108 §19, §20). */
async function authorize(prepared: Prepared, records: Records, run = { attempt: "1", id: "42" }) {
  const files = await authorizedFiles(prepared.state, prepared.out, evidencePaths(records));
  const statement = releaseAuthorizationStatement(env(), prepared.state, files, run);
  await writeFile(records.authorization, standInBundle(statement));
  const bundle = await heldFile(AUTHORIZATION_BUNDLE, records.authorization);
  return { bundle, files, statement };
}

async function authorizeAndKeep(prepared: Prepared, records: Records) {
  const authorized = await authorize(prepared, records);
  await keepAuthorization(appEnv(), prepared.state, authorized.files, authorized.bundle, ACTORS);
  return authorized;
}

/** What `scripts/verify-provenance.ts` writes for a release whose every package verified: each of
 * the manifest's packages with its provenance bundle's SHA-256 and transparency log index. */
function provenanceRecord(
  state: ReleaseState,
  release: Record<string, string> = {},
  manifest?: Pick<ReleaseManifest, "packages">,
) {
  return {
    auditSignatures: "passed",
    packages:
      manifest === undefined
        ? Array.from({ length: 9 }, (_, index) => ({ name: `package-${index}` }))
        : manifest.packages.map((entry, index) => ({
            integrity: entry.integrity,
            name: entry.name,
            provenance: {
              bundleSha256: sha256(`provenance of ${entry.name}`),
              predicateType: "https://slsa.dev/provenance/v1",
              transparencyLogIndex: String(1000 + index),
            },
            run: { attempt: "1", id: "42" },
            version: entry.version,
          })),
    provenanceRecord: 1,
    release: {
      base: state.parent,
      commit: state.commit,
      releaseManifestSha256: state.releaseManifest.sha256,
      version: state.version,
      ...release,
    },
  };
}

const noWait = { attempts: 2, intervalMs: 0 };

describe("seal: the release manifest (ADR 0108 §18, §19)", () => {
  it("states the composition, the classification, the pinned images, and main's rules and CI evidence", async () => {
    const { manifest, state } = await prepare();
    expect(manifest).toMatchObject({
      base: repository.main,
      branch: "release/v0.2.11",
      commit: state.commit,
      prerelease: true,
      releaseManifest: 1,
      repository: REPOSITORY,
      tag: "v0.2.11",
      version: "0.2.11",
      workflowRun: "42",
    });
    expect(manifest.assets).toEqual(state.artifacts);
    expect(manifest.assets.map((asset) => asset.name)).toContain("ekklesia-package-train.json");
    expect(manifest.packages).toHaveLength(PUBLIC_PACKAGES.length);
    expect(manifest.packages.every((entry) => entry.integrity.startsWith("sha512-"))).toBe(true);
    const [reference, digest] = PINNED_IMAGE.split("@");
    expect(manifest.images).toEqual([{ digest, file: "deploy/compose.yaml", reference }]);
    expect(manifest.update).toEqual(UPDATE_FACTS);
    expect(manifest.main.ci).toMatchObject({ commit: repository.main, kind: "push" });
    expect(manifest.main.rules.map((rule) => rule.type)).toContain("pull_request");
    expect(
      sha256(await readFile(path.join((await prepare()).out, RELEASE_MANIFEST))),
    ).not.toBeUndefined();
    expect(state.releaseManifest.name).toBe(RELEASE_MANIFEST);
  });

  it("states the maintainer's classification: a release is not a pre-release", async () => {
    const { manifest, state } = await prepare({ prerelease: false });
    expect(manifest.prerelease).toBe(false);
    expect(state.prerelease).toBe(false);
  });

  it("states nothing about being updated to where the release has no such file, and refuses one that is wrong", async () => {
    const facts = async (text: string | undefined) => {
      const file = path.join(repository.checkout, "deploy/dashboard-update.json");
      if (text === undefined) await rm(file);
      else await writeFile(file, text);
      await runGit(repository.checkout, ["add", "--all"]);
      const tree = await runGit(repository.checkout, ["write-tree"]);
      const commit = await runGit(repository.checkout, ["commit-tree", tree.trim(), "-m", "Facts"]);
      return updateFacts(env(), commit.trim(), "0.2.11");
    };
    expect(await facts(undefined)).toBeUndefined();
    expect(await facts(JSON.stringify(UPDATE_FACTS))).toEqual(UPDATE_FACTS);
    expect(await refusal(facts("{"))).toMatch(/dashboard-update\.json does not state/u);
    expect(await refusal(facts(JSON.stringify({ ...UPDATE_FACTS, from: ["0.2.11"] })))).toMatch(
      /does not state what an update to 0\.2\.11 needs/u,
    );
  });

  it("refuses to seal a release without CI evidence", async () => {
    const plan = await planRelease(env(), input());
    const out = await mkdtemp(path.join(root, "sealed-"));
    const made = await makeReleaseCommit(env(), plan, out);
    const train = path.join(out, "train");
    await mkdir(path.join(train, "x"), { recursive: true });
    await writeReleaseDirectory(path.join(train, "x"), {
      revision: made.commit,
      version: "0.2.11",
    });
    expect(await refusal(sealRelease(env(), { ...plan, ci: undefined }, made, out, train))).toMatch(
      /no CI evidence/u,
    );
  });

  it("finds a changed file, and a manifest the prepare job did not seal", async () => {
    const { out, state } = await prepare();
    expect(await artifactProblems(state, out, state.releaseManifest.sha256)).toEqual([]);
    expect((await artifactProblems(state, out, "0".repeat(64))).join("\n")).toMatch(
      /not the one the prepare job sealed/u,
    );
    const tarball = state.artifacts.find((artifact) => artifact.name.endsWith(".tgz"));
    await writeFile(path.join(out, state.trainDirectory, tarball?.name as string), "changed");
    expect((await artifactProblems(state, out, undefined)).join("\n")).toMatch(
      /is not the sealed file/u,
    );
  });
});

describe("record: the draft, the branch and the tag, before any npm step (ADR 0108 §4)", () => {
  const record = (prepared: Prepared, overrides: Partial<ReleaseEnvironment> = {}) =>
    recordRelease(appEnv(overrides), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
      appId: bench.app.id,
      expectedManifestSha256: prepared.state.releaseManifest.sha256,
    });

  it("records nothing unless the Source commit, read again from the run's own inputs, is the release's base", async () => {
    const prepared = await prepare();
    const before = await serverRefs();
    for (const sourceCommit of ["", prepared.state.parent.slice(0, 12), "0".repeat(40)]) {
      const message = await refusal(
        recordRelease(appEnv(), prepared.state, prepared.out, {
          actors: ACTORS,
          appId: bench.app.id,
          expectedManifestSha256: prepared.state.releaseManifest.sha256,
          sourceCommit,
        }),
      );
      expect(message).toMatch(/Source commit/u);
    }
    // Nothing was written: no branch, no tag, no draft.
    expect(await serverRefs()).toEqual(before);
    expect(draftsFor(prepared.state.tag)).toEqual([]);
  });

  it("records nothing when the base it was sealed with is not the release commit's own parent, even with a Source commit that agrees with that base", async () => {
    // The release commit is built on main as it is now; main then moves on, and what prepare hands
    // on claims the new tip as the base, in the state and in a manifest sealed to match. Every check
    // that reads only what prepare handed on agrees with it, and so does the Source commit.
    const prepared = await prepare();
    const later = await advanceMain("later.txt", "Later");
    const bytes = Buffer.from(
      `${JSON.stringify({ ...prepared.manifest, base: later }, null, 2)}\n`,
    );
    await writeFile(path.join(prepared.out, RELEASE_MANIFEST), bytes);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const state: ReleaseState = {
      ...prepared.state,
      parent: later,
      releaseManifest: { ...prepared.state.releaseManifest, sha256: digest },
    };
    const before = await serverRefs();
    const message = await refusal(
      recordRelease(appEnv(), state, prepared.out, {
        actors: ACTORS,
        appId: bench.app.id,
        expectedManifestSha256: digest,
        sourceCommit: later,
      }),
    );
    expect(message).toContain(
      `The release commit's parent ${prepared.state.parent.slice(0, 12)} is not the base ${later.slice(0, 12)} this release was sealed with.`,
    );
    expect(message).toContain(
      `This run releases ${prepared.state.parent.slice(0, 12)}, not the Source commit ${later.slice(0, 12)}`,
    );
    // Nothing was written: no branch, no tag, no draft.
    expect(await serverRefs()).toEqual(before);
    expect(draftsFor(prepared.state.tag)).toEqual([]);
  });

  it("creates the complete draft, then the branch and the tag at the release commit; main is untouched", async () => {
    const prepared = await prepare();
    const before = await runGit(repositoryState().gitDir, ["rev-parse", "refs/heads/main"]);
    const result = await record(prepared);
    expect(result).toMatchObject({ branch: "created", published: false, tag: "created" });
    const refs = await serverRefs();
    expect(refs).toContain(`refs/heads/release/v0.2.11 ${prepared.state.commit}`);
    expect(refs).toContain(`refs/tags/v0.2.11 ${prepared.state.commit}`);
    expect(await runGit(repositoryState().gitDir, ["rev-parse", "refs/heads/main"])).toBe(before);
    const [draft] = draftsFor("v0.2.11");
    expect(draft).toMatchObject({ prerelease: true, targetCommitish: prepared.state.commit });
    expect(draft?.assets.map((asset) => asset.name).sort()).toEqual(
      [...prepared.state.artifacts.map((artifact) => artifact.name), RELEASE_MANIFEST].sort(),
    );
    // Nobody but a writer sees it yet.
    const anonymous = await pages<ReleaseObject>(env({ token: undefined }), "/releases", {
      anonymous: true,
    });
    expect(anonymous).toEqual([]);
  });

  it("records again, and twice at once, without a second draft, branch, tag or asset", async () => {
    const prepared = await prepare();
    await record(prepared);
    expect(await record(prepared)).toMatchObject({ branch: "found", tag: "found" });
    const twice = await Promise.all([record(prepared), record(prepared)]);
    expect(new Set(twice.map((result) => result.draftId)).size).toBe(1);
    expect(draftsFor("v0.2.11")).toHaveLength(1);
    const names = draftsFor("v0.2.11")[0]?.assets.map((asset) => asset.name) ?? [];
    expect(new Set(names).size).toBe(names.length);
  });

  it("creates two drafts at once only to keep one", async () => {
    const prepared = await prepare();
    const results = await Promise.all([record(prepared), record(prepared), record(prepared)]);
    expect(new Set(results.map((result) => result.draftId)).size).toBe(1);
    expect(draftsFor("v0.2.11")).toHaveLength(1);
  });

  it("waits for a concurrent run to delete its duplicate draft, and refuses two that stay", async () => {
    const prepared = await prepare();
    const kept = await adminRelease({ draft: true, tag_name: "v0.2.11" });
    const duplicate = await adminRelease({ draft: true, tag_name: "v0.2.11" });
    const options = {
      actors: ACTORS,
      appId: bench.app.id,
      expectedManifestSha256: prepared.state.releaseManifest.sha256,
    };
    // The run began while both drafts existed; the other run deletes its own while this one waits.
    const waits: number[] = [];
    const result = await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      ...options,
      settle: {
        attempts: 3,
        intervalMs: 10,
        sleep: async (ms) => {
          waits.push(ms);
          const response = await fetch(
            `${bench.origins.api}/repos/${REPOSITORY}/releases/${duplicate.id}`,
            { headers: { Authorization: `Bearer ${bench.admin}` }, method: "DELETE" },
          );
          expect(response.status).toBe(204);
        },
      },
    });
    expect(waits).toEqual([10]);
    expect(result.draftId).toBe(kept.id);
    expect(draftsFor("v0.2.11").map((draft) => draft.id)).toEqual([kept.id]);

    // Two drafts that are still there after the waits are a person's to sort out.
    await adminRelease({ draft: true, tag_name: "v0.2.11" });
    waits.length = 0;
    const message = await refusal(
      recordRelease(appEnv(), prepared.state, prepared.out, {
        sourceCommit: prepared.state.parent,
        ...options,
        settle: { attempts: 3, intervalMs: 10, sleep: async (ms) => void waits.push(ms) },
      }),
    );
    expect(waits).toEqual([10, 10]);
    expect(message).toMatch(/2 draft releases name v0\.2\.11\. Delete all but one by hand/u);
  });

  it("refuses a credential that cannot write, leaving nothing behind", async () => {
    const prepared = await prepare();
    const before = await serverRefs();
    await expect(record(prepared, { token: bench.readToken })).rejects.toThrow();
    expect(await serverRefs()).toBe(before);
    expect(repositoryState().releases).toEqual([]);
  });

  it("refuses an attempt re-run by someone who is not a maintainer", async () => {
    const prepared = await prepare();
    const message = await refusal(
      recordRelease(appEnv(), prepared.state, prepared.out, {
        sourceCommit: prepared.state.parent,
        actors: { actor: MAINTAINER, triggeringActor: "a-writer" },
      }),
    );
    expect(message).toMatch(/triggered by "a-writer"/u);
    expect(repositoryState().releases).toEqual([]);
  });

  it("refuses an artifact whose manifest is not the one the prepare job sealed", async () => {
    const prepared = await prepare();
    const message = await refusal(
      recordRelease(appEnv(), prepared.state, prepared.out, {
        sourceCommit: prepared.state.parent,
        actors: ACTORS,
        expectedManifestSha256: "0".repeat(64),
      }),
    );
    expect(message).toMatch(/not the one the prepare job sealed/u);
  });

  it("refuses while another release is unresolved, before writing anything", async () => {
    const prepared = await prepare();
    await appPush(repository.main, "refs/heads/release/v0.2.8");
    expect(await refusal(record(prepared))).toMatch(/v0\.2\.8 is still unresolved/u);
    expect(draftsFor("v0.2.11")).toEqual([]);
  });

  it("refuses a version main's record resolved, whatever the checkout says", async () => {
    const prepared = await prepare();
    await record(prepared);
    await recordOnMain("0.2.11 abandoned 2026-12-05 defect found during approval\n");
    expect(await refusal(record(prepared))).toMatch(/was abandoned/u);
  });

  it("makes a deleted draft again when it resumes: a draft decides nothing", async () => {
    const prepared = await prepare();
    await record(prepared);
    for (const draft of draftsFor("v0.2.11")) {
      await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases/${draft.id}`, {
        headers: { Authorization: `Bearer ${bench.admin}` },
        method: "DELETE",
      });
    }
    expect(draftsFor("v0.2.11")).toEqual([]);
    await expect(record(prepared)).resolves.toMatchObject({ branch: "found", tag: "found" });
    expect(draftsFor("v0.2.11")).toHaveLength(1);
  });

  it("finds a ruleset that would stop the App before it writes anything", async () => {
    await bench.close();
    bench = await startBench();
    repository = await seedRepository(bench, await mkdtemp(path.join(root, "strict-")), {
      protect: false,
    });
    bench.github.addRuleset(REPOSITORY, {
      bypassActors: [{ actor_id: null, actor_type: "OrganizationAdmin", bypass_mode: "always" }],
      include: ["~ALL"],
      name: "every tag for administrators",
      rules: [{ type: "creation" }],
      target: "tag",
    });
    bench.github.addRuleset(REPOSITORY, {
      include: ["~DEFAULT_BRANCH"],
      name: "main",
      rules: [
        {
          parameters: {
            required_status_checks: CI_CHECKS.map((context) => ({
              context,
              integration_id: 15368,
            })),
          },
          type: "required_status_checks",
        },
      ],
      target: "branch",
    });
    ci(bench, repository.main);
    const prepared = await prepare();
    expect(await refusal(record(prepared))).toMatch(
      /"every tag for administrators" restricts creating refs\/tags\/v0\.2\.11, and this credential cannot bypass it/u,
    );
    expect(repositoryState().releases).toEqual([]);
  });

  it("lets a new run's manifest replace the earlier run's when only the run differs", async () => {
    const first = await prepare({ runId: "42" });
    await record(first);
    const second = await prepare({ runId: "43" });
    expect(second.state.commit).toBe(first.state.commit);
    expect(second.state.releaseManifest.sha256).not.toBe(first.state.releaseManifest.sha256);
    await record(second);
    const manifests = draftsFor("v0.2.11")[0]?.assets.filter(
      (asset) => asset.name === RELEASE_MANIFEST,
    );
    expect(manifests).toHaveLength(1);
    expect(manifests?.[0]?.digest).toBe(`sha256:${second.state.releaseManifest.sha256}`);
  });

  it("refuses a new run whose manifest describes another release, and replaces nothing", async () => {
    const first = await prepare({ runId: "42" });
    await record(first);
    const reclassified = await prepare({ prerelease: false, runId: "43" });
    expect(await refusal(record(reclassified))).toMatch(
      /holds a ekklesia-release-manifest\.json that describes another release/u,
    );
    const manifests = draftsFor("v0.2.11")[0]?.assets.filter(
      (asset) => asset.name === RELEASE_MANIFEST,
    );
    expect(manifests?.[0]?.digest).toBe(`sha256:${first.state.releaseManifest.sha256}`);
  });

  it("keeps the draft's tag through every edit, which GitHub drops from an edit that does not name it", async () => {
    // What GitHub does, and the 0.2.11 release run met: a draft edited without `tag_name` becomes
    // `untagged-<hash>`, and the next step's lookup by tag finds no release.
    const unbound = await adminRelease({ draft: true, tag_name: "v9.9.9" });
    await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases/${unbound.id}`, {
      body: JSON.stringify({ body: "edited" }),
      headers: { Authorization: `Bearer ${bench.admin}`, "Content-Type": "application/json" },
      method: "PATCH",
    });
    expect(draftsFor("v9.9.9")).toHaveLength(0);

    const prepared = await prepare();
    const { draftId } = await record(prepared);
    expect(draftsFor("v0.2.11").map((draft) => draft.id)).toEqual([draftId]);
    // A run again edits the draft once more, and still finds it by its tag.
    await record(prepared);
    expect(draftsFor("v0.2.11").map((draft) => draft.id)).toEqual([draftId]);
    expect(await pullEvidence(appEnv(), prepared.state, undefined)).toBeUndefined();
  });

  it("keeps the notes a maintainer wrote in the draft over generated ones", async () => {
    await adminRelease({ body: "Written by a person.", draft: true, tag_name: "v0.2.11" });
    const prepared = await prepare();
    expect(prepared.state.notes.source).toBe("generated");
    await record(prepared);
    expect(draftsFor("v0.2.11")[0]?.body).toBe("Written by a person.");
  });

  it("never replaces an asset with other bytes", async () => {
    const prepared = await prepare();
    const { draftId } = await record(prepared);
    const asset = draftsFor("v0.2.11")[0]?.assets.find((entry) => entry.name.endsWith(".tgz"));
    await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases/assets/${asset?.id}`, {
      headers: { Authorization: `Bearer ${bench.admin}` },
      method: "DELETE",
    });
    await fetch(
      `${bench.origins.uploads}/repos/${REPOSITORY}/releases/${draftId}/assets?name=${encodeURIComponent(asset?.name as string)}`,
      { body: "other", headers: { Authorization: `Bearer ${bench.admin}` }, method: "POST" },
    );
    expect(await refusal(record(prepared))).toMatch(/has other bytes than the artifact/u);
  });
});

describe("the staging evidence lives in the draft (ADR 0108 §9)", () => {
  async function recorded() {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    return prepared;
  }

  it("is kept, read back, replaced only by a later copy of itself, and never lost", async () => {
    const { state } = await recorded();
    expect(await pullEvidence(appEnv(), state, undefined)).toBeUndefined();
    const first = evidence(state, ["@ekklesia/contracts"]);
    expect(await pushEvidence(appEnv(), state, first)).toBe("attached");
    expect(Buffer.from((await pullEvidence(appEnv(), state, sha256(first))) as Uint8Array)).toEqual(
      first,
    );
    expect(await pushEvidence(appEnv(), state, first)).toBe("unchanged");
    const later = evidence(state, ["@ekklesia/contracts", "@ekklesia/design-tokens"]);
    expect(await pushEvidence(appEnv(), state, later)).toBe("replaced");
    expect(Buffer.from((await pullEvidence(appEnv(), state, sha256(later))) as Uint8Array)).toEqual(
      later,
    );
    expect(await refusal(pushEvidence(appEnv(), state, evidence(state, ["@ekklesia/ui"])))).toMatch(
      /leaves out @ekklesia\/contracts, @ekklesia\/design-tokens/u,
    );
  });

  it("tells the maintainer, in the run's summary, each package's stage ID, SHASUM and integrity from the sealed tarball (§9)", async () => {
    const { out, state } = await prepare();
    const trainDirectory = path.join(out, state.trainDirectory);
    const manifest = JSON.parse(
      await readFile(path.join(trainDirectory, PACKAGE_TRAIN_MANIFEST), "utf8"),
    ) as PackageTrainManifest;
    const tarballs = new Map<string, Uint8Array>();
    for (const entry of manifest.packages) {
      tarballs.set(entry.file, await readFile(path.join(trainDirectory, entry.file)));
    }
    const [first, second, third] = manifest.packages;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("the train has fewer than three packages");
    }
    const stageId = "0123abcd-0000-4000-8000-00000000abcd";
    const kept = Buffer.from(
      JSON.stringify({
        packages: [
          { name: first.name, stageId, state: "staged" },
          {
            name: second.name,
            stageId: "0123abcd-0000-4000-8000-00000000ef01",
            state: "published",
          },
          // Anything but a stage ID is never written into the table as one.
          { name: third.name, stageId: "x` | **approve**", state: "staged" },
        ],
      }),
    );
    const lines = stagedPackagesSummary(state, manifest, tarballs, kept);
    expect(lines[0]).toContain(`the release commit \`${state.commit}\``);
    expect(lines[0]).toContain(`\`main\` at \`${state.parent}\``);
    const rows = lines.filter((line) => line.startsWith("| `@ekklesia/"));
    expect(rows).toHaveLength(manifest.packages.length);
    const sha1 = (file: string) =>
      createHash("sha1")
        .update(tarballs.get(file) as Uint8Array)
        .digest("hex");
    expect(rows).toContain(
      `| \`${first.name}\` | ${state.version} | staged | \`${stageId}\` | \`${sha1(first.file)}\` | \`${first.integrity}\` |`,
    );
    expect(rows.find((row) => row.startsWith(`| \`${second.name}\``))).toContain("| published |");
    expect(rows.find((row) => row.startsWith(`| \`${third.name}\``))).toContain(
      "| staged | none |",
    );
    const fourth = manifest.packages[3];
    if (fourth !== undefined) {
      expect(rows.find((row) => row.startsWith(`| \`${fourth.name}\``))).toContain(
        "| not staged | none |",
      );
    }
    // The integrity is the sealed one, and it is the tarball's own.
    for (const entry of manifest.packages) {
      const bytes = tarballs.get(entry.file) as Uint8Array;
      expect(entry.integrity).toBe(`sha512-${createHash("sha512").update(bytes).digest("base64")}`);
    }
    // Evidence that cannot be read still lists every package, with no state from it.
    const unread = stagedPackagesSummary(state, manifest, tarballs, Buffer.from("not json"));
    expect(unread.filter((line) => line.includes("| not staged | none |"))).toHaveLength(
      manifest.packages.length,
    );
  });

  it("uses the draft's evidence only at the SHA-256 the earlier run's summary states (§9, §17)", async () => {
    const { state } = await recorded();
    const kept = evidence(state, ["@ekklesia/contracts", "@ekklesia/design-tokens"]);
    await pushEvidence(appEnv(), state, kept);
    // Without the earlier run's digest, evidence on the draft is never imported.
    expect(await refusal(pullEvidence(appEnv(), state, undefined))).toMatch(
      /holds staging-evidence\.json from an earlier run\. .*run again with Staging evidence set to it/u,
    );
    // Someone with Write swaps one stage ID for another well-formed one: same train, same bytes
    // sealed, same digests. Nothing it says is staged on or recommended, whatever it names.
    const swapped = Buffer.from(
      kept.toString("utf8").replace('"stage-1"', '"0f0e0d0c-0b0a-4090-8070-605040302010"'),
    );
    expect(swapped.equals(kept)).toBe(false);
    await replaceDraftAsset(state, "staging-evidence.json", swapped);
    expect(await refusal(pullEvidence(appEnv(), state, sha256(kept)))).toMatch(
      /is not the one the earlier run kept: its SHA-256 is not the one given\. Nothing was staged/u,
    );
    expect(await refusal(pullEvidence(appEnv(), state, undefined))).toMatch(/from an earlier run/u);
    // A digest that is not one the summary could state is refused before anything is read.
    expect(await refusal(pullEvidence(appEnv(), state, "A".repeat(64)))).toMatch(
      /64 lowercase hexadecimal characters/u,
    );
    // Evidence removed from the draft when a digest was given is refused, not taken as "none".
    await deleteDraftAsset(state, "staging-evidence.json");
    expect(await refusal(pullEvidence(appEnv(), state, sha256(kept)))).toMatch(
      /holds no staging-evidence\.json, but its SHA-256 was given/u,
    );
    expect(await pullEvidence(appEnv(), state, undefined)).toBeUndefined();
  });

  it("puts the run's own copy back on a draft that fell behind it, before a re-run restores it (#396)", async () => {
    const { state } = await recorded();
    const first = evidence(state, ["@ekklesia/contracts"]);
    await pushEvidence(appEnv(), state, first);
    // The next push failed, and the run still kept the later evidence as its own copy.
    const later = evidence(state, ["@ekklesia/contracts", "@ekklesia/design-tokens"]);
    expect(await refusal(pullEvidence(appEnv(), state, sha256(later)))).toMatch(
      /is not the one the earlier run kept/u,
    );
    expect(await catchUpEvidence(appEnv(), state, later)).toBe("replaced");
    expect(Buffer.from((await pullEvidence(appEnv(), state, sha256(later))) as Uint8Array)).toEqual(
      later,
    );
    expect(await catchUpEvidence(appEnv(), state, later)).toBe("current");
    // The draft push's own rules hold: a copy that leaves out a package the draft names is refused.
    expect(await refusal(catchUpEvidence(appEnv(), state, first))).toMatch(
      /leaves out @ekklesia\/design-tokens/u,
    );
    // Evidence gone from the draft is attached again from the run's copy.
    await deleteDraftAsset(state, "staging-evidence.json");
    expect(await catchUpEvidence(appEnv(), state, later)).toBe("attached");
    expect(Buffer.from((await pullEvidence(appEnv(), state, sha256(later))) as Uint8Array)).toEqual(
      later,
    );
  });

  it("reads the attestation store with the job's own token, so a spent allowance without one stops nothing (#198)", async () => {
    const { state } = await recorded();
    await pushEvidence(appEnv(), state, evidence(state, ["@ekklesia/contracts"]));
    const later = evidence(state, ["@ekklesia/contracts", "@ekklesia/design-tokens"]);
    // The runner's allowance for requests without a credential is spent, as on 0.2.13's runners.
    bench.github.setAnonymousRateLimit(0);
    try {
      // Replacing the draft's evidence first asks the store whether an authorization covers the
      // draft, which fails closed without a credential...
      await expect(pushEvidence(appEnv(), state, later)).rejects.toThrow(/HTTP 403/u);
      // ...and is answered with the job's own token, whose 404 is "none".
      expect(await pushEvidence(appEnv({ storeToken: bench.readToken }), state, later)).toBe(
        "replaced",
      );
    } finally {
      bench.github.setAnonymousRateLimit(60);
    }
    expect(Buffer.from((await pullEvidence(appEnv(), state, sha256(later))) as Uint8Array)).toEqual(
      later,
    );
  });

  it("takes the SHA-256 from the copy this run kept before the maintainer's input, which a rerun cannot change", () => {
    const kept = Buffer.from("kept by an earlier attempt\n");
    expect(trustedEvidenceSha256(kept, "a".repeat(64))).toBe(sha256(kept));
    expect(trustedEvidenceSha256(kept, undefined)).toBe(sha256(kept));
    expect(trustedEvidenceSha256(undefined, "a".repeat(64))).toBe("a".repeat(64));
    expect(trustedEvidenceSha256(undefined, "")).toBeUndefined();
    expect(trustedEvidenceSha256(undefined, undefined)).toBeUndefined();
  });

  it("refuses evidence of another train", async () => {
    const { state } = await recorded();
    const other = evidence({ ...state, commit: "f".repeat(40) }, ["@ekklesia/ui"]);
    expect(await refusal(pushEvidence(appEnv(), state, other))).toMatch(
      /does not belong to 0\.2\.11/u,
    );
  });

  it("checks what it reads back belongs to this release", () => {
    const state = { commit: "a".repeat(40), manifestSha256: "b".repeat(64), version: "0.2.11" };
    const format = { key: "publicationRecord", value: 2 };
    const good = Buffer.from(
      JSON.stringify({
        packageTrain: {
          manifestSha256: state.manifestSha256,
          revision: state.commit,
          version: "0.2.11",
        },
        publicationRecord: 2,
      }),
    );
    expect(belongsProblems(good, state, "x", format)).toEqual([]);
    for (const bad of [
      Buffer.from(JSON.stringify({ ...JSON.parse(good.toString()), publicationRecord: 1 })),
      Buffer.from(
        JSON.stringify({
          packageTrain: { ...identity(state as ReleaseState), version: "0.2.10" },
          publicationRecord: 2,
        }),
      ),
      Buffer.from("{}"),
      Buffer.from("not json"),
    ]) {
      expect(belongsProblems(bad, state, "x", format)).toHaveLength(1);
    }
  });
});

describe("finalize: published, immutable and complete (ADR 0108 §10)", () => {
  async function ready(overrides: Partial<PlanInput> = {}) {
    const prepared = await prepare(overrides);
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    await pushEvidence(appEnv(), prepared.state, evidence(prepared.state, []));
    return prepared;
  }
  /** npm holds the train, and the release is authorized and its authorization kept. */
  async function authorizedTrain(prepared: Prepared, tags?: Record<string, string>) {
    const records = await publishTrain(prepared, tags);
    await authorizeAndKeep(prepared, records);
    return records;
  }
  const finalize = (prepared: Prepared, records: Records) =>
    finalizeRelease(appEnv(), prepared.state, prepared.out, {
      actors: ACTORS,
      authorization: records.authorization,
      promotionRecord: records.promotion,
      provenanceRecord: records.provenance,
      publicationRecord: records.publication,
      settle: noWait,
      stagingEvidence: records.staging,
    });

  it("names the tag in the edit that publishes the draft, as in every edit of it", async () => {
    const prepared = await ready();
    const records = await authorizedTrain(prepared);
    const edits: Record<string, unknown>[] = [];
    const plain = appEnv().fetch;
    const watched: typeof fetch = async (input, init) => {
      if (init?.method === "PATCH" && /\/releases\/[0-9]+$/u.test(String(input))) {
        edits.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      return plain(input, init);
    };
    await finalizeRelease(appEnv({ fetch: watched }), prepared.state, prepared.out, {
      actors: ACTORS,
      authorization: records.authorization,
      promotionRecord: records.promotion,
      provenanceRecord: records.provenance,
      publicationRecord: records.publication,
      settle: noWait,
      stagingEvidence: records.staging,
    });
    expect(edits.some((edit) => edit.draft === false)).toBe(true);
    for (const edit of edits) expect(edit.tag_name).toBe("v0.2.11");
  });

  it("publishes a pre-release that anyone can read, immutable, with every authorized file and the authorization", async () => {
    const prepared = await ready();
    const records = await authorizedTrain(prepared);
    const report = await finalize(prepared, records);
    expect(report).toMatchObject({ prerelease: true, status: "released", tag: "v0.2.11" });
    const published = await pages<ReleaseObject>(env({ token: undefined }), "/releases", {
      anonymous: true,
    });
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ draft: false, immutable: true, prerelease: true });
    expect(published[0]?.assets.map((asset) => asset.name).sort()).toEqual(
      [
        ...prepared.state.artifacts.map((artifact) => artifact.name),
        RELEASE_MANIFEST,
        STAGING_EVIDENCE,
        PUBLICATION_RECORD,
        PROVENANCE_RECORD,
        AUTHORIZATION_BUNDLE,
      ].sort(),
    );
    // The promotion record is written after the authorization is signed, so it is never a release
    // asset: the run keeps it in its report.
    expect(published[0]?.assets.map((asset) => asset.name)).not.toContain(PROMOTION_RECORD);
    // A pre-release never becomes GitHub's latest release.
    expect(repositoryState().latestReleaseId).toBeNull();
    // The manifest and the authorization anyone downloads are the sealed and the signed ones.
    for (const [name, digest] of [
      [RELEASE_MANIFEST, prepared.state.releaseManifest.sha256],
      [AUTHORIZATION_BUNDLE, sha256(await readFile(records.authorization))],
    ] as const) {
      const asset = published[0]?.assets.find((entry) => entry.name === name);
      expect(sha256(await anonymousBytes(env(), asset?.browser_download_url as string))).toBe(
        digest,
      );
    }
  });

  it("refuses, as the authorization job does, once main's record of this version cannot be read (ADR 0108 §20)", async () => {
    const prepared = await ready();
    const records = await authorizedTrain(prepared);
    // Recorded and authorized, then main's record gains a line for this version with an impossible
    // date. Dropped, it would let a version the maintainer meant to resolve be published.
    await recordOnMain("0.2.11 abandoned 2026-13-40 defect found during approval\n");
    const cannotTell =
      ".github/unfinished-releases.txt on main is not a record this run can read, so whether 0.2.11 is spent cannot be told";
    expect(await refusal(finalize(prepared, records))).toContain(cannotTell);
    expect(await spentProblems(appEnv(), "0.2.11")).toEqual([
      expect.stringContaining(cannotTell),
      expect.stringMatching(/whose date 2026-13-40 is not a calendar date/u),
    ]);
    // A record that is not text, or not a file, is never taken for a missing one either.
    for (const [shape, said] of UNREADABLE) {
      const main = await unreadableRecordOnMain(shape);
      const where = `${UNFINISHED_RELEASES_FILE} on main at ${main.slice(0, 8)} ${said}`;
      expect(await refusal(finalize(prepared, records))).toContain(where);
      expect(await refusal(spentProblems(appEnv(), "0.2.11"))).toContain(where);
    }
    // Nothing was published: the draft is all there is.
    expect(repositoryState().releases.map((release) => release.draft)).toEqual([true]);
  });

  it("makes a release GitHub's latest, and is safe to run again with the authorized files only", async () => {
    const prepared = await ready({ prerelease: false });
    const records = await authorizedTrain(prepared);
    await finalize(prepared, records);
    expect(repositoryState().latestReleaseId).not.toBeNull();
    await expect(finalize(prepared, records)).resolves.toMatchObject({ status: "released" });
    // A record the authorization does not cover is never published beside it.
    await writeFile(
      records.publication,
      JSON.stringify({ packageTrain: identity(prepared.state), publicationRecord: 2, rerun: true }),
    );
    expect(await refusal(finalize(prepared, records))).toMatch(
      /keeps another authorization, or other files, than this run's/u,
    );
  });

  it("publishes nothing until the authorization is kept beyond Write's reach (ADR 0108 §20)", async () => {
    const prepared = await ready();
    const records = await publishTrain(prepared);
    await authorize(prepared, records);
    expect(await refusal(finalize(prepared, records))).toMatch(
      /release authorization is not kept on refs\/heads\/release-authorization\/v0\.2\.11: keep it first/u,
    );
    expect(repositoryState().releases.every((release) => release.draft)).toBe(true);
  });

  it("publishes nothing the authorization does not cover, and no other authorization", async () => {
    const prepared = await ready();
    const records = await authorizedTrain(prepared);
    const signed = await readFile(records.authorization);
    // A second authorization of the same release, as another attempt would sign it.
    const other = await authorize(prepared, records, { attempt: "2", id: "42" });
    expect(sha256(await readFile(records.authorization))).not.toBe(sha256(signed));
    expect(await refusal(finalize(prepared, records))).toMatch(
      /keeps another authorization, or other files, than this run's/u,
    );
    expect(other.statement.predicate.run).toEqual({ attempt: "2", id: "42" });
    // The draft's evidence replaced by a writer is never published as the authorized one.
    await writeFile(records.authorization, signed);
    const draft = draftsFor("v0.2.11")[0] as { id: number; assets: { id: number; name: string }[] };
    const asset = draft.assets.find((entry) => entry.name === STAGING_EVIDENCE);
    await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases/assets/${asset?.id}`, {
      headers: { Authorization: `Bearer ${bench.admin}` },
      method: "DELETE",
    });
    await fetch(
      `${bench.origins.uploads}/repos/${REPOSITORY}/releases/${draft.id}/assets?name=${STAGING_EVIDENCE}`,
      {
        body: evidence(prepared.state, ["@ekklesia/ui"]),
        headers: { Authorization: `Bearer ${bench.admin}` },
        method: "POST",
      },
    );
    expect(await refusal(finalize(prepared, records))).toMatch(
      /staging-evidence\.json on the release has other bytes than the artifact/u,
    );
    expect(repositoryState().releases.every((release) => release.draft)).toBe(true);
  });

  it("publishes nothing while a package is missing, or a tag is not where the release leaves it", async () => {
    const prepared = await ready({ prerelease: false });
    const records = await authorizedTrain(prepared, { latest: "0.0.0-stage" });
    expect(await refusal(finalize(prepared, records))).toMatch(
      /latest tag is 0\.0\.0-stage, not a release at or above 0\.2\.11/u,
    );
    bench.registry.packages.delete("@ekklesia/ui");
    expect(await refusal(finalize(prepared, records))).toMatch(
      /@ekklesia\/ui@0\.2\.11 is not on the registry/u,
    );
    expect(repositoryState().releases.every((release) => release.draft)).toBe(true);
  });

  it("publishes no pre-release while it holds latest or next does not name it (ADR 0108 §7)", async () => {
    const prepared = await ready();
    const records = await authorizedTrain(prepared, { latest: "0.2.11", next: "0.2.11" });
    expect(await refusal(finalize(prepared, records))).toMatch(
      /latest tag names the pre-release 0\.2\.11; only next may/u,
    );
    bench.registry.reset();
    await publishTrain(prepared, { latest: "0.0.0-stage" });
    expect(await refusal(finalize(prepared, records))).toMatch(/next tag is unset/u);
    expect(repositoryState().releases.every((release) => release.draft)).toBe(true);
  });

  it("refuses a promotion record that classifies the release differently from its manifest", async () => {
    const prepared = await ready();
    const records = await authorizedTrain(prepared);
    await writeFile(
      records.promotion,
      JSON.stringify({
        packageTrain: identity(prepared.state),
        prerelease: false,
        promotionRecord: 1,
      }),
    );
    expect(await refusal(finalize(prepared, records))).toMatch(
      /classifies the release differently/u,
    );
  });

  it("refuses a provenance record of another release, or one whose audit did not pass", async () => {
    const prepared = await ready();
    const records = await publishTrain(prepared);
    for (const record of [
      provenanceRecord(prepared.state, { base: "f".repeat(40) }),
      provenanceRecord(prepared.state, { releaseManifestSha256: "e".repeat(64) }),
      { ...provenanceRecord(prepared.state), auditSignatures: "failed" },
      { ...provenanceRecord(prepared.state), packages: [] },
      { ...provenanceRecord(prepared.state), provenanceRecord: 2 },
    ]) {
      await writeFile(records.provenance, JSON.stringify(record));
      expect(await refusal(finalize(prepared, records))).toMatch(
        /provenance-record\.json does not verify the provenance of 0\.2\.11/u,
      );
    }
    await rm(records.provenance);
    expect(await refusal(finalize(prepared, records))).toMatch(
      /provenance-record\.json is missing/u,
    );
    expect(repositoryState().releases.every((release) => release.draft)).toBe(true);
  });

  it("attaches the authorized staging evidence when the draft lost it", async () => {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    const records = await authorizedTrain(prepared);
    await expect(finalize(prepared, records)).resolves.toMatchObject({ status: "released" });
    const published = repositoryState().releases.find((release) => !release.draft);
    expect(published?.assets.map((asset) => asset.name)).toContain(STAGING_EVIDENCE);
  });

  it("refuses a release that was never recorded", async () => {
    const prepared = await prepare();
    const records = await authorizedTrain(prepared);
    expect(await refusal(finalize(prepared, records))).toMatch(
      /does not exist: the release was never recorded/u,
    );
  });

  it("fails when GitHub does not report the release immutable, after publishing it", async () => {
    bench.github.setImmutableReleases(REPOSITORY, false);
    const prepared = await ready();
    const records = await authorizedTrain(prepared);
    expect(await refusal(finalize(prepared, records))).toMatch(/is not immutable/u);
  });

  it("lets the next version start only once this one's release is what an installer accepts (#182)", async () => {
    const prepared = await ready();
    const records = await authorizedTrain(prepared);
    await finalize(prepared, records);
    const next = input({ version: "0.2.12" });
    await expect(planRelease(env(), next)).resolves.toMatchObject({ version: "0.2.12" });
    const following = await prepare({ version: "0.2.12" });

    // Published and immutable, but its authorization does not verify with the pinned verifier.
    const refusing: AuthorizationVerifier = async () => {
      throw new AuthorizationError("AUTHORIZATION_MISMATCH");
    };
    const unverified = await refusal(planRelease(env({ authorizationVerifier: refusing }), next));
    expect(unverified).toMatch(/v0\.2\.11 is still unresolved/u);
    expect(unverified).toMatch(
      /v0\.2\.11's published release does not finish it, as an installer would refuse it: its ekklesia-release-authorization\.sigstore\.json does not verify over its ekklesia-release-manifest\.json with the pinned verifier \(AUTHORIZATION_MISMATCH\)\./u,
    );

    // Its release branch moved off the release commit the authorization names.
    const gitDir = repositoryState().gitDir;
    const commit = prepared.state.commit;
    await runGit(gitDir, ["update-ref", "refs/heads/release/v0.2.11", repository.main]);
    const moved = new RegExp(
      `refs/heads/release/v0\\.2\\.11 is at ${repository.main.slice(0, 8)}, not the release commit ${commit.slice(0, 8)} its authorization names`,
      "u",
    );
    expect(await refusal(planRelease(env(), next))).toMatch(moved);
    // record checks the same, on main as it is when the next version is recorded.
    expect(
      await refusal(
        recordRelease(appEnv(), following.state, following.out, {
          sourceCommit: following.state.parent,
          actors: ACTORS,
        }),
      ),
    ).toMatch(moved);
    await runGit(gitDir, ["update-ref", "refs/heads/release/v0.2.11", commit]);

    // Its tag is gone.
    const tagObject = await runGit(gitDir, ["rev-parse", "refs/tags/v0.2.11"]);
    await runGit(gitDir, ["update-ref", "-d", "refs/tags/v0.2.11"]);
    expect(await refusal(planRelease(env(), next))).toMatch(
      /refs\/tags\/v0\.2\.11 does not exist, and an installer needs it at the release commit/u,
    );
    await runGit(gitDir, ["update-ref", "refs/tags/v0.2.11", tagObject]);

    // Back as the installer accepts it, the next version starts and records.
    await expect(planRelease(env(), next)).resolves.toMatchObject({ version: "0.2.12" });
    await expect(
      recordRelease(appEnv(), following.state, following.out, {
        sourceCommit: following.state.parent,
        actors: ACTORS,
      }),
    ).resolves.toBeDefined();
  });

  it("leaves a draft a writer published early unfinished, until the maintainer records it (#182)", async () => {
    const prepared = await ready();
    // Anyone with Write can publish a draft (ADR 0108 §17): immutable, but with no authorization.
    const [draft] = draftsFor("v0.2.11");
    const published = await fetch(
      `${bench.origins.api}/repos/${REPOSITORY}/releases/${draft?.id}`,
      {
        body: JSON.stringify({ draft: false }),
        headers: { Authorization: `Bearer ${bench.admin}`, "Content-Type": "application/json" },
        method: "PATCH",
      },
    );
    expect(published.status).toBe(200);
    expect(repositoryState().releases.find((entry) => entry.tagName === "v0.2.11")).toMatchObject({
      draft: false,
      immutable: true,
    });
    const refused = await refusal(planRelease(env(), input({ version: "0.2.12" })));
    expect(refused).toMatch(/v0\.2\.11 is still unresolved/u);
    expect(refused).toMatch(
      new RegExp(
        `v0\\.2\\.11's published release does not finish it, as an installer would refuse it: it does not carry one ${RELEASE_MANIFEST.replace(/\./gu, "\\.")} and one ${AUTHORIZATION_BUNDLE.replace(/\./gu, "\\.")}`,
        "u",
      ),
    );
    // Nothing of it is on npm, so the maintainer records it abandoned, and the next version starts.
    expect(prepared.state.version).toBe("0.2.11");
    const main = await recordOnMain("0.2.11 abandoned 2026-12-09 a writer published its draft\n");
    await expect(
      planRelease(env(), input({ sha: main, version: "0.2.12" })),
    ).resolves.toMatchObject({ version: "0.2.12" });
  });

  it("finishes a version with a published release only as the installer checks it (#182)", async () => {
    const prepared = await ready();
    const records = await authorizedTrain(prepared);
    await finalize(prepared, records);
    const [release] = await pages<ReleaseObject>(env({ token: undefined }), "/releases", {
      anonymous: true,
    });
    if (release === undefined) throw new Error("expected the published release");
    const refs = new Map([
      ["refs/tags/v0.2.11", prepared.state.commit],
      ["refs/heads/release/v0.2.11", prepared.state.commit],
    ]);
    const main = await fetchMain(env());
    expect(await checkFinished(env(), release, refs, main)).toEqual({
      problems: [],
      undecided: false,
    });

    // Files served in place of the release's own, each at the digest GitHub lists for it.
    const crafted = new Map<string, Uint8Array>();
    const serving = env({
      fetch: async (url, init) => {
        const bytes = crafted.get(String(url));
        return bytes === undefined ? fetch(url, init) : new Response(bytes, { status: 200 });
      },
    });
    const withFiles = (files: Record<string, Uint8Array>): ReleaseObject => ({
      ...release,
      assets: release.assets.map((asset) => {
        const bytes = files[asset.name];
        if (bytes === undefined) return asset;
        const url = `${bench.origins.web}/crafted/${asset.name}/${sha256(bytes)}`;
        crafted.set(url, bytes);
        return { ...asset, browser_download_url: url, digest: `sha256:${sha256(bytes)}` };
      }),
    });
    /** The release's manifest with other commits, and an authorization over it. */
    const authorizedAs = (changes: Partial<ReleaseManifest>) => {
      const manifest = Buffer.from(JSON.stringify({ ...prepared.manifest, ...changes }));
      return withFiles({
        [AUTHORIZATION_BUNDLE]: standInBundle({
          predicate: { manifest: { sha256: sha256(manifest) }, version: "0.2.11" },
          predicateType: AUTHORIZATION_PREDICATE_TYPE,
        }),
        [RELEASE_MANIFEST]: manifest,
      });
    };
    const refusedAs = (problem: string) => ({ problems: [problem], undecided: false });
    const unreadAs = (problem: string) => ({ problems: [problem], undecided: true });
    const problems = (
      candidate: ReleaseObject,
      overrides: Partial<ReleaseEnvironment> = {},
      at: ReadonlyMap<string, string> = refs,
    ) => checkFinished({ ...serving, ...overrides }, candidate, at, main);

    // Not published and immutable, or without exactly one manifest and one authorization.
    expect(await problems({ ...release, immutable: false })).toEqual(
      refusedAs("it is not published and immutable"),
    );
    expect(await problems({ ...release, draft: true })).toEqual(
      refusedAs("it is not published and immutable"),
    );
    const bundleAsset = release.assets.find((asset) => asset.name === AUTHORIZATION_BUNDLE);
    if (bundleAsset === undefined) throw new Error("expected the authorization");
    const oneOf =
      /it does not carry one ekklesia-release-manifest\.json and one ekklesia-release-authorization/u;
    expect(
      (await problems({ ...release, assets: release.assets.filter((a) => a !== bundleAsset) }))
        .problems[0],
    ).toMatch(oneOf);
    expect(
      (await problems({ ...release, assets: [...release.assets, { ...bundleAsset, id: 9999 }] }))
        .problems[0],
    ).toMatch(oneOf);

    // A file anyone downloads that is not the one GitHub lists, or that cannot be downloaded.
    expect(
      await problems({
        ...release,
        assets: release.assets.map((asset) =>
          asset === bundleAsset ? { ...asset, digest: `sha256:${"0".repeat(64)}` } : asset,
        ),
      }),
    ).toEqual(refusedAs(`its ${AUTHORIZATION_BUNDLE} is not the file GitHub's release lists`));
    expect(
      await problems({
        ...release,
        assets: release.assets.map((asset) =>
          asset === bundleAsset
            ? { ...asset, browser_download_url: `${bench.origins.web}/missing/${asset.name}` }
            : asset,
        ),
      }),
    ).toEqual(
      unreadAs(`its ${AUTHORIZATION_BUNDLE} could not be downloaded as anyone downloads it`),
    );

    // A manifest the verifier does not read; an authorization that does not verify, or of another.
    const notManifest = Buffer.from("{}");
    expect(
      await problems(
        withFiles({
          [AUTHORIZATION_BUNDLE]: standInBundle({
            predicate: { manifest: { sha256: sha256(notManifest) }, version: "0.2.11" },
            predicateType: AUTHORIZATION_PREDICATE_TYPE,
          }),
          [RELEASE_MANIFEST]: notManifest,
        }),
      ),
    ).toEqual(refusedAs(`its ${RELEASE_MANIFEST} is not a release manifest the verifier reads`));
    expect(
      await problems(release, {
        authorizationVerifier: async () => {
          throw new AuthorizationError("AUTHORIZATION_MISMATCH");
        },
      }),
    ).toEqual(
      refusedAs(
        `its ${AUTHORIZATION_BUNDLE} does not verify over its ${RELEASE_MANIFEST} with the pinned verifier (AUTHORIZATION_MISMATCH)`,
      ),
    );
    // A verifier that could not run decides nothing: the release finishes nothing until it can.
    for (const failure of [new AuthorizationError("VERIFIER_UNAVAILABLE"), new Error("crashed")]) {
      expect(
        await problems(release, {
          authorizationVerifier: async () => {
            throw failure;
          },
        }),
      ).toEqual(
        unreadAs(
          `its ${AUTHORIZATION_BUNDLE} does not verify over its ${RELEASE_MANIFEST} with the pinned verifier (${failure instanceof AuthorizationError ? failure.code : "VERIFIER_FAILED"})`,
        ),
      );
    }
    expect(
      await problems(release, {
        authorizationVerifier: async ({ version }) => ({ manifestSha256: "a".repeat(64), version }),
      }),
    ).toEqual(refusedAs(`its ${AUTHORIZATION_BUNDLE} authorizes another release manifest`));

    // The Git the installer checks: the tag and the branch at the release commit, whose only parent
    // is the base, which is in main's history.
    const tree = await runGit(repository.checkout, [
      "rev-parse",
      `${prepared.state.commit}^{tree}`,
    ]);
    const make = (...parents: string[]) =>
      runGit(repository.checkout, [
        "commit-tree",
        tree,
        ...parents.flatMap((parent) => ["-p", parent]),
        "-m",
        "Release",
      ]);
    const base = prepared.manifest.base;
    const twoParents = await make(base, prepared.state.commit);
    const atTwoParents = new Map([
      ["refs/tags/v0.2.11", twoParents],
      ["refs/heads/release/v0.2.11", twoParents],
    ]);
    expect(await problems(authorizedAs({ commit: twoParents }), {}, atTwoParents)).toEqual(
      refusedAs(
        `its release commit ${twoParents.slice(0, 8)} does not have the base ${base.slice(0, 8)} its authorization names as its only parent`,
      ),
    );
    const offMain = await make(main);
    const onOffMain = await make(offMain);
    const atOnOffMain = new Map([
      ["refs/tags/v0.2.11", onOffMain],
      ["refs/heads/release/v0.2.11", onOffMain],
    ]);
    expect(
      await problems(authorizedAs({ base: offMain, commit: onOffMain }), {}, atOnOffMain),
    ).toEqual(refusedAs(`its base ${offMain.slice(0, 8)} is not in main's history`));
    // Git answers 1 only for a base that is not in main's history. When it cannot answer, here
    // because it does not have the main commit named, nothing is decided.
    const absentMain = "e".repeat(40);
    expect(await checkFinished(serving, release, refs, absentMain)).toEqual(
      unreadAs(
        `whether its base ${prepared.manifest.base.slice(0, 8)} is in main's history could not be read`,
      ),
    );
    // The tag and the branch, each missing or elsewhere.
    expect(
      await problems(release, {}, new Map([["refs/heads/release/v0.2.11", prepared.state.commit]])),
    ).toEqual(
      refusedAs(
        `refs/tags/v0.2.11 does not exist, and an installer needs it at the release commit ${prepared.state.commit.slice(0, 8)} its authorization names`,
      ),
    );
    expect(
      await problems(
        release,
        {},
        new Map([
          ["refs/tags/v0.2.11", prepared.state.commit],
          ["refs/heads/release/v0.2.11", main],
        ]),
      ),
    ).toEqual(
      refusedAs(
        `refs/heads/release/v0.2.11 is at ${main.slice(0, 8)}, not the release commit ${prepared.state.commit.slice(0, 8)} its authorization names`,
      ),
    );
    // A commit nobody can read is not a release commit an installer accepts.
    const unknown = "f".repeat(40);
    const atUnknown = new Map([
      ["refs/tags/v0.2.11", unknown],
      ["refs/heads/release/v0.2.11", unknown],
    ]);
    expect(await problems(authorizedAs({ commit: unknown }), {}, atUnknown)).toEqual(
      unreadAs(`the history of its release commit ${unknown.slice(0, 8)} could not be read`),
    );
  });

  it("moves GitHub's latest release forward only, never to a pre-release", () => {
    expect(makeLatest("0.2.11", true, undefined)).toBe("false");
    expect(makeLatest("0.2.11", false, undefined)).toBe("true");
    expect(makeLatest("0.2.11", false, "v0.2.10")).toBe("true");
    expect(makeLatest("0.2.11", false, "v0.3.0")).toBe("false");
  });

  it("finds npm's tags where option A leaves them: a pre-release on next, never on latest (ADR 0108 §7)", () => {
    const placeholder = { latest: "0.0.0-stage" };
    expect(tagsProblem("p", { ...placeholder, next: "0.2.11" }, "0.2.11", true)).toBeUndefined();
    expect(tagsProblem("p", { latest: "0.2.10", next: "0.3.0" }, "0.2.11", true)).toBeUndefined();
    expect(tagsProblem("p", placeholder, "0.2.11", true)).toMatch(/next tag is unset/u);
    expect(tagsProblem("p", { ...placeholder, next: "0.2.10" }, "0.2.11", true)).toMatch(
      /next tag is 0\.2\.10, not a release at or above 0\.2\.11/u,
    );
    expect(tagsProblem("p", { latest: "0.2.11", next: "0.2.11" }, "0.2.11", true)).toMatch(
      /latest tag names the pre-release 0\.2\.11; only next may/u,
    );
    expect(tagsProblem("p", { latest: "0.2.11", next: "0.2.10" }, "0.2.11", false)).toBeUndefined();
    expect(tagsProblem("p", { latest: "0.3.0" }, "0.2.11", false)).toBeUndefined();
    expect(tagsProblem("p", { latest: "0.2.10" }, "0.2.11", false)).toMatch(
      /latest tag is 0\.2\.10, not a release at or above 0\.2\.11/u,
    );
    expect(tagsProblem("p", { latest: "0.2.11", next: "0.2.11" }, "0.2.11", false)).toMatch(
      /next tag names the release 0\.2\.11; only latest may/u,
    );
  });
});

describe("authorize: one release authorization per version (ADR 0108 §19, §20)", () => {
  /** What `actions/attest` does with a bundle besides returning it: GitHub's attestation store. */
  async function storeAttestation(bundle: Uint8Array): Promise<void> {
    const response = await fetch(`${bench.origins.api}/repos/${REPOSITORY}/attestations`, {
      body: JSON.stringify({ bundle: JSON.parse(Buffer.from(bundle).toString("utf8")) }),
      headers: { Authorization: `Bearer ${bench.admin}`, "Content-Type": "application/json" },
      method: "POST",
    });
    expect(response.status).toBe(201);
  }
  const keptRef = authorizationRef("0.2.11");

  it("builds the one statement the verifier accepts, over the manifest and every other file", async () => {
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, files, statement } = await authorize(prepared, records);
    expect(files.manifest.sha256).toBe(prepared.state.releaseManifest.sha256);
    expect(files.assets.map((file) => file.name).sort()).toEqual(
      [
        ...prepared.state.artifacts.map((artifact) => artifact.name),
        STAGING_EVIDENCE,
        PUBLICATION_RECORD,
        PROVENANCE_RECORD,
      ].sort(),
    );
    expect(authorizationProblems(REPOSITORY, bundle.bytes, files)).toEqual([]);
    expect(statement.predicate).toMatchObject({
      manifest: { name: RELEASE_MANIFEST, sha256: prepared.state.releaseManifest.sha256 },
      prerelease: true,
      repository: REPOSITORY,
      run: { attempt: "1", id: "42" },
      verification: [
        { check: "published-bytes", result: "pass" },
        { check: "npm-provenance", result: "pass" },
        { check: "npm-audit-signatures", result: "pass" },
      ],
      version: "0.2.11",
    });
    // Each package's provenance, from the provenance record, in the manifest's order.
    expect(statement.predicate.packages).toEqual(
      prepared.manifest.packages.map((entry, index) => ({
        integrity: entry.integrity,
        name: entry.name,
        provenance: {
          bundleSha256: sha256(`provenance of ${entry.name}`),
          transparencyLogIndex: String(1000 + index),
        },
        version: entry.version,
      })),
    );
    // What actions/attest signs: the manifest and every other file, by SHA-256 and name.
    const lines = subjectChecksums(statement).trimEnd().split("\n");
    expect(lines).toHaveLength(files.assets.length + 1);
    expect(lines[0]).toBe(`${prepared.state.releaseManifest.sha256}  ${RELEASE_MANIFEST}`);
    for (const file of files.assets) expect(lines).toContain(`${file.sha256}  ${file.name}`);

    // A bundle that covers a file other than the one read is not this release's authorization.
    const altered = standInBundle({
      ...statement,
      predicate: {
        ...statement.predicate,
        assets: (statement.predicate.assets as { name: string; sha256: string }[]).map((asset) =>
          asset.name === PUBLICATION_RECORD ? { ...asset, sha256: "e".repeat(64) } : asset,
        ),
      },
    });
    expect(authorizationProblems(REPOSITORY, altered, files)).toContain(
      `${AUTHORIZATION_BUNDLE}: the authorization does not cover ${PUBLICATION_RECORD} as it was read.`,
    );
  });

  it("signs nothing that disagrees with its evidence, or for another repository", async () => {
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    // verify's record of other packages than the manifest's.
    await writeFile(records.provenance, JSON.stringify(provenanceRecord(prepared.state)));
    expect(await refusal(authorize(prepared, records))).toMatch(
      /would not agree with its evidence \(AUTHORIZATION_INCONSISTENT\), so nothing is signed/u,
    );
    await writeFile(
      records.provenance,
      JSON.stringify(provenanceRecord(prepared.state, {}, prepared.manifest)),
    );
    const files = await authorizedFiles(prepared.state, prepared.out, evidencePaths(records));
    expect(() =>
      releaseAuthorizationStatement({ repository: "someone/else" }, prepared.state, files, {
        attempt: "1",
        id: "42",
      }),
    ).toThrow(/is not someone\/else's: nothing is signed/u);
    // Staging evidence of another train is not this release's.
    await writeFile(records.staging, JSON.stringify({ stagingEvidence: 1 }));
    expect(await refusal(authorize(prepared, records))).toMatch(
      /staging-evidence\.json does not belong to 0\.2\.11/u,
    );
  });

  it("hands on the one authorization of exactly this release, and refuses a second (§20)", async () => {
    const prepared = await prepare();
    // A new run of the version, planned before anything reached npm; it seals its own manifest.
    const second = await prepare({ runId: "43" });
    const records = await publishTrain(prepared);
    const { bundle, files, statement } = await authorize(prepared, records);
    expect(await earlierAuthorizations(env(), prepared.state, undefined)).toEqual([]);
    expect(authorizationDecision(prepared.state, files, [])).toEqual({ kind: "sign" });

    // Signed and stored, but nothing kept yet: a rerun of authorize hands that one on.
    await storeAttestation(bundle.bytes);
    const earlier = await earlierAuthorizations(env(), prepared.state, undefined);
    expect(earlier.map((entry) => entry.where)).toEqual(["attestation store"]);
    expect(authorizationDecision(prepared.state, files, earlier)).toMatchObject({
      from: { manifestSha256: prepared.state.releaseManifest.sha256 },
      kind: "reuse",
    });
    expect(claimOf(earlier[0]?.bundle, "0.2.11")).toEqual(claimOf(bundle.bytes, "0.2.11"));

    // Attestations of another kind, or of another version, authorize nothing of this one.
    await storeAttestation(
      standInBundle({ ...statement, predicateType: "https://slsa.dev/provenance/v1" }),
    );
    await storeAttestation(
      standInBundle({ ...statement, predicate: { ...statement.predicate, version: "0.2.12" } }),
    );
    expect(await earlierAuthorizations(env(), prepared.state, undefined)).toHaveLength(1);

    // The same release manifest with other verification records: nothing new is signed.
    await writeFile(
      records.publication,
      JSON.stringify({ packageTrain: identity(prepared.state), publicationRecord: 2, again: 1 }),
    );
    const later = await authorizedFiles(prepared.state, prepared.out, evidencePaths(records));
    expect(() => authorizationDecision(prepared.state, later, earlier)).toThrow(
      /already authorized \(in the attestation store\) for this release manifest with other files than this run holds/u,
    );

    // A new run seals its own release manifest: it finds the authorization by the packages' bytes,
    // which npm never changes, and is refused.
    expect(second.state.releaseManifest.sha256).not.toBe(prepared.state.releaseManifest.sha256);
    const secondRecords = await publishTrain(second);
    const secondFiles = await authorizedFiles(
      second.state,
      second.out,
      evidencePaths(secondRecords),
    );
    const found = await earlierAuthorizations(env(), second.state, undefined);
    expect(found).toHaveLength(1);
    expect(() => authorizationDecision(second.state, secondFiles, found)).toThrow(
      /v0\.2\.11 is already authorized \(in the attestation store\) for another release manifest/u,
    );
  });

  it("keeps the authorization where only the App creates it and nobody moves or deletes it", async () => {
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, files } = await authorize(prepared, records);
    expect(await keptCopyRuleProblems(appEnv(), "0.2.11")).toEqual([]);
    expect(await keepAuthorization(appEnv(), prepared.state, files, bundle, ACTORS)).toBe(
      "created",
    );
    const kept = await readKeptCopy(env(), "0.2.11");
    expect([...(kept?.files.keys() ?? [])].sort()).toEqual(
      [AUTHORIZATION_BUNDLE, RELEASE_MANIFEST, ...files.assets.map((file) => file.name)].sort(),
    );
    for (const file of [bundle, files.manifest, ...files.assets]) {
      expect(sha256(kept?.files.get(file.name) as Uint8Array), file.name).toBe(file.sha256);
    }
    // A commit of its own, with no parent: it shares no history with anything.
    expect(await git(env(), ["rev-list", "--parents", "-n", "1", kept?.commit as string])).toBe(
      kept?.commit,
    );
    // Kept again: the same copy, found. authorize reads it first.
    expect(await keepAuthorization(appEnv(), prepared.state, files, bundle, ACTORS)).toBe("found");
    const earlier = await earlierAuthorizations(env(), prepared.state, kept);
    expect(earlier.map((entry) => entry.where)).toEqual(["kept copy"]);
    expect(authorizationDecision(prepared.state, files, earlier)).toMatchObject({ kind: "reuse" });

    // Nobody moves or deletes it: not the release App, not an organization owner.
    for (const token of [bench.appToken, bench.admin]) {
      await expect(
        runGit(repository.checkout, ["push", "--quiet", remoteWith(token), `:${keptRef}`]),
      ).rejects.toThrow();
      await expect(
        runGit(repository.checkout, [
          "push",
          "--quiet",
          "--force",
          remoteWith(token),
          `${repository.main}:${keptRef}`,
        ]),
      ).rejects.toThrow();
    }
    expect((await readKeptCopy(env(), "0.2.11"))?.commit).toBe(kept?.commit);

    // Another authorization of the version is never kept beside it, or in its place.
    const other = await authorize(prepared, records, { attempt: "2", id: "42" });
    expect(
      await refusal(keepAuthorization(appEnv(), prepared.state, files, other.bundle, ACTORS)),
    ).toMatch(/keeps another authorization, or other files, than this run's. It is never changed/u);
  });

  it("reads nothing as the kept copy but one commit of its own: a commit with history refuses (#179)", async () => {
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, files } = await authorize(prepared, records);
    await keepAuthorization(appEnv(), prepared.state, files, bundle, ACTORS);
    // The same files, in a commit with a parent, where the copy was: only a change on the server
    // itself can put it there, since nobody may move the ref.
    const { gitDir } = repositoryState();
    const tree = await runGit(gitDir, ["rev-parse", `${keptRef}^{tree}`]);
    const withHistory = await runGit(gitDir, [
      "commit-tree",
      tree,
      "-p",
      repository.main,
      "-m",
      "Not kept by the release tool",
    ]);
    await runGit(gitDir, ["update-ref", keptRef, withHistory]);
    const said = `${keptRef} is a commit with history, so it is not a copy this tool kept.`;
    expect(await refusal(readKeptCopy(env(), "0.2.11"))).toContain(said);
    // Neither keeping again nor authorize's search reads it as the copy.
    expect(
      await refusal(keepAuthorization(appEnv(), prepared.state, files, bundle, ACTORS)),
    ).toContain(said);
  });

  it("keeps nothing unless rules stop everyone, the App included, moving or deleting it", async () => {
    const id = repositoryState().rulesets.find(
      (ruleset) => ruleset.name === "release authorizations: never moved",
    )?.id as number;
    bench.github.removeRuleset(REPOSITORY, id);
    // A ruleset the App may bypass protects nothing from the App.
    bench.github.addRuleset(REPOSITORY, {
      bypassActors: [{ actor_id: bench.app.id, actor_type: "Integration", bypass_mode: "always" }],
      include: ["refs/heads/release-authorization/v*"],
      name: "moved only by the App",
      rules: [{ type: "update" }, { type: "deletion" }],
      target: "branch",
    });
    // The administrator's record names neither: the one it verified is gone, the new one is not in it.
    expect(await keptCopyRuleProblems(appEnv(), "0.2.11")).toEqual([
      `No verified ruleset that nobody, the release App included, may bypass stops anyone moving ${keptRef} (ADR 0108 §20).`,
      `No verified ruleset that nobody, the release App included, may bypass stops anyone deleting ${keptRef} (ADR 0108 §20).`,
      VERIFY_RULESETS_HINT,
    ]);
    // Nor can an administrator verify them now: the App may bypass the new one.
    expect((await verifyAuthorizationRulesets(adminEnv(), bench.app.id)).problems).toEqual([
      "No ruleset that nobody may bypass stops anyone moving refs/heads/release-authorization/v*.",
      "No ruleset that nobody may bypass stops anyone deleting refs/heads/release-authorization/v*.",
    ]);
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, files } = await authorize(prepared, records);
    expect(
      await refusal(keepAuthorization(appEnv(), prepared.state, files, bundle, ACTORS)),
    ).toMatch(/Nothing was kept or changed/u);
    expect(await readKeptCopy(env(), "0.2.11")).toBeUndefined();
  });

  it("verifies who may bypass the kept copy's rulesets only with an administrator's token (#179)", async () => {
    const ids = rulesetIds();
    const { problems, record } = await verifyAuthorizationRulesets(adminEnv(), bench.app.id);
    expect(problems).toEqual([]);
    expect(record).toEqual([
      { holds: ["creation"], id: ids.created, updatedAt: recordedUpdatedAt(ids.created) },
      {
        holds: ["update", "deletion"],
        id: ids.neverMoved,
        updatedAt: recordedUpdatedAt(ids.neverMoved),
      },
    ]);
    // What the bench's environments carry is that record.
    expect(JSON.parse(repository.authorizationRulesets as string)).toEqual(record);

    // The App's token, and a job's, are not shown who may bypass a ruleset: they verify nothing.
    for (const token of [bench.appToken, bench.readToken]) {
      const asOther = await verifyAuthorizationRulesets(env({ token }), bench.app.id);
      expect(asOther.record).toEqual([]);
      expect(asOther.problems).toContain(
        `This credential is not shown who may bypass Ruleset ${ids.created} ("release authorizations: created by the release App"): run this with a repository administrator's.`,
      );
    }
    expect((await verifyAuthorizationRulesets(adminEnv(), undefined)).problems).toEqual([
      "RELEASE_APP_ID must be the release App's numeric ID.",
    ]);
    // Another App's ID: the creation rule is not the release App's alone.
    expect((await verifyAuthorizationRulesets(adminEnv(), bench.app.id + 1)).problems).toEqual([
      "No ruleset stops anyone but the release App creating refs/heads/release-authorization/v*: one restricting creation, with the release App as its only bypass actor, is needed.",
    ]);
    // A ruleset that cannot be read is a refusal, not a pass.
    bench.github.addFault({
      fault: { kind: "status", status: 500 },
      path: `/repos/${REPOSITORY}/rulesets/${ids.neverMoved}`,
      role: "api",
      times: 10,
    });
    expect((await verifyAuthorizationRulesets(adminEnv(), bench.app.id)).problems).toEqual([
      `Ruleset ${ids.neverMoved}, which protects refs/heads/release-authorization/v*, could not be read.`,
      "No ruleset that nobody may bypass stops anyone moving refs/heads/release-authorization/v*.",
      "No ruleset that nobody may bypass stops anyone deleting refs/heads/release-authorization/v*.",
    ]);
  });

  it("checks, with an administrator's token, that only the release App creates v* tags and release/v* branches and nobody moves or deletes them (§4)", async () => {
    const named = (name: string) =>
      repositoryState().rulesets.find((ruleset) => ruleset.name === name)?.id as number;
    const theApp = {
      actor_id: bench.app.id,
      actor_type: "Integration",
      bypass_mode: "always",
    } as const;
    const admins = {
      actor_id: null,
      actor_type: "OrganizationAdmin",
      bypass_mode: "always",
    } as const;
    expect(await releaseRefRulesetProblems(adminEnv(), bench.app.id)).toEqual([]);
    // Neither the App's token nor a job's is shown who may bypass a ruleset: nothing passes.
    for (const token of [bench.appToken, bench.readToken]) {
      expect(await releaseRefRulesetProblems(env({ token }), bench.app.id)).toContain(
        `This credential is not shown who may bypass ruleset "release tags: created by the release App", which covers the v* tags: run this with a repository administrator's.`,
      );
    }
    expect(await releaseRefRulesetProblems(adminEnv(), undefined)).toEqual([
      "RELEASE_APP_ID must be the release App's numeric ID.",
    ]);

    // The rule for every tag, while it still covers v*: the tags are protected, but the App could
    // never tag a release. It is narrowed only after the release rulesets are in place.
    const otherTags = named("other tags");
    bench.github.updateRuleset(REPOSITORY, otherTags, { exclude: [] });
    expect(await releaseRefRulesetProblems(adminEnv(), bench.app.id)).toEqual([
      `Ruleset "other tags" stops the release App creating the v* tags: exclude them from it, or protect them only with the release rulesets.`,
    ]);
    bench.github.updateRuleset(REPOSITORY, otherTags, { exclude: ["refs/tags/v*"] });

    // Someone besides the App may create release branches; or the App may only for pull requests.
    const branchesCreated = named("release branches: created by the release App");
    const onlyTheApp = `No active ruleset stops anyone but the release App creating the release/v* branches: one restricting creation, with the release App as its only bypass actor, is needed.`;
    bench.github.updateRuleset(REPOSITORY, branchesCreated, { bypassActors: [theApp, admins] });
    expect(await releaseRefRulesetProblems(adminEnv(), bench.app.id)).toEqual([onlyTheApp]);
    bench.github.updateRuleset(REPOSITORY, branchesCreated, {
      bypassActors: [{ ...theApp, bypass_mode: "pull_request" }],
    });
    expect(await releaseRefRulesetProblems(adminEnv(), bench.app.id)).toEqual([
      `Ruleset "release branches: created by the release App" stops the release App creating the release/v* branches: exclude them from it, or protect them only with the release rulesets.`,
      onlyTheApp,
    ]);
    bench.github.updateRuleset(REPOSITORY, branchesCreated, { bypassActors: [theApp] });

    // Tags that could be moved: the rule only evaluates, is switched off, or the App may bypass it.
    const tagsNeverMoved = named("release tags: never moved");
    const movable = [
      "No active ruleset that nobody may bypass stops anyone moving the v* tags.",
      "No active ruleset that nobody may bypass stops anyone deleting the v* tags.",
    ];
    for (const enforcement of ["evaluate", "disabled"] as const) {
      bench.github.updateRuleset(REPOSITORY, tagsNeverMoved, { enforcement });
      expect(await releaseRefRulesetProblems(adminEnv(), bench.app.id)).toEqual(movable);
    }
    bench.github.updateRuleset(REPOSITORY, tagsNeverMoved, {
      bypassActors: [theApp],
      enforcement: "active",
    });
    expect(await releaseRefRulesetProblems(adminEnv(), bench.app.id)).toEqual(movable);
    bench.github.updateRuleset(REPOSITORY, tagsNeverMoved, { bypassActors: [] });
    expect(await releaseRefRulesetProblems(adminEnv(), bench.app.id)).toEqual([]);

    // A ruleset that cannot be read is a refusal, never a pass.
    bench.github.addFault({
      fault: { kind: "status", status: 500 },
      path: `/repos/${REPOSITORY}/rulesets/${tagsNeverMoved}`,
      role: "api",
      times: 10,
    });
    expect(await releaseRefRulesetProblems(adminEnv(), bench.app.id)).toEqual([
      `Ruleset "release tags: never moved" could not be read.`,
      ...movable,
    ]);
  });

  it("counts a release ruleset only when it covers every release ref of its kind, and refuses one that covers only some of them, own or inherited (§4, §20)", async () => {
    const named = (name: string) =>
      repositoryState().rulesets.find((ruleset) => ruleset.name === name)?.id as number;
    const problems = () => releaseRefRulesetProblems(adminEnv(), bench.app.id);
    const some = (name: string, what: string, pattern: string) =>
      `Ruleset "${name}" may protect only some of ${what}: a release ruleset counts only when it includes them all, as exactly ${pattern}* or ~ALL, and excludes none of them.`;
    const movable = [
      "No active ruleset that nobody may bypass stops anyone moving the v* tags.",
      "No active ruleset that nobody may bypass stops anyone deleting the v* tags.",
    ];
    const tagsNeverMoved = named("release tags: never moved");
    const partTags = some("release tags: never moved", "the v* tags", "refs/tags/v");
    expect(await problems()).toEqual([]);

    // Only some of the tags; a form whose coverage of them all GitHub does not document, even a wider
    // one; or an exclusion that could take any of them out, whatever case GitHub matches in. Each is
    // a refusal, never a pass for the rest.
    for (const [include, exclude] of [
      [["refs/tags/v0.*"], []],
      [["refs/tags/v*.*.*"], []],
      [["refs/tags/[v]*"], []],
      [["refs/tags/v0.*", "refs/tags/v1.*"], []],
      [["refs/tags/*1"], []],
      [["refs/tags/*"], []],
      [["refs/tags/**"], []],
      [["refs/**"], []],
      [["refs/tags/v**"], []],
      [["refs/tags/v*"], ["refs/tags/v1.*"]],
      [["refs/tags/v*"], ["refs/tags/V1.*"]],
      [["refs/tags/v*"], ["refs/tags/**/v*"]],
      [["~ALL"], ["refs/tags/v0.2.11"]],
    ] as const) {
      bench.github.updateRuleset(REPOSITORY, tagsNeverMoved, { exclude, include });
      expect(await problems(), `${include} without ${exclude}`).toEqual([partTags, ...movable]);
    }
    // Every tag, as the class's own pattern or ~ALL, with exclusions that cannot touch a v* tag.
    for (const [include, exclude] of [
      [["refs/tags/v*"], ["refs/tags/other-*", "refs/tags/x/v*", "refs/tags/v1/*"]],
      [["~ALL"], ["refs/tags/w*"]],
      [["refs/tags/v0.*", "refs/tags/v*"], []],
    ] as const) {
      bench.github.updateRuleset(REPOSITORY, tagsNeverMoved, { exclude, include });
      expect(await problems(), `${include} without ${exclude}`).toEqual([]);
    }
    bench.github.updateRuleset(REPOSITORY, tagsNeverMoved, {
      exclude: [],
      include: ["refs/tags/v*"],
    });

    // The rule for every other tag counts as leaving v* alone only when it excludes exactly v*: a
    // wider exclusion may not, so the rule may still stop the App tagging a release.
    const otherTags = named("other tags");
    bench.github.updateRuleset(REPOSITORY, otherTags, { exclude: ["refs/tags/*"] });
    expect(await problems()).toEqual([
      `Ruleset "other tags" stops the release App creating the v* tags: exclude them from it, or protect them only with the release rulesets.`,
    ]);
    bench.github.updateRuleset(REPOSITORY, otherTags, { exclude: ["refs/tags/v*"] });

    // Release branches created only by the App, but for some versions anyone may create them.
    const branchesCreated = named("release branches: created by the release App");
    bench.github.updateRuleset(REPOSITORY, branchesCreated, {
      exclude: ["refs/heads/release/v9*"],
    });
    expect(await problems()).toEqual([
      some(
        "release branches: created by the release App",
        "the release/v* branches",
        "refs/heads/release/v",
      ),
      "No active ruleset stops anyone but the release App creating the release/v* branches: one restricting creation, with the release App as its only bypass actor, is needed.",
    ]);
    bench.github.updateRuleset(REPOSITORY, branchesCreated, { exclude: [] });

    // Kept copies that may be fast-forwarded from upstream: an update rule that allows it moves them.
    const keptNeverMoved = named("release authorizations: never moved");
    bench.github.updateRuleset(REPOSITORY, keptNeverMoved, {
      rules: [
        { parameters: { update_allows_fetch_and_merge: true }, type: "update" },
        { type: "deletion" },
        { type: "non_fast_forward" },
      ],
    });
    expect(await problems()).toEqual([
      "No active ruleset that nobody may bypass stops anyone moving the release-authorization/v* branches.",
    ]);
    bench.github.updateRuleset(REPOSITORY, keptNeverMoved, {
      rules: [{ type: "update" }, { type: "deletion" }, { type: "non_fast_forward" }],
    });

    // A ruleset the repository inherits from its organization counts like its own: one that stops
    // creating some v* tags stops the App, and only an organization owner is shown who may bypass it.
    const inherited = bench.github.addRuleset(REPOSITORY, {
      bypassActors: [{ actor_id: null, actor_type: "OrganizationAdmin", bypass_mode: "always" }],
      include: ["refs/tags/v1*"],
      name: "organization tags",
      organization: true,
      rules: [{ type: "creation" }],
      target: "tag",
    });
    expect(await problems()).toEqual([
      `Ruleset "organization tags" stops the release App creating the v* tags: exclude them from it, or protect them only with the release rulesets.`,
    ]);
    const repositoryAdmin = bench.github.issueUserToken(MAINTAINER);
    expect(await releaseRefRulesetProblems(env({ token: repositoryAdmin }), bench.app.id)).toEqual([
      `This credential is not shown who may bypass ruleset "organization tags", which covers the v* tags: run this with an organization owner's.`,
    ]);
    // An inherited ruleset that never lets anyone move some of them is still only some of them.
    bench.github.updateRuleset(REPOSITORY, inherited, {
      bypassActors: [],
      rules: [{ type: "update" }, { type: "deletion" }],
    });
    expect(await problems()).toEqual([some("organization tags", "the v* tags", "refs/tags/v")]);
    bench.github.removeRuleset(REPOSITORY, inherited);
    expect(await problems()).toEqual([]);
  });

  it("reads the administrator's record as moments: GitHub writes their times in their own time zone, and the App's in UTC (0.2.12)", async () => {
    const ids = rulesetIds();
    const read = async (token: string, id: number) => {
      const response = await fetch(`${bench.origins.api}/repos/${REPOSITORY}/rulesets/${id}`, {
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      });
      return ((await response.json()) as { updated_at: string }).updated_at;
    };
    // As GitHub did for 0.2.12: the administrator in Chicago and the App see one moment, written
    // two ways.
    const asAdministrator = await read(bench.admin, ids.neverMoved);
    const asApp = await read(bench.appToken, ids.neverMoved);
    expect(asAdministrator).toMatch(/\.\d{3}-0[56]:00$/u);
    expect(asApp).toMatch(/Z$/u);
    expect(Date.parse(asAdministrator)).toBe(Date.parse(asApp));

    // `release.ts rulesets` records the moment in UTC, so the record is the same whoever prints it.
    const { problems, record } = await verifyAuthorizationRulesets(adminEnv(), bench.app.id);
    expect(problems).toEqual([]);
    for (const entry of record) {
      expect(entry.updatedAt).toBe(new Date(Date.parse(entry.updatedAt)).toISOString());
    }

    // A record holding the administrator's own form, as the one 0.2.12 found, holds: the release is
    // kept.
    const zoned = await Promise.all(
      record.map(async (entry) => ({ ...entry, updatedAt: await read(bench.admin, entry.id) })),
    );
    for (const entry of zoned) expect(entry.updatedAt).toMatch(/-0[56]:00$/u);
    const asRecorded = appEnv({ authorizationRulesets: JSON.stringify(zoned) });
    expect(await keptCopyRuleProblems(asRecorded, "0.2.11")).toEqual([]);
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, files } = await authorize(prepared, records);
    expect(await keepAuthorization(asRecorded, prepared.state, files, bundle, ACTORS)).toBe(
      "created",
    );

    // A real change is still refused, in whichever zone the record was written.
    bench.github.updateRuleset(REPOSITORY, ids.neverMoved, { bypassActors: [] });
    const changed = `Ruleset ${ids.neverMoved} ("release authorizations: never moved") changed after a repository administrator verified it.`;
    for (const authorizationRulesets of [JSON.stringify(zoned), JSON.stringify(record)]) {
      expect(await keptCopyRuleProblems(appEnv({ authorizationRulesets }), "0.2.11")).toContain(
        changed,
      );
    }
  });

  it("keeps nothing once a verified ruleset is switched off, only evaluated, or no longer covers the version, and a ruleset added later changes nothing it verified (#179)", async () => {
    const ids = rulesetIds();
    const creating = `No verified ruleset stops anyone but the release App creating ${keptRef} (ADR 0108 §20).`;
    const moving = `No verified ruleset that nobody, the release App included, may bypass stops anyone moving ${keptRef} (ADR 0108 §20).`;
    const deleting = `No verified ruleset that nobody, the release App included, may bypass stops anyone deleting ${keptRef} (ADR 0108 §20).`;
    // GitHub lists only the active rules that cover the ref, so these are read live on every run,
    // whatever the administrator's record says.
    for (const enforcement of ["disabled", "evaluate"] as const) {
      bench.github.updateRuleset(REPOSITORY, ids.neverMoved, { enforcement });
      expect(await keptCopyRuleProblems(appEnv(), "0.2.11")).toEqual([
        moving,
        deleting,
        VERIFY_RULESETS_HINT,
      ]);
    }
    // Switched back on, it has still changed since the administrator verified it.
    bench.github.updateRuleset(REPOSITORY, ids.neverMoved, { enforcement: "active" });
    expect(await keptCopyRuleProblems(appEnv(), "0.2.11")).toEqual([
      `Ruleset ${ids.neverMoved} ("release authorizations: never moved") changed after a repository administrator verified it.`,
      moving,
      deleting,
      VERIFY_RULESETS_HINT,
    ]);
    const verifiedAgain = async () => {
      const again = await verifyAuthorizationRulesets(adminEnv(), bench.app.id);
      expect(again.problems).toEqual([]);
      return appEnv({ authorizationRulesets: JSON.stringify(again.record) });
    };
    let verified = await verifiedAgain();
    expect(await keptCopyRuleProblems(verified, "0.2.11")).toEqual([]);

    // A ruleset narrowed so that it no longer covers this version protects nothing of it.
    bench.github.updateRuleset(REPOSITORY, ids.created, { exclude: [keptRef] });
    expect(await keptCopyRuleProblems(verified, "0.2.11")).toEqual([
      creating,
      VERIFY_RULESETS_HINT,
    ]);
    bench.github.updateRuleset(REPOSITORY, ids.created, { exclude: [] });
    verified = await verifiedAgain();

    // A ruleset added later is in no record: it lends the kept copy nothing, and takes nothing away,
    // because GitHub applies every ruleset that covers a ref and a bypass of one bypasses no other.
    bench.github.addRuleset(REPOSITORY, {
      bypassActors: [{ actor_id: null, actor_type: "OrganizationAdmin", bypass_mode: "always" }],
      include: ["refs/heads/release-authorization/v*"],
      name: "added later: administrators may move it",
      rules: [{ type: "update" }, { type: "deletion" }],
      target: "branch",
    });
    expect(await keptCopyRuleProblems(verified, "0.2.11")).toEqual([]);
    // One that stops the App creating the copy is GitHub's to enforce: nothing is kept.
    bench.github.addRuleset(REPOSITORY, {
      include: ["refs/heads/release-authorization/v*"],
      name: "added later: nobody creates it",
      rules: [{ type: "creation" }],
      target: "branch",
    });
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, files } = await authorize(prepared, records);
    await expect(
      keepAuthorization(verified, prepared.state, files, bundle, ACTORS),
    ).rejects.toThrow();
    expect(await readKeptCopy(env(), "0.2.11")).toBeUndefined();
  });

  it("keeps nothing once anyone but the App may create the kept copy, until it is verified again (#179)", async () => {
    const ids = rulesetIds();
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, files } = await authorize(prepared, records);
    // As the issue found: someone else may now create it. The App's own token cannot see that.
    const appOnly = {
      actor_id: bench.app.id,
      actor_type: "Integration",
      bypass_mode: "always",
    } as const;
    bench.github.updateRuleset(REPOSITORY, ids.created, {
      bypassActors: [
        appOnly,
        { actor_id: null, actor_type: "OrganizationAdmin", bypass_mode: "always" },
      ],
    });
    const changed = `Ruleset ${ids.created} ("release authorizations: created by the release App") changed after a repository administrator verified it.`;
    expect(await keptCopyRuleProblems(appEnv(), "0.2.11")).toEqual([
      changed,
      `No verified ruleset stops anyone but the release App creating ${keptRef} (ADR 0108 §20).`,
      VERIFY_RULESETS_HINT,
    ]);
    expect(
      await refusal(keepAuthorization(appEnv(), prepared.state, files, bundle, ACTORS)),
    ).toContain(changed);
    expect(await readKeptCopy(env(), "0.2.11")).toBeUndefined();
    // Verified again, it is refused for what it is.
    expect((await verifyAuthorizationRulesets(adminEnv(), bench.app.id)).problems).toEqual([
      "No ruleset stops anyone but the release App creating refs/heads/release-authorization/v*: one restricting creation, with the release App as its only bypass actor, is needed.",
    ]);

    // Put back, it has still changed since the record: an administrator verifies it again first.
    bench.github.updateRuleset(REPOSITORY, ids.created, { bypassActors: [appOnly] });
    expect(await keptCopyRuleProblems(appEnv(), "0.2.11")).toContain(changed);
    // The same goes for the rules that stop it moving: a bypass added there is refused too.
    bench.github.updateRuleset(REPOSITORY, ids.neverMoved, { bypassActors: [appOnly] });
    expect((await verifyAuthorizationRulesets(adminEnv(), bench.app.id)).problems).toEqual([
      "No ruleset that nobody may bypass stops anyone moving refs/heads/release-authorization/v*.",
      "No ruleset that nobody may bypass stops anyone deleting refs/heads/release-authorization/v*.",
    ]);
    bench.github.updateRuleset(REPOSITORY, ids.neverMoved, { bypassActors: [] });
    const again = await verifyAuthorizationRulesets(adminEnv(), bench.app.id);
    expect(again.problems).toEqual([]);
    const verified = appEnv({ authorizationRulesets: JSON.stringify(again.record) });
    expect(await keptCopyRuleProblems(verified, "0.2.11")).toEqual([]);
    expect(await keepAuthorization(verified, prepared.state, files, bundle, ACTORS)).toBe(
      "created",
    );
  });

  it("keeps nothing without the administrator's record, or with one it cannot read (#179)", async () => {
    const ids = rulesetIds();
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, files } = await authorize(prepared, records);
    const { authorizationRulesets: _verified, ...unset } = appEnv();
    for (const unverified of [
      unset,
      appEnv({ authorizationRulesets: "" }),
      appEnv({ authorizationRulesets: "  " }),
    ]) {
      expect(await keptCopyRuleProblems(unverified, "0.2.11")).toEqual([
        `No repository administrator has verified the rulesets that protect ${keptRef}. ${VERIFY_RULESETS_HINT}`,
      ]);
      expect(
        await refusal(keepAuthorization(unverified, prepared.state, files, bundle, ACTORS)),
      ).toMatch(/No repository administrator has verified.*Nothing was kept or changed/su);
    }
    const updatedAt = rulesetUpdatedAt(ids.created);
    for (const unreadable of [
      "not json",
      "[]",
      "{}",
      JSON.stringify([{ holds: ["push"], id: ids.created, updatedAt }]),
      JSON.stringify([{ holds: [], id: ids.created, updatedAt }]),
      JSON.stringify([{ holds: ["creation"], id: String(ids.created), updatedAt }]),
      JSON.stringify([{ holds: ["creation"], id: ids.created, updatedAt: "" }]),
      JSON.stringify([{ holds: ["creation"], id: ids.created, updatedAt: "not a time" }]),
      JSON.stringify([
        { holds: ["creation"], id: ids.created, updatedAt },
        { holds: ["update"], id: ids.created, updatedAt },
      ]),
    ]) {
      const unread = appEnv({ authorizationRulesets: unreadable });
      expect(await keptCopyRuleProblems(unread, "0.2.11"), unreadable).toEqual([
        `The release environment's variable EKKLESIA_RELEASE_AUTHORIZATION_RULESETS is not the record \`release.ts rulesets\` prints. ${VERIFY_RULESETS_HINT}`,
      ]);
      expect(
        await refusal(keepAuthorization(unread, prepared.state, files, bundle, ACTORS)),
      ).toMatch(/Nothing was kept or changed/u);
    }
    // A record says only what an administrator saw: it cannot lend a ruleset a rule it lacks.
    const claimed = JSON.stringify([
      {
        holds: ["creation", "update", "deletion"],
        id: ids.neverMoved,
        updatedAt: rulesetUpdatedAt(ids.neverMoved),
      },
    ]);
    expect(
      await keptCopyRuleProblems(appEnv({ authorizationRulesets: claimed }), "0.2.11"),
    ).toEqual([
      `No verified ruleset stops anyone but the release App creating ${keptRef} (ADR 0108 §20).`,
      VERIFY_RULESETS_HINT,
    ]);
    // And the rules themselves must be readable.
    bench.github.addFault({
      fault: { kind: "status", status: 500 },
      path: `/repos/${REPOSITORY}/rules/branches/*`,
      role: "api",
      times: 10,
    });
    expect(await keptCopyRuleProblems(appEnv(), "0.2.11")).toEqual([
      `The rules that protect ${keptRef} could not be read.`,
    ]);
    expect(await readKeptCopy(env(), "0.2.11")).toBeUndefined();
  });

  it("never lets a new run replace the release manifest an authorization signed", async () => {
    const first = await prepare({ runId: "42" });
    await recordRelease(appEnv(), first.state, first.out, {
      sourceCommit: first.state.parent,
      actors: ACTORS,
    });
    const records = await publishTrain(first);
    // Signed and stored by authorize; the run then stopped before finalize kept anything.
    await storeAttestation((await authorize(first, records)).bundle.bytes);
    const second = await prepare({ runId: "43" });
    expect(
      await refusal(
        recordRelease(appEnv(), second.state, second.out, {
          sourceCommit: second.state.parent,
          actors: ACTORS,
        }),
      ),
    ).toMatch(
      /holds the ekklesia-release-manifest\.json that v0\.2\.11's release authorization signed, and the files it signed are not kept, so a new run cannot finish v0\.2\.11: re-run the failed jobs of the run that authorized it/u,
    );
    const manifests = draftsFor("v0.2.11")[0]?.assets.filter(
      (asset) => asset.name === RELEASE_MANIFEST,
    );
    expect(manifests?.[0]?.digest).toBe(`sha256:${first.state.releaseManifest.sha256}`);
  });

  /** A recorded draft of 0.2.11, signed, with main's record of it agreeing with npm. */
  async function authorizedDraft() {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    const records = await publishTrain(prepared);
    // Only the authorization is in question here: nothing of the version is public.
    bench.registry.reset();
    await recordOnMain("0.2.11 abandoned 2026-12-05 defect found during approval\n");
    return { authorized: await authorize(prepared, records), prepared };
  }
  const abandoned = () => refusal(abandonRelease(appEnv(), "0.2.11", ACTORS));
  const NEVER_ABANDONED =
    /v0\.2\.11 has a release authorization, so it is never abandoned or withdrawn: finish it by re-running/u;

  it("reads the attestation store without a credential where it holds the App's token, and only while the repository is public (#181)", async () => {
    const { authorized, prepared } = await authorizedDraft();
    // The draft carries the staging evidence the authorization covers, and the store holds it.
    await pushEvidence(appEnv(), prepared.state, evidence(prepared.state, []));
    await storeAttestation(authorized.bundle.bytes);
    // GitHub refuses the release App's Contents-only token on the store; abandon reads it without
    // one, and finds the authorization.
    const store = `${bench.origins.api}/repos/${REPOSITORY}/attestations/sha256:${prepared.state.releaseManifest.sha256}`;
    const withApp = await fetch(store, { headers: { Authorization: `Bearer ${bench.appToken}` } });
    expect(withApp.status).toBe(403);
    expect(await abandoned()).toContain(
      "GitHub's attestation store holds one for a file on the draft release of v0.2.11.",
    );
    // push-evidence reads it the same way: evidence the stored authorization covers stays.
    const other = evidence(prepared.state, ["@ekklesia/ui"]);
    expect(await refusal(pushEvidence(appEnv(), prepared.state, other))).toContain(
      "holds the staging evidence its release authorization covers. It is never replaced.",
    );
    // A store that cannot be read without a credential refuses: GitHub's 404 for a repository it
    // does not show is never read as "none signed".
    bench.github.setVisibility(REPOSITORY, "private");
    const notPublic = `${REPOSITORY} is not public, so this step cannot read GitHub's attestation store without a credential`;
    expect(await abandoned()).toContain(notPublic);
    expect(await refusal(pushEvidence(appEnv(), prepared.state, other))).toContain(notPublic);
    expect(draftsFor("v0.2.11")).toHaveLength(1);
  });

  it("never reads an attestation store it could not list as empty, whatever this run knew before (#181)", async () => {
    const { authorized } = await authorizedDraft();
    await storeAttestation(authorized.bundle.bytes);
    // One run's credential: the repository is public when it first asks, and the store holds the
    // authorization.
    const app = appEnv();
    expect(await refusal(abandonRelease(app, "0.2.11", ACTORS))).toMatch(NEVER_ABANDONED);
    // Made private during the run: every listing is now GitHub's 404, which the same run asks
    // about again before reading it as none.
    bench.github.setVisibility(REPOSITORY, "private");
    expect(await refusal(abandonRelease(app, "0.2.11", ACTORS))).toContain(
      `${REPOSITORY} is not public, so this step cannot read GitHub's attestation store without a credential`,
    );
    bench.github.setVisibility(REPOSITORY, "public");
    // A success that is not a listing refuses too: only an array of attestations is read.
    for (const answer of ["{}", '{"attestations":null}', "not json"]) {
      const odd = appEnv({
        fetch: (input, init) =>
          String(input).includes("/attestations/")
            ? Promise.resolve(
                new Response(answer, { headers: { "content-type": "application/json" } }),
              )
            : fetch(input, init),
      });
      expect(await refusal(abandonRelease(odd, "0.2.11", ACTORS)), answer).toContain(
        "GitHub's attestation store gave an answer this run cannot read",
      );
    }
    expect(draftsFor("v0.2.11")).toHaveLength(1);
  });

  it("never abandons or withdraws an authorized version: the store, the draft and the kept copy each refuse", async () => {
    const { authorized, prepared } = await authorizedDraft();
    // Signed, and the run stopped: only GitHub's attestation store holds it, found by a draft file.
    await storeAttestation(authorized.bundle.bytes);
    const stored = await abandoned();
    expect(stored).toMatch(NEVER_ABANDONED);
    expect(stored).toContain(
      "GitHub's attestation store holds one for a file on the draft release of v0.2.11.",
    );
    // A bundle on the draft, and the kept copy, each say so too.
    const response = await fetch(
      `${bench.origins.uploads}/repos/${REPOSITORY}/releases/${draftsFor("v0.2.11")[0]?.id}/assets?name=${AUTHORIZATION_BUNDLE}`,
      {
        body: authorized.bundle.bytes,
        headers: { Authorization: `Bearer ${bench.admin}` },
        method: "POST",
      },
    );
    expect(response.status).toBe(201);
    await keepAuthorization(appEnv(), prepared.state, authorized.files, authorized.bundle, ACTORS);
    const everywhere = await abandoned();
    expect(everywhere).toContain(`${keptRef} keeps one.`);
    expect(everywhere).toContain(`The draft release of v0.2.11 carries ${AUTHORIZATION_BUNDLE}.`);
    expect(draftsFor("v0.2.11")).toHaveLength(1);
  });

  it("refuses on the kept copy alone, and abandons a version none of them holds", async () => {
    const { authorized, prepared } = await authorizedDraft();
    // Signed but never stored or kept, as when actions/attest failed: nothing holds it.
    await expect(abandonRelease(appEnv(), "0.2.11", ACTORS)).resolves.toMatchObject({
      deleted: 1,
    });
    // The kept copy outlasts the draft and the store.
    await keepAuthorization(appEnv(), prepared.state, authorized.files, authorized.bundle, ACTORS);
    const kept = await abandoned();
    expect(kept).toMatch(NEVER_ABANDONED);
    expect(kept).toContain(`${keptRef} keeps one.`);
    expect(kept).not.toContain("attestation store");
  });

  /** What a writer can do with any draft (ADR 0108 §17): publish it, or delete it. */
  const writer = async (method: "PATCH" | "DELETE") => {
    const [draft] = draftsFor("v0.2.11");
    const response = await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases/${draft?.id}`, {
      ...(method === "PATCH" ? { body: JSON.stringify({ draft: false }) } : {}),
      headers: { Authorization: `Bearer ${bench.admin}`, "Content-Type": "application/json" },
      method,
    });
    expect(response.status).toBe(method === "PATCH" ? 200 : 204);
    return draft?.id as number;
  };
  /**
   * 0.2.11 signed by `authorize`, whose run then stopped before `finalize` kept or attached
   * anything. All nine packages are public, as `authorize` requires, and each is deprecated with
   * only the staging tag naming it, so a `withdrawn` record of it would otherwise hold. What
   * `actions/attest` stored is `store`.
   */
  async function authorizedOnNpm() {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    await pushEvidence(appEnv(), prepared.state, evidence(prepared.state, []));
    const records = await publishTrain(prepared, { "ekklesia-staging": "0.2.11" });
    const authorized = await authorize(prepared, records);
    for (const entry of prepared.manifest.packages) {
      const published = bench.registry.packages.get(entry.name) as {
        deprecated?: Record<string, string>;
      };
      published.deprecated = {
        "0.2.11": "withdrawn: v0.2.11 was not completed; use a later release",
      };
    }
    return { prepared, store: () => storeAttestation(authorized.bundle.bytes) };
  }
  const RECORD_UNAVAILABLE =
    /records 0\.2\.11 as withdrawn, but v0\.2\.11 has a release authorization, so it is never abandoned or withdrawn\. Record it "unavailable" instead/u;
  const FIRST = PUBLIC_PACKAGES[0]?.name as string;
  const FROM_NPM = `GitHub's attestation store holds one for ${FIRST}@0.2.11 as npm serves it.`;

  it("finds the authorization of a version whose draft a writer published early, by its packages on npm (#191)", async () => {
    const { store } = await authorizedOnNpm();
    // Published before finalize attached the authorization: the release lists no bundle, and no
    // draft is left whose files the store could be looked up by.
    await writer("PATCH");
    expect(draftsFor("v0.2.11")).toEqual([]);
    const main = await recordOnMain("0.2.11 withdrawn 2026-12-10 a writer published its draft\n");
    // Before actions/attest stored anything, nothing holds an authorization, and the record stands.
    const following = await prepare({ sha: main, version: "0.2.12" });
    await store();
    // plan refuses the record, which would otherwise resolve the version and let 0.2.12 start.
    const planned = await refusal(planRelease(env(), input({ sha: main, version: "0.2.12" })));
    expect(planned).toMatch(RECORD_UNAVAILABLE);
    expect(planned).toContain(FROM_NPM);
    expect(planned).not.toContain("a file on the draft release");
    // record, for the next version, refuses it the same way.
    const recorded = await refusal(
      recordRelease(appEnv(), following.state, following.out, {
        sourceCommit: following.state.parent,
        actors: ACTORS,
      }),
    );
    expect(recorded).toMatch(RECORD_UNAVAILABLE);
    expect(recorded).toContain(FROM_NPM);
    // So does abandon.
    const abandoning = await abandoned();
    expect(abandoning).toMatch(NEVER_ABANDONED);
    expect(abandoning).toContain(FROM_NPM);
  });

  it("never takes a release listing that lost the authorized files for proof that nothing was authorized (#191)", async () => {
    const { store } = await authorizedOnNpm();
    // A writer deleted the draft: no release of the tag is left, and nothing was kept.
    await writer("DELETE");
    expect(repositoryState().releases.filter((entry) => entry.tagName === "v0.2.11")).toEqual([]);
    const main = await recordOnMain("0.2.11 withdrawn 2026-12-10 its draft was deleted\n");
    const next = input({ sha: main, version: "0.2.12" });
    // Where the store holds nothing for the version, the record resolves it.
    await expect(planRelease(env(), next)).resolves.toMatchObject({ version: "0.2.12" });
    // Where it holds the authorization, npm's packages find it, though no release lists a file.
    await store();
    const planned = await refusal(planRelease(env(), next));
    expect(planned).toMatch(RECORD_UNAVAILABLE);
    expect(planned).toContain(FROM_NPM);
  });

  it("refuses a withdrawn record while the package npm serves cannot be read or is not what npm's integrity names (#191)", async () => {
    await authorizedOnNpm();
    await writer("DELETE");
    const main = await recordOnMain("0.2.11 withdrawn 2026-12-10 its draft was deleted\n");
    const next = input({ sha: main, version: "0.2.12" });
    await expect(planRelease(env(), next)).resolves.toMatchObject({ version: "0.2.12" });
    const unchecked =
      /records 0\.2\.11 as withdrawn, but whether v0\.2\.11 has a release authorization could not be checked, so the record resolves nothing/u;
    const because = (why: string) =>
      `${why}, so whether v0.2.11 has a release authorization cannot be checked.`;
    // npm cannot serve it.
    bench.registry.failPaths[StandInRegistry.TARBALLS] = 500;
    const unreadable = await refusal(planRelease(env(), next));
    expect(unreadable).toMatch(unchecked);
    expect(unreadable).toContain(because(`${FIRST}@0.2.11 could not be downloaded from npm`));
    delete bench.registry.failPaths[StandInRegistry.TARBALLS];
    // npm serves other bytes than its integrity names.
    const sealed = bench.registry.tarballs.get(`${FIRST}@0.2.11`) as Uint8Array;
    bench.registry.tarballs.set(`${FIRST}@0.2.11`, new Uint8Array([1, 2, 3]));
    const mismatched = await refusal(planRelease(env(), next));
    expect(mismatched).toMatch(unchecked);
    expect(mismatched).toContain(
      because(`${FIRST}@0.2.11 as npm serves it is not the package npm's integrity names`),
    );
    // npm names no tarball for it.
    bench.registry.tarballs.delete(`${FIRST}@0.2.11`);
    expect(await refusal(planRelease(env(), next))).toContain(
      because(`npm names no tarball of ${FIRST}@0.2.11 on its registry`),
    );
    // Served again as npm sealed it, the record resolves the version.
    bench.registry.tarballs.set(`${FIRST}@0.2.11`, sealed);
    await expect(planRelease(env(), next)).resolves.toMatchObject({ version: "0.2.12" });
  });

  it("never reads a registry answer that does not list a package's versions as the package being absent (#191)", async () => {
    const { store } = await authorizedOnNpm();
    await store();
    // Nothing but the store holds the authorization, and only a package npm serves finds it there.
    await writer("DELETE");
    const main = await recordOnMain("0.2.11 withdrawn 2026-12-10 its draft was deleted\n");
    const next = input({ sha: main, version: "0.2.12" });
    expect(await refusal(planRelease(env(), next))).toMatch(RECORD_UNAVAILABLE);
    // Read as "not on npm", any of these answers would let the record stand: no package to look the
    // store up by, and nothing public to withdraw. Each one refuses instead.
    const unreadable =
      /The registry's answer for @ekklesia\/[a-z-]+ does not list its versions and dist-tags, so what is on npm cannot be known/u;
    for (const answer of [
      "not json",
      "null",
      "{}",
      '{"versions":null,"dist-tags":{}}',
      '{"versions":[],"dist-tags":{}}',
      '{"versions":{"0.2.11":null},"dist-tags":{}}',
      '{"versions":{"0.2.11":{"dist":"x"}},"dist-tags":{}}',
      '{"versions":{}}',
      '{"versions":{},"dist-tags":[]}',
      '{"versions":{},"dist-tags":{"latest":1}}',
    ]) {
      for (const entry of PUBLIC_PACKAGES) bench.registry.answers.set(entry.name, answer);
      await expect(planRelease(env(), next), answer).rejects.toThrow(unreadable);
      await expect(abandonRelease(appEnv(), "0.2.11", ACTORS), answer).rejects.toThrow(unreadable);
    }
    // Read as npm serves it again, the store's authorization refuses the record.
    bench.registry.answers.clear();
    expect(await refusal(planRelease(env(), next))).toContain(FROM_NPM);
  });

  it("lets the next version start once an early-published authorized version is recorded unavailable, naming its release (#191)", async () => {
    const { bundle, main, prepared, sealed } = await recordedUnavailable(
      (digest) => `0.2.11 unavailable 2026-12-10 sha256:${digest} a writer published its draft\n`,
    );
    const id = await writer("PATCH");
    const before = repositoryState().releases.find((entry) => entry.tagName === "v0.2.11");
    expect(before).toMatchObject({ draft: false, immutable: true });
    // Not named: the maintainer has not said they looked at it.
    expect(
      await refusal(planRelease(env(verifying), input({ sha: main, version: "0.2.12" }))),
    ).toMatch(
      new RegExp(
        `a published release names v0\\.2\\.11 \\(release ${id}\\), and the record does not name it\\. No release run made it: look at it before running again`,
        "u",
      ),
    );
    // Named: the record stands, the next version starts, and nothing touches the early release.
    const digest = prepared.state.releaseManifest.sha256;
    const files = {
      [recordedAuthorizationPath("0.2.11")]: bundle.bytes,
      [recordedManifestPath("0.2.11")]: sealed,
    };
    const named = await recordOnMain(
      `0.2.11 unavailable 2026-12-10 sha256:${digest} release:${id} a writer published its draft\n`,
      files,
    );
    await expect(
      planRelease(env(verifying), input({ sha: named, version: "0.2.12" })),
    ).resolves.toMatchObject({ version: "0.2.12" });
    expect(repositoryState().releases.find((entry) => entry.tagName === "v0.2.11")).toEqual(before);
    // An ID that is not the early release's names nothing anyone looked at.
    const wrong = await recordOnMain(
      `0.2.11 unavailable 2026-12-10 sha256:${digest} release:${id + 1000} a writer published its draft\n`,
      files,
    );
    const refused = await refusal(
      planRelease(env(verifying), input({ sha: wrong, version: "0.2.12" })),
    );
    expect(refused).toMatch(
      new RegExp(
        `names release ${id + 1000}, but no published release of v0\\.2\\.11 has that ID`,
        "u",
      ),
    );
    expect(refused).toMatch(
      new RegExp(`\\(release ${id}\\), and the record does not name it`, "u"),
    );
  });

  it("takes a handed-on authorization only for the release manifest prepare sealed", async () => {
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const { bundle, statement } = await authorize(prepared, records);
    const manifest = prepared.state.releaseManifest.sha256;
    const handed = {
      kind: "authorization" as const,
      path: records.authorization,
      sha256: bundle.sha256,
    };
    expect(await handedOnProblems(prepared.state, prepared.out, manifest, [handed])).toEqual([]);
    await writeFile(
      records.authorization,
      standInBundle({
        ...statement,
        predicate: {
          ...statement.predicate,
          manifest: { name: RELEASE_MANIFEST, sha256: "e".repeat(64) },
        },
      }),
    );
    const other = { ...handed, sha256: sha256(await readFile(records.authorization)) };
    expect(await handedOnProblems(prepared.state, prepared.out, manifest, [other])).toEqual([
      `${AUTHORIZATION_BUNDLE} does not authorize v0.2.11's sealed ${RELEASE_MANIFEST}.`,
    ]);
    // A new run of a kept version hands on the authorization of the kept manifest, which authorize
    // reports; finalize then publishes only the kept copy's files.
    const reported = { ...other, manifestSha256: "e".repeat(64) };
    expect(await handedOnProblems(prepared.state, prepared.out, manifest, [reported])).toEqual([]);
    expect(
      await handedOnProblems(prepared.state, prepared.out, manifest, [
        { ...reported, manifestSha256: "d".repeat(64) },
      ]),
    ).toEqual([
      `${AUTHORIZATION_BUNDLE} does not authorize the ${RELEASE_MANIFEST} authorize reported.`,
    ]);
  });

  it("finishes a kept, authorized version from a new run with the kept release, not its own (§20)", async () => {
    // The first run recorded the draft, kept its evidence there, was authorized and kept its
    // authorization, then stopped before finalize published anything.
    const first = await prepare({ runId: "42" });
    await recordRelease(appEnv(), first.state, first.out, {
      sourceCommit: first.state.parent,
      actors: ACTORS,
    });
    await pushEvidence(appEnv(), first.state, evidence(first.state, []));
    const records = await publishTrain(first);
    const { bundle } = await authorizeAndKeep(first, records);
    const kept = (await readKeptCopy(env(), "0.2.11")) as KeptCopy;
    expect(kept).toBeDefined();

    // A new run of the version: the same release commit, its own release manifest.
    const second = await prepare({ runId: "43" });
    expect(second.state.commit).toBe(first.state.commit);
    expect(second.state.releaseManifest.sha256).not.toBe(first.state.releaseManifest.sha256);

    // record leaves the authorized manifest on the draft, and only that one.
    await recordRelease(appEnv(), second.state, second.out, {
      sourceCommit: second.state.parent,
      actors: ACTORS,
    });
    const manifests = () =>
      draftsFor("v0.2.11")[0]?.assets.filter((asset) => asset.name === RELEASE_MANIFEST);
    expect(manifests()?.map((asset) => asset.digest)).toEqual([
      `sha256:${first.state.releaseManifest.sha256}`,
    ]);

    // Its staging evidence is the kept copy's, whatever the draft or the maintainer names.
    const keptEvidence = kept.files.get(STAGING_EVIDENCE) as Uint8Array;
    expect(sha256((await pullEvidence(appEnv(), second.state, undefined)) as Uint8Array)).toBe(
      sha256(keptEvidence),
    );
    expect(await refusal(pullEvidence(appEnv(), second.state, "a".repeat(64)))).toMatch(
      /not the evidence its release authorization covers, which refs\/heads\/release-authorization\/v0\.2\.11 keeps\. Nothing was staged/u,
    );
    expect(await pushEvidence(appEnv(), second.state, keptEvidence)).toBe("unchanged");
    expect(
      await refusal(pushEvidence(appEnv(), second.state, evidence(second.state, ["@ekklesia/ui"]))),
    ).toMatch(
      /is not the evidence v0\.2\.11's release authorization covers, .* Nothing was replaced/u,
    );

    // verify writes its records again, not byte for byte the kept ones. authorize hands on the
    // kept authorization with the kept files: nothing new is signed.
    const again = await publishTrain(second);
    await writeFile(
      again.publication,
      JSON.stringify({ packageTrain: identity(second.state), publicationRecord: 2, again: 1 }),
    );
    const directory = path.join(second.out, "kept-authorization");
    const files = await releaseFiles(
      second.state,
      second.out,
      evidencePaths(again),
      kept,
      directory,
    );
    expect(files.from).toBe("kept copy");
    expect(files.manifest.sha256).toBe(first.state.releaseManifest.sha256);
    for (const file of [files.manifest, ...files.assets]) {
      expect(sha256(kept.files.get(file.name) as Uint8Array), file.name).toBe(file.sha256);
      expect(sha256(await readFile(file.path)), file.name).toBe(file.sha256);
    }
    const earlier = await earlierAuthorizations(env(), second.state, kept);
    expect(authorizationDecision(second.state, files, earlier)).toMatchObject({ kind: "reuse" });
    // Its own files, with nothing kept, would be another release manifest.
    expect(
      (await releaseFiles(second.state, second.out, evidencePaths(again), undefined, directory))
        .from,
    ).toBe("this run");

    // finalize publishes the kept release: its manifest, its records and its authorization.
    await writeFile(again.authorization, bundle.bytes);
    await finalizeRelease(appEnv(), second.state, second.out, {
      actors: ACTORS,
      authorization: again.authorization,
      promotionRecord: again.promotion,
      provenanceRecord: again.provenance,
      publicationRecord: again.publication,
      settle: noWait,
      stagingEvidence: again.staging,
    });
    const published = await pages<ReleaseObject>(env({ token: undefined }), "/releases", {
      anonymous: true,
    });
    expect(published).toHaveLength(1);
    expect(published[0]?.assets.map((asset) => asset.name).sort()).toEqual(
      [...kept.files.keys()].sort(),
    );
    for (const asset of published[0]?.assets ?? []) {
      expect(sha256(await anonymousBytes(env(), asset.browser_download_url)), asset.name).toBe(
        sha256(kept.files.get(asset.name) as Uint8Array),
      );
    }
  });

  it("publishes nothing from a kept copy of another release, or with other files", async () => {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    const records = await publishTrain(prepared);
    await authorizeAndKeep(prepared, records);
    const kept = (await readKeptCopy(env(), "0.2.11")) as KeptCopy;
    const second = await prepare({ runId: "43" });
    const again = await publishTrain(second);
    const directory = path.join(second.out, "kept-authorization");
    const from = (files: Map<string, Uint8Array>) =>
      refusal(
        releaseFiles(second.state, second.out, evidencePaths(again), { ...kept, files }, directory),
      );
    const NOTHING_ELSE =
      /It is never changed, and nothing else is published for v0\.2\.11: see docs\/development\/releases\.md, "One authorization per version"/u;

    // A sealed file other than the one this run sealed.
    const sealed = prepared.state.artifacts[0]?.name as string;
    const changed = await from(new Map(kept.files).set(sealed, Buffer.from("other")));
    expect(changed).toMatch(
      new RegExp(
        `keeps another ${sealed.replaceAll(".", "\\.")} than the one this run sealed`,
        "u",
      ),
    );
    expect(changed).toMatch(NOTHING_ELSE);
    // A file this release does not carry, or one it does carry missing.
    expect(await from(new Map(kept.files).set("extra.json", Buffer.from("{}")))).toMatch(
      /holds other files than this release carries/u,
    );
    const lost = new Map(kept.files);
    lost.delete(PUBLICATION_RECORD);
    expect(await from(lost)).toMatch(/holds other files than this release carries/u);
    // A manifest of another release, or none.
    const manifest = JSON.parse(
      Buffer.from(kept.files.get(RELEASE_MANIFEST) as Uint8Array).toString("utf8"),
    ) as ReleaseManifest;
    expect(
      await from(
        new Map(kept.files).set(
          RELEASE_MANIFEST,
          Buffer.from(JSON.stringify({ ...manifest, prerelease: !manifest.prerelease })),
        ),
      ),
    ).toMatch(
      /keeps another release \(its version, commit, classification, files or packages differ\)/u,
    );
    const none = new Map(kept.files);
    none.delete(RELEASE_MANIFEST);
    expect(await from(none)).toMatch(/holds no ekklesia-release-manifest\.json/u);
    // A kept provenance record of another release manifest than the kept one.
    expect(
      await from(
        new Map(kept.files).set(
          PROVENANCE_RECORD,
          Buffer.from(JSON.stringify(provenanceRecord(second.state, {}, prepared.manifest))),
        ),
      ),
    ).toMatch(/The kept provenance-record\.json does not verify the provenance of 0\.2\.11/u);
  });

  const verifying = { authorizationVerifier: standInVerifier };

  /**
   * 0.2.11 authorized and kept, its run gone, and main recording it unavailable with its bundle and
   * the release manifest the bundle covers (ADR 0116), or `manifest` in its place (null: none).
   */
  async function recordedUnavailable(
    line?: (digest: string) => string,
    manifest?: (bytes: Uint8Array) => Uint8Array | null,
  ) {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    const records = await publishTrain(prepared);
    const { bundle } = await authorizeAndKeep(prepared, records);
    const digest = prepared.state.releaseManifest.sha256;
    const sealed = await readFile(path.join(prepared.out, RELEASE_MANIFEST));
    const onMain = manifest === undefined ? sealed : manifest(sealed);
    const main = await recordOnMain(
      line?.(digest) ?? `0.2.11 unavailable 2026-12-07 sha256:${digest} its assets were lost\n`,
      {
        [recordedAuthorizationPath("0.2.11")]: bundle.bytes,
        ...(onMain === null ? {} : { [recordedManifestPath("0.2.11")]: onMain }),
      },
    );
    return { bundle, main, prepared, records, sealed };
  }

  it("resolves an authorized version recorded unavailable once its authorization on main verifies (§20)", async () => {
    const { main, prepared, records } = await recordedUnavailable();
    // It no longer stops other versions, and is itself spent: no run plans, authorizes or publishes it.
    const next = await planRelease(env(verifying), input({ sha: main, version: "0.2.12" }));
    expect(next.version).toBe("0.2.12");
    expect(await refusal(planRelease(env(verifying), input({ sha: main })))).toMatch(
      /Version 0\.2\.11 is recorded unavailable \(\.github\/unfinished-releases\.txt\)\. The version is spent/u,
    );
    expect(
      await refusal(
        finalizeRelease(appEnv(verifying), prepared.state, prepared.out, {
          actors: ACTORS,
          authorization: records.authorization,
          promotionRecord: records.promotion,
          provenanceRecord: records.provenance,
          publicationRecord: records.publication,
          settle: noWait,
          stagingEvidence: records.staging,
        }),
      ),
    ).toMatch(
      /records 0\.2\.11 as unavailable: it is spent, and no run authorizes or publishes it/u,
    );

    // abandon deletes the leftover draft and nothing else: the authorization stays where it is kept.
    const kept = await readKeptCopy(env(), "0.2.11");
    const result = await abandonRelease(appEnv(verifying), "0.2.11", ACTORS);
    expect(result).toEqual({
      deleted: 1,
      resolution: "unavailable",
      stagedSubmissions: [],
      version: "0.2.11",
    });
    expect(draftsFor("v0.2.11")).toEqual([]);
    expect((await readKeptCopy(env(), "0.2.11"))?.commit).toBe(kept?.commit);
    for (const entry of prepared.manifest.packages) {
      expect(bench.registry.packages.get(entry.name)?.deprecated?.["0.2.11"]).toBeUndefined();
    }
  });

  it("resolves nothing with an unavailable record its authorization does not verify", async () => {
    const { main } = await recordedUnavailable();
    // The pinned verifier refuses the bundle.
    const refusing: AuthorizationVerifier = async () => {
      throw new AuthorizationError("AUTHORIZATION_MISMATCH");
    };
    const refused = await refusal(
      planRelease(
        env({ authorizationVerifier: refusing }),
        input({ sha: main, version: "0.2.12" }),
      ),
    );
    expect(refused).toMatch(
      /records 0\.2\.11 as unavailable, but \.github\/release-authorizations\/v0\.2\.11\.sigstore\.json does not verify with the pinned verifier \(AUTHORIZATION_MISMATCH\), so it resolves nothing/u,
    );
    expect(
      await refusal(abandonRelease(appEnv({ authorizationVerifier: refusing }), "0.2.11", ACTORS)),
    ).toMatch(/does not verify with the pinned verifier/u);
    expect(draftsFor("v0.2.11")).toHaveLength(1);
  });

  it("resolves nothing with an unavailable record of another release manifest", async () => {
    const { main } = await recordedUnavailable(
      () => `0.2.11 unavailable 2026-12-07 sha256:${"e".repeat(64)} its assets were lost\n`,
    );
    expect(
      await refusal(planRelease(env(verifying), input({ sha: main, version: "0.2.12" }))),
    ).toMatch(
      /records 0\.2\.11 as unavailable, but \.github\/release-authorizations\/v0\.2\.11\.manifest\.json on main is not the release manifest it names \(sha256:e{64}\), so it resolves nothing/u,
    );
  });

  it("resolves nothing while main lacks the authorized release manifest, or holds another (ADR 0116)", async () => {
    // Missing: the kept copy and the draft still hold it, and are never read in its place.
    const missing = await recordedUnavailable(undefined, () => null);
    const message = await refusal(
      planRelease(env(verifying), input({ sha: missing.main, version: "0.2.12" })),
    );
    expect(message).toMatch(
      /records 0\.2\.11 as unavailable, but main has no \.github\/release-authorizations\/v0\.2\.11\.manifest\.json: add the ekklesia-release-manifest\.json its authorization covers there/u,
    );
    expect(await refusal(abandonRelease(appEnv(verifying), "0.2.11", ACTORS))).toMatch(
      /main has no \.github\/release-authorizations\/v0\.2\.11\.manifest\.json/u,
    );
    expect(draftsFor("v0.2.11")).toHaveLength(1);
  });

  it("resolves nothing when the manifest on main was altered, even with its own digest recorded", async () => {
    const altered = (bytes: Uint8Array) =>
      Buffer.from(Buffer.from(bytes).toString("utf8").replace('"0.2.11"', '"0.2.11" '));
    // The record names the authorized manifest, and main holds other bytes.
    const changed = await recordedUnavailable(undefined, altered);
    expect(
      await refusal(planRelease(env(verifying), input({ sha: changed.main, version: "0.2.12" }))),
    ).toMatch(/v0\.2\.11\.manifest\.json on main is not the release manifest it names/u);
  });

  it("resolves nothing when the record names the altered manifest, which its authorization does not cover", async () => {
    let digest = "";
    const altered = (bytes: Uint8Array) => {
      const other = Buffer.from(
        Buffer.from(bytes).toString("utf8").replace('"0.2.11"', '"0.2.11" '),
      );
      digest = sha256(other);
      return other;
    };
    const { main } = await recordedUnavailable(
      () => `0.2.11 unavailable 2026-12-07 sha256:${digest} its assets were lost\n`,
      altered,
    );
    expect(
      await refusal(planRelease(env(verifying), input({ sha: main, version: "0.2.12" }))),
    ).toMatch(
      /v0\.2\.11\.sigstore\.json does not verify with the pinned verifier \(AUTHORIZATION_MISMATCH\), so it resolves nothing/u,
    );
  });

  it("recovers a version signed but never kept, whose only manifest was its draft, and still holds once the draft is gone (ADR 0116)", async () => {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    const records = await publishTrain(prepared);
    // Signed and stored by authorize; the run then stopped before finalize kept anything, and is
    // too old to re-run. Only the draft holds the release manifest.
    const { bundle } = await authorize(prepared, records);
    await storeAttestation(bundle.bytes);
    expect(await readKeptCopy(env(), "0.2.11")).toBeUndefined();
    const digest = prepared.state.releaseManifest.sha256;
    const onDraft = draftsFor("v0.2.11")[0]?.assets.find(
      (asset) => asset.name === RELEASE_MANIFEST,
    );
    expect(onDraft?.digest).toBe(`sha256:${digest}`);
    // The maintainer records it with the bundle and a copy of that manifest: any copy at the
    // signed digest is the authorized one.
    const manifest = await readFile(path.join(prepared.out, RELEASE_MANIFEST));
    expect(sha256(manifest)).toBe(digest);
    const main = await recordOnMain(
      `0.2.11 unavailable 2026-12-07 sha256:${digest} its run is gone and was never kept\n`,
      {
        [recordedAuthorizationPath("0.2.11")]: bundle.bytes,
        [recordedManifestPath("0.2.11")]: manifest,
      },
    );
    // abandon checks the record from main, then deletes the draft: the only other copy.
    expect(await abandonRelease(appEnv(verifying), "0.2.11", ACTORS)).toEqual({
      deleted: 1,
      resolution: "unavailable",
      stagedSubmissions: [],
      version: "0.2.11",
    });
    expect(draftsFor("v0.2.11")).toEqual([]);
    // The record still verifies, so the next version plans, and 0.2.11 stays spent.
    const next = await planRelease(env(verifying), input({ sha: main, version: "0.2.12" }));
    expect(next.version).toBe("0.2.12");
    expect(await refusal(planRelease(env(verifying), input({ sha: main })))).toMatch(
      /Version 0\.2\.11 is recorded unavailable/u,
    );
    expect(
      await unavailableProblems(
        env(verifying),
        unfinishedReleasesFromFile(
          `0.2.11 unavailable 2026-12-07 sha256:${digest} its run is gone and was never kept\n`,
        ).records,
        await readRegistry(env()),
        async (file) =>
          file === recordedAuthorizationPath("0.2.11")
            ? bundle.bytes
            : file === recordedManifestPath("0.2.11")
              ? manifest
              : undefined,
      ),
    ).toEqual([]);
  });

  it("resolves nothing, and abandons nothing, while npm lacks a package its authorization names (§20)", async () => {
    const { main, prepared } = await recordedUnavailable();
    const [first] = prepared.manifest.packages;
    const name = first?.name as string;
    const drafts = draftsFor("v0.2.11");
    expect(drafts.length).toBeGreaterThan(0);
    // One authorized package's version gone from npm's record: there is nothing to check it against.
    const entry = bench.registry.packages.get(name);
    if (entry === undefined) throw new Error(`${name} is not on the stand-in registry`);
    const integrity = entry.versions["0.2.11"] as string;
    delete entry.versions["0.2.11"];
    const gone = new RegExp(
      `records 0\\.2\\.11 as unavailable, but ${name.replace("/", "\\/")}@0\\.2\\.11, which its authorization names, is not on npm, so it resolves nothing`,
      "u",
    );
    expect(
      await refusal(planRelease(env(verifying), input({ sha: main, version: "0.2.12" }))),
    ).toMatch(gone);
    expect(await refusal(abandonRelease(appEnv(verifying), "0.2.11", ACTORS))).toMatch(gone);
    expect(draftsFor("v0.2.11")).toEqual(drafts);
    // Listed with no sha512: no evidence either.
    entry.versions["0.2.11"] = "";
    expect(await refusal(abandonRelease(appEnv(verifying), "0.2.11", ACTORS))).toMatch(
      /on npm is not the package its authorization names/u,
    );
    expect(draftsFor("v0.2.11")).toEqual(drafts);
    // Its own bytes again: the record resolves the version.
    entry.versions["0.2.11"] = integrity;
    expect(
      (await planRelease(env(verifying), input({ sha: main, version: "0.2.12" }))).version,
    ).toBe("0.2.12");
  });

  it("checks an unavailable record against npm and a release someone published", async () => {
    const { bundle, prepared, sealed } = await recordedUnavailable();
    const record = unfinishedReleasesFromFile(
      `0.2.11 unavailable 2026-12-07 sha256:${prepared.state.releaseManifest.sha256} lost\n`,
    ).records;
    const readMain = async (file: string) =>
      file === recordedAuthorizationPath("0.2.11")
        ? bundle.bytes
        : file === recordedManifestPath("0.2.11")
          ? sealed
          : undefined;
    const registry = await readRegistry(env());
    expect(await unavailableProblems(env(verifying), record, registry, readMain)).toEqual([]);
    // A package on npm with other bytes than the authorization names.
    const [first] = prepared.manifest.packages;
    const other = {
      ...registry,
      integrity: {
        ...registry.integrity,
        [first?.name as string]: { "0.2.11": "sha512-other" },
      },
    };
    expect(await unavailableProblems(env(verifying), record, other, readMain)).toEqual([
      `.github/unfinished-releases.txt records 0.2.11 as unavailable, but ${first?.name}@0.2.11 on npm is not the package its authorization names.`,
    ]);
    // A package whose version npm no longer lists, or lists with no sha512: no evidence, no match.
    const missing = {
      ...registry,
      versions: { ...registry.versions, [first?.name as string]: [] },
      integrity: { ...registry.integrity, [first?.name as string]: {} },
    };
    expect(await unavailableProblems(env(verifying), record, missing, readMain)).toEqual([
      `.github/unfinished-releases.txt records 0.2.11 as unavailable, but ${first?.name}@0.2.11, which its authorization names, is not on npm, so it resolves nothing.`,
    ]);
    const unstated = {
      ...registry,
      integrity: { ...registry.integrity, [first?.name as string]: { "0.2.11": "" } },
    };
    expect(await unavailableProblems(env(verifying), record, unstated, readMain)).toEqual([
      `.github/unfinished-releases.txt records 0.2.11 as unavailable, but ${first?.name}@0.2.11 on npm is not the package its authorization names.`,
    ]);
    // A release manifest on main whose packages cannot be read checks nothing, so it resolves nothing.
    const unreadable = async (file: string) =>
      file === recordedManifestPath("0.2.11") ? new Uint8Array() : readMain(file);
    expect(
      (await unavailableProblems(env(verifying), record, registry, unreadable)).length,
    ).toBeGreaterThan(0);
    // A published release of the version: looked at before anything runs.
    const published = {
      assets: [],
      draft: false,
      id: 1,
      immutable: false,
      tag_name: "v0.2.11",
    } as unknown as ReleaseObject;
    expect(
      releaseStates({
        branches: [],
        earlier: [],
        finishing: new Map(),
        records: record,
        registry,
        releases: [published],
        tags: ["0.2.11"],
      }).problems,
    ).toEqual([
      expect.stringMatching(
        /records 0\.2\.11 as unavailable, but a published release names v0\.2\.11 \(release 1\), and the record does not name it\. No release run made it: look at it before running again\..* name it in the record as release:1 /u,
      ),
    ]);
  });
});

describe("artifacts: every job checks what it received before using it (ADR 0108 §2, §8)", () => {
  it("accepts the sealed release and records at the SHA-256s their jobs reported", async () => {
    const prepared = await prepare();
    const records = await publishTrain(prepared);
    const staged = path.join(path.dirname(records.publication), STAGING_EVIDENCE);
    await writeFile(staged, evidence(prepared.state, ["@ekklesia/contracts"]));
    const files = async () =>
      [
        ["staging-evidence", staged],
        ["publication-record", records.publication],
        ["provenance-record", records.provenance],
      ].map(async ([kind, file]) => ({
        kind: kind as "staging-evidence" | "publication-record" | "provenance-record",
        path: file as string,
        sha256: sha256(await readFile(file as string)),
      }));
    const handed = await Promise.all(await files());
    const manifest = prepared.state.releaseManifest.sha256;
    expect(await handedOnProblems(prepared.state, prepared.out, manifest, handed)).toEqual([]);

    // Another file than the job reported, a record of another release, a missing digest or file,
    // and a manifest other than the sealed one: each refused.
    await writeFile(records.publication, JSON.stringify({ publicationRecord: 2 }));
    expect(await handedOnProblems(prepared.state, prepared.out, manifest, handed)).toEqual([
      "publication-record.json is not the file the job that wrote it reported.",
    ]);
    const other = {
      ...handed[1],
      sha256: sha256(await readFile(records.publication)),
    } as (typeof handed)[number];
    expect(await handedOnProblems(prepared.state, prepared.out, manifest, [other])).toEqual([
      expect.stringMatching(/publication-record\.json does not belong to 0\.2\.11/u),
    ]);
    expect(
      await handedOnProblems(prepared.state, prepared.out, manifest, [
        { ...(handed[2] as (typeof handed)[number]), sha256: undefined },
        { kind: "staging-evidence", path: path.join(root, "nothing.json"), sha256: "0".repeat(64) },
      ]),
    ).toEqual([
      "No SHA-256 was handed on for provenance-record.json.",
      "nothing.json was not handed on.",
    ]);
    expect(await handedOnProblems(prepared.state, prepared.out, "0".repeat(64), [])).toEqual([
      `${RELEASE_MANIFEST} is not the one the prepare job sealed.`,
    ]);
    expect(await handedOnProblems(prepared.state, prepared.out, undefined, [])).toEqual([
      "RELEASE_MANIFEST_SHA256 must name the release manifest prepare sealed.",
    ]);
  });

  it("reads a provenance record only as the verification of this release", async () => {
    const { state } = await prepare();
    const bytes = (record: unknown) => Buffer.from(JSON.stringify(record));
    expect(provenanceProblems(bytes(provenanceRecord(state)), state, "it")).toEqual([]);
    expect(provenanceProblems(Buffer.from("{"), state, "it")).toEqual(["it is not JSON."]);
    expect(
      provenanceProblems(bytes(provenanceRecord(state, { commit: "a".repeat(40) })), state, "it"),
    ).toEqual([expect.stringMatching(/^it does not verify the provenance of 0\.2\.11/u)]);
  });
});

describe("abandon: removes the draft of a version main's record resolved (ADR 0108 §20)", () => {
  it("refuses until main records the version, then deletes the draft and names the submissions to reject", async () => {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    await pushEvidence(appEnv(), prepared.state, evidence(prepared.state, ["@ekklesia/contracts"]));
    expect(await refusal(abandonRelease(appEnv(), "0.2.11", ACTORS))).toMatch(
      /0\.2\.11 is not recorded in \.github\/unfinished-releases\.txt on main/u,
    );
    expect(draftsFor("v0.2.11")).toHaveLength(1);
    const main = await recordOnMain("0.2.11 abandoned 2026-12-05 defect found during approval\n");
    const result = await abandonRelease(appEnv(), "0.2.11", ACTORS);
    expect(result).toEqual({
      deleted: 1,
      resolution: "abandoned",
      stagedSubmissions: [{ name: "@ekklesia/contracts", stageId: "stage-0" }],
      version: "0.2.11",
    });
    expect(repositoryState().releases).toEqual([]);
    expect(await serverRefs()).toContain("refs/tags/v0.2.11");
    // The version is spent: the next release is 0.2.12, and 0.2.11 is refused.
    expect(await refusal(planRelease(appEnv(), input({ sha: main })))).toMatch(/was abandoned/u);
    await expect(
      planRelease(appEnv(), input({ sha: main, version: "0.2.12" })),
    ).resolves.toBeDefined();
    // Running it again finds nothing more to delete.
    await expect(abandonRelease(appEnv(), "0.2.11", ACTORS)).resolves.toMatchObject({
      deleted: 0,
    });
  });

  it("never abandons in a dry run: it refuses before it reads or deletes anything (#183)", async () => {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    await recordOnMain("0.2.11 abandoned 2026-12-05 defect found during approval\n");
    // Even with no credential and no maintainer: a dry run is refused first.
    for (const [environment, actors] of [
      [appEnv(), ACTORS],
      [env({ token: undefined }), { actor: "x", triggeringActor: "x" }],
    ] as const) {
      expect(await refusal(abandonRelease(environment, "0.2.11", actors, { dryRun: true }))).toBe(
        "The release is refused:\n  - Abandon deletes the version's draft release, and a dry run changes nothing: run Abandon without Dry run.",
      );
    }
    expect(draftsFor("v0.2.11")).toHaveLength(1);
    // Without it, the draft goes.
    await expect(
      abandonRelease(appEnv(), "0.2.11", ACTORS, { dryRun: false }),
    ).resolves.toMatchObject({ deleted: 1 });
  });

  it("withdraws a partly public version only once its public packages are deprecated", async () => {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    await publishPackage(prepared, "@ekklesia/ui", { "ekklesia-staging": "0.2.11" });
    await recordOnMain("0.2.11 abandoned 2026-12-05 invalid provenance\n");
    expect(await refusal(abandonRelease(appEnv(), "0.2.11", ACTORS))).toMatch(
      /as abandoned, but @ekklesia\/ui has it on npm/u,
    );
    await recordOnMain("0.2.11 withdrawn 2026-12-05 invalid provenance\n");
    expect(await refusal(abandonRelease(appEnv(), "0.2.11", ACTORS))).toMatch(
      /@ekklesia\/ui@0\.2\.11 is not deprecated/u,
    );
    const entry = bench.registry.packages.get("@ekklesia/ui");
    (entry as { deprecated?: Record<string, string> }).deprecated = {
      "0.2.11": "withdrawn: v0.2.11 was not completed; use a later release",
    };
    await expect(abandonRelease(appEnv(), "0.2.11", ACTORS)).resolves.toMatchObject({
      deleted: 1,
      resolution: "withdrawn",
    });
  });

  it("never abandons a published release, and only for a maintainer", async () => {
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    await recordOnMain("0.2.11 abandoned 2026-12-05 defect found during approval\n");
    expect(
      await refusal(
        abandonRelease(appEnv(), "0.2.11", { actor: MAINTAINER, triggeringActor: "x" }),
      ),
    ).toMatch(/triggered by "x"/u);
    const [draft] = draftsFor("v0.2.11");
    await fetch(`${bench.origins.api}/repos/${REPOSITORY}/releases/${draft?.id}`, {
      body: JSON.stringify({ draft: false }),
      headers: { Authorization: `Bearer ${bench.admin}`, "Content-Type": "application/json" },
      method: "PATCH",
    });
    expect(await refusal(abandonRelease(appEnv(), "0.2.11", ACTORS))).toMatch(
      /v0\.2\.11 is published; a published release is never abandoned/u,
    );
  });
});

describe("talking to GitHub", () => {
  it("never sends the credential off the API host, and follows a download to storage without it", async () => {
    const seen: { url: string; authorized: boolean }[] = [];
    const recording: typeof fetch = async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push({ authorized: headers.Authorization !== undefined, url: String(url) });
      return fetch(url, init);
    };
    const prepared = await prepare();
    await recordRelease(appEnv(), prepared.state, prepared.out, {
      sourceCommit: prepared.state.parent,
      actors: ACTORS,
    });
    const draft = repositoryState().releases[0];
    const asset = draft?.assets[0];
    const { assetBytes } = await import("../scripts/release-github.ts");
    await assetBytes(appEnv({ fetch: recording }), asset?.id as number);
    expect(seen[0]).toMatchObject({ authorized: true });
    expect(seen[1]?.url.startsWith(bench.origins.objects)).toBe(true);
    expect(seen[1]).toMatchObject({ authorized: false });
  });

  it("follows GitHub's pages, and names a refused request without its credential", async () => {
    for (let index = 0; index < 120; index += 1) {
      bench.github.addCheckRun(REPOSITORY, {
        conclusion: "success",
        headSha: repository.main,
        name: `c${index}`,
      });
    }
    const runs = await pages(env(), `/commits/${repository.main}/check-runs?filter=all`, {
      key: "check_runs",
    });
    expect(runs.length).toBeGreaterThan(120);
    bench.github.addFault({
      fault: { kind: "status", status: 502 },
      path: `/repos/${REPOSITORY}`,
      role: "api",
    });
    const failure = await request(env(), "GET", `${bench.origins.api}/repos/${REPOSITORY}`).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ServerError);
    expect((failure as Error).message).toBe(`GET /repos/${REPOSITORY} failed with HTTP 502.`);
  });

  it("matches ruleset patterns as GitHub documents them", () => {
    expect(refPatternMatches("refs/tags/v*", "refs/tags/v0.2.11")).toBe(true);
    expect(refPatternMatches("refs/heads/release/*", "refs/heads/release/v0.2.11")).toBe(true);
    expect(refPatternMatches("refs/heads/*", "refs/heads/release/v0.2.11")).toBe(false);
    expect(refPatternMatches("refs/heads/**", "refs/heads/release/v0.2.11")).toBe(true);
    expect(refPatternMatches("~ALL", "refs/tags/anything")).toBe(true);
    expect(refPatternMatches("~DEFAULT_BRANCH", "refs/heads/main")).toBe(true);
  });
});

describe("what Git says when it refuses", () => {
  it("passes on GitHub's whole reason for refusing a push, never the credential", async () => {
    // Only the release App may create a v* tag, not even an organization owner.
    const environment = env({ token: bench.admin });
    const failure = await git(
      environment,
      [
        "push",
        "--quiet",
        `${bench.origins.web}/${REPOSITORY}.git`,
        `${repository.main}:refs/tags/v0.2.11`,
      ],
      { authenticated: true },
    ).then(
      () => "",
      (error: Error) => error.message,
    );
    expect(failure).toMatch(/git push failed: .*GH013/u);
    expect(failure).not.toContain(bench.admin);
  });
});

describe("hashing", () => {
  it("is SHA-256 of the bytes", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(CI_CHECKS).toHaveLength(12);
  });
});
