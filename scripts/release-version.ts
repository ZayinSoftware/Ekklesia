import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { PUBLIC_PACKAGES, releaseSetProblems, workspacePackages } from "./package-release.ts";

/**
 * Release versions (ADR 0070): what a requested version must be, and the one edit that sets it.
 *
 * Pure of the network and of Git, so both halves are proven offline (`tests/release-version.test.ts`).
 * `scripts/release.ts` decides *whether* a release may happen; this file decides *what a version is*
 * and *which files carry it*. A release version is `MAJOR.MINOR.PATCH`, nothing else: no `v` prefix,
 * no pre-release suffix, no build metadata.
 *
 * Between releases a source tree states a **development version**, `<major>.<minor>.0-development`
 * (ADR 0082): the line it is developed in, never a release. Released versions come only from release
 * tags and published packages; the release workflow writes the exact version into the release commit,
 * and `main` is never written to. A new minor line is prepared by a reviewed change that moves the
 * development line (`pnpm release:set-line 0.3`) together with every range that line breaks.
 */

export interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const VERSION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;

export function parseVersion(value: unknown): ParsedVersion | undefined {
  if (typeof value !== "string") return undefined;
  const match = VERSION_PATTERN.exec(value);
  if (match === null) return undefined;
  const [major, minor, patch] = [match[1], match[2], match[3]].map(Number);
  if (![major, minor, patch].every((part) => Number.isSafeInteger(part))) return undefined;
  return { major: major as number, minor: minor as number, patch: patch as number };
}

export function compareVersions(left: ParsedVersion, right: ParsedVersion): number {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

export function formatVersion(version: ParsedVersion): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

/** The highest valid version among `values`; anything that is not one is ignored. */
export function highestVersion(values: Iterable<string>): string | undefined {
  let best: ParsedVersion | undefined;
  for (const value of values) {
    const parsed = parseVersion(value);
    if (parsed !== undefined && (best === undefined || compareVersions(parsed, best) > 0)) {
      best = parsed;
    }
  }
  return best === undefined ? undefined : formatVersion(best);
}

/** What the world already knows about versions: every release tag (without its `v`), every
 * version of any package in the train that the registry serves, and the releases made before the
 * move to GitHub (`.github/earlier-releases.txt`, ADR 0105 §4), whose tags are not here. */
export interface KnownVersions {
  readonly tags: readonly string[];
  readonly published: readonly string[];
  readonly earlier?: readonly string[];
}

export const DEVELOPMENT_SUFFIX = "-development";

/** The development version of a line: `0.2.0-development` for `0.2`. */
export function developmentVersionOf(line: string): string {
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u.test(line)) {
    throw new VersionEditError([`"${line}" is not a line: use MAJOR.MINOR, such as 0.3.`]);
  }
  return `${line}.0${DEVELOPMENT_SUFFIX}`;
}

/** `0.2` for `0.2.0-development`; `undefined` for anything else, a release version included. */
export function developmentLineOf(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.endsWith(DEVELOPMENT_SUFFIX)) return undefined;
  const parsed = parseVersion(value.slice(0, -DEVELOPMENT_SUFFIX.length));
  return parsed === undefined || parsed.patch !== 0 ? undefined : `${parsed.major}.${parsed.minor}`;
}

/**
 * What is wrong with a requested release version, or nothing.
 *
 * - It must be a plain `MAJOR.MINOR.PATCH`, and must not exist as a tag or a published version.
 * - It must be in **the line `main` is developed in** (`line`, from `main`'s development version), so
 *   a release never carries code of another line's contracts.
 * - It must be **the next patch** of the highest version that line has released, or `<line>.0` when the
 *   line has no release yet (a minor line a reviewed change prepared). It must also be above every
 *   version any tag or package has ever had, so nothing is released below an existing release.
 *
 * The highest released version is read from tags, the registry and the earlier releases only, never
 * from `main`'s other files. A version whose tag exists but was never published (v0.2.7) counts as
 * existing.
 */
export function requestedVersionProblems(
  requested: string,
  known: KnownVersions,
  line: string | undefined,
): string[] {
  const parsed = parseVersion(requested);
  if (parsed === undefined) {
    return [
      `"${requested}" is not a release version. Use MAJOR.MINOR.PATCH, such as 0.2.11: no "v" prefix, no suffix.`,
    ];
  }
  if (line === undefined) {
    return [
      `main does not state a development version (<major>.<minor>.0${DEVELOPMENT_SUFFIX}), so its line is unknown. Released versions are never written to main (ADR 0082).`,
    ];
  }
  const earlier = known.earlier ?? [];
  if (
    known.tags.includes(requested) ||
    known.published.includes(requested) ||
    earlier.includes(requested)
  ) {
    const where = known.tags.includes(requested)
      ? "a tag"
      : known.published.includes(requested)
        ? "a published package version"
        : "a release made before the move to GitHub (.github/earlier-releases.txt)";
    return [`Version ${requested} already exists as ${where}. A released version is never reused.`];
  }
  if (`${parsed.major}.${parsed.minor}` !== line) {
    return [
      `Version ${requested} is not in the ${line} line that main is developed in. A new minor or major line is prepared by a reviewed change that moves the development line (pnpm release:set-line) and every range it breaks; this workflow then releases it.`,
    ];
  }
  const all = [...known.tags, ...known.published, ...earlier];
  const latest = highestVersion(all);
  if (latest !== undefined && compareVersions(parsed, parseVersion(latest) as ParsedVersion) <= 0) {
    return [`Version ${requested} is not above the latest known version ${latest}: no downgrades.`];
  }
  const inLine = highestVersion(
    all.filter((value) => {
      const entry = parseVersion(value);
      return entry !== undefined && `${entry.major}.${entry.minor}` === line;
    }),
  );
  const expected =
    inLine === undefined
      ? `${line}.0`
      : formatVersion({
          ...(parseVersion(inLine) as ParsedVersion),
          patch: (parseVersion(inLine) as ParsedVersion).patch + 1,
        });
  if (requested !== expected) {
    return [
      `The next release of the ${line} line is ${expected}, not ${requested}. Skipping versions is refused so a typo cannot waste one.`,
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// The version edit
// ---------------------------------------------------------------------------------------------

/** Packages that version on their own, never with the platform (the module template is a module). */
export const INDEPENDENTLY_VERSIONED: readonly string[] = Object.freeze(["templates/module"]);

/** The `@ekklesia/*` dependency maps of a manifest that names the train by version, not by
 * `workspace:`: only the standalone consumer fixture does. */
export const FIXTURE_MANIFESTS: readonly string[] = Object.freeze([
  "tests/fixtures/standalone-module/package.json",
]);

/** Where a development build's explicit compatibility target is declared (ADR 0082): the release a
 * development build is checked as. Moved to `<line>.0` only when the development line moves. */
export const DEVELOPMENT_TARGET_FILE = "packages/contracts/src/versions.ts";
const DEVELOPMENT_TARGET_PATTERN = /^const DEVELOPMENT_COMPATIBILITY_TARGET = "([^"]*)";$/mu;

/** The declared target in a tree's contracts source, or `undefined`. */
export async function readDevelopmentTarget(root: string): Promise<string | undefined> {
  const text = await readFile(path.join(root, DEVELOPMENT_TARGET_FILE), "utf8").catch(() => "");
  return DEVELOPMENT_TARGET_PATTERN.exec(text)?.[1];
}

export class VersionEditError extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(
      `The version edit cannot be made:\n${problems.map((problem) => `  ${problem}`).join("\n")}`,
    );
    this.name = "VersionEditError";
    this.problems = problems;
  }
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** `"version": "<from>"` at the top level of a pretty-printed manifest, replaced in place so the
 * file's formatting and key order are untouched. */
function replaceManifestVersion(source: string, from: string, to: string): string | undefined {
  const pattern = new RegExp(`^(  "version": ")${escapeForRegExp(from)}(",?)$`, "mu");
  return pattern.test(source) ? source.replace(pattern, `$1${to}$2`) : undefined;
}

/**
 * Sets the platform version in every file that carries it, in the checkout at `root`: the root and
 * every platform workspace package, and the standalone fixture's `@ekklesia/*` ranges (its own version
 * is independent) and exact `module-pack` pin. It reads the current version
 * from the root `package.json`, refuses anything unexpected before it writes anything, and returns the
 * files it changed (relative, sorted). `workspace:` ranges, the lockfile, and every independently
 * versioned package are not touched.
 */
export async function applyVersionBump(
  root: string,
  to: string,
): Promise<{ readonly from: string; readonly changed: readonly string[] }> {
  if (parseVersion(to) === undefined && developmentLineOf(to) === undefined) {
    throw new VersionEditError([`"${to}" is not a release or development version.`]);
  }
  const problems: string[] = [];
  const edits = new Map<string, string>();
  const read = (file: string) => readFile(path.join(root, file), "utf8");

  const rootSource = await read("package.json");
  const from = String((JSON.parse(rootSource) as { version?: unknown }).version);
  if (parseVersion(from) === undefined && developmentLineOf(from) === undefined) {
    throw new VersionEditError([`The root package.json version "${from}" is not a version.`]);
  }
  if (from === to) throw new VersionEditError([`The tree is already at ${to}.`]);

  const packages = await workspacePackages(root);
  const platform = [
    { directory: ".", name: "(root)", manifest: JSON.parse(rootSource) as Record<string, unknown> },
    ...packages,
  ];
  for (const entry of platform) {
    if (INDEPENDENTLY_VERSIONED.includes(entry.directory)) continue;
    if (entry.manifest.version !== from) {
      problems.push(
        `${entry.name} (${entry.directory}) is version ${String(entry.manifest.version)}, not the platform's ${from}.`,
      );
      continue;
    }
    const file = path.posix.join(entry.directory, "package.json");
    const edited = replaceManifestVersion(
      entry.directory === "." ? rootSource : await read(file),
      from,
      to,
    );
    if (edited === undefined) problems.push(`${file} does not spell its version as expected.`);
    else edits.set(file, edited);
  }
  const names = new Set(packages.map((entry) => entry.name));
  for (const expected of PUBLIC_PACKAGES) {
    if (!names.has(expected.name)) problems.push(`${expected.name} is not in the workspace.`);
  }

  for (const file of FIXTURE_MANIFESTS) {
    // The fixture is a module: its own version is independent. Only the train ranges it names move.
    let source = await read(file);
    const manifest = JSON.parse(source) as Record<string, unknown>;
    for (const field of ["dependencies", "devDependencies"] as const) {
      const map = manifest[field] as Record<string, unknown> | undefined;
      for (const [name, range] of Object.entries(map ?? {})) {
        if (!name.startsWith("@ekklesia/")) continue;
        if (range !== from && range !== `^${from}`) {
          problems.push(
            `${file} ${field} names ${name}@${String(range)}, not ${from} or ^${from}.`,
          );
          continue;
        }
        const pattern = new RegExp(
          `("${escapeForRegExp(name)}": ")(\\^?)${escapeForRegExp(from)}(")`,
          "u",
        );
        if (!pattern.test(source)) problems.push(`${file} does not spell ${name} as expected.`);
        else source = source.replace(pattern, `$1$2${to}$3`);
      }
    }
    edits.set(file, source);
  }

  // A new development line also moves the development build's compatibility target to the line's
  // first release; within a line it is left alone (a reviewed change raises it with capabilities).
  const toLine = developmentLineOf(to);
  if (toLine !== undefined) {
    const text = await read(DEVELOPMENT_TARGET_FILE).catch(() => undefined);
    const current = text === undefined ? undefined : DEVELOPMENT_TARGET_PATTERN.exec(text)?.[1];
    if (text === undefined || current === undefined) {
      problems.push(
        `${DEVELOPMENT_TARGET_FILE} does not declare DEVELOPMENT_COMPATIBILITY_TARGET.`,
      );
    } else {
      const parsed = parseVersion(current);
      if (parsed === undefined || `${parsed.major}.${parsed.minor}` !== toLine) {
        edits.set(
          DEVELOPMENT_TARGET_FILE,
          text.replace(
            DEVELOPMENT_TARGET_PATTERN,
            `const DEVELOPMENT_COMPATIBILITY_TARGET = "${toLine}.0";`,
          ),
        );
      }
    }
  }
  if (problems.length > 0) throw new VersionEditError(problems);
  const changed: string[] = [];
  for (const [file, text] of [...edits].sort(([left], [right]) => (left < right ? -1 : 1))) {
    if (text !== (await read(file))) {
      await writeFile(path.join(root, file), text);
      changed.push(file);
    }
  }
  return { changed, from };
}

/**
 * What is wrong with a tree that should be at version `to`, or nothing: every platform package and
 * the root carry it, the train is whole, and the fixture names only that version. This is the check
 * a recorded release commit must pass, however it was made, and that `main` passes at its development
 * version.
 */
export async function versionedTreeProblems(root: string, to: string): Promise<string[]> {
  const problems: string[] = [];
  const rootVersion = (
    JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version?: unknown }
  ).version;
  if (rootVersion !== to)
    problems.push(`The root package.json is version ${String(rootVersion)}, not ${to}.`);
  const packages = await workspacePackages(root);
  problems.push(...releaseSetProblems(packages, to));
  for (const entry of packages) {
    if (INDEPENDENTLY_VERSIONED.includes(entry.directory)) continue;
    if (entry.manifest.version !== to) {
      problems.push(`${entry.name} is version ${String(entry.manifest.version)}, not ${to}.`);
    }
  }
  for (const file of FIXTURE_MANIFESTS) {
    const manifest = JSON.parse(await readFile(path.join(root, file), "utf8")) as Record<
      string,
      unknown
    >;
    for (const field of ["dependencies", "devDependencies"] as const) {
      for (const [name, range] of Object.entries(
        (manifest[field] ?? {}) as Record<string, unknown>,
      )) {
        if (name.startsWith("@ekklesia/") && range !== to && range !== `^${to}`) {
          problems.push(`${file} ${field} names ${name}@${String(range)}, not ${to}.`);
        }
      }
    }
  }
  // A development tree's compatibility target must be a release of its own line, or every module
  // range fails closed in a development build.
  const line = developmentLineOf(to);
  if (line !== undefined) {
    const target = await readDevelopmentTarget(root);
    const parsed = target === undefined ? undefined : parseVersion(target);
    if (parsed === undefined || `${parsed.major}.${parsed.minor}` !== line) {
      problems.push(
        `${DEVELOPMENT_TARGET_FILE} declares the development compatibility target ${String(target)}, not a release of the ${line} line.`,
      );
    }
  }
  return problems;
}

// `pnpm release:set-line <major>.<minor>` moves the development line (ADR 0082): every file a release
// edits states `<line>.0-development`, in the reviewed pull request that prepares a new minor line
// with every range it breaks.
//
// Given an exact `MAJOR.MINOR.PATCH` instead, it writes that release version into a copy of the tree,
// for what must be tested as one exact release (the deploy smoke's image,
// scripts/lib/release-version-context.Dockerfile). It is never committed: a release version is
// committed only by the release workflow, in its release commit.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const requested = process.argv[2] ?? "";
  Promise.resolve()
    .then(() =>
      parseVersion(requested) === undefined ? developmentVersionOf(requested) : requested,
    )
    .then(async (to) => {
      const { from, changed } = await applyVersionBump(process.cwd(), to);
      const problems = await versionedTreeProblems(process.cwd(), to);
      process.stdout.write(`${from} -> ${to}\n${changed.map((file) => `  ${file}`).join("\n")}\n`);
      if (problems.length > 0) {
        process.stderr.write(`${problems.join("\n")}\n`);
        process.exitCode = 1;
      }
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : "The version edit failed."}\n`,
      );
      process.exitCode = 1;
    });
}
