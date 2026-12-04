import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every integration suite's `afterAll` that drops its databases has its own 120-second timeout
 * (issue #230), not the configuration's 30-second `hookTimeout`. Each `DROP DATABASE … WITH (FORCE)`
 * forces an immediate checkpoint, which flushes everything written since the last one, so a burst of
 * drops can outlast 30 seconds while other jobs load the same disk. Every test can pass and the run
 * still fail.
 *
 * The longer limit is scoped to those hooks alone: every other hook keeps the configuration's
 * 30 seconds, so a hook that hangs for another reason still fails fast. This test holds every such
 * hook, including one in a suite added later, to exactly that limit.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const searched = ["apps", "core", "packages", "scripts", "surfaces", "tests"];
const skipped = new Set(["node_modules", "dist", "coverage", ".turbo"]);

async function integrationSuites(directory: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await readdir(path.join(root, directory), { withFileTypes: true }).catch(
    () => [],
  );
  for (const entry of entries) {
    const relative = path.join(directory, entry.name);
    if (entry.isDirectory() && !skipped.has(entry.name)) {
      found.push(...(await integrationSuites(relative)));
    } else if (entry.isFile() && entry.name.endsWith(".integration.ts")) {
      found.push(relative);
    }
  }
  return found;
}

interface TeardownHook {
  readonly suite: string;
  readonly line: number;
  readonly closing: string;
}

/** Each top-level `afterAll(` whose body drops a database, with the line that closes it. */
function teardownHooks(suite: string, source: string): TeardownHook[] {
  const hooks: TeardownHook[] = [];
  for (const match of source.matchAll(/^afterAll\(/gmu)) {
    const start = match.index ?? 0;
    const end = source.indexOf("\n}", start);
    if (end < 0) continue;
    const closingEnd = source.indexOf("\n", end + 1);
    const closing = source.slice(end + 1, closingEnd < 0 ? undefined : closingEnd);
    if (/drop\w*Database\(/u.test(source.slice(start, end))) {
      hooks.push({ suite, line: source.slice(0, start).split("\n").length, closing });
    }
  }
  return hooks;
}

describe("integration suites' database teardown hooks (#230)", () => {
  it("each has its own 120-second timeout", async () => {
    const suites = (await Promise.all(searched.map(integrationSuites))).flat().sort();
    const hooks: TeardownHook[] = [];
    for (const suite of suites) {
      hooks.push(...teardownHooks(suite, await readFile(path.join(root, suite), "utf8")));
    }
    // Not vacuous: the suites drop their databases in dozens of hooks.
    expect(hooks.length).toBeGreaterThanOrEqual(50);
    const without = hooks
      .filter((hook) => hook.closing !== "}, 120_000);")
      .map((hook) => `${hook.suite}:${hook.line} closes with "${hook.closing}"`);
    expect(without).toEqual([]);
  });

  it("leaves every other hook the configuration's 30 seconds", async () => {
    const config = await readFile(
      path.join(root, "vitest.migrations.integration.config.ts"),
      "utf8",
    );
    expect(config).toContain("hookTimeout: 30_000,");
  });
});
