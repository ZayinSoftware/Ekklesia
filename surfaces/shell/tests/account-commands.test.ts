import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  accountStatusCommands,
  HOST_COMMAND_ACCOUNT_ID,
  isCommandSafeAccountId,
  OPERATOR_GUIDE_SECTION,
} from "../src/browser/account-commands.js";
import { waitPhrase } from "../src/browser/retry-wait.js";

/**
 * The host commands an Account's details offer to copy (task 19c, ADR 0097 design §3.17, §8 P11):
 * fixed templates, one validated identifier that can never be read as an option, no quoted or escaped
 * form of anything else, and templates held to the files that define the commands, so the page can
 * never drift from what a host operator can actually run.
 */

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file: string) => readFile(path.join(repository, file), "utf8");
const words = (text: string) => text.replace(/\s+/gu, " ").trim();

describe("the host command templates", () => {
  it("are exactly the reference deployment's and the source checkout's, for each change", () => {
    expect(accountStatusCommands("u_ann", "deactivate")).toEqual({
      deployment:
        "docker compose run --rm migrations node core/dist/cli/account-status.js --deactivate --account u_ann",
      sourceCheckout: "pnpm accounts:deactivate -- --account u_ann",
    });
    expect(accountStatusCommands("u_ann", "reactivate")).toEqual({
      deployment:
        "docker compose run --rm migrations node core/dist/cli/account-status.js --reactivate --account u_ann",
      sourceCheckout: "pnpm accounts:reactivate -- --account u_ann",
    });
    expect(Object.isFrozen(accountStatusCommands("u_ann", "deactivate"))).toBe(true);
  });

  it("put the id only after --account, as the last word", () => {
    for (const change of ["deactivate", "reactivate"] as const) {
      const commands = accountStatusCommands("0f3c9a12-7d1e:a.b_c", change);
      for (const command of Object.values(commands ?? {}) as string[]) {
        expect(command.endsWith(" --account 0f3c9a12-7d1e:a.b_c")).toBe(true);
        expect(command.split(" ").filter((word) => word.includes("0f3c9a12"))).toHaveLength(1);
      }
    }
  });

  it("match package.json's scripts, the operator guide, the identity guide, and the command's own usage", async () => {
    const scripts = (JSON.parse(await read("package.json")) as { scripts: Record<string, string> })
      .scripts;
    for (const change of ["deactivate", "reactivate"] as const) {
      // The pnpm script runs the same command with the same mode flag.
      expect(scripts[`accounts:${change}`]).toMatch(
        new RegExp(`core/dist/cli/account-status\\.js --${change}$`, "u"),
      );
    }
    const placeholder = "<account-id>";
    const deployment = accountStatusCommands("PLACEHOLDER", "deactivate")?.deployment.replace(
      "PLACEHOLDER",
      placeholder,
    );
    const source = (change: "deactivate" | "reactivate") =>
      accountStatusCommands("PLACEHOLDER", change)?.sourceCheckout.replace(
        "PLACEHOLDER",
        placeholder,
      );
    const operatorGuide = words(await read("deploy/README.md"));
    expect(operatorGuide).toContain(`**${OPERATOR_GUIDE_SECTION}**`);
    expect(operatorGuide).toContain(`\`${deployment}\` (or \`--reactivate\`)`);
    const identity = await read("docs/development/identity.md");
    expect(identity).toContain(deployment);
    expect(identity).toContain(source("deactivate"));
    expect(identity).toContain(source("reactivate"));
    // The command's usage and flags live in its argument rules (ADR 0100 §8, step 273c).
    const cli = await read("core/src/cli/account-arguments.ts");
    expect(cli).toContain(`${source("deactivate")}  |  ${source("reactivate")}`);
    // The command reads exactly these flags, and tolerates the `--` pnpm passes through.
    expect(cli).toContain('flag === "--account"');
    expect(cli).toContain('flag === "--deactivate" || flag === "--reactivate"');
    expect(cli).toContain('flag !== "--"');
  });
});

describe("an Account id in a command", () => {
  it("is used only when it begins with a letter or digit and holds nothing a shell reads", () => {
    for (const safe of [
      "u",
      "u_sam",
      "0f3c9a12-7d1e-4c55-9f43-2f8f4b6f0aff",
      "a.b:c-d_e",
      "Z9",
      `a${"b".repeat(127)}`,
    ]) {
      expect(isCommandSafeAccountId(safe), safe).toBe(true);
      expect(accountStatusCommands(safe, "deactivate"), safe).toBeDefined();
    }
  });

  it.each([
    ["empty", ""],
    ["a leading hyphen", "-rf"],
    ["a leading double hyphen", "--deactivate"],
    ["a leading dot", ".hidden"],
    ["a leading underscore", "_x"],
    ["a single quote", "o'brien"],
    ["a double quote", 'a"b'],
    ["a space", "a b"],
    ["a tab", "a\tb"],
    ["a newline", "a\nb"],
    ["a carriage return", "a\rb"],
    ["a NUL", "a\u0000b"],
    ["an escape", "a\u001bb"],
    ["DEL", "a\u007fb"],
    ["a dollar", "$HOME"],
    ["a dollar inside", "a$(id)"],
    ["a backtick", "a`id`"],
    ["a semicolon", "a;rm"],
    ["an ampersand", "a&b"],
    ["a pipe", "a|b"],
    ["a redirect", "a>b"],
    ["a glob", "a*"],
    ["a slash", "a/b"],
    ["a backslash", "a\\b"],
    ["a non-ASCII letter", "ünïcode"],
    ["a right-to-left mark", "a‏b"],
    ["too long", `a${"b".repeat(128)}`],
  ])("is refused with %s: no command, and no quoted form", (_what, unsafe) => {
    expect(isCommandSafeAccountId(unsafe)).toBe(false);
    expect(accountStatusCommands(unsafe, "deactivate")).toBeUndefined();
    expect(accountStatusCommands(unsafe, "reactivate")).toBeUndefined();
  });

  it("is never offered for an identifier just because the audit now records it (#267, ADR 0099 decision 8)", async () => {
    // Every Account identifier the audit writer's old rule refused and #267 records: auditable is not
    // command-safe, so none gets a command, and no quoted, escaped, or encoded form of one either.
    for (const id of [
      "-imported o'brien $id",
      `${String.fromCodePoint(0xa0)}a`,
      `a${String.fromCodePoint(0xa0)}`,
      "a b",
      `a${String.fromCodePoint(0x202e)}b`,
      `a${String.fromCodePoint(0x2028)}b`,
      `a${String.fromCodePoint(0x1b)}b`,
      `caf${String.fromCodePoint(0xe9)}`,
      `a${String.fromCodePoint(0xfffd)}b`,
      String.fromCodePoint(0x1f464).repeat(128),
      "a?b",
      "a#b",
      "%",
      "~",
      "$(id)",
      "a;b",
    ]) {
      expect(isCommandSafeAccountId(id), JSON.stringify(id)).toBe(false);
      expect(accountStatusCommands(id, "deactivate"), JSON.stringify(id)).toBeUndefined();
      expect(accountStatusCommands(id, "reactivate"), JSON.stringify(id)).toBeUndefined();
    }
    // The Dashboard builds no encoded command at all (ADR 0100 decision 7): the host operator names
    // such an Account by its encoded form, from its address, themselves.
    const source = await read("surfaces/shell/src/browser/account-commands.ts");
    expect(source).not.toMatch(/--(?:account|user-id|confirm-user-id|stream-account)-encoded/u);
  });

  it("is checked against the design's exact pattern, which nothing loosens", () => {
    expect(HOST_COMMAND_ACCOUNT_ID.source).toBe("^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$");
    expect(HOST_COMMAND_ACCOUNT_ID.flags).toBe("u");
    expect(isCommandSafeAccountId(123)).toBe(false);
    expect(isCommandSafeAccountId(undefined)).toBe(false);
  });
});

describe("a rate limit's wait, in words", () => {
  it.each([
    [600, "10 minutes"],
    [125, "3 minutes"],
    [61, "2 minutes"],
    [60, "1 minute"],
    [59, "59 seconds"],
    [2, "2 seconds"],
    [1, "1 second"],
  ])("%i seconds is %s", (seconds, phrase) => {
    expect(waitPhrase(seconds)).toBe(phrase);
  });
});
