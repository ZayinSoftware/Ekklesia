import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * Suites must not run on vitest's 5 s default: under `pnpm verify`'s parallelism on a shared CI runner,
 * beside other jobs, they fail correct tests at random, and each failure costs a full re-run. Two
 * kinds, two policies, each kept from being lowered or removed by accident:
 *
 * - suites that do real work (packing, verifying, spawning Git and bundlers): at least 30 s
 *   (issue #114), and for the root suite each hook too, since its hooks make and remove many Git
 *   repositories (issue #264);
 * - the surfaces' DOM suites, the shell's of which mounts the whole shell in happy-dom: at least 15 s
 *   for each test and each hook (issue #180).
 *
 * A limit must still exist and stay bounded, so a hang fails instead of holding the runner.
 */

const POLICIES = [
  { file: "vitest.config.ts", minimum: 30_000, hooks: true },
  { file: "core/vitest.config.ts", minimum: 30_000, hooks: false },
  { file: "packages/module-pack/vitest.config.ts", minimum: 30_000, hooks: false },
  { file: "surfaces/setup/vitest.config.ts", minimum: 15_000, hooks: true },
  { file: "surfaces/shell/vitest.config.ts", minimum: 15_000, hooks: true },
] as const;
const MAXIMUM_MS = 120_000;

function limit(source: string, option: "testTimeout" | "hookTimeout"): number | undefined {
  const value = new RegExp(`${option}:\\s*([0-9_]+)`, "u").exec(source)?.[1];
  return value === undefined ? undefined : Number(value.replaceAll("_", ""));
}

describe("test timeouts on a shared CI runner", () => {
  it.each(POLICIES)("$file sets a per-test timeout of at least $minimum ms", async (policy) => {
    const source = await readFile(path.join(repositoryRoot, policy.file), "utf8");
    const test = limit(source, "testTimeout");
    expect(test, `${policy.file} must set testTimeout`).toBeDefined();
    expect(test, policy.file).toBeGreaterThanOrEqual(policy.minimum);
    expect(test, policy.file).toBeLessThanOrEqual(MAXIMUM_MS);
    if (policy.hooks) {
      const hook = limit(source, "hookTimeout");
      expect(hook, `${policy.file} must set hookTimeout`).toBeDefined();
      expect(hook, policy.file).toBeGreaterThanOrEqual(policy.minimum);
      expect(hook, policy.file).toBeLessThanOrEqual(MAXIMUM_MS);
    }
  });

  it("still catches a hang: no suite disables a timeout", async () => {
    for (const policy of POLICIES) {
      const source = await readFile(path.join(repositoryRoot, policy.file), "utf8");
      expect(source, policy.file).not.toMatch(/(?:test|hook)Timeout:\s*(?:0|Infinity|false)\b/u);
    }
  });
});
