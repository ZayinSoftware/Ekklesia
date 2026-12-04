import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { argumentExactness, argumentRefusal } from "../src/cli/exact-arguments.js";

const encoder = new TextEncoder();
const REPLACEMENT = String.fromCodePoint(0xfffd);
const bytes = (...values: number[]) => new Uint8Array(values);
const raw = (...args: readonly (string | Uint8Array)[]) =>
  args.map((arg) => (typeof arg === "string" ? encoder.encode(arg) : arg));
const unreadable = () => undefined;

describe("a host command's arguments (ADR 0100 decision 7, step 273a)", () => {
  it("accepts arguments that are exactly their raw bytes, after the runtime and its flags", () => {
    const args = ["--account", "a"];
    expect(
      argumentExactness(args, () => raw("node", "--env-file-if-exists=.env", "cli.js", ...args)),
    ).toBe("exact");
  });

  it("accepts arguments without U+FFFD where the raw bytes can't be read", () => {
    expect(argumentExactness(["--account", "a"], unreadable)).toBe("exact");
    expect(argumentExactness(["--account", "a"], () => raw("x"))).toBe("exact");
  });

  it("refuses U+FFFD typed as its own valid UTF-8, however the raw command line reads", () => {
    const args = ["--account", `a${REPLACEMENT}b`];
    // The bytes match, can't be read, or are too few: decision 7 refuses U+FFFD in every case.
    expect(argumentExactness(args, () => raw("node", "cli.js", ...args))).toBe("holds-replacement");
    expect(argumentExactness(args, unreadable)).toBe("holds-replacement");
    expect(argumentExactness(args, () => raw("x"))).toBe("holds-replacement");
  });

  it("refuses an argument Node substituted, whose raw bytes aren't valid UTF-8", () => {
    // `a`, 0xFF, `b`, as typed; Node gives it as `a`, U+FFFD, `b`.
    const args = ["--account", `a${REPLACEMENT}b`];
    expect(
      argumentExactness(args, () => raw("node", "cli.js", "--account", bytes(0x61, 0xff, 0x62))),
    ).toBe("substituted");
  });

  it("refuses CESU-8 surrogate bytes, which Node also substitutes", () => {
    const args = [`a${REPLACEMENT.repeat(3)}b`];
    expect(
      argumentExactness(args, () => raw("node", "cli.js", bytes(0x61, 0xed, 0xa0, 0x80, 0x62))),
    ).toBe("substituted");
  });

  it("refuses an argument that isn't its raw bytes even without U+FFFD, whatever the runtime did", () => {
    // Not something today's Node does; the raw check doesn't rely on how the runtime decodes.
    expect(
      argumentExactness(["--account", "a"], () => raw("node", "cli.js", "--account", "b")),
    ).toBe("substituted");
    expect(
      argumentExactness(["--account", "a"], () =>
        raw("node", "cli.js", "--account", bytes(0x61, 0xff)),
      ),
    ).toBe("substituted");
  });

  it("says why it refuses, naming what the argument couldn't name", () => {
    expect(argumentRefusal("exact", "an Account")).toBeUndefined();
    expect(argumentRefusal("substituted", "an Account")).toBe(
      "An argument isn't valid UTF-8, so it can't name an Account exactly. No changes were made.",
    );
    expect(argumentRefusal("holds-replacement", "a stream")).toBe(
      "An argument holds U+FFFD, the character a byte that isn't valid UTF-8 becomes, so it can't name a stream exactly. No changes were made.",
    );
  });

  it.runIf(process.platform === "linux")(
    "reads the real command line, as a host command run from a shell would",
    () => {
      const directory = mkdtempSync(path.join(tmpdir(), "ekklesia-exact-arguments-"));
      try {
        const script = path.join(directory, "probe.mjs");
        const module = pathToFileURL(path.resolve("src/cli/exact-arguments.ts")).href;
        writeFileSync(
          script,
          `const { argumentExactness } = await import(${JSON.stringify(module)});\nprocess.stdout.write(argumentExactness(process.argv.slice(2)));\n`,
        );
        const run = (argumentExpression: string) =>
          spawnSync(
            "bash",
            ["-c", `node --experimental-strip-types "${script}" --account "${argumentExpression}"`],
            { encoding: "utf8" },
          ).stdout;
        // The same on a host and in a container, under pnpm or not: nothing here depends on either.
        expect(run("$(printf 'a\\xffb')")).toBe("substituted");
        expect(run("$(printf 'a\\xef\\xbf\\xbdb')")).toBe("holds-replacement");
        expect(run("a")).toBe("exact");
      } finally {
        rmSync(directory, { force: true, recursive: true });
      }
    },
  );
});
