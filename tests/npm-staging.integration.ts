// The real npm CLI, pinned by its published sha512, staging, approving and moving dist-tags through
// the npm staging shim in front of a disposable Verdaccio (ADR 0108 §15). Run only by
// scripts/test-npm-staging.sh, which starts Verdaccio, registers its one publishing account and
// fetches npm; never against a real registry.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeGitHub } from "../scripts/lib/fake-github/server.ts";
import { NpmStagingShim, PLACEHOLDER_VERSION } from "../scripts/lib/npm-staging/shim.ts";

const run = promisify(execFile);

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is required`);
  return value;
}

const upstream = required("EKKLESIA_TEST_VERDACCIO_ORIGIN");
const upstreamToken = required("EKKLESIA_TEST_VERDACCIO_TOKEN");
const npmCli = required("EKKLESIA_TEST_NPM_CLI");

const PUBLISHER = {
  repository: "example-org/example",
  workflow: "release.yml",
  environment: "release",
};

let github: FakeGitHub;
let shim: NpmStagingShim;
let work: string;
let maintainer: { token: string; otp: string };
let runs = 0;

interface NpmResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs npm with nothing from the surrounding environment: its own configuration, cache and home,
 * the shim as its registry, and either a token or a GitHub Actions job's ID token request.
 */
async function npm(
  args: readonly string[],
  options: { token?: string; job?: { url: string; token: string }; cwd?: string } = {},
): Promise<NpmResult> {
  runs += 1;
  const home = path.join(work, `home-${runs}`);
  await mkdir(home, { recursive: true });
  const registry = new URL(shim.origin);
  const userconfig = path.join(home, ".npmrc");
  await writeFile(
    userconfig,
    options.token === undefined ? "" : `//${registry.host}/:_authToken=${options.token}\n`,
    { mode: 0o600 },
  );
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    npm_config_registry: `${shim.origin}/`,
    npm_config_userconfig: userconfig,
    npm_config_cache: path.join(work, "cache"),
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    npm_config_loglevel: "warn",
  };
  if (options.job !== undefined) {
    env.GITHUB_ACTIONS = "true";
    env.ACTIONS_ID_TOKEN_REQUEST_URL = options.job.url;
    env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = options.job.token;
  }
  try {
    const { stdout, stderr } = await run(process.execPath, [npmCli, ...args], {
      env,
      cwd: options.cwd ?? home,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: string; stderr?: string };
    return {
      code: typeof failed.code === "number" ? failed.code : 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

function succeeded(result: NpmResult): NpmResult {
  if (result.code !== 0) throw new Error(`npm failed (${result.code}):\n${result.stderr}`);
  return result;
}

/** Packs a small package with the real npm, as the release train's tarballs are. */
async function pack(name: string, version: string): Promise<{ file: string; integrity: string }> {
  const directory = await mkdtemp(path.join(work, "package-"));
  await writeFile(
    path.join(directory, "package.json"),
    `${JSON.stringify({ name, version, description: "staging proof", license: "MIT", files: ["index.js"] })}\n`,
  );
  await writeFile(path.join(directory, "index.js"), `export const version = "${version}";\n`);
  const packed = JSON.parse(
    succeeded(await npm(["pack", "--json"], { cwd: directory })).stdout,
  ) as Array<{
    filename: string;
    integrity: string;
  }>;
  const [entry] = packed;
  if (entry === undefined) throw new Error("npm pack produced nothing");
  return { file: path.join(directory, entry.filename), integrity: entry.integrity };
}

function stageIdOf(result: NpmResult, name: string): string {
  const output = JSON.parse(succeeded(result).stdout) as Record<string, { stageId?: string }>;
  const stageId = output[name]?.stageId;
  if (stageId === undefined) throw new Error("npm reported no stage ID");
  return stageId;
}

function jobCredentials(claims: Record<string, string> = {}) {
  const job = github.issueJobCredentials({
    repository: PUBLISHER.repository,
    contents: "read",
    claims: { environment: "release", ...claims },
  });
  return { url: job.idTokenRequestUrl, token: job.idTokenRequestToken };
}

async function view(spec: string, field: string): Promise<unknown> {
  return JSON.parse(succeeded(await npm(["view", spec, field, "--json"])).stdout);
}

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), "ekklesia-npm-staging-"));
  github = new FakeGitHub();
  const origins = await github.start();
  github.createRepository({ owner: "example-org", name: "example", visibility: "private" });
  const configuration = (await (
    await fetch(`${origins.actions}/.well-known/openid-configuration`)
  ).json()) as {
    issuer: string;
    jwks_uri: string;
  };
  shim = new NpmStagingShim({
    upstream,
    upstreamToken,
    oidc: { issuer: configuration.issuer, jwksUrl: configuration.jwks_uri },
  });
  await shim.start();
  maintainer = shim.addMaintainer("maintainer");
});

afterAll(async () => {
  await shim?.stop();
  await github?.stop();
  if (work !== undefined) await rm(work, { recursive: true, force: true });
});

describe("the first publication, with the one-day stage-only token", () => {
  const name = "@ekklesia/staging-proof";

  it("stages, waits for the maintainer's approval with 2FA, then serves the exact tarball", async () => {
    const bootstrap = shim.issueStageOnlyToken("bootstrap", "@ekklesia");
    const packed = await pack(name, "0.2.11");
    const stageId = stageIdOf(
      await npm(
        [
          "stage",
          "publish",
          packed.file,
          "--access",
          "public",
          "--tag",
          "ekklesia-staging",
          "--provenance=false",
          "--json",
        ],
        { token: bootstrap },
      ),
      name,
    );

    // Staging creates the package with npm's placeholder and publishes nothing else.
    expect(await view(name, "versions")).toEqual([PLACEHOLDER_VERSION]);
    // The placeholder installs, as npm's does: npm fetches the tarball its metadata names.
    const placeholder = JSON.parse(
      succeeded(
        await npm(["pack", `${name}@${PLACEHOLDER_VERSION}`, "--json"], {
          cwd: await mkdtemp(path.join(work, "placeholder-")),
        }),
      ).stdout,
    ) as Array<{ version: string }>;
    expect(placeholder[0]?.version).toBe(PLACEHOLDER_VERSION);

    const listed = JSON.parse(
      succeeded(await npm(["stage", "list", "--json"], { token: maintainer.token })).stdout,
    ) as Array<{
      id: string;
      version: string;
      tag: string;
    }>;
    expect(listed).toContainEqual(
      expect.objectContaining({ id: stageId, version: "0.2.11", tag: "ekklesia-staging" }),
    );
    const viewed = JSON.parse(
      succeeded(await npm(["stage", "view", stageId, "--json"], { token: maintainer.token }))
        .stdout,
    ) as { integrity: string };
    expect(viewed.integrity).toBe(packed.integrity);

    // What the maintainer inspects before approving is byte for byte what was staged.
    const inspect = await mkdtemp(path.join(work, "inspect-"));
    succeeded(
      await npm(["stage", "download", stageId, "--json"], {
        token: maintainer.token,
        cwd: inspect,
      }),
    );
    const [downloaded] = await readdir(inspect);
    expect(downloaded).toBeDefined();
    expect(await readFile(path.join(inspect, downloaded as string))).toEqual(
      await readFile(packed.file),
    );

    // A staging credential cannot approve, and approval needs the one-time password.
    expect(
      (await npm(["stage", "approve", stageId, "--otp", maintainer.otp], { token: bootstrap }))
        .code,
    ).not.toBe(0);
    const withoutOtp = await npm(["stage", "approve", stageId], { token: maintainer.token });
    expect(withoutOtp.code).not.toBe(0);
    expect(withoutOtp.stderr).toMatch(/EOTP|one-time password/i);
    expect(shim.stages().find((stage) => stage.id === stageId)?.status).toBe("pending");
    succeeded(
      await npm(["stage", "approve", stageId, "--otp", maintainer.otp], {
        token: maintainer.token,
      }),
    );

    expect(await view(`${name}@0.2.11`, "dist.integrity")).toBe(packed.integrity);
    expect(await view(name, "dist-tags")).toEqual({
      latest: PLACEHOLDER_VERSION,
      "ekklesia-staging": "0.2.11",
    });
    const fetched = await mkdtemp(path.join(work, "fetched-"));
    const repacked = JSON.parse(
      succeeded(await npm(["pack", `${name}@0.2.11`, "--json"], { cwd: fetched })).stdout,
    ) as Array<{ integrity: string }>;
    expect(repacked[0]?.integrity).toBe(packed.integrity);
  });

  it("moves latest and deprecates the placeholder with the same token, and never publishes directly", async () => {
    const bootstrap = shim.issueStageOnlyToken("bootstrap", "@ekklesia");
    succeeded(await npm(["dist-tag", "add", `${name}@0.2.11`, "latest"], { token: bootstrap }));
    expect(await view(name, "dist-tags.latest")).toBe("0.2.11");
    succeeded(
      await npm(["deprecate", `${name}@${PLACEHOLDER_VERSION}`, "npm staging placeholder"], {
        token: bootstrap,
      }),
    );
    expect(await view(`${name}@${PLACEHOLDER_VERSION}`, "deprecated")).toBe(
      "npm staging placeholder",
    );
    expect(await view(`${name}@0.2.11`, "dist.integrity")).toMatch(/^sha512-/);

    const direct = await pack(name, "0.2.12");
    const refused = await npm(
      ["publish", direct.file, "--access", "public", "--tag", "next", "--provenance=false"],
      {
        token: bootstrap,
      },
    );
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toMatch(/E403|403/);
    expect(await view(name, "versions")).not.toContain("0.2.12");
  });

  it("stops working once the package disallows tokens, and when it is revoked", async () => {
    const bootstrap = shim.issueStageOnlyToken("bootstrap", "@ekklesia");
    const packed = await pack(name, "0.2.13");
    const stageArgs = [
      "stage",
      "publish",
      packed.file,
      "--access",
      "public",
      "--tag",
      "ekklesia-staging",
      "--provenance=false",
    ];
    shim.setDisallowTokens(name, true);
    expect((await npm(stageArgs, { token: bootstrap })).code).not.toBe(0);
    shim.setDisallowTokens(name, false);
    shim.revokeToken(bootstrap);
    expect((await npm(stageArgs, { token: bootstrap })).code).not.toBe(0);
    expect(shim.stages().filter((stage) => stage.version === "0.2.13")).toEqual([]);
  });
});

describe("later releases, through trusted publishing", () => {
  const name = "@ekklesia/oidc-proof";

  it("stages and moves dist-tags with the release job's ID token and no npm token", async () => {
    shim.setTrustedPublisher(name, PUBLISHER);
    const packed = await pack(name, "0.2.12");
    const stageId = stageIdOf(
      await npm(
        [
          "stage",
          "publish",
          packed.file,
          "--access",
          "public",
          "--tag",
          "ekklesia-staging",
          "--provenance=false",
          "--json",
        ],
        { job: jobCredentials() },
      ),
      name,
    );
    expect(shim.stages().find((stage) => stage.id === stageId)).toMatchObject({
      actorType: "oidc",
      actor: "example-org/example (oidc)",
    });
    succeeded(
      await npm(["stage", "approve", stageId, "--otp", maintainer.otp], {
        token: maintainer.token,
      }),
    );
    succeeded(
      await npm(["dist-tag", "add", `${name}@0.2.12`, "latest"], { job: jobCredentials() }),
    );
    expect(await view(name, "dist-tags.latest")).toBe("0.2.12");
  });

  it("is refused for another workflow or environment, and cannot publish directly", async () => {
    shim.setTrustedPublisher(name, PUBLISHER);
    const packed = await pack(name, "0.2.13");
    const args = [
      "stage",
      "publish",
      packed.file,
      "--access",
      "public",
      "--tag",
      "ekklesia-staging",
      "--provenance=false",
    ];
    const before = shim.events().length;
    const otherWorkflow = await npm(args, {
      job: jobCredentials({
        workflow_ref: `${PUBLISHER.repository}/.github/workflows/ci.yml@refs/heads/main`,
      }),
    });
    expect(otherWorkflow.code).not.toBe(0);
    expect((await npm(args, { job: jobCredentials({ environment: "staging" }) })).code).not.toBe(0);
    const exchanges = shim
      .events()
      .slice(before)
      .filter((event) => event.path.startsWith("/-/npm/v1/oidc/token/exchange/"));
    expect(exchanges.map((event) => event.status)).toEqual([403, 403]);

    const direct = await npm(
      ["publish", packed.file, "--access", "public", "--tag", "next", "--provenance=false"],
      {
        job: jobCredentials(),
      },
    );
    expect(direct.code).not.toBe(0);
    expect(
      shim.stages().filter((stage) => stage.packageName === name && stage.version === "0.2.13"),
    ).toEqual([]);
    expect(await view(name, "versions")).not.toContain("0.2.13");
  });
});

describe("the registry behind the shim", () => {
  it("is reachable only through the shim's rules: nothing is unpublished", async () => {
    const name = "@ekklesia/staging-proof";
    const refused = await npm(["unpublish", `${name}@0.2.11`, "--force", "--otp", maintainer.otp], {
      token: maintainer.token,
    });
    expect(refused.code).not.toBe(0);
    expect(await view(`${name}@0.2.11`, "version")).toBe("0.2.11");
  });
});
