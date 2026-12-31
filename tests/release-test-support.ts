import { execFile } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { AuthorizationError } from "../deploy/scripts/release-authorization.mjs";
import { GITHUB_ACTIONS_APP } from "../scripts/lib/fake-github/model.ts";
import { FakeGitHub, type Origins } from "../scripts/lib/fake-github/server.ts";
import {
  type AuthorizationVerifier,
  claimOf,
  type ReleaseEnvironment,
  sha256,
  verifyAuthorizationRulesets,
} from "../scripts/release.ts";

const execFileAsync = promisify(execFile);
export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function runGit(
  cwd: string,
  args: readonly string[],
  env: Record<string, string> = {},
) {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    env: {
      ...(process.env as Record<string, string>),
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_AUTHOR_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      ...env,
    },
  });
  return stdout.trim();
}

/**
 * The version every seeded test repository's main states, whatever the checkout running the tests
 * states: main develops the 0.2 line (ADR 0082). The release workflow runs these tests on the release
 * commit itself, whose files say the version being released, so the fixture never takes the live
 * version. Its earlier releases end at 0.2.10, so the next release is 0.2.11.
 */
export const BASE_VERSION = "0.2.0-development";

/**
 * The files a version edit reads, copied from `source` (this checkout by default), so tests edit the
 * real shapes. They are copied at the source's own version unless `version` is given, in which case
 * they are set to it with the release tool's own edit.
 */
export async function copyVersionedFiles(
  destination: string,
  options: { source?: string; version?: string } = {},
): Promise<void> {
  const source = options.source ?? repositoryRoot;
  await copyVersionedFilesAsIs(destination, source);
  if (options.version !== undefined) {
    const { applyVersionBump, developmentLineOf, parseVersion } = await import(
      "../scripts/release-version.ts"
    );
    const current = String(
      JSON.parse(await readFile(path.join(destination, "package.json"), "utf8")).version,
    );
    if (
      parseVersion(options.version) === undefined &&
      developmentLineOf(options.version) === undefined
    )
      throw new Error(`${options.version} is not a version`);
    if (current !== options.version) await applyVersionBump(destination, options.version);
  }
}

async function copyVersionedFilesAsIs(destination: string, source: string): Promise<void> {
  const { stdout } = await execFileAsync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "package.json",
      "*/package.json",
      "pnpm-workspace.yaml",
      "deploy/README.md",
      "packages/contracts/src/versions.ts",
    ],
    { cwd: source },
  );
  for (const file of stdout.split("\n").filter(Boolean)) {
    if (
      file.includes("node_modules") ||
      (file.includes("fixtures/") && !file.includes("standalone-module"))
    ) {
      continue;
    }
    await mkdir(path.join(destination, path.dirname(file)), { recursive: true });
    await cp(path.join(source, file), path.join(destination, file));
  }
}

// ---------------------------------------------------------------------------------------------
// A fake GitHub and a stand-in registry, as the release runs against them
// ---------------------------------------------------------------------------------------------

export const OWNER = "ZayinSoftware";
export const REPOSITORY = `${OWNER}/Ekklesia`;
export const MAINTAINER = "Zayin_Admin";
/** Releases made before the seeded repository "moved to GitHub": the next release is 0.2.11. */
export const EARLIER_RELEASES = ["0.2.9", "0.2.10"];
/** The checks main's ruleset requires: the CI jobs' names, as GitHub reports them. */
export const CI_CHECKS = [
  "verify",
  "infrastructure-smoke",
  "migration-smoke",
  "image-build",
  "deploy-smoke (same-origin)",
  "deploy-smoke-split (restarts)",
  "deploy-smoke-split (lifecycle)",
  "release-automation",
  "package-release",
  "package-publication",
  "installer",
  "storage-encryption",
];
/** What the seeded repository states about being updated to (deploy/dashboard-update.json). */
export const UPDATE_FACTS = {
  attended: [],
  from: ["0.2.9", "0.2.10"],
  previousImagesOpen: ["object-storage"],
};

export const PINNED_IMAGE =
  "postgres:18.4-alpine3.24@sha256:9a8afca54e7861fd90fab5fdf4c42477a6b1cb7d293595148e674e0a3181de15";

/**
 * npm's public registry, reduced to what the release reads: packuments and the tarballs they name,
 * anonymously.
 */
export class StandInRegistry {
  readonly packages = new Map<
    string,
    {
      versions: Record<string, string>;
      distTags: Record<string, string>;
      /** Deprecation messages by version. */
      deprecated?: Record<string, string>;
    }
  >();
  /** Each published version's tarball, as `<name>@<version>`, for the versions given one. */
  readonly tarballs = new Map<string, Uint8Array>();
  readonly requests: string[] = [];
  /** Answer requests whose path starts with a key with that status. */
  failPaths: Record<string, number> = {};
  /** A package's packument answered as these bytes with 200, in place of what it holds. */
  readonly answers = new Map<string, string>();
  #server: Server | undefined;
  url = "";

  async start(): Promise<void> {
    this.#server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const pathname = new URL(request.url ?? "/", "http://registry").pathname;
      this.requests.push(`${request.method} ${pathname}`);
      const send = (status: number, body: unknown) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
      };
      for (const [prefix, status] of Object.entries(this.failPaths)) {
        if (pathname.startsWith(prefix)) return send(status, { error: "injected" });
      }
      // A credential has no business here: the release reads the public registry anonymously.
      if (request.headers.authorization !== undefined) return send(401, { error: "credential" });
      if (pathname.startsWith(StandInRegistry.TARBALLS)) {
        const bytes = this.tarballs.get(
          decodeURIComponent(pathname.slice(StandInRegistry.TARBALLS.length)),
        );
        if (bytes === undefined) return send(404, { error: "not found" });
        response.writeHead(200, { "Content-Type": "application/octet-stream" });
        return response.end(Buffer.from(bytes));
      }
      const name = decodeURIComponent(pathname.slice(1));
      const answer = this.answers.get(name);
      if (answer !== undefined) {
        response.writeHead(200, { "Content-Type": "application/json" });
        return response.end(answer);
      }
      const found = this.packages.get(name);
      if (found === undefined || Object.keys(found.versions).length === 0) {
        return send(404, { error: "not found" });
      }
      return send(200, {
        "dist-tags": found.distTags,
        versions: Object.fromEntries(
          Object.entries(found.versions).map(([version, integrity]) => [
            version,
            {
              dist: {
                integrity,
                ...(this.tarballs.has(`${name}@${version}`)
                  ? {
                      tarball: `${this.url}${StandInRegistry.TARBALLS.slice(1)}${encodeURIComponent(`${name}@${version}`)}`,
                    }
                  : {}),
              },
              ...(found.deprecated?.[version] === undefined
                ? {}
                : { deprecated: found.deprecated[version] }),
            },
          ]),
        ),
      });
    });
    await new Promise<void>((resolve) => (this.#server as Server).listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${((this.#server as Server).address() as AddressInfo).port}/`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.#server ? this.#server.close(() => resolve()) : resolve(),
    );
  }

  /** Where tarballs are served from: never a package's packument. */
  static readonly TARBALLS = "/-/tarball/";

  /**
   * Publishes `version` of `name` with `integrity`, setting the dist-tags it is given, and serves
   * `tarball` as its bytes when there is one.
   */
  publish(
    name: string,
    version: string,
    integrity: string,
    tags: Readonly<Record<string, string>> = {},
    tarball?: Uint8Array,
  ): void {
    const entry = this.packages.get(name) ?? { distTags: {}, versions: {} };
    entry.versions[version] = integrity;
    if (tarball !== undefined) this.tarballs.set(`${name}@${version}`, tarball);
    Object.assign(entry.distTags, tags);
    this.packages.set(name, entry);
  }

  reset(): void {
    this.packages.clear();
    this.tarballs.clear();
    this.answers.clear();
    this.requests.length = 0;
    this.failPaths = {};
  }
}

export interface Bench {
  readonly github: FakeGitHub;
  readonly origins: Origins;
  readonly registry: StandInRegistry;
  /** An organization owner: seeds the repository and plays the reviewers who merge. */
  readonly admin: string;
  /** The release App, the only bypass actor for `v*` tags and `release/v*` branches. */
  readonly app: { readonly id: number; readonly slug: string };
  /** The App's installation token: `contents: write` on the repository only. */
  readonly appToken: string;
  /** A job's `GITHUB_TOKEN` with `contents: read`, as `prepare` holds. */
  readonly readToken: string;
  close(): Promise<void>;
}

export async function startBench(): Promise<Bench> {
  const github = new FakeGitHub();
  const origins = await github.start();
  const registry = new StandInRegistry();
  await registry.start();
  // In a time zone of its own, as a person's login is: GitHub writes a ruleset's times for it there,
  // and for the release App in UTC, so every record it verifies is read back in another zone.
  const admin = github.addUser("org-owner", { orgAdmin: true, timeZone: "America/Chicago" }).token;
  github.addUser(MAINTAINER);
  github.createRepository({ immutableReleases: true, name: "Ekklesia", owner: OWNER });
  github.setCollaborator(REPOSITORY, MAINTAINER, "admin");
  const app = github.addApp("ekklesia-release");
  const appToken = github.issueAppToken(app.slug, {
    contents: "write",
    repositories: [REPOSITORY],
  });
  const readToken = github.issueJobCredentials({ contents: "read", repository: REPOSITORY }).token;
  return {
    admin,
    app,
    appToken,
    close: async () => {
      await registry.stop();
      await github.stop();
    },
    github,
    origins,
    readToken,
    registry,
  };
}

/** The rulesets the real repository has (ADR 0108 §4, the configuration checklist). */
export function protect(bench: Pick<Bench, "github" | "app">): void {
  const { github, app } = bench;
  github.addRuleset(REPOSITORY, {
    bypassActors: [{ actor_id: null, actor_type: "OrganizationAdmin", bypass_mode: "always" }],
    include: ["~DEFAULT_BRANCH"],
    name: "main",
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      { parameters: { required_approving_review_count: 1 }, type: "pull_request" },
      {
        parameters: {
          required_status_checks: CI_CHECKS.map((context) => ({
            context,
            integration_id: GITHUB_ACTIONS_APP.id,
          })),
        },
        type: "required_status_checks",
      },
    ],
    target: "branch",
  });
  for (const [name, target, include] of [
    ["release tags", "tag", "refs/tags/v*"],
    ["release branches", "branch", "refs/heads/release/v*"],
    // The copy of each release authorization beyond Write's reach (ADR 0108 §20).
    ["release authorizations", "branch", "refs/heads/release-authorization/v*"],
  ] as const) {
    // Created only by the release App; never updated or deleted, by anyone.
    github.addRuleset(REPOSITORY, {
      bypassActors: [{ actor_id: app.id, actor_type: "Integration", bypass_mode: "always" }],
      include: [include],
      name: `${name}: created by the release App`,
      rules: [{ type: "creation" }],
      target,
    });
    github.addRuleset(REPOSITORY, {
      include: [include],
      name: `${name}: never moved`,
      rules: [{ type: "update" }, { type: "deletion" }, { type: "non_fast_forward" }],
      target,
    });
  }
  // Every other tag is for administrators only; it must exclude v*, or the App could not tag.
  github.addRuleset(REPOSITORY, {
    bypassActors: [{ actor_id: null, actor_type: "OrganizationAdmin", bypass_mode: "always" }],
    exclude: ["refs/tags/v*"],
    include: ["~ALL"],
    name: "other tags",
    rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
    target: "tag",
  });
}

export interface CheckOptions {
  readonly event?: "push" | "pull_request";
  readonly branch?: string;
  readonly path?: string;
  /** Conclusions that differ from success, by check name; null is still running. */
  readonly conclusions?: Readonly<Record<string, string | null>>;
  readonly omit?: readonly string[];
  readonly app?: { readonly id: number; readonly slug: string };
  readonly checks?: readonly string[];
}

/** CI's result on `sha`: one workflow run of ci.yml and a check run per required check in it. */
export function ci(bench: Pick<Bench, "github">, sha: string, options: CheckOptions = {}): void {
  const event = options.event ?? "push";
  const run = bench.github.addWorkflowRun(REPOSITORY, {
    conclusion: "success",
    event,
    headBranch: options.branch ?? (event === "push" ? "main" : "feature"),
    headSha: sha,
    name: "CI",
    path: options.path ?? ".github/workflows/ci.yml",
  });
  for (const name of options.checks ?? CI_CHECKS) {
    if (options.omit?.includes(name)) continue;
    const conclusion = options.conclusions?.[name];
    bench.github.addCheckRun(REPOSITORY, {
      checkSuiteId: run.check_suite_id,
      conclusion: conclusion === undefined ? "success" : conclusion,
      headSha: sha,
      name,
      status: conclusion === null ? "in_progress" : "completed",
      ...(options.app === undefined ? {} : { app: options.app }),
    });
  }
}

export interface SeededRepository {
  /** The repository's Git URL with the organization owner's credential: what "the reviewers" push. */
  readonly adminRemote: string;
  /** A clone of it, where the release runs. */
  readonly checkout: string;
  readonly main: string;
  /** Commits of the seeded history by pull request number. */
  readonly pulls: Readonly<Record<number, string>>;
  /**
   * The release environment's EKKLESIA_RELEASE_AUTHORIZATION_RULESETS, as the organization owner
   * verified the real rulesets: absent when the repository was seeded unprotected.
   */
  readonly authorizationRulesets?: string;
}

/**
 * A history shaped like this repository's on GitHub: a merge commit, a squash merge and a merge
 * commit again, on a main whose package files are the real ones at BASE_VERSION, with the earlier
 * releases listed and no `v*` tag yet. Pushed to the fake by the organization owner, after which the
 * real rulesets apply.
 */
export async function seedRepository(
  bench: Bench,
  root: string,
  options: { source?: string; protect?: boolean } = {},
): Promise<SeededRepository> {
  const seed = path.join(root, "seed");
  const checkout = path.join(root, "checkout");
  await mkdir(seed, { recursive: true });
  await runGit(seed, ["init", "--quiet", "--initial-branch=main"]);
  // Always at BASE_VERSION: independent of the version of the checkout the tests run in.
  await copyVersionedFiles(seed, {
    version: BASE_VERSION,
    ...(options.source === undefined ? {} : { source: options.source }),
  });
  await mkdir(path.join(seed, ".github"), { recursive: true });
  await writeFile(
    path.join(seed, ".github/release-maintainers.txt"),
    `# maintainers\n${MAINTAINER}\n`,
  );
  await writeFile(
    path.join(seed, ".github/earlier-releases.txt"),
    `# releases from the previous host\n${EARLIER_RELEASES.join("\n")}\n`,
  );
  await writeFile(
    path.join(seed, "deploy/compose.yaml"),
    `services:\n  postgres:\n    image: ${PINNED_IMAGE}\n  app:\n    image: \${EKKLESIA_IMAGE}\n`,
  );
  await writeFile(
    path.join(seed, "deploy/dashboard-update.json"),
    `${JSON.stringify(UPDATE_FACTS)}\n`,
  );
  await runGit(seed, ["add", "--all"]);
  await runGit(seed, ["commit", "--quiet", "-m", "Initial import"]);
  const pulls: Record<number, string> = {};
  const branchWith = async (number: number) => {
    await runGit(seed, ["checkout", "--quiet", "-b", `feature-${number}`, "main"]);
    await writeFile(path.join(seed, `notes-${number}.txt`), `${number}\n`);
    await runGit(seed, ["add", "--all"]);
    await runGit(seed, ["commit", "--quiet", "-m", `Work for #${number}`]);
    await runGit(seed, ["checkout", "--quiet", "main"]);
  };
  const mergeCommit = async (number: number, title: string) => {
    await branchWith(number);
    await runGit(seed, [
      "merge",
      "--quiet",
      "--no-ff",
      "-m",
      `Merge pull request #${number} from ${OWNER}/feature-${number}\n\n${title}`,
      `feature-${number}`,
    ]);
    pulls[number] = await runGit(seed, ["rev-parse", "HEAD"]);
  };
  await mergeCommit(1, "Prepare the release tooling");
  await writeFile(path.join(seed, "notes-2.txt"), "2\n");
  await runGit(seed, ["add", "--all"]);
  await runGit(seed, ["commit", "--quiet", "-m", "Smarter module navigation (#2)"]);
  pulls[2] = await runGit(seed, ["rev-parse", "HEAD"]);
  await mergeCommit(3, "Release automation");
  const main = pulls[3] as string;
  const host = bench.origins.web.replace(/^http:\/\//u, "");
  const adminRemote = `http://x-access-token:${bench.admin}@${host}/${REPOSITORY}.git`;
  await runGit(seed, ["push", "--quiet", adminRemote, "main"]);
  if (options.protect !== false) protect(bench);
  await runGit(root, ["clone", "--quiet", adminRemote, checkout]);
  return {
    adminRemote,
    ...(options.protect === false ? {} : { authorizationRulesets: await verifiedRulesets(bench) }),
    checkout,
    main,
    pulls,
  };
}

/**
 * What a repository administrator sets as the release environment's
 * EKKLESIA_RELEASE_AUTHORIZATION_RULESETS: the record `release.ts rulesets` prints, read with the
 * organization owner's token, the only kind shown who may bypass a ruleset.
 */
export async function verifiedRulesets(
  bench: Pick<Bench, "admin" | "app" | "origins">,
): Promise<string> {
  const { problems, record } = await verifyAuthorizationRulesets(
    {
      apiUrl: bench.origins.api,
      downloadOrigins: [bench.origins.objects],
      fetch,
      repository: REPOSITORY,
      serverUrl: bench.origins.web,
      token: bench.admin,
      uploadsUrl: bench.origins.uploads,
    },
    bench.app.id,
  );
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return JSON.stringify(record);
}

/**
 * The pinned verifier, as far as these tests stand in for it: the bundle must be an authorization
 * of the version naming the manifest given. Its signature is proved against signed bundles by
 * `pnpm test:release-authorization`.
 */
export const standInVerifier: AuthorizationVerifier = async ({ bundle, manifest, version }) => {
  if (claimOf(bundle, version)?.manifestSha256 !== sha256(manifest)) {
    throw new AuthorizationError("AUTHORIZATION_MISMATCH");
  }
  return { manifestSha256: sha256(manifest), version };
};

export function environmentFor(
  bench: Bench,
  repository: Pick<SeededRepository, "checkout" | "authorizationRulesets">,
  overrides: Partial<ReleaseEnvironment> = {},
): ReleaseEnvironment {
  return {
    apiUrl: bench.origins.api,
    // The tests have no Sigstore: what the pinned verifier does is proved on its own (above).
    authorizationVerifier: standInVerifier,
    downloadOrigins: [bench.origins.objects],
    fetch,
    registry: bench.registry.url,
    repository: REPOSITORY,
    serverUrl: bench.origins.web,
    token: bench.readToken,
    uploadsUrl: bench.origins.uploads,
    workdir: repository.checkout,
    ...(repository.authorizationRulesets === undefined
      ? {}
      : { authorizationRulesets: repository.authorizationRulesets }),
    ...overrides,
  };
}

/**
 * What `actions/attest` returns for a statement, without Sigstore: a bundle whose DSSE envelope
 * carries the statement, signed by nothing. The release tool reads a bundle's statement only to find
 * and match authorizations; the signature is the pinned verifier's to check, and that verifier is
 * proved against real Sigstore bundles by `pnpm test:release-authorization`.
 */
export function standInBundle(statement: unknown): Buffer {
  return Buffer.from(
    `${JSON.stringify({
      dsseEnvelope: {
        payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
        payloadType: "application/vnd.in-toto+json",
        signatures: [{ sig: Buffer.from("stand-in").toString("base64") }],
      },
      mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      verificationMaterial: {},
    })}\n`,
  );
}
