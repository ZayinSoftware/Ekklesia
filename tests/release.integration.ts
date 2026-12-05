import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import {
  loadReleaseTrain,
  normalizeRegistry,
  publicationOrder,
  registryReader,
} from "../scripts/publish-package-train.ts";
import type { ReleaseState } from "../scripts/release.ts";
import { applyVersionBump } from "../scripts/release-version.ts";

/**
 * The release automation (scripts/release.ts, .github/workflows/release.yml) against a disposable
 * Gitea 1.27.2 (scripts/test-release-automation.sh): a repository whose `main` is protected, a
 * registry, a maintainer with write access, a publisher, and an outsider. The phases run exactly as
 * the workflow runs them, in order, as real processes; only the Actions runner is absent.
 *
 * Releases here are 0.2.8, 0.2.9, 0.2.10 and a burned 0.2.11, after the seeded tags v0.2.6 and v0.2.7.
 */

const execFileAsync = promisify(execFile);
/** The npm configuration variable this suite's direct publication reads its token from. */
const PUBLISH_TOKEN_VARIABLE = "EKKLESIA_TEST_NPM_TOKEN";
const setting = (name: string): string => process.env[name] ?? "";
const origin = setting("EKKLESIA_TEST_ORIGIN");
const admin = setting("EKKLESIA_TEST_ADMIN");
const seededMain = setting("EKKLESIA_TEST_MAIN");
/** Main's tip as the next release will find it: the seeded one, until a reviewed change moves it. */
let currentMain = seededMain;
const releaseToken = setting("EKKLESIA_TEST_RELEASE_TOKEN");
const readonlyToken = setting("EKKLESIA_TEST_READONLY_TOKEN");
const publishToken = setting("EKKLESIA_TEST_PUBLISH_TOKEN");
const outsiderToken = setting("EKKLESIA_TEST_OUTSIDER_TOKEN");
const pnpmStore = setting("EKKLESIA_TEST_PNPM_STORE");
const work = setting("EKKLESIA_TEST_WORK");
if (!origin || !admin || !seededMain || !releaseToken || !publishToken || !work) {
  throw new Error("Run this suite with scripts/test-release-automation.sh.");
}
const registryUrl = `${origin}/api/packages/Zayin/npm/`;
const repoApi = `${origin}/api/v1/repos/Zayin/Ekklesia`;
const adminAuth = `Basic ${Buffer.from(admin).toString("base64")}`;
const adminRemote = `http://${admin}@${origin.replace("http://", "")}/Zayin/Ekklesia.git`;

let checkout: string;
/** The publish job's checkout: a FRESH clone that has never seen the release commit, holding only the
 * artifact the prepare job handed on (undefined while a run is still being prepared). */
let jobDir: string | undefined;
const scratch: string[] = [];

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

interface Outcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function run(
  command: string,
  args: readonly string[],
  options: { cwd: string; env?: Record<string, string> },
): Promise<Outcome> {
  try {
    const { stdout, stderr } = await execFileAsync(command, [...args], {
      cwd: options.cwd,
      env: { ...(process.env as Record<string, string>), ...options.env },
      maxBuffer: 256 * 1024 * 1024,
    });
    return { code: 0, stderr, stdout };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failure.code === "number" ? failure.code : 1,
      stderr: failure.stderr ?? "",
      stdout: failure.stdout ?? "",
    };
  }
}

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

function releaseEnv(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    EKKLESIA_PACKAGES_REGISTRY: registryUrl,
    GITHUB_REF: "refs/heads/main",
    GITHUB_REPOSITORY: "Zayin/Ekklesia",
    GITHUB_RUN_ID: "1",
    GITHUB_SERVER_URL: origin,
    GITHUB_SHA: currentMain,
    RELEASE_ACTOR: "jpeet1218",
    RELEASE_TOKEN: token,
    ...extra,
  };
}

/** One phase of scripts/release.ts, exactly as the workflow runs it. */
function phase(
  command: string,
  token: string,
  version: string,
  extra: Record<string, string> = {},
  flags: readonly string[] = [],
): Promise<Outcome> {
  // Preparing happens in one checkout; recording and finalizing in the publish job's own.
  const inPublishJob = (command === "record" || command === "finalize") && jobDir !== undefined;
  return run("node", ["scripts/release.ts", command, ...flags], {
    cwd: inPublishJob ? (jobDir as string) : checkout,
    env: releaseEnv(token, { RELEASE_VERSION: version, ...extra }),
  });
}

async function api<T>(method: string, route: string, body?: unknown): Promise<T | undefined> {
  const response = await fetch(`${repoApi}${route}`, {
    body: body === undefined ? null : JSON.stringify(body),
    headers: { Authorization: adminAuth, "Content-Type": "application/json" },
    method,
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status}`);
  const text = await response.text();
  return text === "" ? undefined : (JSON.parse(text) as T);
}

async function remoteRefs(): Promise<Record<string, string>> {
  const result = await run("git", ["ls-remote", adminRemote], { cwd: checkout });
  return Object.fromEntries(
    result.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha, ref] = line.split(/\s+/u);
        return [ref as string, sha as string];
      }),
  );
}

interface Rel {
  id: number;
  tag_name: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  assets: { id: number; name: string; size: number; browser_download_url: string }[];
}

async function releasesFor(tag: string): Promise<Rel[]> {
  const all = [
    ...((await api<Rel[]>("GET", "/releases?limit=50")) ?? []),
    ...((await api<Rel[]>("GET", "/releases?draft=true&limit=50")) ?? []),
  ];
  // Gitea lists a draft under both queries.
  const unique = new Map(all.map((release) => [release.id, release]));
  return [...unique.values()].filter((release) => release.tag_name === tag);
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { headers: { Authorization: adminAuth } });
  if (!response.ok) throw new Error(`download ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function packument(name: string) {
  const response = await fetch(`${registryUrl}${name.replace("/", "%2F")}`);
  if (response.status === 404) return undefined;
  return (await response.json()) as {
    versions: Record<string, { dist: { integrity: string } }>;
    "dist-tags": Record<string, string>;
  };
}

async function snapshot() {
  const packages = Object.fromEntries(
    await Promise.all(
      PUBLIC_PACKAGES.map(
        async (entry) =>
          [entry.name, Object.keys((await packument(entry.name))?.versions ?? {}).sort()] as const,
      ),
    ),
  );
  const refs = await remoteRefs();
  return {
    drafts: JSON.stringify(
      ((await api<Rel[]>("GET", "/releases?draft=true&limit=50")) ?? [])
        .map((r) => r.tag_name)
        .sort(),
    ),
    main: refs["refs/heads/main"],
    packages: JSON.stringify(packages),
    published: JSON.stringify(
      ((await api<Rel[]>("GET", "/releases?limit=50")) ?? []).map((r) => r.tag_name).sort(),
    ),
    refs: JSON.stringify(Object.entries(refs).sort()),
  };
}

const prepareDirectory = () => path.join(checkout, "release-prepared");
/** Where the release's artifact lives for the job running now. */
const prepared = () => path.join(jobDir ?? checkout, "release-prepared");

/** The workflow's hand-over: the publish job checks the repository out afresh and downloads the
 * artifact the prepare job uploaded. It does not have the release commit, and on a fresh release the
 * release branch does not exist on the server either. */
async function handoff(): Promise<void> {
  const directory = await mkdtemp(path.join(work, "publish-job-"));
  scratch.push(directory);
  const clone = await run(
    "git",
    [
      "clone",
      "--quiet",
      `http://x-access-token:${releaseToken}@${origin.replace("http://", "")}/Zayin/Ekklesia.git`,
      directory,
    ],
    { cwd: work },
  );
  expect(clone.code, clone.stderr).toBe(0);
  await run("cp", ["-r", prepareDirectory(), path.join(directory, "release-prepared")], {
    cwd: work,
  });
  jobDir = directory;
}

async function readState(): Promise<ReleaseState> {
  return JSON.parse(
    await readFile(path.join(prepared(), "release-state.json"), "utf8"),
  ) as ReleaseState;
}

/** The gate: what `pnpm test:package-release` proves in the workflow, reduced to building the train
 * from the release commit in a clean worktree (the full gate is its own CI job). */
async function gate(): Promise<void> {
  const { commit } = JSON.parse(
    await readFile(path.join(prepareDirectory(), "commit.json"), "utf8"),
  ) as {
    commit: string;
  };
  const tree = await mkdtemp(path.join(work, "gate-"));
  scratch.push(tree);
  await run("git", ["worktree", "add", "--quiet", "--detach", tree, commit], { cwd: checkout });
  const install = await run(
    "pnpm",
    ["install", "--offline", "--frozen-lockfile", "--store-dir", pnpmStore, "--reporter=silent"],
    { cwd: tree },
  );
  expect(install.code, install.stderr).toBe(0);
  const build = await run(
    "node",
    ["scripts/package-release.ts", "--out", path.join(prepareDirectory(), "package-train")],
    { cwd: tree },
  );
  expect(build.code, build.stderr).toBe(0);
  await run("git", ["worktree", "remove", "--force", tree], { cwd: checkout });
}

async function newRun(): Promise<void> {
  await rm(prepareDirectory(), { force: true, recursive: true });
  jobDir = undefined;
}

async function prepare(version: string, extra: Record<string, string> = {}): Promise<Outcome> {
  const plan = await phase("plan", releaseToken, version, extra);
  if (plan.code !== 0) return plan;
  const commit = await phase("commit", releaseToken, version, extra);
  if (commit.code !== 0) return commit;
  await gate();
  const seal = await phase("seal", releaseToken, version, extra, [
    "--train",
    "release-prepared/package-train",
  ]);
  if (seal.code === 0) await handoff();
  return seal;
}

/**
 * Publishes the prepared train to the disposable Gitea registry and moves `latest`, as the release
 * workflow's publish job did before staged publishing (ADR 0108). The publication tool no longer
 * publishes directly, and this suite tests release.ts, not that tool, so it publishes with npm
 * itself until the suite moves to the fake GitHub and the npm staging registry (slice R3).
 */
async function publishTrain(
  token: string,
  hooks?: { beforePublish?(name: string, index: number): void | Promise<void> },
) {
  const state = await readState();
  const registry = normalizeRegistry(registryUrl, true);
  const train = await loadReleaseTrain(path.join(prepared(), state.trainDirectory), {
    revision: state.commit,
    version: state.version,
  });
  const reader = registryReader(registry, token);
  const home = await mkdtemp(path.join(tmpdir(), "ekklesia-release-publish-"));
  const url = new URL(registry);
  await writeFile(
    path.join(home, "npmrc"),
    `registry=${registry}\n@ekklesia:registry=${registry}\n//${url.host}${url.pathname}:_authToken=\${${PUBLISH_TOKEN_VARIABLE}}\n`,
  );
  const npm = (args: readonly string[]) =>
    execFileAsync("npm", [...args], {
      cwd: home,
      env: {
        HOME: home,
        PATH: process.env.PATH ?? "",
        [PUBLISH_TOKEN_VARIABLE]: token,
        npm_config_globalconfig: path.join(home, "none"),
        npm_config_userconfig: path.join(home, "npmrc"),
      },
    });
  const packages: { name: string; outcome: "published" | "already-present" }[] = [];
  try {
    for (const [index, local] of publicationOrder(train.packages).entries()) {
      const { name, version } = local.entry;
      const packument = await reader.packument(name);
      const versions = (packument?.versions ?? {}) as Record<string, unknown>;
      if (versions[version] !== undefined) {
        packages.push({ name, outcome: "already-present" });
        continue;
      }
      await hooks?.beforePublish?.(name, index);
      await npm([
        "publish",
        local.path,
        "--tag",
        "ekklesia-staging",
        "--access",
        "public",
        "--ignore-scripts",
      ]);
      packages.push({ name, outcome: "published" });
    }
    for (const local of train.packages) {
      await npm(["dist-tag", "add", `${local.entry.name}@${local.entry.version}`, "latest"]);
    }
  } finally {
    await rm(home, { force: true, recursive: true });
  }
  return {
    packageTrain: {
      manifestSha256: train.manifestSha256,
      revision: train.manifest.source.revision,
      version: train.manifest.version,
    },
    packages,
    publicationRecord: 1,
    registry,
  };
}

const finalize = (token: string, version: string) =>
  phase("finalize", token, version, {}, [
    "--record",
    path.join(prepared(), "publication-record.json"),
  ]);

async function writeRecord(version: string): Promise<void> {
  // The workflow keeps the publication tool's record; for the test it is any file the tool writes.
  await writeFile(
    path.join(prepared(), "publication-record.json"),
    `${JSON.stringify({ publicationRecord: 1, version })}\n`,
  );
}

beforeAll(async () => {
  checkout = path.join(work, "checkout");
  await mkdir(work, { recursive: true });
  const clone = await run(
    "git",
    [
      "clone",
      "--quiet",
      `http://x-access-token:${releaseToken}@${origin.replace("http://", "")}/Zayin/Ekklesia.git`,
      checkout,
    ],
    { cwd: work },
  );
  expect(clone.code, clone.stderr).toBe(0);
  await run("git", ["config", "user.name", "Release"], { cwd: checkout });
  await run("git", ["config", "user.email", "release@example.invalid"], { cwd: checkout });
});

afterAll(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

// ---------------------------------------------------------------------------------------------
// The repository the release runs against
// ---------------------------------------------------------------------------------------------

describe("the protected main the release must work around", () => {
  it("refuses a direct push to main from the credential a release holds", async () => {
    await writeFile(path.join(checkout, "direct.txt"), "direct\n");
    await run("git", ["add", "direct.txt"], { cwd: checkout });
    await run("git", ["commit", "--quiet", "-m", "direct push"], { cwd: checkout });
    const push = await run("git", ["push", "origin", "HEAD:refs/heads/main"], { cwd: checkout });
    expect(push.code).not.toBe(0);
    expect((await remoteRefs())["refs/heads/main"]).toBe(seededMain);
    await run("git", ["reset", "--quiet", "--hard", seededMain], { cwd: checkout });
  });
});

describe("what is refused before anything is read or written", () => {
  it.each([
    [
      "someone not listed as a maintainer",
      "0.2.8",
      { RELEASE_ACTOR: "mallory" },
      /not listed in \.github\/release-maintainers\.txt/u,
    ],
    [
      "a branch that is not main",
      "0.2.8",
      { GITHUB_REF: "refs/heads/feature/x" },
      /runs only on main/u,
    ],
    ["a pull request ref", "0.2.8", { GITHUB_REF: "refs/pull/1/merge" }, /runs only on main/u],
    ["an invalid version", "v0.2.8", {}, /not a release version/u],
    ["a suffix", "0.2.8-rc.1", {}, /not a release version/u],
    [
      "the tag that exists but was never published (v0.2.7)",
      "0.2.7",
      {},
      /Tag v0\.2\.7 already exists/u,
    ],
    ["a published version", "0.2.6", {}, /Tag v0\.2\.6 already exists/u],
    ["a downgrade", "0.2.3", {}, /not above the latest known version 0\.2\.7/u],
    ["a skipped version", "0.2.9", {}, /next release of the 0\.2 line is 0\.2\.8/u],
    ["a version outside main's development line", "0.3.0", {}, /not in the 0\.2 line/u],
  ])("refuses %s", async (_label, version, extra, message) => {
    const before = await snapshot();
    const outcome = await phase("plan", releaseToken, version, extra);
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(message);
    expect(outcome.stderr).not.toContain(releaseToken);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses a main commit whose CI has not passed, and accepts it once it has", async () => {
    const post = (state: string) =>
      fetch(`${repoApi}/statuses/${seededMain}`, {
        body: JSON.stringify({ context: "CI / verify (push)", state }),
        headers: { Authorization: adminAuth, "Content-Type": "application/json" },
        method: "POST",
      });
    expect((await post("failure")).ok).toBe(true);
    const refused = await phase("plan", releaseToken, "0.2.8");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(/"CI \/ verify \(push\)" is failure/u);
    expect((await post("success")).ok).toBe(true);
    expect((await phase("plan", releaseToken, "0.2.8")).code).toBe(0);
    await newRun();
  });

  it("refuses when main has moved since the run checked it out", async () => {
    const outcome = await phase("plan", releaseToken, "0.2.8", { GITHUB_SHA: "0".repeat(40) });
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(/main is at .* but this run checked out/u);
  });
});

describe("a dry run", () => {
  it("changes nothing on the server, and needs only read access", async () => {
    const before = await snapshot();
    // A token that can only read: a dry run is the rehearsal anyone may run.
    const plan = await phase("plan", readonlyToken || releaseToken, "0.2.8", {
      RELEASE_DRY_RUN: "true",
    });
    expect(plan.code, plan.stderr).toBe(0);
    expect(plan.stdout).toMatch(/Release v0\.2\.8: fresh \(dry run\)/u);
    const commit = await phase("commit", readonlyToken || releaseToken, "0.2.8", {
      RELEASE_DRY_RUN: "true",
    });
    expect(commit.code, commit.stderr).toBe(0);
    expect(await snapshot()).toEqual(before);
    await newRun();
  });
});

// ---------------------------------------------------------------------------------------------
// A whole release, through every failure the workflow can meet
// ---------------------------------------------------------------------------------------------

describe("release 0.2.8: failures first, then success", () => {
  let state: ReleaseState;
  let before: Awaited<ReturnType<typeof snapshot>>;

  it("prepares: plan, release commit, proven package train, seal", async () => {
    before = await snapshot();
    const outcome = await prepare("0.2.8", {
      RELEASE_NOTES: "First line\\nSecond line",
      RELEASE_TITLE: "Ekklesia v0.2.8 — Smarter Module Navigation",
    });
    expect(outcome.code, outcome.stderr).toBe(0);
    state = await readState();
    expect(state.version).toBe("0.2.8");
    expect(state.mode).toBe("fresh");
    // The publish job starts from a fresh checkout that has never seen the release commit, and a
    // fresh release has no branch on the server: the situation the first real release failed in.
    const known = await run("git", ["cat-file", "-e", `${state.commit}^{commit}`], {
      cwd: jobDir as string,
    });
    expect(known.code).not.toBe(0);
    expect((await remoteRefs())["refs/heads/release/v0.2.8"]).toBeUndefined();
    expect(state.parent).toBe(seededMain);
    expect(state.notes).toMatchObject({ body: "First line\nSecond line", source: "inputs" });
    // Preparing touches no remote state at all.
    expect(await snapshot()).toEqual(before);
  });

  it("refuses to record with a credential that cannot write, leaving nothing behind", async () => {
    for (const token of [outsiderToken, readonlyToken].filter(Boolean)) {
      const outcome = await phase("record", token, "0.2.8");
      expect(outcome.code, token).not.toBe(0);
      expect(outcome.stderr + outcome.stdout).not.toContain(token);
      expect(await snapshot()).toEqual(before);
    }
  });

  it("will not finalize a release that was never recorded or published, and tags nothing", async () => {
    await writeRecord("0.2.8");
    const outcome = await finalize(releaseToken, "0.2.8");
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(/is not on the registry/u);
    expect(await snapshot()).toEqual(before);
  });

  it("records: pushes release/v0.2.8 and prepares a DRAFT release with every artifact; main is untouched", async () => {
    const outcome = await phase("record", releaseToken, "0.2.8");
    expect(outcome.code, outcome.stderr).toBe(0);
    const refs = await remoteRefs();
    expect(refs["refs/heads/release/v0.2.8"]).toBe(state.commit);
    expect(refs["refs/tags/v0.2.8"]).toBeUndefined();
    expect(refs["refs/heads/main"]).toBe(seededMain);
    const [draft, ...others] = await releasesFor("v0.2.8");
    expect(others).toHaveLength(0);
    expect(draft?.draft).toBe(true);
    expect(draft?.assets.map((asset) => asset.name).sort()).toEqual(
      state.artifacts.map((artifact) => artifact.name).sort(),
    );
    expect(
      Object.values((await snapshot()).packages).every(
        (versions) => !JSON.stringify(versions).includes("0.2.8"),
      ),
    ).toBe(true);
  });

  it("records again, and twice at once, without a second branch, draft, or asset", async () => {
    const [one, two] = await Promise.all([
      phase("record", releaseToken, "0.2.8"),
      phase("record", releaseToken, "0.2.8"),
    ]);
    for (const outcome of [one, two]) {
      // Either both succeed, or the loser fails safely: never a duplicate.
      if (outcome.code !== 0) expect(outcome.stderr).not.toMatch(/overwrit|replaced the/u);
    }
    expect((await phase("record", releaseToken, "0.2.8")).code).toBe(0);
    const releases = await releasesFor("v0.2.8");
    expect(releases).toHaveLength(1);
    expect(releases[0]?.assets).toHaveLength(state.artifacts.length);
  });

  it("stops at publishing with a credential that cannot publish: nothing is published, nothing tagged", async () => {
    await expect(publishTrain(outsiderToken)).rejects.toThrow();
    expect((await snapshot()).packages).toEqual(before.packages);
    expect((await remoteRefs())["refs/tags/v0.2.8"]).toBeUndefined();
  });

  it("is interrupted part way through publishing: finalize refuses, still no tag", async () => {
    await expect(
      publishTrain(publishToken, {
        beforePublish: (_name, index) => {
          if (index === 4) throw new Error("injected interruption");
        },
      }),
    ).rejects.toThrow("injected interruption");
    const published = Object.values(
      JSON.parse((await snapshot()).packages) as Record<string, string[]>,
    ).filter((versions) => versions.includes("0.2.8"));
    expect(published).toHaveLength(4);
    await writeRecord("0.2.8");
    const outcome = await finalize(releaseToken, "0.2.8");
    expect(outcome.code).not.toBe(0);
    expect((await remoteRefs())["refs/tags/v0.2.8"]).toBeUndefined();
    expect((await releasesFor("v0.2.8"))[0]?.draft).toBe(true);
  });

  it("resumes: publishes only what is missing, accepts what is there, never replaces a package", async () => {
    const record = await publishTrain(publishToken);
    expect(record.packages.filter((entry) => entry.outcome === "already-present")).toHaveLength(4);
    expect(record.packages.filter((entry) => entry.outcome === "published")).toHaveLength(5);
    await writeFile(
      path.join(prepared(), "publication-record.json"),
      `${JSON.stringify(record, null, 2)}\n`,
    );
  });

  it("finalizes: tags the verified commit, publishes the release, and verifies every output", async () => {
    const outcome = await finalize(releaseToken, "0.2.8");
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(outcome.stdout).toMatch(/Released v0\.2\.8 at /u);
    expect(outcome.stdout).toContain(`${origin}/Zayin/Ekklesia/releases/tag/v0.2.8`);
    expect(outcome.stdout).not.toContain(releaseToken);

    // One commit: the tag, the release branch, the packages' recorded revision.
    const refs = await remoteRefs();
    expect(refs["refs/tags/v0.2.8"]).toBe(state.commit);
    expect(refs["refs/heads/release/v0.2.8"]).toBe(state.commit);
    const manifest = JSON.parse(
      await readFile(
        path.join(prepared(), state.trainDirectory, "ekklesia-package-train.json"),
        "utf8",
      ),
    ) as {
      source: { revision: string };
      version: string;
      packages: { name: string; integrity: string }[];
    };
    expect(manifest.source.revision).toBe(state.commit);
    expect(manifest.version).toBe("0.2.8");

    // The tag's own files say 0.2.8 everywhere the release says it, and main is untouched.
    await run(
      "git",
      [
        "fetch",
        "--quiet",
        "origin",
        "+refs/tags/*:refs/tags/*",
        "+refs/heads/*:refs/remotes/origin/*",
      ],
      { cwd: checkout },
    );
    const rootManifest = await run("git", ["show", "v0.2.8:package.json"], { cwd: checkout });
    expect(rootManifest.stdout).toContain('"version": "0.2.8"');
    expect(refs["refs/heads/main"]).toBe(seededMain);
    const changed = await run("git", ["diff", "--name-only", seededMain, state.commit], {
      cwd: checkout,
    });
    expect(changed.stdout.trim().split("\n")).toHaveLength(15);

    // The published release: not a draft, the notes the maintainer gave, every artifact byte for byte.
    const [release, ...others] = await releasesFor("v0.2.8");
    expect(others).toHaveLength(0);
    expect(release).toMatchObject({
      body: "First line\nSecond line",
      draft: false,
      name: "Ekklesia v0.2.8 — Smarter Module Navigation",
      prerelease: true,
    });
    const files = [
      ...state.artifacts.map((artifact) => ({ name: artifact.name, sha256: artifact.sha256 })),
    ];
    const recordBytes = await readFile(path.join(prepared(), "publication-record.json"));
    files.push({ name: "publication-record.json", sha256: sha256(recordBytes) });
    expect(release?.assets.map((asset) => asset.name).sort()).toEqual(
      files.map((file) => file.name).sort(),
    );
    for (const file of files) {
      const asset = release?.assets.find((entry) => entry.name === file.name);
      expect(sha256(await download(asset?.browser_download_url ?? "")), file.name).toBe(
        file.sha256,
      );
    }

    // Every package: the release version, byte for byte the proven artifact, with latest moved.
    for (const entry of manifest.packages) {
      const metadata = await packument(entry.name);
      expect(metadata?.["dist-tags"].latest, entry.name).toBe("0.2.8");
      expect(metadata?.versions["0.2.8"]?.dist.integrity, entry.name).toBe(entry.integrity);
    }
  });

  it("is safe to finalize again: it verifies and reports, changing nothing", async () => {
    const after = await snapshot();
    const outcome = await finalize(releaseToken, "0.2.8");
    expect(outcome.code, outcome.stderr).toBe(0);
    expect(await snapshot()).toEqual(after);
  });

  it("refuses to release 0.2.8 a second time", async () => {
    await newRun();
    const outcome = await phase("plan", releaseToken, "0.2.8");
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(
      /already released: tag v0\.2\.8 and its published release exist/u,
    );
  });
});

describe("release 0.2.9: an interrupted run is finished by running again", () => {
  let firstManifest: string;
  let recordedCommit: string;
  let firstRecord: string;
  let protectionId: number;

  it("prepares and records, then the run dies (the job is lost)", async () => {
    await newRun();
    const outcome = await prepare("0.2.9");
    expect(outcome.code, outcome.stderr).toBe(0);
    const state = await readState();
    firstManifest = state.manifestSha256;
    recordedCommit = state.commit;
    expect(state.notes.source).toBe("generated");
    // Nothing merged since 0.2.8 was cut from main's tip: starter notes say so, and invent nothing.
    expect(state.notes.body).toContain("No merged changes were found since the previous release");
    expect((await phase("record", releaseToken, "0.2.9")).code).toBe(0);
    await newRun();
  });

  it("a new run resumes from the recorded commit instead of making another", async () => {
    const plan = await phase("plan", releaseToken, "0.2.9");
    expect(plan.code, plan.stderr).toBe(0);
    expect(plan.stdout).toMatch(/Release v0\.2\.9: resume/u);
    const commit = await phase("commit", releaseToken, "0.2.9");
    expect(commit.code, commit.stderr).toBe(0);
    expect(commit.stdout).toMatch(
      new RegExp(`Release commit ${recordedCommit} \\(recorded\\)`, "u"),
    );
    await gate();
    const seal = await phase("seal", releaseToken, "0.2.9", {}, [
      "--train",
      "release-prepared/package-train",
    ]);
    expect(seal.code, seal.stderr).toBe(0);
    await handoff();
    const state = await readState();
    // Built again from the same commit: byte-identical, so nothing published could ever differ.
    expect(state.commit).toBe(recordedCommit);
    expect(state.manifestSha256).toBe(firstManifest);
  });

  it("is refused at the tag by a protected-tag rule, after the record was attached, saying why", async () => {
    expect((await phase("record", releaseToken, "0.2.9")).code).toBe(0);
    const record = await publishTrain(publishToken);
    expect(record.packages.every((entry) => entry.outcome === "published")).toBe(true);
    firstRecord = `${JSON.stringify(record, null, 2)}\n`;
    await writeFile(path.join(prepared(), "publication-record.json"), firstRecord);

    // A real Gitea rule: only the administrator may create v0.2.9. The release's credential may not.
    const rule = await api<{ id: number }>("POST", "/tag_protections", {
      name_pattern: "v0.2.9",
      whitelist_usernames: ["ekklesia-admin"],
    });
    expect(rule?.id).toBeDefined();
    protectionId = rule?.id as number;

    const outcome = await finalize(releaseToken, "0.2.9");
    expect(outcome.code).not.toBe(0);
    // The server's whole reason reaches the log, not just "remote:".
    expect(outcome.stderr).toMatch(/git push failed: .{20,}/u);
    expect(outcome.stderr).not.toMatch(/git push failed: remote:\s*$/mu);
    expect(outcome.stderr).not.toContain(releaseToken);
    expect((await remoteRefs())["refs/tags/v0.2.9"]).toBeUndefined();
    // Everything before the tag was done, including attaching the publication record.
    const [draft] = await releasesFor("v0.2.9");
    expect(draft?.draft).toBe(true);
    expect(draft?.assets.some((asset) => asset.name === "publication-record.json")).toBe(true);
  });

  it("finishes once the rule allows it, though the rerun's publication record has other bytes", async () => {
    await api("DELETE", `/tag_protections/${protectionId}`);
    // A rerun of the whole publish job: nothing new is published, so its record differs.
    const rerun = await publishTrain(publishToken);
    expect(rerun.packages.every((entry) => entry.outcome === "already-present")).toBe(true);
    const rerunRecord = `${JSON.stringify(rerun, null, 2)}\n`;
    expect(sha256(rerunRecord)).not.toBe(sha256(firstRecord));
    await writeFile(path.join(prepared(), "publication-record.json"), rerunRecord);
    expect((await phase("record", releaseToken, "0.2.9")).code).toBe(0);

    const outcome = await finalize(releaseToken, "0.2.9");
    expect(outcome.code, outcome.stderr).toBe(0);
    const refs = await remoteRefs();
    expect(refs["refs/tags/v0.2.9"]).toBe(recordedCommit);
    expect(refs["refs/heads/release/v0.2.9"]).toBe(recordedCommit);
    const releases = await releasesFor("v0.2.9");
    expect(releases).toHaveLength(1);
    expect(releases[0]?.draft).toBe(false);
    // The first record is the one that stays: it is the evidence of the original publication.
    const asset = releases[0]?.assets.find((entry) => entry.name === "publication-record.json");
    expect((await download(asset?.browser_download_url ?? "")).toString()).toBe(firstRecord);
    // The earlier releases are exactly as they were.
    expect(refs["refs/tags/v0.2.7"]).toBeDefined();
    expect(refs["refs/heads/main"]).toBe(seededMain);
  });
});

describe("release 0.2.10: a draft prepared by hand, and an artifact that must not be replaced", () => {
  it("uses the title and notes of a draft written in Gitea, and refuses a different file with an artifact's name", async () => {
    await newRun();
    const draft = await api<Rel>("POST", "/releases", {
      body: "# Written by hand\n\nNo pull request was needed for these notes.",
      draft: true,
      name: "Ekklesia v0.2.10 — By Hand",
      prerelease: true,
      tag_name: "v0.2.10",
      target_commitish: "main",
    });
    expect(draft?.draft).toBe(true);
    const form = new FormData();
    form.append("attachment", new Blob(["not the checksums\n"]), "SHA256SUMS");
    const upload = await fetch(`${repoApi}/releases/${draft?.id}/assets?name=SHA256SUMS`, {
      body: form,
      headers: { Authorization: adminAuth },
      method: "POST",
    });
    expect(upload.ok).toBe(true);

    const outcome = await prepare("0.2.10");
    expect(outcome.code, outcome.stderr).toBe(0);
    const state = await readState();
    expect(state.notes).toMatchObject({ source: "draft", title: "Ekklesia v0.2.10 — By Hand" });
    expect(state.notes.body).toContain("No pull request was needed");

    const refused = await phase("record", releaseToken, "0.2.10");
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(
      /SHA256SUMS on the release has other bytes than the artifact .*It is not replaced/u,
    );
    // Nothing was published, and the file on the draft is exactly what the human put there.
    expect((await snapshot()).packages).not.toContain("0.2.10");
    expect((await remoteRefs())["refs/tags/v0.2.10"]).toBeUndefined();
    const [stored] = await releasesFor("v0.2.10");
    const asset = stored?.assets.find((entry) => entry.name === "SHA256SUMS");
    expect((await download(asset?.browser_download_url ?? "")).toString()).toBe(
      "not the checksums\n",
    );
  });

  it("is finished once the stray file is removed, with the human-written notes and every artifact", async () => {
    const [stored] = await releasesFor("v0.2.10");
    const asset = stored?.assets.find((entry) => entry.name === "SHA256SUMS");
    await api("DELETE", `/releases/${stored?.id}/assets/${asset?.id}`);
    expect((await phase("record", releaseToken, "0.2.10")).code).toBe(0);
    const record = await publishTrain(publishToken);
    await writeFile(
      path.join(prepared(), "publication-record.json"),
      `${JSON.stringify(record, null, 2)}\n`,
    );
    const outcome = await finalize(releaseToken, "0.2.10");
    expect(outcome.code, outcome.stderr).toBe(0);
    const [release] = await releasesFor("v0.2.10");
    expect(release).toMatchObject({ draft: false, name: "Ekklesia v0.2.10 — By Hand" });
    expect(release?.body).toContain("No pull request was needed");
    expect(release?.assets).toHaveLength((await readState()).artifacts.length + 1);
    expect((await remoteRefs())["refs/heads/main"]).toBe(seededMain);
  });
});

describe("a version someone published outside this workflow", () => {
  it("is never overwritten or tagged: the release for it is refused", async () => {
    await newRun();
    // A package published by hand at the next version, with no release branch recording it.
    const home = await mkdtemp(path.join(tmpdir(), "ekklesia-burned-"));
    scratch.push(home);
    const source = path.join(home, "package");
    await mkdir(source);
    await writeFile(
      path.join(source, "package.json"),
      `${JSON.stringify({ name: "@ekklesia/contracts", version: "0.2.11" })}\n`,
    );
    await writeFile(path.join(source, "index.js"), "// other bytes\n");
    await execFileAsync("npm", ["pack", "--pack-destination", home], { cwd: source });
    const tarball = (await readdir(home)).find((file) => file.endsWith(".tgz")) as string;
    const url = new URL(registryUrl);
    await writeFile(
      path.join(home, "npmrc"),
      `registry=${registryUrl}\n//${url.host}${url.pathname}:_authToken=\${${PUBLISH_TOKEN_VARIABLE}}\n`,
    );
    await execFileAsync(
      "npm",
      [
        "publish",
        path.join(home, tarball),
        "--tag",
        "manual",
        "--access",
        "public",
        "--ignore-scripts",
      ],
      {
        cwd: home,
        env: {
          HOME: home,
          PATH: process.env.PATH ?? "",
          [PUBLISH_TOKEN_VARIABLE]: publishToken,
          npm_config_globalconfig: path.join(home, "none"),
          npm_config_userconfig: path.join(home, "npmrc"),
        },
      },
    );

    const before = await snapshot();
    const outcome = await phase("plan", releaseToken, "0.2.11");
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(
      /@ekklesia\/contracts already has version 0\.2\.11 on the registry/u,
    );
    expect(outcome.stderr).toMatch(/never overwritten/u);
    expect(await snapshot()).toEqual(before);
  });
});

describe("release 0.3.0: a minor line a reviewed pull request started on main (ADR 0082)", () => {
  let state: ReleaseState;

  it("is refused while main still carries the old version: that line needs its reviewed change", async () => {
    await newRun();
    const outcome = await phase("plan", releaseToken, "0.3.0");
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(/not in the 0\.2 line that main is developed in/u);
  });

  it("lands that change on main (the disposable server lets the test play the reviewers)", async () => {
    const protection = await api<{ status_check_contexts: string[] }>(
      "GET",
      "/branch_protections/main",
    );
    expect(protection?.status_check_contexts).toHaveLength(12);
    await api("DELETE", "/branch_protections/main");
    const scratchClone = await mkdtemp(path.join(work, "reviewed-"));
    scratch.push(scratchClone);
    await run("git", ["clone", "--quiet", adminRemote, scratchClone], { cwd: work });
    // The line moves; no release version is ever written to main.
    await applyVersionBump(scratchClone, "0.3.0-development");
    await run("git", ["add", "--all"], { cwd: scratchClone });
    await run(
      "git",
      [
        "-c",
        "user.name=Reviewer",
        "-c",
        "user.email=reviewer@example.invalid",
        "commit",
        "--quiet",
        "-m",
        "Merge pull request 'Start the 0.3 line' (#4) from prepare into main",
      ],
      { cwd: scratchClone },
    );
    const pushed = await run("git", ["push", "--quiet", "origin", "HEAD:refs/heads/main"], {
      cwd: scratchClone,
    });
    expect(pushed.code, pushed.stderr).toBe(0);
    currentMain = (await run("git", ["rev-parse", "HEAD"], { cwd: scratchClone })).stdout.trim();
    await api("POST", "/branch_protections", {
      apply_to_admins: true,
      branch_name: "main",
      enable_push: false,
      enable_status_check: true,
      required_approvals: 1,
      rule_name: "main",
      status_check_contexts: protection?.status_check_contexts,
    });
    for (const context of (protection?.status_check_contexts ?? []).map((entry) =>
      entry.replace("(pull_request)", "(push)"),
    )) {
      await api("POST", `/statuses/${currentMain}`, { context, state: "success" });
    }
    await run("git", ["fetch", "--quiet", "origin", "main"], { cwd: checkout });
    await run("git", ["reset", "--quiet", "--hard", currentMain], { cwd: checkout });
  });

  it("releases 0.3.0 by the version edit on that commit, and main still states 0.3.0-development", async () => {
    const outcome = await prepare("0.3.0");
    expect(outcome.code, outcome.stderr).toBe(0);
    state = await readState();
    expect(state.source).toBe("edit");
    expect(state.commit).not.toBe(currentMain);
    const parent = await run("git", ["rev-parse", `${state.commit}^`], { cwd: checkout });
    expect(parent.stdout.trim()).toBe(currentMain);
    expect((await phase("record", releaseToken, "0.3.0")).code).toBe(0);
    const record = await publishTrain(publishToken);
    await writeFile(
      path.join(prepared(), "publication-record.json"),
      `${JSON.stringify(record, null, 2)}\n`,
    );
    const done = await finalize(releaseToken, "0.3.0");
    expect(done.code, done.stderr).toBe(0);
    const refs = await remoteRefs();
    expect(refs["refs/tags/v0.3.0"]).toBe(state.commit);
    expect(refs["refs/heads/release/v0.3.0"]).toBe(state.commit);
    // Nothing follows the release: main is exactly where it was, still stating its line.
    expect(refs["refs/heads/main"]).toBe(currentMain);
    const mainManifest = await run("git", ["show", `${currentMain}:package.json`], {
      cwd: checkout,
    });
    expect(mainManifest.stdout).toContain('"version": "0.3.0-development"');
    expect(await releasesFor("v0.3.0")).toHaveLength(1);
    expect((await packument("@ekklesia/module-sdk"))?.["dist-tags"].latest).toBe("0.3.0");
    const tagged = await run("git", ["show", `${state.commit}:packages/module-sdk/package.json`], {
      cwd: checkout,
    });
    expect(tagged.stdout).toContain('"version": "0.3.0"');
  });

  it("then releases the next patch, 0.3.1, from the same unchanged main", async () => {
    await newRun();
    const plan = await phase("plan", releaseToken, "0.3.1");
    expect(plan.code, plan.stderr).toBe(0);
    expect((await phase("plan", releaseToken, "0.3.2")).stderr).toMatch(
      /next release of the 0\.3 line is 0\.3\.1/u,
    );
  });
});

describe("after every release above", () => {
  it("no release moved main, no tag ever moved, and v0.2.7 is exactly as it was", async () => {
    const refs = await remoteRefs();
    // Main moved once, by the reviewed change the test played; no release wrote to it.
    expect(refs["refs/heads/main"]).toBe(currentMain);
    const history = await run("git", ["log", "--format=%an", `${seededMain}..${currentMain}`], {
      cwd: checkout,
    });
    expect(history.stdout.trim().split("\n")).toEqual(["Reviewer"]);
    for (const tag of ["v0.2.8", "v0.2.9", "v0.2.10", "v0.3.0"]) {
      expect(refs[`refs/tags/${tag}`], tag).toBe(refs[`refs/heads/release/${tag}`]);
    }
    for (const tag of ["v0.2.8", "v0.2.9", "v0.2.10", "v0.3.0"]) {
      expect(refs[`refs/tags/${tag}`], tag).not.toBe(seededMain);
      expect(refs[`refs/tags/${tag}`], tag).not.toBe(currentMain);
    }
    // Releases leave nothing to follow up: no pull request was ever opened, and main's files still
    // state its development line.
    expect((await api<unknown[]>("GET", "/pulls?state=all&limit=50")) ?? []).toEqual([]);
    const mainManifest = await run("git", ["show", `${currentMain}:package.json`], {
      cwd: checkout,
    });
    expect(mainManifest.stdout).toContain('"version": "0.3.0-development"');
    const seededTags = await run("git", ["rev-parse", "v0.2.7^{commit}"], { cwd: checkout });
    expect(refs["refs/tags/v0.2.7"]).toBe(seededTags.stdout.trim());
  });
});
