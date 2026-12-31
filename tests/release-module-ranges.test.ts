import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeGitHub, type Origins } from "../scripts/lib/fake-github/server.ts";
import type { GitHubEnvironment, ReleaseObject } from "../scripts/release-github.ts";
import {
  FIRST_PARTY_MODULE_RELEASES_FILE,
  FIRST_PARTY_MODULES_FILE,
  firstPartyModuleRangeVerdict,
  firstPartyModulesFromFile,
  type ModuleRangeContracts,
  type ModuleReleaseRecord,
  type ModuleReleaseVerifier,
  moduleReleaseRecordsFromFile,
  type UnreleasedModule,
} from "../scripts/release-module-ranges.ts";
import { repositoryRoot, runGit } from "./release-test-support.ts";

/**
 * The module-ranges gate (#153, ADR 0108 §12 and §19 requirement 2): a platform release is refused
 * when a first-party module's latest release excludes it, and nothing overrides that. A GitHub release of a module counts only once its release authorization is verified; a
 * module whose latest release is in the archive is described by a reviewed record. Against an
 * in-process fake GitHub; never the real one.
 */

// The built @ekklesia/contracts, loaded exactly as `node scripts/release.ts module-ranges` loads it in
// the release workflow (turbo.json builds it before these tests run).
let contracts: ModuleRangeContracts;
let github: FakeGitHub;
let origins: Origins;
let admin: string;
let environment: GitHubEnvironment;
let scratch: string;
/** Signage as the installers' verifier pins it: the fake server's own IDs. */
let signers: Record<string, { repositoryId: string; ownerId: string }>;

const SIGNAGE = "Zayin/Signage";
const RANGE_0_3_0 = { moduleSdk: ">=0.2.6 <0.3.0", platform: ">=0.2.10 <0.3.0" };

const record = (overrides: Partial<ModuleReleaseRecord> = {}): ModuleReleaseRecord => ({
  compatibility: RANGE_0_3_0,
  manifestSha256: "c".repeat(64),
  module: "signage",
  repository: SIGNAGE,
  verifiedFrom: "the archived v0.3.0 tag and its release tarball",
  verifiedOn: "2026-12-04",
  version: "0.3.0",
  ...overrides,
});

async function signageManifest(version: string, platform: string): Promise<unknown> {
  const manifest = JSON.parse(
    await readFile(
      path.join(
        repositoryRoot,
        "packages/contracts/tests/fixtures/released-v9-signage-0.2.0.module.json",
      ),
      "utf8",
    ),
  ) as Record<string, unknown>;
  return { ...manifest, compatibility: { moduleSdk: platform, platform }, version };
}

/** A verifier that trusts exactly the releases a test names, with the manifest it gives. */
function verifierOf(verified: Record<string, unknown>): ModuleReleaseVerifier {
  return async (_repository, release: ReleaseObject) => {
    const manifest = verified[release.tag_name];
    if (manifest === undefined)
      return { reason: "its attestation did not verify", verified: false };
    const bytes = `${JSON.stringify(manifest)}\n`;
    return {
      manifest,
      manifestSha256: createHash("sha256").update(bytes).digest("hex"),
      verified: true,
    };
  };
}
const sha256Of = (manifest: unknown) =>
  createHash("sha256")
    .update(`${JSON.stringify(manifest)}\n`)
    .digest("hex");

/** Signers as the verifier reads them; the gate looks at the IDs alone. */
const trusted = (ids: Record<string, object>) =>
  Object.fromEntries(
    Object.entries(ids).map(([name, id]) => [name, { checks: ["x"], packages: [], ...id }]),
  );

/** A call to Signage's repository as its administrator. */
const administer = (method: string, route: string, body?: unknown) =>
  fetch(`${origins.api}/repos/${SIGNAGE}${route}`, {
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" },
    method,
  });

/** Creates refs at Signage's `main`, as a release leaves them. */
async function leave(...refs: string[]) {
  const main = (await (await administer("GET", "/git/ref/heads/main")).json()) as {
    object: { sha: string };
  };
  for (const ref of refs) {
    const response = await administer("POST", "/git/refs", { ref, sha: main.object.sha });
    expect(response.status, ref).toBe(201);
  }
}

async function release(tag: string, options: { draft?: boolean; prerelease?: boolean } = {}) {
  const response = await fetch(`${origins.api}/repos/${SIGNAGE}/releases`, {
    body: JSON.stringify({
      draft: options.draft ?? false,
      prerelease: options.prerelease ?? false,
      tag_name: tag,
    }),
    headers: { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" },
    method: "POST",
  });
  expect(response.status).toBe(201);
}

const verdict = (
  version: string,
  options: {
    records?: ModuleReleaseRecord[];
    tested?: { repository: string; version: string }[];
    unreleased?: UnreleasedModule[];
    verify?: ModuleReleaseVerifier;
    environment?: GitHubEnvironment;
    signers?: Record<string, object>;
  } = {},
) =>
  firstPartyModuleRangeVerdict(options.environment ?? environment, version, [SIGNAGE], contracts, {
    records: options.records ?? [record()],
    signers: trusted(options.signers ?? signers),
    ...(options.tested === undefined ? {} : { tested: options.tested }),
    unreleased: options.unreleased ?? [],
    ...(options.verify === undefined ? {} : { verify: options.verify }),
  });

beforeAll(async () => {
  contracts = (await import(
    pathToFileURL(path.join(repositoryRoot, "packages/contracts/dist/index.js")).href
  )) as ModuleRangeContracts;
  scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-module-ranges-"));
});
afterAll(async () => {
  await rm(scratch, { force: true, recursive: true });
});
beforeEach(async () => {
  github = new FakeGitHub();
  origins = await github.start();
  admin = github.addUser("org-owner", { orgAdmin: true }).token;
  github.createRepository({ name: "Ekklesia", owner: "Zayin" });
  const signage = github.createRepository({
    name: "Signage",
    owner: "Zayin",
    visibility: "public",
  });
  signers = {
    [SIGNAGE]: { ownerId: String(signage.ownerId), repositoryId: String(signage.id) },
  };
  // A commit for Signage's releases to tag.
  const seed = await mkdtemp(path.join(scratch, "signage-"));
  await runGit(seed, ["init", "--quiet", "--initial-branch=main"]);
  await writeFile(path.join(seed, "README.md"), "Signage\n");
  await runGit(seed, ["add", "--all"]);
  await runGit(seed, ["commit", "--quiet", "-m", "Initial import"]);
  const host = origins.web.replace(/^http:\/\//u, "");
  await runGit(seed, [
    "push",
    "--quiet",
    `http://x-access-token:${admin}@${host}/${SIGNAGE}.git`,
    "main",
  ]);
  environment = {
    apiUrl: origins.api,
    fetch,
    repository: "Zayin/Ekklesia",
    serverUrl: origins.web,
    token: "ghs_this-repository-only-never-sent-elsewhere",
    uploadsUrl: origins.uploads,
    downloadOrigins: [origins.objects],
  };
});
afterEach(async () => {
  await github.stop();
});

describe("the files the gate reads", () => {
  it("lists each module, one Owner/Repository a line, comments ignored", async () => {
    const text = await readFile(path.join(repositoryRoot, FIRST_PARTY_MODULES_FILE), "utf8");
    expect(firstPartyModulesFromFile(text)).toEqual([
      "ZayinSoftware/Signage",
      "ZayinSoftware/Announcements",
      "ZayinSoftware/Calendar",
      "ZayinSoftware/People",
      "ZayinSoftware/Roster",
    ]);
    expect(firstPartyModulesFromFile("# x\nZayin/Signage # first\nnot a repo\n\n")).toEqual([
      "Zayin/Signage",
    ]);
  });

  it("holds the reviewed record of Signage 0.3.0, its manifest's digest and range (D12)", async () => {
    const text = await readFile(
      path.join(repositoryRoot, FIRST_PARTY_MODULE_RELEASES_FILE),
      "utf8",
    );
    const { records, problems } = moduleReleaseRecordsFromFile(text);
    expect(problems).toEqual([]);
    expect(records).toEqual([
      expect.objectContaining({
        compatibility: RANGE_0_3_0,
        manifestSha256: "c28f87a11fee34dfc2588a0b7d7b73d660bbc9fe2fe15799fa6fa9ebf47c89b5",
        module: "signage",
        repository: "ZayinSoftware/Signage",
        version: "0.3.0",
      }),
    ]);
    // It names where it was checked in words, never a private address.
    expect(text).not.toMatch(/https?:\/\//u);
  });

  it("refuses a record file it cannot use, and two records of one version even when they agree", () => {
    const file = (releases: unknown) => JSON.stringify({ firstPartyModuleReleases: 1, releases });
    expect(moduleReleaseRecordsFromFile("{").problems).toEqual([
      `${FIRST_PARTY_MODULE_RELEASES_FILE} is not JSON.`,
    ]);
    expect(moduleReleaseRecordsFromFile(JSON.stringify({ releases: [] })).problems[0]).toMatch(
      /not a record file this release reads/u,
    );
    for (const broken of [
      { ...record(), manifestSha256: "short" },
      { ...record(), version: "v0.3.0" },
      { ...record(), verifiedFrom: " " },
      { ...record(), verifiedOn: "4 December" },
      { ...record(), compatibility: {} },
      { ...record(), repository: "not a repository" },
    ]) {
      expect(moduleReleaseRecordsFromFile(file([broken])).problems).toEqual([
        `${FIRST_PARTY_MODULE_RELEASES_FILE} entry 1 is incomplete or malformed.`,
      ]);
    }
    const twice = moduleReleaseRecordsFromFile(file([record(), record()]));
    expect(twice.records).toHaveLength(1);
    expect(twice.problems[0]).toMatch(/records Zayin\/Signage 0\.3\.0 twice/u);
  });
});

describe("a release against Signage's archived 0.3.0 (>=0.2.10 <0.3.0)", () => {
  it("allows 0.2.11, saying it decided from the reviewed record", async () => {
    const result = await verdict("0.2.11");
    expect(result.problems).toEqual([]);
    expect(result.basis).toEqual([
      `signage 0.3.0: ${SIGNAGE} 0.3.0, an archived release (reviewed record, ${FIRST_PARTY_MODULE_RELEASES_FILE}), platform >=0.2.10 <0.3.0`,
    ]);
  });

  it("refuses 0.3.0, naming the module, its release, its range, and the way forward", async () => {
    const result = await verdict("0.3.0");
    expect(result.problems).toEqual([
      `signage 0.3.0 (${SIGNAGE} 0.3.0, an archived release (reviewed record, ${FIRST_PARTY_MODULE_RELEASES_FILE})) declares platform >=0.2.10 <0.3.0, which excludes 0.3.0: an installation running it would not start on this release. Release a version of it that supports 0.3.0 first.`,
    ]);
    expect(Object.keys(result).sort()).toEqual(["basis", "problems"]);
  });

  it("takes no override: the gate has no parameter for one, and a refusal is final", () => {
    // modules, contracts and options are all it reads, beside the environment and the version.
    expect(firstPartyModuleRangeVerdict.length).toBe(4);
  });

  it("says, without refusing, that Core's checks ran another release of the module (ADR 0175)", async () => {
    const said = async (tested: { repository: string; version: string }[]) => {
      const result = await verdict("0.2.11", { tested });
      expect(result.problems).toEqual([]);
      return result.basis.slice(1);
    };
    expect(await said([{ repository: SIGNAGE, version: "0.3.0" }])).toEqual([]);
    expect(await said([{ repository: SIGNAGE, version: "0.2.0" }])).toEqual([
      "signage 0.3.0: not the release Core's checks ran (0.2.0). Name it in .github/released-modules.json.",
    ]);
    expect(await said([])).toEqual([
      "signage 0.3.0: not the release Core's checks ran (none). Name it in .github/released-modules.json.",
    ]);
  });

  it("ignores GitHub releases below the record, verified or not", async () => {
    await release("v0.2.0");
    const result = await verdict("0.2.11");
    expect(result.problems).toEqual([]);
    expect(result.basis[0]).toContain("reviewed record");
  });
});

describe("nothing overrides the gate, in the command the release workflow runs", () => {
  async function gate(version: string, variables: Record<string, string> = {}) {
    // A checkout that lists only the fake's Signage, with its reviewed record, and the built
    // contracts the workflow builds before this step.
    const workdir = await mkdtemp(path.join(scratch, "checkout-"));
    await mkdir(path.join(workdir, ".github"));
    await mkdir(path.join(workdir, "packages"));
    await writeFile(path.join(workdir, ".github/first-party-modules.txt"), `${SIGNAGE}\n`);
    await writeFile(
      path.join(workdir, ".github/first-party-module-releases.json"),
      `${JSON.stringify({ firstPartyModuleReleases: 1, releases: [record()] }, null, 2)}\n`,
    );
    await symlink(
      path.join(repositoryRoot, "packages/contracts"),
      path.join(workdir, "packages/contracts"),
    );
    return promisify(execFile)(
      process.execPath,
      [path.join(repositoryRoot, "scripts/release.ts"), "module-ranges"],
      {
        cwd: workdir,
        env: {
          EKKLESIA_PACKAGES_REGISTRY: "http://127.0.0.1:9/",
          GITHUB_API_URL: origins.api,
          GITHUB_REPOSITORY: "Zayin/Ekklesia",
          GITHUB_SERVER_URL: origins.web,
          PATH: process.env.PATH ?? "",
          RELEASE_UPLOADS_URL: origins.uploads,
          RELEASE_VERSION: version,
          ...variables,
        },
      },
    ).then(
      ({ stdout }) => ({ code: 0, output: stdout }),
      (error: { code?: number; stdout?: string; stderr?: string }) => ({
        code: error.code ?? 1,
        output: `${error.stdout ?? ""}${error.stderr ?? ""}`,
      }),
    );
  }

  it("passes a version the module admits", async () => {
    const result = await gate("0.2.11");
    expect(result).toEqual({
      code: 0,
      output: expect.stringContaining("Every first-party module admits 0.2.11"),
    });
  });

  it("refuses a version the module excludes, whatever the run's variables name", async () => {
    for (const variables of [
      {},
      { RELEASE_ALLOW_INCOMPATIBLE_MODULES: SIGNAGE },
      { ALLOW_INCOMPATIBLE_MODULES: SIGNAGE, INPUT_ALLOW_INCOMPATIBLE_MODULES: SIGNAGE },
    ]) {
      const result = await gate("0.3.0", variables);
      expect(result.code).toBe(1);
      expect(result.output).toContain("Release a version of it that supports 0.3.0 first.");
      expect(result.output).not.toMatch(/anyway|allowed by a maintainer|warning/u);
    }
  });

  it("refuses an unverified GitHub release of the module, whatever the run's variables name", async () => {
    await release("v0.3.1");
    const result = await gate("0.2.11", { RELEASE_ALLOW_INCOMPATIBLE_MODULES: SIGNAGE });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `${SIGNAGE} v0.3.1 is a GitHub release whose release authorization is not verified`,
    );
    // The command verifies with the pinned verifier, which holds no identity for the fake's
    // repository; it never falls back to verifying nothing.
    expect(result.output).toContain(
      `(${SIGNAGE} is not a repository whose release authorization this release can verify)`,
    );
  });
});

describe("a GitHub release of a module counts only once it is verified", () => {
  it("stops the gate at an unverified release at or above the record: neither trusted nor skipped", async () => {
    await release("v0.3.1");
    const result = await verdict("0.2.11");
    expect(result.problems).toEqual([
      expect.stringContaining(
        `${SIGNAGE} v0.3.1 is a GitHub release whose release authorization is not verified (no verifier for module release authorizations is configured yet), so its compatibility is not trusted.`,
      ),
    ]);
    expect(result.basis).toEqual([]);
  });

  it("does not let a verifier's failure pass", async () => {
    await release("v0.3.1");
    const result = await verdict("0.2.11", {
      verify: async () => {
        throw new Error("network down: /home/someone/.sigstore");
      },
    });
    expect(result.problems[0]).toContain("is not verified (verification failed)");
    expect(result.problems[0]).not.toContain("/home/someone");
  });

  it("decides from a verified release above the record: Signage 0.3.1 admits 0.3.0", async () => {
    await release("v0.3.1");
    const manifest = await signageManifest("0.3.1", ">=0.2.10 <0.4.0");
    const result = await verdict("0.3.0", { verify: verifierOf({ "v0.3.1": manifest }) });
    expect(result).toEqual({
      basis: [`signage 0.3.1: ${SIGNAGE} v0.3.1, verified, platform >=0.2.10 <0.4.0`],
      problems: [],
    });
  });

  it("takes the highest version, not the most recently published one, and never a draft", async () => {
    await release("v0.3.2");
    await release("v0.3.1");
    await release("v0.4.0", { draft: true });
    const verify = verifierOf({
      "v0.3.1": await signageManifest("0.3.1", ">=0.2.10 <0.3.0"),
      "v0.3.2": await signageManifest("0.3.2", ">=0.2.10 <0.4.0"),
      "v0.4.0": await signageManifest("0.4.0", ">=0.4.0 <0.5.0"),
    });
    const result = await verdict("0.3.0", { verify });
    expect(result.problems).toEqual([]);
    expect(result.basis[0]).toContain("v0.3.2, verified");
  });

  it("refuses a verified release whose manifest disagrees with the record of the same version", async () => {
    await release("v0.3.0");
    const manifest = await signageManifest("0.3.0", ">=0.2.0 <1.0.0");
    const result = await verdict("0.3.0", { verify: verifierOf({ "v0.3.0": manifest }) });
    expect(result.problems[0]).toContain(
      `${SIGNAGE} 0.3.0 has a reviewed record and a verified release that disagree. Conflicting records are refused.`,
    );
  });

  it("accepts a verified release that is exactly the recorded one", async () => {
    await release("v0.3.0");
    const manifest = await signageManifest("0.3.0", RANGE_0_3_0.platform);
    const result = await verdict("0.2.11", {
      records: [record({ manifestSha256: sha256Of(manifest) })],
      verify: verifierOf({ "v0.3.0": manifest }),
    });
    expect(result.problems).toEqual([]);
    expect(result.basis[0]).toContain("v0.3.0, verified");
  });

  it("refuses a verified manifest that is not one this release reads, or states another version", async () => {
    await release("v0.3.1");
    let result = await verdict("0.2.11", {
      verify: verifierOf({ "v0.3.1": { id: "signage", manifestVersion: 99 } }),
    });
    expect(result.problems[0]).toContain("verified manifest is not one this release reads.");
    result = await verdict("0.2.11", {
      verify: verifierOf({ "v0.3.1": await signageManifest("0.3.9", RANGE_0_3_0.platform) }),
    });
    expect(result.problems[0]).toContain("verified manifest states another version.");
  });
});

describe("it fails closed", () => {
  it("refuses when the module's releases cannot be listed, record or not", async () => {
    github.addFault({
      fault: { kind: "status", status: 500 },
      path: `/repos/${SIGNAGE}/releases`,
      role: "api",
    });
    const result = await verdict("0.2.11");
    expect(result.problems).toEqual([
      expect.stringContaining(`${SIGNAGE}'s releases could not be listed.`),
    ]);
  });

  it("refuses a newly found module whose only releases are on GitHub and unverified", async () => {
    await release("v0.1.0");
    await release("v0.1.1-beta.1", { prerelease: true });
    const result = await verdict("0.2.11", { records: [] });
    expect(result.problems).toEqual([
      expect.stringContaining(
        `${SIGNAGE} v0.1.0 is a GitHub release whose release authorization is not verified`,
      ),
    ]);
    expect(result.basis).toEqual([]);
  });

  describe("a module that has made no release yet (ADR 0141)", () => {
    const unreleased = [{ module: "signage", repository: SIGNAGE }];

    it("passes while GitHub lists none, and says why", async () => {
      const result = await verdict("0.2.11", { records: [], unreleased });
      expect(result.problems).toEqual([]);
      expect(result.basis).toEqual([
        `signage: ${SIGNAGE} has made no release yet (reviewed record, ${FIRST_PARTY_MODULE_RELEASES_FILE})`,
      ]);
    });

    it("counts for nothing from its first release on: that release is verified and read", async () => {
      await release("v0.1.0", { prerelease: true });
      const unverified = await verdict("0.2.11", { records: [], unreleased });
      expect(unverified.problems).toEqual([
        expect.stringContaining("whose release authorization is not verified"),
      ]);
      const excluded = await verdict("0.2.11", {
        records: [],
        unreleased,
        verify: verifierOf({ "v0.1.0": await signageManifest("0.1.0", ">=0.2.12 <0.3.0") }),
      });
      expect(excluded.problems).toEqual([expect.stringContaining("which excludes 0.2.11")]);
    });

    it("is refused when any release is published, even under a tag the gate does not read", async () => {
      await release("nightly");
      const result = await verdict("0.2.11", { records: [], unreleased });
      expect(result.problems).toEqual([
        expect.stringContaining(`${SIGNAGE} has no release this gate can read.`),
      ]);
    });

    it("is refused once a release was published, even after it disappears from the list", async () => {
      await release("v0.1.0");
      const [published] = (await (await administer("GET", "/releases")).json()) as { id: number }[];
      expect((await administer("DELETE", `/releases/${published?.id}`)).status).toBe(204);
      expect(await (await administer("GET", "/releases")).json()).toEqual([]);
      const result = await verdict("0.2.11", { records: [], unreleased });
      expect(result.basis).toEqual([]);
      expect(result.problems).toEqual([
        expect.stringContaining(`${SIGNAGE} began a release of 0.1.0 (refs/tags/v0.1.0)`),
      ]);
    });

    it("is refused while a release was begun or authorized, whichever ref is left of it", async () => {
      for (const [ref, reason] of [
        ["refs/tags/v0.1.0", "began a release of 0.1.0"],
        ["refs/heads/release/v0.1.0", "began a release of 0.1.0"],
        ["refs/heads/release-authorization/v0.1.0", "authorized a release of 0.1.0"],
      ] as const) {
        await leave(ref);
        const result = await verdict("0.2.11", { records: [], unreleased });
        expect(result.problems, ref).toEqual([expect.stringContaining(`${reason} (${ref})`)]);
        const removed = await administer("DELETE", `/git/refs/${ref.slice("refs/".length)}`);
        expect(removed.status).toBe(204);
      }
      // Refs that are not a release's own say nothing.
      await leave("refs/heads/release-notes", "refs/tags/nightly");
      expect((await verdict("0.2.11", { records: [], unreleased })).problems).toEqual([]);
    });

    it("passes a release given up before it was authorized when the statement names it", async () => {
      await leave("refs/tags/v0.1.0", "refs/heads/release/v0.1.0");
      const abandoned = [{ abandoned: ["0.1.0"], module: "signage", repository: SIGNAGE }];
      expect((await verdict("0.2.11", { records: [], unreleased: abandoned })).problems).toEqual(
        [],
      );
      // It speaks for that version alone, and never for one that was authorized.
      await leave("refs/tags/v0.1.1");
      const another = await verdict("0.2.11", { records: [], unreleased: abandoned });
      expect(another.problems).toEqual([expect.stringContaining("began a release of 0.1.1")]);
      await leave("refs/heads/release-authorization/v0.1.0");
      const both = [{ ...unreleased[0], abandoned: ["0.1.0", "0.1.1"] }] as UnreleasedModule[];
      const authorized = await verdict("0.2.11", { records: [], unreleased: both });
      expect(authorized.problems).toEqual([
        expect.stringContaining("authorized a release of 0.1.0"),
      ]);
    });

    it("is refused unless the repository is the one installers trust, by its IDs", async () => {
      const own = signers[SIGNAGE] as { repositoryId: string; ownerId: string };
      for (const [other, reason] of [
        [{ [SIGNAGE]: { ...own, repositoryId: "1" } }, "is not the repository whose releases"],
        [{ [SIGNAGE]: { ...own, ownerId: "1" } }, "is not the repository whose releases"],
        [{ "Zayin/Calendar": own }, "ever made a release could not be checked"],
      ] as const) {
        const result = await verdict("0.2.11", { records: [], signers: other, unreleased });
        expect(result.basis).toEqual([]);
        expect(result.problems).toEqual([expect.stringContaining(reason)]);
      }
    });

    it("is refused when the repository answers under another name: it was renamed", async () => {
      const renamed: typeof fetch = async (input, init) => {
        const response = await fetch(input, init);
        if (!String(input).endsWith(`/repos/${SIGNAGE}`)) return response;
        const found = (await response.json()) as object;
        return Response.json({ ...found, full_name: "Zayin/Screens" });
      };
      const result = await verdict("0.2.11", {
        environment: { ...environment, fetch: renamed },
        records: [],
        unreleased,
      });
      expect(result.problems).toEqual([
        expect.stringContaining("is not the repository whose releases"),
      ]);
    });

    it("is refused when its identity or its refs cannot be read, or name nothing", async () => {
      const answers: [string, () => Response][] = [
        [`/repos/${SIGNAGE}`, () => new Response("{}", { status: 404 })],
        ["/git/matching-refs/tags/v", () => new Response("{}", { status: 404 })],
        ["/git/matching-refs/heads/release", () => new Response("{}", { status: 404 })],
        ["/git/matching-refs/heads/release", () => Response.json([{}])],
      ];
      for (const [route, answer] of answers) {
        const broken: typeof fetch = async (input, init) =>
          new URL(String(input)).pathname.endsWith(route) ? answer() : fetch(input, init);
        const result = await verdict("0.2.11", {
          environment: { ...environment, fetch: broken },
          records: [],
          unreleased,
        });
        expect(result.basis, route).toEqual([]);
        expect(result.problems, route).toEqual([
          expect.stringContaining(`Whether ${SIGNAGE} ever made a release could not be checked.`),
        ]);
      }
    });

    it("is refused when its releases cannot be listed", async () => {
      const result = await verdict("0.2.11", {
        environment: { ...environment, apiUrl: "http://127.0.0.1:9" },
        records: [],
        unreleased,
      });
      expect(result.problems).toEqual([
        expect.stringContaining(`${SIGNAGE}'s releases could not be listed.`),
      ]);
    });

    it("speaks only for the module it names", async () => {
      const result = await verdict("0.2.11", {
        records: [],
        unreleased: [{ module: "calendar", repository: "Zayin/Calendar" }],
      });
      expect(result.problems).toEqual([
        expect.stringContaining(`${SIGNAGE} has no release this gate can read.`),
      ]);
    });

    it("is read from the reviewed file, and refused when malformed or contradicted", async () => {
      const text = await readFile(
        path.join(repositoryRoot, FIRST_PARTY_MODULE_RELEASES_FILE),
        "utf8",
      );
      expect(moduleReleaseRecordsFromFile(text)).toMatchObject({
        problems: [],
        unreleased: [
          { module: "announcements", repository: "ZayinSoftware/Announcements" },
          { module: "people", repository: "ZayinSoftware/People" },
          { module: "roster", repository: "ZayinSoftware/Roster" },
        ],
      });
      const file = (entries: unknown, releases: unknown[] = []) =>
        moduleReleaseRecordsFromFile(
          JSON.stringify({ firstPartyModuleReleases: 1, releases, unreleased: entries }),
        );
      expect(file("all").problems).toEqual([expect.stringContaining("not a record file")]);
      for (const entry of [
        null,
        {},
        { module: "", repository: SIGNAGE },
        { module: "signage" },
        { ...unreleased[0], abandoned: "0.1.0" },
        { ...unreleased[0], abandoned: ["v0.1.0"] },
        { ...unreleased[0], abandoned: ["0.1.0", "0.1.0"] },
      ]) {
        expect(file([entry])).toMatchObject({
          problems: [expect.stringContaining("unreleased entry 1 is incomplete or malformed")],
          unreleased: [],
        });
      }
      const abandoned = [{ ...unreleased[0], abandoned: ["0.1.0"] }];
      expect(file(abandoned)).toMatchObject({ problems: [], unreleased: abandoned });
      expect(file(unreleased, [record()]).problems).toEqual([
        expect.stringContaining("Conflicting records are refused"),
      ]);
      expect(file([...unreleased, ...unreleased]).problems).toEqual([
        expect.stringContaining("Conflicting records are refused"),
      ]);
    });
  });

  it("refuses a module with neither a record nor a release", async () => {
    const result = await verdict("0.2.11", { records: [] });
    expect(result.problems[0]).toContain(`${SIGNAGE} has no release this gate can read.`);
  });

  it("reads the module anonymously: this repository's token is never sent there", async () => {
    let authorized = false;
    const spying: typeof fetch = async (input, init) => {
      if (new Headers(init?.headers).has("authorization")) authorized = true;
      return await fetch(input, init);
    };
    await release("v0.3.1");
    await verdict("0.2.11", { environment: { ...environment, fetch: spying } });
    expect(authorized).toBe(false);
  });
});
