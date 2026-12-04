import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REVIEW_HOST_ACTIONS } from "../src/access-protocol.js";
import { REVIEW_GUIDE_SECTION, reviewCommands } from "../src/browser/review-commands.js";

/**
 * The permission-record commands a review item offers to copy (task 19d, ADR 0093 §2, ADR 0097
 * design §3.17): fixed templates, one validated permission id that can never be read as an option,
 * no quoted or escaped form of anything else, and templates held to the files that define the
 * commands, so the page can never drift from what a host operator can actually run.
 */

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (file: string) => readFile(path.join(repository, file), "utf8");
const words = (text: string) => text.replace(/\s+/gu, " ").trim();

const MODE = {
  "accept-expansion": "--accept-expansion",
  reactivate: "--reactivate",
  "start-fresh": "--start-fresh",
} as const;

describe("the review command templates", () => {
  it("are exactly the reference deployment's and the source checkout's, dry run and change, for each action", () => {
    expect(reviewCommands("example.boards.edit", "reactivate")).toEqual({
      dryRun: {
        deployment:
          "docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --permission example.boards.edit --dry-run",
        sourceCheckout: "pnpm permissions:reactivate -- --permission example.boards.edit --dry-run",
      },
      run: {
        deployment:
          "docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --permission example.boards.edit",
        sourceCheckout: "pnpm permissions:reactivate -- --permission example.boards.edit",
      },
    });
    expect(reviewCommands("example.boards.edit", "start-fresh")?.run).toEqual({
      deployment:
        "docker compose run --rm migrations node core/dist/cli/permission-records.js --start-fresh --permission example.boards.edit",
      sourceCheckout: "pnpm permissions:start-fresh -- --permission example.boards.edit",
    });
    expect(reviewCommands("signage.publish", "accept-expansion")?.dryRun).toEqual({
      deployment:
        "docker compose run --rm migrations node core/dist/cli/permission-records.js --accept-expansion --permission signage.publish --dry-run",
      sourceCheckout: "pnpm permissions:accept-expansion -- --permission signage.publish --dry-run",
    });
    const commands = reviewCommands("example.boards.edit", "reactivate");
    expect(Object.isFrozen(commands)).toBe(true);
    expect(Object.isFrozen(commands?.dryRun)).toBe(true);
    expect(Object.isFrozen(commands?.run)).toBe(true);
  });

  it("put the id only after --permission, and nothing but the id and fixed words", () => {
    for (const action of REVIEW_HOST_ACTIONS) {
      const commands = reviewCommands("a1.b-2.c3", action);
      for (const [command, mode] of [
        [commands?.dryRun.deployment, MODE[action]],
        [commands?.run.deployment, MODE[action]],
        // The pnpm script carries the mode itself.
        [commands?.dryRun.sourceCheckout, `permissions:${action}`],
        [commands?.run.sourceCheckout, `permissions:${action}`],
      ] as const) {
        const parts = (command ?? "").split(" ");
        expect(parts.filter((word) => word.includes("a1.b-2.c3"))).toEqual(["a1.b-2.c3"]);
        expect(parts[parts.indexOf("a1.b-2.c3") - 1]).toBe("--permission");
        expect(parts).toContain(mode);
      }
    }
  });

  it("match package.json's scripts, the operator guide, and the command's own argument rules", async () => {
    const scripts = (JSON.parse(await read("package.json")) as { scripts: Record<string, string> })
      .scripts;
    for (const action of REVIEW_HOST_ACTIONS) {
      // The pnpm script runs the same command with the same mode flag.
      expect(scripts[`permissions:${action}`]).toMatch(
        new RegExp(`core/dist/cli/permission-records\\.js ${MODE[action]}$`, "u"),
      );
    }
    const guide = words(await read("deploy/README.md"));
    for (const section of new Set(Object.values(REVIEW_GUIDE_SECTION))) {
      expect(guide).toContain(`### ${section}`);
    }
    // The guide gives each command, with `--permission <id>`, and its dry run.
    for (const action of REVIEW_HOST_ACTIONS) {
      const commands = reviewCommands("PLACEHOLDER.id", action);
      const deployment = commands?.run.deployment.replace("PLACEHOLDER.id", "<id>") ?? "";
      if (action === "reactivate") {
        // The guide gives reactivation's selection as a choice: --core, --module <id>, or
        // --permission <id>.
        expect(guide).toContain(
          "docker compose run --rm migrations node core/dist/cli/permission-records.js --reactivate --core --dry-run",
        );
        expect(guide).toContain("or one (--permission <id>)");
      } else {
        expect(guide).toContain(deployment);
        expect(guide).toContain(`${deployment} --dry-run`);
      }
    }
    // The command's usage and its flags.
    const cli = await read("core/src/cli/permission-records.ts");
    for (const action of REVIEW_HOST_ACTIONS) {
      expect(cli).toContain(`pnpm permissions:${action} -- --permission <permission-id>`);
    }
    expect(cli).toContain('flag === "--permission" || flag === "--module"');
    expect(cli).toContain('flag === "--dry-run"');
    // It tolerates the `--` pnpm passes through.
    expect(cli).toContain('flag !== "--"');
  });
});

describe("a permission id in a command", () => {
  it.each([
    ["empty", ""],
    ["one segment", "boards"],
    ["a leading hyphen", "-rf.x"],
    ["a leading double hyphen", "--dry-run"],
    ["an upper-case letter", "Example.boards"],
    ["a space", "example.boards edit"],
    ["a newline", "example.boards\nedit"],
    ["a single quote", "example.boards'"],
    ["a dollar", "example.$boards"],
    ["a semicolon", "example.boards;rm"],
    ["a backtick", "example.`id`"],
    ["a slash", "example.boards/edit"],
    ["an encoded dot", "example%2Eboards"],
    ["a non-ASCII letter", "exämple.boards"],
    ["a right-to-left mark", "example.boards‏"],
    ["too long", `a.${"b".repeat(159)}`],
  ])("is refused with %s: no command, and no quoted form", (_what, unsafe) => {
    for (const action of REVIEW_HOST_ACTIONS) {
      expect(reviewCommands(unsafe, action)).toBeUndefined();
    }
  });

  it("is refused when it isn't text, and for an action that isn't one of the three", () => {
    for (const value of [undefined, null, 1, {}, ["a.b"]]) {
      expect(reviewCommands(value, "reactivate")).toBeUndefined();
    }
    expect(reviewCommands("a.b", "delete" as never)).toBeUndefined();
  });
});
