import { DatabaseRoleError } from "@ekklesia/core/database";
import { PasswordBreachCheckSettingError } from "@ekklesia/core/identity";
import { MailDirectoryError } from "@ekklesia/core/mail";
import { ModuleRuntimeError, type ModuleRuntimeIssue } from "@ekklesia/core/modules";
import { describe, expect, it } from "vitest";
import { ApiEnvironmentError, ModuleSignInError, startFailureLines } from "../src/server.js";

/**
 * What the API prints when it cannot start (#292). A module that cannot be loaded, registered, or
 * started is named, with its fixed code and phase; nothing free-text from the error is printed.
 */

const secret = "s3cr3t-value-from-a-module";

function issue(overrides: Partial<ModuleRuntimeIssue> = {}): ModuleRuntimeIssue {
  return {
    code: "MODULE_RUNTIME_VERSION_MISMATCH",
    message: `The runtime declares version ${secret}.`,
    moduleId: "example",
    phase: "load",
    ...overrides,
  } as ModuleRuntimeIssue;
}

describe("startFailureLines", () => {
  it("names each module that stopped the API, with its code and phase, and never the issue's message", () => {
    const lines = startFailureLines(
      new ModuleRuntimeError([
        issue(),
        issue({ code: "MODULE_START_FAILED", moduleId: "signage", phase: "start" }),
      ]),
    );
    expect(lines).toEqual([
      "Ekklesia API failed to start: an installed module could not be loaded, registered, or started.",
      "Module example: MODULE_RUNTIME_VERSION_MISMATCH (load).",
      "Module signage: MODULE_START_FAILED (start).",
      "Update or remove that module's package, then start the API again. pnpm doctor does not load module code, so it cannot show this.",
    ]);
    expect(lines.join("\n")).not.toContain(secret);
  });

  it("prints no module id that is not a valid one", () => {
    const lines = startFailureLines(
      new ModuleRuntimeError([issue({ moduleId: `Example/${secret}` as never })]),
    );
    expect(lines).toContain("Module (invalid id): MODULE_RUNTIME_VERSION_MISMATCH (load).");
    expect(lines.join("\n")).not.toContain(secret);
  });

  it("bounds a long list of issues, and counts the rest", () => {
    const lines = startFailureLines(
      new ModuleRuntimeError(Array.from({ length: 23 }, () => issue())),
    );
    expect(lines.filter((line) => line.startsWith("Module example:"))).toHaveLength(20);
    expect(lines).toContain("… and 3 more.");
  });

  it("keeps the environment's and the breach-check setting's own messages, and one fixed line for anything else", () => {
    expect(startFailureLines(new ApiEnvironmentError("EKKLESIA_X is set in the API."))).toEqual([
      "EKKLESIA_X is set in the API.",
    ]);
    const setting = new PasswordBreachCheckSettingError();
    expect(startFailureLines(setting)).toEqual([`[${setting.code}] ${setting.message}`]);
    expect(startFailureLines(new Error(`connection to ${secret} refused`))).toEqual([
      "Ekklesia API failed to start.",
    ]);
  });

  it("names the modules whose database login was refused, and says what to run (ADR 0153 §7)", () => {
    expect(startFailureLines(new ModuleSignInError(["signage"]))).toEqual([
      "Ekklesia API failed to start: the database refused the login of module signage.",
      "Provision the database roles again (in development, pnpm database:provision), then start the API again. A module is never started on another role instead (ADR 0153).",
    ]);
    expect(startFailureLines(new ModuleSignInError(["calendar", "signage"]))[0]).toContain(
      "the login of modules calendar, signage.",
    );
    expect(
      startFailureLines(
        new DatabaseRoleError(
          "DATABASE_ROLE_SECRET_MISSING",
          "EKKLESIA_MODULE_DATABASE_SECRET is not set, so modules can't sign in to the database.",
        ),
      ),
    ).toEqual([
      "Ekklesia API failed to start: [DATABASE_ROLE_SECRET_MISSING] EKKLESIA_MODULE_DATABASE_SECRET is not set, so modules can't sign in to the database.",
    ]);
  });

  it("names an unsafe Dashboard mail directory by its fixed code, never its path (ADR 0107)", () => {
    const lines = startFailureLines(new MailDirectoryError("MAIL_FILE_MODE"));
    expect(lines[0]).toBe(
      "Ekklesia API failed to start: [MAIL_FILE_MODE] A file in the mail directory does not have mode 600.",
    );
    expect(lines.join("\n")).not.toContain("/var/lib/ekklesia/mail");
  });
});
