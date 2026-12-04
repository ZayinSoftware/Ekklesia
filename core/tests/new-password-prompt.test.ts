import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MAX_NEW_PASSWORD_ATTEMPTS,
  NewPasswordNotGivenError,
  NewPasswordPromptError,
  promptForNewPassword,
} from "../src/cli/new-password-prompt.js";
import type { PasswordEvaluationContext } from "../src/identity/password-policy.js";

/**
 * The host commands' password prompt (ADR 0101 §8): on a terminal, refused entries are asked for
 * again with their reason, up to 3 times, then confirmed; from a pipe, one read. The real command
 * runs it over a terminal and standard input (`apps/api/tests/initial-owner.integration.ts`).
 */
const CONTEXT: PasswordEvaluationContext = {
  account: { email: "owner@example.org", name: "Owner" },
  installation: { churchName: { state: "not-configured" }, domains: { state: "not-configured" } },
};
const STRONG = "tangerine bicycle lantern";

function terminal(entries: readonly string[]) {
  const asked: string[] = [];
  const reported: string[] = [];
  let next = 0;
  return {
    asked,
    io: {
      interactive: true,
      prompt: async (label: string) => {
        asked.push(label);
        return entries[next++] ?? "";
      },
      readPiped: async () => {
        throw new Error("a terminal never reads a pipe");
      },
      report: (line: string) => reported.push(line),
    },
    reported,
  };
}

function pipe(text: string) {
  const reported: string[] = [];
  return {
    io: {
      interactive: false,
      prompt: async () => {
        throw new Error("a pipe never prompts");
      },
      readPiped: async () => text,
      report: (line: string) => reported.push(line),
    },
    reported,
  };
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(NewPasswordPromptError);
    return (error as Error).message;
  }
  throw new Error("expected the prompt to stop");
}

describe("on a terminal", () => {
  it("re-asks a refused password with its reason and guidance, then confirms the accepted one", async () => {
    const session = terminal(["passwordpassword", STRONG, STRONG]);
    expect(await promptForNewPassword(session.io, CONTEXT)).toEqual({ password: STRONG });
    expect(session.asked).toEqual(["Password: ", "Password: ", "Confirm password: "]);
    expect(session.reported).toEqual([
      "This password is commonly used. Choose another.",
      "A few unrelated words make a strong password you can remember.",
    ]);
  });

  it("stops after 3 refused passwords, without asking for a confirmation", async () => {
    const session = terminal(["passwordpassword", "short", "abcdefghijklmnop"]);
    expect(MAX_NEW_PASSWORD_ATTEMPTS).toBe(3);
    expect(await failure(promptForNewPassword(session.io, CONTEXT))).toBe(
      "No password was accepted. No changes were made.",
    );
    expect(session.asked).toEqual(["Password: ", "Password: ", "Password: "]);
    expect(session.reported.join("\n")).not.toMatch(/passwordpassword|short|abcdefghijklmnop/u);
  });

  it("stops when the confirmation does not match", async () => {
    const session = terminal([STRONG, `${STRONG}!`]);
    expect(await failure(promptForNewPassword(session.io, CONTEXT))).toBe(
      "The passwords did not match. No changes were made.",
    );
  });

  it("stops on an empty entry", async () => {
    expect(await failure(promptForNewPassword(terminal([""]).io, CONTEXT))).toBe(
      "A password is required. No changes were made.",
    );
  });
});

describe("no password given (ADR 0102 §8)", () => {
  // The initial-owner command exits 3 for this alone, so an unattended installer leaves its owner
  // step pending instead of failing it; every other stop is an ordinary failure.
  async function stop(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  it("is told apart from a refused password, on a terminal and from a pipe", async () => {
    for (const io of [terminal([""]).io, pipe("").io, pipe("\n").io]) {
      const error = await stop(promptForNewPassword(io, CONTEXT));
      expect(error).toBeInstanceOf(NewPasswordNotGivenError);
      expect((error as Error).message).toBe("A password is required. No changes were made.");
    }
    for (const io of [pipe("short").io, terminal([STRONG, `${STRONG}!`]).io]) {
      const error = await stop(promptForNewPassword(io, CONTEXT));
      expect(error).toBeInstanceOf(NewPasswordPromptError);
      expect(error).not.toBeInstanceOf(NewPasswordNotGivenError);
    }
  });
});

describe("from a pipe", () => {
  it("reads once, strips one trailing newline, and keeps every other character", async () => {
    expect(await promptForNewPassword(pipe(` ${STRONG} \n`).io, CONTEXT)).toEqual({
      password: ` ${STRONG} `,
    });
  });

  it("stops on a refused password with its reason, never the password", async () => {
    const message = await failure(promptForNewPassword(pipe("owner@example.org\n").io, CONTEXT));
    expect(message).toBe(
      "This password is too easy to guess from your name, email, or church. Choose another. No changes were made.",
    );
  });
});

describe("with a damaged common-password list (ADR 0101 §4)", () => {
  it("stops at once, on a terminal or from a pipe, asking for nothing more and saying what to do", async () => {
    const directory = mkdtempSync(join(tmpdir(), "password-prompt-list-"));
    try {
      writeFileSync(join(directory, "common-passwords.bin"), Buffer.alloc(16));
      const options = {
        passwordListLocation: pathToFileURL(join(directory, "common-passwords.bin")),
      };
      const expected =
        "The common-password list doesn't match the version this release expects. No password can be checked until it is restored; run Doctor. No changes were made.";
      const session = terminal([STRONG, STRONG]);
      expect(await failure(promptForNewPassword(session.io, CONTEXT, options))).toBe(expected);
      expect(session.asked).toEqual(["Password: "]);
      expect(await failure(promptForNewPassword(pipe(`${STRONG}\n`).io, CONTEXT, options))).toBe(
        expected,
      );
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});

describe("with the breach check on (ADR 0101 §6, §8)", () => {
  it("re-asks a compromised password, and returns the accepted one with its handoff", async () => {
    const outcomes = [{ kind: "found" as const }, { kind: "not-found" as const }];
    const breachChecker = { check: async () => outcomes.shift() ?? { kind: "not-found" as const } };
    const session = terminal(["copper candle river stone", STRONG, STRONG]);
    const chosen = await promptForNewPassword(session.io, CONTEXT, { breachChecker });
    expect(chosen.password).toBe(STRONG);
    expect(chosen.handoff).toBeDefined();
    expect(session.reported).toEqual([
      "This password has appeared in a data breach. Choose another.",
      "A few unrelated words make a strong password you can remember.",
    ]);
  });

  it("prints a degraded check once, as the operator is present, and still accepts on the local rules", async () => {
    const breachChecker = {
      check: async () => ({ cause: "timeout" as const, kind: "degraded" as const }),
    };
    const session = pipe(`${STRONG}\n`);
    const chosen = await promptForNewPassword(session.io, CONTEXT, { breachChecker });
    expect(chosen.password).toBe(STRONG);
    expect(session.reported).toEqual([
      "The breach check couldn't be completed (timeout), so this password was checked against the local rules only.",
    ]);
  });
});
