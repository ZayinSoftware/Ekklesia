import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { IMPORT_SAFETY_TEST_TIMEOUT_MS } from "./support/import-safety.js";

const poolConstructor = vi.hoisted(() => vi.fn());

vi.mock("pg", () => ({ Pool: poolConstructor }));

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const valid = ["--email", "owner@example.org", "--reason", "lost-access", "--operator", "Pat"];

/**
 * The owner's terminal reset command (ADR 0117): its arguments, its terminal rule, and where it may
 * be reached from, without a process or a database. The reset itself, on real PostgreSQL and at a
 * real terminal, is proved by `core/tests/owner-password-reset.integration.ts` and
 * `apps/api/tests/owner-password-reset.integration.ts`.
 */
describe("reset-owner-password CLI", () => {
  it(
    "does not read DATABASE_URL, connect, or prompt merely by importing the module",
    async () => {
      const previous = process.env.DATABASE_URL;
      delete process.env.DATABASE_URL;
      try {
        await expect(import("../src/cli/reset-owner-password.js")).resolves.toBeDefined();
        expect(poolConstructor).not.toHaveBeenCalled();
      } finally {
        if (previous !== undefined) process.env.DATABASE_URL = previous;
      }
    },
    IMPORT_SAFETY_TEST_TIMEOUT_MS,
  );

  it("takes the owner's address, a reason, and the operator, and nothing else (§1)", async () => {
    const { parseOwnerPasswordResetArguments } = await import("../src/cli/reset-owner-password.js");
    expect(parseOwnerPasswordResetArguments(["--", ...valid])).toEqual({
      email: "owner@example.org",
      operator: "Pat",
      reason: "lost-access",
    });
    expect(
      parseOwnerPasswordResetArguments([
        "--email",
        "owner@example.org",
        "--reason",
        "compromise",
        "--operator",
        "Pat",
      ]).reason,
    ).toBe("compromise");
    for (const argv of [
      [],
      ["--email", "owner@example.org", "--operator", "Pat"],
      ["--reason", "lost-access", "--operator", "Pat"],
      ["--email", "owner@example.org", "--reason", "lost-access"],
      ["--email", " ", "--reason", "lost-access", "--operator", "Pat"],
      [...valid, "--email", "other@example.org"],
      [...valid, "--account", "u_1"],
      [...valid, "extra"],
      ["--email", "owner@example.org", "--reason", "forgot", "--operator", "Pat"],
    ]) {
      expect(() => parseOwnerPasswordResetArguments(argv), argv.join(" ")).toThrow(
        /Usage: pnpm accounts:reset-owner-password|--operator <label> is required/u,
      );
    }
  });

  it("refuses a password given as an argument, without repeating it (§5)", async () => {
    const { parseOwnerPasswordResetArguments } = await import("../src/cli/reset-owner-password.js");
    for (const argv of [
      [...valid, "--password", "tangerine bicycle lantern harbor"],
      [...valid, "--password=tangerine bicycle lantern harbor"],
    ]) {
      let message = "";
      try {
        parseOwnerPasswordResetArguments(argv);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain("--password is not supported");
      expect(message).not.toContain("tangerine");
    }
  });

  it("reads the password only from a terminal (§5)", async () => {
    const { requireTerminal } = await import("../src/cli/reset-owner-password.js");
    expect(() => requireTerminal(false)).toThrow(/only from a terminal/u);
    expect(() => requireTerminal(true)).not.toThrow();
  });

  it("reads no environment variable for the password, and no pipe (§5)", async () => {
    const source = await readFile(
      new URL("../src/cli/reset-owner-password.ts", import.meta.url),
      "utf8",
    );
    const environmentReads = [...source.matchAll(/process\.env\.([A-Z_]+)/gu)].map(
      (match) => match[1],
    );
    expect(environmentReads).toEqual(["DATABASE_URL"]);
    expect(source).not.toMatch(/process\.env\[/u);
    // The shared prompt is always interactive here: its pipe reader is never used.
    expect(source).toContain("interactive: true");
  });

  it("is reachable from no HTTP route: nothing in the API imports the reset (§3)", async () => {
    const files: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      for (const item of await readdir(directory, { withFileTypes: true })) {
        const full = path.join(directory, item.name);
        if (item.isDirectory()) await walk(full);
        else if (item.name.endsWith(".ts")) files.push(full);
      }
    };
    await walk(path.join(root, "apps", "api", "src"));
    for (const file of files) {
      const text = await readFile(file, "utf8");
      expect(text, path.relative(root, file)).not.toMatch(
        /owner-password-reset|resetOwnerPassword|reset-owner-password/u,
      );
    }
    // Nor does Core's public identity entry point offer it.
    const index = await readFile(path.join(root, "core", "src", "identity", "index.ts"), "utf8");
    expect(index).not.toContain("owner-password-reset");
  });
});
