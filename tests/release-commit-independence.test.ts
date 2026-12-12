import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  applyVersionBump,
  developmentLineOf,
  formatVersion,
  parseVersion,
} from "../scripts/release-version.ts";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The release workflow runs `pnpm verify` on the release commit, whose files say the version being
 * released, while main's say its line's development version (ADR 0082). Release tests that quietly assumed the checkout was still at the old version failed
 * there (the first real dry run) while passing on every pull request and on `main`.
 *
 * This runs the release suites inside a copy of this tree that really is a release commit, made the way
 * the workflow makes it (the same version edit, to the next patch), so that class of mistake fails a pull
 * request instead of a release.
 */

const execFileAsync = promisify(execFile);
const SUITES = [
  "tests/release.test.ts",
  "tests/release-version.test.ts",
  "tests/release-workflow.test.ts",
];
/** What those suites read besides themselves: nothing under a package's source, only its manifest. */
const PREFIXES = ["scripts/", "tests/", ".github/", "packages/typescript-config/"];
const FILES = [
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "vitest.config.ts",
  "tsconfig.json",
  "deploy/README.md",
  // The release authorization's one definition, which the release tool signs and verifies (R5a).
  "deploy/scripts/release-authorization.mjs",
  "deploy/scripts/github-release.mjs",
  "packages/contracts/src/versions.ts",
];

const scratch: string[] = [];
afterAll(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

async function releaseShapedCopy(): Promise<{ directory: string; from: string; to: string }> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-release-shaped-"));
  scratch.push(directory);
  const { stdout } = await execFileAsync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: repositoryRoot, maxBuffer: 64 * 1024 * 1024 },
  );
  for (const file of stdout.split("\0").filter(Boolean)) {
    const wanted =
      PREFIXES.some((prefix) => file.startsWith(prefix)) ||
      FILES.includes(file) ||
      file.endsWith("/package.json");
    if (!wanted || file.includes("node_modules") || file.startsWith("tests/fixtures/native"))
      continue;
    await mkdir(path.join(directory, path.dirname(file)), { recursive: true });
    await cp(path.join(repositoryRoot, file), path.join(directory, file));
  }
  await symlink(path.join(repositoryRoot, "node_modules"), path.join(directory, "node_modules"));
  await execFileAsync("git", ["init", "--quiet"], { cwd: directory });
  const from = String(
    JSON.parse(await readFile(path.join(directory, "package.json"), "utf8")).version,
  );
  // Main states its line's development version (ADR 0082); a release of that line is `<line>.<n>`.
  const line = developmentLineOf(from);
  const parsed = line === undefined ? parseVersion(from) : parseVersion(`${line}.0`);
  if (parsed === undefined) throw new Error(`The tree's version ${from} is not a version.`);
  const to = formatVersion({ ...parsed, patch: parsed.patch + 1 });
  // The workflow's own version edit: afterwards this tree is exactly what a release commit's is.
  await applyVersionBump(directory, to);
  return { directory, from, to };
}

// The nested run repeats three whole suites while the rest of the root run shares the runner: it takes
// 150 to 200 s on a typical GitHub runner and about half as long again on a slow one, where a 240 s limit
// failed correct merge-queue runs (issue #200). 420 s stays inside the `verify` job's own 15 minutes, so
// a hang still fails the run.
describe("the release suites on a release commit", () => {
  it("pass in a tree whose files already say the next version, exactly as they do on main", async () => {
    const { directory, from, to } = await releaseShapedCopy();
    expect(to).not.toBe(from);
    expect(JSON.parse(await readFile(path.join(directory, "package.json"), "utf8")).version).toBe(
      to,
    );
    const vitest = path.join(repositoryRoot, "node_modules", ".bin", "vitest");
    let output = "";
    try {
      const result = await execFileAsync(vitest, ["run", ...SUITES], {
        cwd: directory,
        env: { ...(process.env as Record<string, string>), CI: "true", NO_COLOR: "1" },
        maxBuffer: 64 * 1024 * 1024,
      });
      output = result.stdout + result.stderr;
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string };
      output = `${failure.stdout ?? ""}${failure.stderr ?? ""}`;
      throw new Error(
        `The release suites fail on a release commit (${from} -> ${to}):\n${output
          .split("\n")
          .filter((line) => /FAIL|×|Error/u.test(line))
          .slice(0, 20)
          .join("\n")}`,
      );
    }
    expect(output).toMatch(/Test Files\s+3 passed \(3\)/u);
    expect(output).not.toMatch(/failed/u);
  }, 420_000);
});
