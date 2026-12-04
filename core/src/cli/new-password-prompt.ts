import {
  evaluateNewPasswordForHandoff,
  PASSWORD_GUIDANCE,
  type PasswordEvaluation,
  type PasswordEvaluationContext,
  type PasswordEvaluationOptions,
} from "../identity/password-policy.js";
import type {
  PasswordBreachCheckDegradedCause,
  PasswordHandoff,
} from "../password-breach/index.js";
import { PasswordListUnavailableError } from "../password-list/index.js";

/**
 * How a host command asks for a new password (ADR 0101 §8), apart from the terminal itself, so the
 * loop is tested without one. The initial-owner command uses it today; `admin:enroll-initial` and
 * recovery will use it when they are built.
 *
 * - **On a terminal,** each entry is checked with the policy straight away. A refused entry is asked
 *   for again with its short reason and the guidance, up to 3 attempts, and the accepted one is then
 *   confirmed, because the field is invisible.
 * - **From a pipe,** the password is read once, and a refused one stops the command.
 *
 * The policy decides again, at the seam, when the Account is created. Nothing here ever prints the
 * password, its length, or anything derived from it.
 */
export interface NewPasswordPromptIo {
  /** Whether a terminal is attached. */
  readonly interactive: boolean;
  /** Reads one line without echoing it. */
  prompt(label: string): Promise<string>;
  /** Reads standard input to its end. */
  readPiped(): Promise<string>;
  /** Writes one line for the operator (standard error). */
  report(line: string): void;
}

/** A stop the operator reads: always ends with "No changes were made." and never holds the password. */
export class NewPasswordPromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NewPasswordPromptError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * No password was given at all: an empty entry at the terminal, or nothing on standard input. It is
 * told apart from a refused password so that an unattended caller (the installer, ADR 0102 §8) can
 * leave the step pending instead of failing it: the initial-owner command exits 3 for it.
 */
export class NewPasswordNotGivenError extends NewPasswordPromptError {
  constructor() {
    super("A password is required. No changes were made.");
    this.name = "NewPasswordNotGivenError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/** How many times an interactive operator may enter a refused password before the command stops. */
export const MAX_NEW_PASSWORD_ATTEMPTS = 3;

/**
 * Evaluates one entry. A missing or damaged common-password list (ADR 0101 §4) stops the command:
 * no password can be checked until the list is restored, and re-asking wouldn't help.
 */
async function evaluate(
  password: string,
  context: PasswordEvaluationContext,
  options: NewPasswordPromptOptions,
): Promise<{ readonly evaluation: PasswordEvaluation; readonly handoff?: PasswordHandoff }> {
  try {
    return await evaluateNewPasswordForHandoff(password, context, options);
  } catch (error) {
    if (error instanceof PasswordListUnavailableError) {
      throw new NewPasswordPromptError(
        `${error.message} No password can be checked until it is restored; run Doctor. No changes were made.`,
      );
    }
    throw new NewPasswordPromptError("The password couldn't be checked. No changes were made.");
  }
}

/** What the prompt checks with: the breach checker when it is on, and, for tests, the list's location. */
export type NewPasswordPromptOptions = Omit<PasswordEvaluationOptions, "useHandoff">;

/** The accepted password, and the early check's handoff when the breach check ran (ADR 0101 §6). */
export interface NewPassword {
  readonly password: string;
  /**
   * Carry it into the Account's creation with `runWithPasswordHandoff`, so the seam reuses this
   * check's outcome instead of asking the range service again.
   */
  readonly handoff?: PasswordHandoff;
}

/** The operator is present, so a degraded check is printed, not recorded (ADR 0101 §7). */
export function describeDegradedBreachCheck(cause: PasswordBreachCheckDegradedCause): string {
  return `The breach check couldn't be completed (${cause}), so this password was checked against the local rules only.`;
}

function accepted(
  password: string,
  result: { readonly evaluation: PasswordEvaluation; readonly handoff?: PasswordHandoff },
  io: NewPasswordPromptIo,
): NewPassword {
  if (result.evaluation.accepted && result.evaluation.breachCheckDegraded !== undefined) {
    io.report(describeDegradedBreachCheck(result.evaluation.breachCheckDegraded));
  }
  return Object.freeze({
    password,
    ...(result.handoff === undefined ? {} : { handoff: result.handoff }),
  });
}

export async function promptForNewPassword(
  io: NewPasswordPromptIo,
  context: PasswordEvaluationContext,
  options: NewPasswordPromptOptions = {},
): Promise<NewPassword> {
  if (io.interactive) {
    for (let attempt = 1; attempt <= MAX_NEW_PASSWORD_ATTEMPTS; attempt += 1) {
      const password = await io.prompt("Password: ");
      if (password.length === 0) {
        throw new NewPasswordNotGivenError();
      }
      const result = await evaluate(password, context, options);
      if (!result.evaluation.accepted) {
        io.report(result.evaluation.message);
        io.report(PASSWORD_GUIDANCE);
        continue;
      }
      const confirmation = await io.prompt("Confirm password: ");
      if (password !== confirmation) {
        throw new NewPasswordPromptError("The passwords did not match. No changes were made.");
      }
      return accepted(password, result, io);
    }
    throw new NewPasswordPromptError("No password was accepted. No changes were made.");
  }
  // A single trailing newline is stripped so `printf '%s\n'`, a here-string, and an editor-produced
  // file all behave the same; nothing else is trimmed, because leading and trailing spaces are
  // legitimate password characters.
  const piped = (await io.readPiped()).replace(/\r?\n$/u, "");
  if (piped.length === 0) {
    throw new NewPasswordNotGivenError();
  }
  const result = await evaluate(piped, context, options);
  if (!result.evaluation.accepted) {
    throw new NewPasswordPromptError(`${result.evaluation.message} No changes were made.`);
  }
  return accepted(piped, result, io);
}
