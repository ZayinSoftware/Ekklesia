/**
 * Builds the whole website that GitHub Pages serves for the browser setup (ADR 0135 §4):
 *
 *   node scripts/build-setup-site.ts --out <directory>
 *
 * - `/` is this checkout's page, which every server's link and QR code open.
 * - `/<version>/` is the page of each published release that has one, built from that release's own
 *   commit, so a server is always set up with the screens that match its installer.
 *
 * A release counts only when it is published, its tag is `v<version>`, and its commit is a commit of
 * `main` plus one, as every release commit is (ADR 0108). The tags themselves are protected: only the
 * release workflow makes them.
 *
 * Reads GitHub with `GITHUB_TOKEN` when there is one, which nothing it builds with receives. Needs a
 * checkout with `main`'s whole history and every tag. Publishes nothing.
 */
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import {
  GITHUB_DOWNLOAD_ORIGINS,
  type GitHubEnvironment,
  listReleases,
  type ReleaseObject,
} from "./release-github.ts";
import {
  compareVersions,
  formatVersion,
  type ParsedVersion,
  parseVersion,
} from "./release-version.ts";

const run = promisify(execFile);
/** Where the page's package is, in this commit and in every release that has one. */
const PAGE_PACKAGE = "surfaces/setup";

export interface PageRelease {
  readonly version: string;
  readonly commit: string;
}

async function git(root: string, ...args: string[]): Promise<string | undefined> {
  return run("git", args, { cwd: root }).then(
    ({ stdout }) => stdout.trim(),
    () => undefined,
  );
}

/** The published releases whose own commit has the setup page, oldest first. */
export async function releasesWithPage(
  root: string,
  releases: readonly Pick<ReleaseObject, "draft" | "tag_name">[],
  main = "HEAD",
): Promise<PageRelease[]> {
  const found: (PageRelease & { readonly parsed: ParsedVersion })[] = [];
  for (const release of releases) {
    const parsed = parseVersion(release.tag_name.replace(/^v/u, ""));
    if (release.draft || parsed === undefined || release.tag_name !== `v${formatVersion(parsed)}`) {
      continue;
    }
    const commit = await git(
      root,
      "rev-parse",
      "--verify",
      `refs/tags/${release.tag_name}^{commit}`,
    );
    if (commit === undefined) {
      throw new Error(`The published release ${release.tag_name} has no tag in this checkout.`);
    }
    if (
      (await git(root, "cat-file", "-e", `${commit}:${PAGE_PACKAGE}/package.json`)) === undefined
    ) {
      continue;
    }
    if ((await git(root, "merge-base", "--is-ancestor", `${commit}^1`, main)) === undefined) {
      throw new Error(`The release ${release.tag_name} was not made from main.`);
    }
    found.push({ commit, parsed, version: formatVersion(parsed) });
  }
  return found
    .sort((left, right) => compareVersions(left.parsed, right.parsed))
    .map(({ commit, version }) => ({ commit, version }));
}

/** Builds the page of the checkout at `root` into `target`. */
async function buildPage(root: string, page: string, target: string): Promise<void> {
  const { GITHUB_TOKEN: _, ...environment } = process.env;
  const filter = ["--filter", "@ekklesia/setup..."];
  const options = {
    cwd: root,
    env: { ...environment, SETUP_PAGE: page },
    maxBuffer: 64 * 1024 * 1024,
  };
  await run("pnpm", [...filter, "install", "--frozen-lockfile"], options);
  await run("pnpm", [...filter, "run", "build"], options);
  await mkdir(target, { recursive: true });
  await cp(path.join(root, PAGE_PACKAGE, "dist", "page"), target, { recursive: true });
  console.log(`Built ${page}'s page.`);
}

export async function buildSite(
  root: string,
  output: string,
  releases: readonly PageRelease[],
): Promise<void> {
  await rm(output, { force: true, recursive: true });
  await buildPage(root, "main", output);
  for (const { commit, version } of releases) {
    const work = await mkdtemp(path.join(tmpdir(), "setup-site-"));
    const checkout = path.join(work, "release");
    try {
      await run("git", ["worktree", "add", "--detach", checkout, commit], { cwd: root });
      await buildPage(checkout, version, path.join(output, version));
    } finally {
      await git(root, "worktree", "remove", "--force", checkout);
      await rm(work, { force: true, recursive: true });
    }
  }
}

/** A variable the runner sets; unset or empty is undefined. */
function variable(name: string): string | undefined {
  return process.env[name] || undefined;
}

function environmentFromProcess(): GitHubEnvironment {
  const apiUrl = variable("GITHUB_API_URL") ?? "https://api.github.com";
  return {
    apiUrl,
    downloadOrigins: GITHUB_DOWNLOAD_ORIGINS,
    fetch,
    repository: variable("GITHUB_REPOSITORY") ?? "ZayinSoftware/Ekklesia",
    serverUrl: variable("GITHUB_SERVER_URL") ?? "https://github.com",
    token: variable("GITHUB_TOKEN"),
    uploadsUrl: apiUrl,
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  if (values.out === undefined) {
    throw new Error("--out <directory> is required.");
  }
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const releases = await releasesWithPage(root, await listReleases(environmentFromProcess()));
  await buildSite(root, path.resolve(values.out), releases);
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href) {
  main().catch((error: unknown) => {
    console.error(`build-setup-site: ${error instanceof Error ? error.message : "failed"}`);
    process.exitCode = 1;
  });
}
