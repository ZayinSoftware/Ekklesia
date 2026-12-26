import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import {
  applyVersionBump,
  compareVersions,
  DEVELOPMENT_TARGET_FILE,
  developmentLineOf,
  developmentVersionOf,
  highestVersion,
  parseVersion,
  readDevelopmentTarget,
  requestedVersionProblems,
  VersionEditError,
  versionedTreeProblems,
} from "../scripts/release-version.ts";
import { copyVersionedFiles, repositoryRoot } from "./release-test-support.ts";

describe("release versions", () => {
  it("accepts only MAJOR.MINOR.PATCH", () => {
    expect(parseVersion("0.2.8")).toEqual({ major: 0, minor: 2, patch: 8 });
    for (const bad of [
      "v0.2.8",
      "0.2",
      "0.2.8.1",
      "0.2.8-rc.1",
      "0.2.8+build",
      "01.2.3",
      "0.02.3",
      "0.2.-1",
      " 0.2.8",
      "",
      "latest",
      "99999999999999999999.0.0",
    ]) {
      expect(parseVersion(bad), bad).toBeUndefined();
    }
    expect(parseVersion(8)).toBeUndefined();
  });

  it("orders versions numerically, not as text", () => {
    expect(compareVersions(parseVersion("0.2.10")!, parseVersion("0.2.9")!)).toBeGreaterThan(0);
    expect(highestVersion(["0.2.9", "0.2.10", "junk", "0.1.99"])).toBe("0.2.10");
    expect(highestVersion([])).toBeUndefined();
  });
});

describe("which version may be released", () => {
  // The real state when this was written: v0.2.7 is tagged but was never published, and main develops
  // the 0.2 line (`0.2.0-development`, ADR 0082).
  const known = {
    published: ["0.2.0", "0.2.5", "0.2.6"],
    tags: ["0.1.2", "0.2.0", "0.2.5", "0.2.6", "0.2.7"],
  };

  it("accepts the next patch of main's line after its highest tag, even one never published", () => {
    expect(requestedVersionProblems("0.2.8", known, "0.2")).toEqual([]);
  });

  it("takes the released versions from tags and the registry, never from main's files", () => {
    // Main's own version is only its line: 0.2.10 released elsewhere makes 0.2.11 next.
    expect(
      requestedVersionProblems("0.2.11", { published: ["0.2.10"], tags: ["0.2.10"] }, "0.2"),
    ).toEqual([]);
  });

  it("accepts the first release of a line a reviewed change prepared, and of a new repository", () => {
    expect(requestedVersionProblems("0.3.0", known, "0.3")).toEqual([]);
    expect(requestedVersionProblems("1.0.0", known, "1.0")).toEqual([]);
    expect(requestedVersionProblems("0.1.0", { published: [], tags: [] }, "0.1")).toEqual([]);
  });

  it("refuses an invalid version without guessing", () => {
    expect(requestedVersionProblems("v0.2.8", known, "0.2")[0]).toMatch(/not a release version/u);
    expect(requestedVersionProblems("0.2.8-rc.1", known, "0.2")[0]).toMatch(
      /not a release version/u,
    );
  });

  it("refuses when main states no development version, so its line is unknown", () => {
    expect(requestedVersionProblems("0.2.8", known, undefined)[0]).toMatch(
      /main does not state a development version/u,
    );
  });

  it("refuses a version that already has a tag, and one that is already published", () => {
    expect(requestedVersionProblems("0.2.7", known, "0.2")[0]).toMatch(/already exists as a tag/u);
    expect(requestedVersionProblems("0.2.6", known, "0.2")[0]).toMatch(/already exists as a tag/u);
    expect(
      requestedVersionProblems("0.2.9", { published: ["0.2.9"], tags: ["0.2.8"] }, "0.2")[0],
    ).toMatch(/already exists as a published package version/u);
  });

  it("refuses a version outside main's line: a new line is a reviewed change", () => {
    expect(requestedVersionProblems("0.3.0", known, "0.2")[0]).toMatch(/not in the 0\.2 line/u);
    expect(requestedVersionProblems("1.0.0", known, "0.2")[0]).toMatch(/release:set-line/u);
    // A line prepared but not yet released does not let the old line release below it.
    expect(requestedVersionProblems("0.2.8", known, "0.3")[0]).toMatch(/not in the 0\.3 line/u);
  });

  it("refuses a downgrade, even into main's line", () => {
    expect(requestedVersionProblems("0.2.3", known, "0.2")[0]).toMatch(
      /not above the latest known version 0\.2\.7/u,
    );
    expect(
      requestedVersionProblems(
        "0.2.8",
        { published: ["0.3.0"], tags: ["0.2.7", "0.3.0"] },
        "0.2",
      )[0],
    ).toMatch(/not above the latest known version 0\.3\.0/u);
  });

  it("refuses to skip ahead, so a typo cannot waste a version", () => {
    expect(requestedVersionProblems("0.2.80", known, "0.2")[0]).toMatch(
      /next release of the 0\.2 line is 0\.2\.8/u,
    );
    expect(requestedVersionProblems("0.2.9", known, "0.2")[0]).toMatch(
      /Skipping versions is refused/u,
    );
    expect(requestedVersionProblems("0.3.1", known, "0.3")[0]).toMatch(/is 0\.3\.0, not 0\.3\.1/u);
  });

  it("counts a published version that has no tag as existing", () => {
    expect(
      requestedVersionProblems("0.2.8", { published: ["0.2.8"], tags: ["0.2.7"] }, "0.2")[0],
    ).toMatch(/already exists/u);
  });

  it("reads a development line, and only from a development version", () => {
    expect(developmentLineOf("0.2.0-development")).toBe("0.2");
    expect(developmentLineOf("1.0.0-development")).toBe("1.0");
    for (const other of ["0.2.10", "0.2.1-development", "0.2.0-dev", "0.2.0-development.1", 3]) {
      expect(developmentLineOf(other), String(other)).toBeUndefined();
    }
    expect(developmentVersionOf("0.3")).toBe("0.3.0-development");
    expect(() => developmentVersionOf("0.3.0")).toThrow(VersionEditError);
  });
});

describe("the version edit", () => {
  let scratch: string;
  let baseVersion: string;

  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-release-version-"));
  });
  afterAll(async () => {
    await rm(scratch, { force: true, recursive: true });
  });

  async function fresh(name: string): Promise<string> {
    const directory = path.join(scratch, name);
    await copyVersionedFiles(directory);
    baseVersion = String(
      JSON.parse(await readFile(path.join(directory, "package.json"), "utf8")).version,
    );
    return directory;
  }

  it("states one version in every versioned file: main's development version, or a release commit's", async () => {
    // ADR 0082: main states its line's development version; only a release commit states a release.
    const root = await fresh("main");
    expect(developmentLineOf(baseVersion) ?? parseVersion(baseVersion)).toBeDefined();
    expect(await versionedTreeProblems(root, baseVersion)).toEqual([]);
    const readme = await readFile(path.join(repositoryRoot, "deploy/README.md"), "utf8");
    expect(readme).not.toMatch(/--build-arg VERSION=\d/u);
  });

  it("sets the version in exactly the platform's package files and the fixture, and nothing else", async () => {
    const root = await fresh("real");
    const result = await applyVersionBump(root, "9.9.9");
    expect(result.from).toBe(baseVersion);
    expect([...result.changed]).toEqual([
      "apps/api/package.json",
      "apps/setup/package.json",
      "core/package.json",
      "package.json",
      "packages/contracts/package.json",
      "packages/design-tokens/package.json",
      "packages/module-database/package.json",
      "packages/module-pack/package.json",
      "packages/module-sdk/package.json",
      "packages/module-ui-build/package.json",
      "packages/module-ui-host/package.json",
      "packages/module-ui-sdk/package.json",
      "packages/setup-link/package.json",
      "packages/typescript-config/package.json",
      "packages/ui/package.json",
      "surfaces/setup/package.json",
      "surfaces/shell/package.json",
      "tests/fixtures/standalone-module/package.json",
    ]);
    expect(await versionedTreeProblems(root, "9.9.9")).toEqual([]);
  });

  it("moves every public package, the root, and nothing that versions on its own", async () => {
    const root = await fresh("scope");
    await applyVersionBump(root, "9.9.9");
    for (const entry of PUBLIC_PACKAGES) {
      const manifest = JSON.parse(
        await readFile(path.join(root, entry.directory, "package.json"), "utf8"),
      );
      expect(manifest.version, entry.name).toBe("9.9.9");
    }
    const template = JSON.parse(
      await readFile(path.join(root, "templates/module/package.json"), "utf8"),
    );
    expect(template.version).not.toBe("9.9.9");
    const fixture = JSON.parse(
      await readFile(path.join(root, "tests/fixtures/standalone-module/package.json"), "utf8"),
    );
    expect(fixture.version).not.toBe("9.9.9");
  });

  it("keeps internal dependencies consistent: workspace ranges stay, the fixture names the new train", async () => {
    const root = await fresh("deps");
    const before = await readFile(path.join(root, "packages/module-pack/package.json"), "utf8");
    await applyVersionBump(root, "9.9.9");
    const after = await readFile(path.join(root, "packages/module-pack/package.json"), "utf8");
    // Only the version line differs: every `workspace:` range is untouched.
    expect(after.replace('"version": "9.9.9"', `"version": "${baseVersion}"`)).toBe(before);
    const fixture = JSON.parse(
      await readFile(path.join(root, "tests/fixtures/standalone-module/package.json"), "utf8"),
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const ranges = { ...fixture.dependencies, ...fixture.devDependencies };
    const train = Object.entries(ranges).filter(([name]) => name.startsWith("@ekklesia/"));
    expect(train.length).toBeGreaterThanOrEqual(7);
    for (const [name, range] of train) expect(range, name).toMatch(/^\^?9\.9\.9$/u);
    // The exact packager pin stays exact; the caret ranges stay caret ranges.
    expect(ranges["@ekklesia/module-pack"]).toBe("9.9.9");
    expect(ranges["@ekklesia/module-sdk"]).toBe("^9.9.9");
  });

  it("needs no lockfile change: the lockfile spells no platform version, and workspace: ranges stay", async () => {
    const current = String(
      JSON.parse(await readFile(path.join(repositoryRoot, "package.json"), "utf8")).version,
    );
    const lock = await readFile(path.join(repositoryRoot, "pnpm-lock.yaml"), "utf8");
    // A workspace package appears in the lockfile as a link, never with its own version.
    expect(lock).not.toMatch(
      new RegExp(
        `'?@ekklesia/[a-z-]+'?:\\s*\\n\\s+specifier: \\^?${current.replaceAll(".", "\\.")}`,
        "u",
      ),
    );
    const root = await fresh("lock");
    const { changed } = await applyVersionBump(root, "9.9.9");
    expect(changed.some((file) => file.includes("lock"))).toBe(false);
  });

  it("refuses, before writing anything, a package whose version drifted", async () => {
    const root = await fresh("drift");
    const file = path.join(root, "packages/ui/package.json");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(`"version": "${baseVersion}"`, '"version": "0.0.1"'),
    );
    const rootBefore = await readFile(path.join(root, "package.json"), "utf8");
    await expect(applyVersionBump(root, "9.9.9")).rejects.toBeInstanceOf(VersionEditError);
    await expect(applyVersionBump(root, "9.9.9")).rejects.toThrow(
      /@ekklesia\/ui .* is version 0\.0\.1/u,
    );
    expect(await readFile(path.join(root, "package.json"), "utf8")).toBe(rootBefore);
  });

  it("refuses a fixture range that is not the current version", async () => {
    const fixtureRoot = await fresh("range");
    const fixture = path.join(fixtureRoot, "tests/fixtures/standalone-module/package.json");
    await writeFile(
      fixture,
      (await readFile(fixture, "utf8")).replace(
        `"@ekklesia/ui": "^${baseVersion}"`,
        '"@ekklesia/ui": "^0.0.1"',
      ),
    );
    await expect(applyVersionBump(fixtureRoot, "9.9.9")).rejects.toThrow(
      /@ekklesia\/ui@\^0\.0\.1/u,
    );
  });

  it("refuses a version that is not a version, and a tree already at it", async () => {
    const root = await fresh("same");
    await expect(applyVersionBump(root, "v9")).rejects.toThrow(
      /not a release or development version/u,
    );
    await expect(applyVersionBump(root, baseVersion)).rejects.toThrow(/already at/u);
  });

  it("moves the development compatibility target with the line, and leaves it within a line", async () => {
    const root = await fresh("target");
    const line = developmentLineOf(baseVersion);
    const before = await readDevelopmentTarget(root);
    if (line !== undefined) {
      // Main's own target is a release of its line.
      expect(before?.startsWith(`${line}.`)).toBe(true);
    }
    const moved = await applyVersionBump(root, "7.4.0-development");
    expect(moved.changed).toContain(DEVELOPMENT_TARGET_FILE);
    expect(await readDevelopmentTarget(root)).toBe("7.4.0");
    expect(await versionedTreeProblems(root, "7.4.0-development")).toEqual([]);
    // A release edit never touches it: a release is checked as its own version.
    const released = await applyVersionBump(root, "7.4.3");
    expect(released.changed).not.toContain(DEVELOPMENT_TARGET_FILE);
    expect(await readDevelopmentTarget(root)).toBe("7.4.0");
  });

  it("refuses a development tree whose target is not a release of its line", async () => {
    const root = await fresh("bad-target");
    await applyVersionBump(root, "7.4.0-development");
    const file = path.join(root, DEVELOPMENT_TARGET_FILE);
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(
        'const DEVELOPMENT_COMPATIBILITY_TARGET = "7.4.0";',
        'const DEVELOPMENT_COMPATIBILITY_TARGET = "7.5.0";',
      ),
    );
    expect((await versionedTreeProblems(root, "7.4.0-development")).join("\n")).toMatch(
      /development compatibility target 7\.5\.0, not a release of the 7\.4 line/u,
    );
  });

  it("moves the development line for a reviewed change preparing a new minor line, and back from a release", async () => {
    const root = await fresh("line");
    const moved = await applyVersionBump(root, "0.3.0-development");
    expect(moved.from).toBe(baseVersion);
    expect(await versionedTreeProblems(root, "0.3.0-development")).toEqual([]);
    const fixture = JSON.parse(
      await readFile(path.join(root, "tests/fixtures/standalone-module/package.json"), "utf8"),
    ) as { devDependencies: Record<string, string> };
    expect(fixture.devDependencies["@ekklesia/module-pack"]).toBe("0.3.0-development");
    // A release commit's tree (an exact version) is edited the same way.
    await applyVersionBump(root, "0.3.0");
    expect(await versionedTreeProblems(root, "0.3.0")).toEqual([]);
  });

  it("detects an inconsistent tree: one package left behind", async () => {
    const root = await fresh("inconsistent");
    await applyVersionBump(root, "9.9.9");
    const file = path.join(root, "packages/contracts/package.json");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace('"version": "9.9.9"', `"version": "${baseVersion}"`),
    );
    const problems = await versionedTreeProblems(root, "9.9.9");
    expect(problems.join("\n")).toMatch(/@ekklesia\/contracts is version/u);
  });
});
