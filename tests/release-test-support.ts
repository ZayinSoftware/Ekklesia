import { execFile } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import type { ReleaseEnvironment } from "../scripts/release.ts";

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
 * version. Tags v0.2.6 and v0.2.7 exist, so the next release is 0.2.8.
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

export interface SeededRepository {
  /** A bare repository standing in for the server's. */
  readonly origin: string;
  /** A clone of it, where the release runs. */
  readonly checkout: string;
  readonly main: string;
  readonly tags: Readonly<Record<string, string>>;
}

/**
 * A history shaped like this repository's: first-parent merge commits named as Gitea names them,
 * tags v0.2.6 and v0.2.7, and a main whose package files are the real ones at BASE_VERSION.
 */
export async function seedRepository(
  root: string,
  options: { source?: string } = {},
): Promise<SeededRepository> {
  const seed = path.join(root, "seed");
  const origin = path.join(root, "origin.git");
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
    "# maintainers\nZayin_Admin\n",
  );
  await runGit(seed, ["add", "--all"]);
  await runGit(seed, ["commit", "--quiet", "-m", "Initial import"]);
  const commits: Record<string, string> = {};
  const merge = async (title: string, number: number, file: string) => {
    await writeFile(path.join(seed, file), `${title}\n`);
    await runGit(seed, ["add", file]);
    await runGit(seed, [
      "commit",
      "--quiet",
      "-m",
      `Merge pull request '${title}' (#${number}) from feature/${number} into main`,
    ]);
    return runGit(seed, ["rev-parse", "HEAD"]);
  };
  commits.v026 = await merge("Prepare 0.2.6", 1, "notes-1.txt");
  await runGit(seed, ["tag", "v0.2.6"]);
  commits.pr2 = await merge("Smarter module navigation", 2, "notes-2.txt");
  await runGit(seed, ["tag", "v0.2.7"]);
  commits.main = await merge("Release automation", 3, "notes-3.txt");
  await runGit(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  await runGit(seed, ["push", "--quiet", origin, "main", "--tags"]);
  await runGit(root, ["clone", "--quiet", origin, checkout]);
  return {
    checkout,
    main: commits.main as string,
    origin,
    tags: { "v0.2.6": commits.v026 as string, "v0.2.7": commits.pr2 as string },
  };
}

// ---------------------------------------------------------------------------------------------
// A stand-in for the server's API and npm registry
// ---------------------------------------------------------------------------------------------

export interface FakeRelease {
  id: number;
  tag_name: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  assets: { id: number; name: string; size: number; browser_download_url: string }[];
}

export interface FakeServerState {
  /** Contexts main requires, as the pull request reports them. */
  requiredContexts: string[];
  /** Status contexts and states per commit. */
  statuses: Record<string, Record<string, string>>;
  releases: FakeRelease[];
  /** Versions served per package name (`@ekklesia/contracts`). */
  registry: Record<string, string[]>;
  /** Make the next request to a path prefix fail with this status. */
  failPaths: Record<string, number>;
  requests: string[];
  /** Files served verbatim, by path (release assets). */
  files: Record<string, string>;
}

/** The checks main's branch protection requires, without their event suffix: kept equal to it. */
export const CI_CONTEXTS = [
  "CI / verify",
  "CI / infrastructure-smoke",
  "CI / migration-smoke",
  "CI / image-build",
  "CI / deploy-smoke (same-origin)",
  "CI / deploy-smoke-split (restarts)",
  "CI / deploy-smoke-split (lifecycle)",
  "CI / release-automation",
  "CI / package-release",
  "CI / package-publication",
  "CI / installer",
  "CI / storage-encryption",
];

export function greenStatuses(): Record<string, string> {
  return Object.fromEntries(CI_CONTEXTS.map((context) => [`${context} (push)`, "success"]));
}

export interface FakeServer {
  readonly state: FakeServerState;
  readonly url: string;
  close(): Promise<void>;
}

export async function startFakeServer(): Promise<FakeServer> {
  const state: FakeServerState = {
    failPaths: {},
    files: {},
    registry: {},
    releases: [],
    requests: [],
    requiredContexts: CI_CONTEXTS.map((context) => `${context} (pull_request)`),
    statuses: {},
  };
  for (const entry of PUBLIC_PACKAGES) state.registry[entry.name] = ["0.2.0", "0.2.5", "0.2.6"];
  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const handler = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://fake");
    state.requests.push(`${request.method} ${url.pathname}${url.search}`);
    for (const [prefix, status] of Object.entries(state.failPaths)) {
      if (url.pathname.startsWith(prefix)) return json(response, status, { message: "boom" });
    }
    const served = state.files[url.pathname];
    if (served !== undefined) {
      response.writeHead(200, { "Content-Type": "application/octet-stream" });
      return response.end(served);
    }
    const repo = "/api/v1/repos/Zayin/Ekklesia";
    if (url.pathname === `${repo}/branches/main`) {
      return json(response, 200, { name: "main", status_check_contexts: state.requiredContexts });
    }
    const status = /^\/api\/v1\/repos\/Zayin\/Ekklesia\/commits\/([0-9a-f]+)\/status$/u.exec(
      url.pathname,
    );
    if (status !== null) {
      const contexts = state.statuses[status[1] as string] ?? {};
      return json(response, 200, {
        statuses: Object.entries(contexts).map(([context, value]) => ({ context, status: value })),
      });
    }
    const byTag = /^\/api\/v1\/repos\/Zayin\/Ekklesia\/releases\/tags\/(.+)$/u.exec(url.pathname);
    if (byTag !== null) {
      const found = state.releases.find(
        (release) => release.tag_name === decodeURIComponent(byTag[1] as string) && !release.draft,
      );
      return found === undefined
        ? json(response, 404, { message: "not found" })
        : json(response, 200, found);
    }
    if (url.pathname === `${repo}/releases`) {
      const drafts = url.searchParams.get("draft") === "true";
      return json(
        response,
        200,
        state.releases.filter((release) => release.draft === drafts),
      );
    }
    const registry = /^\/registry\/(.+)$/u.exec(url.pathname);
    if (registry !== null) {
      // As Gitea does: a token scoped only to the repository is refused at the (public) registry.
      if (request.headers.authorization !== undefined)
        return json(response, 401, { message: "scope" });
      const name = decodeURIComponent(registry[1] as string);
      const versions = state.registry[name];
      if (versions === undefined || versions.length === 0)
        return json(response, 404, { error: "not found" });
      return json(response, 200, {
        "dist-tags": { latest: versions.at(-1) },
        versions: Object.fromEntries(
          versions.map((version) => [version, { dist: { integrity: `sha512-${version}` } }]),
        ),
      });
    }
    return json(response, 404, { message: "no such route" });
  };
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    close: () => new Promise((resolve) => server.close(() => resolve())),
    state,
    url: `http://127.0.0.1:${port}`,
  };
}

export function environmentFor(
  server: FakeServer,
  repository: SeededRepository,
  overrides: Partial<ReleaseEnvironment> = {},
): ReleaseEnvironment {
  return {
    fetch,
    gitRemote: repository.origin,
    registry: `${server.url}/registry/`,
    repository: "Zayin/Ekklesia",
    serverUrl: server.url,
    token: "test-token-never-printed",
    workdir: repository.checkout,
    ...overrides,
  };
}
