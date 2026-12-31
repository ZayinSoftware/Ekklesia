import { SIGNERS, type Signer, signerOf } from "../deploy/scripts/release-authorization.mjs";
import {
  api,
  type GitHubEnvironment,
  listReleases,
  pages,
  type ReleaseObject,
} from "./release-github.ts";
import { compareVersions, type ParsedVersion, parseVersion } from "./release-version.ts";

/**
 * The module-ranges gate (#153, ADR 0108 §12 and §19 requirement 2): no platform release strands a
 * first-party module. For each module in `.github/first-party-modules.txt` it finds the module's
 * latest release and refuses a platform version that release's `compatibility.platform` excludes.
 * Nothing overrides a refusal (ADR 0108 §12): the fix is a release of the module that admits the
 * version, made first.
 *
 * The latest release is the highest MAJOR.MINOR.PATCH, never the most recently published one. A
 * GitHub release counts only once its release authorization is verified, and its compatibility is
 * then read from the verified manifest. A module whose latest release exists only in the Gitea
 * archive is described by a reviewed record, `.github/first-party-module-releases.json`, used only
 * while it is higher than every GitHub release of that module. An unverified GitHub release at or
 * above the record stops the gate with a report: it is neither trusted nor skipped. Unreadable,
 * unverified or excluded means refused.
 *
 * A module is trusted before its first release, so an installation can install that release (ADR 0141).
 * Until then the same file says so under `unreleased`, and the gate passes it only while all of this
 * holds, so nothing can be installed that a platform release could strand:
 *
 * - the repository is the one installers trust, by its numeric IDs: a repository re-created under the
 *   name has no releases either;
 * - GitHub lists no published release of it at all;
 * - no release of it was ever begun. A release leaves a tag, a `release/v*` branch and, before it is
 *   published, its kept authorization on `release-authorization/v*`, and nobody may delete them. So a
 *   release that disappears from the list still counts, and the statement counts for nothing from the
 *   first release on, whether or not it was removed.
 *
 * A release begun and given up before it was authorized leaves the first two behind. The statement may
 * name that version under `abandoned`; a kept authorization is never excused. A module with no release
 * and no such statement is refused.
 */

export const FIRST_PARTY_MODULES_FILE = ".github/first-party-modules.txt";
export const FIRST_PARTY_MODULE_RELEASES_FILE = ".github/first-party-module-releases.json";
/** The published releases Core's own checks run (ADR 0175); `scripts/lib/released-modules.mjs` reads it. */
export const RELEASED_MODULES_FILE = ".github/released-modules.json";
export const MODULE_RELEASES_FORMAT = 1;

/** The functions the gate needs from `@ekklesia/contracts`: the CLI passes the built package, the
 * tests pass its source. This file imports nothing from it, so it loads before dependencies do. */
export interface ModuleRangeContracts {
  isVersionCompatible(version: string, range: string): boolean;
  safeParseModuleManifest(input: unknown): {
    success: boolean;
    data?: { id: string; version: string; compatibility: { platform: string } };
  };
}

/** One reviewed record of a release made before the module moved to GitHub (D12). */
export interface ModuleReleaseRecord {
  readonly repository: string;
  readonly module: string;
  readonly version: string;
  readonly compatibility: { readonly platform: string; readonly moduleSdk?: string };
  readonly manifestSha256: string;
  /** Where the manifest was read and checked, in words; never a private address. */
  readonly verifiedFrom: string;
  /** The day it was checked, `YYYY-MM-DD`. */
  readonly verifiedOn: string;
}

/** One reviewed statement that a trusted module has made no release yet (ADR 0141). */
export interface UnreleasedModule {
  readonly repository: string;
  readonly module: string;
  /** Versions whose release was begun, and given up before it was authorized. */
  readonly abandoned?: readonly string[];
}

/** What verifying a GitHub release of a module established. */
export type ModuleReleaseVerification =
  | {
      readonly verified: true;
      /** The module manifest, read from the verified release manifest. */
      readonly manifest: unknown;
      readonly manifestSha256: string;
    }
  | { readonly verified: false; readonly reason: string };

/** Verifies a module release's authorization (§18, with the module's own repository and workflow). */
export type ModuleReleaseVerifier = (
  repository: string,
  release: ReleaseObject,
) => Promise<ModuleReleaseVerification>;

/** A caller that names no verifier verifies nothing: every GitHub release of a module stops the
 * gate. The release workflow passes the pinned verifier (`scripts/release-module-verifier.ts`). */
export const noVerifier: ModuleReleaseVerifier = async () => ({
  reason: "no verifier for module release authorizations is configured yet",
  verified: false,
});

export interface ModuleRangeVerdict {
  readonly problems: string[];
  /** How each module's latest release was established, for the run's log. */
  readonly basis: string[];
}

const REPOSITORY = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** One `Owner/Repository` a line; `#` starts a comment. */
export function firstPartyModulesFromFile(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*$/u, "").trim())
    .filter((line) => REPOSITORY.test(line));
}

const isVersionList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((version) => parseVersion(version) !== undefined) &&
  new Set(value).size === value.length;

/** The reviewed records, or every reason the file cannot be used. Two records for the same module
 * and version are refused, whether or not they agree. */
export function moduleReleaseRecordsFromFile(text: string): {
  records: ModuleReleaseRecord[];
  unreleased: UnreleasedModule[];
  problems: string[];
} {
  const where = FIRST_PARTY_MODULE_RELEASES_FILE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problems: [`${where} is not JSON.`], records: [], unreleased: [] };
  }
  const file = parsed as {
    firstPartyModuleReleases?: unknown;
    releases?: unknown;
    unreleased?: unknown;
  };
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    file.firstPartyModuleReleases !== MODULE_RELEASES_FORMAT ||
    !Array.isArray(file.releases) ||
    (file.unreleased !== undefined && !Array.isArray(file.unreleased))
  ) {
    return {
      problems: [`${where} is not a record file this release reads.`],
      records: [],
      unreleased: [],
    };
  }
  const records: ModuleReleaseRecord[] = [];
  const problems: string[] = [];
  for (const [index, entry] of (file.releases as unknown[]).entries()) {
    const record = entry as Partial<ModuleReleaseRecord> | null;
    const label = `${where} entry ${index + 1}`;
    const compatibility = record?.compatibility as { platform?: unknown; moduleSdk?: unknown };
    if (
      record === null ||
      typeof record !== "object" ||
      typeof record.repository !== "string" ||
      !REPOSITORY.test(record.repository) ||
      typeof record.module !== "string" ||
      record.module === "" ||
      parseVersion(record.version) === undefined ||
      typeof compatibility !== "object" ||
      compatibility === null ||
      typeof compatibility.platform !== "string" ||
      (compatibility.moduleSdk !== undefined && typeof compatibility.moduleSdk !== "string") ||
      typeof record.manifestSha256 !== "string" ||
      !SHA256.test(record.manifestSha256) ||
      typeof record.verifiedFrom !== "string" ||
      record.verifiedFrom.trim() === "" ||
      typeof record.verifiedOn !== "string" ||
      !DAY.test(record.verifiedOn)
    ) {
      problems.push(`${label} is incomplete or malformed.`);
      continue;
    }
    const duplicate = records.find(
      (other) => other.repository === record.repository && other.version === record.version,
    );
    if (duplicate !== undefined) {
      problems.push(
        `${where} records ${record.repository} ${record.version} twice. Conflicting records are refused.`,
      );
      continue;
    }
    records.push(record as ModuleReleaseRecord);
  }
  const unreleased: UnreleasedModule[] = [];
  for (const [index, entry] of ((file.unreleased ?? []) as unknown[]).entries()) {
    const module = entry as Partial<UnreleasedModule> | null;
    if (
      module === null ||
      typeof module !== "object" ||
      typeof module.repository !== "string" ||
      !REPOSITORY.test(module.repository) ||
      typeof module.module !== "string" ||
      module.module === "" ||
      (module.abandoned !== undefined && !isVersionList(module.abandoned))
    ) {
      problems.push(`${where} unreleased entry ${index + 1} is incomplete or malformed.`);
      continue;
    }
    if (
      records.some((record) => record.repository === module.repository) ||
      unreleased.some((other) => other.repository === module.repository)
    ) {
      problems.push(
        `${where} says ${module.repository} has no release yet, and records it elsewhere too. Conflicting records are refused.`,
      );
      continue;
    }
    unreleased.push({
      module: module.module,
      repository: module.repository,
      ...(module.abandoned === undefined ? {} : { abandoned: module.abandoned }),
    });
  }
  return { problems, records, unreleased };
}

const versionOf = (value: string) => parseVersion(value) as ParsedVersion;
const compare = (left: string, right: string) => compareVersions(versionOf(left), versionOf(right));

/** A module's published `v<MAJOR.MINOR.PATCH>` releases, highest first. */
function releasedVersions(releases: readonly ReleaseObject[]): ReleaseObject[] {
  return releases
    .filter(
      (release) =>
        !release.draft &&
        release.tag_name.startsWith("v") &&
        parseVersion(release.tag_name.slice(1)) !== undefined,
    )
    .sort((left, right) => compare(right.tag_name.slice(1), left.tag_name.slice(1)));
}

/** The refs a module's release leaves, which nobody may delete (docs/development/releases.md). */
const RELEASE_REF =
  /^refs\/(?<kind>tags|heads\/release|heads\/release-authorization)\/v(?<version>.+)$/u;

/**
 * Why the reviewed statement that a module has made no release cannot be relied on, or undefined when
 * GitHub's own records bear it out. Whatever cannot be read is a reason.
 */
async function releaseMadeProblem(
  environment: GitHubEnvironment,
  statement: UnreleasedModule,
  listed: readonly ReleaseObject[],
  signers: Readonly<Record<string, Partial<Signer>>>,
): Promise<string | undefined> {
  const { repository } = statement;
  if (listed.some((release) => !release.draft)) {
    return `${repository} has no release this gate can read.`;
  }
  const read = { anonymous: true, repository } as const;
  const refs: string[] = [];
  try {
    const signer = signerOf(repository, signers);
    const found = await api<{ id?: unknown; full_name?: unknown; owner?: { id?: unknown } }>(
      environment,
      "GET",
      "",
      read,
    );
    if (
      String(found?.id) !== signer.repositoryId ||
      String(found?.owner?.id) !== signer.ownerId ||
      found?.full_name !== repository
    ) {
      return `${repository} is not the repository whose releases installers accept, by its numeric IDs, so an empty list of releases proves nothing.`;
    }
    // "heads/release" is a prefix of both branches a release leaves.
    for (const prefix of ["tags/v", "heads/release"]) {
      for (const entry of await pages<{ ref: string }>(
        environment,
        `/git/matching-refs/${prefix}`,
        read,
      )) {
        if (typeof entry?.ref !== "string") throw new Error("A ref without a name.");
        refs.push(entry.ref);
      }
    }
  } catch {
    return `Whether ${repository} ever made a release could not be checked.`;
  }
  for (const ref of refs) {
    const { kind, version } = RELEASE_REF.exec(ref)?.groups ?? {};
    if (version === undefined) continue;
    if (kind === "heads/release-authorization") {
      return `${repository} authorized a release of ${version} (${ref}), which GitHub no longer lists or never published.`;
    }
    if (!(statement.abandoned ?? []).includes(version)) {
      return `${repository} began a release of ${version} (${ref}) that GitHub does not list.`;
    }
  }
  return undefined;
}

export async function firstPartyModuleRangeVerdict(
  environment: GitHubEnvironment,
  version: string,
  modules: readonly string[],
  contracts: ModuleRangeContracts,
  options: {
    readonly records?: readonly ModuleReleaseRecord[];
    readonly unreleased?: readonly UnreleasedModule[];
    readonly verify?: ModuleReleaseVerifier;
    /** The release of each module Core's checks ran on this commit (ADR 0175). */
    readonly tested?: readonly { readonly repository: string; readonly version: string }[];
    /** The repositories installers trust. Only a test passes others. */
    readonly signers?: Readonly<Record<string, Partial<Signer>>>;
  } = {},
): Promise<ModuleRangeVerdict> {
  const problems: string[] = [];
  const basis: string[] = [];
  const verify = options.verify ?? noVerifier;
  for (const repository of modules) {
    const refuse = (reason: string) => {
      problems.push(`${reason} Release a version of it that supports ${version} first.`);
    };
    // The module's repository must be readable, record or not: it is read anonymously, because the
    // module repositories are public and no credential of this repository belongs there.
    let listed: ReleaseObject[];
    try {
      listed = await listReleases(environment, { anonymous: true, repository });
    } catch {
      refuse(`${repository}'s releases could not be listed.`);
      continue;
    }
    const releases = releasedVersions(listed);
    const record = (options.records ?? [])
      .filter((entry) => entry.repository === repository)
      .sort((left, right) => compare(right.version, left.version))[0];

    // The highest GitHub release at or above the record must be verified; an unverified one stops
    // the gate, and a verified one that disagrees with the record of the same version is refused.
    let decided: { id: string; moduleVersion: string; platform: string; where: string } | undefined;
    let stopped = false;
    for (const release of releases) {
      const releaseVersion = release.tag_name.slice(1);
      if (record !== undefined && compare(releaseVersion, record.version) < 0) break;
      const verification = await verify(repository, release).catch(
        (): ModuleReleaseVerification => ({ reason: "verification failed", verified: false }),
      );
      if (!verification.verified) {
        refuse(
          `${repository} ${release.tag_name} is a GitHub release whose release authorization is not verified (${verification.reason}), so its compatibility is not trusted.`,
        );
        stopped = true;
        break;
      }
      const parsed = contracts.safeParseModuleManifest(verification.manifest);
      if (!parsed.success || parsed.data === undefined) {
        refuse(
          `${repository} ${release.tag_name}'s verified manifest is not one this release reads.`,
        );
        stopped = true;
        break;
      }
      if (parsed.data.version !== releaseVersion) {
        refuse(`${repository} ${release.tag_name}'s verified manifest states another version.`);
        stopped = true;
        break;
      }
      if (
        record !== undefined &&
        record.version === releaseVersion &&
        record.manifestSha256 !== verification.manifestSha256
      ) {
        refuse(
          `${repository} ${releaseVersion} has a reviewed record and a verified release that disagree. Conflicting records are refused.`,
        );
        stopped = true;
        break;
      }
      decided = {
        id: parsed.data.id,
        moduleVersion: parsed.data.version,
        platform: parsed.data.compatibility.platform,
        where: `${repository} ${release.tag_name}, verified`,
      };
      break;
    }
    if (stopped) continue;
    if (decided === undefined && record !== undefined) {
      decided = {
        id: record.module,
        moduleVersion: record.version,
        platform: record.compatibility.platform,
        where: `${repository} ${record.version}, an archived release (reviewed record, ${FIRST_PARTY_MODULE_RELEASES_FILE})`,
      };
    }
    const awaited = (options.unreleased ?? []).find((entry) => entry.repository === repository);
    if (decided === undefined && awaited !== undefined) {
      const problem = await releaseMadeProblem(
        environment,
        awaited,
        listed,
        options.signers ?? SIGNERS,
      );
      if (problem !== undefined) {
        refuse(problem);
        continue;
      }
      basis.push(
        `${awaited.module}: ${repository} has made no release yet (reviewed record, ${FIRST_PARTY_MODULE_RELEASES_FILE})`,
      );
      continue;
    }
    if (decided === undefined) {
      refuse(`${repository} has no release this gate can read.`);
      continue;
    }
    basis.push(
      `${decided.id} ${decided.moduleVersion}: ${decided.where}, platform ${decided.platform}`,
    );
    // Said, never refused: a module's release must not hold up Ekklesia's (ADR 0175 §3).
    const tested = options.tested?.find((entry) => entry.repository === repository);
    if (options.tested !== undefined && tested?.version !== decided.moduleVersion) {
      basis.push(
        `${decided.id} ${decided.moduleVersion}: not the release Core's checks ran (${tested?.version ?? "none"}). Name it in ${RELEASED_MODULES_FILE}.`,
      );
    }
    if (!contracts.isVersionCompatible(version, decided.platform)) {
      refuse(
        `${decided.id} ${decided.moduleVersion} (${decided.where}) declares platform ${decided.platform}, which excludes ${version}: an installation running it would not start on this release.`,
      );
    }
  }
  return { basis, problems };
}
