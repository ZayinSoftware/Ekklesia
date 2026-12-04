import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  dropEventInstallations,
  type EventInstallation,
  eventInstallation,
  insertLegacyUser,
  insertUser,
  rows,
} from "./support/event-installation.js";
import { ownerUrlFor } from "./support/restricted-database.js";

/**
 * The host commands that name an Account, as processes, against real PostgreSQL (ADR 0100, step
 * 273a): `core/dist/cli/bootstrap-platform-owner.js` and `core/dist/cli/account-status.js`. Each is run
 * from a shell, so an argument can carry bytes that aren't valid UTF-8, as an operator's terminal can.
 *
 * The regression (#273): the bootstrap command, given U+00A0 followed by `a`, made `a` the platform
 * owner. A literal argument with an invalid byte arrives as U+FFFD, naming another Account.
 *
 * ADR 0100 decision 7: a literal argument holding U+FFFD is refused, typed or substituted, however
 * the command was started. The documented invocations are `pnpm` scripts, and `pnpm` passes an
 * invalid byte on as U+FFFD's own valid bytes, so they are run through `pnpm` too.
 */

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** A database nothing answers on: a command that refuses its arguments never gets this far. */
const HOLDS_REPLACEMENT = /holds U\+FFFD, the character a byte that isn't valid UTF-8 becomes/u;
const UNREACHABLE = "postgresql://127.0.0.1:9/ekklesia";
const NBSP = "\\xc2\\xa0";

afterAll(dropEventInstallations);

describe("host commands name exactly the Account given (ADR 0100, step 273a)", () => {
  let install: EventInstallation;
  let owner: string;

  beforeAll(async () => {
    install = await eventInstallation("host-commands");
    owner = ownerUrlFor(install.url);
    await insertUser(install.runtime, "a");
    await insertLegacyUser(install, `${String.fromCodePoint(0xa0)}a`);
    await insertLegacyUser(install, `a${String.fromCodePoint(0xfffd)}b`);
    await insertUser(install.runtime, "second");
    // The bootstrap names only a verified Account (ADR 0038).
    await install.owner.query("UPDATE ekklesia_core_user SET email_verified = true");
  }, 120_000);
  afterAll(async () => install?.close());

  /** Runs a command from bash, so `$(printf …)` can put raw bytes in an argument. */
  const run = (script: string, args: string) =>
    spawnSync("bash", ["-c", `node "${path.join(dist, script)}" ${args}`], {
      encoding: "utf8",
      env: { DATABASE_URL: owner, NODE_ENV: "development", PATH: process.env.PATH ?? "" },
    });
  /** `events skip` for one stream, from bash, against this installation. */
  const events = (stream: string) =>
    spawnSync(
      "bash",
      [
        "-c",
        `node "${path.join(dist, "events.js")}" skip --module m --subscription s ${stream} --version 1 --operator t`,
      ],
      {
        encoding: "utf8",
        env: { DATABASE_URL: install.url, NODE_ENV: "development", PATH: process.env.PATH ?? "" },
      },
    );
  const owners = async () =>
    (
      await rows<{ hex: string }>(
        install.runtime,
        `SELECT encode(convert_to(user_id, 'UTF8'), 'hex') AS hex
           FROM ekklesia_core_platform_owner WHERE revoked_at IS NULL ORDER BY 1`,
      )
    ).map((row) => row.hex);
  const deactivated = async () =>
    (
      await rows<{ hex: string }>(
        install.runtime,
        "SELECT encode(convert_to(user_id, 'UTF8'), 'hex') AS hex FROM ekklesia_core_account_status ORDER BY 1",
      )
    ).map((row) => row.hex);

  it("refuses to bootstrap a value outside the contract, before any database work", async () => {
    const result = run(
      "bootstrap-platform-owner.js",
      `--user-id "${"a".repeat(129)}" --confirm-user-id "${"a".repeat(129)}"`,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/can't be used exactly as given/u);
    expect(await owners()).toEqual([]);
  });

  it("refuses an argument whose bytes aren't valid UTF-8, rather than read it as U+FFFD", async () => {
    // `a`, 0xFF, `b` would arrive as `a`, U+FFFD, `b`: another Account, which exists.
    const result = run(
      "bootstrap-platform-owner.js",
      `--user-id "$(printf 'a\\xffb')" --confirm-user-id "$(printf 'a\\xffb')"`,
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/isn't valid UTF-8/u);
    expect(await owners()).toEqual([]);
  });

  it("bootstraps exactly the Account named", async () => {
    const result = run("bootstrap-platform-owner.js", "--user-id a --confirm-user-id a");
    expect(result.status, result.stderr).toBe(0);
    expect(await owners()).toEqual(["61"]);
  });

  it("changes the status of exactly the Account named, never `a`, and records it (273b, #267)", async () => {
    // Before #267 the status change's record named a non-ASCII Account, which the writer refused,
    // so the change failed closed. It now changes exactly that Account, and `a` never.
    const off = run("account-status.js", `--deactivate --account "$(printf '${NBSP}a')"`);
    expect(off.status, off.stderr).toBe(0);
    expect(await deactivated()).toEqual(["c2a061"]);
    const records = await rows<{ action: string; subject: string; target: string }>(
      install.runtime,
      `SELECT action, encode(convert_to(subject_account_id, 'UTF8'), 'hex') AS subject,
              encode(convert_to(target_id, 'UTF8'), 'hex') AS target
         FROM ekklesia_core_security_audit WHERE action IN ('account.deactivated', 'account.reactivated')
        ORDER BY position`,
    );
    expect(records).toEqual([
      { action: "account.deactivated", subject: "c2a061", target: "c2a061" },
    ]);
    const on = run("account-status.js", `--reactivate --account "$(printf '${NBSP}a')"`);
    expect(on.status, on.stderr).toBe(0);
    expect(await deactivated()).toEqual([]);
  });

  it("refuses to change the status of a value outside the contract, changing nothing (ADR 0100)", async () => {
    const result = run("account-status.js", `--deactivate --account "${"a".repeat(129)}"`);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/The account identifier is not valid\./u);
    expect(await deactivated()).toEqual([]);
  });

  it("refuses a substituted byte, and completes an ASCII Account's change exactly as named", async () => {
    const substituted = run("account-status.js", `--deactivate --account "$(printf 'a\\xffb')"`);
    expect(substituted.status).not.toBe(0);
    expect(substituted.stderr).toMatch(/isn't valid UTF-8/u);
    expect(await deactivated()).toEqual([]);
    const plain = run("account-status.js", "--deactivate --account second");
    expect(plain.status, plain.stderr).toBe(0);
    expect(await deactivated()).toEqual(["7365636f6e64"]);
  });

  it("refuses an events command whose stream argument isn't valid UTF-8, before any database work", async () => {
    const result = events(`--stream "$(printf 'account:a\\xffb')"`);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/isn't valid UTF-8/u);
  });

  it("refuses U+FFFD typed as itself in every command, by decision 7, and changes nothing", async () => {
    // `a`, U+FFFD, `b` exists as an Account; a literal argument still can't name it (273c's encoded
    // option will).
    const typed = "$(printf 'a\\xef\\xbf\\xbdb')";
    const bootstrap = run(
      "bootstrap-platform-owner.js",
      `--user-id "${typed}" --confirm-user-id "${typed}"`,
    );
    expect(bootstrap.status).toBe(1);
    expect(bootstrap.stderr).toMatch(HOLDS_REPLACEMENT);
    const status = run("account-status.js", `--deactivate --account "${typed}"`);
    expect(status.status).toBe(1);
    expect(status.stderr).toMatch(HOLDS_REPLACEMENT);
    const stream = events(`--stream "account:${typed}"`);
    expect(stream.status).toBe(2);
    expect(stream.stderr).toMatch(HOLDS_REPLACEMENT);
    expect(await owners()).toEqual(["61"]);
    expect(await deactivated()).toEqual(["7365636f6e64"]);
  });
});

describe("the bootstrap makes exactly the Account named the owner, outside the writer's shared rule too, and shows it safely (#267)", () => {
  // Single use, so each case is its own installation. Before #267 the bootstrap's record named an
  // Account the writer refused, so it failed closed, and its success line was never printed for one.
  const bootstrapIn = async (label: string, id: string, args: string) => {
    const install = await eventInstallation(label);
    try {
      await insertUser(install.runtime, "a");
      await insertLegacyUser(install, id);
      await install.owner.query("UPDATE ekklesia_core_user SET email_verified = true");
      const result = spawnSync(
        "bash",
        ["-c", `node "${path.join(dist, "bootstrap-platform-owner.js")}" ${args}`],
        {
          encoding: "utf8",
          env: {
            DATABASE_URL: ownerUrlFor(install.url),
            NODE_ENV: "development",
            PATH: process.env.PATH ?? "",
          },
        },
      );
      const owners = await rows<{ user_id: string }>(
        install.runtime,
        "SELECT user_id FROM ekklesia_core_platform_owner WHERE revoked_at IS NULL",
      );
      const records = await rows<{ action: string; subject_account_id: string; target_id: string }>(
        install.runtime,
        "SELECT action, subject_account_id, target_id FROM ekklesia_core_security_audit WHERE action = 'platform_owner.grant'",
      );
      return { owners, records, result };
    } finally {
      await install.close();
    }
  };

  it("bootstraps the identifier the old contract trimmed, never `a`, by its literal form", async () => {
    const id = `${String.fromCodePoint(0xa0)}a`;
    const { owners, records, result } = await bootstrapIn(
      "bootstrap-nbsp",
      id,
      `--user-id "$(printf '${NBSP}a')" --confirm-user-id "$(printf '${NBSP}a')"`,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(owners).toEqual([{ user_id: id }]);
    expect(records).toEqual([
      { action: "platform_owner.grant", subject_account_id: id, target_id: id },
    ]);
    // Shown safely, with its encoded form to type back: never the raw U+00A0.
    expect(result.stdout).toBe(
      'Platform-owner bootstrap complete for user "[U+00A0]a" (encoded: wqBh).\n',
    );
  });

  it("bootstraps one holding a bidirectional control and an escape by its encoded form, and never puts either on the terminal", async () => {
    const id = `a${String.fromCodePoint(0x202e)}${String.fromCodePoint(0x1b)}[2Jb`;
    const encoded = Buffer.from(id, "utf8").toString("base64url");
    const { owners, records, result } = await bootstrapIn(
      "bootstrap-bidi",
      id,
      `--user-id-encoded ${encoded} --confirm-user-id-encoded ${encoded}`,
    );
    expect(result.status, result.stderr).toBe(0);
    expect(owners).toEqual([{ user_id: id }]);
    expect(records).toEqual([
      { action: "platform_owner.grant", subject_account_id: id, target_id: id },
    ]);
    expect(result.stdout).toBe(
      `Platform-owner bootstrap complete for user "a[U+202E][U+001B][2Jb" (encoded: ${encoded}).\n`,
    );
    // No control, format, or separator character reaches the terminal, in either stream.
    expect(`${result.stdout}${result.stderr}`.replaceAll("\n", "")).not.toMatch(
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u,
    );
  });
});

describe("the documented pnpm invocations refuse U+FFFD, which pnpm makes of an invalid byte (ADR 0100 decision 7, step 273a)", () => {
  let install: EventInstallation;
  let owner: string;
  let project: string;

  beforeAll(async () => {
    install = await eventInstallation("host-commands-pnpm");
    owner = ownerUrlFor(install.url);
    await insertLegacyUser(install, `a${String.fromCodePoint(0xfffd)}b`);
    await insertUser(install.runtime, "third");
    // The repository's own scripts, run by pnpm exactly as documented, without their build step.
    const scripts = (
      JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    const documented = [
      "accounts:deactivate",
      "authorization:bootstrap-owner",
      "events:retry",
      "events:skip",
    ];
    project = mkdtempSync(path.join(tmpdir(), "ekklesia-pnpm-arguments-"));
    writeFileSync(
      path.join(project, "package.json"),
      JSON.stringify({
        name: "pnpm-arguments",
        private: true,
        scripts: Object.fromEntries(
          documented.map((name) => {
            const script = scripts[name] ?? "";
            expect(script.startsWith("turbo run build && node "), name).toBe(true);
            return [
              name,
              script
                .replace("turbo run build && ", "")
                .replaceAll("core/dist/", `${path.join(root, "core/dist")}/`),
            ];
          }),
        ),
      }),
    );
  }, 120_000);
  afterAll(async () => {
    rmSync(project, { force: true, recursive: true });
    await install?.close();
  });

  /** `pnpm <script> -- <args>` from bash, as an operator types it. */
  const pnpm = (script: string, args: string, databaseUrl = UNREACHABLE) => {
    const execPath = process.env.npm_execpath;
    const launcher =
      execPath !== undefined && /\.[cm]?js$/u.test(execPath)
        ? `"${process.execPath}" "${execPath}"`
        : "pnpm";
    return spawnSync("bash", ["-c", `${launcher} --silent ${script} -- ${args}`], {
      cwd: project,
      encoding: "utf8",
      env: {
        DATABASE_URL: databaseUrl,
        HOME: process.env.HOME ?? tmpdir(),
        NODE_ENV: "development",
        PATH: process.env.PATH ?? "",
      },
    });
  };
  const statuses = async () =>
    (
      await rows<{ hex: string }>(
        install.runtime,
        "SELECT encode(convert_to(user_id, 'UTF8'), 'hex') AS hex FROM ekklesia_core_account_status ORDER BY 1",
      )
    ).map((row) => row.hex);

  // An invalid byte, which pnpm passes on as U+FFFD's own bytes, and U+FFFD typed as itself.
  const typedValues = ["a\\xffb", "a\\xef\\xbf\\xbdb"];

  it("refuses both in the status command, before any database work", async () => {
    for (const typed of typedValues) {
      const result = pnpm("accounts:deactivate", `--account "$(printf '${typed}')"`);
      expect(result.status, typed).toBe(1);
      expect(result.stderr, typed).toMatch(HOLDS_REPLACEMENT);
    }
    expect(await statuses()).toEqual([]);
  });

  it("refuses both in the bootstrap and the events commands, before any database work", () => {
    for (const typed of typedValues) {
      const bootstrap = pnpm(
        "authorization:bootstrap-owner",
        `--user-id "$(printf '${typed}')" --confirm-user-id "$(printf '${typed}')"`,
      );
      expect(bootstrap.status, typed).toBe(1);
      expect(bootstrap.stderr, typed).toMatch(HOLDS_REPLACEMENT);
      for (const command of ["events:retry", "events:skip"]) {
        const events = pnpm(
          command,
          `--module m --subscription s --stream "$(printf 'account:${typed}')" --version 1 --operator t`,
        );
        expect(events.status, `${command} ${typed}`).toBe(2);
        expect(events.stderr, `${command} ${typed}`).toMatch(
          /holds U\+FFFD, .* so it can't name a stream exactly/u,
        );
      }
    }
  });

  it("still runs every other argument exactly, through pnpm", async () => {
    const result = pnpm("accounts:deactivate", "--account third", owner);
    expect(result.status, result.stderr).toBe(0);
    expect(await statuses()).toEqual(["7468697264"]);
  });
});

describe("host commands name an Account by its encoded form, exactly (ADR 0100 §8, step 273c)", () => {
  let install: EventInstallation;
  let owner: string;
  const NBSP_A = `${String.fromCodePoint(0xa0)}a`;
  const REPLACED = `a${String.fromCodePoint(0xfffd)}b`;
  const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");

  beforeAll(async () => {
    install = await eventInstallation("host-commands-encoded");
    owner = ownerUrlFor(install.url);
    for (const id of [".", "Lg", ":Lg", "a", NBSP_A, REPLACED]) {
      await insertLegacyUser(install, id);
    }
    await install.owner.query("UPDATE ekklesia_core_user SET email_verified = true");
  }, 120_000);
  afterAll(async () => install?.close());

  const run = (script: string, args: string, databaseUrl = owner) =>
    spawnSync("bash", ["-c", `node "${path.join(dist, script)}" ${args}`], {
      encoding: "utf8",
      env: { DATABASE_URL: databaseUrl, NODE_ENV: "development", PATH: process.env.PATH ?? "" },
    });
  const hexes = async (table: string, where = "") =>
    (
      await rows<{ hex: string }>(
        install.runtime,
        `SELECT encode(convert_to(user_id, 'UTF8'), 'hex') AS hex FROM ${table} ${where} ORDER BY 1`,
      )
    ).map((row) => row.hex);
  const deactivated = () => hexes("ekklesia_core_account_status");
  const owners = () => hexes("ekklesia_core_platform_owner", "WHERE revoked_at IS NULL");

  it("refuses an ambiguous, conflicting, or non-canonical status command before any database work", () => {
    for (const args of [
      "--deactivate --account Lg --account-encoded Lg",
      "--deactivate --account-encoded Lg --account-encoded Lg",
      "--deactivate --account a --account a",
      "--deactivate",
      "--deactivate --account-encoded",
    ]) {
      const result = run("account-status.js", args, UNREACHABLE);
      expect(result.status, args).toBe(1);
      expect(result.stderr, args).toMatch(/^Usage: pnpm accounts:deactivate/u);
    }
    for (const encoded of ["Lh", "Lg==", "77u/YQ", "TGc", "%4Cg", "AA", "A".repeat(684)]) {
      const result = run(
        "account-status.js",
        `--deactivate --account-encoded '${encoded}'`,
        UNREACHABLE,
      );
      expect(result.status, encoded).toBe(1);
      expect(result.stderr, encoded).toMatch(
        /--account-encoded isn't an Account identifier's encoded form/u,
      );
    }
  });

  it("changes exactly the Account named: the encoded `Lg` is `.`, the literal `Lg` itself", async () => {
    const dot = run("account-status.js", "--deactivate --account-encoded Lg");
    expect(dot.status, dot.stderr).toBe(0);
    expect(await deactivated()).toEqual(["2e"]);
    const literal = run("account-status.js", "--deactivate --account Lg");
    expect(literal.status, literal.stderr).toBe(0);
    expect(await deactivated()).toEqual(["2e", "4c67"]);
    const colon = run("account-status.js", `--deactivate --account-encoded ${encode(":Lg")}`);
    expect(colon.status, colon.stderr).toBe(0);
    expect(await deactivated()).toEqual(["2e", "3a4c67", "4c67"]);
    // A literal value is never decoded: `--account Okxn` names an Account `Okxn`, which isn't one.
    const notDecoded = run("account-status.js", "--reactivate --account Okxn");
    expect(notDecoded.status).toBe(1);
    expect(await deactivated()).toEqual(["2e", "3a4c67", "4c67"]);
  });

  it("names a non-ASCII Account exactly by its encoded form, and changes only it (#267)", async () => {
    // Before #267 the change reached its record, which the writer refused: nothing changed. It now
    // changes exactly the Account the encoded form names. A lookalike that doesn't exist is "not
    // found", and `a` is never touched: the encoded form named exactly one Account.
    // Only what this test changes: earlier tests in this block may or may not have run before it.
    const before = await deactivated();
    const exists = run("account-status.js", `--deactivate --account-encoded ${encode(NBSP_A)}`);
    expect(exists.status, exists.stderr).toBe(0);
    expect(await deactivated()).toEqual([...before, "c2a061"].sort());
    const missing = run(
      "account-status.js",
      `--deactivate --account-encoded ${encode(`${String.fromCodePoint(0xa0)}b`)}`,
    );
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/No account has this identifier\./u);
    // U+FFFD can't be typed literally (decision 7), but its encoded form names it.
    const replaced = run("account-status.js", `--deactivate --account-encoded ${encode(REPLACED)}`);
    expect(replaced.status, replaced.stderr).toBe(0);
    expect(await deactivated()).toEqual([...before, "61efbfbd62", "c2a061"].sort());
    // The status command prints no identifier at all, so nothing in one can reach the terminal.
    for (const output of [exists.stdout, replaced.stdout]) {
      expect(output).not.toMatch(/[\u00a0\ufffd]/u);
    }
  });

  it("refuses a mixed, mismatched, or unknown bootstrap pair before any database work", () => {
    for (const args of [
      "--user-id . --confirm-user-id-encoded Lg",
      "--user-id-encoded Lg --confirm-user-id .",
      "--user-id-encoded Lg --confirm-user-id-encoded Lg --user-id .",
      "--user-id-encoded Lg --user-id-encoded Lg --confirm-user-id-encoded Lg",
      "--user-id-encoded Lg",
      "--user-id-encode Lg --confirm-user-id-encoded Lg",
      "--user-id a --confirm-user-id a --force",
    ]) {
      const result = run("bootstrap-platform-owner.js", args, UNREACHABLE);
      expect(result.status, args).toBe(1);
      expect(result.stderr, args).toMatch(/^Usage: pnpm authorization:bootstrap-owner/u);
    }
    const mismatch = run(
      "bootstrap-platform-owner.js",
      "--user-id-encoded Lg --confirm-user-id-encoded Li4",
      UNREACHABLE,
    );
    expect(mismatch.stderr).toMatch(/--user-id-encoded and --confirm-user-id-encoded must match/u);
    const noncanonical = run(
      "bootstrap-platform-owner.js",
      "--user-id-encoded Lh --confirm-user-id-encoded Lh",
      UNREACHABLE,
    );
    expect(noncanonical.stderr).toMatch(
      /--user-id-encoded isn't an Account identifier's encoded form/u,
    );
  });

  it("bootstraps exactly the Account the encoded pair names, and shows it safely", async () => {
    const result = run(
      "bootstrap-platform-owner.js",
      "--user-id-encoded Lg --confirm-user-id-encoded Lg",
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      'Platform-owner bootstrap complete for user "." (encoded: Lg).',
    );
    expect(await owners()).toEqual(["2e"]);
  });
});
