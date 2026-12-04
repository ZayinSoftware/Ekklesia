import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  FIRST_PARTY_MODULES_FILE,
  firstPartyModuleRangeVerdict,
  firstPartyModulesFromFile,
  type ModuleRangeContracts,
  type ReleaseEnvironment,
} from "../scripts/release.ts";
import { type FakeServer, repositoryRoot, startFakeServer } from "./release-test-support.ts";

/**
 * The release-tooling half of the module compatibility gate (Stage 2 implementation plan, task 2;
 * #153): a platform release is refused when a first-party module's latest published release excludes
 * it, unless a maintainer explicitly allows that module. Against a stand-in server; never the real one.
 */

// The built @ekklesia/contracts, loaded exactly as `node scripts/release.ts module-ranges` loads it in
// the release workflow (turbo.json builds it before these tests run).
let contracts: ModuleRangeContracts;
let server: FakeServer;
let environment: ReleaseEnvironment;

const releases = "/api/v1/repos/Zayin/Signage/releases";
const raw = "/api/v1/repos/Zayin/Signage/raw/ekklesia.module.json";

async function signageManifest(platform?: string): Promise<string> {
  const manifest = JSON.parse(
    await readFile(
      path.join(
        repositoryRoot,
        "packages/contracts/tests/fixtures/released-v9-signage-0.2.0.module.json",
      ),
      "utf8",
    ),
  ) as Record<string, unknown>;
  return JSON.stringify(
    platform === undefined
      ? manifest
      : { ...manifest, compatibility: { moduleSdk: platform, platform } },
  );
}

function publish(tags: { tag: string; publishedAt: string; draft?: boolean }[]) {
  server.state.files[releases] = JSON.stringify(
    tags.map(({ tag, publishedAt, draft }) => ({
      draft: draft ?? false,
      published_at: publishedAt,
      tag_name: tag,
    })),
  );
}

beforeAll(async () => {
  contracts = (await import(
    pathToFileURL(path.join(repositoryRoot, "packages/contracts/dist/index.js")).href
  )) as ModuleRangeContracts;
  server = await startFakeServer();
  environment = {
    fetch,
    registry: `${server.url}/registry/`,
    repository: "Zayin/Ekklesia",
    serverUrl: server.url,
    token: "test-token-never-printed",
    workdir: repositoryRoot,
  };
});
afterAll(async () => {
  await server.close();
});
beforeEach(async () => {
  server.state.files = {};
  server.state.failPaths = {};
  server.state.requests.length = 0;
  publish([{ publishedAt: "2026-10-20T02:38:51Z", tag: "v0.2.0" }]);
  server.state.files[raw] = await signageManifest();
});

describe("the first-party modules file", () => {
  it("lists Signage, one Owner/Repository a line, comments ignored", async () => {
    const text = await readFile(path.join(repositoryRoot, FIRST_PARTY_MODULES_FILE), "utf8");
    expect(firstPartyModulesFromFile(text)).toEqual(["ZayinSoftware/Signage"]);
    expect(firstPartyModulesFromFile("# x\nZayin/Signage # first\nnot a repo\n\n")).toEqual([
      "Zayin/Signage",
    ]);
  });
});

describe("a release against the released Signage 0.2.0 (^0.2.6)", () => {
  it("allows 0.2.10", async () => {
    const verdict = await firstPartyModuleRangeVerdict(
      environment,
      "0.2.10",
      ["Zayin/Signage"],
      [],
      contracts,
    );
    expect(verdict).toEqual({ overridden: [], problems: [] });
  });

  it("refuses 0.3.0, naming the module, its release, its range, and both ways forward", async () => {
    const verdict = await firstPartyModuleRangeVerdict(
      environment,
      "0.3.0",
      ["Zayin/Signage"],
      [],
      contracts,
    );
    expect(verdict.overridden).toEqual([]);
    expect(verdict.problems).toEqual([
      "signage 0.2.0 (Zayin/Signage v0.2.0) declares platform ^0.2.6, which excludes 0.3.0: an installation running it would not start on this release. Release a version of it that supports 0.3.0 first, or name Zayin/Signage in allow_incompatible_modules to release anyway.",
    ]);
  });

  it("releases 0.3.0 only when a maintainer names the module, and says so", async () => {
    const verdict = await firstPartyModuleRangeVerdict(
      environment,
      "0.3.0",
      ["Zayin/Signage"],
      ["Zayin/Signage"],
      contracts,
    );
    expect(verdict.problems).toEqual([]);
    expect(verdict.overridden).toEqual([
      expect.stringContaining("Released anyway: a maintainer allowed Zayin/Signage."),
    ]);
  });

  it("refuses an override for a module that is not listed, so a typo never passes silently", async () => {
    const verdict = await firstPartyModuleRangeVerdict(
      environment,
      "0.3.0",
      ["Zayin/Signage"],
      ["Zayin/Signgae"],
      contracts,
    );
    expect(verdict.problems).toHaveLength(2);
    expect(verdict.problems[0]).toContain("names Zayin/Signgae, which is not listed");
  });

  it("allows 0.3.0 once Signage publishes a release whose range admits it", async () => {
    publish([
      { publishedAt: "2026-10-20T02:38:51Z", tag: "v0.2.0" },
      { publishedAt: "2027-01-10T00:00:00Z", tag: "v0.3.0" },
      { draft: true, publishedAt: "2027-02-01T00:00:00Z", tag: "v0.4.0" },
    ]);
    server.state.files[raw] = await signageManifest(">=0.2.10 <0.4.0");
    const verdict = await firstPartyModuleRangeVerdict(
      environment,
      "0.3.0",
      ["Zayin/Signage"],
      [],
      contracts,
    );
    expect(verdict).toEqual({ overridden: [], problems: [] });
    // The newest published release decides; a draft never does.
    expect(server.state.requests).toContain(`GET ${raw}?ref=v0.3.0`);
  });
});

describe("it fails closed", () => {
  it("refuses when the module's releases cannot be read", async () => {
    server.state.failPaths[releases] = 500;
    const verdict = await firstPartyModuleRangeVerdict(
      environment,
      "0.2.10",
      ["Zayin/Signage"],
      [],
      contracts,
    );
    expect(verdict.problems).toEqual([
      expect.stringContaining("Zayin/Signage's latest published release could not be read."),
    ]);
  });

  it("refuses when the manifest cannot be read, or is not one this release reads", async () => {
    server.state.failPaths[raw] = 404;
    let verdict = await firstPartyModuleRangeVerdict(
      environment,
      "0.2.10",
      ["Zayin/Signage"],
      [],
      contracts,
    );
    expect(verdict.problems[0]).toContain("ekklesia.module.json could not be read.");
    server.state.failPaths = {};
    server.state.files[raw] = JSON.stringify({ manifestVersion: 11, id: "signage" });
    verdict = await firstPartyModuleRangeVerdict(
      environment,
      "0.2.10",
      ["Zayin/Signage"],
      [],
      contracts,
    );
    expect(verdict.problems[0]).toContain("manifest is not one this release reads.");
  });

  it("reads the module anonymously: the repository-scoped token is never sent", async () => {
    let authorized = false;
    const spying: typeof fetch = async (input, init) => {
      if (new Headers(init?.headers).has("authorization")) authorized = true;
      return await fetch(input, init);
    };
    await firstPartyModuleRangeVerdict(
      { ...environment, fetch: spying },
      "0.2.10",
      ["Zayin/Signage"],
      [],
      contracts,
    );
    expect(authorized).toBe(false);
  });
});
