import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import {
  artifactDigests,
  PACKAGE_TRAIN_FORMAT,
  PACKAGE_TRAIN_MANIFEST,
  type PackageTrainManifest,
  releaseDirectoryProblems,
  type TrainPackage,
} from "./package-release.ts";

/**
 * Takes one package release train (ADR 0053) to npm through staged publishing (ADR 0108 §5 to §9):
 * exactly the `.tgz` files `pnpm packages:release` produced, as `ekklesia-package-train.json`
 * records them, and nothing else. It never builds, packs, or edits a package, never publishes one
 * directly, and never unpublishes, deletes or overwrites anything. Each phase is its own command,
 * run by the release workflow's job that may do it:
 *
 *   node scripts/publish-package-train.ts <phase> --release <release directory> \
 *     --registry <npm registry URL> --version <train version> \
 *     [--revision <full commit id>] [--manifest-sha256 <hex>] [phase options]
 *
 * - `stage` (publish job): stages every package that is neither published with the sealed bytes nor
 *   staged by an earlier run of this release, with `npm stage publish <file.tgz>` under the staging
 *   dist-tag and with provenance, in dependency order. It writes the staging evidence (each stage
 *   ID) after every package, so an interrupted run loses none. A package is staged again only when
 *   the maintainer names it in `--restage`, after rejecting its submission.
 * - `await` (publish job): waits, up to a limit, for the maintainer's approval of each staged
 *   version. Every package is judged on its own, because a batch approval may be partial.
 * - `verify` (verify job): read-only. Every package must be published with the sealed bytes and the
 *   expected metadata, and readable anonymously. Writes the publication record.
 * - `promote` (finalize job): checks the bytes again, then moves the release's one final tag forward
 *   only: `latest` for a full release, `next` for a pre-release, which never holds `latest`
 *   (ADR 0108 §7, option A). The first publication also deprecates npm's staging placeholders,
 *   which keep `latest` until the first full release.
 * - `status`: read-only; whether any package of the train is public, for abandoning a release.
 *
 * Authentication is `--auth token`, the first publication's one-day stage-only token read from
 * `NPM_STAGE_TOKEN` and given to npm by reference, never by value; or `--auth oidc`, trusted
 * publishing, where npm exchanges the job's own ID token. npm runs with an empty temporary
 * configuration, `--ignore-scripts`, and only the GitHub Actions variables provenance and trusted
 * publishing need.
 */

const execFileAsync = promisify(execFile);

export const STAGE_TOKEN_VARIABLE = "NPM_STAGE_TOKEN";
export const DEFAULT_STAGING_TAG = "ekklesia-staging";
/** npm's tag for the newest full release (ADR 0108 §7). */
export const RELEASE_TAG = "latest";
/** npm's tag for the newest pre-release. A pre-release never holds `latest` (ADR 0108 §7, option A). */
export const PRERELEASE_TAG = "next";
/** The version npm's registry creates when a package's first version is staged (ADR 0108 §7). It
 * holds `latest` until the first full release. */
export const PLACEHOLDER_VERSION = "0.0.0-stage";
export const PLACEHOLDER_DEPRECATION =
  "placeholder created by npm staged publishing, not a release; install an exact version, or @next for the newest pre-release";
export const STAGING_EVIDENCE_FORMAT = 1;
export const PUBLICATION_RECORD_FORMAT = 2;
export const PROMOTION_RECORD_FORMAT = 1;
const DEPENDENCY_FIELDS = Object.freeze([
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
] as const);

export type PublicationErrorCode =
  | "INVALID_OPTIONS"
  | "INVALID_RELEASE"
  | "INVALID_EVIDENCE"
  | "BURNED_VERSION"
  | "STAGE_CONFLICT"
  | "REGISTRY_UNAVAILABLE"
  | "PUBLISH_FAILED"
  | "VERIFICATION_FAILED"
  | "TAGS_NOT_CONVERGED";

export class PublicationError extends Error {
  readonly code: PublicationErrorCode;
  readonly problems: readonly string[];

  constructor(code: PublicationErrorCode, message: string, problems: readonly string[] = []) {
    super(message);
    this.name = "PublicationError";
    this.code = code;
    this.problems = problems;
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------------------------
// The local train
// ---------------------------------------------------------------------------------------------

/** The `package/package.json` inside an npm tarball, read without unpacking anything to disk. */
export function tarballPackageJson(tarball: Uint8Array): Record<string, unknown> {
  const data = gunzipSync(tarball);
  for (let offset = 0; offset + 512 <= data.length; ) {
    const header = data.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, length: number) =>
      header
        .subarray(start, start + length)
        .toString("utf8")
        .replace(/\0.*$/su, "");
    const name = field(0, 100);
    const prefix = header.subarray(257, 262).toString("latin1") === "ustar" ? field(345, 155) : "";
    const size = Number.parseInt(field(124, 12).trim() || "0", 8);
    const type = field(156, 1);
    const fullName = prefix ? `${prefix}/${name}` : name;
    if ((type === "0" || type === "") && fullName === "package/package.json") {
      const body = data.subarray(offset + 512, offset + 512 + size);
      return JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("The tarball holds no package/package.json.");
}

export interface LocalPackage {
  readonly entry: TrainPackage;
  /** The artifact's absolute path: the exact file validated against the release manifest. */
  readonly path: string;
  readonly data: Buffer;
  readonly packageJson: Readonly<Record<string, unknown>>;
}

export interface LocalTrain {
  readonly manifest: PackageTrainManifest;
  /** SHA-256 of `ekklesia-package-train.json`'s exact bytes. */
  readonly manifestSha256: string;
  readonly packages: readonly LocalPackage[];
}

/**
 * Reads and validates a release directory completely, or throws `INVALID_RELEASE` with every
 * problem: nothing may be published from a train that is not whole and unchanged.
 */
export async function loadReleaseTrain(
  releaseDirectory: string,
  expected: { readonly version: string; readonly revision?: string },
): Promise<LocalTrain> {
  // Resolved once, here: every artifact path from now on is absolute, so the file npm is handed
  // is the file validated below, whatever directory npm itself runs in.
  const directory = path.resolve(releaseDirectory);
  const files = new Map<string, Buffer>();
  for (const file of await readdir(directory)) {
    files.set(file, await readFile(path.join(directory, file)));
  }
  const manifestBytes = files.get(PACKAGE_TRAIN_MANIFEST);
  if (manifestBytes === undefined) {
    throw new PublicationError("INVALID_RELEASE", `The release has no ${PACKAGE_TRAIN_MANIFEST}.`);
  }
  let manifest: PackageTrainManifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8")) as PackageTrainManifest;
  } catch {
    throw new PublicationError("INVALID_RELEASE", `${PACKAGE_TRAIN_MANIFEST} is not JSON.`);
  }
  const problems = trainProblems(manifest, files, expected);
  if (problems.length > 0) {
    throw new PublicationError("INVALID_RELEASE", "The release train failed validation.", problems);
  }
  return {
    manifest,
    manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"),
    packages: manifest.packages.map((entry) => {
      const data = files.get(entry.file) as Buffer;
      return {
        data,
        entry,
        packageJson: tarballPackageJson(data),
        path: path.join(directory, entry.file),
      };
    }),
  };
}

/** Every reason a release directory's contents may not be published, or nothing. */
export function trainProblems(
  manifest: PackageTrainManifest,
  files: ReadonlyMap<string, Uint8Array>,
  expected: { readonly version: string; readonly revision?: string },
): string[] {
  if (
    !isRecord(manifest) ||
    manifest.packageTrain !== PACKAGE_TRAIN_FORMAT ||
    !Array.isArray(manifest.packages) ||
    !isRecord(manifest.source)
  ) {
    return ["The release manifest is not a package train manifest."];
  }
  const problems = releaseDirectoryProblems(manifest, files);
  if (manifest.source.modified !== false) {
    problems.push("The release was built from a modified source tree; it is never published.");
  }
  if (manifest.version !== expected.version) {
    problems.push(
      `The release is version ${String(manifest.version)}, not the requested ${expected.version}.`,
    );
  }
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/u.test(String(manifest.source.revision))) {
    problems.push("The release names no full source revision.");
  }
  if (expected.revision !== undefined && manifest.source.revision !== expected.revision) {
    problems.push(
      `The release was built from ${String(manifest.source.revision)}, not the expected ${expected.revision}.`,
    );
  }
  const sums = files.get("SHA256SUMS");
  const expectedSums = [...manifest.packages]
    .sort((left, right) => (left.file < right.file ? -1 : 1))
    .map((entry) => `${entry.sha256}  ${entry.file}\n`)
    .join("");
  if (sums === undefined || Buffer.from(sums).toString("utf8") !== expectedSums) {
    problems.push("SHA256SUMS does not match the release manifest.");
  }
  for (const entry of manifest.packages) {
    const data = files.get(entry.file);
    if (data === undefined) continue;
    try {
      const packageJson = tarballPackageJson(data);
      if (packageJson.name !== entry.name || packageJson.version !== entry.version) {
        problems.push(
          `${entry.file} holds ${String(packageJson.name)}@${String(packageJson.version)}, not ${entry.name}@${entry.version}.`,
        );
      }
    } catch {
      problems.push(`${entry.file} is not a readable npm package tarball.`);
    }
  }
  return problems;
}

/**
 * The order packages are published in: every package after the train packages it depends on (in
 * `dependencies`, `peerDependencies`, or `optionalDependencies`), and otherwise by name, so the order
 * never depends on how a directory happens to list its files.
 */
export function publicationOrder<
  Package extends {
    readonly entry: { readonly name: string };
    readonly packageJson: Readonly<Record<string, unknown>>;
  },
>(packages: readonly Package[]): Package[] {
  const byName = new Map(packages.map((entry) => [entry.entry.name, entry]));
  const dependsOn = new Map<string, Set<string>>();
  for (const entry of packages) {
    const names = new Set<string>();
    for (const field of DEPENDENCY_FIELDS) {
      const dependencies = entry.packageJson[field];
      if (!isRecord(dependencies)) continue;
      for (const name of Object.keys(dependencies)) {
        if (byName.has(name) && name !== entry.entry.name) names.add(name);
      }
    }
    dependsOn.set(entry.entry.name, names);
  }
  const order: Package[] = [];
  const done = new Set<string>();
  while (order.length < packages.length) {
    const ready = [...byName.keys()]
      .filter((name) => !done.has(name))
      .filter((name) =>
        [...(dependsOn.get(name) ?? [])].every((dependency) => done.has(dependency)),
      )
      .sort();
    const next = ready[0];
    if (next === undefined) {
      throw new PublicationError(
        "INVALID_RELEASE",
        "The release's packages depend on each other in a cycle.",
      );
    }
    done.add(next);
    order.push(byName.get(next) as Package);
  }
  return order;
}

// ---------------------------------------------------------------------------------------------
// Comparing a registry copy with the release
// ---------------------------------------------------------------------------------------------

/** `bin` as npm publishes it: a string becomes `{ <package name without scope>: path }`, and paths
 * lose a leading `./`. The tarball keeps the author's form; the registry metadata gets this one. */
export function normalizeBin(bin: unknown, packageName: string): Record<string, string> {
  const entries: [string, string][] =
    typeof bin === "string"
      ? [[packageName.replace(/^@[^/]+\//u, ""), bin]]
      : isRecord(bin)
        ? Object.entries(bin).map(([name, target]) => [name, String(target)])
        : [];
  return Object.fromEntries(
    entries
      .map(([name, target]): [string, string] => [name, target.replace(/^(?:\.\/)+/u, "")])
      .sort(([left], [right]) => (left < right ? -1 : 1)),
  );
}

function sortedRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]),
  );
}

/** Whether `url` is the registry itself or below it: same origin, same path prefix. */
export function isUnderRegistry(url: string, registry: string): boolean {
  try {
    const target = new URL(url);
    const base = new URL(registry);
    return target.origin === base.origin && target.pathname.startsWith(base.pathname);
  } catch {
    return false;
  }
}

/**
 * Every way a registry's copy of a package differs from the release artifact, or nothing:
 * the version metadata the registry serves, and the bytes it serves for it.
 */
export function registryCopyProblems(
  local: Pick<LocalPackage, "entry" | "packageJson" | "data">,
  version: Readonly<Record<string, unknown>>,
  downloaded: Uint8Array,
  registry: string,
): string[] {
  const problems: string[] = [];
  const { entry, packageJson } = local;
  if (version.name !== entry.name || version.version !== entry.version) {
    problems.push(`the registry names ${String(version.name)}@${String(version.version)}`);
  }
  const dist = isRecord(version.dist) ? version.dist : {};
  if (dist.integrity !== entry.integrity) {
    problems.push("the registry reports a different integrity");
  }
  const sha1 = createHash("sha1").update(local.data).digest("hex");
  if (dist.shasum !== undefined && dist.shasum !== sha1) {
    problems.push("the registry reports a different shasum");
  }
  if (typeof dist.tarball !== "string" || !isUnderRegistry(dist.tarball, registry)) {
    problems.push("the registry's tarball URL is not on the configured registry");
  }
  for (const field of DEPENDENCY_FIELDS) {
    if (
      JSON.stringify(sortedRecord(version[field])) !==
      JSON.stringify(sortedRecord(packageJson[field]))
    ) {
      problems.push(`the registry's ${field} differ from the package's`);
    }
  }
  if (
    JSON.stringify(normalizeBin(version.bin, entry.name)) !==
    JSON.stringify(normalizeBin(packageJson.bin, entry.name))
  ) {
    problems.push("the registry's bin differs from the package's");
  }
  const digests = artifactDigests(downloaded);
  if (
    !Buffer.from(downloaded).equals(local.data) ||
    digests.sha256 !== entry.sha256 ||
    digests.integrity !== entry.integrity
  ) {
    problems.push("the registry serves different bytes from the release artifact");
  }
  return problems;
}

/** SemVer 2.0.0 precedence: negative, zero, or positive. Build metadata is ignored. */
export function compareSemver(left: string, right: string): number {
  const parse = (version: string) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(version);
    if (match === null) throw new Error(`Not a semantic version: ${version}`);
    return {
      core: [Number(match[1]), Number(match[2]), Number(match[3])],
      pre: match[4] === undefined ? [] : match[4].split("."),
    };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  if (a.pre.length === 0 || b.pre.length === 0) return Math.sign(b.pre.length - a.pre.length);
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const x = a.pre[index];
    const y = b.pre[index];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const xNumber = /^\d+$/u.test(x);
    const yNumber = /^\d+$/u.test(y);
    if (xNumber && yNumber) return Math.sign(Number(x) - Number(y));
    if (xNumber !== yNumber) return xNumber ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// The registry: read over HTTP, written with npm
// ---------------------------------------------------------------------------------------------

/** The registry URL, validated, with exactly one trailing slash. */
export function normalizeRegistry(registry: string, allowHttp = false): string {
  let url: URL;
  try {
    url = new URL(registry);
  } catch {
    throw new PublicationError("INVALID_OPTIONS", "The registry is not a URL.");
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new PublicationError(
      "INVALID_OPTIONS",
      "The registry URL may hold no credentials, query, or fragment.",
    );
  }
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) {
    throw new PublicationError("INVALID_OPTIONS", "The registry must be reached over HTTPS.");
  }
  url.pathname = url.pathname.endsWith("/") ? url.pathname : `${url.pathname}/`;
  return url.toString();
}

/** The npm configuration a session uses: the scope and registry, and with the stage-only token,
 * the token by reference to its variable, never by value. */
export function npmConfiguration(registry: string, withToken: boolean): string {
  const url = new URL(registry);
  return [
    `registry=${registry}`,
    `@ekklesia:registry=${registry}`,
    ...(withToken ? [`//${url.host}${url.pathname}:_authToken=\${${STAGE_TOKEN_VARIABLE}}`] : []),
    "",
  ].join("\n");
}

/** `@ekklesia/module-sdk` → `<registry>@ekklesia%2fmodule-sdk`, the npm packument path. */
export function packumentUrl(registry: string, name: string): string {
  return `${registry}${name.replace("/", "%2f")}`;
}

export interface RegistryReader {
  /** The package's packument, or `undefined` when the registry has no such package. */
  packument(name: string): Promise<Record<string, unknown> | undefined>;
  /** A tarball's bytes; authenticated only when the URL is on the registry itself. */
  download(url: string, anonymous?: boolean): Promise<Buffer>;
}

export function registryReader(
  registry: string,
  token: string | undefined,
  fetchImplementation: typeof fetch = fetch,
): RegistryReader {
  const headers = (url: string, anonymous: boolean): Record<string, string> =>
    !anonymous && token && isUnderRegistry(url, registry)
      ? { authorization: `Bearer ${token}` }
      : {};
  const get = async (url: string, accept: string, anonymous: boolean) => {
    try {
      return await fetchImplementation(url, {
        headers: { accept, ...headers(url, anonymous) },
        redirect: "error",
      });
    } catch {
      throw new PublicationError("REGISTRY_UNAVAILABLE", "The registry could not be reached.");
    }
  };
  return {
    async download(url, anonymous = false) {
      const response = await get(url, "application/octet-stream", anonymous);
      if (!response.ok) {
        throw new PublicationError(
          "REGISTRY_UNAVAILABLE",
          `The registry answered ${response.status} for a package tarball.`,
        );
      }
      return Buffer.from(await response.arrayBuffer());
    },
    async packument(name) {
      const response = await get(packumentUrl(registry, name), "application/json", false);
      if (response.status === 404) return undefined;
      if (!response.ok) {
        throw new PublicationError(
          "REGISTRY_UNAVAILABLE",
          `The registry answered ${response.status} for ${name}.`,
        );
      }
      return (await response.json()) as Record<string, unknown>;
    },
  };
}

function versionOf(
  packument: Record<string, unknown> | undefined,
  version: string,
): Record<string, unknown> | undefined {
  const versions = packument?.versions;
  const found = isRecord(versions) ? versions[version] : undefined;
  return isRecord(found) ? { ...found } : undefined;
}

function distTagsOf(packument: Record<string, unknown> | undefined): Record<string, string> {
  const tags = packument?.["dist-tags"];
  return isRecord(tags)
    ? Object.fromEntries(Object.entries(tags).map(([tag, version]) => [tag, String(version)]))
    : {};
}

// ---------------------------------------------------------------------------------------------
// npm, with nothing from its surroundings
// ---------------------------------------------------------------------------------------------

export type NpmAuth =
  | { readonly kind: "token"; readonly token: string }
  | { readonly kind: "oidc" };

/**
 * The variables npm may see from the job: those provenance (Sigstore signing with the job's
 * identity) and trusted publishing (the ID token request) read. Nothing else reaches it, so no other
 * credential can.
 */
const PASSED_TO_NPM =
  /^(?:CI|GITHUB_ACTIONS|GITHUB_(?:ACTOR|ACTOR_ID|BASE_REF|EVENT_NAME|HEAD_REF|JOB|REF|REF_NAME|REF_TYPE|REPOSITORY|REPOSITORY_ID|REPOSITORY_OWNER|REPOSITORY_OWNER_ID|RUN_ATTEMPT|RUN_ID|RUN_NUMBER|SERVER_URL|SHA|TRIGGERING_ACTOR|WORKFLOW|WORKFLOW_REF|WORKFLOW_SHA|WORKSPACE)|RUNNER_(?:ARCH|ENVIRONMENT|NAME|OS|TEMP)|ACTIONS_ID_TOKEN_REQUEST_(?:URL|TOKEN))$/u;

export function npmEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] => PASSED_TO_NPM.test(entry[0]) && entry[1] !== undefined,
    ),
  );
}

interface NpmFailure {
  readonly code: string | undefined;
  readonly summary: string;
}

interface NpmSession {
  /** Stages one sealed tarball and returns npm's stage ID. */
  stage(file: string, tag: string, provenance: boolean): Promise<string>;
  addTag(name: string, version: string, tag: string): Promise<void>;
  deprecate(name: string, version: string, message: string): Promise<void>;
  dispose(): Promise<void>;
}

class NpmCommandError extends Error {
  readonly failure: NpmFailure;
  constructor(failure: NpmFailure) {
    super(failure.summary);
    this.failure = failure;
  }
}

/**
 * npm with only a temporary configuration: no user or global npmrc, no project directory, no
 * lifecycle script. `npmCli` is the pinned npm's `bin/npm-cli.js`, run with this Node; without it,
 * `npm` from PATH (only for local use and tests).
 */
async function npmSession(options: {
  readonly registry: string;
  readonly auth: NpmAuth;
  readonly npmCli?: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
}): Promise<NpmSession> {
  const home = await mkdtemp(path.join(tmpdir(), "ekklesia-publish-"));
  const userconfig = path.join(home, "npmrc");
  const globalconfig = path.join(home, "global-npmrc");
  await writeFile(userconfig, npmConfiguration(options.registry, options.auth.kind === "token"), {
    mode: 0o600,
  });
  await writeFile(globalconfig, "", { mode: 0o600 });
  const passed = npmEnvironment(options.environment);
  const environment: Record<string, string> = {
    ...passed,
    HOME: home,
    PATH: options.environment.PATH ?? "",
    npm_config_audit: "false",
    npm_config_cache: path.join(home, "cache"),
    npm_config_fund: "false",
    npm_config_globalconfig: globalconfig,
    npm_config_ignore_scripts: "true",
    npm_config_update_notifier: "false",
    npm_config_userconfig: userconfig,
    ...(options.auth.kind === "token" ? { [STAGE_TOKEN_VARIABLE]: options.auth.token } : {}),
  };
  const secrets = [
    options.auth.kind === "token" ? options.auth.token : undefined,
    passed.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  ].filter((secret): secret is string => secret !== undefined && secret !== "");
  const [command, prefix] =
    options.npmCli === undefined ? ["npm", []] : [process.execPath, [options.npmCli]];
  const run = async (args: readonly string[]): Promise<string> => {
    try {
      const { stdout } = await execFileAsync(command, [...prefix, ...args], {
        cwd: home,
        env: environment,
        maxBuffer: 16 << 20,
      });
      return stdout;
    } catch (error) {
      const stderr = String((error as { stderr?: unknown }).stderr ?? "");
      const code = /^npm error code (E[0-9A-Z]+)/mu.exec(stderr)?.[1];
      let summary = stderr
        .split("\n")
        .filter((line) => /^npm error (?:code|\d{3}|[A-Z])/u.test(line))
        .filter((line) => !line.includes("complete log"))
        .slice(0, 4)
        .join(" / ")
        .replaceAll(home, "<npm home>");
      for (const secret of secrets) summary = summary.replaceAll(secret, "***");
      throw new NpmCommandError({ code, summary });
    }
  };
  return {
    addTag: async (name, version, tag) => {
      await run(["dist-tag", "add", `${name}@${version}`, tag]);
    },
    deprecate: async (name, version, message) => {
      await run(["deprecate", `${name}@${version}`, message]);
    },
    dispose: () => rm(home, { force: true, recursive: true }),
    stage: async (file, tag, provenance) => {
      // npm runs in its own temporary home, so a relative path would name a file there, not the
      // release artifact. Only the artifact's absolute path is ever passed.
      if (!path.isAbsolute(file)) {
        throw new PublicationError(
          "PUBLISH_FAILED",
          `Refusing to stage ${file}: npm is only ever given an artifact's absolute path.`,
        );
      }
      // A file spec runs no lifecycle script and sends the file's own bytes; --ignore-scripts says
      // so explicitly. --access public is what a scoped package needs on a public registry.
      const stdout = await run([
        "stage",
        "publish",
        file,
        "--tag",
        tag,
        "--access",
        "public",
        "--ignore-scripts",
        provenance ? "--provenance" : "--provenance=false",
        "--json",
      ]);
      let output: unknown;
      try {
        output = JSON.parse(stdout);
      } catch {
        output = undefined;
      }
      const stageId = isRecord(output)
        ? Object.values(output)
            .map((entry) => (isRecord(entry) ? entry.stageId : undefined))
            .find((id): id is string => typeof id === "string")
        : undefined;
      if (
        stageId === undefined ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(stageId)
      ) {
        throw new NpmCommandError({ code: undefined, summary: "npm reported no stage ID" });
      }
      return stageId;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The evidence a run keeps
// ---------------------------------------------------------------------------------------------

export type StagedState = "published" | "staged";

export interface StagedPackage {
  readonly name: string;
  readonly version: string;
  /** The sealed tarball's sha512, as npm's `dist.integrity` states it. */
  readonly integrity: string;
  readonly state: StagedState;
  /** Set when this release staged it; kept once the version is published. */
  readonly stageId?: string;
  /** The GitHub Actions run that staged it, kept with the stage ID. The provenance npm makes names
   * that run, and `scripts/verify-provenance.ts` requires it to (ADR 0108 §6). Absent only outside
   * GitHub Actions, where nothing makes provenance. */
  readonly run?: StagingRun;
}

/** A GitHub Actions run, by its numeric ID and attempt, as `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT`
 * state them. */
export interface StagingRun {
  readonly id: string;
  readonly attempt: string;
}

const RUN_NUMBER = /^[1-9]\d{0,19}$/u;

/** The run this process belongs to, or nothing outside GitHub Actions. */
export function stagingRun(
  environment: Readonly<Record<string, string | undefined>>,
): StagingRun | undefined {
  const id = environment.GITHUB_RUN_ID;
  const attempt = environment.GITHUB_RUN_ATTEMPT;
  if (id === undefined && attempt === undefined) return undefined;
  if (!RUN_NUMBER.test(id ?? "") || !RUN_NUMBER.test(attempt ?? "")) {
    throw new PublicationError(
      "INVALID_OPTIONS",
      "GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT must both be run numbers, or both be unset.",
    );
  }
  return { attempt: attempt as string, id: id as string };
}

/** Which packages this release staged, and which are published: kept in the release's draft. */
export interface StagingEvidence {
  readonly stagingEvidence: typeof STAGING_EVIDENCE_FORMAT;
  readonly packageTrain: TrainIdentity;
  readonly registry: string;
  readonly stagingTag: string;
  readonly packages: readonly StagedPackage[];
}

export interface TrainIdentity {
  readonly version: string;
  readonly revision: string;
  readonly manifestSha256: string;
}

function trainIdentity(train: LocalTrain): TrainIdentity {
  return {
    manifestSha256: train.manifestSha256,
    revision: train.manifest.source.revision,
    version: train.manifest.version,
  };
}

export function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Every reason earlier evidence cannot be this release's, or nothing. */
export function evidenceProblems(
  evidence: unknown,
  train: LocalTrain,
  registry: string,
  stagingTag: string,
): string[] {
  if (!isRecord(evidence) || evidence.stagingEvidence !== STAGING_EVIDENCE_FORMAT) {
    return ["The earlier evidence is not staging evidence."];
  }
  const problems: string[] = [];
  const identity = isRecord(evidence.packageTrain) ? evidence.packageTrain : {};
  const expected = trainIdentity(train);
  if (
    identity.version !== expected.version ||
    identity.revision !== expected.revision ||
    identity.manifestSha256 !== expected.manifestSha256
  ) {
    problems.push("The earlier evidence belongs to another release train.");
  }
  if (evidence.registry !== registry) problems.push("The earlier evidence names another registry.");
  if (evidence.stagingTag !== stagingTag) {
    problems.push("The earlier evidence names another staging tag.");
  }
  const byName = new Map(train.packages.map((local) => [local.entry.name, local.entry]));
  const seen = new Set<string>();
  for (const entry of Array.isArray(evidence.packages) ? evidence.packages : []) {
    const name = isRecord(entry) ? String(entry.name) : "";
    const local = byName.get(name);
    if (!isRecord(entry) || local === undefined || seen.has(name)) {
      problems.push(`The earlier evidence names a package that is not in the train once: ${name}.`);
      continue;
    }
    seen.add(name);
    if (entry.version !== local.version || entry.integrity !== local.integrity) {
      problems.push(`The earlier evidence for ${name} is for other bytes or another version.`);
    }
    if (entry.state !== "published" && entry.state !== "staged") {
      problems.push(`The earlier evidence for ${name} has no known state.`);
    }
    if (
      entry.stageId !== undefined &&
      (typeof entry.stageId !== "string" ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(entry.stageId))
    ) {
      problems.push(`The earlier evidence for ${name} has a malformed stage ID.`);
    }
    if (entry.state === "staged" && entry.stageId === undefined) {
      problems.push(`The earlier evidence says ${name} is staged, but not by which stage.`);
    }
    if (
      entry.run !== undefined &&
      (!isRecord(entry.run) ||
        Object.keys(entry.run).sort().join(",") !== "attempt,id" ||
        !RUN_NUMBER.test(String(entry.run.id)) ||
        !RUN_NUMBER.test(String(entry.run.attempt)) ||
        entry.stageId === undefined)
    ) {
      problems.push(`The earlier evidence for ${name} names its staging run wrongly.`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Shared steps
// ---------------------------------------------------------------------------------------------

export interface TrainOptions {
  readonly releaseDirectory: string;
  readonly registry: string;
  readonly version: string;
  readonly revision?: string;
  /** SHA-256 of the release manifest `prepare` proved, which binds the artifact a later job
   * received to that job. */
  readonly manifestSha256?: string;
  /** Only for a disposable test registry. */
  readonly allowHttp?: boolean;
  readonly fetch?: typeof fetch;
  readonly log?: (line: string) => void;
}

async function openTrain(options: TrainOptions): Promise<{
  train: LocalTrain;
  order: LocalPackage[];
  registry: string;
  reader: RegistryReader;
}> {
  const registry = normalizeRegistry(options.registry, options.allowHttp);
  const train = await loadReleaseTrain(options.releaseDirectory, {
    version: options.version,
    ...(options.revision === undefined ? {} : { revision: options.revision }),
  });
  if (options.manifestSha256 !== undefined && options.manifestSha256 !== train.manifestSha256) {
    throw new PublicationError(
      "INVALID_RELEASE",
      "The release manifest is not the one the prepare job proved.",
    );
  }
  // Reads never carry a credential: the registry is public, and what a release relies on must be
  // what anyone can read.
  return {
    order: publicationOrder(train.packages),
    reader: registryReader(registry, undefined, options.fetch),
    registry,
    train,
  };
}

/**
 * The registry's copy of a package version, checked against the sealed artifact: `undefined` when
 * it is not published, the version metadata when it is published with the sealed bytes, and a hard
 * stop when it is published with other bytes, because that version is spent.
 */
async function publishedCopy(
  reader: RegistryReader,
  registry: string,
  local: LocalPackage,
): Promise<{ version: Record<string, unknown>; tarball: string; downloaded: Buffer } | undefined> {
  const { name, version } = local.entry;
  const existing = versionOf(await reader.packument(name), version);
  if (existing === undefined) return undefined;
  const tarball = isRecord(existing.dist) ? String(existing.dist.tarball) : "";
  if (!isUnderRegistry(tarball, registry)) {
    throw new PublicationError(
      "VERIFICATION_FAILED",
      `${name}@${version}'s tarball is not on the configured registry.`,
    );
  }
  const downloaded = await reader.download(tarball, true);
  if (!downloaded.equals(local.data) || existing.dist === undefined) {
    throw new PublicationError(
      "BURNED_VERSION",
      `${name}@${version} is already on the registry with different bytes. It is never deleted or replaced: the version is spent, and the fix ships in the next version.`,
    );
  }
  return { downloaded, tarball, version: existing };
}

async function checkStillSealed(local: LocalPackage): Promise<void> {
  // The file npm reads must still be the validated artifact, byte for byte.
  const current = await readFile(local.path).catch(() => undefined);
  if (current === undefined || !current.equals(local.data)) {
    throw new PublicationError(
      "INVALID_RELEASE",
      `${local.entry.file} is missing or no longer the artifact validated against the release manifest.`,
    );
  }
}

function validTag(tag: string): void {
  if (!/^[a-z][a-z0-9-]*$/u.test(tag) || tag === RELEASE_TAG || tag === PRERELEASE_TAG) {
    throw new PublicationError("INVALID_OPTIONS", `${tag} is not a usable staging dist-tag.`);
  }
}

function validAuth(auth: NpmAuth): void {
  if (auth.kind === "token" && !TOKEN_FORMAT.test(auth.token)) {
    throw new PublicationError(
      "INVALID_OPTIONS",
      `${STAGE_TOKEN_VARIABLE} must hold the stage-only token.`,
    );
  }
}

const TOKEN_FORMAT = /^[\x21-\x7e]{8,}$/u;
const COMMIT = /^[0-9a-f]{40}$/u;

/**
 * Why this run may not stage a package with provenance, if it may not: its commit must be the
 * release's base, since the provenance npm signs names the run's commit (ADR 0108 §6).
 */
export function stagingSourceProblem(
  options: Pick<StageOptions, "base" | "provenance">,
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (options.provenance === false) return undefined;
  if (options.base === undefined) {
    return environment.GITHUB_ACTIONS === "true"
      ? "--base must name the release's base commit: npm's provenance names this run's commit, which must be the base."
      : undefined;
  }
  const commit = environment.GITHUB_SHA;
  if (commit === options.base) return undefined;
  return `This run is at ${commit === undefined || !COMMIT.test(commit) ? "no known commit" : commit.slice(0, 12)}, not the release's base ${options.base.slice(0, 12)}, so npm's provenance would name another commit than verification requires (ADR 0108 §6). Re-run the release's original run, or start a run while main is still at the base.`;
}

// ---------------------------------------------------------------------------------------------
// stage
// ---------------------------------------------------------------------------------------------

export interface StageOptions extends TrainOptions {
  readonly auth: NpmAuth;
  readonly stagingTag?: string;
  /** What an earlier run of this release recorded, if any. */
  readonly evidence?: unknown;
  /** Packages the maintainer rejected, to stage again. */
  readonly restage?: readonly string[];
  /** Always on for a release; off only for a disposable test registry, which has no Sigstore. */
  readonly provenance?: boolean;
  /**
   * The release's base commit. npm's provenance names the commit of the run that staged a package
   * (`GITHUB_SHA`), and `verify` requires that to be the base (ADR 0108 §6), so a run at another
   * commit stages nothing. Required in GitHub Actions whenever provenance is on.
   */
  readonly base?: string;
  readonly npmCli?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly hooks?: {
    /** Called before each package is staged. Tests use it to interrupt a run part way. */
    beforeStage?(name: string, index: number): void | Promise<void>;
    /** Called with the evidence after every change, so a caller can keep it at once. */
    evidence?(evidence: StagingEvidence): void | Promise<void>;
  };
}

export async function stagePackageTrain(options: StageOptions): Promise<StagingEvidence> {
  const log = options.log ?? (() => {});
  const stagingTag = options.stagingTag ?? DEFAULT_STAGING_TAG;
  validTag(stagingTag);
  validAuth(options.auth);
  if (options.provenance === false && options.allowHttp !== true) {
    throw new PublicationError(
      "INVALID_OPTIONS",
      "Provenance can be left out only for a disposable test registry.",
    );
  }
  if (options.base !== undefined && !COMMIT.test(options.base)) {
    throw new PublicationError("INVALID_OPTIONS", "--base must be a full commit ID.");
  }
  const { order, reader, registry, train } = await openTrain(options);
  const earlier = new Map<string, StagedPackage>();
  if (options.evidence !== undefined) {
    const problems = evidenceProblems(options.evidence, train, registry, stagingTag);
    if (problems.length > 0) {
      throw new PublicationError("INVALID_EVIDENCE", "The earlier evidence is refused.", problems);
    }
    for (const entry of (options.evidence as StagingEvidence).packages)
      earlier.set(entry.name, entry);
  }
  const run = stagingRun(options.environment ?? process.env);
  const restage = new Set(options.restage ?? []);
  for (const name of restage) {
    if (!train.packages.some((local) => local.entry.name === name)) {
      throw new PublicationError("INVALID_OPTIONS", `${name} is not a package of this train.`);
    }
    if (earlier.get(name)?.state !== "staged") {
      throw new PublicationError(
        "INVALID_OPTIONS",
        `${name} can be staged again only after an earlier run staged it.`,
      );
    }
  }
  log(
    `Package train ${train.manifest.version} (${train.manifest.source.revision}) validated: ${order
      .map((local) => local.entry.name)
      .join(", ")}`,
  );

  const packages = new Map<string, StagedPackage>();
  const evidence = (): StagingEvidence => ({
    packageTrain: trainIdentity(train),
    packages: order
      .map((local) => packages.get(local.entry.name) ?? earlier.get(local.entry.name))
      .filter((entry): entry is StagedPackage => entry !== undefined),
    registry,
    stagingEvidence: STAGING_EVIDENCE_FORMAT,
    stagingTag,
  });

  const npm = await npmSession({
    auth: options.auth,
    environment: options.environment ?? process.env,
    registry,
    ...(options.npmCli === undefined ? {} : { npmCli: options.npmCli }),
  });
  try {
    for (const [index, local] of order.entries()) {
      const { name, version, integrity } = local.entry;
      const before = earlier.get(name);
      if ((await publishedCopy(reader, registry, local)) !== undefined) {
        packages.set(name, {
          integrity,
          name,
          state: "published",
          version,
          ...(before?.stageId === undefined ? {} : { stageId: before.stageId }),
          ...(before?.stageId === undefined || before.run === undefined ? {} : { run: before.run }),
        });
        log(`${name}@${version}: published with the sealed bytes`);
        await options.hooks?.evidence?.(evidence());
        continue;
      }
      if (before?.state === "staged" && !restage.has(name)) {
        packages.set(name, before);
        log(`${name}@${version}: staged by an earlier run (${before.stageId}), still waiting`);
        continue;
      }
      if (before?.state === "published") {
        throw new PublicationError(
          "VERIFICATION_FAILED",
          `${name}@${version} was recorded as published but the registry no longer has it.`,
        );
      }
      const source = stagingSourceProblem(options, options.environment ?? process.env);
      if (source !== undefined) throw new PublicationError("INVALID_OPTIONS", source);
      await options.hooks?.beforeStage?.(name, index);
      await checkStillSealed(local);
      log(`${name}@${version}: staging ${local.entry.file} (sha256 ${local.entry.sha256})`);
      let stageId: string;
      try {
        stageId = await npm.stage(local.path, stagingTag, options.provenance !== false);
      } catch (error) {
        if (!(error instanceof NpmCommandError)) throw error;
        // Approved meanwhile, perhaps by the maintainer from an earlier submission: what is there
        // now decides.
        if ((await publishedCopy(reader, registry, local)) !== undefined) {
          throw new PublicationError(
            "STAGE_CONFLICT",
            `${name}@${version} became public from a submission this release did not record. Inspect it before running again.`,
          );
        }
        if (error.failure.code === "E409") {
          // Named in restage, the submission npm still holds is this release's own: it was never
          // rejected, so it may still be approved, and nothing is staged beside it.
          throw new PublicationError(
            "STAGE_CONFLICT",
            restage.has(name)
              ? `npm still holds this release's submission of ${name}@${version} (${before?.stageId ?? "no stage ID recorded"}): only a rejected submission is staged again. Reject it on npm first, or run again without ${name} in restage to wait for its approval.`
              : `npm already holds a staged submission of ${name}@${version} that this release did not record. Inspect it (npm stage list), reject it, and run again: a package the evidence does not record as staged is staged without naming it in restage.`,
          );
        }
        throw new PublicationError(
          "PUBLISH_FAILED",
          `Staging ${name}@${version} from ${local.entry.file} failed${error.failure.summary ? `: ${error.failure.summary}` : "."}`,
        );
      }
      packages.set(name, {
        integrity,
        name,
        stageId,
        state: "staged",
        version,
        ...(run === undefined ? {} : { run }),
      });
      log(`${name}@${version}: staged as ${stageId}`);
      await options.hooks?.evidence?.(evidence());
    }
  } finally {
    await npm.dispose();
  }
  return evidence();
}

// ---------------------------------------------------------------------------------------------
// await
// ---------------------------------------------------------------------------------------------

export interface AwaitOptions extends TrainOptions {
  readonly evidence: unknown;
  readonly stagingTag?: string;
  readonly timeoutMs: number;
  readonly intervalMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

export interface AwaitResult {
  /** Every package is published with the sealed bytes. */
  readonly complete: boolean;
  readonly evidence: StagingEvidence;
  readonly waiting: readonly string[];
}

/**
 * Waits for the maintainer's approvals. A version that appears is checked against the sealed bytes
 * at once; a package still waiting at the limit ends the wait without failing, and running the
 * release again resumes it.
 */
export async function awaitPackageTrain(options: AwaitOptions): Promise<AwaitResult> {
  const log = options.log ?? (() => {});
  const stagingTag = options.stagingTag ?? DEFAULT_STAGING_TAG;
  const { order, reader, registry, train } = await openTrain(options);
  const problems = evidenceProblems(options.evidence, train, registry, stagingTag);
  const evidence = options.evidence as StagingEvidence;
  if (problems.length === 0 && evidence.packages.length !== order.length) {
    problems.push("The evidence does not cover every package of the train.");
  }
  if (problems.length > 0) {
    throw new PublicationError("INVALID_EVIDENCE", "The staging evidence is refused.", problems);
  }
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const started = now();
  const states = new Map(evidence.packages.map((entry) => [entry.name, entry]));
  for (;;) {
    for (const local of order) {
      const entry = states.get(local.entry.name) as StagedPackage;
      if (entry.state === "published") continue;
      if ((await publishedCopy(reader, registry, local)) !== undefined) {
        states.set(entry.name, { ...entry, state: "published" });
        log(`${entry.name}@${entry.version}: approved and published with the sealed bytes`);
      }
    }
    const waiting = order
      .map((local) => states.get(local.entry.name) as StagedPackage)
      .filter((entry) => entry.state !== "published")
      .map((entry) => entry.name);
    const result = {
      complete: waiting.length === 0,
      evidence: {
        ...evidence,
        packages: order.map((local) => states.get(local.entry.name) as StagedPackage),
      },
      waiting,
    };
    if (result.complete || now() - started >= options.timeoutMs) return result;
    await sleep(Math.max(1, options.intervalMs ?? 30_000));
  }
}

// ---------------------------------------------------------------------------------------------
// verify
// ---------------------------------------------------------------------------------------------

export interface VerifiedPackage {
  readonly name: string;
  readonly version: string;
  readonly file: string;
  readonly artifact: { readonly sha256: string; readonly integrity: string; readonly size: number };
  readonly registry: {
    readonly tarball: string;
    readonly sha256: string;
    readonly integrity: string;
    readonly publicRead: true;
  };
}

/** Evidence that one train is published as sealed: not a package catalog, and never a secret. */
export interface PublicationRecord {
  readonly publicationRecord: typeof PUBLICATION_RECORD_FORMAT;
  readonly packageTrain: TrainIdentity;
  readonly registry: string;
  readonly verifiedAt: string;
  readonly packages: readonly VerifiedPackage[];
}

/**
 * Read-only, with no credential: every package must be published with the sealed bytes and the
 * expected metadata, and readable by anyone.
 */
export async function verifyPackageTrain(
  options: TrainOptions & { readonly now?: () => Date },
): Promise<PublicationRecord> {
  const log = options.log ?? (() => {});
  const { order, reader, registry, train } = await openTrain(options);
  const packages: VerifiedPackage[] = [];
  const notPublished: string[] = [];
  for (const local of order) {
    const { name, version } = local.entry;
    const copy = await publishedCopy(reader, registry, local);
    if (copy === undefined) {
      notPublished.push(`${name}@${version} is not published`);
      continue;
    }
    const problems = registryCopyProblems(local, copy.version, copy.downloaded, registry);
    if (problems.length > 0) {
      throw new PublicationError(
        "VERIFICATION_FAILED",
        `${name}@${version} does not match the release artifact.`,
        problems,
      );
    }
    log(`${name}@${version}: verified byte for byte, readable anonymously`);
    packages.push({
      artifact: {
        integrity: local.entry.integrity,
        sha256: local.entry.sha256,
        size: local.entry.size,
      },
      file: local.entry.file,
      name,
      registry: { ...artifactDigests(copy.downloaded), publicRead: true, tarball: copy.tarball },
      version,
    });
  }
  if (notPublished.length > 0) {
    throw new PublicationError(
      "VERIFICATION_FAILED",
      "The train is not completely published.",
      notPublished,
    );
  }
  return {
    packageTrain: trainIdentity(train),
    packages,
    publicationRecord: PUBLICATION_RECORD_FORMAT,
    registry,
    verifiedAt: (options.now ?? (() => new Date()))().toISOString(),
  };
}

// ---------------------------------------------------------------------------------------------
// promote
// ---------------------------------------------------------------------------------------------

export type FinalTag = typeof RELEASE_TAG | typeof PRERELEASE_TAG;
export type TagOutcome = "moved" | "already-current" | "kept-newer";
export type PlaceholderOutcome = "deprecated" | "already-deprecated" | "none" | "kept";

export interface PromotedPackage {
  readonly name: string;
  readonly version: string;
  /** The one tag this release moves: `latest` for a full release, `next` for a pre-release. */
  readonly tag: FinalTag;
  readonly outcome: TagOutcome;
  /** What that tag names once the run ends. */
  readonly tagVersion: string | undefined;
  /** What `latest` names once the run ends: for a pre-release, never this version. */
  readonly latestVersion: string | undefined;
  readonly placeholder: PlaceholderOutcome;
}

export interface PromotionRecord {
  readonly promotionRecord: typeof PROMOTION_RECORD_FORMAT;
  readonly packageTrain: TrainIdentity;
  readonly registry: string;
  readonly prerelease: boolean;
  readonly completedAt: string;
  readonly packages: readonly PromotedPackage[];
}

export interface PromoteOptions extends TrainOptions {
  readonly auth: NpmAuth;
  /** From the signed release manifest only (ADR 0108 §19): it decides which tag moves. */
  readonly prerelease: boolean;
  /** The first publication only: deprecation has no trusted-publishing path. */
  readonly deprecatePlaceholders?: boolean;
  readonly npmCli?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => Date;
  /** How long to wait for npm's registry, whose reads can lag its writes, to show the tags where
   * they were put. */
  readonly settle?: {
    readonly attempts: number;
    readonly intervalMs: number;
    readonly sleep?: (ms: number) => Promise<void>;
  };
  readonly hooks?: {
    /** Called before each final tag is moved. */
    beforeTag?(name: string, index: number): void | Promise<void>;
  };
}

const RELEASE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

/** The tag a release moves. Its classification comes only from the signed release manifest. */
export function finalTag(prerelease: boolean): FinalTag {
  return prerelease ? PRERELEASE_TAG : RELEASE_TAG;
}

/** Where a final tag goes for one package: forward only. A placeholder or a missing tag counts as
 * lowest; a tag already on a newer release stays (ADR 0108 §7). */
export function tagDecision(current: string | undefined, version: string): TagOutcome | "move" {
  if (current === version) return "already-current";
  if (
    current !== undefined &&
    RELEASE_VERSION.test(current) &&
    compareSemver(current, version) > 0
  ) {
    return "kept-newer";
  }
  return "move";
}

/** Whether a package's tags are where this release leaves them: its final tag on it or on a newer
 * version, and the other tag never on it. */
export function tagsSettled(
  tags: Readonly<Record<string, string>>,
  version: string,
  prerelease: boolean,
): boolean {
  const moved = tags[finalTag(prerelease)];
  const other = tags[finalTag(!prerelease)];
  return (
    moved !== undefined &&
    RELEASE_VERSION.test(moved) &&
    compareSemver(moved, version) >= 0 &&
    other !== version
  );
}

export async function promotePackageTrain(options: PromoteOptions): Promise<PromotionRecord> {
  const log = options.log ?? (() => {});
  validAuth(options.auth);
  if (options.deprecatePlaceholders === true && options.auth.kind !== "token") {
    throw new PublicationError(
      "INVALID_OPTIONS",
      "Deprecating the placeholders needs the stage-only token: deprecation has no trusted-publishing path.",
    );
  }
  if (!RELEASE_VERSION.test(options.version)) {
    throw new PublicationError("INVALID_OPTIONS", `${options.version} is not a release version.`);
  }
  const tag = finalTag(options.prerelease);
  const { order, reader, registry, train } = await openTrain(options);
  // Nothing moves unless every package is still published with the sealed bytes.
  for (const local of order) {
    if ((await publishedCopy(reader, registry, local)) === undefined) {
      throw new PublicationError(
        "VERIFICATION_FAILED",
        `${local.entry.name}@${local.entry.version} is not published; ${tag} does not move.`,
      );
    }
  }
  const npm = await npmSession({
    auth: options.auth,
    environment: options.environment ?? process.env,
    registry,
    ...(options.npmCli === undefined ? {} : { npmCli: options.npmCli }),
  });
  const outcomes = new Map<string, { outcome: TagOutcome; placeholder: PlaceholderOutcome }>();
  try {
    for (const [index, local] of order.entries()) {
      const { name, version } = local.entry;
      const decision = tagDecision(distTagsOf(await reader.packument(name))[tag], version);
      let outcome: TagOutcome;
      if (decision === "move") {
        await options.hooks?.beforeTag?.(name, index);
        try {
          await npm.addTag(name, version, tag);
        } catch (error) {
          if (!(error instanceof NpmCommandError)) throw error;
          throw new PublicationError(
            "PUBLISH_FAILED",
            `Moving ${tag} to ${name}@${version} failed${error.failure.summary ? `: ${error.failure.summary}` : "."}`,
          );
        }
        outcome = "moved";
      } else {
        outcome = decision;
      }
      log(`${name}: ${tag} ${outcome}`);
      outcomes.set(name, { outcome, placeholder: "none" });
    }
    for (const local of order) {
      const { name } = local.entry;
      const placeholder = versionOf(await reader.packument(name), PLACEHOLDER_VERSION);
      const outcome = outcomes.get(name) as {
        outcome: TagOutcome;
        placeholder: PlaceholderOutcome;
      };
      if (placeholder === undefined) continue;
      if (typeof placeholder.deprecated === "string" && placeholder.deprecated !== "") {
        outcome.placeholder = "already-deprecated";
      } else if (options.deprecatePlaceholders === true) {
        try {
          await npm.deprecate(name, PLACEHOLDER_VERSION, PLACEHOLDER_DEPRECATION);
        } catch (error) {
          if (!(error instanceof NpmCommandError)) throw error;
          throw new PublicationError(
            "PUBLISH_FAILED",
            `Deprecating ${name}@${PLACEHOLDER_VERSION} failed${error.failure.summary ? `: ${error.failure.summary}` : "."}`,
          );
        }
        outcome.placeholder = "deprecated";
        log(`${name}@${PLACEHOLDER_VERSION}: deprecated`);
      } else {
        outcome.placeholder = "kept";
      }
    }
  } finally {
    await npm.dispose();
  }

  // The final tag names this version or a newer release, and the other tag never names it: a
  // pre-release never holds `latest`, and a full release never holds `next`. npm's registry may
  // serve an older document for a while after a write, so a package that has not converged is read
  // again, a few times, before the run fails.
  const settle = options.settle ?? { attempts: 12, intervalMs: 10_000 };
  const sleep =
    settle.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const tagsOf = new Map<string, Record<string, string>>();
  const converged = (name: string, version: string): boolean => {
    const tags = tagsOf.get(name);
    return tags !== undefined && tagsSettled(tags, version, options.prerelease);
  };
  for (let attempt = 1; ; attempt += 1) {
    for (const local of order) {
      const { name, version } = local.entry;
      if (converged(name, version)) continue;
      tagsOf.set(name, distTagsOf(await reader.packument(name)));
    }
    if (order.every((local) => converged(local.entry.name, local.entry.version))) break;
    if (attempt >= Math.max(1, settle.attempts)) {
      throw new PublicationError(
        "TAGS_NOT_CONVERGED",
        `${tag} did not converge.`,
        order
          .filter((local) => !converged(local.entry.name, local.entry.version))
          .map((local) => {
            const tags = tagsOf.get(local.entry.name) ?? {};
            return `${local.entry.name}: ${RELEASE_TAG} is ${tags[RELEASE_TAG] ?? "unset"}, ${PRERELEASE_TAG} is ${tags[PRERELEASE_TAG] ?? "unset"}`;
          }),
      );
    }
    await sleep(settle.intervalMs);
  }
  const packages: PromotedPackage[] = order.map((local) => {
    const { name, version } = local.entry;
    const outcome = outcomes.get(name) as { outcome: TagOutcome; placeholder: PlaceholderOutcome };
    const tags = tagsOf.get(name) ?? {};
    return {
      latestVersion: tags[RELEASE_TAG],
      name,
      tag,
      tagVersion: tags[tag],
      version,
      ...outcome,
    };
  });
  return {
    completedAt: (options.now ?? (() => new Date()))().toISOString(),
    packageTrain: trainIdentity(train),
    packages,
    prerelease: options.prerelease,
    promotionRecord: PROMOTION_RECORD_FORMAT,
    registry,
  };
}

// ---------------------------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------------------------

export interface TrainStatus {
  readonly packageTrain: TrainIdentity;
  /** Whether any version of the train is public: a release can be abandoned only while none is. */
  readonly anyPublic: boolean;
  readonly packages: readonly { readonly name: string; readonly published: boolean }[];
}

export async function packageTrainStatus(options: TrainOptions): Promise<TrainStatus> {
  const { order, reader, train } = await openTrain(options);
  const packages: { name: string; published: boolean }[] = [];
  for (const local of order) {
    const published =
      versionOf(await reader.packument(local.entry.name), local.entry.version) !== undefined;
    packages.push({ name: local.entry.name, published });
  }
  return {
    anyPublic: packages.some((entry) => entry.published),
    packageTrain: trainIdentity(train),
    packages,
  };
}

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

const PHASES = ["stage", "await", "verify", "promote", "status"] as const;
type Phase = (typeof PHASES)[number];

const VALUE_OPTIONS = Object.freeze({
  "--auth": "auth",
  "--base": "base",
  "--classification": "classification",
  "--evidence": "evidence",
  "--evidence-sha256": "evidenceSha256",
  "--interval-seconds": "intervalSeconds",
  "--manifest-sha256": "manifestSha256",
  "--npm-cli": "npmCli",
  "--out": "out",
  "--registry": "registry",
  "--release": "release",
  "--restage": "restage",
  "--revision": "revision",
  "--staging-tag": "stagingTag",
  "--timeout-seconds": "timeoutSeconds",
  "--version": "version",
} as const);
const FLAG_OPTIONS = Object.freeze({
  "--allow-http": "allowHttp",
  "--deprecate-placeholders": "deprecatePlaceholders",
  "--no-provenance": "noProvenance",
} as const);

/** Which options each phase takes; anything else is refused rather than ignored. */
const PHASE_OPTIONS: Readonly<Record<Phase, readonly string[]>> = Object.freeze({
  await: ["evidence", "out", "timeoutSeconds", "intervalSeconds", "stagingTag"],
  promote: ["auth", "classification", "deprecatePlaceholders", "npmCli", "out"],
  stage: [
    "auth",
    "base",
    "evidence",
    "evidenceSha256",
    "restage",
    "npmCli",
    "out",
    "stagingTag",
    "noProvenance",
  ],
  status: ["out"],
  verify: ["out"],
});
const COMMON_OPTIONS = [
  "release",
  "registry",
  "version",
  "revision",
  "manifestSha256",
  "allowHttp",
];

const USAGE = `Usage: node scripts/publish-package-train.ts <${PHASES.join("|")}> --release <directory> --registry <url> --version <version> [--revision <commit>] [--manifest-sha256 <hex>] [phase options]
  stage    --auth token|oidc --out <evidence> [--evidence <earlier evidence> --evidence-sha256 <its SHA-256 from the earlier run's summary>] [--restage <name,...>] [--base <commit>] [--npm-cli <npm-cli.js>]
  await    --evidence <evidence> --out <evidence> [--timeout-seconds <n>] [--interval-seconds <n>]
  verify   --out <publication record>
  promote  --auth token|oidc --classification release|prerelease --out <promotion record> [--deprecate-placeholders] [--npm-cli <npm-cli.js>]
  status   [--out <status>]
With --auth token, the stage-only token is read from ${STAGE_TOKEN_VARIABLE}, never from the command line.`;

type ParsedValues = Partial<Record<(typeof VALUE_OPTIONS)[keyof typeof VALUE_OPTIONS], string>>;
type ParsedFlags = Partial<Record<(typeof FLAG_OPTIONS)[keyof typeof FLAG_OPTIONS], true>>;

/** The packages `--restage` names: comma-separated, as the release workflow's `restage` input is
 * typed, so spaces around a name are ignored and an empty entry names nothing. Each name is then
 * checked against the train and the earlier evidence by `stagePackageTrain`. */
export function restageNames(value: string): string[] {
  return value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

export function parsePublishArguments(argv: readonly string[]): {
  phase: Phase;
  values: ParsedValues;
  flags: ParsedFlags;
} {
  const phase = argv[0] as Phase;
  if (!PHASES.includes(phase)) throw new PublicationError("INVALID_OPTIONS", USAGE);
  const values: ParsedValues = {};
  const flags: ParsedFlags = {};
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";
    if (Object.hasOwn(FLAG_OPTIONS, argument)) {
      flags[FLAG_OPTIONS[argument as keyof typeof FLAG_OPTIONS]] = true;
      continue;
    }
    const key = Object.hasOwn(VALUE_OPTIONS, argument)
      ? VALUE_OPTIONS[argument as keyof typeof VALUE_OPTIONS]
      : undefined;
    const value = argv[index + 1];
    if (key === undefined || value === undefined || value.startsWith("--") || key in values) {
      throw new PublicationError("INVALID_OPTIONS", USAGE);
    }
    values[key] = value;
    index += 1;
  }
  const allowed = new Set([...COMMON_OPTIONS, ...PHASE_OPTIONS[phase]]);
  const given = [...Object.keys(values), ...Object.keys(flags)];
  if (given.some((key) => !allowed.has(key))) throw new PublicationError("INVALID_OPTIONS", USAGE);
  if (!values.release || !values.registry || !values.version) {
    throw new PublicationError("INVALID_OPTIONS", USAGE);
  }
  const needs: Partial<Record<Phase, readonly (keyof ParsedValues)[]>> = {
    await: ["evidence", "out"],
    promote: ["auth", "classification", "out"],
    stage: ["auth", "out"],
    verify: ["out"],
  };
  if ((needs[phase] ?? []).some((key) => values[key] === undefined)) {
    throw new PublicationError("INVALID_OPTIONS", USAGE);
  }
  if (values.auth !== undefined && values.auth !== "token" && values.auth !== "oidc") {
    throw new PublicationError("INVALID_OPTIONS", USAGE);
  }
  if (
    values.classification !== undefined &&
    values.classification !== "release" &&
    values.classification !== "prerelease"
  ) {
    throw new PublicationError("INVALID_OPTIONS", USAGE);
  }
  for (const key of ["timeoutSeconds", "intervalSeconds"] as const) {
    if (values[key] !== undefined && !/^[1-9]\d{0,5}$/u.test(values[key])) {
      throw new PublicationError("INVALID_OPTIONS", USAGE);
    }
  }
  if (flags.noProvenance === true && flags.allowHttp !== true) {
    throw new PublicationError("INVALID_OPTIONS", USAGE);
  }
  // Earlier evidence comes from a draft that anyone with Write can change, so `stage` takes it only
  // with the SHA-256 the earlier run's summary states for it, and that only with the evidence.
  if (
    phase === "stage" &&
    (values.evidence === undefined) !== (values.evidenceSha256 === undefined)
  ) {
    throw new PublicationError("INVALID_OPTIONS", USAGE);
  }
  if (values.evidenceSha256 !== undefined && !/^[0-9a-f]{64}$/u.test(values.evidenceSha256)) {
    throw new PublicationError("INVALID_OPTIONS", USAGE);
  }
  return { flags, phase, values };
}

/** Exit codes: 0 done, 75 still waiting for approval (run again), 3 a spent version, 4 a
 * submission this release did not record, 64 usage, 1 anything else. */
export const EXIT_WAITING = 75;

async function main(argv: readonly string[]): Promise<number> {
  const print = (line: string) => process.stdout.write(`${line}\n`);
  try {
    const { flags, phase, values } = parsePublishArguments(argv);
    const common: TrainOptions = {
      allowHttp: flags.allowHttp === true,
      log: print,
      registry: values.registry ?? "",
      releaseDirectory: values.release ?? "",
      version: values.version ?? "",
      ...(values.revision === undefined ? {} : { revision: values.revision }),
      ...(values.manifestSha256 === undefined ? {} : { manifestSha256: values.manifestSha256 }),
    };
    const auth = (): NpmAuth =>
      values.auth === "token"
        ? { kind: "token", token: process.env[STAGE_TOKEN_VARIABLE] ?? "" }
        : { kind: "oidc" };
    /** The evidence file, only as the bytes `expectedSha256` names when it is given. */
    const readEvidence = async (expectedSha256?: string): Promise<unknown> => {
      if (values.evidence === undefined) return undefined;
      const bytes = await readFile(values.evidence).catch(() => {
        throw new PublicationError("INVALID_EVIDENCE", "The evidence file is not readable JSON.");
      });
      if (
        expectedSha256 !== undefined &&
        createHash("sha256").update(bytes).digest("hex") !== expectedSha256
      ) {
        throw new PublicationError(
          "INVALID_EVIDENCE",
          "The earlier evidence is not the one the earlier run kept: its SHA-256 is not the one given. Nothing was staged.",
        );
      }
      try {
        return JSON.parse(bytes.toString("utf8"));
      } catch {
        throw new PublicationError("INVALID_EVIDENCE", "The evidence file is not readable JSON.");
      }
    };
    const out = values.out;
    const save = async (value: unknown) => {
      if (out !== undefined) await writeFile(out, serializeJson(value));
    };
    switch (phase) {
      case "stage": {
        const evidence = await stagePackageTrain({
          ...common,
          auth: auth(),
          hooks: { evidence: save },
          provenance: flags.noProvenance !== true,
          ...(values.base === undefined ? {} : { base: values.base }),
          ...(values.npmCli === undefined ? {} : { npmCli: values.npmCli }),
          ...(values.stagingTag === undefined ? {} : { stagingTag: values.stagingTag }),
          ...(values.restage === undefined ? {} : { restage: restageNames(values.restage) }),
          ...(values.evidence === undefined
            ? {}
            : { evidence: await readEvidence(values.evidenceSha256) }),
        });
        await save(evidence);
        const staged = evidence.packages.filter((entry) => entry.state === "staged").length;
        print(
          `Staged package train ${evidence.packageTrain.version}: ${staged} waiting for approval, ${evidence.packages.length - staged} published.`,
        );
        return 0;
      }
      case "await": {
        const result = await awaitPackageTrain({
          ...common,
          evidence: await readEvidence(),
          timeoutMs: Number(values.timeoutSeconds ?? "1800") * 1000,
          intervalMs: Number(values.intervalSeconds ?? "30") * 1000,
          ...(values.stagingTag === undefined ? {} : { stagingTag: values.stagingTag }),
        });
        await save(result.evidence);
        if (!result.complete) {
          print(`Still waiting for approval: ${result.waiting.join(", ")}. Run the release again.`);
          return EXIT_WAITING;
        }
        print("Every package is approved and published with the sealed bytes.");
        return 0;
      }
      case "verify": {
        const record = await verifyPackageTrain(common);
        await save(record);
        print(
          `Verified package train ${record.packageTrain.version}: ${record.packages.length} packages.`,
        );
        return 0;
      }
      case "promote": {
        const record = await promotePackageTrain({
          ...common,
          auth: auth(),
          deprecatePlaceholders: flags.deprecatePlaceholders === true,
          prerelease: values.classification === "prerelease",
          ...(values.npmCli === undefined ? {} : { npmCli: values.npmCli }),
        });
        await save(record);
        print(
          `Promoted package train ${record.packageTrain.version}: ${finalTag(record.prerelease)} converged.`,
        );
        return 0;
      }
      case "status": {
        const status = await packageTrainStatus(common);
        await save(status);
        print(
          status.anyPublic
            ? "Some packages of the train are public."
            : "No package of the train is public.",
        );
        return 0;
      }
    }
  } catch (error) {
    if (error instanceof PublicationError) {
      process.stderr.write(`${error.message}\n`);
      for (const problem of error.problems) process.stderr.write(`  ${problem}\n`);
      if (error.code === "INVALID_OPTIONS") return 64;
      if (error.code === "BURNED_VERSION") return 3;
      return error.code === "STAGE_CONFLICT" ? 4 : 1;
    }
    process.stderr.write("The package train step failed unexpectedly.\n");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
