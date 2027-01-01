import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFile,
  lstat,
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
  AUTHORIZATION_PREDICATE_TYPE,
  AuthorizationError,
  acquireVerifier,
  authorizationStatement,
  parseReleaseManifest,
  parseUpdateFacts,
  statementProblems,
  type UpdateFacts,
  verifyReleaseAuthorization,
} from "../deploy/scripts/release-authorization.mjs";
import {
  PACKAGE_TRAIN_MANIFEST,
  type PackageTrainManifest,
  PUBLIC_PACKAGES,
} from "./package-release.ts";
import {
  DEFAULT_STAGING_TAG,
  finalTag,
  isUnderRegistry,
  tagsSettled,
} from "./publish-package-train.ts";
import { parseReleasedModules } from "./lib/released-modules.mjs";
import {
  anonymousBytes,
  api,
  apiTreeOf,
  assetBytes,
  type BranchRule,
  type CiEvidence,
  type CiVerdict,
  ciVerdict,
  GITHUB_DOWNLOAD_ORIGINS,
  type GitHubEnvironment,
  listReleases,
  type MainProtection,
  mainProtection,
  type ReleaseAsset,
  type ReleaseObject,
  releaseRefRulesetProblems,
  repositoryRoute,
  request,
  rulesetVerdict,
  ServerError,
  uploadAsset,
} from "./release-github.ts";
import {
  FIRST_PARTY_MODULE_RELEASES_FILE,
  FIRST_PARTY_MODULES_FILE,
  firstPartyModuleRangeVerdict,
  firstPartyModulesFromFile,
  type ModuleRangeContracts,
  moduleReleaseRecordsFromFile,
  RELEASED_MODULES_FILE,
} from "./release-module-ranges.ts";
import { pinnedModuleVerifier } from "./release-module-verifier.ts";
import {
  applyVersionBump,
  compareVersions,
  developmentLineOf,
  highestVersion,
  type ParsedVersion,
  parseVersion,
  requestedVersionProblems,
  VersionEditError,
  versionedTreeProblems,
} from "./release-version.ts";

/**
 * One Ekklesia release (ADR 0070, ADR 0108), as idempotent phases that the `Release Ekklesia`
 * workflow runs in order. Every phase decides what to do from what already exists, never from what a
 * previous run intended, so a failed or interrupted release is finished by running it again.
 *
 *   plan      Read-only. Authorizes both actors, validates the version against the tags, the
 *             registry and the earlier releases, reads main's protection and its CI evidence by
 *             identity, and decides `fresh` or `resume`.
 *   commit    Builds (or, on resume, re-verifies) the release commit: the base commit with only the
 *             version edit applied. Nothing is pushed. Writes a bundle holding that one commit.
 *   seal      Checks the package train the gate built from that commit, writes the release state,
 *             and writes the release manifest: the composition, the signed pre-release
 *             classification and main's recorded protection and CI evidence (§18, §19).
 *   record    Privileged (the release App). Before any npm step: the complete DRAFT release, the
 *             branch `release/v<version>` and the tag `v<version>`, all at the release commit (§4).
 *             An authorized version's draft keeps the release manifest its authorization signed.
 *   evidence  Privileged. Keeps the staging evidence in the draft, so a rerun resumes (§9).
 *   authorization find
 *             For `authorize`, with its own read token. One release authorization per version
 *             (§19, §20): hands on the one already signed for exactly this release, refuses any
 *             other, and otherwise writes the statement `actions/attest` signs. Once an earlier run
 *             of the version was authorized and kept, this run's release is the kept copy's.
 *   authorization keep
 *             Privileged, `finalize`'s first step. Keeps the authorization and every file it covers
 *             on `release-authorization/v<version>`, which only the App creates and nobody updates
 *             or deletes, before anything moves (§20).
 *   finalize  Privileged. After the packages are published and `latest` or `next` moved forward:
 *             reads the kept copy, attaches exactly the files the authorization covers and its
 *             bundle, checks every asset, publishes the release and reads it back anonymously until
 *             GitHub reports it published and immutable (§10).
 *   abandon   Privileged. Once main's `.github/unfinished-releases.txt` records the version and
 *             agrees with npm, deletes its draft; the tag, branch and packages stay, so the version
 *             is spent (§20).
 *
 * The version commit is never written to `main` (it is protected): it lives on `release/v<version>`
 * and under the tag, neither of which ever moves. Nothing here forces, moves, or overwrites a ref, a
 * package, or an asset; the one asset ever replaced is the draft's staging evidence, by a later copy
 * of itself. Inputs reach this script as environment variables, never as shell text.
 */

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const MAINTAINERS_FILE = ".github/release-maintainers.txt";
export const EARLIER_RELEASES_FILE = ".github/earlier-releases.txt";
/** The maintainer's record of versions resolved without being finished (ADR 0108 §20). */
export const UNFINISHED_RELEASES_FILE = ".github/unfinished-releases.txt";
export const OUTPUT_DIRECTORY = "release-prepared";
export const STATE_FILE = "release-state.json";
export const PLAN_FILE = "release-plan.json";
export const BUNDLE_FILE = "release.bundle";
export const RELEASE_MANIFEST = "ekklesia-release-manifest.json";
export const PUBLICATION_RECORD = "publication-record.json";
export const PROMOTION_RECORD = "promotion-record.json";
export const PROVENANCE_RECORD = "provenance-record.json";
export const STAGING_EVIDENCE = "staging-evidence.json";
export const RELEASE_STATE_FORMAT = 2;
export const PLAN_FORMAT = 2;
export const RELEASE_MANIFEST_FORMAT = 1;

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
// Talking to GitHub, Git and the registry
// ---------------------------------------------------------------------------------------------

export interface ReleaseEnvironment extends GitHubEnvironment {
  /** The npm registry the train is published to, with a trailing slash. */
  readonly registry: string;
  /** The checkout this runs in. */
  readonly workdir: string;
  /** Where Git talks to instead of `<server>/<repository>.git`: the offline tests' bare repository. */
  readonly gitRemote?: string;
  /**
   * Stands in for the pinned verifier in the unit tests, which have no Sigstore. The command line
   * never sets it: every run verifies with the pinned verifier (ADR 0108 §18, §20).
   */
  readonly authorizationVerifier?: AuthorizationVerifier;
  /**
   * The `release` environment's EKKLESIA_RELEASE_AUTHORIZATION_RULESETS: the rulesets that protect
   * the kept copy, as a repository administrator verified them with `release.ts rulesets` (§20).
   */
  readonly authorizationRulesets?: string;
  /**
   * The job's own token (`RELEASE_STORE_TOKEN`), with which the steps that hold the release App's
   * token read this repository's attestation store (#198). GitHub lets a repository's own token
   * list a public repository's attestations without the attestations permission, and answers it
   * 404 only for a subject nothing was signed for. Without it the store is read without a
   * credential, which GitHub limits to 60 requests an hour per address: a hosted runner shares its
   * address with other people's jobs, so that allowance may be spent before the job starts.
   */
  readonly storeToken?: string;
}

/** What the pinned verifier reports of a release authorization it verified. */
export interface VerifiedAuthorization {
  readonly manifestSha256: string;
  readonly version: string;
}

/** Verifies a release authorization over a release manifest, as an installer does (§18). */
export type AuthorizationVerifier = (input: {
  readonly repository: string;
  readonly version: string;
  readonly manifest: Uint8Array;
  readonly bundle: Uint8Array;
}) => Promise<VerifiedAuthorization>;

/**
 * The pinned verifier, fetched at its pin, over the manifest alone: the checks that need a published
 * release's other files are left out (ADR 0108 §20). It reaches only Sigstore's TUF origin (ADR 0115).
 */
export const pinnedAuthorizationVerifier: AuthorizationVerifier = async (input) => {
  const work = await mkdtemp(path.join(tmpdir(), "ekklesia-recorded-authorization-"));
  try {
    const manifestPath = path.join(work, RELEASE_MANIFEST);
    const bundlePath = path.join(work, AUTHORIZATION_BUNDLE);
    await writeFile(manifestPath, input.manifest);
    await writeFile(bundlePath, input.bundle);
    const verifierArchive = path.join(work, "verifier.tar.gz");
    await acquireVerifier(verifierArchive);
    const verified = await verifyReleaseAuthorization({
      assets: [],
      bundlePath,
      manifestPath,
      repository: input.repository,
      trustState: path.join(work, "trust"),
      verifierArchive,
      version: input.version,
    });
    return { manifestSha256: verified.manifestSha256, version: verified.version };
  } finally {
    await rm(work, { force: true, recursive: true });
  }
};

export type { ReleaseObject };
export { ServerError };

/** A Git command that failed, with Git's exit status when it ran to one. */
export class GitError extends Error {
  readonly exitCode: number | undefined;
  constructor(message: string, exitCode: number | undefined) {
    super(message);
    this.exitCode = exitCode;
  }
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
  // Git never follows a redirect: a push, and the credential with it, goes only to the URL named.
  const config: [string, string][] = [["http.followRedirects", "false"]];
  if (options.authenticated === true && environment.token !== undefined) {
    // actions/checkout's own scheme: HTTP basic with the token as the password, for this host only.
    const header = `Authorization: Basic ${Buffer.from(`x-access-token:${environment.token}`).toString("base64")}`;
    config.push([`http.${environment.serverUrl}/.extraheader`, header]);
  }
  env.GIT_CONFIG_COUNT = String(config.length);
  for (const [index, [key, value]] of config.entries()) {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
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
    const status = (error as { code?: unknown }).code;
    throw new GitError(
      `git ${args[0]} failed: ${reason.slice(0, 800) || "git failed"}`,
      typeof status === "number" ? status : undefined,
    );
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

export interface RegistryFacts {
  /** Every version of each public package that the registry serves; empty when it has none. */
  readonly versions: Readonly<Record<string, readonly string[]>>;
  readonly distTags: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly integrity: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Each version's deprecation message, for the versions that have one. */
  readonly deprecated: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Where the registry serves each version's tarball, for the versions that name one. */
  readonly tarballs: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** The registry's view of the nine packages, read anonymously: the registry is public. */
export async function readRegistry(environment: ReleaseEnvironment): Promise<RegistryFacts> {
  const versions: Record<string, string[]> = {};
  const distTags: Record<string, Record<string, string>> = {};
  const integrity: Record<string, Record<string, string>> = {};
  const deprecated: Record<string, Record<string, string>> = {};
  const tarballs: Record<string, Record<string, string>> = {};
  for (const entry of PUBLIC_PACKAGES) {
    const url = `${environment.registry}${entry.name.replace("/", "%2F")}`;
    let response: Response;
    try {
      response = await environment.fetch(url, {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new ServerError(`The registry could not be read for ${entry.name}.`, 0);
    }
    if (response.status === 404) {
      versions[entry.name] = [];
      continue;
    }
    if (!response.ok) {
      throw new ServerError(
        `The registry answered HTTP ${response.status} for ${entry.name}.`,
        response.status,
      );
    }
    // Only a 404 says a package is absent. An answer that does not list the package's versions and
    // dist-tags says nothing about what is on npm, so it is never read as an empty list (ADR 0118):
    // a version that seems absent clears an `abandoned` record and finds no authorization by npm.
    let metadata: unknown;
    try {
      metadata = await response.json();
    } catch {
      metadata = undefined;
    }
    const listed = isRecord(metadata) ? metadata.versions : undefined;
    const tags = isRecord(metadata) ? metadata["dist-tags"] : undefined;
    if (
      !isRecord(listed) ||
      !Object.values(listed).every(
        (value) => isRecord(value) && (value.dist === undefined || isRecord(value.dist)),
      ) ||
      !isRecord(tags) ||
      !Object.values(tags).every((tagged) => typeof tagged === "string")
    ) {
      throw new ServerError(
        `The registry's answer for ${entry.name} does not list its versions and dist-tags, so what is on npm cannot be known.`,
        0,
      );
    }
    const metadataVersions = listed as Record<
      string,
      { dist?: { integrity?: unknown; tarball?: unknown }; deprecated?: unknown }
    >;
    versions[entry.name] = Object.keys(metadataVersions);
    distTags[entry.name] = tags as Record<string, string>;
    integrity[entry.name] = Object.fromEntries(
      Object.entries(metadataVersions).map(([version, value]) => [
        version,
        typeof value.dist?.integrity === "string" ? value.dist.integrity : "",
      ]),
    );
    deprecated[entry.name] = Object.fromEntries(
      Object.entries(metadataVersions).flatMap(([version, value]) =>
        typeof value.deprecated === "string" && value.deprecated !== ""
          ? [[version, value.deprecated]]
          : [],
      ),
    );
    tarballs[entry.name] = Object.fromEntries(
      Object.entries(metadataVersions).flatMap(([version, value]) =>
        typeof value.dist?.tarball === "string" ? [[version, value.dist.tarball]] : [],
      ),
    );
  }
  return { deprecated, distTags, integrity, tarballs, versions };
}

/** What GitHub holds for one tag: its published release, and every draft naming it. */
export interface TagReleases {
  readonly published: ReleaseObject | undefined;
  readonly drafts: readonly ReleaseObject[];
}

export function releasesForTag(releases: readonly ReleaseObject[], tag: string): TagReleases {
  const named = releases.filter((release) => release.tag_name === tag);
  return {
    drafts: named.filter((release) => release.draft),
    published: named.find((release) => !release.draft),
  };
}

/** One version a line; `#` starts a comment. The same shape as the maintainers file. */
export function listFromFile(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*$/u, "").trim())
    .filter((line) => line !== "");
}

export const maintainersFromFile = listFromFile;

/** The versions released before the move to GitHub, or why the file is not usable. */
export function earlierReleasesFromFile(text: string): { versions: string[]; problems: string[] } {
  const versions: string[] = [];
  const problems: string[] = [];
  for (const line of listFromFile(text)) {
    if (parseVersion(line) === undefined) {
      problems.push(`${EARLIER_RELEASES_FILE} lists "${line}", which is not MAJOR.MINOR.PATCH.`);
    } else if (versions.includes(line)) {
      problems.push(`${EARLIER_RELEASES_FILE} lists ${line} twice.`);
    } else {
      versions.push(line);
    }
  }
  return { problems, versions };
}

/**
 * A record file's text, or a refusal when it is not UTF-8: a byte sequence it cannot decode is
 * never read as something else (ADR 0108 §20).
 */
function recordText(bytes: Uint8Array, where: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ReleaseRefusal([`${where} is not UTF-8 text, so this run cannot read it.`]);
  }
}

/**
 * A file's exact bytes as the checkout holds it, or undefined only when it has none. A file that is
 * there but cannot be read, or is not a regular file, refuses: it is never taken for a missing one.
 */
async function workdirFileBytes(
  environment: ReleaseEnvironment,
  file: string,
): Promise<Uint8Array | undefined> {
  const where = path.join(environment.workdir, file);
  let regular: boolean;
  try {
    regular = (await lstat(where)).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new ReleaseRefusal([`${file} could not be read from the checkout.`]);
  }
  if (!regular) {
    throw new ReleaseRefusal([`${file} in the checkout is not a regular file.`]);
  }
  return readFile(where).catch(() => {
    throw new ReleaseRefusal([`${file} could not be read from the checkout.`]);
  });
}

/** A listed file's text as the checkout holds it, or empty only when it has none. */
async function readListedFile(environment: ReleaseEnvironment, file: string): Promise<string> {
  const bytes = await workdirFileBytes(environment, file);
  return bytes === undefined ? "" : recordText(bytes, `${file} in the checkout`);
}

/**
 * A file's exact bytes as `main` holds it at `commit`, or undefined only when `main` has nothing at
 * that path. A file that cannot be read, or that is not a regular file, refuses: the record is
 * authenticated by `main`'s protection, and evidence that cannot be read never counts as a missing
 * record, which could leave a version the maintainer resolved looking unrecorded (ADR 0108 §20).
 */
async function mainFileBytes(
  environment: ReleaseEnvironment,
  commit: string,
  file: string,
): Promise<Uint8Array | undefined> {
  const where = `${file} on main at ${commit.slice(0, 8)}`;
  const unreadable = () => new ReleaseRefusal([`${where} could not be read.`]);
  let listed: string;
  try {
    listed = await git(environment, ["ls-tree", "-z", commit, "--", file]);
  } catch {
    throw unreadable();
  }
  const entries = listed.split("\0").filter((entry) => entry !== "");
  if (entries.length === 0) return undefined;
  // "<mode> <type> <object>\t<path>": only a regular file's blob, at exactly this path, is read.
  const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/su.exec(entries[0] as string);
  if (entries.length !== 1 || match === null || match[4] !== file) throw unreadable();
  const [, mode, type, object] = match;
  if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
    throw new ReleaseRefusal([`${where} is not a regular file.`]);
  }
  return execFileAsync("git", ["cat-file", "blob", object as string], {
    cwd: environment.workdir,
    encoding: "buffer",
    env: { ...(process.env as Record<string, string>), GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 16 * 1024 * 1024,
  }).then(
    ({ stdout }) => stdout,
    () => {
      throw unreadable();
    },
  );
}

/** A file's text as `main` holds it at `commit`, or empty only when it has none (see `mainFileBytes`). */
async function mainFile(
  environment: ReleaseEnvironment,
  commit: string,
  file: string,
): Promise<string> {
  const bytes = await mainFileBytes(environment, commit, file);
  return bytes === undefined ? "" : recordText(bytes, `${file} on main at ${commit.slice(0, 8)}`);
}

/**
 * Who may release (§2): the user who started the run and the user who triggered this attempt must
 * both be listed, so a writer who re-runs a maintainer's job is refused.
 */
export async function actorProblems(
  environment: ReleaseEnvironment,
  actors: { readonly actor: string; readonly triggeringActor: string },
): Promise<string[]> {
  const maintainers = maintainersFromFile(await readListedFile(environment, MAINTAINERS_FILE));
  const problems: string[] = [];
  if (!maintainers.includes(actors.actor)) {
    problems.push(
      `"${actors.actor}" is not listed in ${MAINTAINERS_FILE}. Only a listed maintainer may run a release.`,
    );
  }
  if (actors.triggeringActor !== actors.actor && !maintainers.includes(actors.triggeringActor)) {
    problems.push(
      `This attempt was triggered by "${actors.triggeringActor}", who is not listed in ${MAINTAINERS_FILE}. Only a listed maintainer may run or re-run a release.`,
    );
  }
  if (actors.triggeringActor === "") {
    problems.push("The user who triggered this attempt is unknown, so it cannot be authorized.");
  }
  return problems;
}

export type Resolution = "abandoned" | "withdrawn" | "unavailable";

/** One line of the maintainer's record: a version resolved without being finished (§20). */
export interface UnfinishedRelease {
  readonly version: string;
  readonly resolution: Resolution;
  readonly date: string;
  readonly reason: string;
  /** For an `unavailable` version: the release manifest its authorization signed. */
  readonly manifestSha256?: string;
  /**
   * For an `unavailable` version that a writer published before `finalize` (ADR 0118): the GitHub
   * ID of that published release, which the maintainer looked at.
   */
  readonly releaseId?: number;
}

/** Where `main` keeps an `unavailable` version's authorization bundle, for good (§20). */
export const recordedAuthorizationPath = (version: string) =>
  `.github/release-authorizations/v${version}.sigstore.json`;

/** Where `main` keeps the release manifest an `unavailable` version's authorization covers (ADR 0116). */
export const recordedManifestPath = (version: string) =>
  `.github/release-authorizations/v${version}.manifest.json`;

/** `YYYY-MM-DD` naming a day that exists, such as 2026-12-05 and never 2026-13-40. */
const isCalendarDate = (text: string) => {
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text;
};

/**
 * The maintainer's record, `<version> abandoned|withdrawn <YYYY-MM-DD> <reason>` or `<version>
 * unavailable <YYYY-MM-DD> sha256:<release manifest digest> [release:<id>] <reason>` per line, or
 * why it is not usable. `release:<id>` names the published release of an `unavailable` version
 * that a writer published before `finalize` (ADR 0118). Only a reviewed pull request to `main`
 * changes it, so `main`'s protection is what authenticates it (ADR 0108 §20). An `unavailable`
 * record is checked against its authorization by `unavailableProblems`.
 */
export function unfinishedReleasesFromFile(text: string): {
  records: UnfinishedRelease[];
  problems: string[];
} {
  const records: UnfinishedRelease[] = [];
  const problems: string[] = [];
  for (const line of listFromFile(text)) {
    // An authorized version whose release is gone (§20) names the release manifest its
    // authorization signed, which `unavailableProblems` verifies with the pinned verifier.
    const unavailable = /^\S+\s+unavailable(?:\s|$)/u.test(line);
    const match = unavailable
      ? line.match(
          /^(\S+)\s+(unavailable)\s+(\d{4}-\d{2}-\d{2})\s+sha256:([0-9a-f]{64})(?:\s+release:([1-9][0-9]{0,14}))?\s+(\S.*)$/u,
        )
      : line.match(/^(\S+)\s+(abandoned|withdrawn)\s+(\d{4}-\d{2}-\d{2})\s+()()(\S.*)$/u);
    if (match === null || parseVersion(match[1] as string) === undefined) {
      problems.push(
        unavailable
          ? `${UNFINISHED_RELEASES_FILE} has "${line}", which is not "<version> unavailable <YYYY-MM-DD> sha256:<release manifest digest> [release:<id>] <reason>".`
          : `${UNFINISHED_RELEASES_FILE} has "${line}", which is not "<version> abandoned|withdrawn <YYYY-MM-DD> <reason>".`,
      );
      continue;
    }
    const version = match[1] as string;
    const date = match[3] as string;
    // A reason never starts with what reads as a release ID, so a mistyped one is never taken
    // for part of the reason (ADR 0118).
    if (/^release:/u.test(match[6] as string)) {
      problems.push(
        unavailable
          ? `${UNFINISHED_RELEASES_FILE} has "${line}", whose release:<id> is not a GitHub release ID.`
          : `${UNFINISHED_RELEASES_FILE} has "${line}", which names a release: only an "unavailable" record names one (ADR 0118).`,
      );
      continue;
    }
    if (!isCalendarDate(date)) {
      problems.push(
        `${UNFINISHED_RELEASES_FILE} has "${line}", whose date ${date} is not a calendar date.`,
      );
      continue;
    }
    if (records.some((record) => record.version === version)) {
      problems.push(`${UNFINISHED_RELEASES_FILE} lists ${version} twice.`);
      continue;
    }
    records.push({
      date,
      ...(unavailable ? { manifestSha256: match[4] as string } : {}),
      ...(match[5] === undefined || match[5] === "" ? {} : { releaseId: Number(match[5]) }),
      reason: (match[6] as string).trim(),
      resolution: match[2] as Resolution,
      version,
    });
  }
  return { problems, records };
}

/** Everything durable that decides whether a version is resolved (§20). Never a draft. */
export interface DurableFacts {
  /** Versions with a `v<version>` tag on the server. */
  readonly tags: readonly string[];
  /** Versions with a `release/v<version>` branch on the server. */
  readonly branches: readonly string[];
  readonly registry: RegistryFacts;
  /** The repository's releases; only published ones count. */
  readonly releases: readonly ReleaseObject[];
  /** `.github/earlier-releases.txt`: released before the move to GitHub, resolved by definition. */
  readonly earlier: readonly string[];
  /** `.github/unfinished-releases.txt` on `main`. */
  readonly records: readonly UnfinishedRelease[];
  /**
   * Whether each published release that was checked finishes its version (`checkFinished`), by
   * version. A published release that was not checked finishes nothing.
   */
  readonly finishing: ReadonlyMap<string, Finishing>;
}

/** Whether a published release finishes its version (ADR 0108 §20), as `checkFinished` found. */
export interface Finishing {
  /** Why an installer would refuse it: none when it finishes its version. */
  readonly problems: readonly string[];
  /** Something could not be read, so whether it finishes its version is not known. */
  readonly undecided: boolean;
}

/**
 * Which versions are unresolved, and what is wrong with the maintainer's record (ADR 0108 §20).
 *
 * A version is unresolved from the moment its tag or release branch exists, or any of its packages
 * is on npm, until it is finished or the maintainer's record lists it. Finished is what an installer
 * accepts: the GitHub release is published and immutable, and `checkFinished` found nothing wrong
 * with it (`facts.finishing`). A draft decides nothing: deleting or editing one resolves no version.
 * The record is checked against npm on every run: an `abandoned` version has no public package, a
 * `withdrawn` one has every public package deprecated and no dist-tag but the staging one, and no
 * version is both finished and recorded. Whether a recorded version's published release finishes it
 * must be known: a record is not trusted while that could not be checked.
 */
export function releaseStates(facts: DurableFacts): {
  unresolved: string[];
  finished: string[];
  problems: string[];
} {
  const problems: string[] = [];
  const onRegistry = (version: string) =>
    PUBLIC_PACKAGES.filter((entry) =>
      (facts.registry.versions[entry.name] ?? []).includes(version),
    ).map((entry) => entry.name);
  const published = new Set(
    facts.releases
      .filter(
        (release) =>
          !release.draft && release.immutable === true && release.tag_name.startsWith("v"),
      )
      .map((release) => release.tag_name.slice(1)),
  );
  const finished = new Set(
    [...published].filter((version) => {
      const finishing = facts.finishing.get(version);
      return finishing !== undefined && !finishing.undecided && finishing.problems.length === 0;
    }),
  );
  const recorded = new Map(facts.records.map((record) => [record.version, record]));
  const traced = new Set(
    [
      ...facts.tags,
      ...facts.branches,
      ...PUBLIC_PACKAGES.flatMap((entry) => facts.registry.versions[entry.name] ?? []),
    ].filter((version) => parseVersion(version) !== undefined),
  );
  const unresolved = [...traced]
    .filter(
      (version) =>
        !facts.earlier.includes(version) && !finished.has(version) && !recorded.has(version),
    )
    .sort((a, b) =>
      compareVersions(parseVersion(a) as ParsedVersion, parseVersion(b) as ParsedVersion),
    );
  for (const record of facts.records) {
    const { version, resolution } = record;
    const where = `${UNFINISHED_RELEASES_FILE} records ${version} as ${resolution}`;
    if (finished.has(version)) {
      problems.push(
        `${where}, but its release is finished: an installer accepts it. A finished release is never recorded.`,
      );
    } else if (published.has(version)) {
      // Evidence that cannot be read refuses (§20): the record stands only once it is known that its
      // published release does not finish it.
      const finishing = facts.finishing.get(version);
      if (finishing === undefined || finishing.undecided) {
        problems.push(
          `${where}, but whether its published release finishes it could not be checked${finishing === undefined ? "" : `: ${finishing.problems.join("; ")}`}. Run again once it can be.`,
        );
      }
    }
    if (facts.earlier.includes(version)) {
      problems.push(`${where}, but ${EARLIER_RELEASES_FILE} lists it as released.`);
    }
    // No run publishes an unavailable version. One that Write published is looked at first (§17):
    // when it finishes the version, the record is removed (above). When it does not, as when a
    // writer published the draft before `finalize` attached the authorization, the record names it
    // by its ID, which is how the maintainer says it was looked at (ADR 0118).
    if (resolution === "unavailable" && !finished.has(version)) {
      const named = facts.releases.filter(
        (release) => !release.draft && release.tag_name === `v${version}`,
      );
      for (const release of named) {
        if (release.id !== record.releaseId) {
          problems.push(
            `${where}, but a published release names v${version} (release ${release.id}), and the record does not name it. No release run made it: look at it before running again. Remove the record if the release carries exactly the authorized files; otherwise name it in the record as release:${release.id} (ADR 0108 §17, §20; ADR 0118).`,
          );
        }
      }
      if (
        record.releaseId !== undefined &&
        !named.some((release) => release.id === record.releaseId)
      ) {
        problems.push(
          `${where} and names release ${record.releaseId}, but no published release of v${version} has that ID (ADR 0118).`,
        );
      }
    }
    const public_ = onRegistry(version);
    if (resolution === "abandoned" && public_.length > 0) {
      problems.push(
        `${where}, but ${public_.join(", ")} ${public_.length === 1 ? "has" : "have"} it on npm. Complete the withdrawal and record it as withdrawn (ADR 0108 §20).`,
      );
    }
    if (resolution === "withdrawn") {
      for (const name of public_) {
        if (facts.registry.deprecated[name]?.[version] === undefined) {
          problems.push(`${where}, but ${name}@${version} is not deprecated.`);
        }
        for (const [tag, tagged] of Object.entries(facts.registry.distTags[name] ?? {})) {
          if (tagged === version && tag !== DEFAULT_STAGING_TAG) {
            problems.push(`${where}, but ${name}'s ${tag} tag names it.`);
          }
        }
      }
    }
  }
  return {
    finished: [...finished].sort(),
    problems,
    unresolved,
  };
}

/**
 * The pinned verifier's refusals that say what the release is. Any other failure says only that the
 * verifier could not decide, for example that it could not be downloaded or reach Sigstore.
 */
const VERDICTS = new Set([
  "AUTHORIZATION_INCONSISTENT",
  "AUTHORIZATION_MISMATCH",
  "AUTHORIZATION_REFUSED",
  "MANIFEST_MALFORMED",
  "MANIFEST_MISMATCH",
  "MANIFEST_UNPROTECTED",
  "REPOSITORY_NOT_TRUSTED",
  "TOO_LARGE",
]);

/**
 * A release asset as anyone downloads it, only at the SHA-256 GitHub's release lists for it, as an
 * installer reads it. Otherwise why not, and whether that was because it could not be read.
 */
async function downloadedAsListed(
  environment: ReleaseEnvironment,
  asset: ReleaseAsset,
): Promise<Uint8Array | Finishing> {
  let bytes: Uint8Array;
  try {
    bytes = await anonymousBytes(environment, asset.browser_download_url);
  } catch {
    return {
      problems: [`its ${asset.name} could not be downloaded as anyone downloads it`],
      undecided: true,
    };
  }
  return asset.digest === `sha256:${sha256(bytes)}`
    ? bytes
    : { problems: [`its ${asset.name} is not the file GitHub's release lists`], undecided: false };
}

/**
 * Whether a published release finishes its version (ADR 0108 §20). Finished is what an installer
 * accepts, checked as `deploy/ekklesia-install` checks it:
 *
 * - the release is published and immutable;
 * - its release manifest and its authorization bundle, downloaded as anyone downloads them, are the
 *   files GitHub's release lists;
 * - the bundle verifies over the manifest with the pinned verifier;
 * - the tag and the release branch both name the release commit the manifest names (`refs` are the
 *   server's, as `remoteRefs` reads them);
 * - that commit's only parent is the manifest's base, and the base is in main's history.
 *
 * Anything that cannot be read leaves it undecided, and an undecided release finishes nothing.
 */
export async function checkFinished(
  environment: ReleaseEnvironment,
  release: ReleaseObject,
  refs: ReadonlyMap<string, string>,
  mainCommit: string,
): Promise<Finishing> {
  const refused = (problem: string): Finishing => ({ problems: [problem], undecided: false });
  const unread = (problem: string): Finishing => ({ problems: [problem], undecided: true });
  const tag = release.tag_name;
  const version = tag.slice(1);
  if (release.draft || release.immutable !== true)
    return refused("it is not published and immutable");
  const named = (name: string) => release.assets.filter((asset) => asset.name === name);
  const [manifestAsset, ...moreManifests] = named(RELEASE_MANIFEST);
  const [bundleAsset, ...moreBundles] = named(AUTHORIZATION_BUNDLE);
  if (
    manifestAsset === undefined ||
    bundleAsset === undefined ||
    moreManifests.length > 0 ||
    moreBundles.length > 0
  ) {
    return refused(`it does not carry one ${RELEASE_MANIFEST} and one ${AUTHORIZATION_BUNDLE}`);
  }
  const manifestBytes = await downloadedAsListed(environment, manifestAsset);
  if (!(manifestBytes instanceof Uint8Array)) return manifestBytes;
  const bundleBytes = await downloadedAsListed(environment, bundleAsset);
  if (!(bundleBytes instanceof Uint8Array)) return bundleBytes;
  let manifest: ReturnType<typeof parseReleaseManifest>;
  try {
    manifest = parseReleaseManifest(manifestBytes);
  } catch {
    return refused(`its ${RELEASE_MANIFEST} is not a release manifest the verifier reads`);
  }
  const verify = environment.authorizationVerifier ?? pinnedAuthorizationVerifier;
  try {
    const verified = await verify({
      bundle: bundleBytes,
      manifest: manifestBytes,
      repository: environment.repository,
      version,
    });
    if (verified.manifestSha256 !== sha256(manifestBytes) || verified.version !== version) {
      return refused(`its ${AUTHORIZATION_BUNDLE} authorizes another release manifest`);
    }
  } catch (error) {
    const code = error instanceof AuthorizationError ? error.code : "VERIFIER_FAILED";
    const problem = `its ${AUTHORIZATION_BUNDLE} does not verify over its ${RELEASE_MANIFEST} with the pinned verifier (${code})`;
    return VERDICTS.has(code) ? refused(problem) : unread(problem);
  }
  // What the installer checks of Git, against the commits the verified manifest names.
  const { base, commit } = manifest;
  for (const ref of [`refs/tags/${tag}`, `refs/heads/release/${tag}`]) {
    const at = refs.get(ref);
    if (at === undefined) {
      return refused(
        `${ref} does not exist, and an installer needs it at the release commit ${commit.slice(0, 8)} its authorization names`,
      );
    }
    if (at !== commit) {
      return refused(
        `${ref} is at ${at.slice(0, 8)}, not the release commit ${commit.slice(0, 8)} its authorization names`,
      );
    }
  }
  let parents: string[];
  try {
    await fetchCommit(environment, remoteUrl(environment), `refs/heads/release/${tag}`, {
      authenticated: true,
    });
    parents = (await git(environment, ["rev-list", "--parents", "-n", "1", commit])).split(" ");
  } catch {
    return unread(`the history of its release commit ${commit.slice(0, 8)} could not be read`);
  }
  if (parents.length !== 2 || parents[0] !== commit || parents[1] !== base) {
    return refused(
      `its release commit ${commit.slice(0, 8)} does not have the base ${base.slice(0, 8)} its authorization names as its only parent`,
    );
  }
  // Git answers 1 only when the base is not an ancestor; any other failure decides nothing.
  const inMain = await git(environment, ["merge-base", "--is-ancestor", base, mainCommit]).then(
    () => true,
    (error: unknown) => (error instanceof GitError && error.exitCode === 1 ? false : undefined),
  );
  if (inMain === undefined) {
    return unread(`whether its base ${base.slice(0, 8)} is in main's history could not be read`);
  }
  if (!inMain) return refused(`its base ${base.slice(0, 8)} is not in main's history`);
  return { problems: [], undecided: false };
}

/**
 * `DurableFacts.finishing`: whether each published, immutable release of a version `check` names
 * finishes it. Main is fetched only when there is one to check.
 */
export async function finishingFacts(
  environment: ReleaseEnvironment,
  releases: readonly ReleaseObject[],
  refs: ReadonlyMap<string, string>,
  options: { readonly check: (version: string) => boolean; readonly mainCommit?: string },
): Promise<Map<string, Finishing>> {
  const checked = releases.filter(
    (release) =>
      !release.draft &&
      release.immutable === true &&
      release.tag_name.startsWith("v") &&
      options.check(release.tag_name.slice(1)),
  );
  const finishing = new Map<string, Finishing>();
  if (checked.length === 0) return finishing;
  const mainCommit = options.mainCommit ?? (await fetchMain(environment));
  for (const release of checked) {
    finishing.set(
      release.tag_name.slice(1),
      await checkFinished(environment, release, refs, mainCommit),
    );
  }
  return finishing;
}

/**
 * The versions whose published release must be checked when `version` is planned or recorded: every
 * one that only finishing can resolve, and every recorded one, since no version is both finished and
 * recorded. Never one released before the move to GitHub, and `version` itself only when recorded.
 */
function finishingToCheck(
  version: string,
  earlier: readonly string[],
  records: readonly UnfinishedRelease[],
): (candidate: string) => boolean {
  const recorded = new Set(records.map((record) => record.version));
  return (candidate) =>
    !earlier.includes(candidate) && (candidate !== version || recorded.has(candidate));
}

/** Why each of `versions` that has a published release is not finished by it. */
function notFinishedProblems(
  versions: readonly string[],
  finishing: ReadonlyMap<string, Finishing>,
): string[] {
  return versions.flatMap((version) => {
    const checked = finishing.get(version);
    if (checked === undefined || checked.problems.length === 0) return [];
    const why = checked.problems.join("; ");
    return checked.undecided
      ? [`Whether v${version}'s published release finishes it could not be checked: ${why}.`]
      : [
          `v${version}'s published release does not finish it, as an installer would refuse it: ${why}.`,
        ];
  });
}

/**
 * Every `unavailable` record checked against the evidence (ADR 0108 §20), on every run that reads
 * the record:
 *
 * - `main` holds the version's authorization bundle and the release manifest it authorized, whose
 *   SHA-256 is the record's, and the bundle verifies with the pinned verifier over that manifest
 *   (ADR 0116). Both are read from `main` only, never from a draft or a branch Write can delete, so
 *   removing a draft (§20 step 3) changes nothing about the record;
 * - the manifest's packages are the recorded version, and each one on npm has the sha512 it names.
 *
 * Anything it cannot read or verify is a problem: the record then resolves nothing.
 */
export async function unavailableProblems(
  environment: ReleaseEnvironment,
  records: readonly UnfinishedRelease[],
  registry: RegistryFacts,
  readMain: (file: string) => Promise<Uint8Array | undefined>,
): Promise<string[]> {
  const problems: string[] = [];
  const verify = environment.authorizationVerifier ?? pinnedAuthorizationVerifier;
  for (const record of records) {
    if (record.resolution !== "unavailable") continue;
    const { version } = record;
    const digest = record.manifestSha256 as string;
    const where = `${UNFINISHED_RELEASES_FILE} records ${version} as unavailable`;
    const bundlePath = recordedAuthorizationPath(version);
    const bundle = await readMain(bundlePath);
    if (bundle === undefined || bundle.length === 0) {
      problems.push(
        `${where}, but main has no ${bundlePath}: add a copy of its authorization bundle there in the same pull request (ADR 0108 §20).`,
      );
      continue;
    }
    // The manifest it signed, kept on main beside the bundle (ADR 0116), and only that copy.
    const manifestPath = recordedManifestPath(version);
    const manifest = await readMain(manifestPath);
    if (manifest === undefined || manifest.length === 0) {
      problems.push(
        `${where}, but main has no ${manifestPath}: add the ${RELEASE_MANIFEST} its authorization covers there in the same pull request (ADR 0116).`,
      );
      continue;
    }
    if (sha256(manifest) !== digest) {
      problems.push(
        `${where}, but ${manifestPath} on main is not the release manifest it names (sha256:${digest}), so it resolves nothing.`,
      );
      continue;
    }
    let verified: VerifiedAuthorization;
    try {
      verified = await verify({
        bundle: Buffer.from(bundle),
        manifest,
        repository: environment.repository,
        version,
      });
    } catch (error) {
      const code = error instanceof AuthorizationError ? error.code : "VERIFIER_FAILED";
      problems.push(
        `${where}, but ${bundlePath} does not verify with the pinned verifier (${code}), so it resolves nothing.`,
      );
      continue;
    }
    if (verified.manifestSha256 !== digest || verified.version !== version) {
      problems.push(`${where}, but ${bundlePath} authorizes another release manifest.`);
      continue;
    }
    // The authorization was signed only once the whole train was on npm: each package it names
    // must be there still, with exactly the sha512 it names. One that is missing, or whose sha512
    // the registry does not state, resolves nothing (§20; reviewer rules §4.8).
    let packages: readonly { name?: unknown; version?: unknown; integrity?: unknown }[];
    try {
      const parsed = JSON.parse(Buffer.from(manifest).toString("utf8")) as { packages?: unknown };
      if (!Array.isArray(parsed.packages)) throw new Error("no packages");
      packages = parsed.packages as { name?: unknown; version?: unknown; integrity?: unknown }[];
    } catch {
      problems.push(`${where}, but its release manifest's packages cannot be read.`);
      continue;
    }
    for (const entry of packages) {
      const name = String(entry.name);
      if (entry.version !== version) {
        problems.push(`${where}, but its release manifest names ${name}@${String(entry.version)}.`);
        continue;
      }
      if (!(registry.versions[name] ?? []).includes(version)) {
        problems.push(
          `${where}, but ${name}@${version}, which its authorization names, is not on npm, so it resolves nothing.`,
        );
        continue;
      }
      const published = registry.integrity[name]?.[version];
      if (published === undefined || published === "" || published !== entry.integrity) {
        problems.push(
          `${where}, but ${name}@${version} on npm is not the package its authorization names.`,
        );
      }
    }
  }
  return problems;
}

/**
 * A version `main`'s record resolves is spent (§20): no run records, authorizes or publishes it,
 * so none makes another composition of it.
 */
export async function spentProblems(
  environment: ReleaseEnvironment,
  version: string,
): Promise<string[]> {
  const mainCommit = await fetchMain(environment);
  const unfinished = unfinishedReleasesFromFile(
    await mainFile(environment, mainCommit, UNFINISHED_RELEASES_FILE),
  );
  // A record this run cannot read could hide this version's line, so it decides nothing: the run
  // refuses until a reviewed pull request corrects it.
  if (unfinished.problems.length > 0) {
    return [
      `${UNFINISHED_RELEASES_FILE} on main is not a record this run can read, so whether ${version} is spent cannot be told: nothing is authorized or published until a reviewed pull request corrects it (ADR 0108 §20).`,
      ...unfinished.problems,
    ];
  }
  const record = unfinished.records.find((entry) => entry.version === version);
  return record === undefined
    ? []
    : [
        `${UNFINISHED_RELEASES_FILE} on main records ${version} as ${record.resolution}: it is spent, and no run authorizes or publishes it (ADR 0108 §20).`,
      ];
}

const unresolvedProblem = (versions: readonly string[]) =>
  `${versions.map((version) => `v${version}`).join(", ")} ${versions.length === 1 ? "is" : "are"} still unresolved: ${versions.length === 1 ? "its" : "their"} tag, release branch or packages exist, and ${versions.length === 1 ? "it is" : "they are"} neither finished nor recorded in ${UNFINISHED_RELEASES_FILE}. Finish ${versions.length === 1 ? "it" : "them"} by running the release again with that version, or resolve ${versions.length === 1 ? "it" : "them"} with the attended recovery (ADR 0108 §20), before starting another.`;

// ---------------------------------------------------------------------------------------------
// The state a release is in
// ---------------------------------------------------------------------------------------------

export type ReleaseMode = "fresh" | "resume";

export interface Observed {
  readonly version: string;
  readonly tagCommit: string | undefined;
  readonly branchCommit: string | undefined;
  /** This version's published release, if any. */
  readonly published: boolean;
  /** Packages that already have this version on the registry. */
  readonly publishedPackages: readonly string[];
  /** How the maintainer's record resolved this version, if it lists it (§20). */
  readonly recorded: Resolution | undefined;
}

/**
 * Decides what an existing trace of this version means. A release is only ever *fresh* (nothing of
 * it exists but perhaps a draft with its notes) or a *resume* of one this automation began (its
 * `release/v<version>` branch exists, and everything else that exists agrees with it). Whether its
 * draft exists decides nothing (§20): a resume makes a deleted draft again. A version the
 * maintainer's record lists is spent. Anything else is a version someone else used: refused, never
 * overwritten.
 */
export function classifyRelease(
  observed: Observed,
): { mode: ReleaseMode } | { problems: string[] } {
  const { version, tagCommit, branchCommit, published, publishedPackages, recorded } = observed;
  const problems: string[] = [];
  if (recorded !== undefined) {
    return {
      problems: [
        `Version ${version} ${recorded === "unavailable" ? "is recorded unavailable" : `was ${recorded}`} (${UNFINISHED_RELEASES_FILE}). The version is spent; release the next one.`,
      ],
    };
  }
  if (branchCommit === undefined) {
    if (tagCommit !== undefined) {
      problems.push(
        `Tag v${version} already exists and no release/v${version} branch records it. A tag is never moved or reused: the version is spent.`,
      );
    }
    if (published) {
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
  if (published) {
    return {
      problems: [`Version ${version} is already released: its published release exists.`],
    };
  }
  return { mode: "resume" };
}

// ---------------------------------------------------------------------------------------------
// plan
// ---------------------------------------------------------------------------------------------

export interface PlanInput {
  readonly version: string;
  /** `github.actor`: who started the run. */
  readonly actor: string;
  /** `github.triggering_actor`: who started this attempt, a re-run included. */
  readonly triggeringActor: string;
  /** The ref the run was started on, such as `refs/heads/main`. */
  readonly ref: string;
  /** The commit the run checked out. */
  readonly sha: string;
  /**
   * The Source commit input: the commit the maintainer says this run releases, as its dry run's
   * summary names it. A release refuses any other; a dry run may leave it empty.
   */
  readonly sourceCommit: string;
  readonly dryRun: boolean;
  readonly title: string;
  readonly notes: string;
  readonly prerelease: boolean;
  readonly runId: string;
  /** The release App's id, for the ruleset pre-flight; unknown in a rehearsal. */
  readonly appId?: number | undefined;
}

export interface ReleasePlan {
  readonly planFormat: typeof PLAN_FORMAT;
  readonly version: string;
  readonly tag: string;
  readonly branch: string;
  readonly mode: ReleaseMode;
  readonly dryRun: boolean;
  readonly actor: string;
  readonly triggeringActor: string;
  readonly runId: string;
  /** The commit the release is made from: main's tip, or on resume the recorded commit's parent. */
  readonly base: string;
  /** On resume, the release commit that already exists on `release/v<version>`. */
  readonly existingCommit: string | undefined;
  /** What showed CI had passed on the base commit, by identity (§3); absent only in a rehearsal
   * away from main. */
  readonly ci: CiEvidence | undefined;
  readonly ciDescription: string | undefined;
  /** The active rules that cover main, as read before releasing (§18). */
  readonly mainRules: readonly BranchRule[];
  /** Always `edit`: the release commit is `main` plus the version edit. `main` never states a release
   * version (ADR 0082), so no commit of `main` is ever released as it is. */
  readonly versionSource: "edit";
  readonly notes: {
    readonly title: string;
    readonly body: string;
    readonly source: "draft" | "inputs" | "generated";
  };
  /** The classification the release manifest states and the release authorization signs (§19). */
  readonly prerelease: boolean;
  readonly known: {
    readonly latest: string | undefined;
    readonly tags: readonly string[];
    readonly earlier: readonly string[];
  };
  readonly warnings: readonly string[];
}

/** The merged pull requests between two commits, as a starting point for release notes: only what
 * Git records, in Git's own words. GitHub's merge commits carry the title in their body; squash and
 * rebase merges carry it as the subject. */
export async function generatedNotes(
  environment: ReleaseEnvironment,
  title: string,
  from: string | undefined,
  to: string,
): Promise<string> {
  const range = from === undefined ? [to] : [`${from}..${to}`];
  const log = await git(environment, ["log", "--first-parent", "--format=%s%x1f%b%x1e", ...range]);
  const items = log
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [subject = "", body = ""] = entry.split("\x1f");
      const merge = /^Merge pull request (#\d+) from \S+$/u.exec(subject.trim());
      if (merge === null) return subject.trim();
      const heading = body.trim().split("\n")[0]?.trim() ?? "";
      return heading === "" ? `Pull request ${merge[1]}` : `${heading} (${merge[1]})`;
    })
    .filter((subject) => subject !== "" && !/^chore\(release\)/u.test(subject))
    .map((subject) => `- ${subject}`);
  return [
    `# ${title}`,
    "",
    "## Changes",
    "",
    ...(items.length > 0 ? items : ["- No merged changes were found since the previous release."]),
    "",
    "_These notes were generated from merged pull requests. Edit this release on GitHub to refine them._",
    "",
  ].join("\n");
}

const localTreeOf = (environment: ReleaseEnvironment) => async (commit: string) =>
  (await git(environment, ["rev-parse", `${commit}^{tree}`]).catch(() => undefined)) ??
  (await apiTreeOf(environment, commit));

/**
 * Whether the run releases the commit the maintainer named. A release must name its base, the commit
 * of `main` it is made from, in full, as the dry run's summary states it: so `main` moving after the
 * dry run, or a commit typed wrongly, refuses instead of releasing something else. A dry run may
 * name none; one that names a commit checks it the same way.
 */
export function sourceCommitProblems(given: string, base: string, dryRun: boolean): string[] {
  const commit = given.trim().toLowerCase();
  if (commit === "") {
    return dryRun
      ? []
      : [
          "A release needs its Source commit: run a dry run of this version first, and enter the source commit its summary names.",
        ];
  }
  if (!/^[0-9a-f]{40}$/u.test(commit)) {
    return [
      "Source commit must be the full 40-character commit the dry run's summary names, not a short one.",
    ];
  }
  if (commit !== base) {
    return [
      `This run releases ${base.slice(0, 12)}, not the Source commit ${commit.slice(0, 12)}: main has moved since that dry run, or another commit was entered. Run a dry run again, and enter the source commit its summary names.`,
    ];
  }
  return [];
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

  // 1. Who and where. Only listed maintainers, only from main (a dry run may be rehearsed from any
  //    branch: it writes nothing and uses no secret).
  problems.push(...(await actorProblems(environment, input)));
  if (input.ref !== "refs/heads/main" && !input.dryRun) {
    problems.push(
      `A release runs only on main, not ${input.ref}. A dry run may be rehearsed anywhere.`,
    );
  }
  if (parseVersion(version) === undefined) {
    problems.push(
      `"${version}" is not a release version. Use MAJOR.MINOR.PATCH, such as 0.2.11: no "v" prefix, no suffix.`,
    );
    throw new ReleaseRefusal(problems);
  }
  const earlier = earlierReleasesFromFile(await readListedFile(environment, EARLIER_RELEASES_FILE));
  problems.push(...earlier.problems);

  // 2. Facts, read once.
  const refs = await remoteRefs(environment, [
    "refs/tags/v*",
    "refs/heads/release/v*",
    "refs/heads/main",
  ]);
  const tags = [...refs.keys()]
    .filter((ref) => ref.startsWith("refs/tags/v"))
    .map((ref) => ref.slice("refs/tags/v".length));
  const branches = new Set([...refs.keys()].filter((ref) => ref.startsWith("refs/heads/release/")));
  const registry = await readRegistry(environment);
  const published = [...new Set(Object.values(registry.versions).flat())];
  const tagCommit = refs.get(`refs/tags/${tag}`);
  const branchCommit = refs.get(`refs/heads/${branch}`);
  const mainTip = refs.get("refs/heads/main");
  let releases: ReleaseObject[] = [];
  try {
    releases = await listReleases(environment);
  } catch (error) {
    problems.push(`The releases could not be read: ${(error as Error).message}`);
  }
  const forTag = releasesForTag(releases, tag);
  if (forTag.drafts.length > 1) {
    problems.push(
      `${forTag.drafts.length} draft releases name ${tag}. Delete all but one by hand, then run again.`,
    );
  }
  const publishedPackages = PUBLIC_PACKAGES.filter((entry) =>
    (registry.versions[entry.name] ?? []).includes(version),
  ).map((entry) => entry.name);

  // 3. One release at a time (§19, §20): another version that is unresolved stops this one, and the
  //    maintainer's record must agree with npm. Only durable evidence decides it, never a draft, and
  //    all of it is public, so this credential sees all of it. `record` checks again before it
  //    writes anything.
  const unfinished = unfinishedReleasesFromFile(
    await readListedFile(environment, UNFINISHED_RELEASES_FILE),
  );
  problems.push(...unfinished.problems);
  // Another version's published release finishes it only as an installer would accept it.
  const finishing = await finishingFacts(environment, releases, refs, {
    check: finishingToCheck(version, earlier.versions, unfinished.records),
  });
  const states = releaseStates({
    branches: [...branches].map((ref) => ref.slice("refs/heads/release/v".length)),
    earlier: earlier.versions,
    finishing,
    records: unfinished.records,
    registry,
    releases,
    tags,
  });
  problems.push(...states.problems);
  problems.push(
    ...(await unavailableProblems(environment, unfinished.records, registry, (file) =>
      workdirFileBytes(environment, file),
    )),
  );
  // An authorized version is never abandoned or withdrawn, whichever job reads the record (ADR 0118).
  problems.push(
    ...(await authorizedRecordProblems(environment, unfinished.records, releases, {
      earlier: earlier.versions,
      readMain: (file) => workdirFileBytes(environment, file),
      registry,
    })),
  );
  const blocking = states.unresolved.filter((entry) => entry !== version);
  if (blocking.length > 0) {
    problems.push(unresolvedProblem(blocking), ...notFinishedProblems(blocking, finishing));
  }

  // 4. What state this version is in.
  const state = classifyRelease({
    branchCommit,
    published: forTag.published !== undefined,
    publishedPackages,
    recorded: unfinished.records.find((record) => record.version === version)?.resolution,
    tagCommit,
    version,
  });
  if ("problems" in state) problems.push(...state.problems);
  const classified = "mode" in state;
  const mode: ReleaseMode = "mode" in state ? state.mode : "fresh";

  // 5. Is it the next version? On resume the version's own traces are not "existing". The released
  //    versions come from the tags, the registry and the earlier releases only; main contributes
  //    just its development line (ADR 0082), the line a release from it may belong to.
  const others = (values: readonly string[]) => values.filter((value) => value !== version);
  const checkedOutVersion = await git(environment, ["show", `${input.sha}:package.json`])
    .then((text) => (JSON.parse(text) as { version?: unknown }).version)
    .catch(() => undefined);
  let line = developmentLineOf(checkedOutVersion);
  const versionSource: ReleasePlan["versionSource"] = "edit";

  // 6. What is being released, and has CI passed on it.
  let base = input.sha;
  let existingCommit: string | undefined;
  if (mode === "resume" && branchCommit !== undefined) {
    existingCommit = branchCommit;
    await git(environment, ["fetch", "--quiet", remoteUrl(environment), `refs/heads/${branch}`], {
      authenticated: true,
    });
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
  // Only the commit the maintainer named, which is the one the dry run checked.
  problems.push(...sourceCommitProblems(input.sourceCommit, base, input.dryRun));
  if (classified) {
    problems.push(
      ...requestedVersionProblems(
        version,
        // Earlier releases are never this release's own traces: they are never "others".
        { earlier: earlier.versions, published: others(published), tags: others(tags) },
        line,
      ),
    );
  }
  let protection: MainProtection = { requiredChecks: [], rules: [] };
  let verdict: CiVerdict;
  try {
    protection = await mainProtection(environment);
    verdict = await ciVerdict(environment, base, protection, localTreeOf(environment));
  } catch (error) {
    verdict = {
      description: undefined,
      evidence: undefined,
      problems: [`CI evidence could not be read: ${(error as Error).message}`],
    };
  }
  if (input.ref === "refs/heads/main" || mode === "resume") problems.push(...verdict.problems);
  else warnings.push(...verdict.problems.map((entry) => `(dry run on ${input.ref}) ${entry}`));

  // 7. Would a ruleset stop the release App creating the branch or the tag? Only `record` can prove
  //    it; here it is checked as far as this credential can read.
  const needed = [
    ...(branchCommit === undefined ? [`refs/heads/${branch}`] : []),
    ...(tagCommit === undefined ? [`refs/tags/${tag}`] : []),
  ];
  if (needed.length > 0) {
    const rules = await rulesetVerdict(environment, needed, { appId: input.appId, self: false });
    problems.push(...rules.problems);
    warnings.push(...rules.warnings);
  }

  if (problems.length > 0) throw new ReleaseRefusal(problems);

  // 8. Notes: human-written first (inputs, then a draft prepared on GitHub), generated last.
  const draft = forTag.drafts[0];
  const title = input.title.trim() || draft?.name?.trim() || `Ekklesia v${version}`;
  const inputNotes = input.notes.replaceAll("\\n", "\n").trim();
  let body = inputNotes;
  let source: "draft" | "inputs" | "generated" = "inputs";
  if (body === "" && draft !== undefined && (draft.body ?? "").trim() !== "") {
    body = draft.body as string;
    source = "draft";
  }
  if (body === "") {
    // From the last published release: a spent tag (v0.2.7) has no notes of its own.
    const lastTagged = highestVersion(
      releases
        .filter((release) => !release.draft && release.tag_name.startsWith("v"))
        .map((release) => release.tag_name.slice(1))
        .filter((entry) => entry !== version && tags.includes(entry)),
    );
    // A release commit is not in main's history, so its objects may not be in this checkout yet.
    const lastCommit = lastTagged === undefined ? undefined : refs.get(`refs/tags/v${lastTagged}`);
    if (lastCommit !== undefined) {
      await git(environment, ["cat-file", "-e", `${lastCommit}^{commit}`]).catch(() =>
        git(environment, ["fetch", "--quiet", remoteUrl(environment), `refs/tags/v${lastTagged}`], {
          authenticated: true,
        }),
      );
    }
    body = await generatedNotes(environment, title, lastCommit, base).catch(() => `# ${title}\n`);
    source = "generated";
  }
  return {
    actor: input.actor,
    base,
    branch,
    ci: verdict.evidence,
    ciDescription: verdict.description,
    dryRun: input.dryRun,
    existingCommit,
    known: {
      earlier: earlier.versions,
      latest: highestVersion([...tags, ...published, ...earlier.versions]),
      tags,
    },
    mainRules: protection.rules,
    mode,
    notes: { body, source, title },
    planFormat: PLAN_FORMAT,
    prerelease: input.prerelease,
    runId: input.runId,
    tag,
    triggeringActor: input.triggeringActor,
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

/**
 * Checks `commit`'s files out into a scratch directory with an index of its own, hands them to
 * `use`, and removes both again. `inTree` runs Git on that tree and index.
 *
 * Not `git worktree add`: every worktree is registered under the repository's shared
 * `.git/worktrees`, and the `worktree remove` that empties it deletes it, so two runs sharing a
 * checkout could fail each other's `worktree add` (#155). Nothing here is shared but the object
 * store, which Git writes safely from many processes at once.
 */
async function withScratchTree<T>(
  environment: ReleaseEnvironment,
  commit: string,
  prefix: string,
  use: (tree: string, inTree: (args: readonly string[]) => Promise<string>) => Promise<T>,
): Promise<T> {
  const scratch = await mkdtemp(path.join(tmpdir(), prefix));
  try {
    const tree = path.join(scratch, "tree");
    await mkdir(tree);
    const gitDir = await git(environment, ["rev-parse", "--absolute-git-dir"]);
    const env = {
      GIT_DIR: gitDir,
      GIT_INDEX_FILE: path.join(scratch, "index"),
      GIT_WORK_TREE: tree,
    };
    const inTree = (args: readonly string[]) => git(environment, args, { cwd: tree, env });
    await inTree(["read-tree", commit]);
    await inTree(["checkout-index", "--all", "--index"]);
    return await use(tree, inTree);
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}

/** The tree `base` would have with the version edit applied, built in a scratch tree that is
 * removed again. This is what a release commit's tree must equal, whoever made the commit. */
export async function versionTree(
  environment: ReleaseEnvironment,
  base: string,
  version: string,
): Promise<{ tree: string; changed: readonly string[] }> {
  return withScratchTree(environment, base, "ekklesia-release-tree-", async (scratch, inTree) => {
    // A tree the edit cannot be made on (a package off main's development version) is a refusal.
    const { changed } = await applyVersionBump(scratch, version).catch((error: unknown) => {
      throw error instanceof VersionEditError ? new ReleaseRefusal(error.problems) : error;
    });
    await inTree(["add", "--all"]);
    return { changed, tree: await inTree(["write-tree"]) };
  });
}

/**
 * Fetches one ref into the object store and returns the commit it names. The fetch goes into a
 * private ref of its own, never FETCH_HEAD, which every fetch in the checkout rewrites: two runs
 * sharing a checkout could otherwise read each other's, or an empty one mid-write.
 */
async function fetchCommit(
  environment: ReleaseEnvironment,
  source: string,
  ref: string,
  options: { authenticated?: boolean } = {},
): Promise<string> {
  const local = `refs/ekklesia-release/fetched/${randomUUID()}`;
  await git(
    environment,
    ["fetch", "--quiet", "--no-write-fetch-head", source, `+${ref}:${local}`],
    options,
  );
  try {
    return await git(environment, ["rev-parse", "--verify", `${local}^{commit}`]);
  } finally {
    await git(environment, ["update-ref", "-d", local]).catch(() => undefined);
  }
}

/** The tip of `main` on the server, fetched into the object store, as a commit id. */
export async function fetchMain(environment: ReleaseEnvironment): Promise<string> {
  return fetchCommit(environment, remoteUrl(environment), "refs/heads/main", {
    authenticated: true,
  });
}

/** A commit's one parent, as Git reads it from the commit itself, or nothing when it has none or more. */
async function onlyParent(
  environment: ReleaseEnvironment,
  commit: string,
): Promise<string | undefined> {
  const parents = (await git(environment, ["rev-list", "--parents", "-n", "1", commit]))
    .split(" ")
    .slice(1);
  return parents.length === 1 ? parents[0] : undefined;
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
  const parent = await onlyParent(environment, commit);
  if (parent === undefined)
    return [`Release commit ${commit.slice(0, 8)} must have exactly one parent.`];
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
  problems.push(...(await checkedOutVersionProblems(environment, commit, version)));
  return problems;
}

async function checkedOutVersionProblems(
  environment: ReleaseEnvironment,
  commit: string,
  version: string,
): Promise<string[]> {
  return withScratchTree(environment, commit, "ekklesia-release-check-", (scratch) =>
    versionedTreeProblems(scratch, version),
  );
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
  let fetched: string;
  if (hasBundle) {
    // The bundle names its ref; a failure here is a real failure (a corrupt artifact, a missing
    // prerequisite), reported with Git's own words.
    fetched = await fetchCommit(environment, bundle, bundleRef(state.version));
    how = "bundle";
  } else if (branchOnServer !== undefined) {
    fetched = await fetchCommit(environment, remoteUrl(environment), `refs/heads/${state.branch}`, {
      authenticated: true,
    });
    how = "branch";
  } else {
    throw new ReleaseRefusal([
      `The release commit ${state.commit.slice(0, 8)} is not in this checkout, the artifact holds no ${BUNDLE_FILE}, and ${state.branch} does not exist on the server, so there is nothing to record. Run the release again from the start.`,
    ]);
  }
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
// seal: what the gate built is exactly what will be published, and the release manifest
// ---------------------------------------------------------------------------------------------

export interface SealedFile {
  readonly name: string;
  readonly sha256: string;
  readonly size: number;
}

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
  /** The package train's own manifest (`ekklesia-package-train.json`). */
  readonly manifestSha256: string;
  /** The release directory under `release-prepared/`, holding the tarballs, SHA256SUMS, and manifest. */
  readonly trainDirectory: string;
  readonly artifacts: readonly SealedFile[];
  /** The release manifest beside the train: the composition the release authorization covers. */
  readonly releaseManifest: SealedFile;
  readonly notes: ReleasePlan["notes"];
  readonly prerelease: boolean;
  readonly actor: string;
  readonly triggeringActor: string;
  readonly runId: string;
}

/** A container image the release pins by digest. */
export interface PinnedImage {
  readonly file: string;
  readonly reference: string;
  readonly digest: string;
}

/**
 * What a release is (ADR 0108 §18, §19): its version and commits, every other release asset by
 * SHA-256, the nine packages by sha512, the images it pins, the pre-release classification, and
 * what was found about main before releasing. The release authorization signs this file; the
 * installer takes the classification only from it.
 */
export interface ReleaseManifest {
  readonly releaseManifest: typeof RELEASE_MANIFEST_FORMAT;
  readonly repository: string;
  readonly version: string;
  readonly tag: string;
  readonly branch: string;
  readonly prerelease: boolean;
  /** The release commit: the base commit with the version edit only. */
  readonly commit: string;
  /** main's commit when the release started; the release commit's only parent. */
  readonly base: string;
  readonly workflowRun: string;
  readonly assets: readonly SealedFile[];
  readonly packages: readonly {
    readonly name: string;
    readonly version: string;
    readonly integrity: string;
  }[];
  readonly images: readonly PinnedImage[];
  /** Absent from a release made before releases stated it. */
  readonly update?: UpdateFacts;
  readonly main: {
    readonly rules: readonly BranchRule[];
    /** null only in a rehearsal away from main, which never becomes a release. */
    readonly ci: CiEvidence | null;
  };
}

const IMAGE_LINE = /^\s*image:\s*["']?([^\s"'@]+)@(sha256:[0-9a-f]{64})["']?\s*$/u;
const FROM_LINE = /^\s*FROM\s+(?:--platform=\S+\s+)?([^\s@]+)@(sha256:[0-9a-f]{64})(?:\s|$)/iu;

/** Every image the deployment files at `commit` pin by digest. */
export async function pinnedImages(
  environment: ReleaseEnvironment,
  commit: string,
): Promise<PinnedImage[]> {
  const listing = await git(environment, ["ls-tree", "--name-only", commit, "deploy/"]);
  const files = listing
    .split("\n")
    .filter((file) => /^deploy\/(compose[^/]*\.ya?ml|Dockerfile)$/u.test(file))
    .sort();
  const images: PinnedImage[] = [];
  for (const file of files) {
    const text = await git(environment, ["show", `${commit}:${file}`]);
    for (const line of text.split("\n")) {
      const match = IMAGE_LINE.exec(line) ?? FROM_LINE.exec(line);
      if (match === null) continue;
      images.push({ digest: match[2] as string, file, reference: match[1] as string });
    }
  }
  return images;
}

const UPDATE_FACTS_FILE = "deploy/dashboard-update.json";

/** What the release commit's own file states about updating to it, or nothing where it has none. */
export async function updateFacts(
  environment: ReleaseEnvironment,
  commit: string,
  version: string,
): Promise<UpdateFacts | undefined> {
  if ((await git(environment, ["ls-tree", "--name-only", commit, UPDATE_FACTS_FILE])) === "") {
    return undefined;
  }
  let facts: UpdateFacts | undefined;
  try {
    facts = parseUpdateFacts(
      JSON.parse(await git(environment, ["show", `${commit}:${UPDATE_FACTS_FILE}`])),
      version,
    );
  } catch {
    facts = undefined;
  }
  if (facts === undefined) {
    throw new ReleaseRefusal([
      `${UPDATE_FACTS_FILE} does not state what an update to ${version} needs, as docs/development/releases.md says ("What a release states about being updated to").`,
    ]);
  }
  return facts;
}

export async function sealRelease(
  environment: ReleaseEnvironment,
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
  if (plan.ci === undefined && !plan.dryRun) {
    problems.push(
      "The plan holds no CI evidence for the base commit, so no release manifest is made.",
    );
  }
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  const artifacts: SealedFile[] = [];
  for (const file of (await readdir(trainDirectory)).sort()) {
    if (file === RELEASE_MANIFEST) {
      throw new ReleaseRefusal([`The train must not hold a file named ${RELEASE_MANIFEST}.`]);
    }
    const data = await readFile(path.join(trainDirectory, file));
    artifacts.push({ name: file, sha256: sha256(data), size: data.length });
  }
  const update = await updateFacts(environment, commit.commit, plan.version);
  const releaseManifest: ReleaseManifest = {
    assets: artifacts,
    base: commit.parent,
    branch: plan.branch,
    commit: commit.commit,
    images: await pinnedImages(environment, commit.commit),
    main: { ci: plan.ci ?? null, rules: plan.mainRules },
    packages: manifest.packages.map((entry) => ({
      integrity: entry.integrity,
      name: entry.name,
      version: entry.version,
    })),
    prerelease: plan.prerelease,
    releaseManifest: RELEASE_MANIFEST_FORMAT,
    repository: environment.repository,
    tag: plan.tag,
    ...(update === undefined ? {} : { update }),
    version: plan.version,
    workflowRun: plan.runId,
  };
  await mkdir(outDirectory, { recursive: true });
  const manifestText = `${JSON.stringify(releaseManifest, null, 2)}\n`;
  await writeFile(path.join(outDirectory, RELEASE_MANIFEST), manifestText);
  const state: ReleaseState = {
    actor: plan.actor,
    artifacts,
    branch: plan.branch,
    commit: commit.commit,
    manifestSha256: sha256(manifestBytes),
    mode: plan.mode,
    notes: plan.notes,
    parent: commit.parent,
    prerelease: plan.prerelease,
    releaseManifest: {
      name: RELEASE_MANIFEST,
      sha256: sha256(manifestText),
      size: Buffer.byteLength(manifestText),
    },
    releaseState: RELEASE_STATE_FORMAT,
    runId: plan.runId,
    source: commit.source,
    tag: plan.tag,
    trainDirectory: path.relative(outDirectory, trainDirectory),
    tree: commit.tree,
    triggeringActor: plan.triggeringActor,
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

interface LocalFile extends SealedFile {
  readonly path: string;
}

/** The sealed files the release carries: the train's files and the release manifest. */
function artifactFiles(state: ReleaseState, outDirectory: string): LocalFile[] {
  return [
    ...state.artifacts.map((artifact) => ({
      ...artifact,
      path: path.join(outDirectory, state.trainDirectory, artifact.name),
    })),
    { ...state.releaseManifest, path: path.join(outDirectory, RELEASE_MANIFEST) },
  ];
}

/**
 * The artifact crossed a job boundary (§2, §8): the release manifest must be the one `prepare`
 * sealed (its SHA-256 is a job output), it must describe this state, and every file must still be
 * the bytes it lists.
 */
export async function artifactProblems(
  state: ReleaseState,
  outDirectory: string,
  expectedManifestSha256: string | undefined,
): Promise<string[]> {
  const problems: string[] = [];
  const manifestPath = path.join(outDirectory, RELEASE_MANIFEST);
  const bytes = await readFile(manifestPath).catch(() => undefined);
  if (bytes === undefined) return [`The artifact holds no ${RELEASE_MANIFEST}.`];
  const digest = sha256(bytes);
  if (expectedManifestSha256 !== undefined && digest !== expectedManifestSha256) {
    problems.push(`${RELEASE_MANIFEST} is not the one the prepare job sealed.`);
  }
  if (digest !== state.releaseManifest.sha256) {
    problems.push(`${RELEASE_MANIFEST} is not the one the release state names.`);
  }
  let manifest: ReleaseManifest | undefined;
  try {
    manifest = JSON.parse(bytes.toString("utf8")) as ReleaseManifest;
  } catch {
    problems.push(`${RELEASE_MANIFEST} is not JSON.`);
  }
  if (manifest !== undefined) {
    if (
      manifest.releaseManifest !== RELEASE_MANIFEST_FORMAT ||
      manifest.version !== state.version ||
      manifest.commit !== state.commit ||
      manifest.base !== state.parent ||
      manifest.prerelease !== state.prerelease ||
      JSON.stringify(manifest.assets) !== JSON.stringify(state.artifacts)
    ) {
      problems.push(`${RELEASE_MANIFEST} does not describe the sealed release.`);
    }
  }
  for (const file of artifactFiles(state, outDirectory)) {
    if (file.name === RELEASE_MANIFEST) continue;
    const data = await readFile(file.path).catch(() => undefined);
    if (data === undefined) problems.push(`${file.name} is missing from the artifact.`);
    else if (sha256(data) !== file.sha256) problems.push(`${file.name} is not the sealed file.`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Release assets
// ---------------------------------------------------------------------------------------------

async function releaseById(
  environment: ReleaseEnvironment,
  id: number,
): Promise<ReleaseObject | undefined> {
  return api<ReleaseObject>(environment, "GET", `/releases/${id}`, { accept404: true });
}

/** An asset's SHA-256: GitHub's own digest when it states one, otherwise the bytes themselves. */
async function assetSha256(environment: ReleaseEnvironment, asset: ReleaseAsset): Promise<string> {
  if (typeof asset.digest === "string" && /^sha256:[0-9a-f]{64}$/u.test(asset.digest)) {
    return asset.digest.slice("sha256:".length);
  }
  return sha256(await assetBytes(environment, asset.id));
}

/**
 * Makes sure every file is attached to the release, byte for byte. A present asset with other bytes
 * is a hard stop: nothing is replaced. Two runs uploading the same file at once is not a failure:
 * GitHub keeps one, and its bytes are what is checked.
 */
export async function ensureAssets(
  environment: ReleaseEnvironment,
  releaseId: number,
  files: readonly LocalFile[],
): Promise<ReleaseObject> {
  const release = await releaseById(environment, releaseId);
  if (release === undefined) throw new ReleaseRefusal(["The draft release disappeared."]);
  const present = new Set(release.assets.map((asset) => asset.name));
  for (const file of files) {
    if (present.has(file.name)) continue;
    if (!release.draft) {
      throw new ReleaseRefusal([
        `${file.name} is missing from the published release, which can no longer change.`,
      ]);
    }
    await uploadAsset(environment, releaseId, file.name, await readFile(file.path)).catch(
      (error: unknown) => {
        if (error instanceof ServerError && error.code === "already_exists") return undefined;
        throw error;
      },
    );
  }
  const after = await releaseById(environment, releaseId);
  const problems: string[] = [];
  for (const file of files) {
    const assets = (after?.assets ?? []).filter((entry) => entry.name === file.name);
    if (assets.length !== 1) {
      problems.push(`${file.name} is not attached to the release exactly once.`);
      continue;
    }
    const remote = await assetSha256(environment, assets[0] as ReleaseAsset);
    if (remote !== file.sha256) {
      problems.push(
        `${file.name} on the release has other bytes than the artifact (${remote.slice(0, 12)} vs ${file.sha256.slice(0, 12)}). It is not replaced.`,
      );
    }
  }
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  return after as ReleaseObject;
}

// ---------------------------------------------------------------------------------------------
// record: the draft, the branch and the tag, before any npm step (§4)
// ---------------------------------------------------------------------------------------------

export interface Actors {
  readonly actor: string;
  readonly triggeringActor: string;
}

export interface RecordOptions {
  readonly actors: Actors;
  /** The Source commit input, read again from the run's own inputs: the release's base must be it. */
  readonly sourceCommit: string;
  /** The release manifest's SHA-256 from the prepare job's outputs. */
  readonly expectedManifestSha256?: string | undefined;
  readonly appId?: number | undefined;
  /** How long to wait for a second draft of the version to go before refusing (see `ensureDraft`). */
  readonly settle?:
    | {
        readonly attempts: number;
        readonly intervalMs: number;
        readonly sleep?: (ms: number) => Promise<void>;
      }
    | undefined;
}

export interface RecordResult {
  readonly draftId: number;
  readonly branch: "created" | "found";
  readonly tag: "created" | "found";
  readonly published: boolean;
}

/** Pushes `ref` at the release commit unless it is there already; anything else is a stop. */
async function ensureRef(
  environment: ReleaseEnvironment,
  ref: string,
  commit: string,
  onServer: string | undefined,
  what = "the release commit",
): Promise<"created" | "found"> {
  if (onServer !== undefined) {
    if (onServer !== commit) {
      throw new ReleaseRefusal([
        `${ref} is at ${onServer.slice(0, 8)}, not ${what} ${commit.slice(0, 8)}. It is not moved.`,
      ]);
    }
    return "found";
  }
  await git(environment, ["push", "--quiet", remoteUrl(environment), `${commit}:${ref}`], {
    authenticated: true,
  }).catch(async (error: unknown) => {
    // Two runs at once: the other one's push of the same commit is as good as this one's.
    const now = (await remoteRefs(environment, [ref])).get(ref);
    if (now !== commit) throw error;
  });
  const after = (await remoteRefs(environment, [ref])).get(ref);
  if (after !== commit) {
    throw new ReleaseRefusal([
      `${ref} is ${after === undefined ? "absent" : after.slice(0, 8)} after the push, not ${what} ${commit.slice(0, 8)}.`,
    ]);
  }
  return "created";
}

/**
 * The draft for this release: the one that exists, or a new one. Two runs at once can each create
 * one (GitHub allows several drafts per tag); the oldest is kept and a run deletes only the empty
 * draft it made itself.
 */
/**
 * The version's drafts as GitHub lists them now, not as they were when the run began. Two runs that
 * create a draft at once each keep the oldest and delete their own, so a second draft can be one a
 * concurrent run is about to delete, and GitHub's list can lag a write: more than one is read again
 * a few times before it is refused as drafts a person made.
 */
/**
 * An edit of this release's draft. GitHub keeps a draft's tag only while every edit of it names the
 * tag: an edit without `tag_name`, whether of its notes, its target or its publication, leaves the
 * draft `untagged-<hash>`, which no lookup by tag finds and which publishing would release under
 * that name. So every edit names the tag again.
 */
function draftEdit(
  state: Pick<ReleaseState, "tag">,
  fields: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return { ...fields, tag_name: state.tag };
}

async function currentDrafts(
  environment: ReleaseEnvironment,
  tag: string,
  settle: NonNullable<RecordOptions["settle"]>,
): Promise<readonly ReleaseObject[]> {
  const sleep = settle.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let drafts = releasesForTag(await listReleases(environment), tag).drafts;
  for (let attempt = 1; drafts.length > 1 && attempt < settle.attempts; attempt += 1) {
    await sleep(settle.intervalMs);
    drafts = releasesForTag(await listReleases(environment), tag).drafts;
  }
  return drafts;
}

async function ensureDraft(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  settle: NonNullable<RecordOptions["settle"]>,
): Promise<ReleaseObject> {
  const existing = await currentDrafts(environment, state.tag, settle);
  const fields = {
    body: state.notes.body,
    name: state.notes.title,
    prerelease: state.prerelease,
  };
  if (existing.length === 1) {
    const draft = existing[0] as ReleaseObject;
    // Notes a maintainer wrote in the draft win over generated ones: `prepare` cannot read drafts
    // (its token is read-only), so this is where they are found. Typed inputs win over both.
    const keepNotes = state.notes.source !== "inputs" && (draft.body ?? "").trim() !== "";
    return (
      (await api<ReleaseObject>(environment, "PATCH", `/releases/${draft.id}`, {
        json: draftEdit(state, keepNotes ? { prerelease: state.prerelease } : fields),
      })) ?? draft
    );
  }
  if (existing.length > 1) {
    throw new ReleaseRefusal([
      `${existing.length} draft releases name ${state.tag}. Delete all but one by hand, then run again.`,
    ]);
  }
  const created = await api<ReleaseObject>(environment, "POST", "/releases", {
    json: {
      ...fields,
      draft: true,
      tag_name: state.tag,
      // The parent is on main already; the tag, made next, is what the release publishes.
      target_commitish: state.parent,
    },
  });
  if (created === undefined) throw new ReleaseRefusal(["The draft release could not be created."]);
  const drafts = releasesForTag(await listReleases(environment), state.tag).drafts;
  const oldest = [...drafts].sort((a, b) => a.id - b.id)[0];
  if (oldest !== undefined && oldest.id !== created.id) {
    await api(environment, "DELETE", `/releases/${created.id}`);
    return oldest;
  }
  return created;
}

export async function recordRelease(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  outDirectory: string,
  options: RecordOptions,
): Promise<RecordResult> {
  if (environment.token === undefined)
    throw new ReleaseRefusal(["Recording a release needs a credential."]);
  // Revalidate everything before the first write (§2): who, what was handed on, and history.
  const problems = [
    ...(await actorProblems(environment, options.actors)),
    ...(await artifactProblems(state, outDirectory, options.expectedManifestSha256)),
  ];
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  const refs = await remoteRefs(environment, [
    "refs/heads/main",
    "refs/heads/release/v*",
    "refs/tags/v*",
  ]);
  if (refs.get("refs/heads/main") === undefined)
    throw new ReleaseRefusal(["main could not be read."]);
  const mainCommit = await fetchMain(environment);
  const branchRef = `refs/heads/${state.branch}`;
  const tagRef = `refs/tags/${state.tag}`;
  await obtainReleaseCommit(environment, state, outDirectory, refs.get(branchRef));
  const verdict = await verifyReleaseCommit(
    environment,
    state.commit,
    state.version,
    mainCommit,
  ).catch((error: unknown) => ({ problems: [(error as Error).message] }));
  if ("problems" in verdict) problems.push(...verdict.problems);
  if ((await git(environment, ["rev-parse", `${state.commit}^{tree}`])) !== state.tree) {
    problems.push("The release commit's tree is not the one that was built and proven.");
  }
  // What is released is the release commit's own parent, as Git reads it from the commit this job
  // holds, not the base prepare sealed: the two must agree, and the Source commit, read from this
  // run's own inputs, must be that parent. (verifyReleaseCommit has said why when there is no one
  // parent.)
  const parent = await onlyParent(environment, state.commit);
  if (parent !== undefined) {
    if (parent !== state.parent) {
      problems.push(
        `The release commit's parent ${parent.slice(0, 12)} is not the base ${state.parent.slice(0, 12)} this release was sealed with.`,
      );
    }
    problems.push(...sourceCommitProblems(options.sourceCommit, parent, false));
  }
  if (refs.get(branchRef) === undefined && refs.get("refs/heads/main") !== state.parent) {
    problems.push(
      `main has moved to ${(refs.get("refs/heads/main") as string).slice(0, 8)} since ${state.parent.slice(0, 8)} was planned. Run the release again.`,
    );
  }

  // One release at a time, and never a version the maintainer resolved (§19, §20), checked again
  // against main's record as it is now, before anything is written.
  const releases = await listReleases(environment);
  const unfinished = unfinishedReleasesFromFile(
    await mainFile(environment, mainCommit, UNFINISHED_RELEASES_FILE),
  );
  problems.push(...unfinished.problems);
  const registry = await readRegistry(environment);
  const earlier = earlierReleasesFromFile(
    await mainFile(environment, mainCommit, EARLIER_RELEASES_FILE),
  ).versions;
  const finishing = await finishingFacts(environment, releases, refs, {
    check: finishingToCheck(state.version, earlier, unfinished.records),
    mainCommit,
  });
  const states = releaseStates({
    branches: [...refs.keys()]
      .filter((ref) => ref.startsWith("refs/heads/release/v"))
      .map((ref) => ref.slice("refs/heads/release/v".length)),
    earlier,
    finishing,
    records: unfinished.records,
    registry,
    releases,
    tags: [...refs.keys()]
      .filter((ref) => ref.startsWith("refs/tags/v"))
      .map((ref) => ref.slice("refs/tags/v".length)),
  });
  problems.push(...states.problems);
  problems.push(
    ...(await unavailableProblems(environment, unfinished.records, registry, (file) =>
      mainFileBytes(environment, mainCommit, file),
    )),
  );
  // An authorized version is never abandoned or withdrawn, whichever job reads the record (ADR 0118).
  problems.push(
    ...(await authorizedRecordProblems(environment, unfinished.records, releases, {
      earlier,
      readMain: (file) => mainFileBytes(environment, mainCommit, file),
      registry,
    })),
  );
  const blocking = states.unresolved.filter((entry) => entry !== state.version);
  if (blocking.length > 0) {
    problems.push(unresolvedProblem(blocking), ...notFinishedProblems(blocking, finishing));
  }
  const forTag = releasesForTag(releases, state.tag);
  const classified = classifyRelease({
    branchCommit: refs.get(branchRef),
    published: false,
    publishedPackages: [],
    recorded: unfinished.records.find((record) => record.version === state.version)?.resolution,
    tagCommit: refs.get(tagRef),
    version: state.version,
  });
  if ("problems" in classified) problems.push(...classified.problems);
  if (problems.length > 0) throw new ReleaseRefusal(problems);

  // Already published: nothing to prepare; `finalize` verifies it.
  if (forTag.published !== undefined) {
    await ensureRef(environment, branchRef, state.commit, refs.get(branchRef));
    await ensureRef(environment, tagRef, state.commit, refs.get(tagRef));
    return { branch: "found", draftId: forTag.published.id, published: true, tag: "found" };
  }

  // A ruleset that would stop the App is found before anything is written.
  const needed = [branchRef, tagRef].filter((ref) => refs.get(ref) === undefined);
  if (needed.length > 0) {
    const rules = await rulesetVerdict(environment, needed, { appId: options.appId, self: true });
    if (rules.problems.length > 0) throw new ReleaseRefusal(rules.problems);
  }

  // The draft first, then the branch and the tag. A branch whose draft is gone means someone deleted
  // the draft, which decides nothing (§20): resuming makes it again.
  const draft = await ensureDraft(
    environment,
    state,
    options.settle ?? { attempts: 5, intervalMs: 1_000 },
  );
  const branch = await ensureRef(environment, branchRef, state.commit, refs.get(branchRef));
  const tag = await ensureRef(environment, tagRef, state.commit, refs.get(tagRef));
  await api(environment, "PATCH", `/releases/${draft.id}`, {
    json: draftEdit(state, { target_commitish: state.commit }),
  });
  const manifest = await draftManifest(environment, draft.id, state, outDirectory);
  await ensureAssets(environment, draft.id, [
    ...artifactFiles(state, outDirectory).filter((file) => file.name !== RELEASE_MANIFEST),
    manifest,
  ]);
  return { branch, draftId: draft.id, published: false, tag };
}

/** What a release manifest says about the release itself, without which run sealed it and what that
 * run read of main's rules and CI. */
function compositionOf(manifest: ReleaseManifest): Omit<ReleaseManifest, "workflowRun" | "main"> {
  const { workflowRun: _run, main: _main, ...composition } = manifest;
  return composition;
}

/**
 * The release manifest the draft must carry. A new run of a recorded release seals its own release
 * manifest, naming its own run. While nothing has authorized the earlier run's, and the two describe
 * exactly the same composition (version, commits, classification, assets, packages and images), this
 * run's replaces it. Any other difference is refused: the release is finished as it was recorded, or
 * abandoned.
 *
 * Once the version's authorization is kept, the release carries the manifest it signed, whichever
 * run finishes it (§20): this run's must describe the same composition, and the kept manifest
 * replaces any other on the draft. An authorized manifest is never replaced. One that only GitHub's
 * attestation store shows authorized is refused, because the files it was signed with are kept
 * nowhere this run can read: the run that signed it finishes the version.
 */
async function draftManifest(
  environment: ReleaseEnvironment,
  draftId: number,
  state: ReleaseState,
  outDirectory: string,
): Promise<LocalFile> {
  const own: LocalFile = {
    ...state.releaseManifest,
    path: path.join(outDirectory, RELEASE_MANIFEST),
  };
  const ours = JSON.parse(await readFile(own.path, "utf8")) as ReleaseManifest;
  const sameRelease = (bytes: Uint8Array | undefined) => {
    try {
      const theirs = JSON.parse(Buffer.from(bytes ?? []).toString("utf8")) as ReleaseManifest;
      return JSON.stringify(compositionOf(theirs)) === JSON.stringify(compositionOf(ours));
    } catch {
      return false;
    }
  };
  const draft = await releaseById(environment, draftId);
  const assets = (draft?.assets ?? []).filter((asset) => asset.name === RELEASE_MANIFEST);
  const kept = await readKeptCopy(environment, state.version);
  const keptBytes = kept?.files.get(RELEASE_MANIFEST);
  if (kept !== undefined) {
    if (!sameRelease(keptBytes)) {
      throw new ReleaseRefusal([
        `${authorizationRef(state.version)} keeps the authorization of another release of ${state.tag} (its version, commit, classification, files or packages differ). It is never changed, and nothing else is published for ${state.tag}: see docs/development/releases.md, "One authorization per version".`,
      ]);
    }
    const keptSha256 = sha256(keptBytes as Uint8Array);
    for (const asset of assets) {
      if ((await assetSha256(environment, asset)) !== keptSha256) {
        await api(environment, "DELETE", `/releases/assets/${asset.id}`);
      }
    }
    if (keptSha256 === own.sha256) return own;
    const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-release-kept-"));
    const keptPath = path.join(directory, RELEASE_MANIFEST);
    await writeFile(keptPath, keptBytes as Uint8Array);
    return {
      name: RELEASE_MANIFEST,
      path: keptPath,
      sha256: keptSha256,
      size: (keptBytes as Uint8Array).length,
    };
  }
  if (draft?.draft !== true || assets.length !== 1) return own;
  const asset = assets[0] as ReleaseAsset;
  const earlierSha256 = await assetSha256(environment, asset);
  if (earlierSha256 === own.sha256) return own;
  let earlier: Uint8Array | undefined;
  try {
    earlier = await assetBytes(environment, asset.id);
  } catch {
    earlier = undefined;
  }
  if (!sameRelease(earlier)) {
    throw new ReleaseRefusal([
      `The draft release of ${state.tag} holds a ${RELEASE_MANIFEST} that describes another release (its version, commit, classification, files or packages differ). It is not replaced: finish the release as it was recorded, or abandon it.`,
    ]);
  }
  // Signed, but kept nowhere: the files it was signed with are only the signing run's (§20).
  if (await storeAuthorizes(environment, state.version, [earlierSha256])) {
    throw new ReleaseRefusal([
      `The draft release of ${state.tag} holds the ${RELEASE_MANIFEST} that ${state.tag}'s release authorization signed, and the files it signed are not kept, so a new run cannot finish ${state.tag}: re-run the failed jobs of the run that authorized it, or record it "unavailable" if it can no longer run (see docs/development/releases.md, "One authorization per version").`,
    ]);
  }
  await api(environment, "DELETE", `/releases/assets/${asset.id}`);
  return own;
}

// ---------------------------------------------------------------------------------------------
// evidence: the staging evidence lives in the draft (§5, §9)
// ---------------------------------------------------------------------------------------------

type TrainIdentityOf = Pick<ReleaseState, "version" | "commit" | "manifestSha256">;

/** What a record or evidence file must say to belong to this release: its train's identity. */
export function belongsProblems(
  data: Uint8Array,
  state: TrainIdentityOf,
  where: string,
  format: { readonly key: string; readonly value: number },
): string[] {
  let record: unknown;
  try {
    record = JSON.parse(Buffer.from(data).toString("utf8"));
  } catch {
    return [`${where} is not JSON.`];
  }
  const train = isRecord(record) && isRecord(record.packageTrain) ? record.packageTrain : undefined;
  if (
    !isRecord(record) ||
    record[format.key] !== format.value ||
    train === undefined ||
    train.version !== state.version ||
    train.revision !== state.commit ||
    train.manifestSha256 !== state.manifestSha256
  ) {
    return [`${where} does not belong to ${state.version} at ${state.commit.slice(0, 8)}.`];
  }
  return [];
}

const EVIDENCE_FORMAT = { key: "stagingEvidence", value: 1 } as const;
const PUBLICATION_FORMAT = { key: "publicationRecord", value: 2 } as const;
const PROMOTION_FORMAT = { key: "promotionRecord", value: 1 } as const;
/** `scripts/verify-provenance.ts`'s record (its `PROVENANCE_RECORD_FORMAT`). */
const PROVENANCE_FORMAT = { key: "provenanceRecord", value: 1 } as const;

/**
 * The provenance record the `verify` job wrote (ADR 0108 §6) belongs to this release: its version,
 * its release commit and base, the release manifest `prepare` sealed, and a passed audit.
 */
export function provenanceProblems(data: Uint8Array, state: ReleaseState, where: string): string[] {
  let record: unknown;
  try {
    record = JSON.parse(Buffer.from(data).toString("utf8"));
  } catch {
    return [`${where} is not JSON.`];
  }
  const release = isRecord(record) && isRecord(record.release) ? record.release : undefined;
  if (
    !isRecord(record) ||
    record[PROVENANCE_FORMAT.key] !== PROVENANCE_FORMAT.value ||
    release === undefined ||
    release.version !== state.version ||
    release.commit !== state.commit ||
    release.base !== state.parent ||
    release.releaseManifestSha256 !== state.releaseManifest.sha256 ||
    record.auditSignatures !== "passed" ||
    !Array.isArray(record.packages) ||
    record.packages.length !== PUBLIC_PACKAGES.length
  ) {
    return [
      `${where} does not verify the provenance of ${state.version} at ${state.commit.slice(0, 8)}.`,
    ];
  }
  return [];
}

/** A file one job hands to a later one (ADR 0108 §2, §8): its SHA-256 is the earlier job's output. */
export interface HandedOnFile {
  readonly kind: "staging-evidence" | "publication-record" | "provenance-record" | "authorization";
  readonly path: string;
  readonly sha256: string | undefined;
  /**
   * For the authorization: the release manifest it signed, as `authorize` reported it. That is this
   * run's own, or the kept one of an earlier run of the version, which `finalize` checks against the
   * kept copy before relying on it (§20). Undefined means this run's own.
   */
  readonly manifestSha256?: string | undefined;
}

/**
 * Every file a job received from an earlier one, checked before it is used: the release `prepare`
 * sealed (`artifactProblems`), and each record at the SHA-256 the job that wrote it reported, and
 * belonging to this release.
 */
export async function handedOnProblems(
  state: ReleaseState,
  outDirectory: string,
  expectedManifestSha256: string | undefined,
  files: readonly HandedOnFile[],
): Promise<string[]> {
  const problems = [...(await artifactProblems(state, outDirectory, expectedManifestSha256))];
  if (expectedManifestSha256 === undefined) {
    problems.push("RELEASE_MANIFEST_SHA256 must name the release manifest prepare sealed.");
  }
  for (const file of files) {
    const name = path.basename(file.path);
    const data = await readFile(file.path).catch(() => undefined);
    if (data === undefined) {
      problems.push(`${name} was not handed on.`);
      continue;
    }
    if (file.sha256 === undefined || !/^[0-9a-f]{64}$/u.test(file.sha256)) {
      problems.push(`No SHA-256 was handed on for ${name}.`);
      continue;
    }
    if (sha256(data) !== file.sha256) {
      problems.push(`${name} is not the file the job that wrote it reported.`);
      continue;
    }
    if (file.kind === "authorization") {
      // Its signature was verified by `authorize`; here, that it authorizes the release manifest
      // `authorize` reported, by default this run's sealed one.
      const manifest = file.manifestSha256 || state.releaseManifest.sha256;
      if (claimOf(data, state.version)?.manifestSha256 !== manifest) {
        problems.push(
          manifest === state.releaseManifest.sha256
            ? `${name} does not authorize ${state.tag}'s sealed ${RELEASE_MANIFEST}.`
            : `${name} does not authorize the ${RELEASE_MANIFEST} authorize reported.`,
        );
      }
      continue;
    }
    problems.push(
      ...(file.kind === "provenance-record"
        ? provenanceProblems(data, state, name)
        : belongsProblems(
            data,
            state,
            name,
            file.kind === "staging-evidence" ? EVIDENCE_FORMAT : PUBLICATION_FORMAT,
          )),
    );
  }
  return problems;
}

/** The packages an evidence file names. */
function evidencePackages(data: Uint8Array): string[] {
  const parsed = JSON.parse(Buffer.from(data).toString("utf8")) as {
    packages?: { name?: unknown }[];
  };
  return (parsed.packages ?? []).map((entry) => String(entry.name));
}

async function theDraft(
  environment: ReleaseEnvironment,
  state: Pick<ReleaseState, "tag">,
): Promise<{ draft: ReleaseObject | undefined; published: ReleaseObject | undefined }> {
  const forTag = releasesForTag(await listReleases(environment), state.tag);
  if (forTag.drafts.length > 1) {
    throw new ReleaseRefusal([
      `${forTag.drafts.length} draft releases name ${state.tag}. Delete all but one by hand, then run again.`,
    ]);
  }
  return { draft: forTag.drafts[0], published: forTag.published };
}

/**
 * This release's staging evidence from its draft, or undefined when no run has kept any yet.
 *
 * Anyone with Write can change the draft (ADR 0108 §17), so its evidence is never taken on the
 * draft's word: it is used only at `trustedSha256`, the SHA-256 the earlier run's summary states
 * for the evidence it kept last, which only that run wrote and which the maintainer gives when
 * running again (§9). Evidence on the draft without that SHA-256, or with other bytes, is refused,
 * so nothing it says is staged on, and no later run states a SHA-256 for it.
 */
export async function pullEvidence(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  trustedSha256: string | undefined,
): Promise<Uint8Array | undefined> {
  if (trustedSha256 !== undefined && !/^[0-9a-f]{64}$/u.test(trustedSha256)) {
    throw new ReleaseRefusal([
      "The staging evidence's SHA-256 must be the 64 lowercase hexadecimal characters the earlier run's summary states.",
    ]);
  }
  // Once the version's authorization is kept, its evidence is the kept copy's, which Write cannot
  // change (§20): it is taken from there, and any other evidence named for it is refused.
  const authorized = (await readKeptCopy(environment, state.version))?.files.get(STAGING_EVIDENCE);
  if (authorized !== undefined) {
    if (trustedSha256 !== undefined && trustedSha256 !== sha256(authorized)) {
      throw new ReleaseRefusal([
        `The staging evidence named for ${state.tag} is not the evidence its release authorization covers, which ${authorizationRef(state.version)} keeps. Nothing was staged.`,
      ]);
    }
    const problems = belongsProblems(
      authorized,
      state,
      `The kept ${STAGING_EVIDENCE}`,
      EVIDENCE_FORMAT,
    );
    if (problems.length > 0) throw new ReleaseRefusal(problems);
    return authorized;
  }
  const { draft, published } = await theDraft(environment, state);
  const release = draft ?? published;
  if (release === undefined) {
    throw new ReleaseRefusal([`There is no release prepared for ${state.tag}. Record it first.`]);
  }
  const asset = release.assets.find((entry) => entry.name === STAGING_EVIDENCE);
  if (asset === undefined) {
    if (trustedSha256 === undefined) return undefined;
    throw new ReleaseRefusal([
      `${state.tag}'s draft holds no ${STAGING_EVIDENCE}, but its SHA-256 was given, so someone removed it. Nothing was staged. Look at the draft before running again.`,
    ]);
  }
  const data = await assetBytes(environment, asset.id);
  if (trustedSha256 === undefined) {
    throw new ReleaseRefusal([
      `${state.tag}'s draft holds ${STAGING_EVIDENCE} from an earlier run. Anyone with Write can change the draft, so it is used only at the SHA-256 that run's summary states last: run again with Staging evidence set to it (ADR 0108 §9). Nothing was staged.`,
    ]);
  }
  if (sha256(data) !== trustedSha256) {
    throw new ReleaseRefusal([
      `${STAGING_EVIDENCE} in ${state.tag}'s draft is not the one the earlier run kept: its SHA-256 is not the one given. Nothing was staged. Look at the draft before running again.`,
    ]);
  }
  const problems = belongsProblems(
    data,
    state,
    `${STAGING_EVIDENCE} on the release`,
    EVIDENCE_FORMAT,
  );
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  return data;
}

/**
 * The SHA-256 a run's restored staging evidence must have (ADR 0108 §9): that of the copy an earlier
 * attempt of this run kept as the run's own artifact, which nothing outside the run can write, or
 * else the one the maintainer gives from the earlier run's summary. A rerun keeps the run's first
 * inputs, so its own copy decides; undefined when neither exists.
 */
export function trustedEvidenceSha256(
  kept: Uint8Array | undefined,
  given: string | undefined,
): string | undefined {
  if (kept !== undefined) return sha256(kept);
  return given === undefined || given === "" ? undefined : given;
}

/**
 * Brings the draft's staging evidence back to the copy an earlier attempt of this run kept as its
 * own artifact, before a re-run restores it (#396). An attempt keeps its evidence on the draft and
 * then as the run's copy whatever the draft push did, so a push that failed (a refused read, the
 * network) leaves the draft behind the run's copy, and the restore would refuse it on every re-run.
 * The run's copy is what the run itself wrote, which nothing outside the run can change (§9), so it
 * replaces the draft's under the draft push's own rules: the same train, every package the draft's
 * copy names, never evidence an authorization covers. Once the version's authorization is kept, or
 * with no draft, nothing is changed and the restore decides.
 */
export async function catchUpEvidence(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  kept: Uint8Array,
): Promise<"current" | "attached" | "replaced"> {
  if ((await readKeptCopy(environment, state.version)) !== undefined) return "current";
  const { draft } = await theDraft(environment, state);
  if (draft === undefined) return "current";
  const outcome = await pushEvidence(environment, state, kept);
  return outcome === "unchanged" ? "current" : outcome;
}

/**
 * Keeps this run's staging evidence in the draft. The draft's copy is replaced only by evidence of
 * the same train that still names every package the earlier copy named, so evidence is never lost
 * by being overwritten.
 */
export async function pushEvidence(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  data: Uint8Array,
): Promise<"unchanged" | "attached" | "replaced"> {
  const problems = belongsProblems(data, state, "This run's staging evidence", EVIDENCE_FORMAT);
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  const { draft, published } = await theDraft(environment, state);
  if (draft === undefined) {
    throw new ReleaseRefusal([
      published === undefined
        ? `There is no draft release for ${state.tag}. Record it first.`
        : `${state.tag} is already published; its evidence is final.`,
    ]);
  }
  // Evidence an authorization covers is never replaced (§20). Once the version's authorization is
  // kept, the draft carries the kept evidence and no other.
  const authorized = await readKeptCopy(environment, state.version);
  const keptEvidence = authorized?.files.get(STAGING_EVIDENCE);
  if (
    authorized !== undefined &&
    (keptEvidence === undefined || sha256(keptEvidence) !== sha256(data))
  ) {
    throw new ReleaseRefusal([
      `This run's staging evidence is not the evidence ${state.tag}'s release authorization covers, which ${authorizationRef(state.version)} keeps. Nothing was replaced.`,
    ]);
  }
  const existing = draft.assets.find((entry) => entry.name === STAGING_EVIDENCE);
  if (existing !== undefined) {
    const stored = await assetBytes(environment, existing.id);
    if (sha256(stored) === sha256(data)) return "unchanged";
    const manifests = draft.assets.filter((entry) => entry.name === RELEASE_MANIFEST);
    if (authorized === undefined && manifests.length > 0) {
      const digests: string[] = [];
      for (const manifest of manifests) digests.push(await assetSha256(environment, manifest));
      if (await storeAuthorizes(environment, state.version, digests)) {
        throw new ReleaseRefusal([
          `The draft release of ${state.tag} holds the staging evidence its release authorization covers. It is never replaced.`,
        ]);
      }
    }
    const storedProblems = belongsProblems(
      stored,
      state,
      `${STAGING_EVIDENCE} on the release`,
      EVIDENCE_FORMAT,
    );
    if (storedProblems.length > 0) throw new ReleaseRefusal(storedProblems);
    const kept = new Set(evidencePackages(data));
    const lost = evidencePackages(stored).filter((name) => !kept.has(name));
    if (lost.length > 0) {
      throw new ReleaseRefusal([
        `This run's staging evidence leaves out ${lost.join(", ")}, which the draft's evidence names. It is not replaced.`,
      ]);
    }
    await api(environment, "DELETE", `/releases/assets/${existing.id}`);
  }
  await uploadAsset(environment, draft.id, STAGING_EVIDENCE, data);
  const after = await releaseById(environment, draft.id);
  const now = (after?.assets ?? []).filter((entry) => entry.name === STAGING_EVIDENCE);
  if (
    now.length !== 1 ||
    (await assetSha256(environment, now[0] as ReleaseAsset)) !== sha256(data)
  ) {
    throw new ReleaseRefusal([`${STAGING_EVIDENCE} on the draft is not this run's evidence.`]);
  }
  return existing === undefined ? "attached" : "replaced";
}

// ---------------------------------------------------------------------------------------------
// authorize: one release authorization per version, and its copy beyond Write's reach (§19, §20)
// ---------------------------------------------------------------------------------------------

/** The release authorization's Sigstore bundle, as the release carries it (§18). */
export const AUTHORIZATION_BUNDLE = "ekklesia-release-authorization.sigstore.json";

/**
 * Where `finalize` keeps each version's authorization before it changes anything (§20): a branch
 * that only the release App may create and nobody may update or delete, holding the bundle and every
 * file it authorizes. GitHub lets a repository's attestations be deleted with the attestations
 * permission and documents no role that alone may, so its attestation store is not that copy.
 */
export const authorizationRef = (version: string) => `refs/heads/release-authorization/v${version}`;

/** What Ekklesia's `verify` job proves, each recorded as a pass; the verifier requires all three. */
export const VERIFY_CHECKS = ["published-bytes", "npm-provenance", "npm-audit-signatures"] as const;

/** A file an authorization covers, with the bytes that were read, once. */
export interface HeldFile extends LocalFile {
  readonly bytes: Uint8Array;
}

/** Where this job holds the evidence files the authorization covers beside the sealed release. */
export interface EvidencePaths {
  readonly stagingEvidence: string;
  readonly publicationRecord: string;
  readonly provenanceRecord: string;
}

/** Everything one authorization covers: the release manifest, and every other asset by name. */
export interface AuthorizedFiles {
  readonly manifest: HeldFile;
  readonly assets: readonly HeldFile[];
}

export async function heldFile(name: string, filePath: string): Promise<HeldFile> {
  const bytes = await readFile(filePath).catch(() => undefined);
  if (bytes === undefined) throw new ReleaseRefusal([`${name} is missing.`]);
  return { bytes, name, path: filePath, sha256: sha256(bytes), size: bytes.length };
}

/**
 * The files a release authorization covers, each read once: the sealed release, checked against the
 * seal, and the staging evidence and both verification records, each checked to belong to it. The
 * evidence files carry their release names whatever their local paths.
 */
export async function authorizedFiles(
  state: ReleaseState,
  outDirectory: string,
  evidence: EvidencePaths,
): Promise<AuthorizedFiles> {
  const problems: string[] = [];
  const sealed: HeldFile[] = [];
  for (const file of artifactFiles(state, outDirectory)) {
    const held = await heldFile(file.name, file.path);
    if (held.sha256 !== file.sha256) problems.push(`${file.name} is not the sealed file.`);
    sealed.push(held);
  }
  const staging = await heldFile(STAGING_EVIDENCE, evidence.stagingEvidence);
  const publication = await heldFile(PUBLICATION_RECORD, evidence.publicationRecord);
  const provenance = await heldFile(PROVENANCE_RECORD, evidence.provenanceRecord);
  problems.push(
    ...belongsProblems(staging.bytes, state, STAGING_EVIDENCE, EVIDENCE_FORMAT),
    ...belongsProblems(publication.bytes, state, PUBLICATION_RECORD, PUBLICATION_FORMAT),
    ...provenanceProblems(provenance.bytes, state, PROVENANCE_RECORD),
  );
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  const manifest = sealed.find((file) => file.name === RELEASE_MANIFEST) as HeldFile;
  return {
    assets: [...sealed.filter((file) => file !== manifest), staging, publication, provenance],
    manifest,
  };
}

/** The workflow run that signs, as GitHub names it to every step. */
export interface SigningRun {
  readonly id: string;
  readonly attempt: string;
}

type AuthorizationStatement = ReturnType<typeof authorizationStatement>;

/**
 * The release authorization `authorize` signs (§19, requirement 4), built by its one definition in
 * `deploy/scripts/release-authorization.mjs`, which refuses evidence that disagrees with the
 * manifest. Each package's provenance comes from the provenance record. `verify` wrote its records
 * only once every check passed, and they were just checked to be its records of this release, so
 * every result is a pass; a release whose `verify` failed never reaches `authorize`.
 */
export function releaseAuthorizationStatement(
  environment: Pick<ReleaseEnvironment, "repository">,
  state: ReleaseState,
  files: AuthorizedFiles,
  run: SigningRun,
): AuthorizationStatement {
  const manifest = JSON.parse(
    Buffer.from(files.manifest.bytes).toString("utf8"),
  ) as ReleaseManifest;
  if (manifest.repository !== environment.repository) {
    throw new ReleaseRefusal([
      `${RELEASE_MANIFEST} is not ${environment.repository}'s: nothing is signed.`,
    ]);
  }
  const provenance = files.assets.find((file) => file.name === PROVENANCE_RECORD) as HeldFile;
  const record = JSON.parse(Buffer.from(provenance.bytes).toString("utf8")) as {
    packages?: unknown;
  };
  const verified = Array.isArray(record.packages) ? record.packages.filter(isRecord) : [];
  const packages = manifest.packages.map((entry) => {
    const found = verified.find((candidate) => candidate.name === entry.name);
    const evidence = isRecord(found?.provenance) ? found.provenance : {};
    return {
      integrity: String(found?.integrity ?? ""),
      name: entry.name,
      provenance: {
        bundleSha256: String(evidence.bundleSha256 ?? ""),
        transparencyLogIndex: String(evidence.transparencyLogIndex ?? ""),
      },
      version: String(found?.version ?? ""),
    };
  });
  try {
    return authorizationStatement({
      assets: files.assets.map((file) => ({ name: file.name, sha256: file.sha256 })),
      manifestBytes: files.manifest.bytes,
      manifestName: RELEASE_MANIFEST,
      packages,
      run,
      verification: VERIFY_CHECKS.map((check) => ({ check, result: "pass" })),
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      throw new ReleaseRefusal([
        `The release authorization of ${state.tag} would not agree with its evidence (${error.code}), so nothing is signed.`,
        ...error.problems.map((problem) => `  ${problem}.`),
      ]);
    }
    throw error;
  }
}

/** `actions/attest`'s subject checksums: `<sha256>  <name>`, one line for each subject. */
export function subjectChecksums(statement: AuthorizationStatement): string {
  const subjects = statement.subject as readonly {
    name: string;
    digest: { sha256: string };
  }[];
  return subjects.map((subject) => `${subject.digest.sha256}  ${subject.name}\n`).join("");
}

/**
 * The statement a Sigstore bundle carries, read without verifying it. It decides only what to reuse
 * or refuse: whatever is reused, the pinned verifier checks before anything relies on it.
 */
export function bundleStatement(bundle: unknown): Record<string, unknown> | undefined {
  try {
    const parsed: unknown =
      bundle instanceof Uint8Array ? JSON.parse(Buffer.from(bundle).toString("utf8")) : bundle;
    const envelope = isRecord(parsed) ? parsed.dsseEnvelope : undefined;
    const payload = isRecord(envelope) ? envelope.payload : undefined;
    if (typeof payload !== "string") return undefined;
    const statement: unknown = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
    return isRecord(statement) ? statement : undefined;
  } catch {
    return undefined;
  }
}

/** What a bundle says it authorizes. */
export interface AuthorizationClaim {
  /** The release manifest, by SHA-256; undefined when the statement names none. */
  readonly manifestSha256: string | undefined;
  /** Every other asset, by name. */
  readonly assets: ReadonlyMap<string, string>;
}

/**
 * What a bundle claims to authorize of `version`, or undefined when it is not a release authorization
 * of that version (a verifier would refuse it for the version, so it authorizes nothing of it).
 */
export function claimOf(bundle: unknown, version: string): AuthorizationClaim | undefined {
  const statement = bundleStatement(bundle);
  if (statement?.predicateType !== AUTHORIZATION_PREDICATE_TYPE) return undefined;
  const predicate = isRecord(statement.predicate) ? statement.predicate : {};
  if (predicate.version !== version) return undefined;
  const manifest = isRecord(predicate.manifest) ? predicate.manifest : {};
  const assets = new Map<string, string>();
  for (const asset of Array.isArray(predicate.assets) ? predicate.assets : []) {
    if (isRecord(asset) && typeof asset.name === "string" && typeof asset.sha256 === "string") {
      assets.set(asset.name, asset.sha256);
    }
  }
  return {
    assets,
    manifestSha256: typeof manifest.sha256 === "string" ? manifest.sha256 : undefined,
  };
}

/**
 * The bundle authorizes exactly these files: its statement, read without its signature, agrees with
 * the release manifest and lists exactly these assets at these SHA-256s. `authorize` verified the
 * signature with the pinned verifier before handing the bundle on at the SHA-256 the later job
 * checked.
 */
export function authorizationProblems(
  repository: string,
  bundle: Uint8Array,
  files: AuthorizedFiles,
): string[] {
  const statement = bundleStatement(bundle);
  if (statement === undefined) return [`${AUTHORIZATION_BUNDLE} carries no statement.`];
  let manifest: ReturnType<typeof parseReleaseManifest>;
  try {
    manifest = parseReleaseManifest(files.manifest.bytes);
  } catch {
    return [`${RELEASE_MANIFEST} is not a release manifest the verifier reads.`];
  }
  const used = files.assets.map((file) => ({ name: file.name, sha256: file.sha256 }));
  const problems = statementProblems(statement, {
    assets: used,
    manifest,
    manifestName: RELEASE_MANIFEST,
    manifestSha256: files.manifest.sha256,
    repository,
  });
  const claim = claimOf(bundle, manifest.version);
  if (claim !== undefined && claim.assets.size !== used.length) {
    problems.push("the authorization lists other assets than these");
  }
  return problems.map((problem) => `${AUTHORIZATION_BUNDLE}: ${problem}.`);
}

/** A version's copy beyond Write's reach, as the server holds it. */
export interface KeptCopy {
  readonly commit: string;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

async function blobBytes(environment: ReleaseEnvironment, object: string): Promise<Uint8Array> {
  const { stdout } = await execFileAsync("git", ["cat-file", "blob", object], {
    cwd: environment.workdir,
    encoding: "buffer",
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout;
}

/**
 * The version's kept copy, read from the server, or undefined when none was kept. The tool keeps it
 * as one commit of its own, with no parent and only plain files (§20): anything else at the ref is
 * not a copy it kept, and refuses.
 */
export async function readKeptCopy(
  environment: ReleaseEnvironment,
  version: string,
): Promise<KeptCopy | undefined> {
  const ref = authorizationRef(version);
  if (!(await remoteRefs(environment, [ref])).has(ref)) return undefined;
  const commit = await fetchCommit(environment, remoteUrl(environment), ref, {
    authenticated: true,
  });
  if ((await git(environment, ["rev-list", "--parents", "-n", "1", commit])) !== commit) {
    throw new ReleaseRefusal([
      `${ref} is a commit with history, so it is not a copy this tool kept. It is never changed; see docs/development/releases.md, "One authorization per version".`,
    ]);
  }
  const files = new Map<string, Uint8Array>();
  for (const entry of (await git(environment, ["ls-tree", "-z", commit]))
    .split("\0")
    .filter(Boolean)) {
    const match = /^100644 blob ([0-9a-f]{40,64})\t(.+)$/su.exec(entry);
    if (match === null) {
      throw new ReleaseRefusal([
        `${ref} holds something other than plain files, so it is not a copy this tool kept. It is never changed; see docs/development/releases.md, "One authorization per version".`,
      ]);
    }
    files.set(match[2] as string, await blobBytes(environment, match[1] as string));
  }
  return { commit, files };
}

/** A release authorization of this version found before signing. */
export interface EarlierAuthorization extends AuthorizationClaim {
  readonly where: "kept copy" | "attestation store";
  readonly bundle: Uint8Array;
}

/**
 * Attestations read per subject: GitHub's largest page. The store pages only by cursor, so a full
 * page is a refusal, never a listing silently cut short.
 */
const STORE_PAGE = 100;

/**
 * Refuses unless the repository is public as anyone reads it, without a credential. GitHub answers
 * a repository it does not show with 404, which in the attestation store would read as "none
 * signed": so a 404 read there without a credential counts as none only once this says the
 * repository is public.
 */
async function requirePublic(environment: ReleaseEnvironment): Promise<void> {
  const repository = await api<{ private?: unknown; visibility?: unknown }>(
    environment,
    "GET",
    "",
    {
      accept404: true,
      anonymous: true,
    },
  );
  if (repository?.private !== false || repository.visibility !== "public") {
    throw new ReleaseRefusal([
      `${environment.repository} is not public, so this step cannot read GitHub's attestation store without a credential, and the release App's token may not read it. Nothing was changed.`,
    ]);
  }
}

/**
 * The first page of GitHub's attestation store for one subject, or undefined for GitHub's 404.
 * `authorize` reads it with the job's token, which may read attestations; every other step without
 * a credential (`anonymous`), since the release App's token holds Contents only and GitHub asks for
 * Attestations: read (#181). Only a listing whose `attestations` is an array, or a 404, is read: any
 * other answer refuses, so an unreadable store is never an empty one.
 */
async function storeListing(
  environment: ReleaseEnvironment,
  digest: string,
  options: { readonly anonymous?: boolean } = {},
): Promise<unknown[] | undefined> {
  const unreadable = () =>
    new ReleaseRefusal([
      `GitHub's attestation store gave an answer this run cannot read, so whether a release authorization covers one of the version's files cannot be told. Nothing was changed.`,
    ]);
  const response = await request(
    environment,
    "GET",
    `${environment.apiUrl}${repositoryRoute(environment.repository, `/attestations/sha256:${digest}?per_page=${STORE_PAGE}`)}`,
    { accept404: true, anonymous: options.anonymous === true },
  );
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    throw unreadable();
  }
  if (response.status !== 200 || !isRecord(body) || !Array.isArray(body.attestations)) {
    throw unreadable();
  }
  return body.attestations;
}

/**
 * Every authorization of this version signed so far (§20): the kept copy first, then GitHub's
 * attestation store, looked up by the SHA-256 of the release manifest and of every sealed file. Every
 * authorization of the version covers the nine packages' bytes, which npm never changes once one is
 * public, so whichever run signed it, the store finds it by those.
 */
export async function earlierAuthorizations(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  kept: KeptCopy | undefined,
): Promise<EarlierAuthorization[]> {
  const found: EarlierAuthorization[] = [];
  if (kept !== undefined) {
    const bundle = kept.files.get(AUTHORIZATION_BUNDLE);
    const claim = bundle === undefined ? undefined : claimOf(bundle, state.version);
    if (bundle === undefined || claim === undefined) {
      throw new ReleaseRefusal([
        `${authorizationRef(state.version)} holds no release authorization of ${state.tag}. It is never changed: see docs/development/releases.md, "One authorization per version".`,
      ]);
    }
    found.push({ ...claim, bundle, where: "kept copy" });
  }
  const seen = new Set<string>();
  const digests = new Set([state.releaseManifest.sha256, ...state.artifacts.map((a) => a.sha256)]);
  for (const digest of digests) {
    // The job's own token sees its repository, so GitHub's 404 here is "none".
    const listed = (await storeListing(environment, digest)) ?? [];
    if (listed.length >= STORE_PAGE) {
      throw new ReleaseRefusal([
        `GitHub's attestation store holds more attestations of one of ${state.tag}'s files than one page shows.`,
      ]);
    }
    for (const entry of listed) {
      const bundle = isRecord(entry) ? entry.bundle : undefined;
      const claim = claimOf(bundle, state.version);
      if (claim === undefined) continue;
      const bytes = Buffer.from(`${JSON.stringify(bundle)}\n`);
      if (seen.has(sha256(bytes))) continue;
      seen.add(sha256(bytes));
      found.push({ ...claim, bundle: bytes, where: "attestation store" });
    }
  }
  return found;
}

export type AuthorizationDecision =
  | { readonly kind: "sign" }
  | { readonly kind: "reuse"; readonly from: EarlierAuthorization };

/**
 * One authorization per version (§20). With none signed, `authorize` signs. With one that covers
 * exactly these files, it hands that one on, the kept copy's first, and signs nothing. Any other is
 * refused, so a version is never authorized for a second composition. The bundles are read without
 * their signatures here: one that would not verify can only stop a release, never let one through.
 */
export function authorizationDecision(
  state: ReleaseState,
  files: AuthorizedFiles,
  earlier: readonly EarlierAuthorization[],
): AuthorizationDecision {
  if (earlier.length === 0) return { kind: "sign" };
  const problems: string[] = [];
  let reuse: EarlierAuthorization | undefined;
  for (const entry of earlier) {
    if (entry.manifestSha256 !== files.manifest.sha256) {
      problems.push(
        `${state.tag} is already authorized (in the ${entry.where}) for another release manifest. A version is authorized once, so this run's release is not signed.`,
      );
    } else if (
      entry.assets.size !== files.assets.length ||
      files.assets.some((file) => entry.assets.get(file.name) !== file.sha256)
    ) {
      problems.push(
        `${state.tag} is already authorized (in the ${entry.where}) for this release manifest with other files than this run holds. A version is authorized once, so nothing new is signed.`,
      );
    } else {
      reuse ??= entry;
    }
  }
  if (problems.length > 0 || reuse === undefined) {
    throw new ReleaseRefusal([
      ...problems,
      'See docs/development/releases.md, "One authorization per version".',
    ]);
  }
  return { from: reuse, kind: "reuse" };
}

/** The `release` environment's variable that holds the record `release.ts rulesets` prints. */
export const VERIFIED_RULESETS_SETTING = "EKKLESIA_RELEASE_AUTHORIZATION_RULESETS";

const VERIFY_RULESETS = `A repository administrator verifies them with \`node scripts/release.ts rulesets\` and sets the release environment's variable ${VERIFIED_RULESETS_SETTING} to what it prints: see docs/development/releases.md, "Verifying the rulesets".`;

/** The rules that keep the copy, and what each stops. */
const KEPT_COPY_RULES = [
  ["creation", "creating"],
  ["update", "moving"],
  ["deletion", "deleting"],
] as const;

type KeptCopyRule = (typeof KEPT_COPY_RULES)[number][0];

const KEPT_COPY_RULE_TYPES: ReadonlySet<string> = new Set(KEPT_COPY_RULES.map(([type]) => type));

const isKeptCopyRule = (value: unknown): value is KeptCopyRule =>
  typeof value === "string" && KEPT_COPY_RULE_TYPES.has(value);

/** A ruleset as a repository administrator verified it: the rules it holds, and its last change. */
export interface VerifiedRuleset {
  readonly id: number;
  /**
   * GitHub's `updated_at` when it was verified, written in UTC. Any change to the ruleset moves it
   * on. GitHub writes it in the reader's time zone, so it is compared as a moment, never as text.
   */
  readonly updatedAt: string;
  readonly holds: readonly KeptCopyRule[];
}

/**
 * The moment one of GitHub's times names, in milliseconds; undefined when it names none. GitHub
 * writes a ruleset's times in the reader's time zone: an administrator may read `10:59:23.088-06:00`
 * where the release App reads `16:59:23.088Z`, the same moment.
 */
const momentOf = (value: unknown): number | undefined => {
  if (typeof value !== "string" || value === "") return undefined;
  const moment = Date.parse(value);
  return Number.isFinite(moment) ? moment : undefined;
};

/** A ruleset as GitHub shows it to this credential: `bypass_actors` only to an administrator. */
interface RulesetView {
  readonly name?: unknown;
  readonly bypass_actors?: unknown;
  readonly current_user_can_bypass?: unknown;
  readonly updated_at?: unknown;
}

/** The rules GitHub applies to a branch, each naming its ruleset; undefined when unreadable. */
async function branchRules(
  environment: GitHubEnvironment,
  ref: string,
): Promise<{ readonly type?: unknown; readonly ruleset_id?: unknown }[] | undefined> {
  try {
    const rules = await api<unknown>(
      environment,
      "GET",
      `/rules/branches/${ref.slice("refs/heads/".length)}`,
    );
    if (rules === undefined) return [];
    return Array.isArray(rules) ? rules.filter(isRecord) : undefined;
  } catch {
    return undefined;
  }
}

async function rulesetView(
  environment: GitHubEnvironment,
  id: number,
): Promise<RulesetView | undefined> {
  const ruleset = await api<unknown>(environment, "GET", `/rulesets/${id}`).catch(() => undefined);
  return isRecord(ruleset) ? ruleset : undefined;
}

const rulesetName = (id: number, ruleset: RulesetView) =>
  typeof ruleset.name === "string" && ruleset.name !== ""
    ? `Ruleset ${id} ("${ruleset.name}")`
    : `Ruleset ${id}`;

/**
 * `release.ts rulesets`, run by a repository administrator: only a credential that may edit a
 * ruleset is shown who may bypass it, and the release App's is not (issue #179). Reads the rulesets
 * that protect `release-authorization/v*` and returns the record `authorization keep` trusts: each
 * ruleset whose creation rule only the release App may bypass, or whose update and deletion rules
 * nobody may bypass, with the time GitHub last changed it. Problems instead when they do not protect
 * the kept copy as §20 needs.
 */
export async function verifyAuthorizationRulesets(
  environment: GitHubEnvironment,
  appId: number | undefined,
): Promise<{ readonly record: VerifiedRuleset[]; readonly problems: string[] }> {
  if (appId === undefined) {
    return { problems: ["RELEASE_APP_ID must be the release App's numeric ID."], record: [] };
  }
  const pattern = authorizationRef("*");
  const rules = await branchRules(environment, authorizationRef("0.0.0"));
  if (rules === undefined) {
    return { problems: [`The rules that protect ${pattern} could not be read.`], record: [] };
  }
  const record: VerifiedRuleset[] = [];
  const problems: string[] = [];
  for (const id of new Set(rules.map((rule) => rule.ruleset_id))) {
    if (typeof id !== "number" || !Number.isSafeInteger(id)) continue;
    const restricts = KEPT_COPY_RULES.map(([type]) => type).filter((type) =>
      rules.some((rule) => rule.ruleset_id === id && rule.type === type),
    );
    if (restricts.length === 0) continue;
    const ruleset = await rulesetView(environment, id);
    if (ruleset === undefined) {
      problems.push(`Ruleset ${id}, which protects ${pattern}, could not be read.`);
      continue;
    }
    const bypass = ruleset.bypass_actors;
    if (!Array.isArray(bypass)) {
      problems.push(
        `This credential is not shown who may bypass ${rulesetName(id, ruleset)}: run this with a repository administrator's.`,
      );
      continue;
    }
    const changedAt = momentOf(ruleset.updated_at);
    if (changedAt === undefined) {
      problems.push(`GitHub does not say when ${rulesetName(id, ruleset)} last changed.`);
      continue;
    }
    const onlyTheApp =
      bypass.length === 1 &&
      isRecord(bypass[0]) &&
      bypass[0].actor_type === "Integration" &&
      bypass[0].actor_id === appId;
    const holds = restricts.filter((type) =>
      type === "creation" ? onlyTheApp : bypass.length === 0,
    );
    // In UTC, so the record is the same whoever prints it, wherever they are.
    if (holds.length > 0) {
      record.push({ holds, id, updatedAt: new Date(changedAt).toISOString() });
    }
  }
  const held = new Set(record.flatMap((entry) => entry.holds));
  if (!held.has("creation")) {
    problems.push(
      `No ruleset stops anyone but the release App creating ${pattern}: one restricting creation, with the release App as its only bypass actor, is needed.`,
    );
  }
  for (const [type, what] of KEPT_COPY_RULES.slice(1)) {
    if (!held.has(type)) {
      problems.push(`No ruleset that nobody may bypass stops anyone ${what} ${pattern}.`);
    }
  }
  return { problems, record };
}

/**
 * The record `release.ts rulesets` printed, as the release environment holds it: undefined unless
 * it is exactly that, a list of rulesets each with its ID, its last change and the rules it holds.
 */
export function verifiedRulesetsFrom(
  text: string,
): ReadonlyMap<number, VerifiedRuleset> | undefined {
  let listed: unknown;
  try {
    listed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(listed) || listed.length === 0) return undefined;
  const record = new Map<number, VerifiedRuleset>();
  for (const entry of listed) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "number" ||
      !Number.isSafeInteger(entry.id) ||
      entry.id <= 0 ||
      record.has(entry.id) ||
      momentOf(entry.updatedAt) === undefined ||
      !Array.isArray(entry.holds) ||
      entry.holds.length === 0 ||
      !entry.holds.every(isKeptCopyRule)
    ) {
      return undefined;
    }
    record.set(entry.id, {
      holds: entry.holds,
      id: entry.id,
      updatedAt: entry.updatedAt as string,
    });
  }
  return record;
}

/**
 * Whether the version's kept copy is protected as §20 requires, before anything is kept: rulesets a
 * repository administrator verified stop anyone but the release App creating it and stop anyone
 * moving or deleting it, and none of them has changed since. Only an administrator is shown who may
 * bypass a ruleset, so this trusts what the administrator verified for as long as GitHub says the
 * ruleset has not changed; the release App's own credential is also shown that it cannot bypass the
 * rules that stop the copy moving or being deleted. Whatever cannot be read is a refusal.
 */
export async function keptCopyRuleProblems(
  environment: ReleaseEnvironment,
  version: string,
): Promise<string[]> {
  const ref = authorizationRef(version);
  const setting = environment.authorizationRulesets?.trim() ?? "";
  if (setting === "") {
    return [
      `No repository administrator has verified the rulesets that protect ${ref}. ${VERIFY_RULESETS}`,
    ];
  }
  const record = verifiedRulesetsFrom(setting);
  if (record === undefined) {
    return [
      `The release environment's variable ${VERIFIED_RULESETS_SETTING} is not the record \`release.ts rulesets\` prints. ${VERIFY_RULESETS}`,
    ];
  }
  const rules = await branchRules(environment, ref);
  if (rules === undefined) return [`The rules that protect ${ref} could not be read.`];
  const views = new Map<number, RulesetView | undefined>();
  const unreadable = new Set<string>();
  const changed = new Set<string>();
  const held = new Set<KeptCopyRule>();
  for (const rule of rules) {
    const entry = typeof rule.ruleset_id === "number" ? record.get(rule.ruleset_id) : undefined;
    if (entry === undefined || !isKeptCopyRule(rule.type) || !entry.holds.includes(rule.type)) {
      continue;
    }
    if (!views.has(entry.id)) views.set(entry.id, await rulesetView(environment, entry.id));
    const ruleset = views.get(entry.id);
    if (ruleset === undefined) {
      unreadable.add(`Ruleset ${entry.id}, which protects ${ref}, could not be read.`);
      continue;
    }
    // The same moment, whatever time zone GitHub wrote it in for this credential or the
    // administrator's: any change to the ruleset moves it on.
    if (momentOf(ruleset.updated_at) !== momentOf(entry.updatedAt)) {
      changed.add(
        `${rulesetName(entry.id, ruleset)} changed after a repository administrator verified it.`,
      );
      continue;
    }
    if (rule.type !== "creation" && ruleset.current_user_can_bypass !== "never") continue;
    held.add(rule.type);
  }
  const problems = [...unreadable, ...changed];
  if (!held.has("creation")) {
    problems.push(
      `No verified ruleset stops anyone but the release App creating ${ref} (ADR 0108 §20).`,
    );
  }
  for (const [type, what] of KEPT_COPY_RULES.slice(1)) {
    if (!held.has(type)) {
      problems.push(
        `No verified ruleset that nobody, the release App included, may bypass stops anyone ${what} ${ref} (ADR 0108 §20).`,
      );
    }
  }
  return problems.length === 0 ? [] : [...problems, VERIFY_RULESETS];
}

/** Every file the kept copy holds: the bundle, and each file it authorizes. */
function keptFiles(files: AuthorizedFiles, bundle: HeldFile): Map<string, Uint8Array> {
  return new Map<string, Uint8Array>([
    [AUTHORIZATION_BUNDLE, bundle.bytes],
    [files.manifest.name, files.manifest.bytes],
    ...files.assets.map((file) => [file.name, file.bytes] as const),
  ]);
}

/** The kept copy holds exactly these files, byte for byte. */
export function keptCopyProblems(
  version: string,
  kept: KeptCopy,
  files: AuthorizedFiles,
  bundle: HeldFile,
): string[] {
  const wanted = keptFiles(files, bundle);
  const same =
    kept.files.size === wanted.size &&
    [...wanted].every(([name, bytes]) => {
      const held = kept.files.get(name);
      return held !== undefined && sha256(held) === sha256(bytes);
    });
  return same
    ? []
    : [
        `${authorizationRef(version)} keeps another authorization, or other files, than this run's. It is never changed, and nothing else is published for v${version}: see docs/development/releases.md, "One authorization per version".`,
      ];
}

/** Where the files a release publishes came from. */
export type ReleaseFiles = AuthorizedFiles & { readonly from: "this run" | "kept copy" };

/**
 * The files this run's release carries (§20). Once a version's authorization is kept, they are the
 * kept copy's, whichever run finishes the version: a later run's own release manifest names its own
 * run and its records were written at another time, so neither is ever published. The kept copy is
 * taken only when it describes exactly this run's release: a release manifest of the same
 * composition, the same sealed files byte for byte, and evidence that belongs to this release.
 * Anything else is refused. With nothing kept, or a kept copy of this run's own release manifest,
 * they are this run's own, which the kept copy must then hold. Kept files are written to
 * `directory` under their release names, so that they can be read and attached like this run's.
 */
export async function releaseFiles(
  state: ReleaseState,
  outDirectory: string,
  evidence: EvidencePaths,
  kept: KeptCopy | undefined,
  directory: string,
): Promise<ReleaseFiles> {
  const own = await authorizedFiles(state, outDirectory, evidence);
  const keptManifest = kept?.files.get(RELEASE_MANIFEST);
  if (
    kept === undefined ||
    (keptManifest !== undefined && sha256(keptManifest) === own.manifest.sha256)
  ) {
    return { ...own, from: "this run" };
  }
  const ref = authorizationRef(state.version);
  const refused = (problem: string) =>
    new ReleaseRefusal([
      `${ref} ${problem}. It is never changed, and nothing else is published for ${state.tag}: see docs/development/releases.md, "One authorization per version".`,
    ]);
  if (keptManifest === undefined) throw refused(`holds no ${RELEASE_MANIFEST}`);
  let theirs: ReleaseManifest | undefined;
  try {
    theirs = JSON.parse(Buffer.from(keptManifest).toString("utf8")) as ReleaseManifest;
  } catch {
    theirs = undefined;
  }
  const ours = JSON.parse(Buffer.from(own.manifest.bytes).toString("utf8")) as ReleaseManifest;
  if (
    theirs === undefined ||
    JSON.stringify(compositionOf(theirs)) !== JSON.stringify(compositionOf(ours))
  ) {
    throw refused(
      "keeps another release (its version, commit, classification, files or packages differ)",
    );
  }
  const names = new Set([
    AUTHORIZATION_BUNDLE,
    RELEASE_MANIFEST,
    ...own.assets.map((file) => file.name),
  ]);
  if (kept.files.size !== names.size || [...kept.files.keys()].some((name) => !names.has(name))) {
    throw refused("holds other files than this release carries");
  }
  for (const artifact of state.artifacts) {
    const bytes = kept.files.get(artifact.name) as Uint8Array;
    if (sha256(bytes) !== artifact.sha256) {
      throw refused(`keeps another ${artifact.name} than the one this run sealed`);
    }
  }
  const problems = [
    ...belongsProblems(
      kept.files.get(STAGING_EVIDENCE) as Uint8Array,
      state,
      `The kept ${STAGING_EVIDENCE}`,
      EVIDENCE_FORMAT,
    ),
    ...belongsProblems(
      kept.files.get(PUBLICATION_RECORD) as Uint8Array,
      state,
      `The kept ${PUBLICATION_RECORD}`,
      PUBLICATION_FORMAT,
    ),
    // verify named the release manifest of the run it verified: the kept one.
    ...provenanceProblems(
      kept.files.get(PROVENANCE_RECORD) as Uint8Array,
      { ...state, releaseManifest: { ...state.releaseManifest, sha256: sha256(keptManifest) } },
      `The kept ${PROVENANCE_RECORD}`,
    ),
  ];
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  await mkdir(directory, { recursive: true });
  const write = async (name: string): Promise<HeldFile> => {
    const bytes = kept.files.get(name) as Uint8Array;
    const filePath = path.join(directory, name);
    await writeFile(filePath, bytes);
    return { bytes, name, path: filePath, sha256: sha256(bytes), size: bytes.length };
  };
  const assets: HeldFile[] = [];
  for (const file of own.assets) assets.push(await write(file.name));
  return { assets, from: "kept copy", manifest: await write(RELEASE_MANIFEST) };
}

/** The kept copy's commit: no parent, the files at its root, and the same commit for the same files. */
async function keptCopyCommit(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<string> {
  const scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-release-authorization-"));
  try {
    const env = {
      ...RELEASE_AUTHOR,
      GIT_AUTHOR_DATE: "1970-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "1970-01-01T00:00:00Z",
      GIT_INDEX_FILE: path.join(scratch, "index"),
    };
    const names = [...files.keys()].sort();
    for (const [index, name] of names.entries()) {
      const file = path.join(scratch, `file-${index}`);
      await writeFile(file, files.get(name) as Uint8Array);
      const blob = await git(environment, ["hash-object", "-w", "--no-filters", file]);
      await git(environment, ["update-index", "--add", "--cacheinfo", `100644,${blob},${name}`], {
        env,
      });
    }
    const tree = await git(environment, ["write-tree"], { env });
    const message = [
      `Release authorization of ${state.tag}`,
      "",
      `The release authorization of ${state.tag} and every file it authorizes, kept where only the`,
      "release App creates it and nobody updates or deletes it (ADR 0108 §20).",
      "",
    ].join("\n");
    return await git(environment, ["commit-tree", tree, "-m", message], { env });
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}

/**
 * `finalize`'s first step (§20): before it changes anything, the authorization and every file it
 * authorizes go where Write cannot delete them. Refused unless the rules protect that ref. A copy
 * that is already there must be this one.
 */
export async function keepAuthorization(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  files: AuthorizedFiles,
  bundle: HeldFile,
  actors: Actors,
): Promise<"created" | "found"> {
  if (environment.token === undefined)
    throw new ReleaseRefusal(["Keeping the release authorization needs a credential."]);
  const problems = [
    ...(await actorProblems(environment, actors)),
    ...authorizationProblems(environment.repository, bundle.bytes, files),
    ...(await keptCopyRuleProblems(environment, state.version)),
  ];
  if (problems.length > 0) throw new ReleaseRefusal([...problems, "Nothing was kept or changed."]);
  const kept = await readKeptCopy(environment, state.version);
  if (kept !== undefined) {
    const differs = keptCopyProblems(state.version, kept, files, bundle);
    if (differs.length > 0) throw new ReleaseRefusal(differs);
    return "found";
  }
  const commit = await keptCopyCommit(environment, state, keptFiles(files, bundle));
  return ensureRef(
    environment,
    authorizationRef(state.version),
    commit,
    undefined,
    "the kept copy",
  );
}

/**
 * Whether GitHub's attestation store holds an authorization of the version for any of these subjects.
 * `record`, `push-evidence` and `abandon` ask it holding the release App's token, whose grant names
 * Contents only (#181), so the store is read with the job's own token when the workflow gives it
 * (`storeToken`, #198). That token sees its own repository, so GitHub's 404 is its "none".
 *
 * Without it, the store is read without a credential. GitHub's 404 is then its "none", but also its
 * answer for a repository it does not show: so when any subject read none, the repository is asked
 * again after the last listing, before the answer is used, and must still be public. Asking once per
 * call rather than once per 404 keeps a step within the 60 requests an hour GitHub allows without a
 * credential. A full page is more than one page can show: counted as one, never as none. Anything
 * unreadable refuses.
 */
async function storeAuthorizes(
  environment: ReleaseEnvironment,
  version: string,
  digests: Iterable<string>,
): Promise<boolean> {
  const signedIn = environment.storeToken !== undefined;
  const reader: ReleaseEnvironment = signedIn
    ? { ...environment, token: environment.storeToken }
    : environment;
  let none = false;
  for (const digest of new Set(digests)) {
    const listed = await storeListing(reader, digest, { anonymous: !signedIn });
    if (listed === undefined) {
      none = true;
      continue;
    }
    if (listed.length >= STORE_PAGE) return true;
    if (listed.some((entry) => isRecord(entry) && claimOf(entry.bundle, version) !== undefined)) {
      return true;
    }
  }
  if (none && !signedIn) await requirePublic(environment);
  return false;
}

/**
 * The SHA-256 of one of the version's packages as npm serves it, read anonymously and checked
 * against npm's integrity: what GitHub's attestation store is looked up by (ADR 0118). `authorize`
 * signs only once `verify` found all nine packages public with the sealed bytes, every authorization
 * names those tarballs as subjects, and npm never changes them, so one package finds any
 * authorization of the version. None when no package of the version is on npm: then `authorize`
 * never ran for it. A package that cannot be read, or whose bytes are not the ones npm's integrity
 * names, refuses: a subject that could not be read never counts as no authorization.
 */
export async function npmSubject(
  environment: ReleaseEnvironment,
  registry: RegistryFacts,
  version: string,
): Promise<{ readonly name: string; readonly sha256: string } | undefined> {
  const entry = PUBLIC_PACKAGES.find((candidate) =>
    (registry.versions[candidate.name] ?? []).includes(version),
  );
  if (entry === undefined) return undefined;
  const where = `${entry.name}@${version}`;
  const unchecked = `so whether v${version} has a release authorization cannot be checked`;
  const url = registry.tarballs[entry.name]?.[version];
  if (url === undefined || !isUnderRegistry(url, environment.registry)) {
    throw new ReleaseRefusal([`npm names no tarball of ${where} on its registry, ${unchecked}.`]);
  }
  let bytes: Buffer;
  try {
    const response = await environment.fetch(url, {
      headers: { Accept: "application/octet-stream" },
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("not downloaded");
    }
    bytes = Buffer.from(await response.arrayBuffer());
  } catch {
    throw new ReleaseRefusal([`${where} could not be downloaded from npm, ${unchecked}.`]);
  }
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (integrity !== registry.integrity[entry.name]?.[version]) {
    throw new ReleaseRefusal([
      `${where} as npm serves it is not the package npm's integrity names, ${unchecked}.`,
    ]);
  }
  return { name: entry.name, sha256: sha256(bytes) };
}

/**
 * Where an authorization of the version is held (ADR 0108 §20, ADR 0118): the copy kept beyond
 * Write's reach, a bundle on `main`, a bundle on any release of the tag, draft or published, or
 * GitHub's attestation store. The store is looked up by a package of the version as npm serves it
 * (`npmSubject`), never by a release listing alone, since a writer can delete a draft (§17). A
 * draft's files are looked up as well, but finding nothing there proves nothing. Each place that
 * holds one is named. None means each place was read and held none: anything that cannot be read
 * refuses.
 */
export async function heldAuthorizations(
  environment: ReleaseEnvironment,
  version: string,
  releases: readonly ReleaseObject[],
  evidence: {
    readonly registry: RegistryFacts;
    readonly readMain: (file: string) => Promise<Uint8Array | undefined>;
  },
): Promise<string[]> {
  const tag = `v${version}`;
  const named = releases.filter((release) => release.tag_name === tag);
  const held = new Set<string>();
  const ref = authorizationRef(version);
  if ((await remoteRefs(environment, [ref])).has(ref)) held.add(`${ref} keeps one.`);
  const onMain = recordedAuthorizationPath(version);
  if ((await evidence.readMain(onMain)) !== undefined) held.add(`main holds ${onMain}.`);
  for (const release of named) {
    if (release.assets.some((asset) => asset.name === AUTHORIZATION_BUNDLE)) {
      held.add(
        `The ${release.draft ? "draft" : "published"} release of ${tag} carries ${AUTHORIZATION_BUNDLE}.`,
      );
    }
  }
  const subject = await npmSubject(environment, evidence.registry, version);
  if (subject !== undefined && (await storeAuthorizes(environment, version, [subject.sha256]))) {
    held.add(
      `GitHub's attestation store holds one for ${subject.name}@${version} as npm serves it.`,
    );
  }
  const digests = new Set<string>();
  for (const draft of named.filter((release) => release.draft)) {
    for (const asset of draft.assets) digests.add(await assetSha256(environment, asset));
  }
  if (await storeAuthorizes(environment, version, digests)) {
    held.add(`GitHub's attestation store holds one for a file on the draft release of ${tag}.`);
  }
  return [...held];
}

/**
 * Every `abandoned` or `withdrawn` record of a version that has a release authorization: such a
 * version is never abandoned or withdrawn (ADR 0108 §20), and `plan`, `record` and `abandon` each
 * refuse the record, not only `abandon` (ADR 0118). A version released before the move to GitHub,
 * and `except`, are left out. Evidence that cannot be read refuses the record.
 */
export async function authorizedRecordProblems(
  environment: ReleaseEnvironment,
  records: readonly UnfinishedRelease[],
  releases: readonly ReleaseObject[],
  evidence: {
    readonly earlier: readonly string[];
    readonly except?: string;
    readonly registry: RegistryFacts;
    readonly readMain: (file: string) => Promise<Uint8Array | undefined>;
  },
): Promise<string[]> {
  const problems: string[] = [];
  for (const { resolution, version } of records) {
    if (resolution === "unavailable") continue;
    if (evidence.earlier.includes(version) || version === evidence.except) continue;
    const where = `${UNFINISHED_RELEASES_FILE} records ${version} as ${resolution}`;
    let held: string[];
    try {
      held = await heldAuthorizations(environment, version, releases, evidence);
    } catch (error) {
      if (!(error instanceof ReleaseRefusal)) throw error;
      problems.push(
        `${where}, but whether v${version} has a release authorization could not be checked, so the record resolves nothing:`,
        ...error.problems,
      );
      continue;
    }
    if (held.length > 0) {
      problems.push(
        `${where}, but v${version} has a release authorization, so it is never abandoned or withdrawn. Record it "unavailable" instead (ADR 0108 §20, ADR 0118):`,
        ...held,
      );
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// finalize: irreversible, and only after everything is verified
// ---------------------------------------------------------------------------------------------

/**
 * Whether npm's tags are where `promote` leaves them (§7, option A): a release's `latest`, or a
 * pre-release's `next`, names the version or a newer release, and the other tag does not name it. A
 * pre-release never holds `latest`.
 */
export function tagsProblem(
  name: string,
  tags: Readonly<Record<string, string>>,
  version: string,
  prerelease: boolean,
): string | undefined {
  if (tagsSettled(tags, version, prerelease)) return undefined;
  const moved = finalTag(prerelease);
  const other = finalTag(!prerelease);
  if (tags[other] === version) {
    return `${name}'s ${other} tag names the ${prerelease ? "pre-release" : "release"} ${version}; only ${moved} may.`;
  }
  return `${name}'s ${moved} tag is ${tags[moved] ?? "unset"}, not a release at or above ${version}.`;
}

/** What is wrong with the published packages against the train that was proven, or nothing. */
export async function publishedProblems(
  environment: ReleaseEnvironment,
  state: Pick<ReleaseState, "version" | "prerelease">,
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
    const tags = tagsProblem(
      entry.name,
      registry.distTags[entry.name] ?? {},
      state.version,
      state.prerelease,
    );
    if (tags !== undefined) problems.push(tags);
  }
  return problems;
}

/** GitHub's latest release moves forward only, never to a pre-release (§19). */
export function makeLatest(
  version: string,
  prerelease: boolean,
  currentLatestTag: string | undefined,
): "true" | "false" {
  if (prerelease) return "false";
  const current = currentLatestTag?.startsWith("v")
    ? parseVersion(currentLatestTag.slice(1))
    : undefined;
  if (current === undefined) return "true";
  return compareVersions(parseVersion(version) as ParsedVersion, current) > 0 ? "true" : "false";
}

export interface ReleaseReport {
  readonly version: string;
  readonly tag: string;
  readonly commit: string;
  readonly prerelease: boolean;
  readonly releaseUrl: string;
  readonly packages: readonly { name: string; version: string; integrity: string }[];
  readonly assets: readonly string[];
  readonly status: "released";
}

/**
 * A record is evidence of how the packages were first published or promoted. A rerun's record says
 * "already published" at another time: it is not the same bytes and must not be required to be. The
 * first record on the release is kept, once it is checked to belong to this release; only if there
 * is none is this run's attached.
 */
export interface FinalizeOptions {
  readonly actors: Actors;
  /** The staging evidence `publish` handed on: the one the release authorization covers. */
  readonly stagingEvidence: string;
  readonly publicationRecord: string;
  readonly provenanceRecord: string;
  /** The release authorization's bundle, which `authorize` verified and handed on (§19). */
  readonly authorization: string;
  /** Checked against the manifest's classification, and kept in the run's report, never attached:
   * it is written after the release authorization is signed, which covers every asset. */
  readonly promotionRecord: string;
  readonly expectedManifestSha256?: string | undefined;
  /** How long to wait for GitHub to report the release published and immutable. */
  readonly settle?:
    | {
        readonly attempts: number;
        readonly intervalMs: number;
        readonly sleep?: (ms: number) => Promise<void>;
      }
    | undefined;
}

export async function finalizeRelease(
  environment: ReleaseEnvironment,
  state: ReleaseState,
  outDirectory: string,
  options: FinalizeOptions,
): Promise<ReleaseReport> {
  if (environment.token === undefined)
    throw new ReleaseRefusal(["Finalizing a release needs a credential."]);
  const problems = [
    ...(await actorProblems(environment, options.actors)),
    ...(await artifactProblems(state, outDirectory, options.expectedManifestSha256)),
    ...(await spentProblems(environment, state.version)),
  ];
  if (problems.length > 0) throw new ReleaseRefusal(problems);

  // 0. The release authorization, and first the copy of it beyond Write's reach, which this job
  //    kept before anything moved (§20). Only the files it authorizes are published: the kept
  //    copy's, when an earlier run of the version was authorized.
  //    This run's own files are checked first, whichever are published.
  const kept = await readKeptCopy(environment, state.version);
  const authorized = await releaseFiles(
    state,
    outDirectory,
    {
      provenanceRecord: options.provenanceRecord,
      publicationRecord: options.publicationRecord,
      stagingEvidence: options.stagingEvidence,
    },
    kept,
    path.join(outDirectory, "kept-authorization"),
  );
  const bundle = await heldFile(AUTHORIZATION_BUNDLE, options.authorization);
  if (kept === undefined) {
    throw new ReleaseRefusal([
      `${state.tag}'s release authorization is not kept on ${authorizationRef(state.version)}: keep it first (ADR 0108 §20).`,
    ]);
  }
  const authorizationIssues = [
    ...keptCopyProblems(state.version, kept, authorized, bundle),
    ...authorizationProblems(environment.repository, bundle.bytes, authorized),
  ];
  if (authorizationIssues.length > 0) throw new ReleaseRefusal(authorizationIssues);

  const trainDirectory = path.join(outDirectory, state.trainDirectory);
  const manifest = JSON.parse(
    await readFile(path.join(trainDirectory, PACKAGE_TRAIN_MANIFEST), "utf8"),
  ) as PackageTrainManifest;

  // 1. Every package is on the registry, byte for byte the proven artifact, and `latest` and `next`
  //    are where this release leaves them. The promotion record must agree on the classification.
  const packageProblems = await publishedProblems(environment, state, manifest);
  if (packageProblems.length > 0) throw new ReleaseRefusal(packageProblems);
  const promotion = await readFile(options.promotionRecord).catch(() => undefined);
  if (promotion === undefined) throw new ReleaseRefusal([`${PROMOTION_RECORD} is missing.`]);
  const promotionProblems = belongsProblems(
    promotion,
    state,
    `This run's ${PROMOTION_RECORD}`,
    PROMOTION_FORMAT,
  );
  if (
    promotionProblems.length === 0 &&
    (JSON.parse(promotion.toString("utf8")) as { prerelease?: unknown }).prerelease !==
      state.prerelease
  ) {
    promotionProblems.push(
      `${PROMOTION_RECORD} classifies the release differently from its manifest.`,
    );
  }
  if (promotionProblems.length > 0) throw new ReleaseRefusal(promotionProblems);

  // 2. The branch and the tag, made by `record`, are exactly the release commit. Neither is moved.
  const refs = await remoteRefs(environment, [
    `refs/heads/${state.branch}`,
    `refs/tags/${state.tag}`,
  ]);
  for (const ref of [`refs/heads/${state.branch}`, `refs/tags/${state.tag}`]) {
    const at = refs.get(ref);
    if (at !== state.commit) {
      throw new ReleaseRefusal([
        at === undefined
          ? `${ref} does not exist: the release was never recorded. Run the release again.`
          : `${ref} is at ${at.slice(0, 8)}, not the release commit ${state.commit.slice(0, 8)}. It is never moved.`,
      ]);
    }
  }

  // 3. The release carries exactly the files the authorization covers, and its bundle (§19, §20).
  const { draft, published } = await theDraft(environment, state);
  const release = published ?? draft;
  if (release === undefined)
    throw new ReleaseRefusal([`There is no release prepared for ${state.tag}.`]);
  const files: LocalFile[] = [authorized.manifest, ...authorized.assets, bundle];
  const ready = await ensureAssets(environment, release.id, files);
  const expected = new Map(files.map((file) => [file.name, file.sha256]));

  // 4. Publish it, moving GitHub's latest release forward only.
  if (ready.draft) {
    const latest = await api<{ tag_name?: string }>(environment, "GET", "/releases/latest", {
      accept404: true,
    });
    await api<ReleaseObject>(environment, "PATCH", `/releases/${release.id}`, {
      json: draftEdit(state, {
        draft: false,
        make_latest: makeLatest(state.version, state.prerelease, latest?.tag_name),
        prerelease: state.prerelease,
      }),
    });
  }

  // 5. Read it back as anyone would, until GitHub reports it published and immutable.
  const settle = options.settle ?? { attempts: 12, intervalMs: 5_000 };
  const sleep = settle.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let verdict: string[] = [];
  let seen: ReleaseObject | undefined;
  for (let attempt = 1; attempt <= settle.attempts; attempt += 1) {
    seen = await api<ReleaseObject>(
      environment,
      "GET",
      `/releases/tags/${encodeURIComponent(state.tag)}`,
      { accept404: true, anonymous: true },
    ).catch(() => undefined);
    verdict = [];
    if (seen === undefined || seen.draft) verdict.push(`Release ${state.tag} is not published.`);
    else {
      if (seen.immutable !== true) verdict.push(`Release ${state.tag} is not immutable.`);
      if (seen.prerelease !== state.prerelease)
        verdict.push(`Release ${state.tag}'s pre-release flag is not its manifest's.`);
      for (const [name, digest] of expected) {
        const assets = seen.assets.filter((asset) => asset.name === name);
        if (assets.length !== 1 || assets[0]?.digest !== `sha256:${digest}`) {
          verdict.push(`${name} on the published release is missing or not the verified file.`);
        }
      }
    }
    if (verdict.length === 0 || attempt === settle.attempts) break;
    await sleep(settle.intervalMs);
  }
  if (verdict.length > 0) throw new ReleaseRefusal(verdict);
  return {
    assets: [...expected.keys()],
    commit: state.commit,
    packages: manifest.packages.map((entry) => ({
      integrity: entry.integrity,
      name: entry.name,
      version: entry.version,
    })),
    prerelease: state.prerelease,
    releaseUrl:
      seen?.html_url ??
      `${environment.serverUrl}/${environment.repository}/releases/tag/${state.tag}`,
    status: "released",
    tag: state.tag,
    version: state.version,
  };
}

// ---------------------------------------------------------------------------------------------
// abandon: removes the draft of a version the maintainer resolved (§20)
// ---------------------------------------------------------------------------------------------

const ABANDON_DRY_RUN =
  "Abandon deletes the version's draft release, and a dry run changes nothing: run Abandon without Dry run.";

export interface AbandonResult {
  readonly version: string;
  readonly resolution: Resolution;
  readonly deleted: number;
  /** Submissions an earlier run staged, as its evidence names them: each must be rejected on npm. */
  readonly stagedSubmissions: readonly { name: string; stageId: string }[];
}

/**
 * Step 5 of the attended recovery (ADR 0108 §20). Refused unless `main`'s record lists the version,
 * every record agrees with npm, and the release is not finished. Then it deletes the version's
 * drafts and names the submissions an earlier run staged. The tag, the branch and every package
 * stay: the version is spent. Deleting the draft resolves nothing by itself; the record does.
 *
 * A dry run changes nothing, and abandoning deletes, so a dry run is refused before anything is
 * read (#183).
 */
export async function abandonRelease(
  environment: ReleaseEnvironment,
  version: string,
  actors: Actors,
  options: { readonly dryRun?: boolean } = {},
): Promise<AbandonResult> {
  if (options.dryRun === true) throw new ReleaseRefusal([ABANDON_DRY_RUN]);
  if (environment.token === undefined)
    throw new ReleaseRefusal(["Abandoning a release needs a credential."]);
  const problems = await actorProblems(environment, actors);
  if (parseVersion(version) === undefined) problems.push(`"${version}" is not a release version.`);
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  const tag = `v${version}`;
  const mainCommit = await fetchMain(environment);
  const unfinished = unfinishedReleasesFromFile(
    await mainFile(environment, mainCommit, UNFINISHED_RELEASES_FILE),
  );
  problems.push(...unfinished.problems);
  const record = unfinished.records.find((entry) => entry.version === version);
  if (record === undefined) {
    problems.push(
      `${version} is not recorded in ${UNFINISHED_RELEASES_FILE} on main. Record it there first, through a reviewed pull request: "abandoned" when none of its packages is public, "withdrawn" once each public one is deprecated, or "unavailable" with its authorization bundle when it was authorized (ADR 0108 §20).`,
    );
  }
  const releases = await listReleases(environment);
  const refs = await remoteRefs(environment, ["refs/tags/v*", "refs/heads/release/v*"]);
  const registry = await readRegistry(environment);
  const earlier = earlierReleasesFromFile(
    await mainFile(environment, mainCommit, EARLIER_RELEASES_FILE),
  ).versions;
  const recorded = new Set(unfinished.records.map((entry) => entry.version));
  const states = releaseStates({
    branches: [...refs.keys()]
      .filter((ref) => ref.startsWith("refs/heads/release/v"))
      .map((ref) => ref.slice("refs/heads/release/v".length)),
    earlier,
    // Only the record's problems are read here, never which versions are unresolved: abandoning one
    // version does not wait for any other. A recorded version's published release is checked, since
    // no version is both finished and recorded.
    finishing: await finishingFacts(environment, releases, refs, {
      check: (version) => recorded.has(version) && !earlier.includes(version),
      mainCommit,
    }),
    records: unfinished.records,
    registry,
    releases,
    tags: [...refs.keys()]
      .filter((ref) => ref.startsWith("refs/tags/v"))
      .map((ref) => ref.slice("refs/tags/v".length)),
  });
  // Every record must agree with npm, not only this one: a record that does not is fixed first. An
  // `unavailable` one must also verify with the pinned verifier.
  problems.push(...states.problems);
  problems.push(
    ...(await unavailableProblems(environment, unfinished.records, registry, (file) =>
      mainFileBytes(environment, mainCommit, file),
    )),
  );
  const forTag = releasesForTag(releases, tag);
  if (forTag.published !== undefined) {
    problems.push(`${tag} is published; a published release is never abandoned or withdrawn.`);
  }
  // A version whose release authorization was signed is never abandoned or withdrawn (§20), this one
  // or any other recorded so (ADR 0118). One recorded `unavailable` keeps it: only its leftover
  // draft is deleted.
  const readMain = (file: string) => mainFileBytes(environment, mainCommit, file);
  problems.push(
    ...(await authorizedRecordProblems(environment, unfinished.records, releases, {
      earlier,
      except: version,
      readMain,
      registry,
    })),
  );
  const held =
    record?.resolution === "unavailable"
      ? []
      : await heldAuthorizations(environment, version, releases, { readMain, registry });
  if (held.length > 0) {
    problems.push(
      `${tag} has a release authorization, so it is never abandoned or withdrawn: finish it by re-running the failed jobs of the run that authorized it, or record it "unavailable" (see docs/development/releases.md, "An authorized release that is gone").`,
      ...held,
    );
  }
  if (problems.length > 0) throw new ReleaseRefusal(problems);
  const stagedSubmissions: { name: string; stageId: string }[] = [];
  // An unavailable version's packages are the authorized ones: nothing on npm is named to reject.
  for (const draft of record?.resolution === "unavailable" ? [] : forTag.drafts) {
    const evidence = draft.assets.find((asset) => asset.name === STAGING_EVIDENCE);
    if (evidence === undefined) continue;
    try {
      const parsed = JSON.parse(
        Buffer.from(await assetBytes(environment, evidence.id)).toString("utf8"),
      ) as { packages?: { name?: unknown; state?: unknown; stageId?: unknown }[] };
      for (const entry of parsed.packages ?? []) {
        if (entry.state === "staged" && typeof entry.stageId === "string") {
          stagedSubmissions.push({ name: String(entry.name), stageId: entry.stageId });
        }
      }
    } catch {
      // Unreadable evidence names nothing; the maintainer lists the submissions on npm instead.
    }
  }
  for (const draft of forTag.drafts) await api(environment, "DELETE", `/releases/${draft.id}`);
  return {
    deleted: forTag.drafts.length,
    resolution: (record as UnfinishedRelease).resolution,
    stagedSubmissions,
    version,
  };
}

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

function flagEnabled(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return ["true", "1", "yes"].includes(value.trim().toLowerCase());
}

const variable = (name: string) => process.env[name]?.trim() || undefined;

/** GitHub as a step reaches it: the repository, its hosts, and the step's token. */
function gitHubFromProcess(): GitHubEnvironment | undefined {
  const repository = variable("GITHUB_REPOSITORY");
  const serverUrl = variable("GITHUB_SERVER_URL")?.replace(/\/$/u, "");
  const apiUrl =
    variable("GITHUB_API_URL")?.replace(/\/$/u, "") ??
    (serverUrl === "https://github.com" ? "https://api.github.com" : undefined);
  const uploadsUrl =
    variable("RELEASE_UPLOADS_URL")?.replace(/\/$/u, "") ??
    (apiUrl === "https://api.github.com" ? "https://uploads.github.com" : undefined);
  if (
    repository === undefined ||
    serverUrl === undefined ||
    apiUrl === undefined ||
    uploadsUrl === undefined
  ) {
    return undefined;
  }
  return {
    apiUrl,
    // Fixed: no variable adds a download origin.
    downloadOrigins: GITHUB_DOWNLOAD_ORIGINS,
    fetch,
    repository,
    serverUrl,
    token: variable("RELEASE_TOKEN"),
    uploadsUrl,
  };
}

export function environmentFromProcess(): ReleaseEnvironment {
  const github = gitHubFromProcess();
  const registry = variable("EKKLESIA_PACKAGES_REGISTRY");
  if (github === undefined || registry === undefined) {
    throw new ReleaseRefusal([
      "GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_API_URL (or github.com), and EKKLESIA_PACKAGES_REGISTRY must be set.",
    ]);
  }
  const authorizationRulesets = variable("RELEASE_AUTHORIZATION_RULESETS");
  const storeToken = variable("RELEASE_STORE_TOKEN");
  return {
    ...github,
    ...(authorizationRulesets === undefined ? {} : { authorizationRulesets }),
    ...(storeToken === undefined ? {} : { storeToken }),
    registry: registry.endsWith("/") ? registry : `${registry}/`,
    workdir: process.cwd(),
  };
}

function actorsFromProcess(): Actors {
  return {
    actor: variable("RELEASE_ACTOR") ?? "",
    triggeringActor: variable("RELEASE_TRIGGERING_ACTOR") ?? "",
  };
}

function appIdFromProcess(): number | undefined {
  const value = variable("RELEASE_APP_ID");
  return value !== undefined && /^[1-9][0-9]*$/u.test(value) ? Number(value) : undefined;
}

/** The run and attempt that sign, as GitHub sets them for every step. */
function signingRunFromProcess(): SigningRun {
  const id = variable("GITHUB_RUN_ID") ?? "";
  const attempt = variable("GITHUB_RUN_ATTEMPT") ?? "";
  if (!/^[1-9][0-9]{0,19}$/u.test(id) || !/^[1-9][0-9]{0,19}$/u.test(attempt)) {
    throw new ReleaseRefusal([
      "GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT must name the run that signs.",
    ]);
  }
  return { attempt, id };
}

function settleFromProcess(): FinalizeOptions["settle"] {
  const attempts = variable("RELEASE_SETTLE_ATTEMPTS");
  const interval = variable("RELEASE_SETTLE_INTERVAL_MS");
  if (attempts === undefined && interval === undefined) return undefined;
  return {
    attempts: Math.max(1, Number(attempts ?? "12") || 12),
    intervalMs: Math.max(0, Number(interval ?? "5000") || 0),
  };
}

const STAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

/**
 * The run summary's account of the release's packages on npm, for the maintainer who approves them
 * (ADR 0108 §9): the release commit and the `main` commit it was made from, and for each package its
 * version, its state and stage ID as this run's staging evidence records them, and its SHASUM
 * (SHA-1, which npm's Staged Packages page shows) and integrity (SHA-512), computed from the sealed
 * tarball itself. Only the run writes its summary, so nobody with Write can change what it says.
 * A SHASUM that matches identifies the submission; `scripts/inspect-staged.ts` compares every byte.
 */
export function stagedPackagesSummary(
  state: ReleaseState,
  manifest: PackageTrainManifest,
  tarballs: ReadonlyMap<string, Uint8Array>,
  evidence: Uint8Array,
): string[] {
  let recorded = new Map<string, { state?: unknown; stageId?: unknown }>();
  try {
    const parsed = JSON.parse(Buffer.from(evidence).toString("utf8")) as { packages?: unknown };
    if (Array.isArray(parsed.packages)) {
      recorded = new Map(
        parsed.packages
          .filter(
            (entry): entry is { name: string; state?: unknown; stageId?: unknown } =>
              typeof entry === "object" && entry !== null && typeof entry.name === "string",
          )
          .map((entry) => [entry.name, entry]),
      );
    }
  } catch {
    // The evidence was checked before it was kept; a table without its states still helps.
  }
  const rows = manifest.packages.map((entry) => {
    const bytes = tarballs.get(entry.file);
    const shasum = bytes === undefined ? "missing" : createHash("sha1").update(bytes).digest("hex");
    const kept = recorded.get(entry.name);
    const where =
      kept?.state === "staged" || kept?.state === "published" ? kept.state : "not staged";
    const stageId =
      typeof kept?.stageId === "string" && STAGE_ID.test(kept.stageId)
        ? `\`${kept.stageId}\``
        : "none";
    return `| \`${entry.name}\` | ${entry.version} | ${where} | ${stageId} | \`${shasum}\` | \`${entry.integrity}\` |`;
  });
  return [
    `Packages of ${state.tag}, built from the release commit \`${state.commit}\` (\`main\` at \`${state.parent}\` plus the version edit). Approve on npm only a submission whose package, version, stage ID and SHASUM are listed here; \`scripts/inspect-staged.ts\` compares every byte:`,
    "",
    "| Package | Version | On npm | Stage ID | SHASUM (SHA-1) | Integrity (SHA-512) |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ];
}

/**
 * Lines for the run's summary, which only the run writes: what the maintainer checks the draft's
 * files against before inspecting staged packages (`scripts/inspect-staged.ts`, ADR 0108 §9).
 */
async function writeSummary(lines: readonly string[]): Promise<void> {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file !== undefined && file !== "") await appendFile(file, `${lines.join("\n")}\n`);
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

const USAGE =
  "usage: node scripts/release.ts <actors|plan|commit|module-ranges|seal|record|evidence pull --out <file> (RUN_KEPT_EVIDENCE, EARLIER_EVIDENCE_SHA256)|evidence push --file <file>|artifacts [--staging-evidence <file>] [--publication-record <file>] [--provenance-record <file>] [--authorization <file> (AUTHORIZED_MANIFEST_SHA256)]|authorization find <evidence> --bundle <file> --predicate <file> --subjects <file> --files <dir>|authorization keep <evidence> --authorization <file>|finalize <evidence> --authorization <file> --promotion-record <file>|abandon|rulesets (a repository administrator's token)> where <evidence> is --staging-evidence <file> --publication-record <file> --provenance-record <file> (other inputs come from the environment)";

/**
 * `release.ts rulesets`: a repository administrator's step, never the workflow's. It needs only
 * GitHub and the administrator's token, and only the record goes to stdout, to be set as the
 * `release` environment's variable (§20, issue #179). It also checks the rulesets of the release
 * tags and branches (§4), which the workflow cannot fully read, and prints nothing to set unless
 * those hold too.
 */
async function printVerifiedRulesets(): Promise<void> {
  const github = gitHubFromProcess();
  if (github === undefined) {
    throw new ReleaseRefusal([
      "GITHUB_REPOSITORY and GITHUB_SERVER_URL (with GITHUB_API_URL and RELEASE_UPLOADS_URL, unless it is github.com) must be set.",
    ]);
  }
  if (github.token === undefined) {
    throw new ReleaseRefusal([
      "RELEASE_TOKEN must be a repository administrator's token: only that is shown who may bypass a ruleset.",
    ]);
  }
  const appId = appIdFromProcess();
  const refProblems = await releaseRefRulesetProblems(github, appId);
  const { problems, record } = await verifyAuthorizationRulesets(github, appId);
  const all = [...new Set([...refProblems, ...problems])];
  if (all.length > 0) throw new ReleaseRefusal([...all, "Nothing to set was printed."]);
  process.stderr.write(
    "Every v* tag, release/v* branch and release-authorization/v* branch is created only by the release App and never moved or deleted, as ADR 0108 §4 and §20 need.\n",
  );
  for (const entry of record) {
    process.stderr.write(
      `Ruleset ${entry.id} stops ${entry.holds.join(", ")} of ${authorizationRef("*")} as ADR 0108 §20 needs (last changed ${entry.updatedAt}).\n`,
    );
  }
  process.stderr.write(
    `Set the release environment's variable ${VERIFIED_RULESETS_SETTING} to the line below.\n`,
  );
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

async function main(argv: readonly string[]): Promise<void> {
  const command = argv[0];
  if (command === "rulesets") {
    await printVerifiedRulesets();
    return;
  }
  const environment = environmentFromProcess();
  const out = path.resolve(environment.workdir, OUTPUT_DIRECTORY);
  const flag = (name: string) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  const required = (name: string) => {
    const value = flag(name);
    if (value === undefined || value === "")
      throw new ReleaseRefusal([`${name} is required.`, USAGE]);
    return path.resolve(environment.workdir, value);
  };
  switch (command) {
    case "plan": {
      await ignoreOutputDirectory(environment);
      const actors = actorsFromProcess();
      const input: PlanInput = {
        ...actors,
        appId: appIdFromProcess(),
        dryRun: flagEnabled(process.env.RELEASE_DRY_RUN, false),
        notes: process.env.RELEASE_NOTES ?? "",
        prerelease: flagEnabled(process.env.RELEASE_PRERELEASE, true),
        ref: process.env.GITHUB_REF ?? "",
        runId: process.env.GITHUB_RUN_ID ?? "local",
        sha: process.env.GITHUB_SHA ?? (await git(environment, ["rev-parse", "HEAD"])),
        sourceCommit: process.env.RELEASE_SOURCE_COMMIT ?? "",
        title: process.env.RELEASE_TITLE ?? "",
        version: process.env.RELEASE_VERSION ?? "",
      };
      const plan = await planRelease(environment, input);
      await mkdir(out, { recursive: true });
      await writeFile(path.join(out, PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`);
      process.stdout.write(
        `Release ${plan.tag}: ${plan.mode}${plan.dryRun ? " (dry run)" : ""} from ${plan.base.slice(0, 12)}, ${plan.prerelease ? "a pre-release" : "a release"}; notes: ${plan.notes.source}.\nCI passed: ${plan.ciDescription ?? "not shown (a dry run on another branch)"}.\n`,
      );
      for (const warning of plan.warnings) process.stdout.write(`warning: ${warning}\n`);
      await writeSummary([
        plan.dryRun
          ? `Source commit of ${plan.tag}: \`${plan.base}\`. To release what this dry run checked, enter it as Source commit; the release refuses any other.`
          : `Source commit of ${plan.tag}: \`${plan.base}\`, as entered.`,
      ]);
      await writeOutputs({ mode: plan.dryRun ? "dry-run" : "release", version: plan.version });
      break;
    }
    case "commit": {
      const plan = JSON.parse(await readFile(path.join(out, PLAN_FILE), "utf8")) as ReleasePlan;
      if (plan.planFormat !== PLAN_FORMAT) {
        throw new ReleaseRefusal([`${PLAN_FILE} is not a plan this tool understands.`]);
      }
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
      const state = await sealRelease(environment, plan, commit, out, train);
      process.stdout.write(
        `Sealed ${state.tag} (${state.prerelease ? "pre-release" : "release"}): ${state.artifacts.length} artifacts, train manifest ${state.manifestSha256}, release manifest ${state.releaseManifest.sha256}.\n`,
      );
      await writeOutputs({
        base: state.parent,
        commit: state.commit,
        manifest_sha256: state.manifestSha256,
        prerelease: String(state.prerelease),
        release_manifest_sha256: state.releaseManifest.sha256,
      });
      await writeSummary([
        `Release manifest of ${state.tag} (${RELEASE_MANIFEST}): SHA-256 \`${state.releaseManifest.sha256}\``,
        `Release commit of ${state.tag}: \`${state.commit}\`, \`main\` at \`${state.parent}\` plus the version edit`,
      ]);
      break;
    }
    case "record": {
      const state = await readState(out);
      const result = await recordRelease(environment, state, out, {
        actors: actorsFromProcess(),
        appId: appIdFromProcess(),
        expectedManifestSha256: variable("RELEASE_MANIFEST_SHA256"),
        sourceCommit: process.env.RELEASE_SOURCE_COMMIT ?? "",
      });
      process.stdout.write(
        result.published
          ? `${state.tag} is already published; finalize verifies it.\n`
          : `Recorded ${state.tag}: draft release #${result.draftId} holds ${state.artifacts.length + 1} verified files; ${state.branch} ${result.branch}, tag ${state.tag} ${result.tag}, both at ${state.commit.slice(0, 12)}.\n`,
      );
      break;
    }
    case "evidence": {
      const state = await readState(out);
      if (argv[1] === "pull") {
        const target = required("--out");
        // The copy an earlier attempt of this run kept, if any; else the maintainer's input, from
        // the earlier run's summary, which is empty when nothing was staged.
        const keptPath = process.env.RUN_KEPT_EVIDENCE;
        const kept =
          keptPath === undefined || keptPath === ""
            ? undefined
            : await readFile(keptPath).catch(() => undefined);
        if (kept !== undefined) {
          const caughtUp = await catchUpEvidence(environment, state, kept);
          if (caughtUp !== "current") {
            process.stdout.write(
              `${STAGING_EVIDENCE} on ${state.tag}'s draft was not the copy this run kept earlier, so it was ${caughtUp === "attached" ? "attached" : "replaced"} with that copy (SHA-256 ${sha256(kept)}).\n`,
            );
          }
        }
        const trusted = trustedEvidenceSha256(kept, process.env.EARLIER_EVIDENCE_SHA256);
        const data = await pullEvidence(environment, state, trusted);
        if (data !== undefined) await writeFile(target, data);
        const source = (await readKeptCopy(environment, state.version))
          ? `the authorized evidence ${authorizationRef(state.version)} keeps`
          : `the draft at ${kept === undefined ? "the earlier run's, as given" : "the copy this run kept earlier"}`;
        process.stdout.write(
          data === undefined
            ? `No staging evidence is kept for ${state.tag} yet.\n`
            : `Staging evidence for ${state.tag} restored from ${source}.\n`,
        );
        if (data !== undefined) {
          await writeSummary([
            `Resumed from the staging evidence of ${state.tag} in ${source}: SHA-256 \`${sha256(data)}\``,
          ]);
        }
        await writeOutputs({
          present: String(data !== undefined),
          sha256: data === undefined ? "" : sha256(data),
        });
      } else if (argv[1] === "push") {
        const data = await readFile(required("--file"));
        const outcome = await pushEvidence(environment, state, data);
        process.stdout.write(
          `Staging evidence for ${state.tag}: ${outcome}, SHA-256 ${sha256(data)}.\n`,
        );
        const trainDirectory = path.join(out, state.trainDirectory);
        const manifest = JSON.parse(
          await readFile(path.join(trainDirectory, PACKAGE_TRAIN_MANIFEST), "utf8"),
        ) as PackageTrainManifest;
        const tarballs = new Map<string, Uint8Array>();
        for (const entry of manifest.packages) {
          const bytes = await readFile(path.join(trainDirectory, entry.file)).catch(
            () => undefined,
          );
          if (bytes !== undefined) tarballs.set(entry.file, bytes);
        }
        await writeSummary([
          `Staging evidence of ${state.tag} kept in the draft (${STAGING_EVIDENCE}): SHA-256 \`${sha256(data)}\``,
          "",
          ...stagedPackagesSummary(state, manifest, tarballs, data),
        ]);
      } else {
        throw new ReleaseRefusal([USAGE]);
      }
      break;
    }
    case "artifacts": {
      // Read-only and with no credential: every job checks what it received before using it.
      const state = await readState(out);
      const files: HandedOnFile[] = [];
      for (const [option, kind, digest] of [
        ["--staging-evidence", "staging-evidence", "STAGING_EVIDENCE_SHA256"],
        ["--publication-record", "publication-record", "PUBLICATION_RECORD_SHA256"],
        ["--provenance-record", "provenance-record", "PROVENANCE_RECORD_SHA256"],
        ["--authorization", "authorization", "AUTHORIZATION_SHA256"],
      ] as const) {
        if (flag(option) !== undefined) {
          files.push({
            kind,
            manifestSha256:
              kind === "authorization" ? variable("AUTHORIZED_MANIFEST_SHA256") : undefined,
            path: required(option),
            sha256: variable(digest),
          });
        }
      }
      const problems = await handedOnProblems(
        state,
        out,
        variable("RELEASE_MANIFEST_SHA256"),
        files,
      );
      if (problems.length > 0) throw new ReleaseRefusal(problems);
      process.stdout.write(
        `What ${state.tag}'s earlier jobs handed on is what they reported: the sealed release${files.map((file) => `, ${path.basename(file.path)}`).join("")}.\n`,
      );
      break;
    }
    case "authorization": {
      const state = await readState(out);
      // A version main's record resolves is never authorized or kept again (§20).
      const spent = await spentProblems(environment, state.version);
      if (spent.length > 0) throw new ReleaseRefusal(spent);
      // The files the release carries: the kept copy's once an earlier run was authorized (§20).
      const kept = await readKeptCopy(environment, state.version);
      const files = await releaseFiles(
        state,
        out,
        {
          provenanceRecord: required("--provenance-record"),
          publicationRecord: required("--publication-record"),
          stagingEvidence: required("--staging-evidence"),
        },
        kept,
        path.join(out, "kept-authorization"),
      );
      if (argv[1] === "find") {
        // authorize, with its own read token: one authorization per version (§20).
        const decision = authorizationDecision(
          state,
          files,
          await earlierAuthorizations(environment, state, kept),
        );
        if (decision.kind === "reuse") {
          const target = required("--bundle");
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, decision.from.bundle);
          process.stdout.write(
            `${state.tag} is already authorized for exactly this release (found in the ${decision.from.where}): that authorization is handed on, and nothing new is signed.\n`,
          );
          await writeSummary([
            `Release authorization of ${state.tag}: the one already signed, from the ${decision.from.where}, for release manifest SHA-256 \`${files.manifest.sha256}\``,
          ]);
        } else {
          const statement = releaseAuthorizationStatement(
            environment,
            state,
            files,
            signingRunFromProcess(),
          );
          await writeFile(
            required("--predicate"),
            `${JSON.stringify(statement.predicate, null, 2)}\n`,
          );
          await writeFile(required("--subjects"), subjectChecksums(statement));
          process.stdout.write(
            `${state.tag} has no release authorization yet: its statement covers the release manifest and ${files.assets.length} other files.\n`,
          );
        }
        // Every file the release will carry, by its release name, for the verifier to check them all.
        const target = required("--files");
        await mkdir(target, { recursive: true });
        for (const file of [files.manifest, ...files.assets]) {
          await writeFile(path.join(target, file.name), file.bytes);
        }
        if (files.from === "kept copy") {
          process.stdout.write(
            `${state.tag} was authorized in an earlier run: this run publishes the release manifest and files ${authorizationRef(state.version)} keeps, not its own.\n`,
          );
        }
        await writeOutputs({
          found: String(decision.kind === "reuse"),
          manifest_sha256: files.manifest.sha256,
        });
      } else if (argv[1] === "keep") {
        const bundle = await heldFile(AUTHORIZATION_BUNDLE, required("--authorization"));
        const outcome = await keepAuthorization(
          environment,
          state,
          files,
          bundle,
          actorsFromProcess(),
        );
        const ref = authorizationRef(state.version);
        process.stdout.write(
          `Release authorization of ${state.tag} kept on ${ref} with the ${files.assets.length + 1} files it authorizes: ${outcome}.\n`,
        );
        await writeSummary([
          `Release authorization of ${state.tag} kept beyond Write's reach on \`${ref}\`: SHA-256 \`${bundle.sha256}\``,
        ]);
      } else {
        throw new ReleaseRefusal([USAGE]);
      }
      break;
    }
    case "finalize": {
      const state = await readState(out);
      const report = await finalizeRelease(environment, state, out, {
        actors: actorsFromProcess(),
        authorization: required("--authorization"),
        expectedManifestSha256: variable("RELEASE_MANIFEST_SHA256"),
        promotionRecord: required("--promotion-record"),
        provenanceRecord: required("--provenance-record"),
        publicationRecord: required("--publication-record"),
        settle: settleFromProcess(),
        stagingEvidence: required("--staging-evidence"),
      });
      await writeFile(
        path.join(out, "release-report.json"),
        `${JSON.stringify(report, null, 2)}\n`,
      );
      process.stdout.write(
        [
          `Released ${report.tag} at ${report.commit}${report.prerelease ? " (pre-release)" : ""}: published and immutable.`,
          `Release: ${report.releaseUrl}`,
          ...report.packages.map((entry) => `  ${entry.name}@${entry.version}  ${entry.integrity}`),
          "",
        ].join("\n"),
      );
      break;
    }
    case "abandon": {
      // Anything but a plain "no" is a dry run here: abandoning deletes, so a value this cannot
      // read never lets it through.
      const dryRun = !["", "false", "0", "no"].includes(
        (process.env.RELEASE_DRY_RUN ?? "").trim().toLowerCase(),
      );
      const result = await abandonRelease(
        environment,
        (process.env.RELEASE_VERSION ?? "").trim(),
        actorsFromProcess(),
        { dryRun },
      );
      process.stdout.write(
        [
          `v${result.version} is ${result.resolution} (${UNFINISHED_RELEASES_FILE}): ${result.deleted} draft release${result.deleted === 1 ? "" : "s"} deleted. Its tag, branch and packages stay, and the version is spent: release the next one.`,
          ...(result.stagedSubmissions.length === 0
            ? []
            : [
                "Its evidence names these staged submissions. Each must be rejected on npm (ADR 0108 §20, step 2):",
                ...result.stagedSubmissions.map((entry) => `  ${entry.name}  ${entry.stageId}`),
              ]),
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
        await readListedFile(environment, FIRST_PARTY_MODULES_FILE),
      );
      const recordText = await readListedFile(environment, FIRST_PARTY_MODULE_RELEASES_FILE);
      const records =
        recordText === ""
          ? { problems: [], records: [], unreleased: [] }
          : moduleReleaseRecordsFromFile(recordText);
      if (records.problems.length > 0) throw new ReleaseRefusal(records.problems);
      const testedText = await readListedFile(environment, RELEASED_MODULES_FILE);
      const version = (process.env.RELEASE_VERSION ?? "").trim();
      // The pinned verifier and Sigstore's trust state, in a private directory of this run's own,
      // fetched only if a module has a GitHub release to verify.
      const verification = await mkdtemp(
        path.join(process.env.RUNNER_TEMP || tmpdir(), "ekklesia-module-verification-"),
      );
      const verdict = await firstPartyModuleRangeVerdict(environment, version, modules, contracts, {
        records: records.records,
        tested: testedText === "" ? [] : parseReleasedModules(testedText),
        unreleased: records.unreleased,
        verify: pinnedModuleVerifier({ directory: verification }),
      }).finally(() => rm(verification, { force: true, recursive: true }));
      for (const line of verdict.basis) process.stdout.write(`${line}\n`);
      if (verdict.problems.length > 0) throw new ReleaseRefusal(verdict.problems);
      const listed = modules.length === 0 ? "none listed" : modules.join(", ");
      process.stdout.write(`Every first-party module admits ${version} (${listed}).\n`);
      break;
    }
    case "actors": {
      // Every job that holds a credential starts here, before it uses one (ADR 0108 §2).
      const problems = await actorProblems(environment, actorsFromProcess());
      if (problems.length > 0) throw new ReleaseRefusal(problems);
      process.stdout.write(
        "The actor and the user who triggered this attempt are listed maintainers.\n",
      );
      break;
    }
    case "version-check": {
      const problems = await versionedTreeProblems(environment.workdir, flag("--version") ?? "");
      if (problems.length > 0) throw new ReleaseRefusal(problems);
      break;
    }
    default:
      throw new ReleaseRefusal([USAGE]);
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

export {
  applyVersionBump,
  FIRST_PARTY_MODULES_FILE,
  firstPartyModuleRangeVerdict,
  firstPartyModulesFromFile,
  type ModuleRangeContracts,
  repositoryRoot,
};
