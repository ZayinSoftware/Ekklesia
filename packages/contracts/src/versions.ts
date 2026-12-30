import { gtr, inc, lt, minVersion, parse, satisfies, valid, validRange } from "semver";
import { z } from "zod";

export const semanticVersionSchema = z.string().refine((value) => valid(value) === value, {
  message: "Must be a strict semantic version.",
});

export const semanticVersionRangeSchema = z
  .string()
  .min(1)
  .refine((value) => validRange(value) !== null, {
    message: "Must be a valid semantic version range.",
  });

/**
 * The pre-release identifier of a development version: `<major>.<minor>.0-development` is what a
 * source tree states between releases (ADR 0082). It names the **line** the code is developed in,
 * never a release: released versions come only from release tags and published releases, and the
 * release workflow writes the exact version into the release commit.
 */
export const DEVELOPMENT_PRERELEASE = "development";

/**
 * What a first-party module's `main` states in its manifest between releases (ADR 0141): only the
 * release workflow writes a released version, into the release commit.
 */
export const MODULE_DEVELOPMENT_VERSION = "0.0.0-development";

/** `0.2` for `0.2.0-development`; `undefined` for anything that is not a development version. */
export function developmentLine(version: string): string | undefined {
  const parsed = valid(version) === version ? parse(version) : null;
  if (
    parsed === null ||
    parsed.patch !== 0 ||
    parsed.build.length > 0 ||
    parsed.prerelease.length !== 1 ||
    parsed.prerelease[0] !== DEVELOPMENT_PRERELEASE
  ) {
    return undefined;
  }
  return `${parsed.major}.${parsed.minor}`;
}

export function isDevelopmentVersion(version: string): boolean {
  return developmentLine(version) !== undefined;
}

/**
 * The release whose capabilities a development build of this source provides: what a development
 * version is checked as, wherever a module's `compatibility.platform` or `compatibility.moduleSdk` is
 * evaluated (ADR 0082). It is explicit and conservative. It names a release this code is known to
 * include, never a future one, so a module that needs a later release (`>=0.2.99 <0.3.0`) is refused
 * by a development build until a reviewed change raises it with the capabilities. It must be a release
 * of the development line (`pnpm release:set-line` sets it to `<line>.0`), and no lower than the first
 * release that reads the newest manifest version this code reads (tests enforce both). It is never a
 * released version's identity: a release is checked as its own exact version, whatever this says.
 */
const DEVELOPMENT_COMPATIBILITY_TARGET = "0.2.15";

/**
 * What a development version is checked as: the explicit target, but only when it is a release of that
 * version's own line. Anything else (a mismatched or missing target) is `undefined`, and such a build
 * then meets no range at all: compatibility fails closed.
 */
export function developmentCompatibilityTarget(version: string): string | undefined {
  const line = developmentLine(version);
  const target = parse(DEVELOPMENT_COMPATIBILITY_TARGET);
  if (line === undefined || target === null || target.prerelease.length > 0) return undefined;
  return `${target.major}.${target.minor}` === line ? target.version : undefined;
}

/** `0.2.15`, or for a development version `0.2.0-development (checked as 0.2.15)`: for messages. */
export function describeCompatibilityVersion(version: string): string {
  if (developmentLine(version) === undefined) return version;
  const target = developmentCompatibilityTarget(version);
  return target === undefined
    ? `${version} (a development build with no valid compatibility target)`
    : `${version} (a development build, checked as ${target})`;
}

/**
 * Whether `version` meets `range`. A release version must satisfy it exactly. A development version
 * (`0.2.0-development`) is not any release, so it is checked as its explicit compatibility target
 * (`developmentCompatibilityTarget`), exactly as that release would be: `0.2.0-development` runs a
 * module declaring `>=0.2.15 <0.3.0` or `^0.2.6`, and refuses `>=0.2.99 <0.3.0`, `>=0.2.16`, and
 * `^0.3.0`. Without a valid target it meets nothing. A build that must be checked as one exact release
 * is given that version explicitly (the release workflow, the deploy smoke).
 */
export function isVersionCompatible(version: string, range: string): boolean {
  if (valid(version) !== version || validRange(range) === null) return false;
  if (developmentLine(version) !== undefined) {
    const target = developmentCompatibilityTarget(version);
    return target !== undefined && satisfies(target, range);
  }
  return satisfies(version, range);
}

/**
 * Whether `version` is newer than everything `range` admits: nothing newer meets it either. A development
 * version is checked as its compatibility target, as `isVersionCompatible` does.
 */
export function isVersionPast(version: string, range: string): boolean {
  if (valid(version) !== version || validRange(range) === null) return false;
  const checked =
    developmentLine(version) === undefined ? version : developmentCompatibilityTarget(version);
  return checked !== undefined && gtr(checked, range);
}

export type SemanticVersion = z.infer<typeof semanticVersionSchema>;
export type SemanticVersionRange = z.infer<typeof semanticVersionRangeSchema>;

/**
 * The first version of the next minor line: `0.3.0` after any `0.2.x`, `1.3.0` after any `1.2.x`.
 * Before 1.0 a new minor is a breaking release, so a module range written for this line (such as
 * `^0.2.6`) excludes it: this is the version an installation upgrades to next that its modules may
 * not admit (#153). `undefined` for anything that is not a strict version.
 */
export function nextMinorVersion(version: string): string | undefined {
  const line = developmentLine(version);
  if (line !== undefined) {
    const [major, minor] = line.split(".").map(Number) as [number, number];
    return `${major}.${minor + 1}.0`;
  }
  return valid(version) === version ? (inc(version, "minor") ?? undefined) : undefined;
}

/**
 * The lowest version a range admits, or `undefined` when the range is invalid or admits none
 * (`>1.0.0 <1.0.0`). Used to refuse a declaration that claims a platform older than its manifest
 * version can run on.
 */
export function lowestAdmittedVersion(range: string): string | undefined {
  if (validRange(range) === null) return undefined;
  const lowest = minVersion(range);
  return lowest !== null && satisfies(lowest.version, range) ? lowest.version : undefined;
}

/**
 * Whether `left` is strictly below `right`, both strict versions, by plain precedence: a pre-release
 * of 0.2.10 is below 0.2.10 (range matching would skip pre-releases, and miss exactly that case).
 */
export function isVersionBelow(left: string, right: string): boolean {
  return valid(left) === left && valid(right) === right && lt(left, right);
}
