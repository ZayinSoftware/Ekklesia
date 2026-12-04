import { developmentCompatibilityTarget, developmentLine } from "@ekklesia/contracts";

/**
 * What a running platform is (ADR 0082): a **release**, whose version is the exact released version
 * the release workflow wrote into its release commit, or a **development build**, whose version is
 * its line's development version (`0.2.0-development`) and which is identified by its Git revision.
 * A development build is never presented as a release. Nothing here contacts a server: the version
 * comes from the build's own files, the revision from the build's metadata.
 */
export interface BuildIdentity {
  readonly channel: "development" | "release";
  readonly version: string;
  /** The line a development build belongs to, such as `0.2`. */
  readonly line?: string;
  /** The release a development build is checked as for module compatibility, such as `0.2.10`;
   * absent when it has no valid target, and then no module range is met (fail closed). */
  readonly compatibleAs?: string;
  /** The full Git commit the build was made from, when its build recorded one. */
  readonly revision?: string;
}

const revisionPattern = /^[0-9a-f]{40}$/u;

export function buildIdentity(version: string, revision?: string | undefined): BuildIdentity {
  const line = developmentLine(version);
  const recorded =
    revision !== undefined && revisionPattern.test(revision.trim()) ? revision.trim() : undefined;
  const compatibleAs = line === undefined ? undefined : developmentCompatibilityTarget(version);
  return Object.freeze({
    channel: line === undefined ? "release" : "development",
    version,
    ...(line === undefined ? {} : { line }),
    ...(compatibleAs === undefined ? {} : { compatibleAs }),
    ...(recorded === undefined ? {} : { revision: recorded }),
  });
}

/**
 * One line for a person: `0.2.11` for a release; for a development build, its version with the
 * revision as SemVer build metadata (`0.2.0-development+1a2b3c4d5e6f`), so it can never be read as a
 * release.
 */
export function describeBuildIdentity(identity: BuildIdentity): string {
  if (identity.channel === "release") return identity.version;
  return identity.revision === undefined
    ? `${identity.version}+unknown-revision`
    : `${identity.version}+${identity.revision.slice(0, 12)}`;
}
