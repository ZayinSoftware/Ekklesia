import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  artifactDigests,
  PACKAGE_TRAIN_MANIFEST,
  type PackageTrainManifest,
  PUBLIC_PACKAGES,
  tarballName,
} from "../scripts/package-release.js";
import {
  awaitPackageTrain,
  compareSemver,
  DEFAULT_STAGING_TAG,
  EXIT_WAITING,
  evidenceProblems,
  finalTag,
  isUnderRegistry,
  loadReleaseTrain,
  type NpmAuth,
  normalizeBin,
  normalizeRegistry,
  npmConfiguration,
  npmEnvironment,
  PLACEHOLDER_DEPRECATION,
  PLACEHOLDER_VERSION,
  PRERELEASE_TAG,
  PublicationError,
  packageTrainStatus,
  packumentUrl,
  parsePublishArguments,
  promotePackageTrain,
  publicationOrder,
  RELEASE_TAG,
  registryCopyProblems,
  registryReader,
  restageNames,
  STAGE_TOKEN_VARIABLE,
  type StagingEvidence,
  stagePackageTrain,
  stagingSourceProblem,
  tagDecision,
  tagsSettled,
  tarballPackageJson,
  trainProblems,
  verifyPackageTrain,
} from "../scripts/publish-package-train.js";
import {
  packageJsonFor as fixturePackageJson,
  TRAIN_DEPENDENCIES,
  npmTarball as tarball,
  writeReleaseDirectory,
} from "./package-train-fixture.js";

/**
 * The package train publication tool's own rules (ADR 0053, ADR 0108 §5 to §9), without a real
 * registry: what it accepts as a publishable train, the order it stages in, how it compares a
 * registry copy with the release, what it refuses before it reaches the network, and how each phase
 * decides from what the registry shows. npm here is a stand-in that records what it was asked to do;
 * the real npm against a registry that stages like npm's is `scripts/test-package-publication.sh`.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const execFileAsync = promisify(execFile);
const VERSION = "0.1.2";
const REVISION = "86ae907f59458508e3277666cdd214f5bd7c1078";
const REGISTRY = "https://registry.example/npm/";
const TOKEN = "stage-only-token-value";
const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

async function temporary(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  scratch.push(directory);
  return directory;
}

function packageJsonFor(name: string): Record<string, unknown> {
  return fixturePackageJson(name, VERSION);
}

async function releaseDirectory(
  mutate?: (files: Map<string, Buffer>, manifest: PackageTrainManifest) => PackageTrainManifest,
  version = VERSION,
): Promise<string> {
  return writeReleaseDirectory(await temporary("ekklesia-publication-test-"), {
    revision: REVISION,
    version,
    ...(mutate === undefined ? {} : { mutate }),
  });
}

describe("the local train", () => {
  it("reads package.json from inside an npm tarball", () => {
    const data = tarball({
      LICENSE: "x",
      "package.json": '{"name":"@ekklesia/x","version":"1.0.0"}',
    });
    expect(tarballPackageJson(data)).toEqual({ name: "@ekklesia/x", version: "1.0.0" });
    expect(() => tarballPackageJson(tarball({ LICENSE: "x" }))).toThrow();
  });

  it("accepts a whole, unchanged train and records its manifest's own hash", async () => {
    const directory = await releaseDirectory();
    const train = await loadReleaseTrain(directory, { revision: REVISION, version: VERSION });
    expect(train.packages).toHaveLength(9);
    expect(train.manifestSha256).toBe(
      artifactDigests(await readFile(path.join(directory, PACKAGE_TRAIN_MANIFEST))).sha256,
    );
  });

  it("refuses a modified build, another version or revision, and any changed, missing, or extra file", async () => {
    const cases: Record<string, Parameters<typeof releaseDirectory>[0]> = {
      altered: (files, manifest) => {
        files.set(tarballName("@ekklesia/ui", VERSION), tarball({ "package.json": "{}" }));
        return manifest;
      },
      extra: (files, manifest) => {
        files.set("ekklesia-core-0.1.2.tgz", Buffer.from("x"));
        return manifest;
      },
      missing: (files, manifest) => {
        files.delete(tarballName("@ekklesia/module-sdk", VERSION));
        return manifest;
      },
      modified: (_files, manifest) => ({
        ...manifest,
        source: { ...manifest.source, modified: true },
      }),
      sums: (files, manifest) => {
        files.set("SHA256SUMS", Buffer.from("0  x\n"));
        return manifest;
      },
      wrongInside: (files, manifest) => {
        // Bytes that match the manifest, but a package.json that names another package.
        const file = tarballName("@ekklesia/ui", VERSION);
        const data = tarball({
          "package.json": JSON.stringify({ name: "@ekklesia/other", version: VERSION }),
        });
        files.set(file, data);
        return {
          ...manifest,
          packages: manifest.packages.map((entry) =>
            entry.file === file ? { ...entry, size: data.length, ...artifactDigests(data) } : entry,
          ),
        };
      },
    };
    for (const [name, mutate] of Object.entries(cases)) {
      const directory = await releaseDirectory(mutate);
      await expect(
        loadReleaseTrain(directory, { revision: REVISION, version: VERSION }),
        name,
      ).rejects.toMatchObject({ code: "INVALID_RELEASE" });
    }
    const valid = await releaseDirectory();
    await expect(loadReleaseTrain(valid, { version: "0.1.3" })).rejects.toMatchObject({
      code: "INVALID_RELEASE",
    });
    await expect(
      loadReleaseTrain(valid, { revision: "f".repeat(40), version: VERSION }),
    ).rejects.toMatchObject({ code: "INVALID_RELEASE" });
  });

  it("explains every problem at once", () => {
    const problems = trainProblems(
      {
        packageTrain: 1,
        packages: [],
        source: { modified: true, revision: "abc" },
        version: "9.9.9",
      },
      new Map(),
      { version: VERSION },
    );
    expect(problems.join(" ")).toContain("modified source tree");
    expect(problems.join(" ")).toContain("not the requested 0.1.2");
    expect(problems.join(" ")).toContain("no full source revision");
    expect(problems.join(" ")).toContain("is missing");
  });
});

describe("the publication order", () => {
  const entries = (names: readonly string[]) =>
    names.map((name) => ({ entry: { name }, packageJson: packageJsonFor(name) }));

  it("puts every package after the train packages it depends on, and is otherwise alphabetical", () => {
    const order = publicationOrder(entries(Object.keys(TRAIN_DEPENDENCIES))).map(
      (e) => e.entry.name,
    );
    expect(order).toEqual([
      "@ekklesia/contracts",
      "@ekklesia/design-tokens",
      "@ekklesia/module-database",
      "@ekklesia/module-sdk",
      "@ekklesia/module-ui-build",
      "@ekklesia/module-pack",
      "@ekklesia/module-ui-sdk",
      "@ekklesia/typescript-config",
      "@ekklesia/ui",
    ]);
  });

  it("does not depend on the order the files are listed in", () => {
    const names = Object.keys(TRAIN_DEPENDENCIES);
    const forward = publicationOrder(entries(names)).map((e) => e.entry.name);
    const backward = publicationOrder(entries([...names].reverse())).map((e) => e.entry.name);
    expect(backward).toEqual(forward);
  });

  it("follows the real packages' own dependencies", async () => {
    const real = await Promise.all(
      PUBLIC_PACKAGES.map(async (entry) => ({
        entry: { name: entry.name },
        packageJson: JSON.parse(
          await readFile(path.join(repositoryRoot, entry.directory, "package.json"), "utf8"),
        ) as Record<string, unknown>,
      })),
    );
    const order = publicationOrder(real).map((e) => e.entry.name);
    for (const { entry, packageJson } of real) {
      for (const dependency of Object.keys((packageJson.dependencies as object) ?? {})) {
        if (!dependency.startsWith("@ekklesia/")) continue;
        expect(order.indexOf(dependency), `${dependency} before ${entry.name}`).toBeLessThan(
          order.indexOf(entry.name),
        );
      }
    }
  });

  it("refuses a dependency cycle", () => {
    expect(() =>
      publicationOrder([
        { entry: { name: "a" }, packageJson: { dependencies: { b: "1" } } },
        { entry: { name: "b" }, packageJson: { dependencies: { a: "1" } } },
      ]),
    ).toThrow(PublicationError);
  });
});

describe("comparing a registry copy with the release", () => {
  const data = tarball({ "package.json": JSON.stringify(packageJsonFor("@ekklesia/module-pack")) });
  const digests = artifactDigests(data);
  const local = {
    data,
    entry: {
      file: "ekklesia-module-pack-0.1.2.tgz",
      name: "@ekklesia/module-pack",
      role: "tooling" as const,
      size: data.length,
      version: VERSION,
      ...digests,
    },
    packageJson: packageJsonFor("@ekklesia/module-pack"),
  };
  const registryVersion = {
    // npm normalizes bin paths in the metadata it uploads; the tarball keeps the author's form.
    bin: { "ekklesia-pack-module": "bin/ekklesia-pack-module.mjs" },
    dependencies: { "@ekklesia/module-ui-build": VERSION, "@ekklesia/contracts": VERSION },
    dist: {
      integrity: digests.integrity,
      tarball: `${REGISTRY}%40ekklesia%2Fmodule-pack/-/0.1.2/module-pack-0.1.2.tgz`,
    },
    name: "@ekklesia/module-pack",
    version: VERSION,
  };

  it("accepts the same bytes and metadata, however npm normalized bin", () => {
    expect(registryCopyProblems(local, registryVersion, data, REGISTRY)).toEqual([]);
    expect(normalizeBin("./cli.js", "@ekklesia/tool")).toEqual({ tool: "cli.js" });
  });

  it("refuses other bytes, integrity, dependencies, bin, or a tarball elsewhere", () => {
    const other = tarball({ "package.json": "{}" });
    expect(registryCopyProblems(local, registryVersion, other, REGISTRY).join(" ")).toContain(
      "different bytes",
    );
    const cases = [
      { ...registryVersion, dist: { ...registryVersion.dist, integrity: "sha512-AAAA" } },
      { ...registryVersion, dependencies: { "@ekklesia/contracts": "0.1.1" } },
      { ...registryVersion, bin: { other: "bin/other.mjs" } },
      {
        ...registryVersion,
        dist: { ...registryVersion.dist, tarball: "https://elsewhere.example/x.tgz" },
      },
      { ...registryVersion, version: "0.1.3" },
    ];
    for (const version of cases) {
      expect(
        registryCopyProblems(local, version, data, REGISTRY),
        JSON.stringify(version),
      ).not.toEqual([]);
    }
  });

  it("orders versions by SemVer precedence", () => {
    expect(compareSemver("0.1.10", "0.1.9")).toBe(1);
    expect(compareSemver("0.2.0", "0.10.0")).toBe(-1);
    expect(compareSemver("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(compareSemver("1.0.0-rc.2", "1.0.0-rc.10")).toBe(-1);
    expect(compareSemver("1.0.0-alpha", "1.0.0-1")).toBe(1);
    expect(compareSemver("0.1.2", "0.1.2+build")).toBe(0);
  });
});

describe("the registry and its credentials", () => {
  it("accepts an HTTPS registry, adds the trailing slash, and refuses anything else", () => {
    expect(normalizeRegistry("https://registry.example/npm")).toBe("https://registry.example/npm/");
    expect(() => normalizeRegistry("http://registry.example/npm/")).toThrow(PublicationError);
    expect(normalizeRegistry("http://verdaccio:4873/", true)).toBe("http://verdaccio:4873/");
    expect(() => normalizeRegistry("https://user:secret@registry.example/npm/")).toThrow(
      PublicationError,
    );
  });

  it("refers to the stage-only token by its variable, never by value, and to no token with OIDC", () => {
    const withToken = npmConfiguration(REGISTRY, true);
    expect(withToken).toContain(`//registry.example/npm/:_authToken=\${${STAGE_TOKEN_VARIABLE}}`);
    expect(withToken).toContain(`@ekklesia:registry=${REGISTRY}`);
    const oidc = npmConfiguration(REGISTRY, false);
    expect(oidc).not.toContain("_authToken");
    expect(oidc).toContain(`registry=${REGISTRY}`);
    expect(packumentUrl(REGISTRY, "@ekklesia/module-sdk")).toBe(
      `${REGISTRY}@ekklesia%2fmodule-sdk`,
    );
  });

  it("sends a reader's token only to the registry itself", async () => {
    const seen: Record<string, string | undefined> = {};
    const fake = (async (url: string, init?: RequestInit) => {
      seen[url] = ((init?.headers ?? {}) as Record<string, string>).authorization;
      return new Response(new Uint8Array([1]), { status: 200 });
    }) as typeof fetch;
    const reader = registryReader(REGISTRY, "token-value", fake);
    await reader.download(`${REGISTRY}x.tgz`);
    await reader.download("https://elsewhere.example/x.tgz");
    await reader.download(`${REGISTRY}y.tgz`, true);
    expect(seen[`${REGISTRY}x.tgz`]).toBe("Bearer token-value");
    expect(seen["https://elsewhere.example/x.tgz"]).toBeUndefined();
    expect(seen[`${REGISTRY}y.tgz`]).toBeUndefined();
    expect(isUnderRegistry("https://registry.example/other/x", REGISTRY)).toBe(false);
  });

  it("gives npm only the variables provenance and trusted publishing read", () => {
    const passed = npmEnvironment({
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.example/",
      ACTIONS_RUNTIME_TOKEN: "runtime",
      CI: "true",
      GH_TOKEN: "gh",
      GITHUB_ACTIONS: "true",
      GITHUB_REPOSITORY: "example-org/example",
      GITHUB_TOKEN: "job-token",
      GITHUB_WORKFLOW_REF: "example-org/example/.github/workflows/release.yml@refs/heads/main",
      NODE_AUTH_TOKEN: "node-auth",
      NODE_OPTIONS: "--require /tmp/evil.js",
      NPM_CONFIG_REGISTRY: "https://elsewhere.example/",
      NPM_STAGE_TOKEN: TOKEN,
      NPM_TOKEN: "npm",
      RELEASE_APP_PRIVATE_KEY: "key",
      RUNNER_TEMP: "/tmp/runner",
      npm_config_registry: "https://elsewhere.example/",
      npm_config_userconfig: "/home/runner/.npmrc",
    });
    expect(Object.keys(passed).sort()).toEqual([
      "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
      "ACTIONS_ID_TOKEN_REQUEST_URL",
      "CI",
      "GITHUB_ACTIONS",
      "GITHUB_REPOSITORY",
      "GITHUB_WORKFLOW_REF",
      "RUNNER_TEMP",
    ]);
  });

  it("refuses an unusable option, token, train or manifest before any request", async () => {
    let requests = 0;
    const counting = (async () => {
      requests += 1;
      return new Response("{}");
    }) as typeof fetch;
    const common = {
      fetch: counting,
      npmCli: "/nonexistent/npm-cli.js",
      registry: REGISTRY,
      version: VERSION,
    };
    const token: NpmAuth = { kind: "token", token: TOKEN };
    const valid = await releaseDirectory();
    const invalid = await releaseDirectory((_files, manifest) => ({
      ...manifest,
      source: { ...manifest.source, modified: true },
    }));
    const refusals: [string, () => Promise<unknown>, string][] = [
      [
        "empty token",
        () =>
          stagePackageTrain({
            ...common,
            auth: { kind: "token", token: "" },
            releaseDirectory: valid,
          }),
        "INVALID_OPTIONS",
      ],
      [
        "latest as the staging tag",
        () =>
          stagePackageTrain({
            ...common,
            auth: token,
            releaseDirectory: valid,
            stagingTag: "latest",
          }),
        "INVALID_OPTIONS",
      ],
      [
        "no provenance on a real registry",
        () =>
          stagePackageTrain({ ...common, auth: token, provenance: false, releaseDirectory: valid }),
        "INVALID_OPTIONS",
      ],
      [
        "plain HTTP",
        () =>
          stagePackageTrain({
            ...common,
            auth: token,
            registry: "http://registry.example/",
            releaseDirectory: valid,
          }),
        "INVALID_OPTIONS",
      ],
      [
        "a modified build",
        () => stagePackageTrain({ ...common, auth: token, releaseDirectory: invalid }),
        "INVALID_RELEASE",
      ],
      [
        "another manifest than prepare proved",
        () =>
          stagePackageTrain({
            ...common,
            auth: token,
            manifestSha256: "0".repeat(64),
            releaseDirectory: valid,
          }),
        "INVALID_RELEASE",
      ],
      [
        "restaging what was never staged",
        () =>
          stagePackageTrain({
            ...common,
            auth: token,
            releaseDirectory: valid,
            restage: ["@ekklesia/contracts"],
          }),
        "INVALID_OPTIONS",
      ],
      [
        "deprecating with trusted publishing",
        () =>
          promotePackageTrain({
            ...common,
            auth: { kind: "oidc" },
            deprecatePlaceholders: true,
            prerelease: false,
            releaseDirectory: valid,
          }),
        "INVALID_OPTIONS",
      ],
      [
        "promoting a train that is not a release version",
        () =>
          promotePackageTrain({
            ...common,
            auth: token,
            prerelease: true,
            releaseDirectory: valid,
            version: "0.1.2-rc.1",
          }),
        "INVALID_OPTIONS",
      ],
    ];
    for (const [name, attempt, code] of refusals) {
      await expect(attempt(), name).rejects.toMatchObject({ code });
    }
    expect(requests).toBe(0);
  });

  it("parses each phase's command line, and takes no token from it", () => {
    const train = ["--release", "r", "--registry", REGISTRY, "--version", VERSION];
    expect(
      parsePublishArguments(["stage", ...train, "--auth", "token", "--out", "evidence.json"]),
    ).toEqual({
      flags: {},
      phase: "stage",
      values: {
        auth: "token",
        out: "evidence.json",
        registry: REGISTRY,
        release: "r",
        version: VERSION,
      },
    });
    expect(
      parsePublishArguments([
        "promote",
        ...train,
        "--auth",
        "oidc",
        "--classification",
        "prerelease",
        "--out",
        "promotion.json",
      ]).values.classification,
    ).toBe("prerelease");
    expect(parsePublishArguments(["status", ...train]).phase).toBe("status");
    expect(
      parsePublishArguments([
        "stage",
        ...train,
        ...["--auth", "oidc", "--out", "e", "--evidence", "e", "--evidence-sha256", "a".repeat(64)],
      ]).values.evidenceSha256,
    ).toBe("a".repeat(64));
    const refused = [
      ["publish", ...train],
      [...train],
      ["stage", ...train, "--auth", "token", "--out", "e", "--token", "x"],
      ["stage", ...train, "--auth", "password", "--out", "e"],
      ["stage", ...train, "--out", "e"],
      ["stage", ...train, "--auth", "token", "--out", "e", "--classification", "release"],
      ["stage", ...train, "--auth", "token", "--out", "e", "--no-provenance"],
      ["promote", ...train, "--auth", "oidc", "--out", "p"],
      ["promote", ...train, "--auth", "oidc", "--out", "p", "--classification", "stable"],
      ["await", ...train, "--evidence", "e", "--out", "e", "--timeout-seconds", "0"],
      ["verify", ...train, "--out", "r", "--auth", "token"],
      ["stage", "--release", "r", "--auth", "token", "--out", "e"],
      ["stage", ...train, "--auth", "token", "--auth", "oidc", "--out", "e"],
      // Earlier evidence only with the SHA-256 the earlier run's summary states, and only both.
      ["stage", ...train, "--auth", "token", "--out", "e", "--evidence", "e"],
      ["stage", ...train, "--auth", "token", "--out", "e", "--evidence-sha256", "a".repeat(64)],
      [
        "stage",
        ...train,
        ...[
          "--auth",
          "token",
          "--out",
          "e",
          "--evidence",
          "e",
          "--evidence-sha256",
          "A".repeat(64),
        ],
      ],
      ["await", ...train, "--evidence", "e", "--out", "e", "--evidence-sha256", "a".repeat(64)],
    ];
    for (const argv of refused) {
      expect(() => parsePublishArguments(argv), argv.join(" ")).toThrow(PublicationError);
    }
    expect(EXIT_WAITING).toBe(75);
  });
});

// ---------------------------------------------------------------------------------------------
// A stand-in registry and npm
// ---------------------------------------------------------------------------------------------

interface NpmCall {
  readonly argv: string[];
  readonly cwd: string;
  readonly exists: boolean;
  readonly environment: string[];
  readonly npmrc: string;
}

interface NpmBehaviour {
  /** What `npm stage publish` does: answer with a stage ID, fail as the registry would, or answer
   * with nothing usable. */
  stage?: "ok" | "E409" | "E503" | "no-id";
  distTag?: "ok" | "E403";
}

/** An npm that records what it was given, where, and with what, then does what it is told to. */
async function standInNpm(): Promise<{
  npmCli: string;
  calls: () => NpmCall[];
  behave: (behaviour: NpmBehaviour) => Promise<void>;
}> {
  const directory = await temporary("ekklesia-fake-npm-");
  const log = path.join(directory, "calls.jsonl");
  const behaviour = path.join(directory, "behaviour.json");
  const npmCli = path.join(directory, "npm-cli.cjs");
  await writeFile(behaviour, "{}");
  await writeFile(
    npmCli,
    `const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const argv = process.argv.slice(2);
const behaviour = JSON.parse(readFileSync(${JSON.stringify(behaviour)}, "utf8"));
let npmrc = "";
try { npmrc = readFileSync(process.env.npm_config_userconfig, "utf8"); } catch {}
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  argv, cwd: process.cwd(), exists: existsSync(argv[2] ?? ""),
  environment: Object.keys(process.env).sort(), npmrc,
}) + "\\n");
const fail = (code, status) => {
  process.stderr.write("npm error code " + code + "\\nnpm error " + status + "\\n");
  process.exit(1);
};
if (argv[0] === "stage") {
  const mode = behaviour.stage ?? "ok";
  if (mode === "E409") fail("E409", "409 Conflict - version already pending");
  if (mode === "E503") fail("E503", "503 Service Unavailable");
  if (mode === "no-id") { process.stdout.write("{}"); process.exit(0); }
  process.stdout.write(JSON.stringify({ "@ekklesia/x": { id: "x", stageId: randomUUID() } }));
  process.exit(0);
}
if (argv[0] === "dist-tag" && behaviour.distTag === "E403") fail("E403", "403 Forbidden");
process.exit(0);
`,
  );
  return {
    behave: (next) => writeFile(behaviour, JSON.stringify(next)),
    calls: () =>
      (() => {
        try {
          return readFileSync(log, "utf8");
        } catch {
          return "";
        }
      })()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as NpmCall),
    npmCli,
  };
}

/**
 * A registry that serves packuments and tarballs from memory. It applies the stand-in npm's
 * `dist-tag add` and `deprecate` calls as npm's registry would, unless told to ignore tags.
 */
class StandInRegistry {
  readonly packages = new Map<
    string,
    {
      versions: Map<string, { bytes: Buffer; deprecated?: string; meta?: object }>;
      tags: Record<string, string>;
    }
  >();
  readonly requests: { url: string; authorization: string | undefined }[] = [];
  ignoreTags = false;
  #applied = 0;

  constructor(readonly calls: () => NpmCall[] = () => []) {}

  #package(name: string) {
    let entry = this.packages.get(name);
    if (entry === undefined) {
      entry = { tags: {}, versions: new Map() };
      this.packages.set(name, entry);
    }
    return entry;
  }

  publish(name: string, version: string, bytes: Buffer, tag = DEFAULT_STAGING_TAG): void {
    const entry = this.#package(name);
    entry.versions.set(version, { bytes });
    entry.tags[tag] = version;
  }

  /** Publishes every package of a release directory with its sealed bytes. */
  async publishTrain(directory: string, only?: (name: string) => boolean): Promise<void> {
    for (const entry of PUBLIC_PACKAGES) {
      if (only !== undefined && !only(entry.name)) continue;
      this.publish(
        entry.name,
        VERSION,
        await readFile(path.join(directory, tarballName(entry.name, VERSION))),
      );
    }
  }

  placeholder(name: string, deprecated?: string): void {
    const entry = this.#package(name);
    entry.versions.set(PLACEHOLDER_VERSION, {
      bytes: tarball({ "package.json": JSON.stringify({ name, version: PLACEHOLDER_VERSION }) }),
      ...(deprecated === undefined ? {} : { deprecated }),
    });
    entry.tags.latest = PLACEHOLDER_VERSION;
  }

  #apply(): void {
    const calls = this.calls();
    for (; this.#applied < calls.length; this.#applied += 1) {
      const call = calls[this.#applied] as NpmCall;
      // A registry whose reads lag its writes: the write stays pending until it shows.
      if (call.argv[0] === "dist-tag" && this.ignoreTags) return;
      const spec = call.argv[0] === "dist-tag" ? call.argv[2] : call.argv[1];
      const at = spec?.lastIndexOf("@") ?? -1;
      const name = spec?.slice(0, at) ?? "";
      const version = spec?.slice(at + 1) ?? "";
      if (call.argv[0] === "dist-tag" && call.argv[1] === "add") {
        this.#package(name).tags[call.argv[3] ?? ""] = version;
      }
      if (call.argv[0] === "deprecate") {
        const found = this.packages.get(name)?.versions.get(version);
        if (found !== undefined) found.deprecated = call.argv[2] ?? "";
      }
    }
  }

  tarballUrl(name: string, version: string): string {
    return `${REGISTRY}${name}/-/${name.split("/")[1]}-${version}.tgz`;
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    this.requests.push({
      authorization: ((init?.headers ?? {}) as Record<string, string>).authorization,
      url,
    });
    this.#apply();
    for (const [name, entry] of this.packages) {
      if (url === packumentUrl(REGISTRY, name)) {
        const versions = Object.fromEntries(
          [...entry.versions].map(([version, { bytes, deprecated, meta }]) => [
            version,
            {
              ...tarballPackageJson(bytes),
              ...meta,
              dist: {
                integrity: artifactDigests(bytes).integrity,
                tarball: this.tarballUrl(name, version),
              },
              name,
              version,
              ...(deprecated === undefined ? {} : { deprecated }),
            },
          ]),
        );
        return Response.json({ "dist-tags": { ...entry.tags }, name, versions });
      }
      for (const [version, { bytes }] of entry.versions) {
        if (url === this.tarballUrl(name, version)) return new Response(new Uint8Array(bytes));
      }
    }
    return Response.json({ error: "not found" }, { status: 404 });
  }) as typeof fetch;
}

async function stagingSetup() {
  const npm = await standInNpm();
  const registry = new StandInRegistry(npm.calls);
  const directory = await releaseDirectory();
  const evidence: StagingEvidence[] = [];
  const options = {
    auth: { kind: "token", token: TOKEN } as NpmAuth,
    environment: {
      GITHUB_REPOSITORY: "example-org/example",
      NPM_TOKEN: "not-for-npm",
      PATH: process.env.PATH ?? "",
    },
    fetch: registry.fetch,
    hooks: { evidence: (value: StagingEvidence) => void evidence.push(value) },
    npmCli: npm.npmCli,
    registry: REGISTRY,
    releaseDirectory: directory,
    revision: REVISION,
    version: VERSION,
  };
  return { directory, evidence, npm, options, registry };
}

const ORDER = [
  "@ekklesia/contracts",
  "@ekklesia/design-tokens",
  "@ekklesia/module-database",
  "@ekklesia/module-sdk",
  "@ekklesia/module-ui-build",
  "@ekklesia/module-pack",
  "@ekklesia/module-ui-sdk",
  "@ekklesia/typescript-config",
  "@ekklesia/ui",
];

describe("staging", () => {
  it("stages nothing from earlier evidence other than the one at the SHA-256 the earlier run stated (§9)", async () => {
    // The draft holding the evidence can be changed by anyone with Write (ADR 0108 §17): a
    // well-formed stage ID swapped in, with the same train and digests, is refused before the
    // train is opened or npm runs, and no evidence is written for it.
    const directory = await mkdtemp(path.join(tmpdir(), "earlier-evidence-"));
    try {
      const kept =
        '{"stagingEvidence":1,"packages":[{"stageId":"00000000-0000-4000-8000-000000000001"}]}\n';
      const swapped = kept.replace("000000000001", "000000000002");
      await writeFile(path.join(directory, "evidence.json"), swapped);
      const out = path.join(directory, "out.json");
      const refused = await execFileAsync(process.execPath, [
        path.join(repositoryRoot, "scripts/publish-package-train.ts"),
        ...["stage", "--release", directory, "--registry", REGISTRY, "--version", VERSION],
        ...["--auth", "oidc", "--out", out, "--evidence", path.join(directory, "evidence.json")],
        ...["--evidence-sha256", createHash("sha256").update(kept).digest("hex")],
      ]).then(
        () => ({ code: 0, stderr: "" }),
        (error: { code: number; stderr: string }) => error,
      );
      expect(refused.code).toBe(1);
      expect(refused.stderr).toMatch(
        /The earlier evidence is not the one the earlier run kept: its SHA-256 is not the one given\. Nothing was staged\./u,
      );
      expect(
        await readFile(out).then(
          () => true,
          () => false,
        ),
      ).toBe(false);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });

  it("stages every package in dependency order, by absolute path, with provenance, and keeps each stage ID at once", async () => {
    const { directory, evidence, npm, options } = await stagingSetup();
    const result = await stagePackageTrain(options);
    expect(result.packages.map((entry) => entry.name)).toEqual(ORDER);
    expect(result.packages.every((entry) => entry.state === "staged")).toBe(true);
    expect(new Set(result.packages.map((entry) => entry.stageId)).size).toBe(9);
    expect(result.stagingTag).toBe(DEFAULT_STAGING_TAG);
    expect(result.packageTrain).toMatchObject({ revision: REVISION, version: VERSION });
    // Evidence after every package, so an interrupted run loses no stage ID.
    expect(evidence.map((entry) => entry.packages.length)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const calls = npm.calls();
    expect(calls).toHaveLength(9);
    for (const [index, call] of calls.entries()) {
      const file = path.join(directory, tarballName(ORDER[index] ?? "", VERSION));
      expect(call.argv).toEqual([
        "stage",
        "publish",
        file,
        "--tag",
        DEFAULT_STAGING_TAG,
        "--access",
        "public",
        "--ignore-scripts",
        "--provenance",
        "--json",
      ]);
      expect(call.exists).toBe(true);
      // npm ran in a directory of its own, where a relative path would have named nothing.
      expect(call.cwd).not.toBe(directory);
      // The token reaches npm by reference, as its own variable, and nothing else does.
      expect(call.npmrc).toContain(`_authToken=\${${STAGE_TOKEN_VARIABLE}}`);
      expect(call.npmrc).not.toContain(TOKEN);
      expect(call.environment).toContain(STAGE_TOKEN_VARIABLE);
      expect(call.environment).toContain("GITHUB_REPOSITORY");
      expect(call.environment).not.toContain("NPM_TOKEN");
      expect(JSON.stringify(call.argv)).not.toContain(TOKEN);
    }
  });

  it("resumes: keeps what an earlier run staged, records what was approved meanwhile, stages the rest", async () => {
    const { directory, npm, options, registry } = await stagingSetup();
    const kept: StagingEvidence[] = [];
    const interrupted = await stagePackageTrain({
      ...options,
      hooks: {
        beforeStage: (_name, index) => {
          if (index === 3) throw new Error("runner lost");
        },
        evidence: (value) => void kept.push(value),
      },
    }).catch(() => undefined);
    expect(interrupted).toBeUndefined();
    const left = kept.at(-1) as StagingEvidence;
    expect(left.packages.map((entry) => entry.name)).toEqual(ORDER.slice(0, 3));

    // The maintainer approved the first meanwhile.
    await registry.publishTrain(directory, (name) => name === "@ekklesia/contracts");
    const resumed = await stagePackageTrain({ ...options, evidence: left, hooks: {} });
    expect(resumed.packages.map((entry) => [entry.name, entry.state])).toEqual(
      ORDER.map((name) => [name, name === "@ekklesia/contracts" ? "published" : "staged"]),
    );
    // The stage ID of an approved package stays in the evidence.
    expect(resumed.packages[0]?.stageId).toBe(left.packages[0]?.stageId);
    expect(resumed.packages[1]?.stageId).toBe(left.packages[1]?.stageId);
    // Three in the interrupted run, six in the resumed one: nothing staged twice.
    const staged = npm.calls().map((call) => path.basename(call.argv[2] ?? ""));
    expect(staged).toHaveLength(9);
    expect(new Set(staged).size).toBe(9);
  });

  it("records the run that staged each package, keeps it on resume, and refuses a malformed one", async () => {
    const { directory, options, registry } = await stagingSetup();
    const inRun = (id: string, attempt: string) => ({
      ...options,
      environment: { ...options.environment, GITHUB_RUN_ATTEMPT: attempt, GITHUB_RUN_ID: id },
    });
    const kept: StagingEvidence[] = [];
    await stagePackageTrain({
      ...inRun("26312671957", "1"),
      hooks: {
        beforeStage: (_name, index) => {
          if (index === 2) throw new Error("runner lost");
        },
        evidence: (value) => void kept.push(value),
      },
    }).catch(() => undefined);
    const left = kept.at(-1) as StagingEvidence;
    expect(left.packages.map((entry) => entry.run)).toEqual([
      { attempt: "1", id: "26312671957" },
      { attempt: "1", id: "26312671957" },
    ]);
    // The first was approved meanwhile; a later run of the release stages the rest.
    await registry.publishTrain(directory, (name) => name === "@ekklesia/contracts");
    const resumed = await stagePackageTrain({ ...inRun("26312700000", "2"), evidence: left });
    expect(resumed.packages.map((entry) => entry.run?.id)).toEqual([
      "26312671957",
      "26312671957",
      ...ORDER.slice(2).map(() => "26312700000"),
    ]);
    expect(resumed.packages[0]).toMatchObject({ run: { attempt: "1" }, state: "published" });

    for (const [id, attempt] of [
      ["26312671957", undefined],
      ["0", "1"],
      ["12a", "1"],
      ["1", "-1"],
    ] as const) {
      const environment: Record<string, string> = { PATH: process.env.PATH ?? "" };
      if (id !== undefined) environment.GITHUB_RUN_ID = id;
      if (attempt !== undefined) environment.GITHUB_RUN_ATTEMPT = attempt;
      await expect(
        stagePackageTrain({ ...options, environment }),
        `${id} ${attempt}`,
      ).rejects.toMatchObject({ code: "INVALID_OPTIONS" });
    }
  });

  it("stages again only a package the maintainer rejected and names", async () => {
    const { npm, options } = await stagingSetup();
    const first = await stagePackageTrain(options);
    const again = await stagePackageTrain({
      ...options,
      evidence: first,
      restage: ["@ekklesia/ui"],
    });
    expect(npm.calls()).toHaveLength(10);
    expect(npm.calls().at(-1)?.argv[2]).toContain(tarballName("@ekklesia/ui", VERSION));
    expect(again.packages.at(-1)?.stageId).not.toBe(first.packages.at(-1)?.stageId);
    expect(again.packages.slice(0, 8)).toEqual(first.packages.slice(0, 8));
  });

  it("stages nothing beside this release's own submission that npm still holds (#139)", async () => {
    // Named in restage while npm still holds the submission: it was never rejected and may still be
    // approved, so npm refuses a second one and the tool says so, not that the release lost it.
    const { npm, options } = await stagingSetup();
    const first = await stagePackageTrain(options);
    await npm.behave({ stage: "E409" });
    const refused = await stagePackageTrain({
      ...options,
      evidence: first,
      restage: ["@ekklesia/ui"],
    }).catch((caught: unknown) => caught);
    expect(refused).toMatchObject({ code: "STAGE_CONFLICT" });
    const message = (refused as Error).message;
    expect(message).toContain("still holds this release's submission of @ekklesia/ui");
    expect(message).toContain(first.packages.at(-1)?.stageId as string);
    expect(message).toContain("Reject it on npm first");
    expect(message).not.toContain("did not record");
    // Only the named package was tried; the others kept their earlier submissions.
    expect(npm.calls()).toHaveLength(10);
  });

  it("reads the restage names as the workflow input is typed (#139)", () => {
    expect(restageNames("@ekklesia/ui")).toEqual(["@ekklesia/ui"]);
    expect(restageNames(" @ekklesia/ui , @ekklesia/contracts,")).toEqual([
      "@ekklesia/ui",
      "@ekklesia/contracts",
    ]);
    expect(restageNames(" , ")).toEqual([]);
  });

  it("stages nothing from a run at another commit than the release's base (ADR 0108 §6)", async () => {
    const { npm, options } = await stagingSetup();
    const base = "b".repeat(40);
    const other = "c".repeat(40);
    const inActions = (commit?: string) => ({
      ...options.environment,
      GITHUB_ACTIONS: "true",
      ...(commit === undefined ? {} : { GITHUB_SHA: commit }),
    });
    // In GitHub Actions, with provenance, the base is required and must be the run's own commit.
    for (const [label, attempt] of [
      ["no base", { ...options, environment: inActions(base) }],
      ["another commit", { ...options, base, environment: inActions(other) }],
      ["no commit", { ...options, base, environment: inActions() }],
      ["not a commit", { ...options, base: "main", environment: inActions(base) }],
    ] as const) {
      await expect(stagePackageTrain(attempt), label).rejects.toMatchObject({
        code: "INVALID_OPTIONS",
      });
    }
    await expect(
      stagePackageTrain({ ...options, base, environment: inActions(other) }),
    ).rejects.toThrow(/not the release's base/u);
    expect(npm.calls()).toHaveLength(0);

    const staged = await stagePackageTrain({ ...options, base, environment: inActions(base) });
    expect(staged.packages.every((entry) => entry.state === "staged")).toBe(true);
    // A resume that has nothing left to stage signs nothing, so its commit does not matter.
    const resumed = await stagePackageTrain({
      ...options,
      base,
      environment: inActions(other),
      evidence: staged,
    });
    expect(resumed.packages).toEqual(staged.packages);
    expect(npm.calls()).toHaveLength(9);
    // Without provenance (a disposable registry only) nothing is signed, so nothing is checked.
    expect(stagingSourceProblem({ base, provenance: false }, inActions(other))).toBeUndefined();
    expect(stagingSourceProblem({}, {})).toBeUndefined();
  });

  it("refuses evidence of another train, registry, tag or bytes, and resumes nothing from it", async () => {
    const { directory, options } = await stagingSetup();
    const train = await loadReleaseTrain(directory, { revision: REVISION, version: VERSION });
    const good = await stagePackageTrain(options);
    expect(evidenceProblems(good, train, REGISTRY, DEFAULT_STAGING_TAG)).toEqual([]);
    const stageId = good.packages[0]?.stageId;
    const cases: Record<string, unknown> = {
      notEvidence: { packages: [] },
      otherTrain: {
        ...good,
        packageTrain: { ...good.packageTrain, manifestSha256: "0".repeat(64) },
      },
      otherRegistry: { ...good, registry: "https://elsewhere.example/" },
      otherTag: { ...good, stagingTag: "next" },
      otherBytes: {
        ...good,
        packages: good.packages.map((entry, index) =>
          index === 0 ? { ...entry, integrity: "sha512-AAAA" } : entry,
        ),
      },
      unknownPackage: {
        ...good,
        packages: [...good.packages, { ...good.packages[0], name: "@ekklesia/core" }],
      },
      twice: { ...good, packages: [...good.packages, good.packages[0]] },
      stagedWithoutId: {
        ...good,
        packages: good.packages.map((entry, index) =>
          index === 0 ? { ...entry, stageId: undefined } : entry,
        ),
      },
      malformedId: {
        ...good,
        packages: good.packages.map((entry, index) =>
          index === 0 ? { ...entry, stageId: `${stageId}; rm -rf /` } : entry,
        ),
      },
      unknownState: {
        ...good,
        packages: good.packages.map((entry, index) =>
          index === 0 ? { ...entry, state: "approved" } : entry,
        ),
      },
      malformedRun: {
        ...good,
        packages: good.packages.map((entry, index) =>
          index === 0 ? { ...entry, run: { attempt: "1", id: "1; rm -rf /" } } : entry,
        ),
      },
      runWithExtraFields: {
        ...good,
        packages: good.packages.map((entry, index) =>
          index === 0 ? { ...entry, run: { attempt: "1", id: "2", repository: "x/y" } } : entry,
        ),
      },
      runWithoutStage: {
        ...good,
        packages: good.packages.map((entry, index) =>
          index === 0 ? { ...entry, run: { attempt: "1", id: "2" }, stageId: undefined } : entry,
        ),
      },
    };
    for (const [name, evidence] of Object.entries(cases)) {
      expect(evidenceProblems(evidence, train, REGISTRY, DEFAULT_STAGING_TAG), name).not.toEqual(
        [],
      );
      await expect(stagePackageTrain({ ...options, evidence }), name).rejects.toMatchObject({
        code: "INVALID_EVIDENCE",
      });
    }
  });

  it("stops at a spent version, a changed artifact, or a recorded publication that vanished, before npm runs", async () => {
    const { directory, npm, options, registry } = await stagingSetup();
    registry.publish("@ekklesia/contracts", VERSION, tarball({ "package.json": "{}" }));
    await expect(stagePackageTrain(options)).rejects.toMatchObject({ code: "BURNED_VERSION" });
    expect(npm.calls()).toEqual([]);

    const fresh = await stagingSetup();
    const file = path.join(fresh.directory, tarballName("@ekklesia/contracts", VERSION));
    await expect(
      stagePackageTrain({
        ...fresh.options,
        hooks: {
          beforeStage: async (_name, index) => {
            if (index === 0) await writeFile(file, "changed after validation");
          },
        },
      }),
    ).rejects.toMatchObject({ code: "INVALID_RELEASE" });
    expect(fresh.npm.calls()).toEqual([]);

    const third = await stagingSetup();
    const staged = await stagePackageTrain(third.options);
    const claimed = {
      ...staged,
      packages: staged.packages.map((entry, index) =>
        index === 0 ? { ...entry, state: "published" as const } : entry,
      ),
    };
    await expect(stagePackageTrain({ ...third.options, evidence: claimed })).rejects.toMatchObject({
      code: "VERIFICATION_FAILED",
    });
    void directory;
  });

  it("says which artifact npm failed on, without the token, and stops at a submission it did not record", async () => {
    const { npm, options, registry } = await stagingSetup();
    await npm.behave({ stage: "E503" });
    const error = await stagePackageTrain(options).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "PUBLISH_FAILED" });
    expect((error as Error).message).toContain(tarballName("@ekklesia/contracts", VERSION));
    expect((error as Error).message).toContain("E503");
    expect((error as Error).message).not.toContain(TOKEN);

    await npm.behave({ stage: "no-id" });
    await expect(stagePackageTrain(options)).rejects.toMatchObject({ code: "PUBLISH_FAILED" });

    await npm.behave({ stage: "E409" });
    const conflict = await stagePackageTrain(options).catch((caught: unknown) => caught);
    expect(conflict).toMatchObject({ code: "STAGE_CONFLICT" });
    // The evidence does not record it, so once rejected, running again stages it: naming it in
    // restage would be refused (#139).
    expect((conflict as Error).message).toContain("reject it, and run again");
    expect((conflict as Error).message).not.toContain("run again naming");

    // npm refused, and the version is now public from a submission this release never recorded.
    const raced = await stagingSetup();
    await raced.npm.behave({ stage: "E409" });
    let published = false;
    const racing = {
      ...raced.options,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        if (raced.npm.calls().length > 0 && !published) {
          published = true;
          await raced.registry.publishTrain(
            raced.directory,
            (name) => name === "@ekklesia/contracts",
          );
        }
        return raced.registry.fetch(input, init);
      }) as typeof fetch,
    };
    const racedError = await stagePackageTrain(racing).catch((caught: unknown) => caught);
    expect(racedError).toMatchObject({ code: "STAGE_CONFLICT" });
    expect((racedError as Error).message).toContain("did not record");
    void registry;
  });

  it("reads the registry with no credential", async () => {
    const { options, registry } = await stagingSetup();
    await stagePackageTrain(options);
    expect(registry.requests.length).toBeGreaterThan(0);
    expect(registry.requests.every((request) => request.authorization === undefined)).toBe(true);
  });
});

describe("waiting for approval", () => {
  async function staged() {
    const setup = await stagingSetup();
    const evidence = await stagePackageTrain(setup.options);
    let clock = 0;
    const base = {
      evidence,
      fetch: setup.registry.fetch,
      intervalMs: 1000,
      now: () => clock,
      registry: REGISTRY,
      releaseDirectory: setup.directory,
      revision: REVISION,
      sleep: async (ms: number) => {
        clock += ms;
      },
      version: VERSION,
    };
    return { ...setup, base, evidence };
  }

  it("judges every package on its own, and completes when each is public with the sealed bytes", async () => {
    const { base, directory, registry } = await staged();
    await registry.publishTrain(directory, (name) => ORDER.indexOf(name) < 5);
    let polls = 0;
    const result = await awaitPackageTrain({
      ...base,
      sleep: async (ms) => {
        polls += 1;
        await base.sleep(ms);
        if (polls === 2) await registry.publishTrain(directory, (name) => ORDER.indexOf(name) >= 5);
      },
      timeoutMs: 60_000,
    });
    expect(result.complete).toBe(true);
    expect(result.waiting).toEqual([]);
    expect(result.evidence.packages.every((entry) => entry.state === "published")).toBe(true);
    // The stage IDs stay with the published versions.
    expect(result.evidence.packages.map((entry) => entry.stageId)).toEqual(
      base.evidence.packages.map((entry) => entry.stageId),
    );
    expect(polls).toBe(2);
  });

  it("ends at the limit without failing, naming what still waits, after a partial approval", async () => {
    const { base, directory, registry } = await staged();
    await registry.publishTrain(directory, (name) => name !== "@ekklesia/ui");
    const result = await awaitPackageTrain({ ...base, timeoutMs: 5_000 });
    expect(result.complete).toBe(false);
    expect(result.waiting).toEqual(["@ekklesia/ui"]);
    expect(result.evidence.packages.filter((entry) => entry.state === "staged")).toHaveLength(1);
  });

  it("refuses evidence that does not cover the train, and stops at other bytes", async () => {
    const { base, registry } = await staged();
    await expect(
      awaitPackageTrain({
        ...base,
        evidence: { ...base.evidence, packages: base.evidence.packages.slice(1) },
        timeoutMs: 1,
      }),
    ).rejects.toMatchObject({ code: "INVALID_EVIDENCE" });
    registry.publish("@ekklesia/ui", VERSION, tarball({ "package.json": "{}" }));
    await expect(awaitPackageTrain({ ...base, timeoutMs: 1 })).rejects.toMatchObject({
      code: "BURNED_VERSION",
    });
  });
});

describe("verifying", () => {
  async function published() {
    const registry = new StandInRegistry();
    const directory = await releaseDirectory();
    await registry.publishTrain(directory);
    const options = {
      fetch: registry.fetch,
      now: () => new Date("2026-12-04T00:00:00Z"),
      registry: REGISTRY,
      releaseDirectory: directory,
      revision: REVISION,
      version: VERSION,
    };
    return { directory, options, registry };
  }

  it("records every package verified byte for byte and readable by anyone, and no secret", async () => {
    const { options, registry } = await published();
    const record = await verifyPackageTrain(options);
    expect(record.publicationRecord).toBe(2);
    expect(record.verifiedAt).toBe("2026-12-04T00:00:00.000Z");
    expect(record.packages.map((entry) => entry.name)).toEqual(ORDER);
    for (const entry of record.packages) {
      expect(entry.registry.sha256).toBe(entry.artifact.sha256);
      expect(entry.registry.integrity).toBe(entry.artifact.integrity);
      expect(entry.registry.publicRead).toBe(true);
      expect(isUnderRegistry(entry.registry.tarball, REGISTRY)).toBe(true);
    }
    expect(registry.requests.every((request) => request.authorization === undefined)).toBe(true);
  });

  it("fails when any package is missing, or its metadata is not the package's", async () => {
    const missing = await published();
    missing.registry.packages.delete("@ekklesia/ui");
    const error = await verifyPackageTrain(missing.options).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "VERIFICATION_FAILED" });
    expect((error as PublicationError).problems.join(" ")).toContain("@ekklesia/ui");

    const altered = await published();
    const entry = altered.registry.packages.get("@ekklesia/ui")?.versions.get(VERSION);
    if (entry !== undefined) entry.meta = { dependencies: { "@ekklesia/design-tokens": "0.0.1" } };
    await expect(verifyPackageTrain(altered.options)).rejects.toMatchObject({
      code: "VERIFICATION_FAILED",
    });
  });
});

describe("moving the final tag (ADR 0108 §7, option A)", () => {
  it("moves latest for a full release and next for a pre-release, forward only", () => {
    expect([finalTag(false), finalTag(true)]).toEqual([RELEASE_TAG, PRERELEASE_TAG]);
    expect([RELEASE_TAG, PRERELEASE_TAG]).toEqual(["latest", "next"]);
    expect(tagDecision(undefined, "0.2.11")).toBe("move");
    expect(tagDecision(PLACEHOLDER_VERSION, "0.2.11")).toBe("move");
    expect(tagDecision("0.2.10", "0.2.11")).toBe("move");
    expect(tagDecision("0.2.11", "0.2.11")).toBe("already-current");
    expect(tagDecision("0.3.0", "0.2.11")).toBe("kept-newer");
  });

  it("is settled only when the final tag is on this version or a newer one, and the other tag is not on it", () => {
    // A pre-release: `latest` stays on the placeholder (or a full release), never on the pre-release.
    expect(tagsSettled({ latest: PLACEHOLDER_VERSION, next: "0.2.11" }, "0.2.11", true)).toBe(true);
    expect(tagsSettled({ latest: "0.2.10", next: "0.2.12" }, "0.2.11", true)).toBe(true);
    expect(tagsSettled({ latest: "0.2.11", next: "0.2.11" }, "0.2.11", true)).toBe(false);
    expect(tagsSettled({ latest: PLACEHOLDER_VERSION }, "0.2.11", true)).toBe(false);
    expect(tagsSettled({ latest: PLACEHOLDER_VERSION, next: "0.2.10" }, "0.2.11", true)).toBe(
      false,
    );
    // A full release: `latest` moves off the placeholder, and `next` never names it.
    expect(tagsSettled({ latest: "0.3.0", next: "0.2.11" }, "0.3.0", false)).toBe(true);
    expect(tagsSettled({ latest: "0.3.0", next: "0.3.0" }, "0.3.0", false)).toBe(false);
    expect(tagsSettled({ latest: PLACEHOLDER_VERSION }, "0.3.0", false)).toBe(false);
  });

  async function promotable(prepare?: (registry: StandInRegistry) => void) {
    const npm = await standInNpm();
    const registry = new StandInRegistry(npm.calls);
    const directory = await releaseDirectory();
    for (const entry of PUBLIC_PACKAGES) registry.placeholder(entry.name);
    await registry.publishTrain(directory);
    prepare?.(registry);
    const options = {
      auth: { kind: "token", token: TOKEN } as NpmAuth,
      environment: { PATH: process.env.PATH ?? "" },
      fetch: registry.fetch,
      npmCli: npm.npmCli,
      now: () => new Date("2026-12-04T00:00:00Z"),
      registry: REGISTRY,
      releaseDirectory: directory,
      revision: REVISION,
      version: VERSION,
    };
    return { npm, options, registry };
  }

  it("a full release moves latest, deprecates the staging placeholders once, and a rerun changes nothing", async () => {
    const { npm, options } = await promotable();
    const record = await promotePackageTrain({
      ...options,
      deprecatePlaceholders: true,
      prerelease: false,
    });
    expect(record.promotionRecord).toBe(1);
    expect(record.prerelease).toBe(false);
    expect(
      record.packages.map((entry) => [
        entry.tag,
        entry.outcome,
        entry.tagVersion,
        entry.latestVersion,
        entry.placeholder,
      ]),
    ).toEqual(ORDER.map(() => ["latest", "moved", VERSION, VERSION, "deprecated"]));
    const calls = npm.calls().map((call) => call.argv);
    expect(calls.filter((argv) => argv[0] === "dist-tag")).toEqual(
      ORDER.map((name) => ["dist-tag", "add", `${name}@${VERSION}`, "latest"]),
    );
    expect(calls.filter((argv) => argv[0] === "deprecate")).toEqual(
      ORDER.map((name) => ["deprecate", `${name}@${PLACEHOLDER_VERSION}`, PLACEHOLDER_DEPRECATION]),
    );

    const rerun = await promotePackageTrain({
      ...options,
      deprecatePlaceholders: true,
      prerelease: false,
    });
    expect(rerun.packages.map((entry) => [entry.outcome, entry.placeholder])).toEqual(
      ORDER.map(() => ["already-current", "already-deprecated"]),
    );
    expect(npm.calls()).toHaveLength(calls.length);
  });

  it("a pre-release moves next only, and leaves latest on the deprecated placeholder", async () => {
    const { npm, options } = await promotable();
    const record = await promotePackageTrain({
      ...options,
      deprecatePlaceholders: true,
      prerelease: true,
    });
    expect(record.prerelease).toBe(true);
    expect(
      record.packages.map((entry) => [
        entry.tag,
        entry.outcome,
        entry.tagVersion,
        entry.latestVersion,
        entry.placeholder,
      ]),
    ).toEqual(ORDER.map(() => ["next", "moved", VERSION, PLACEHOLDER_VERSION, "deprecated"]));
    const calls = npm.calls().map((call) => call.argv);
    expect(calls.filter((argv) => argv[0] === "dist-tag")).toEqual(
      ORDER.map((name) => ["dist-tag", "add", `${name}@${VERSION}`, "next"]),
    );
    expect(PLACEHOLDER_DEPRECATION).toContain("@next");

    const rerun = await promotePackageTrain({
      ...options,
      deprecatePlaceholders: true,
      prerelease: true,
    });
    expect(rerun.packages.map((entry) => [entry.outcome, entry.placeholder])).toEqual(
      ORDER.map(() => ["already-current", "already-deprecated"]),
    );
    expect(npm.calls()).toHaveLength(calls.length);
  });

  it("refuses to finish while latest names the pre-release, whatever put it there", async () => {
    const { options } = await promotable((stand) => {
      for (const name of ORDER) {
        const entry = stand.packages.get(name);
        if (entry !== undefined) entry.tags.latest = VERSION;
      }
    });
    const error = await promotePackageTrain({
      ...options,
      auth: { kind: "oidc" },
      prerelease: true,
      settle: { attempts: 1, intervalMs: 1, sleep: async () => {} },
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "TAGS_NOT_CONVERGED" });
    expect((error as PublicationError).problems).toHaveLength(9);
  });

  it("leaves a tag behind a newer version alone, and keeps an undeprecated placeholder it may not touch", async () => {
    const prerelease = await promotable((registry) => {
      for (const name of ORDER) {
        registry.publish(
          name,
          "0.1.3",
          tarball({ "package.json": JSON.stringify({ name, version: "0.1.3" }) }),
          "next",
        );
      }
    });
    const record = await promotePackageTrain({
      ...prerelease.options,
      auth: { kind: "oidc" },
      prerelease: true,
    });
    expect(
      record.packages.map((entry) => [
        entry.outcome,
        entry.tagVersion,
        entry.latestVersion,
        entry.placeholder,
      ]),
    ).toEqual(ORDER.map(() => ["kept-newer", "0.1.3", PLACEHOLDER_VERSION, "kept"]));
    expect(prerelease.npm.calls()).toEqual([]);

    const newer = await promotable((registry) => {
      for (const name of ORDER) {
        registry.publish(
          name,
          "0.1.5",
          tarball({ "package.json": JSON.stringify({ name, version: "0.1.5" }) }),
          "latest",
        );
      }
    });
    const kept = await promotePackageTrain({ ...newer.options, prerelease: false });
    expect(
      kept.packages.every(
        (entry) => entry.outcome === "kept-newer" && entry.latestVersion === "0.1.5",
      ),
    ).toBe(true);
    expect(newer.npm.calls()).toEqual([]);
  });

  it("moves nothing unless every package is published as sealed, and fails when latest does not converge", async () => {
    const incomplete = await promotable((registry) => {
      registry.packages.get("@ekklesia/ui")?.versions.delete(VERSION);
    });
    await expect(
      promotePackageTrain({ ...incomplete.options, prerelease: false }),
    ).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    expect(incomplete.npm.calls()).toEqual([]);

    const ignored = await promotable((registry) => {
      registry.ignoreTags = true;
    });
    let sleeps = 0;
    const error = await promotePackageTrain({
      ...ignored.options,
      prerelease: false,
      settle: {
        attempts: 3,
        intervalMs: 1,
        sleep: async () => {
          sleeps += 1;
        },
      },
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "TAGS_NOT_CONVERGED" });
    expect((error as PublicationError).problems).toHaveLength(9);
    expect(sleeps).toBe(2);

    // A registry whose reads lag its writes converges on a later read.
    const lagging = await promotable((registry) => {
      registry.ignoreTags = true;
    });
    const settled = await promotePackageTrain({
      ...lagging.options,
      prerelease: false,
      settle: {
        attempts: 3,
        intervalMs: 1,
        sleep: async () => {
          lagging.registry.ignoreTags = false;
        },
      },
    });
    expect(settled.packages.every((entry) => entry.latestVersion === VERSION)).toBe(true);

    const refused = await promotable();
    await refused.npm.behave({ distTag: "E403" });
    const failure = await promotePackageTrain({ ...refused.options, prerelease: false }).catch(
      (caught: unknown) => caught,
    );
    expect(failure).toMatchObject({ code: "PUBLISH_FAILED" });
    expect((failure as Error).message).not.toContain(TOKEN);
  });
});

describe("the train's status", () => {
  it("says whether any package is public, for abandoning a release only while none is", async () => {
    const registry = new StandInRegistry();
    const directory = await releaseDirectory();
    const options = {
      fetch: registry.fetch,
      registry: REGISTRY,
      releaseDirectory: directory,
      version: VERSION,
    };
    for (const entry of PUBLIC_PACKAGES) registry.placeholder(entry.name);
    expect((await packageTrainStatus(options)).anyPublic).toBe(false);
    await registry.publishTrain(directory, (name) => name === "@ekklesia/ui");
    const status = await packageTrainStatus(options);
    expect(status.anyPublic).toBe(true);
    expect(status.packages.filter((entry) => entry.published).map((entry) => entry.name)).toEqual([
      "@ekklesia/ui",
    ]);
  });
});

describe("the artifact npm is given", () => {
  it("resolves a relative, nested release to absolute artifact paths when it loads the train", async () => {
    // The release where the Actions artifact puts it, named relatively from the current directory.
    const workspace = await temporary("ekklesia-workspace-");
    const absolute = path.join(workspace, "package-train", `ekklesia-packages-${VERSION}`);
    await mkdir(path.dirname(absolute), { recursive: true });
    await cp(await releaseDirectory(), absolute, { recursive: true });
    const relative = path.relative(process.cwd(), absolute);
    expect(path.isAbsolute(relative)).toBe(false);
    const train = await loadReleaseTrain(relative, { revision: REVISION, version: VERSION });
    for (const local of train.packages) {
      expect(local.path).toBe(path.join(absolute, local.entry.file));
      expect((await readFile(local.path)).equals(local.data)).toBe(true);
    }
    const npm = await standInNpm();
    const registry = new StandInRegistry(npm.calls);
    await stagePackageTrain({
      auth: { kind: "token", token: TOKEN },
      environment: { PATH: process.env.PATH ?? "" },
      fetch: registry.fetch,
      npmCli: npm.npmCli,
      registry: REGISTRY,
      releaseDirectory: relative,
      version: VERSION,
    });
    for (const call of npm.calls()) {
      expect(path.isAbsolute(call.argv[2] ?? "")).toBe(true);
      expect(call.exists).toBe(true);
    }
  });
});

describe("what the publisher may do to a registry", () => {
  it("only stages, moves a dist-tag, and deprecates the staging placeholder: never publishes directly, unpublishes, or overwrites", async () => {
    // Code only: the tool's comments may say what it never does.
    const source = (
      await readFile(path.join(repositoryRoot, "scripts/publish-package-train.ts"), "utf8")
    )
      .replace(/\/\*[\s\S]*?\*\//gu, "")
      .replace(/^\s*\/\/.*$/gmu, "");
    expect(source).not.toMatch(
      /unpublish|"DELETE"|method:\s*"(?:PUT|DELETE|POST)"|-rev\/|--force/u,
    );
    const npmCommands = [...source.matchAll(/run\(\[\s*"([a-z-]+)"/gu)].map((match) => match[1]);
    expect([...new Set(npmCommands)].sort()).toEqual(["deprecate", "dist-tag", "stage"]);
    expect(source).toMatch(/run\(\[\s*"stage",\s*"publish",/u);
    expect(source).toMatch(/\["dist-tag", "add",/u);
    // The only version ever deprecated is npm's staging placeholder.
    expect([...source.matchAll(/npm\.deprecate\(([^)]*)\)/gu)].map((match) => match[1])).toEqual([
      "name, PLACEHOLDER_VERSION, PLACEHOLDER_DEPRECATION",
    ]);
  });
});

describe("when the real registry can be written to", () => {
  type Step = { name?: string; run?: string; env?: Record<string, string>; uses?: string };
  type Workflow = {
    on: Record<string, unknown>;
    jobs: Record<
      string,
      {
        if?: string;
        needs?: string | string[];
        permissions?: Record<string, string>;
        steps: Step[];
      }
    >;
  };
  const workflow = async (file: string) =>
    parse(await readFile(path.join(repositoryRoot, ".github/workflows", file), "utf8")) as Workflow;

  it("never from CI: no pull request or push job holds a registry secret or runs the tool", async () => {
    const ci = (
      await readFile(path.join(repositoryRoot, ".github/workflows/ci.yml"), "utf8")
    ).replace(/^\s*#.*$/gmu, "");
    expect(ci).not.toContain(STAGE_TOKEN_VARIABLE);
    expect(ci).not.toContain("secrets.");
    expect(ci).not.toContain("publish-package-train.ts");
    expect(ci).not.toContain("id-token");
    // CI stages only to the disposable registry its own job starts.
    expect(ci).toContain("bash scripts/test-package-publication.sh --release");
  });

  it("only by the Release Ekklesia workflow, from main, staging the train prepare proved", async () => {
    const release = await workflow("release.yml");
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
    const publish = release.jobs.publish;
    expect(publish?.if).toContain("github.ref == 'refs/heads/main'");
    // publish stages, approval waits, verify reads the registry anonymously, finalize promotes:
    // each only after publish, so only from main.
    for (const name of ["approval", "verify", "finalize"]) {
      expect(release.jobs[name]?.needs, name).toContain("publish");
    }
    const steps = ["publish", "approval", "verify", "finalize"]
      .flatMap((name) => release.jobs[name]?.steps ?? [])
      .filter((entry) => JSON.stringify(entry).includes("scripts/publish-package-train.ts"));
    // Only the steps that stage and promote hold the stage-only token; waiting and verifying need none.
    for (const step of steps) {
      const holds = step.env?.[STAGE_TOKEN_VARIABLE];
      if (/publish-package-train\.ts (?:stage|promote) /u.test(step.run ?? "")) {
        expect(holds, step.name).toBe(`\${{ secrets.${STAGE_TOKEN_VARIABLE} }}`);
      } else {
        expect(holds, step.name).toBeUndefined();
      }
    }
    const run = steps.map((step) => step.run ?? "").join("\n");
    for (const phase of ["stage", "await", "verify", "promote"]) {
      expect(run).toMatch(new RegExp(`publish-package-train\\.ts ${phase} `, "u"));
    }
    for (const option of ["--revision", "--manifest-sha256", "--classification", "--out"]) {
      expect(run).toContain(option);
    }
    expect(run).not.toContain("--allow-http");
    expect(run).not.toContain("--no-provenance");
    // A package is staged again only when the maintainer names it in the restage input (#139).
    expect(run.match(/--restage[^\n]*/gu)).toEqual(['--restage "$RESTAGE"); fi']);
  });
});
