// The publication tool (ADR 0053, ADR 0108 §5 to §9) with the real npm CLI, pinned by its published
// sha512, against the npm staging shim in front of a disposable, offline Verdaccio. Run only by
// scripts/test-package-publication.sh, which starts Verdaccio, registers its one publishing account,
// fetches npm and builds or receives a release; never against a real registry.
//
// Verdaccio keeps every version for the whole suite, as npm's registry does, so each scenario
// publishes a train of its own version, in an order that keeps `latest` meaningful.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspectStaged, maintainerNpm, RELEASE_REPOSITORY } from "../scripts/inspect-staged.ts";
import { FakeGitHub } from "../scripts/lib/fake-github/server.ts";
import { NpmStagingShim } from "../scripts/lib/npm-staging/shim.ts";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import {
  awaitPackageTrain,
  DEFAULT_STAGING_TAG,
  EXIT_WAITING,
  loadReleaseTrain,
  type NpmAuth,
  PLACEHOLDER_DEPRECATION,
  PLACEHOLDER_VERSION,
  PRERELEASE_TAG,
  packageTrainStatus,
  packumentUrl,
  promotePackageTrain,
  STAGE_TOKEN_VARIABLE,
  type StagingEvidence,
  stagePackageTrain,
  verifyPackageTrain,
} from "../scripts/publish-package-train.ts";
import {
  checkProvenance,
  EKKLESIA_RELEASE_IDENTITY,
  npmRoot,
  pinnedSigstore,
  SLSA_PROVENANCE_V1,
} from "../scripts/verify-provenance.ts";
import { writeReleaseDirectory } from "./package-train-fixture.ts";

const execFileAsync = promisify(execFile);

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(
      `${name} is required: run this suite with scripts/test-package-publication.sh.`,
    );
  }
  return value;
}

const upstream = required("EKKLESIA_TEST_VERDACCIO_ORIGIN");
const upstreamToken = required("EKKLESIA_TEST_VERDACCIO_TOKEN");
const npmCli = required("EKKLESIA_TEST_NPM_CLI");
const realRelease = required("EKKLESIA_TEST_RELEASE");

const REVISION = "86ae907f59458508e3277666cdd214f5bd7c1078";
const REPOSITORY = "example-org/example";
const NAMES = PUBLIC_PACKAGES.map((entry) => entry.name);

let github: FakeGitHub;
let shim: NpmStagingShim;
let registry: string;
let maintainer: { token: string; otp: string };
let bootstrap: string;
const scratch: string[] = [];

beforeAll(async () => {
  github = new FakeGitHub();
  const origins = await github.start();
  github.createRepository({ owner: "example-org", name: "example", visibility: "private" });
  const configuration = (await (
    await fetch(`${origins.actions}/.well-known/openid-configuration`)
  ).json()) as { issuer: string; jwks_uri: string };
  shim = new NpmStagingShim({
    upstream,
    upstreamToken,
    oidc: { issuer: configuration.issuer, jwksUrl: configuration.jwks_uri },
  });
  registry = `${await shim.start()}/`;
  maintainer = shim.addMaintainer("maintainer");
  bootstrap = shim.issueStageOnlyToken("bootstrap", "@ekklesia");
});

afterAll(async () => {
  await shim?.stop();
  await github?.stop();
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

async function temporary(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  scratch.push(directory);
  return directory;
}

/** A whole, valid train of the nine package names at `version`. */
async function syntheticTrain(version: string, variant?: string): Promise<string> {
  return writeReleaseDirectory(await temporary(`ekklesia-train-${version}-`), {
    revision: REVISION,
    version,
    ...(variant === undefined ? {} : { variant }),
  });
}

/** A GitHub Actions job of the release workflow, as npm's trusted publishing sees one. */
function releaseJob(): Record<string, string> {
  const job = github.issueJobCredentials({
    repository: REPOSITORY,
    contents: "read",
    claims: { environment: "release" },
  });
  return {
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: job.idTokenRequestToken,
    ACTIONS_ID_TOKEN_REQUEST_URL: job.idTokenRequestUrl,
    GITHUB_ACTIONS: "true",
    PATH: process.env.PATH ?? "",
  };
}

function options(directory: string, version: string) {
  return { allowHttp: true, registry, releaseDirectory: directory, revision: REVISION, version };
}

const withToken = (): NpmAuth => ({ kind: "token", token: bootstrap });
const tokenEnvironment = () => ({ PATH: process.env.PATH ?? "" });

/** Stages with npm itself; provenance needs a real Sigstore, which a disposable registry lacks. */
function stage(
  directory: string,
  version: string,
  extra: Partial<Parameters<typeof stagePackageTrain>[0]> = {},
) {
  return stagePackageTrain({
    ...options(directory, version),
    auth: withToken(),
    environment: tokenEnvironment(),
    npmCli,
    provenance: false,
    ...extra,
  });
}

/** The maintainer, signed in to npm with two-factor authentication, approves or rejects. */
async function decide(stageId: string, decision: "approve" | "reject"): Promise<number> {
  const response = await fetch(
    `${registry}-/stage/${stageId}${decision === "approve" ? "/approve" : ""}`,
    {
      headers: { authorization: `Bearer ${maintainer.token}`, "npm-otp": maintainer.otp },
      method: decision === "approve" ? "POST" : "DELETE",
    },
  );
  await response.arrayBuffer();
  return response.status;
}

async function approveAll(evidence: StagingEvidence, except: readonly string[] = []) {
  for (const entry of evidence.packages) {
    if (entry.state !== "staged" || except.includes(entry.name)) continue;
    expect(await decide(entry.stageId as string, "approve"), entry.name).toBe(200);
  }
}

async function packument(name: string) {
  const response = await fetch(packumentUrl(registry, name));
  expect(response.status).toBe(200);
  return (await response.json()) as {
    "dist-tags": Record<string, string>;
    versions: Record<string, { deprecated?: string; dist: { tarball: string } }>;
  };
}

/** Every write anyone made to the registry so far. */
function writes(): number {
  return shim.events().filter((event) => event.method !== "GET").length;
}

const waitBriefly = { intervalMs: 50, timeoutMs: 300 };

/**
 * What a module author gets from `npm install` (npm 11.21.3, the pinned CLI) or `pnpm add` for one
 * spec of `@ekklesia/module-sdk`, in a fresh project whose `.npmrc` points the scope at the
 * registry: the commands the module guide documents (docs/module-development/README.md, "Choosing
 * a version").
 */
async function installs(tool: "npm" | "pnpm", spec: string): Promise<string> {
  const project = await temporary(`ekklesia-consumer-${tool}-`);
  await writeFile(
    path.join(project, "package.json"),
    JSON.stringify({ name: "consumer", private: true, version: "1.0.0" }),
  );
  await writeFile(path.join(project, ".npmrc"), `@ekklesia:registry=${registry}\n`);
  const environment = { HOME: project, PATH: process.env.PATH ?? "" };
  const target = `@ekklesia/module-sdk${spec}`;
  if (tool === "npm") {
    await execFileAsync(
      process.execPath,
      [npmCli, "install", target, "--cache", path.join(project, ".npm"), "--ignore-scripts"].concat(
        ["--no-audit", "--no-fund"],
      ),
      { cwd: project, env: environment },
    );
  } else {
    await execFileAsync(
      "pnpm",
      ["add", target, "--store-dir", path.join(project, ".store"), "--ignore-scripts"].concat([
        "--config.minimum-release-age=0",
      ]),
      { cwd: project, env: environment },
    );
  }
  const installed = JSON.parse(
    await readFile(path.join(project, "node_modules/@ekklesia/module-sdk/package.json"), "utf8"),
  ) as { version: string };
  return installed.version;
}

describe("the first publication, with the stage-only token", () => {
  const version = "1.0.0";
  let directory: string;
  let evidence: StagingEvidence;

  it("stages the whole train, resumes after an interruption without staging anything twice, and makes nothing public", async () => {
    directory = await syntheticTrain(version);
    const kept: StagingEvidence[] = [];
    await expect(
      stage(directory, version, {
        hooks: {
          beforeStage: (_name, index) => {
            if (index === 4) throw new Error("runner lost");
          },
          evidence: (value) => void kept.push(value),
        },
      }),
    ).rejects.toThrow("runner lost");
    const interrupted = kept.at(-1) as StagingEvidence;
    expect(interrupted.packages).toHaveLength(4);

    evidence = await stage(directory, version, { evidence: interrupted });
    expect(evidence.packages).toHaveLength(9);
    expect(evidence.packages.every((entry) => entry.state === "staged")).toBe(true);
    expect(evidence.packages.slice(0, 4)).toEqual(interrupted.packages);
    const pending = shim.stages().filter((entry) => entry.version === version);
    expect(pending.map((entry) => entry.status)).toEqual(Array(9).fill("pending"));
    expect(new Set(pending.map((entry) => entry.packageName)).size).toBe(9);
    expect(pending.every((entry) => entry.tag === DEFAULT_STAGING_TAG)).toBe(true);
    expect(pending.every((entry) => entry.actorType === "token")).toBe(true);

    // Staging made each package exist only as npm's placeholder.
    expect((await packageTrainStatus(options(directory, version))).anyPublic).toBe(false);
    for (const name of NAMES) {
      expect(Object.keys((await packument(name)).versions)).toEqual([PLACEHOLDER_VERSION]);
    }
    await expect(verifyPackageTrain(options(directory, version))).rejects.toMatchObject({
      code: "VERIFICATION_FAILED",
    });
  });

  it("waits through a partial approval, and completes once every package is approved", async () => {
    const [failing] = evidence.packages;
    shim.failApproval(failing?.stageId as string);
    expect(await decide(failing?.stageId as string, "approve")).toBe(500);
    await approveAll(evidence, [failing?.name as string, "@ekklesia/ui"]);
    const partial = await awaitPackageTrain({
      ...options(directory, version),
      evidence,
      ...waitBriefly,
    });
    expect(partial.complete).toBe(false);
    expect(partial.waiting).toEqual([failing?.name, "@ekklesia/ui"]);
    expect((await packageTrainStatus(options(directory, version))).anyPublic).toBe(true);
    // Nothing is promoted while any package still waits.
    const before = writes();
    await expect(
      promotePackageTrain({
        ...options(directory, version),
        auth: withToken(),
        environment: tokenEnvironment(),
        npmCli,
        prerelease: false,
      }),
    ).rejects.toMatchObject({ code: "VERIFICATION_FAILED" });
    expect(writes()).toBe(before);

    expect(await decide(failing?.stageId as string, "approve")).toBe(200);
    await approveAll(partial.evidence, [failing?.name as string]);
    const done = await awaitPackageTrain({
      ...options(directory, version),
      evidence: partial.evidence,
      ...waitBriefly,
    });
    expect(done.complete).toBe(true);
    evidence = done.evidence;
  });

  it("verifies every package byte for byte, read anonymously from the registry", async () => {
    const record = await verifyPackageTrain(options(directory, version));
    expect(record.packages).toHaveLength(9);
    const train = await loadReleaseTrain(directory, { revision: REVISION, version });
    for (const entry of record.packages) {
      const local = train.packages.find((candidate) => candidate.entry.name === entry.name);
      expect(entry.registry.sha256).toBe(local?.entry.sha256);
      const tarball = await fetch(entry.registry.tarball);
      expect(Buffer.from(await tarball.arrayBuffer()).equals(local?.data as Buffer)).toBe(true);
    }
  });

  // The first publication is a pre-release, as 0.2.11 is by default: the classification is the
  // maintainer's input from the signed release manifest, never derived from the version.
  it("moves next for a pre-release, leaves latest on the deprecated placeholder, and a rerun writes nothing", async () => {
    const promote = () =>
      promotePackageTrain({
        ...options(directory, version),
        auth: withToken(),
        deprecatePlaceholders: true,
        environment: tokenEnvironment(),
        npmCli,
        prerelease: true,
      });
    const record = await promote();
    expect(record.packages.map((entry) => [entry.tag, entry.outcome, entry.latestVersion])).toEqual(
      record.packages.map(() => [PRERELEASE_TAG, "moved", PLACEHOLDER_VERSION]),
    );
    expect(record.packages.every((entry) => entry.placeholder === "deprecated")).toBe(true);
    for (const name of NAMES) {
      const document = await packument(name);
      expect(document["dist-tags"].latest).toBe(PLACEHOLDER_VERSION);
      expect(document["dist-tags"].next).toBe(version);
      expect(document["dist-tags"][DEFAULT_STAGING_TAG]).toBe(version);
      expect(document.versions[PLACEHOLDER_VERSION]?.deprecated).toBe(PLACEHOLDER_DEPRECATION);
      expect(document.versions[version]?.deprecated).toBeUndefined();
    }
    const before = writes();
    const rerun = await promote();
    expect(rerun.packages.map((entry) => [entry.outcome, entry.placeholder])).toEqual(
      rerun.packages.map(() => ["already-current", "already-deprecated"]),
    );
    expect(writes()).toBe(before);
  });

  it("installs the pre-release by exact version, by @next and by a range, with npm and pnpm, while latest names the placeholder", async () => {
    const [
      npmExact,
      npmNext,
      npmRange,
      npmBare,
      npmLatest,
      pnpmExact,
      pnpmNext,
      pnpmRange,
      pnpmBare,
    ] = await Promise.all([
      installs("npm", `@${version}`),
      installs("npm", "@next"),
      installs("npm", "@^1.0.0"),
      installs("npm", ""),
      installs("npm", "@latest"),
      installs("pnpm", `@${version}`),
      installs("pnpm", "@next"),
      installs("pnpm", "@>=1.0.0 <2.0.0"),
      installs("pnpm", ""),
    ]);
    // An ordinary numeric version is selectable by an exact version, by `next` and by any range
    // that includes it, wherever `latest` is.
    expect([npmExact, npmNext, npmRange, pnpmExact, pnpmNext, pnpmRange]).toEqual(
      Array(6).fill(version),
    );
    // With no version: npm passes over a deprecated `latest` to the newest version that is not
    // deprecated; pnpm takes `latest` itself. Asking for `latest` gets the placeholder.
    expect([npmBare, pnpmBare, npmLatest]).toEqual([
      version,
      PLACEHOLDER_VERSION,
      PLACEHOLDER_VERSION,
    ]);
  });

  it("stops at a spent version: the same version with other bytes is never staged", async () => {
    const other = await syntheticTrain(version, "rebuilt");
    const before = writes();
    await expect(stage(other, version)).rejects.toMatchObject({ code: "BURNED_VERSION" });
    await expect(verifyPackageTrain(options(other, version))).rejects.toMatchObject({
      code: "BURNED_VERSION",
    });
    expect(writes()).toBe(before);
  });

  it("can do nothing once the bootstrap token is revoked", async () => {
    shim.revokeToken(bootstrap);
    const next = await syntheticTrain("1.0.1");
    await expect(stage(next, "1.0.1")).rejects.toMatchObject({ code: "PUBLISH_FAILED" });
    expect(shim.stages().filter((entry) => entry.version === "1.0.1")).toEqual([]);
  });
});

describe("later releases, with trusted publishing", () => {
  beforeAll(() => {
    for (const name of NAMES) {
      shim.setTrustedPublisher(name, {
        environment: "release",
        repository: REPOSITORY,
        workflow: "release.yml",
      });
    }
  });

  const oidc = () => ({ auth: { kind: "oidc" } as NpmAuth, environment: releaseJob() });

  async function release(version: string, prerelease: boolean) {
    const directory = await syntheticTrain(version);
    const evidence = await stage(directory, version, oidc());
    expect(
      shim
        .stages()
        .filter((entry) => entry.version === version)
        .map((entry) => entry.actorType),
    ).toEqual(Array(9).fill("oidc"));
    await approveAll(evidence);
    const waited = await awaitPackageTrain({
      ...options(directory, version),
      evidence,
      ...waitBriefly,
    });
    expect(waited.complete).toBe(true);
    await verifyPackageTrain(options(directory, version));
    return promotePackageTrain({ ...options(directory, version), ...oidc(), npmCli, prerelease });
  }

  it("stages, approves, and moves latest off the placeholder at the first full release, with no token at all", async () => {
    const record = await release("1.1.0", false);
    expect(
      record.packages.map((entry) => [
        entry.tag,
        entry.outcome,
        entry.latestVersion,
        entry.placeholder,
      ]),
    ).toEqual(record.packages.map(() => ["latest", "moved", "1.1.0", "already-deprecated"]));
    // `next` stays on the newest pre-release; a full release never takes it.
    for (const name of NAMES) expect((await packument(name))["dist-tags"].next).toBe("1.0.0");
  });

  it("never moves latest to a pre-release, and neither tag back behind a newer version", async () => {
    const prerelease = await release("1.2.0", true);
    expect(
      prerelease.packages.map((entry) => [entry.tag, entry.outcome, entry.latestVersion]),
    ).toEqual(prerelease.packages.map(() => ["next", "moved", "1.1.0"]));
    const older = await release("1.0.5", false);
    expect(older.packages.map((entry) => [entry.outcome, entry.latestVersion])).toEqual(
      older.packages.map(() => ["kept-newer", "1.1.0"]),
    );
    const olderPrerelease = await release("1.1.5", true);
    expect(olderPrerelease.packages.map((entry) => [entry.outcome, entry.tagVersion])).toEqual(
      olderPrerelease.packages.map(() => ["kept-newer", "1.2.0"]),
    );
    for (const name of NAMES) {
      const tags = (await packument(name))["dist-tags"];
      expect([tags.latest, tags.next]).toEqual(["1.1.0", "1.2.0"]);
    }
  });

  it("stops at a submission it did not record, and stages again only what the maintainer rejected and named", async () => {
    const version = "1.3.0";
    const directory = await syntheticTrain(version);
    const first = await stage(directory, version, oidc());
    // The evidence is lost: npm refuses the pending version, and the tool says what to do.
    const conflict = await stage(directory, version, oidc()).catch((caught: unknown) => caught);
    expect(conflict).toMatchObject({ code: "STAGE_CONFLICT" });
    expect((conflict as Error).message).toContain("reject it, and run again");

    // Named in restage while npm still holds this release's own submission: npm refuses a second
    // one, and the tool says to reject it first (#139).
    const pending = await stage(directory, version, {
      ...oidc(),
      evidence: first,
      restage: ["@ekklesia/ui"],
    }).catch((caught: unknown) => caught);
    expect(pending).toMatchObject({ code: "STAGE_CONFLICT" });
    expect((pending as Error).message).toContain("still holds this release's submission");

    const ui = first.packages.find((entry) => entry.name === "@ekklesia/ui");
    expect(await decide(ui?.stageId as string, "reject")).toBe(200);
    const again = await stage(directory, version, {
      ...oidc(),
      evidence: first,
      restage: ["@ekklesia/ui"],
    });
    const restaged = again.packages.find((entry) => entry.name === "@ekklesia/ui");
    expect(restaged?.stageId).not.toBe(ui?.stageId);
    expect(again.packages.filter((entry) => entry.name !== "@ekklesia/ui")).toEqual(
      first.packages.filter((entry) => entry.name !== "@ekklesia/ui"),
    );
    await approveAll(again);
    const waited = await awaitPackageTrain({
      ...options(directory, version),
      evidence: again,
      ...waitBriefly,
    });
    expect(waited.complete).toBe(true);
  });
});

describe("the release workflow's own invocation", () => {
  it("runs each phase on the real train from the Actions artifact layout, by a relative path, and exits 75 while approval waits", async () => {
    const manifest = JSON.parse(
      await readFile(path.join(realRelease, "ekklesia-package-train.json"), "utf8"),
    ) as { version: string; source: { revision: string } };
    const train = await loadReleaseTrain(realRelease, {
      revision: manifest.source.revision,
      version: manifest.version,
    });
    // Exactly as .github/workflows/release.yml runs it: the artifact unpacked under
    // `release-prepared/package-train/` in the job's workspace.
    const workspace = await temporary("ekklesia-publish-workspace-");
    const name = path.basename(realRelease);
    await mkdir(path.join(workspace, "release-prepared", "package-train"), { recursive: true });
    await cp(realRelease, path.join(workspace, "release-prepared", "package-train", name), {
      recursive: true,
    });
    const common = [
      "--release",
      `release-prepared/package-train/${name}`,
      "--registry",
      registry,
      "--version",
      manifest.version,
      "--revision",
      manifest.source.revision,
      "--manifest-sha256",
      train.manifestSha256,
      "--allow-http",
    ];
    const job = releaseJob();
    const tool = async (phase: string, args: readonly string[]) => {
      try {
        const { stdout, stderr } = await execFileAsync(
          process.execPath,
          [path.resolve("scripts/publish-package-train.ts"), phase, ...common, ...args],
          { cwd: workspace, env: { ...job, [STAGE_TOKEN_VARIABLE]: "unused-token-value" } },
        );
        return { code: 0, stderr, stdout };
      } catch (error) {
        const failed = error as { code?: number; stdout?: string; stderr?: string };
        return { code: failed.code ?? 1, stderr: failed.stderr ?? "", stdout: failed.stdout ?? "" };
      }
    };
    const json = async (file: string) =>
      JSON.parse(await readFile(path.join(workspace, file), "utf8")) as Record<string, unknown>;

    const staged = await tool("stage", [
      "--auth",
      "oidc",
      "--no-provenance",
      "--npm-cli",
      npmCli,
      "--out",
      "staging-evidence.json",
    ]);
    expect(staged.code, staged.stderr).toBe(0);
    expect(staged.stdout).toContain("staging ekklesia-contracts-");
    expect(`${staged.stdout}${staged.stderr}`).not.toContain("unused-token-value");
    const evidence = (await json("staging-evidence.json")) as unknown as StagingEvidence;
    expect(evidence.packages.map((entry) => entry.state)).toEqual(Array(9).fill("staged"));

    const waitArgs = ["--evidence", "staging-evidence.json", "--out", "staging-evidence.json"];
    const waiting = await tool("await", [
      ...waitArgs,
      "--timeout-seconds",
      "1",
      "--interval-seconds",
      "1",
    ]);
    expect(waiting.code).toBe(EXIT_WAITING);
    expect(waiting.stdout).toContain("Still waiting for approval");

    await approveAll(evidence);
    const approved = await tool("await", [
      ...waitArgs,
      "--timeout-seconds",
      "5",
      "--interval-seconds",
      "1",
    ]);
    expect(approved.code, approved.stderr).toBe(0);
    const published = (await json("staging-evidence.json")) as unknown as StagingEvidence;
    expect(published.packages.map((entry) => entry.state)).toEqual(Array(9).fill("published"));

    const verified = await tool("verify", ["--out", "publication-record.json"]);
    expect(verified.code, verified.stderr).toBe(0);
    const record = await json("publication-record.json");
    expect(record.publicationRecord).toBe(2);
    expect(record.packageTrain).toEqual({
      manifestSha256: train.manifestSha256,
      revision: manifest.source.revision,
      version: manifest.version,
    });

    const status = await tool("status", ["--out", "status.json"]);
    expect(status.code).toBe(0);
    expect((await json("status.json")).anyPublic).toBe(true);

    // The train built from main states the development version: it is never promoted.
    const promoted = await tool("promote", [
      "--auth",
      "oidc",
      "--classification",
      "release",
      "--npm-cli",
      npmCli,
      "--out",
      "promotion-record.json",
    ]);
    expect(promoted.code).toBe(64);
    expect(promoted.stderr).toContain("is not a release version");
  });
});

describe("the maintainer's attended inspection (ADR 0108 §9)", () => {
  // Staged as a later release is: by the release job's trusted publishing (the bootstrap token is
  // revoked above).
  beforeAll(() => {
    for (const name of NAMES) {
      shim.setTrustedPublisher(name, {
        environment: "release",
        repository: REPOSITORY,
        workflow: "release.yml",
      });
    }
  });

  /** npm as the maintainer, signed in to the registry with their own configuration. */
  async function maintainerSession() {
    const home = await temporary("ekklesia-maintainer-");
    const url = new URL(registry);
    await writeFile(
      path.join(home, ".npmrc"),
      `registry=${registry}\n//${url.host}${url.pathname}:_authToken=${maintainer.token}\n`,
    );
    return maintainerNpm(npmCli, { HOME: home, PATH: process.env.PATH ?? "" });
  }

  it("lists and downloads with the real npm, says what to approve or reject, and decides nothing", async () => {
    const version = "1.4.0";
    const directory = await syntheticTrain(version);
    const evidence = await stage(directory, version, {
      auth: { kind: "oidc" } as NpmAuth,
      environment: releaseJob(),
    });
    const npm = await maintainerSession();
    const before = writes();
    const train = await loadReleaseTrain(directory, { revision: REVISION, version });
    // The release manifest the run sealed, and the evidence it kept, each with the SHA-256 the run's
    // summary states for it. The shim stands in for npm, which only a test may name.
    const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
    const manifest = Buffer.from(
      `${JSON.stringify({
        assets: [{ name: "ekklesia-package-train.json", sha256: train.manifestSha256, size: 1 }],
        base: "0".repeat(40),
        commit: REVISION,
        main: { ci: {}, rules: [{ type: "pull_request" }] },
        packages: train.packages.map((local) => ({
          integrity: local.entry.integrity,
          name: local.entry.name,
          version,
        })),
        prerelease: false,
        releaseManifest: 1,
        repository: RELEASE_REPOSITORY,
        tag: `v${version}`,
        version,
      })}\n`,
    );
    const inspect = (kept: unknown, options: { session?: typeof npm } = {}) => {
      const bytes = Buffer.from(`${JSON.stringify(kept)}\n`);
      return inspectStaged({
        evidence: bytes,
        evidenceSha256: sha256(bytes),
        manifest,
        manifestSha256: sha256(manifest),
        npm: options.session ?? npm,
        registry,
      });
    };

    const inspection = await inspect(evidence);
    expect(inspection.clean).toBe(true);
    expect(inspection.submissions.map((entry) => [entry.name, entry.verdict]).sort()).toEqual(
      NAMES.map((name) => [name, "approve"]).sort(),
    );
    for (const entry of inspection.submissions) {
      const local = train.packages.find((candidate) => candidate.entry.name === entry.name);
      expect(entry.integrity, entry.name).toBe(local?.entry.integrity);
    }
    // Inspection wrote nothing: no approval, no rejection.
    expect(writes()).toBe(before);

    // Evidence that names another stage for a package: the real submission says to reject, and
    // the recorded one is not pending. A rejected submission is no longer pending either.
    const contracts = evidence.packages.find((entry) => entry.name === "@ekklesia/contracts");
    const otherStage = {
      ...evidence,
      packages: evidence.packages.map((entry) =>
        entry.name === "@ekklesia/contracts"
          ? { ...entry, stageId: "00000000-0000-4000-8000-000000000000" }
          : entry,
      ),
    };
    const unrecorded = await inspect(otherStage);
    expect(unrecorded.clean).toBe(false);
    expect(unrecorded.submissions.find((entry) => entry.id === contracts?.stageId)?.verdict).toBe(
      "reject",
    );
    expect(unrecorded.notPending).toEqual(["@ekklesia/contracts"]);
    // Evidence that records other bytes than the sealed ones is refused outright.
    const tampered = {
      ...evidence,
      packages: evidence.packages.map((entry) =>
        entry.name === "@ekklesia/contracts"
          ? {
              ...entry,
              integrity: (train.packages[1] as { entry: { integrity: string } }).entry.integrity,
            }
          : entry,
      ),
    };
    await expect(inspect(tampered)).rejects.toMatchObject({ code: "INVALID_EVIDENCE" });
    const ui = evidence.packages.find((entry) => entry.name === "@ekklesia/ui");
    expect(await decide(ui?.stageId as string, "reject")).toBe(200);
    const afterReject = await inspect(evidence);
    expect(afterReject.notPending).toEqual(["@ekklesia/ui"]);
    expect(afterReject.clean).toBe(false);

    // Signed out, it says to sign in, and still decides nothing.
    const signedOut = maintainerNpm(npmCli, {
      HOME: await temporary("ekklesia-signed-out-"),
      PATH: process.env.PATH ?? "",
    });
    await expect(inspect(evidence, { session: signedOut })).rejects.toThrow(/npm login/u);

    for (const entry of evidence.packages) {
      if (entry.name !== "@ekklesia/ui") await decide(entry.stageId as string, "reject");
    }
  });
});

describe("npm provenance, verified with the Sigstore libraries inside the pinned npm (ADR 0108 §6)", () => {
  /** A real bundle npm made: sigstore@4.1.1, signed by the sigstore/sigstore-js release workflow. */
  const SIGSTORE_JS = {
    ownerId: "71096353",
    ref: "refs/heads/main",
    repository: "sigstore/sigstore-js",
    repositoryId: "495574555",
    runner: "github-hosted",
    server: "https://github.com",
    trigger: "push",
    workflowPath: ".github/workflows/release.yml",
  };
  const BUILD = {
    commit: "c1dc7d4778a450787fc72b083f2490ad02b714c6",
    identity: SIGSTORE_JS,
    run: { attempt: "1", id: "26312671957" },
  };
  const NPMJS = "https://registry.npmjs.org/";

  async function fixture() {
    return JSON.parse(
      await readFile(path.resolve("tests/fixtures/provenance/sigstore-4.1.1.json"), "utf8"),
    ) as { name: string; version: string; dist: Record<string, unknown>; attestations: unknown };
  }

  /** The trust root the pinned npm embeds for Sigstore's public-good instance. */
  async function embeddedTrustedRoot(): Promise<unknown> {
    const seeds = JSON.parse(
      await readFile(path.join(npmRoot(npmCli), "node_modules/@sigstore/tuf/seeds.json"), "utf8"),
    ) as Record<string, { targets: Record<string, string> }>;
    const target = seeds["https://tuf-repo-cdn.sigstore.dev"]?.targets["trusted_root.json"];
    return JSON.parse(Buffer.from(target as string, "base64").toString("utf8"));
  }

  async function check(
    change: {
      build?: typeof BUILD;
      attestations?: (document: {
        attestations: { predicateType: string; bundle: Record<string, unknown> }[];
      }) => void;
      trustedRoot?: (root: Record<string, unknown>) => void;
    } = {},
  ) {
    const data = await fixture();
    const attestations = structuredClone(data.attestations) as {
      attestations: { predicateType: string; bundle: Record<string, unknown> }[];
    };
    change.attestations?.(attestations);
    const trustedRoot = (await embeddedTrustedRoot()) as Record<string, unknown>;
    change.trustedRoot?.(trustedRoot);
    const verifier = await pinnedSigstore(npmCli, { kind: "fixed", trustedRoot });
    return checkProvenance({
      attestations,
      build: change.build ?? BUILD,
      registry: NPMJS,
      subject: { integrity: String(data.dist.integrity), name: data.name, version: data.version },
      verifier,
      version: { dist: data.dist },
    });
  }

  const provenanceOf = (document: {
    attestations: { predicateType: string; bundle: Record<string, unknown> }[];
  }) =>
    document.attestations.find((entry) => entry.predicateType === SLSA_PROVENANCE_V1)?.bundle as {
      dsseEnvelope: { payload: string; signatures: { sig: string }[] };
    };

  it("verifies a bundle npm made: signature, certificate chain and SCT, transparency log, identity and statement", async () => {
    const result = await check();
    expect(result.predicateType).toBe(SLSA_PROVENANCE_V1);
    expect(result.bundleSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.transparencyLogIndex).toMatch(/^\d+$/u);
  });

  it("refuses it for Ekklesia's release, another run, a changed statement, a changed signature, or another trust root", async () => {
    const refusals: Record<string, Parameters<typeof check>[0]> = {
      "Ekklesia's identity": {
        build: { ...BUILD, identity: { ...EKKLESIA_RELEASE_IDENTITY } as typeof SIGSTORE_JS },
      },
      "another run attempt": { build: { ...BUILD, run: { attempt: "2", id: BUILD.run.id } } },
      "another base commit": { build: { ...BUILD, commit: "0".repeat(40) } },
      "a changed statement": {
        attestations: (document) => {
          const bundle = provenanceOf(document);
          const statement = JSON.parse(
            Buffer.from(bundle.dsseEnvelope.payload, "base64").toString(),
          );
          statement.predicate.runDetails.metadata.invocationId += "0";
          bundle.dsseEnvelope.payload = Buffer.from(JSON.stringify(statement)).toString("base64");
        },
      },
      "a changed signature": {
        attestations: (document) => {
          const signature = provenanceOf(document).dsseEnvelope.signatures[0] as { sig: string };
          const bytes = Buffer.from(signature.sig, "base64");
          bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 1;
          signature.sig = bytes.toString("base64");
        },
      },
      "a trust root without Sigstore's transparency log": {
        trustedRoot: (root) => {
          root.tlogs = [];
        },
      },
      "a trust root without Sigstore's certificate authority": {
        trustedRoot: (root) => {
          root.certificateAuthorities = [];
        },
      },
    };
    for (const [label, change] of Object.entries(refusals)) {
      await expect(check(change), label).rejects.toMatchObject({ code: "PROVENANCE_FAILED" });
    }
  });
});
