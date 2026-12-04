import { type GitHubEnvironment, listReleases, type ReleaseObject } from "./release-github.ts";
import { compareVersions, type ParsedVersion, parseVersion } from "./release-version.ts";

/**
 * The module-ranges gate (#153, ADR 0108 §12 and §19 requirement 2): no platform release strands a
 * first-party module. For each module in `.github/first-party-modules.txt` it finds the module's
 * latest release and refuses a platform version that release's `compatibility.platform` excludes,
 * unless a maintainer names the module in the workflow's `allow_incompatible_modules` input.
 *
 * The latest release is the highest MAJOR.MINOR.PATCH, never the most recently published one. A
 * GitHub release counts only once its release authorization is verified, and its compatibility is
 * then read from the verified manifest. A module whose latest release exists only in the Gitea
 * archive is described by a reviewed record, `.github/first-party-module-releases.json`, used only
 * while it is higher than every GitHub release of that module. An unverified GitHub release at or
 * above the record stops the gate with a report: it is neither trusted nor skipped. Unreadable,
 * unverified or excluded means refused.
 */

export const FIRST_PARTY_MODULES_FILE = ".github/first-party-modules.txt";
export const FIRST_PARTY_MODULE_RELEASES_FILE = ".github/first-party-module-releases.json";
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

/** Until the pinned verifier is wired in (R3b), no GitHub release of a module can be verified. */
export const noVerifier: ModuleReleaseVerifier = async () => ({
  reason: "no verifier for module release authorizations is configured yet",
  verified: false,
});

export interface ModuleRangeVerdict {
  readonly problems: string[];
  /** Modules a maintainer explicitly allowed to be excluded, said aloud in the run's log. */
  readonly overridden: string[];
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

/** The reviewed records, or every reason the file cannot be used. Two records for the same module
 * and version are refused, whether or not they agree. */
export function moduleReleaseRecordsFromFile(text: string): {
  records: ModuleReleaseRecord[];
  problems: string[];
} {
  const where = FIRST_PARTY_MODULE_RELEASES_FILE;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problems: [`${where} is not JSON.`], records: [] };
  }
  const file = parsed as { firstPartyModuleReleases?: unknown; releases?: unknown };
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    file.firstPartyModuleReleases !== MODULE_RELEASES_FORMAT ||
    !Array.isArray(file.releases)
  ) {
    return { problems: [`${where} is not a record file this release reads.`], records: [] };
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
  return { problems, records };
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

export async function firstPartyModuleRangeVerdict(
  environment: GitHubEnvironment,
  version: string,
  modules: readonly string[],
  allowed: readonly string[],
  contracts: ModuleRangeContracts,
  options: {
    readonly records?: readonly ModuleReleaseRecord[];
    readonly verify?: ModuleReleaseVerifier;
  } = {},
): Promise<ModuleRangeVerdict> {
  const problems: string[] = [];
  const overridden: string[] = [];
  const basis: string[] = [];
  const verify = options.verify ?? noVerifier;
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
    // The module's repository must be readable, record or not: it is read anonymously, because the
    // module repositories are public and no credential of this repository belongs there.
    let releases: ReleaseObject[];
    try {
      releases = releasedVersions(await listReleases(environment, { anonymous: true, repository }));
    } catch {
      refuse(`${repository}'s releases could not be listed.`);
      continue;
    }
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
    if (decided === undefined) {
      refuse(`${repository} has no release this gate can read.`);
      continue;
    }
    basis.push(
      `${decided.id} ${decided.moduleVersion}: ${decided.where}, platform ${decided.platform}`,
    );
    if (!contracts.isVersionCompatible(version, decided.platform)) {
      refuse(
        `${decided.id} ${decided.moduleVersion} (${decided.where}) declares platform ${decided.platform}, which excludes ${version}: an installation running it would not start on this release.`,
      );
    }
  }
  return { basis, overridden, problems };
}
