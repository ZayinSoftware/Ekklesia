import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const packageDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixtureDirectory = path.join(packageDirectory, "tests", "browser-boundary");
const typescript = path.join(packageDirectory, "node_modules", ".bin", "tsc");

async function typecheck(project: string): Promise<{ code: number; output: string }> {
  try {
    await run(typescript, ["--noEmit", "--project", path.join(fixtureDirectory, project)]);
    return { code: 0, output: "" };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, output: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
  }
}

/**
 * The design packages are consumed by module UI, so they inherit ADR 0024's browser boundary
 * exactly: importing them must not make Node's global declarations visible to browser-only code.
 *
 * Tested the way a module author experiences it — a real compile under the exact project a module
 * uses for UI source (`browser-react.json`, `"types": []`) — rather than by inspecting the
 * dependency graph, because the leak ADR 0024 found was a *type graph* leak that no dependency list
 * would have shown.
 */
describe("design package browser boundary", () => {
  it("compiles supported module UI source that imports both design packages", async () => {
    const result = await typecheck("tsconfig.supported.json");

    expect(result.output).toBe("");
    expect(result.code).toBe(0);
  }, 60_000);

  it("refuses Node globals in UI source that imports the design packages", async () => {
    const result = await typecheck("tsconfig.node-global.json");

    expect(result.code).not.toBe(0);
    expect(result.output).toContain("Cannot find name 'process'");
    expect(result.output).toContain("node-global.tsx");
  }, 60_000);
});
