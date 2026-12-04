import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const copies = [
  "packages/contracts/src/account-identifier-transport.ts",
  "packages/module-ui-sdk/src/account-identifier-transport.ts",
] as const;

/**
 * The Account identifier's rule and its URL form (ADR 0100, steps 273b and 273c) are one file held
 * by two packages: `@ekklesia/contracts` for servers, and the dependency-free
 * `@ekklesia/module-ui-sdk` for browsers, which may import nothing (ADR 0024). The copies must
 * never drift, or the browser and the server would disagree about which Account a link names.
 */
describe("the Account identifier transport file is one file", () => {
  it("is byte-identical in @ekklesia/contracts and @ekklesia/module-ui-sdk", async () => {
    const [contracts, moduleUi] = await Promise.all(
      copies.map((copy) => readFile(path.join(root, copy))),
    );
    expect(contracts?.length).toBeGreaterThan(0);
    expect(
      contracts?.equals(moduleUi ?? Buffer.alloc(0)),
      `${copies[1]} differs from ${copies[0]}`,
    ).toBe(true);
  });

  it("imports nothing, so either package may hold it", async () => {
    const source = await readFile(path.join(root, copies[0]), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/.*$/gmu, "");
    expect(code).not.toMatch(/^\s*(?:import|export)\s[^;]*?\sfrom\s/mu);
    expect(code).not.toMatch(/\b(?:require|import)\(/u);
    // Nothing only Node has, nothing lenient (`atob`), and nothing newer than older display browsers.
    for (const unavailable of ["Buffer", "atob", "btoa", "isWellFormed", "process", "globalThis"]) {
      expect(code, unavailable).not.toMatch(new RegExp(`\\b${unavailable}\\b`, "u"));
    }
  });
});
