import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");

/** Every tracked source file that could read a module's manifest, except the contracts that define the
 * versions and the tests that name them. */
function readers(): string[] {
  return execFileSync(
    "git",
    ["ls-files", "-z", "apps", "core", "packages", "surfaces", "scripts"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  )
    .split("\0")
    .filter((file) => /\.(?:ts|tsx|mjs|js)$/u.test(file))
    .filter((file) => !file.startsWith("packages/contracts/") && !file.includes("/tests/"));
}

describe("manifest versions", () => {
  it("are never compared with one version alone, so a later one keeps what an earlier one brought", () => {
    // `manifestVersion === 10` compiles, and silently treats a later module as one that declares
    // no scope types, no protection levels, and no account access. Ask `isClassifiedManifest`.
    const files = readers();
    expect(files).toContain("core/src/modules/discovery.ts");
    const comparing = files.filter((file) =>
      /manifestVersion\s*[!=]==?\s*(?:10|11)\b/u.test(readFileSync(path.join(root, file), "utf8")),
    );
    expect(comparing).toEqual([]);
  });
});
