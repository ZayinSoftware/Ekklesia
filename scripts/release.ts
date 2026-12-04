import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  PACKAGE_TRAIN_MANIFEST,
  type PackageTrainManifest,
  PUBLIC_PACKAGES,
} from "./package-release.ts";
import {
  applyVersionBump,
  developmentLineOf,
  highestVersion,
  parseVersion,
  requestedVersionProblems,
  VersionEditError,
  versionedTreeProblems,
} from "./release-version.ts";

/**
 * One Ekklesia release (ADR 0070), as a handful of idempotent phases that the `Release Ekklesia`
 * workflow runs in order. Every phase decides what to do from what already exists, never from what a
 * previous run intended, so a failed or interrupted release is finished by running it again.
 *
 *   plan     Read-only. Authorizes the caller, validates the version, reads every tag, release,
 *            branch, package version, and CI status it depends on, and decides `fresh` or `resume`.
 *   commit   Builds (or, on resume, re-verifies) the release commit: the base commit with only the
 *            version edit applied. Nothing is pushed. Writes a bundle holding that one commit.
 *   seal     Checks the package train the gate built from that commit, and writes the release state.
 *   record   Privileged. Re-verifies the commit, pushes it as `release/v<version>`, and prepares a DRAFT
 *            Gitea release holding every artifact. Everything here is reversible.
 *   finalize Privileged. After the packages are published: attaches the publication record, verifies
 *            every artifact and package, tags the verified commit, publishes the release, and verifies
 *            the result. It reports success only when every required output is verified.
 *
 * The version commit is not written to `main` (it is protected): it lives on `release/v<version>` and
 * under the tag. Nothing here forces, deletes, moves, or overwrites a ref, a package, or an asset.
 * Inputs reach this script as environment variables, never as shell text.
 */

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const MAINTAINERS_FILE = ".github/release-maintainers.txt";
export const FIRST_PARTY_MODULES_FILE = ".github/first-party-modules.txt";
export const OUTPUT_DIRECTORY = "release-prepared";
export const STATE_FILE = "release-state.json";
export const PLAN_FILE = "release-plan.json";
export const BUNDLE_FILE = "release.bundle";
export const PUBLICATION_RECORD = "publication-record.json";
export const RELEASE_STATE_FORMAT = 1;

/** Refused, with every reason. Nothing has been changed when this is thrown by `plan` or `commit`. */
export class ReleaseRefusal extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`The release is refused:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
    this.name = "ReleaseRefusal";
    this.problems = problems;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const sha256 = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");

// ---------------------------------------------------------------------------------------------
// Environment: the server, its credentials, Git
// ---------------------------------------------------------------------------------------------

export interface ReleaseEnvironment {
  /** `Owner/Repo`. */
  readonly repository: string;
  /** `https://git.example`, no trailing slash. */
  readonly serverUrl: string;
  /** The npm registry the train is published to, with a trailing slash. */
  readonly registry: string;
  /** Gitea API token (the job token, or a dedicated release token). Absent for read-only use. */
  readonly token: string | undefined;
  readonly fetch: typeof fetch;
  /** The checkout this runs in. */
  readonly workdir: string;
  /** Where Git talks to instead of `<server>/<repository>.git`: the offline tests' bare repository. */
  readonly gitRemote?: string;
}

const API_TIMEOUT_MS = 30_000;

/** A failed request, described without the token, the headers, or the body. */
export class ServerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ServerError";
    this.status = status;
  }
}

async function request(
  environment: ReleaseEnvironment,
  method: string,
  url: string,
  options: {
    body?: string | FormData;
    json?: unknown;
    accept404?: boolean;
    anonymous?: boolean;
  } = {},
): Promise<{ status: number; response: Response }> {
  const headers: Record<string, string> = { Accept: "application/json" };
  // The package registry is public (ADR 0054) and a token scoped only to the repository is refused
  // there with 401, so registry reads carry no credential at all.
  if (environment.token !== undefined && options.anonymous !== true) {
    headers.Authorization = `token ${environment.token}`;
  }
  let body = options.body;
  if (options.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.json);
  }
  let response: Response;
  try {
    response = await environment.fetch(url, {
      body: body ?? null,
      headers,
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch {
    throw new ServerError(`${method} ${new URL(url).pathname} could not reach the server.`, 0);
  }
  if (response.status >= 300 && response.status < 400 && response.headers.has("location")) {
    // A same-server redirect (a stored attachment) is followed, with the credential, once.
    const next = new URL(response.headers.get("location") as string, url);
    if (next.origin !== new URL(url).origin) {
      throw new ServerError(
        `${method} ${new URL(url).pathname} redirected off the server.`,
        response.status,
      );
    }
    return request(environment, method, next.toString(), options);
  }
  if (options.accept404 === true && response.status === 404) return { response, status: 404 };
  if (!response.ok) {
    throw new ServerError(
      `${method} ${new URL(url).pathname} failed with HTTP ${response.status}.`,
      response.status,
    );
  }
  return { response, status: response.status };
}

export async function api<T = unknown>(
  environment: ReleaseEnvironment,
  method: string,
  route: string,
  options: { body?: string | FormData; json?: unknown; accept404?: boolean } = {},
): Promise<T | undefined> {
  const url = `${environment.serverUrl}/api/v1/repos/${environment.repository}${route}`;
  const { status, response } = await request(environment, method, url, options);
  if (status === 404) return undefined;
  if (response.status === 204) return undefined;
  const text = await response.text();
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

/** `git`, with the credential in the environment and never in an argument or a file. */
export async function git(
  environment: ReleaseEnvironment,
  args: readonly string[],
  options: { cwd?: string; authenticated?: boolean; env?: Record<string, string> } = {},
): Promise<string> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    GIT_TERMINAL_PROMPT: "0",
    ...options.env,
  };
  if (options.authenticated === true && environment.token !== undefined) {
    // actions/checkout's own scheme: HTTP basic with the token as the password.
    const header = `Authorization: Basic ${Buffer.from(`x-access-token:${environment.token}`).toString("base64")}`;
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = `http.${environment.serverUrl}/.extraheader`;
    env.GIT_CONFIG_VALUE_0 = header;
  }
  try {
    const { stdout } = await execFileAsync("git", [...args], {
      cwd: options.cwd ?? environment.workdir,
      env,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (error) {
    // All of Git's own message: a server's reason for refusing a push follows a bare "remote:" line,
    // and the first line alone is useless. Bounded, and with the credential (and the header it
    // travels in) removed.
    const message = (error as { stderr?: string }).stderr ?? "";
    const secrets = [
      environment.token,
      environment.token && Buffer.from(`x-access-token:${environment.token}`).toString("base64"),
    ];
    let reason = message
      .split("\n")
      .map((line) => line.replace(/^remote:\s*/u, "").trim())
      .filter((line) => line !== "")
      .slice(0, 12)
      .join(" | ");
    for (const secret of secrets) if (secret) reason = reason.replaceAll(secret, "***");
    throw new Error(`git ${args[0]} failed: ${reason.slice(0, 800) || "git failed"}`);
  }
}

const remoteUrl = (environment: ReleaseEnvironment) =>
  environment.gitRemote ?? `${environment.serverUrl}/${environment.repository}.git`;

/** Refs on the server, by exact or glob pattern: `{ "refs/tags/v0.2.7": "<sha>" }`. Annotated tags
 * resolve to the commit they name. */
export async function remoteRefs(
  environment: ReleaseEnvironment,
  patterns: readonly string[],
): Promise<Map<string, string>> {
  const output = await git(environment, ["ls-remote", remoteUrl(environment), ...patterns], {
    authenticated: true,
  });
  const refs = new Map<string, string>();
  for (const line of output.split("\n").filter(Boolean)) {
    const [sha, ref] = line.split(/\s+/u);
    if (sha === undefined || ref === undefined) continue;
    if (ref.endsWith("^{}")) refs.set(ref.slice(0, -3), sha);
    else if (!refs.has(ref)) refs.set(ref, sha);
  }
  return refs;
}

// ---------------------------------------------------------------------------------------------
// Facts: what the world already holds
// ---------------------------------------------------------------------------------------------

export interface RegistryFacts {
  /** Every version of each public package that the registry serves; empty when it has none. */
  readonly versions: Readonly<Record<string, readonly string[]>>;
  readonly distTags: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly integrity: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export async function readRegistry(environment: ReleaseEnvironment): Promise<RegistryFacts> {
  const versions: Record<string, string[]> = {};
  const distTags: Record<string, Record<string, string>> = {};
  const integrity: Record<string, Record<string, string>> = {};
  for (const entry of PUBLIC_PACKAGES) {
    const url = `${environment.registry}${entry.name.replace("/", "%2F")}`;
    const { status, response } = await request(environment, "GET", url, {
      accept404: true,
      anonymous: true,
    });
    if (status === 404) {
      versions[entry.name] = [];
      continue;
    }
    const metadata = (await response.json()) as {
      versions?: Record<string, { dist?: { integrity?: string } }>;
      "dist-tags"?: Record<string, string>;
    };
    versions[entry.name] = Object.keys(metadata.versions ?? {});
    distTags[entry.name] = metadata["dist-tags"] ?? {};
    integrity[entry.name] = Object.fromEntries(
      Object.entries(metadata.versions ?? {}).map(([version, value]) => [
        version,
        value.dist?.integrity ?? "",
      ]),
    );
  }
  return { distTags, integrity, versions };
}

export interface ReleaseObject {
  readonly id: number;
  readonly tag_name: string;
  readonly name: string;
  readonly body: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly html_url?: string;
  readonly assets: readonly {
    id: number;
    name: string;
    size: number;
    browser_download_url: string;
  }[];
}

/** The release for a tag, published or draft, or none. Drafts are listed only to writers. */
export async function findRelease(
  environment: ReleaseEnvironment,
  tag: string,
): Promise<ReleaseObject | undefined> {
  const published = await api<ReleaseObject>(
    environment,
    "GET",
    `/releases/tags/${encodeURIComponent(tag)}`,
    { accept404: true },
  );
  if (published !== undefined) return published;
  for (let page = 1; page <= 20; page += 1) {
    const listed =
      (await api<ReleaseObject[]>(
        environment,
        "GET",
        `/releases?draft=true&limit=50&page=${page}`,
      )) ?? [];
    const match = listed.find((release) => release.tag_name === tag);
    if (match !== undefined) return match;
    if (listed.length < 50) return undefined;
  }
  return undefined;
}

/** The state of every status a commit has, by context. */
async function statusesOf(
  environment: ReleaseEnvironment,
  sha: string,
): Promise<Map<string, string>> {
  const combined = await api<{ statuses?: { context: string; status: string }[] }>(
    environment,
    "GET",
    `/commits/${sha}/status?limit=100`,
  );
  return new Map((combined?.statuses ?? []).map((entry) => [entry.context, entry.status]));
}

/** What main requires of a change, as the same jobs report it for a pull request and for a push. */
export async function requiredContexts(
  environment: ReleaseEnvironment,
): Promise<{ pull: string[]; push: string[] }> {
  const branch = await api<{ status_check_contexts?: string[] }>(
    environment,
    "GET",
    "/branches/main",
  );
  const pull = branch?.status_check_contexts ?? [];
  return { pull, push: pull.map((context) => context.replace(/\(pull_request\)$/u, "(push)")) };
}

export interface CiVerdict {
  readonly problems: string[];
  /** What showed CI passed: the commit's own push run, or the pull request that was merged. */
  readonly evidence: string | undefined;
}

/**
 * Has CI passed on `sha`, the commit being released?
 *
 * Normally the push run on that commit says so. But a merge commit whose tree is **byte-identical** to
 * the pull request head that was merged is exactly what that pull request's CI tested, so waiting for
 * a second full run of the same pipeline on the same files adds nothing. In that case the pull
 * request's passing results are accepted, as long as the push run has not failed: a failed push
 * run on identical files is a contradiction to investigate, never something to override.
 *
 * Anything else (the pull request was behind main so the merge differs, the pull request head's
 * checks are not all green, a check is missing) falls back to requiring the push run, with the same
 * messages as before.
 */
export async function ciVerdict(environment: ReleaseEnvironment, sha: string): Promise<CiVerdict> {
  const required = await requiredContexts(environment);
  if (required.push.length === 0) {
    return {
      evidence: undefined,
      problems: [
        "main has no required status checks to read, so the release cannot tell whether CI passed.",
      ],
    };
  }
  const own = await statusesOf(environment, sha);
  const notPassed = (statuses: Map<string, string>, contexts: readonly string[]) =>
    contexts.filter((context) => statuses.get(context) !== "success");
  const missing = notPassed(own, required.push);
  const pushProblems = missing.map(
    (context) =>
      `CI has not passed on ${sha.slice(0, 8)}: "${context}" is ${own.get(context) ?? "missing"}.`,
  );
  if (missing.length === 0) return { evidence: `the push run on ${sha.slice(0, 8)}`, problems: [] };

  // A failed (or errored) push run is never overridden. Missing or still running is not a failure.
  const failed = required.push.some((context) =>
    ["failure", "error"].includes(own.get(context) ?? ""),
  );
  if (failed) return { evidence: undefined, problems: pushProblems };

  // The commits a pull request's CI could have tested: this one (a fast-forward), or the heads that were
  // merged into it. Only one whose files are exactly this commit's counts.
  const parents = (await git(environment, ["rev-list", "--parents", "-n", "1", sha]))
    .split(" ")
    .slice(1);
  const tree = await git(environment, ["rev-parse", `${sha}^{tree}`]);
  for (const candidate of [sha, ...parents.slice(1)]) {
    const candidateTree = await git(environment, ["rev-parse", `${candidate}^{tree}`]).catch(
      () => "",
    );
    if (candidateTree !== tree) continue;
    const theirs = await statusesOf(environment, candidate);
    if (notPassed(theirs, required.pull).length === 0) {
      return {
        evidence: `the pull request's own run on ${candidate.slice(0, 8)}, whose files are exactly ${sha.slice(0, 8)}'s`,
        problems: [],
      };
    }
  }
  return { evidence: undefined, problems: pushProblems };
}

export async function ciProblems(environment: ReleaseEnvironment, sha: string): Promise<string[]> {
  return (await ciVerdict(environment, sha)).problems;
}

// ---------------------------------------------------------------------------------------------
// The state a release is in
// ---------------------------------------------------------------------------------------------

export type ReleaseMode = "fresh" | "resume";

export interface Observed {
  readonly version: string;
  readonly tagCommit: string | undefined;
  readonly branchCommit: string | undefined;
  readonly release: Pick<ReleaseObject, "draft"> | undefined;
  /** Packages that already have this version on the registry. */
  readonly publishedPackages: readonly string[];
}

/**
 * Decides what an existing trace of this version means. A release is only ever *fresh* (nothing of
 * it exists) or a *resume* of one this automation began (its `release/v<version>` branch exists, and
 * everything else that exists agrees with it). Anything else is a version someone else used:
 * refused, never overwritten.
 */
export function classifyRelease(
  observed: Observed,
): { mode: ReleaseMode } | { problems: string[] } {
  const { version, tagCommit, branchCommit, release, publishedPackages } = observed;
  const problems: string[] = [];
  if (branchCommit === undefined) {
    if (tagCommit !== undefined) {
      problems.push(
        `Tag v${version} already exists and no release/v${version} branch records it. A released tag is never moved or reused.`,
      );
    }
    if (release !== undefined && !release.draft) {
      problems.push(
        `A published release for v${version} already exists with no release/v${version} branch.`,
      );
    }
    if (publishedPackages.length > 0) {
      problems.push(
        `${publishedPackages.join(", ")} already ${publishedPackages.length === 1 ? "has" : "have"} version ${version} on the registry, but no release/v${version} branch records who published it. A published version is never overwritten; investigate it.`,
      );
    }
    return problems.length > 0 ? { problems } : { mode: "fresh" };
  }
  if (tagCommit !== undefined && tagCommit !== branchCommit) {
    return {
      problems: [
        `Tag v${version} is at ${tagCommit.slice(0, 8)} but release/v${version} is at ${branchCommit.slice(0, 8)}. They must agree; neither is ever moved.`,
      ],
    };
  }
  if (tagCommit !== undefined && release !== undefined && !release.draft) {
    return {
      problems: [
        `Version ${version} is already released: tag v${version} and its published release exist.`,
      ],
    };
  }
  return { mode: "resume" };
}

// ---------------------------------------------------------------------------------------------
// plan
// ---------------------------------------------------------------------------------------------

export interface PlanInput {
  readonly version: string;
  readonly actor: string;
  /** The ref the run was started on, such as `refs/heads/main`. */
  readonly ref: string;
  /** The commit the run checked out. */
  readonly sha: string;
  readonly dryRun: boolean;
  readonly title: string;
  readonly notes: string;
  readonly prerelease: boolean;
  readonly runId: string;
}

export interface ReleasePlan {
  readonly planFormat: 1;
  readonly version: string;
  readonly tag: string;
  readonly branch: string;
  readonly mode: ReleaseMode;
  readonly dryRun: boolean;
  readonly actor: string;
  readonly runId: string;
  /** The commit the release is made from: main's tip, or on resume the recorded commit's parent. */
  readonly base: string;
  /** On resume, the release commit that already exists on `release/v<version>`. */
  readonly existingCommit: string | undefined;
  /** What showed CI had passed on the base commit (its push run, or the merged pull request's run). */
  readonly ciEvidence: string | undefined;
  /** Always `edit`: the release commit is `main` plus the version edit. `main` never states a release
   * version (ADR 0082), so no commit of `main` is ever released as it is. */
  readonly versionSource: "edit";
  readonly notes: {
    readonly title: string;
    readonly body: string;
    readonly source: "draft" | "inputs" | "generated";
  };
  readonly prerelease: boolean;
  readonly known: { readonly latest: string | undefined; readonly tags: readonly string[] };
  readonly warnings: readonly string[];
}

export function maintainersFromFile(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*$/u, "").trim())
    .filter((line) => line !== "");
}

// ---------------------------------------------------------------------------------------------
// module-ranges: no release strands a first-party module (Stage 2 plan task 2, #153)
// ---------------------------------------------------------------------------------------------

/** The functions this check needs from `@ekklesia/contracts`: the CLI passes the built package
 * (installed by then), the tests pass its source. This file itself imports nothing from it, so every
 * other phase still runs before dependencies are installed. */
export interface ModuleRangeContracts {
  isVersionCompatible(version: string, range: string): boolean;
  safeParseModuleManifest(input: unknown): {
    success: boolean;
    data?: { id: string; version: string; compatibility: { platform: string } };
  };
}

export interface ModuleRangeVerdict {
  readonly problems: string[];
  /** Modules a maintainer explicitly allowed to be excluded, said aloud in the run's log. */
  readonly overridden: string[];
}

/** One `Owner/Repository` a line; `#` starts a comment. The same shape as the maintainers file. */
export function firstPartyModulesFromFile(text: string): string[] {
  return maintainersFromFile(text).filter((line) =>
    /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u.test(line),
  );
}

/**
 * Whether the version being released is one every first-party module's **latest published release**
 * admits. Before 1.0 a new minor is a breaking release, and a range written for the current line
 * (`^0.2.6`) excludes it: releasing it anyway would ship a platform that refuses to start wherever
 * that module is installed (#153). Each excluded module is a refusal, unless a maintainer names it
 * in `allowed` (the workflow's `allow_incompatible_modules` input), which turns it into a stated
 * warning. A module whose release or manifest cannot be read is refused the same way, never assumed
 * compatible. Reads are anonymous: the module repositories are public, and the job token is scoped
 * to this repository.
 */
export async function firstPartyModuleRangeVerdict(
  environment: ReleaseEnvironment,
  version: string,
  modules: readonly string[],
  allowed: readonly string[],
  contracts: ModuleRangeContracts,
): Promise<ModuleRangeVerdict> {
  const problems: string[] = [];
  const overridden: string[] = [];
  for (const unknown of allowed.filter((name) => !modules.includes(name))) {
    problems.push(
      `allow_incompatible_modules names ${unknown}, which is not listed in ${FIRST_PARTY_MODULES_FILE}.`,
    );
  }
  for (const repository of modules) {
    const refuse = (reason: string) => {
      if (allowed.includes(repository)) {
        overridden.push(`${reason} Released anyway: a maintainer allowed ${repository}.`);
      } else {
        problems.push(
          `${reason} Release a version of it that supports ${version} first, or name ${repository} in allow_incompatible_modules to release anyway.`,
        );
      }
    };
    const base = `${environment.serverUrl}/api/v1/repos/${repository}`;
    let tag: string | undefined;
    try {
      const { response } = await request(environment, "GET", `${base}/releases?limit=50`, {
        anonymous: true,
      });
      const releases = (await response.json()) as {
        tag_name?: string;
        draft?: boolean;
        published_at?: string;
      }[];
      tag = releases
        .filter((release) => release.draft !== true && typeof release.tag_name === "string")
        .sort((left, right) =>
          String(right.published_at).localeCompare(String(left.published_at)),
        )[0]?.tag_name;
    } catch {
      tag = undefined;
    }
    if (tag === undefined) {
      refuse(`${repository}'s latest published release could not be read.`);
      continue;
    }
    let manifest: unknown;
    try {
      const { response } = await request(
        environment,
        "GET",
        `${base}/raw/ekklesia.module.json?ref=${encodeURIComponent(tag)}`,
        { anonymous: true },
      );
      manifest = JSON.parse(await response.text());
    } catch {
      refuse(`${repository} ${tag}'s ekklesia.module.json could not be read.`);
      continue;
    }
    const parsed = contracts.safeParseModuleManifest(manifest);
    if (!parsed.success || parsed.data === undefined) {
      refuse(`${repository} ${tag}'s manifest is not one this release reads.`);
      continue;
    }
    const { id, version: moduleVersion, compatibility } = parsed.data;
    if (!contracts.isVersionCompatible(version, compatibility.platform)) {
      refuse(
        `${id} ${moduleVersion} (${repository} ${tag}) declares platform ${compatibility.platform}, which excludes ${version}: an installation running it would not start on this release.`,
      );
    }
  }
  return { overridden, problems };
}

/** The merged pull requests between two commits, as a starting point for release notes: only what
 * Git records, in Git's own words. */
export async function generatedNotes(
  environment: ReleaseEnvironment,
  title: string,
  from: string | undefined,
  to: string,
): Promise<string> {
  const range = from === undefined ? [to] : [`${from}..${to}`];
  const log = await git(environment, ["log", "--first-parent", "--format=%s", ...range]);
  const items = log
    .split("\n")
    .filter(Boolean)
    .map((subject) => {
      const merge = /^Merge pull request '(.+)' \((#\d+)\) from /u.exec(subject);
      return merge === null ? subject : `${merge[1]} (${merge[2]})`;
    })
    .filter((subject) => !/^chore\(release\)/u.test(subject))
    .map((subject) => `- ${subject}`);
  return [
    `# ${title}`,
    "",
    "## Changes",
    "",
    ...(items.length > 0 ? items : ["- No merged changes were found since the previous release."]),
    "",
    "_These notes were generated from merged pull requests. Edit this release in Gitea to refine them._",
    "",
  ].join("\n");
}

export async function planRelease(
  environment: ReleaseEnvironment,
  input: PlanInput,
): Promise<ReleasePlan> {
  const problems: string[] = [];
  const warnings: string[] = [];
  const version = input.version.trim();
  const tag = `v${version}`;
  const branch = `release/${tag}`;

  // 1. Who and where. Only an explicitly listed maintainer, only from main (a dry run may be
  //    rehearsed from any branch: it writes nothing and uses no secret).
  const maintainers = maintainersFromFile(
    await readFile(path.join(environment.workdir, MAINTAINERS_FILE), "utf8").catch(() => ""),
  );
  if (!maintainers.includes(input.actor)) {
    problems.push(
      `"${input.actor}" is not listed in ${MAINTAINERS_FILE}. Only a listed maintainer may run a release.`,
    );
  }
  if (input.ref !== "refs/heads/main" && !input.dryRun) {
    problems.push(
      `A release runs only on main, not ${input.ref}. A dry run may be rehearsed anywhere.`,
    );
  }
  if (parseVersion(version) === undefined) {
    problems.push(
      `"${version}" is not a release version. Use MAJOR.MINOR.PATCH, such as 0.2.8: no "v" prefix, no suffix.`,
    );
    throw new ReleaseRefusal(problems);
  }

  // 2. Facts, read once.
  const refs = await remoteRefs(environment, [
    "refs/tags/v*",
    `refs/heads/${branch}`,
    "refs/heads/main",
  ]);
  const tags = [...refs.keys()]
    .filter((ref) => ref.startsWith("refs/tags/v"))
    .map((ref) => ref.slice("refs/tags/v".length));
  const registry = await readRegistry(environment);
  const published = [...new Set(Object.values(registry.versions).flat())];
  const tagCommit = refs.get(`refs/tags/${tag}`);
  const branchCommit = refs.get(`refs/heads/${branch}`);
  const mainTip = refs.get("refs/heads/main");
  const release = await findRelease(environment, tag).catch(() => {
    warnings.push(
      "Draft releases could not be read with this credential; notes may not come from one.",
    );
    return undefined;
  });
  const publishedPackages = PUBLIC_PACKAGES.filter((entry) =>
    (registry.versions[entry.name] ?? []).includes(version),
  ).map((entry) => entry.name);

  // 3. What state this version is in.
  const state = classifyRelease({ branchCommit, publishedPackages, release, tagCommit, version });
  if ("problems" in state) problems.push(...state.problems);
  const classified = "mode" in state;
  const mode: ReleaseMode = "mode" in state ? state.mode : "fresh";

  // 4. Is it the next version? On resume the version's own traces are not "existing". The released
  //    versions come from the tags and the registry only; main contributes just its development
  //    line (ADR 0082), the line a release from it may belong to.
  const others = (values: readonly string[]) => values.filter((value) => value !== version);
  const checkedOutVersion = await git(environment, ["show", `${input.sha}:package.json`])
    .then((text) => (JSON.parse(text) as { version?: unknown }).version)
    .catch(() => undefined);
  let line = developmentLineOf(checkedOutVersion);
  const versionSource: ReleasePlan["versionSource"] = "edit";

  // 5. What is being released, and has CI passed on it.
  let base = input.sha;
  let existingCommit: string | undefined;
  if (mode === "resume" && branchCommit !== undefined) {
    existingCommit = branchCommit;
    await git(environment, ["fetch", "--quiet", remoteUrl(environment), `refs/heads/${branch}`], {
      authenticated: true,
    });
    // What was recorded decides what is being released: its parent when it is a version edit, itself
    // when it is a commit of main that already carried the version.
    const tip = input.dryRun ? "HEAD" : await fetchMain(environment);
    const verdict = await verifyReleaseCommit(environment, branchCommit, version, tip);
    if ("problems" in verdict) {
      problems.push(...verdict.problems);
    } else {
      base = await git(environment, ["rev-parse", `${branchCommit}^`]);
      // The recorded commit's parent decides the line, whatever main has moved on to since.
      line = await git(environment, ["show", `${base}:package.json`])
        .then((text) => developmentLineOf((JSON.parse(text) as { version?: unknown }).version))
        .catch(() => line);
    }
  } else if (input.ref === "refs/heads/main") {
    if (mainTip !== undefined && mainTip !== input.sha) {
      problems.push(
        `main is at ${mainTip.slice(0, 8)} but this run checked out ${input.sha.slice(0, 8)}. Run the release again so it releases main's current tip.`,
      );
    }
  }
  // 5b. Is it a version that may be released? On resume the version's own traces are not "existing".
  if (classified) {
    problems.push(
      ...requestedVersionProblems(
        version,
        { published: others(published), tags: others(tags) },
        line,
      ),
    );
  }
  const verdict = await ciVerdict(environment, base).catch(
    (error: unknown): CiVerdict => ({
      evidence: undefined,
      problems: [`CI status could not be read: ${(error as Error).message}`],
    }),
  );
  const ci = verdict.problems;
  if (input.ref === "refs/heads/main" || mode === "resume") problems.push(...ci);
  else warnings.push(...ci.map((entry) => `(dry run on ${input.ref}) ${entry}`));

  if (problems.length > 0) throw new ReleaseRefusal(problems);

  // 6. Notes: human-written first (inputs, then a draft prepared in Gitea), generated last.
  const title = input.title.trim() || release?.name.trim() || `Ekklesia v${version}`;
  const inputNotes = input.notes.replaceAll("\\n", "\n").trim();
  let body = inputNotes;
  let source: "draft" | "inputs" | "generated" = "inputs";
  if (body === "" && release?.draft === true && release.body.trim() !== "") {
    body = release.body;
    source = "draft";
  }
  if (body === "") {
    const lastPublished = highestVersion(others(published).filter((entry) => tags.includes(entry)));
    // A release commit is not in main's history, so its objects may not be in this checkout yet.
    const lastCommit =
      lastPublished === undefined ? undefined : refs.get(`refs/tags/v${lastPublished}`);
    if (lastCommit !== undefined) {
      await git(environment, ["cat-file", "-e", `${lastCommit}^{commit}`]).catch(() =>
        git(
          environment,
          ["fetch", "--quiet", remoteUrl(environment), `refs/tags/v${lastPublished}`],
          {
            authenticated: true,
          },
        ),
      );
    }
    body = await generatedNotes(environment, title, lastCommit, base).catch(() => `# ${title}\n`);
    source = "generated";
  }
  return {
    actor: input.actor,
    base,
    branch,
    ciEvidence: verdict.evidence,
    dryRun: input.dryRun,
    existingCommit,
    known: { latest: highestVersion([...tags, ...published]), tags },
    mode,
    notes: { body, source, title },
    planFormat: 1,
    prerelease: input.prerelease,
    runId: input.runId,
    tag,
    version,
    versionSource,
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------
// commit
// ---------------------------------------------------------------------------------------------

const RELEASE_AUTHOR = {
  GIT_AUTHOR_EMAIL: "release@ekklesia.invalid",
  GIT_AUTHOR_NAME: "Ekklesia release workflow",
  GIT_COMMITTER_EMAIL: "release@ekklesia.invalid",
  GIT_COMMITTER_NAME: "Ekklesia release workflow",
};

/** The tree `base` would have with the version edit applied, built in a scratch worktree that is
 * removed again. This is what a release commit's tree must equal, whoever made the commit. */
export async function versionTree(
  environment: ReleaseEnvironment,
  base: string,
  version: string,
): Promise<{ tree: string; changed: readonly string[] }> {
  const scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-release-tree-"));
  try {
    await git(environment, ["worktree", "add", "--quiet", "--detach", scratch, base]);
    // A tree the edit cannot be made on (a package off main's development version) is a refusal.
    const { changed } = await applyVersionBump(scratch, version).catch((error: unknown) => {
      throw error instanceof VersionEditError ? new ReleaseRefusal(error.problems) : error;
    });
    await git(environment, ["add", "--all"], { cwd: scratch });
    const tree = await git(environment, ["write-tree"], { cwd: scratch });
    return { changed, tree };
  } finally {
    await git(environment, ["worktree", "remove", "--force", scratch]).catch(() => undefined);
    await rm(scratch, { force: true, recursive: true });
  }
}

/** The tip of `main` on the server, fetched into the object store, as a commit id. */
export async function fetchMain(environment: ReleaseEnvironment): Promise<string> {
  await git(environment, ["fetch", "--quiet", remoteUrl(environment), "refs/heads/main"], {
    authenticated: true,
  });
  return git(environment, ["rev-parse", "FETCH_HEAD"]);
}

/** What is wrong with a release commit, or nothing: one parent that is main's history, exactly the
 * version edit and nothing else, and a tree that is consistent at the version. */
export async function releaseCommitProblems(
  environment: ReleaseEnvironment,
  commit: string,
  version: string,
  options: { ancestorOf: string },
): Promise<string[]> {
  const problems: string[] = [];
  const parents = (await git(environment, ["rev-list", "--parents", "-n", "1", commit]))
    .split(" ")
    .slice(1);
  if (parents.length !== 1)
    return [`Release commit ${commit.slice(0, 8)} must have exactly one parent.`];
  const parent = parents[0] as string;
  const ancestor = await git(environment, [
    "merge-base",
    "--is-ancestor",
    parent,
    options.ancestorOf,
  ]).then(
    () => true,
    () => false,
  );
  if (!ancestor)
    problems.push(`The release commit's parent ${parent.slice(0, 8)} is not in main's history.`);
  const expected = await versionTree(environment, parent, version).catch((error: unknown) => {
    problems.push((error as Error).message);
    return undefined;
  });
  const actual = await git(environment, ["rev-parse", `${commit}^{tree}`]);
  if (expected !== undefined && expected.tree !== actual) {
    problems.push(
      `Release commit ${commit.slice(0, 8)} is not exactly its parent with the version edit applied: its tree differs from the expected one.`,
    );
  }
  problems.push(...(await worktreeVersionProblems(environment, commit, version)));
  return problems;
}

async function worktreeVersionProblems(
  environment: ReleaseEnvironment,
  commit: string,
  version: string,
): Promise<string[]> {
  const scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-release-check-"));
  try {
    await git(environment, ["worktree", "add", "--quiet", "--detach", scratch, commit]);
    return await versionedTreeProblems(scratch, version);
  } finally {
    await git(environment, ["worktree", "remove", "--force", scratch]).catch(() => undefined);
    await rm(scratch, { force: true, recursive: true });
  }
}

/** That a commit is a release commit (its parent, in main's history, with the version edit applied
 * and nothing else), or why it is not. */
export async function verifyReleaseCommit(
  environment: ReleaseEnvironment,
  commit: string,
  version: string,
  ancestorOf: string,
): Promise<{ source: "edit" } | { problems: string[] }> {
  const problems = await releaseCommitProblems(environment, commit, version, { ancestorOf });
  return problems.length === 0 ? { source: "edit" } : { problems };
}

/** The ref a release commit's bundle carries it under: a bundle holds refs, never bare commit ids. */
export const bundleRef = (version: string) => `refs/release-bundle/v${version}`;

/**
 * Writes a bundle holding the release commit (its parent is a prerequisite, which every checkout of
 * main's history has) and proves it can be read. `git bundle create` refuses a bare commit id ("empty
 * bundle"), so the commit is named by a temporary ref. Any failure stops the release: the publish job
 * has no other way to get a commit that exists only here.
 */
export async function createReleaseBundle(
  environment: ReleaseEnvironment,
  result: { readonly commit: string; readonly parent: string },
  version: string,
  file: string,
): Promise<void> {
  const ref = bundleRef(version);
  await git(environment, ["update-ref", ref, result.commit]);
  try {
    await git(environment, ["bundle", "create", "--quiet", file, ref, `^${result.parent}`]);
    await git(environment, ["bundle", "verify", "--quiet", file]);
  } finally {
    await git(environment, ["update-ref", "-d", ref]).catch(() => undefined);
  }
}

/**
 * Makes sure the release commit is in this checkout, and says how it got here.
 *
 * - Already here: the same job, or a commit of main's history.
 * - From the bundle the prepare job made: the normal way for a fresh release, whose branch does not
 *   exist yet.
 * - From `release/v<version>` on the server: only when that branch exists (a resumed release), which
 *   the caller knows from listing the server's refs. Whether a branch exists is never guessed from a
 *   failed fetch, so an authentication or network failure is reported as itself.
 *
 * Whatever arrives must be exactly the commit that was verified.
 */
export async function obtainReleaseCommit(
  environment: ReleaseEnvironment,
  state: Pick<ReleaseState, "commit" | "version" | "branch">,
  outDirectory: string,
  branchOnServer: string | undefined,
): Promise<"present" | "bundle" | "branch"> {
  const present = async () =>
    (await git(environment, ["cat-file", "-t", state.commit]).catch(() => "")) === "commit";
  if (await present()) return "present";
  const bundle = path.join(outDirectory, BUNDLE_FILE);
  const hasBundle = await stat(bundle).then(
    (entry) => entry.isFile(),
    () => false,
  );
  let how: "bundle" | "branch";
  if (hasBundle) {
    // The bundle names its ref; a failure here is a real failure (a corrupt artifact, a missing
    // prerequisite), reported with Git's own words.
    await git(environment, ["fetch", "--quiet", bundle, bundleRef(state.version)]);
    how = "bundle";
  } else if (branchOnServer !== undefined) {
    await git(
      environment,
      ["fetch", "--quiet", remoteUrl(environment), `refs/heads/${state.branch}`],
      {
        authenticated: true,
      },
    );
    how = "branch";
  } else {
    throw new ReleaseRefusal([
      `The release commit ${state.commit.slice(0, 8)} is not in this checkout, the artifact holds no ${BUNDLE_FILE}, and ${state.branch} does not exist on the server, so there is nothing to record. Run the release again from the start.`,
    ]);
  }
  const fetched = await git(environment, ["rev-parse", "FETCH_HEAD"]);
  if (fetched !== state.commit || !(await present())) {
    throw new ReleaseRefusal([
      `What the ${how} holds (${fetched.slice(0, 8)}) is not the release commit that was verified (${state.commit.slice(0, 8)}).`,
    ]);
  }
  return how;
}

export interface CommitResult {
  readonly source: "edit";
  readonly commit: string;
  readonly parent: string;
  readonly tree: string;
  readonly created: boolean;
  readonly changed: readonly string[];
}

/** Makes the release commit locally, or verifies the one a previous run recorded. Pushes nothing. */
export async function makeReleaseCommit(
  environment: ReleaseEnvironment,
  plan: ReleasePlan,
  outDirectory: string,
): Promise<CommitResult> {
  const message = [
    `chore(release): ${plan.version}`,
    "",
    `Version edit only: the release of ${plan.base.slice(0, 12)} as ${plan.tag}.`,
    `Started by ${plan.actor}; workflow run ${plan.runId}.`,
    "",
  ].join("\n");
  let result: CommitResult;
  const ancestorOf = plan.dryRun ? "HEAD" : await fetchMain(environment);
  if (plan.mode === "resume" && plan.existingCommit !== undefined) {
    const verdict = await verifyReleaseCommit(
      environment,
      plan.existingCommit,
      plan.version,
      ancestorOf,
    );
    if ("problems" in verdict) throw new ReleaseRefusal(verdict.problems);
    result = {
      changed: [],
      commit: plan.existingCommit,
      created: false,
      parent: plan.base,
      source: verdict.source,
      tree: await git(environment, ["rev-parse", `${plan.existingCommit}^{tree}`]),
    };
  } else {
    const { tree, changed } = await versionTree(environment, plan.base, plan.version);
    const commit = await git(environment, ["commit-tree", tree, "-p", plan.base, "-m", message], {
      env: RELEASE_AUTHOR,
    });
    const problems = await releaseCommitProblems(environment, commit, plan.version, {
      ancestorOf,
    });
    if (problems.length > 0) throw new ReleaseRefusal(problems);
    result = { changed, commit, created: true, parent: plan.base, source: "edit", tree };
  }
  await mkdir(outDirectory, { recursive: true });
  // The release commit exists only in this job's checkout, so the publish job receives it as a bundle.
  await createReleaseBundle(
    environment,
    result,
    plan.version,
    path.join(outDirectory, BUNDLE_FILE),
  );
  return result;
}

// ---------------------------------------------------------------------------------------------
// seal: what the gate built is exactly what will be published
// ---------------------------------------------------------------------------------------------

export interface ReleaseState {
  readonly releaseState: typeof RELEASE_STATE_FORMAT;
  readonly version: string;
  readonly tag: string;
  readonly branch: string;
  readonly mode: ReleaseMode;
  readonly source: "edit";
  readonly commit: string;
  readonly parent: string;
  readonly tree: string;
  readonly manifestSha256: string;
  /** The release directory under `release-prepared/`, holding the tarballs, SHA256SUMS, and manifest. */
  readonly trainDirectory: string;
  readonly artifacts: readonly {
    readonly name: string;
    readonly sha256: string;
    readonly size: number;
  }[];
  readonly notes: ReleasePlan["notes"];
  readonly prerelease: boolean;
  readonly actor: string;
  readonly runId: string;
}

export async function sealRelease(
  plan: ReleasePlan,
  commit: CommitResult,
  outDirectory: string,
  trainRoot: string,
): Promise<ReleaseState> {
  const directories = (await readdir(trainRoot, { withFileTypes: true })).filter((entry) =>
    entry.isDirectory(),
  );
  if (directories.length !== 1) {
    throw new ReleaseRefusal([`${trainRoot} must hold exactly one release directory.`]);
  }
  const trainDirectory = path.join(trainRoot, (directories[0] as { name: string }).name);
  const manifestBytes = await readFile(path.join(trainDirectory, PACKAGE_TRAIN_MANIFEST));
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as PackageTrainManifest;
  const problems: string[] = [];
  if (manifest.version !== plan.version) {
    problems.push(`The train is version ${manifest.version}, not ${plan.version}.`);
  }
  if (manifest.source.revision !== commit.commit) {
    problems.push(
      `The train was built from ${manifest.source.revision.slice(0, 8)}, not the release commit ${commit.commit.slice(0, 8)}.`,
    );
  }
  if (manifest.source.modified !== false)
    problems.push("The train was built from a modified tree.");
  if (manifest.packages.length !== PUBLIC_PACKAGES.length) {
    problems.push(
      `The train holds ${manifest.packages.length} packages, not ${PUBLIC_PACKAGES.length}.`,
    );
  }
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  const artifacts: { name: string; sha256: string; size: number }[] = [];
  for (const file of (await readdir(trainDirectory)).sort()) {
    const data = await readFile(path.join(trainDirectory, file));
    artifacts.push({ name: file, sha256: sha256(data), size: data.length });
  }
  const state: ReleaseState = {
    actor: plan.actor,
    artifacts,
    branch: plan.branch,
    commit: commit.commit,
    manifestSha256: sha256(manifestBytes),
    mode: plan.mode,
    notes: plan.notes,
    parent: commit.parent,
    source: commit.source,
    prerelease: plan.prerelease,
    releaseState: RELEASE_STATE_FORMAT,
    runId: plan.runId,
    tag: plan.tag,
    tree: commit.tree,
    trainDirectory: path.relative(outDirectory, trainDirectory),
    version: plan.version,
  };
  await writeFile(path.join(outDirectory, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

export async function readState(outDirectory: string): Promise<ReleaseState> {
  const state = JSON.parse(await readFile(path.join(outDirectory, STATE_FILE), "utf8")) as unknown;
  if (!isRecord(state) || state.releaseState !== RELEASE_STATE_FORMAT) {
    throw new ReleaseRefusal([`${STATE_FILE} is not a release state this tool understands.`]);
  }
  return state as unknown as ReleaseState;
}

// ---------------------------------------------------------------------------------------------
// record: reversible preparation, privileged
// ---------------------------------------------------------------------------------------------

async function sha256OfUrl(environment: ReleaseEnvironment, url: string): Promise<string> {
  const { response } = await request(environment, "GET", url);
  return sha256(new Uint8Array(await response.arrayBuffer()));
}

/** Makes sure every artifact is attached to the release, byte for byte. A present asset with other
 * bytes is a hard stop: nothing is replaced. */
export async function ensureAssets(
  environment: ReleaseEnvironment,
  releaseId: number,
  files: readonly { name: string; path: string; sha256: string; size: number }[],
): Promise<void> {
  const release = await api<ReleaseObject>(environment, "GET", `/releases/${releaseId}`);
  const present = new Map((release?.assets ?? []).map((asset) => [asset.name, asset]));
  for (const file of files) {
    const existing = present.get(file.name);
    if (existing === undefined) {
      const form = new FormData();
      form.append("attachment", new Blob([await readFile(file.path)]), file.name);
      await api(
        environment,
        "POST",
        `/releases/${releaseId}/assets?name=${encodeURIComponent(file.name)}`,
        {
          body: form,
        },
      );
    }
  }
  const after = await api<ReleaseObject>(environment, "GET", `/releases/${releaseId}`);
  const problems: string[] = [];
  for (const file of files) {
    const asset = (after?.assets ?? []).find((entry) => entry.name === file.name);
    if (asset === undefined) {
      problems.push(`${file.name} is not attached to the release.`);
      continue;
    }
    const remote = await sha256OfUrl(environment, asset.browser_download_url);
    if (remote !== file.sha256) {
      problems.push(
        `${file.name} on the release has other bytes than the artifact (${remote.slice(0, 12)} vs ${file.sha256.slice(0, 12)}). It is not replaced.`,
      );
    }
  }
  if (problems.length > 0) throw new ReleaseRefusal(problems);
}

function artifactFiles(state: ReleaseState, outDirectory: string) {
  return state.artifacts.map((artifact) => ({
    ...artifact,
    path: path.join(outDirectory, state.trainDirectory, artifact.name),
  }));
}

export async function recordRelease(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  outDirectory: string,
): Promise<{ draftId: number; pushed: boolean }> {
  if (environment.token === undefined)
    throw new ReleaseRefusal(["Recording a release needs a credential."]);
  // The artifact crossed a job boundary: everything is verified again from the repository's own history.
  const refs = await remoteRefs(environment, ["refs/heads/main", `refs/heads/${state.branch}`]);
  if (refs.get("refs/heads/main") === undefined)
    throw new ReleaseRefusal(["main could not be read."]);
  const mainCommit = await fetchMain(environment);
  await obtainReleaseCommit(
    environment,
    state,
    outDirectory,
    refs.get(`refs/heads/${state.branch}`),
  );
  const verdict = await verifyReleaseCommit(
    environment,
    state.commit,
    state.version,
    mainCommit,
  ).catch((error: unknown) => ({ problems: [(error as Error).message] }));
  const problems = "problems" in verdict ? [...verdict.problems] : [];
  if ((await git(environment, ["rev-parse", `${state.commit}^{tree}`])) !== state.tree) {
    problems.push("The release commit's tree is not the one that was built and proven.");
  }
  if (problems.length > 0) throw new ReleaseRefusal(problems);

  // The release branch: created if absent, accepted if it is exactly this commit, otherwise a stop.
  const onServer = refs.get(`refs/heads/${state.branch}`);
  let pushed = false;
  if (onServer === undefined) {
    await git(
      environment,
      ["push", "--quiet", remoteUrl(environment), `${state.commit}:refs/heads/${state.branch}`],
      {
        authenticated: true,
      },
    );
    pushed = true;
    // Whatever the push said, the branch must now be exactly the verified commit.
    const after = (await remoteRefs(environment, [`refs/heads/${state.branch}`])).get(
      `refs/heads/${state.branch}`,
    );
    if (after !== state.commit) {
      throw new ReleaseRefusal([
        `${state.branch} is ${after === undefined ? "absent" : after.slice(0, 8)} after the push, not the release commit ${state.commit.slice(0, 8)}.`,
      ]);
    }
  } else if (onServer !== state.commit) {
    throw new ReleaseRefusal([
      `${state.branch} is at ${onServer.slice(0, 8)}, not the release commit ${state.commit.slice(0, 8)}. It is not moved.`,
    ]);
  }

  // The draft release. Created, or the existing draft reused; a published one is left to `finalize`.
  let release = await findRelease(environment, state.tag);
  if (release === undefined) {
    release = await api<ReleaseObject>(environment, "POST", "/releases", {
      json: {
        body: state.notes.body,
        draft: true,
        name: state.notes.title,
        prerelease: state.prerelease,
        tag_name: state.tag,
        target_commitish: state.commit,
      },
    });
  } else if (release.draft) {
    release = await api<ReleaseObject>(environment, "PATCH", `/releases/${release.id}`, {
      json: {
        body: state.notes.body,
        name: state.notes.title,
        prerelease: state.prerelease,
        target_commitish: state.commit,
      },
    });
  }
  if (release === undefined) throw new ReleaseRefusal(["The draft release could not be prepared."]);
  await ensureAssets(environment, release.id, artifactFiles(state, outDirectory));
  return { draftId: release.id, pushed };
}

// ---------------------------------------------------------------------------------------------
// finalize: irreversible, and only after everything is verified
// ---------------------------------------------------------------------------------------------

/** What is wrong with the published packages against the train that was proven, or nothing. */
export async function publishedProblems(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  manifest: PackageTrainManifest,
): Promise<string[]> {
  const problems: string[] = [];
  const registry = await readRegistry(environment);
  for (const entry of manifest.packages) {
    if (!(registry.versions[entry.name] ?? []).includes(state.version)) {
      problems.push(`${entry.name}@${state.version} is not on the registry.`);
      continue;
    }
    if (registry.integrity[entry.name]?.[state.version] !== entry.integrity) {
      problems.push(`${entry.name}@${state.version} on the registry is not the proven artifact.`);
    }
    if (registry.distTags[entry.name]?.latest !== state.version) {
      problems.push(
        `${entry.name}'s latest tag is ${registry.distTags[entry.name]?.latest ?? "unset"}, not ${state.version}.`,
      );
    }
  }
  return problems;
}

export interface ReleaseReport {
  readonly version: string;
  readonly tag: string;
  readonly commit: string;
  readonly releaseUrl: string;
  readonly packages: readonly { name: string; version: string; integrity: string }[];
  readonly assets: readonly string[];
  readonly status: "released";
}

/**
 * What a publication record must say to belong to this release: the tool's own record, for this
 * version, revision, and proven train.
 */
export function recordProblems(
  data: Uint8Array,
  state: Pick<ReleaseState, "version" | "commit" | "manifestSha256">,
  where: string,
): string[] {
  let record: unknown;
  try {
    record = JSON.parse(Buffer.from(data).toString("utf8"));
  } catch {
    return [`${where} is not a publication record (it is not JSON).`];
  }
  const train = isRecord(record) && isRecord(record.packageTrain) ? record.packageTrain : undefined;
  if (
    train === undefined ||
    train.version !== state.version ||
    train.revision !== state.commit ||
    train.manifestSha256 !== state.manifestSha256
  ) {
    return [
      `${where} is not the publication record of ${state.version} at ${state.commit.slice(0, 8)}.`,
    ];
  }
  return [];
}

/**
 * The publication record is evidence of how the packages were first published. A rerun publishes
 * nothing new, so its record differs (every package "already-present", another time); it is not the
 * same bytes and must not be required to be. The first record on the release is kept, once it is
 * checked to belong to this release; only if there is none is this run's attached.
 */
export async function keepOrAttachRecord(
  environment: ReleaseEnvironment,
  release: ReleaseObject,
  state: Pick<ReleaseState, "version" | "commit" | "manifestSha256">,
  data: Uint8Array,
): Promise<"kept" | "attach"> {
  const existing = release.assets.find((asset) => asset.name === PUBLICATION_RECORD);
  if (existing === undefined) {
    const problems = recordProblems(data, state, "This run's publication record");
    if (problems.length > 0) throw new ReleaseRefusal(problems);
    return "attach";
  }
  const stored = new Uint8Array(
    await (await request(environment, "GET", existing.browser_download_url)).response.arrayBuffer(),
  );
  const problems = recordProblems(stored, state, `${PUBLICATION_RECORD} on the release`);
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  return "kept";
}

export async function finalizeRelease(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  outDirectory: string,
  options: { publicationRecord?: string },
): Promise<ReleaseReport> {
  if (environment.token === undefined)
    throw new ReleaseRefusal(["Finalizing a release needs a credential."]);
  const trainDirectory = path.join(outDirectory, state.trainDirectory);
  const manifest = JSON.parse(
    await readFile(path.join(trainDirectory, PACKAGE_TRAIN_MANIFEST), "utf8"),
  ) as PackageTrainManifest;

  // 1. Every package is on the registry, byte-for-byte the proven artifact, with `latest` moved.
  const packageProblems = await publishedProblems(environment, state, manifest);
  if (packageProblems.length > 0) throw new ReleaseRefusal(packageProblems);

  // 2. Every artifact (and the publication record) is on the release, unchanged.
  let release = await findRelease(environment, state.tag);
  if (release === undefined)
    throw new ReleaseRefusal([`There is no release prepared for ${state.tag}.`]);
  const files = artifactFiles(state, outDirectory);
  const expectedAssets = files.map((file) => file.name);
  if (options.publicationRecord !== undefined) {
    expectedAssets.push(PUBLICATION_RECORD);
    const data = await readFile(options.publicationRecord);
    const kept = await keepOrAttachRecord(environment, release, state, data);
    if (kept === "attach") {
      files.push({
        name: PUBLICATION_RECORD,
        path: options.publicationRecord,
        sha256: sha256(data),
        size: data.length,
      });
    }
  }
  await ensureAssets(environment, release.id, files);

  // 3. The tag: the verified commit, never another, never moved.
  const tags = await remoteRefs(environment, [`refs/tags/${state.tag}`]);
  const existing = tags.get(`refs/tags/${state.tag}`);
  if (existing !== undefined && existing !== state.commit) {
    throw new ReleaseRefusal([
      `Tag ${state.tag} is at ${existing.slice(0, 8)}, not the release commit ${state.commit.slice(0, 8)}. It is never moved.`,
    ]);
  }
  if (existing === undefined) {
    await git(
      environment,
      ["push", "--quiet", remoteUrl(environment), `${state.commit}:refs/tags/${state.tag}`],
      {
        authenticated: true,
      },
    );
  }

  // 4. Publish the release.
  if (release.draft) {
    release = await api<ReleaseObject>(environment, "PATCH", `/releases/${release.id}`, {
      json: { draft: false },
    });
  }

  // 5. Verify the outcome, and only then report it.
  const verdict: string[] = [];
  const final = await findRelease(environment, state.tag);
  if (final === undefined || final.draft) verdict.push(`Release ${state.tag} is not published.`);
  const finalTag = (await remoteRefs(environment, [`refs/tags/${state.tag}`])).get(
    `refs/tags/${state.tag}`,
  );
  if (finalTag !== state.commit)
    verdict.push(`Tag ${state.tag} does not point at the release commit.`);
  for (const name of expectedAssets) {
    if (!(final?.assets ?? []).some((asset) => asset.name === name)) {
      verdict.push(`${name} is missing from the published release.`);
    }
  }
  verdict.push(...(await publishedProblems(environment, state, manifest)));
  if (verdict.length > 0) throw new ReleaseRefusal(verdict);
  return {
    assets: expectedAssets,
    commit: state.commit,
    packages: manifest.packages.map((entry) => ({
      integrity: entry.integrity,
      name: entry.name,
      version: entry.version,
    })),
    releaseUrl: `${environment.serverUrl}/${environment.repository}/releases/tag/${state.tag}`,
    status: "released",
    tag: state.tag,
    version: state.version,
  };
}

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

function flagEnabled(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return ["true", "1", "yes"].includes(value.trim().toLowerCase());
}

function environmentFromProcess(): ReleaseEnvironment {
  const variable = (name: string) => process.env[name]?.trim() || undefined;
  const repository = variable("GITHUB_REPOSITORY");
  const serverUrl = variable("GITHUB_SERVER_URL");
  const registry = variable("EKKLESIA_PACKAGES_REGISTRY");
  if (repository === undefined || serverUrl === undefined || registry === undefined) {
    throw new ReleaseRefusal([
      "GITHUB_REPOSITORY, GITHUB_SERVER_URL, and EKKLESIA_PACKAGES_REGISTRY must be set.",
    ]);
  }
  return {
    fetch,
    registry: registry.endsWith("/") ? registry : `${registry}/`,
    repository,
    serverUrl: serverUrl.replace(/\/$/u, ""),
    token: variable("RELEASE_TOKEN"),
    workdir: process.cwd(),
  };
}

async function writeOutputs(values: Record<string, string>): Promise<void> {
  const file = process.env.GITHUB_OUTPUT;
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
  if (file !== undefined && file !== "") await appendFile(file, lines.join(""));
  for (const line of lines) process.stdout.write(`output: ${line}`);
}

async function ignoreOutputDirectory(environment: ReleaseEnvironment): Promise<void> {
  // The gate refuses a tree with files Git does not ignore; this directory is the run's own.
  const exclude = (await git(environment, ["rev-parse", "--git-path", "info/exclude"])).trim();
  const file = path.resolve(environment.workdir, exclude);
  const current = await readFile(file, "utf8").catch(() => "");
  if (!current.split("\n").includes(`/${OUTPUT_DIRECTORY}/`)) {
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(
      file,
      `${current.endsWith("\n") || current === "" ? "" : "\n"}/${OUTPUT_DIRECTORY}/\n`,
    );
  }
}

async function main(argv: readonly string[]): Promise<void> {
  const command = argv[0];
  const environment = environmentFromProcess();
  const out = path.resolve(environment.workdir, OUTPUT_DIRECTORY);
  const flag = (name: string) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  switch (command) {
    case "plan": {
      await ignoreOutputDirectory(environment);
      const input: PlanInput = {
        actor: process.env.RELEASE_ACTOR ?? "",
        dryRun: flagEnabled(process.env.RELEASE_DRY_RUN, false),
        notes: process.env.RELEASE_NOTES ?? "",
        prerelease: flagEnabled(process.env.RELEASE_PRERELEASE, true),
        ref: process.env.GITHUB_REF ?? "",
        runId: process.env.GITHUB_RUN_ID ?? "local",
        sha: process.env.GITHUB_SHA ?? (await git(environment, ["rev-parse", "HEAD"])),
        title: process.env.RELEASE_TITLE ?? "",
        version: process.env.RELEASE_VERSION ?? "",
      };
      const plan = await planRelease(environment, input);
      await mkdir(out, { recursive: true });
      await writeFile(path.join(out, PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`);
      process.stdout.write(
        `Release ${plan.tag}: ${plan.mode}${plan.dryRun ? " (dry run)" : ""} from ${plan.base.slice(0, 12)}; notes: ${plan.notes.source}.\nCI passed: ${plan.ciEvidence ?? "not shown (a dry run on another branch)"}.\n`,
      );
      for (const warning of plan.warnings) process.stdout.write(`warning: ${warning}\n`);
      await writeOutputs({ mode: plan.dryRun ? "dry-run" : "release", version: plan.version });
      break;
    }
    case "commit": {
      const plan = JSON.parse(await readFile(path.join(out, PLAN_FILE), "utf8")) as ReleasePlan;
      const result = await makeReleaseCommit(environment, plan, out);
      await writeFile(path.join(out, "commit.json"), `${JSON.stringify(result, null, 2)}\n`);
      process.stdout.write(
        `Release commit ${result.commit} (${result.created ? "new" : "recorded"}); ${result.changed.length} files carry the version.\n`,
      );
      await writeOutputs({ commit: result.commit });
      break;
    }
    case "seal": {
      const plan = JSON.parse(await readFile(path.join(out, PLAN_FILE), "utf8")) as ReleasePlan;
      const commit = JSON.parse(
        await readFile(path.join(out, "commit.json"), "utf8"),
      ) as CommitResult;
      const train = path.resolve(
        environment.workdir,
        flag("--train") ?? path.join(OUTPUT_DIRECTORY, "package-train"),
      );
      const state = await sealRelease(plan, commit, out, train);
      process.stdout.write(
        `Sealed ${state.tag}: ${state.artifacts.length} artifacts, manifest ${state.manifestSha256}.\n`,
      );
      await writeOutputs({ commit: state.commit, manifest_sha256: state.manifestSha256 });
      break;
    }
    case "record": {
      const state = await readState(out);
      const result = await recordRelease(environment, state, out);
      process.stdout.write(
        `Recorded ${state.tag}: ${result.pushed ? "pushed" : "found"} ${state.branch}, draft release #${result.draftId} holds ${state.artifacts.length} verified artifacts.\n`,
      );
      break;
    }
    case "finalize": {
      const state = await readState(out);
      const record = flag("--record");
      const report = await finalizeRelease(
        environment,
        state,
        out,
        record === undefined ? {} : { publicationRecord: record },
      );
      await writeFile(
        path.join(out, "release-report.json"),
        `${JSON.stringify(report, null, 2)}\n`,
      );
      process.stdout.write(
        [
          `Released ${report.tag} at ${report.commit}.`,
          `Release: ${report.releaseUrl}`,
          ...report.packages.map((entry) => `  ${entry.name}@${entry.version}  ${entry.integrity}`),
          "",
        ].join("\n"),
      );
      break;
    }
    case "module-ranges": {
      // Runs after `pnpm install` and a contracts build, so the built package is there to use.
      const contracts = (await import(
        pathToFileURL(path.join(environment.workdir, "packages/contracts/dist/index.js")).href
      )) as ModuleRangeContracts;
      const modules = firstPartyModulesFromFile(
        await readFile(path.join(environment.workdir, FIRST_PARTY_MODULES_FILE), "utf8").catch(
          () => "",
        ),
      );
      const allowed = (process.env.RELEASE_ALLOW_INCOMPATIBLE_MODULES ?? "")
        .split(/[\s,]+/u)
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");
      const version = (process.env.RELEASE_VERSION ?? "").trim();
      const verdict = await firstPartyModuleRangeVerdict(
        environment,
        version,
        modules,
        allowed,
        contracts,
      );
      for (const line of verdict.overridden) process.stdout.write(`warning: ${line}\n`);
      if (verdict.problems.length > 0) throw new ReleaseRefusal(verdict.problems);
      const listed = modules.length === 0 ? "none listed" : modules.join(", ");
      process.stdout.write(
        verdict.overridden.length === 0
          ? `Every first-party module admits ${version} (${listed}).\n`
          : `No first-party module blocks ${version}: ${verdict.overridden.length} excluded and allowed by a maintainer (${listed}).\n`,
      );
      break;
    }
    case "version-check": {
      const problems = await versionedTreeProblems(environment.workdir, flag("--version") ?? "");
      if (problems.length > 0) throw new ReleaseRefusal(problems);
      break;
    }
    default:
      throw new ReleaseRefusal([
        "usage: node scripts/release.ts <plan|commit|module-ranges|seal|record|finalize> (inputs come from the environment)",
      ]);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    if (error instanceof ReleaseRefusal) {
      process.stderr.write(`${error.message}\n`);
    } else {
      process.stderr.write(
        `Release failed: ${error instanceof Error ? error.message : "unexpected error"}\n`,
      );
    }
    process.exitCode = 1;
  });
}

export { applyVersionBump, repositoryRoot };
