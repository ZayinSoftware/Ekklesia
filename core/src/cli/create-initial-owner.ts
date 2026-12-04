import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAuthorizationDrizzleDatabase,
  createInitialPlatformOwner,
  InitialPlatformOwnerError,
  initialOwnerPreflight,
} from "../authorization/index.js";
import { loadHostConfiguration } from "../host/index.js";
import {
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
  IdentityConfigError,
  resolveConfiguredIdentityOrigins,
} from "../identity/index.js";
import { passwordInstallationDomains } from "../identity/password-enforcement.js";
import type {
  PasswordEvaluationContext,
  PasswordInstallationContext,
} from "../identity/password-policy.js";
import { InstallationStoreError, readInstallationName } from "../installation/store.js";
import {
  createPasswordBreachChecker,
  type PasswordBreachChecker,
  PasswordBreachCheckSettingError,
  parsePasswordBreachCheckSetting,
  runWithPasswordHandoff,
} from "../password-breach/index.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import {
  type NewPassword,
  NewPasswordNotGivenError,
  NewPasswordPromptError,
  promptForNewPassword,
} from "./new-password-prompt.js";

/**
 * Creates the first platform owner of a fresh installation — one identity, then the single-use
 * ownership grant — so a freshly deployed Ekklesia has a supported way to get its first
 * administrator (ADR 0035).
 *
 * This exists because the login page has nothing to log in to on a new installation. Public signup
 * is disabled in every environment and production cannot enable it at all, which is correct and is
 * not changed here; the consequence was simply that no supported path created the first account.
 * This is that path, and it is deliberately the same shape as `pnpm authorization:bootstrap-owner`
 * and `pnpm modules:enable`: explicit, operator-invoked, never HTTP-exposed, never inferred, and
 * reachable only by someone who already holds the database credentials.
 *
 * It creates no HTTP route, starts no server, and applies no migration.
 */
class InitialOwnerCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InitialOwnerCliError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * The exit status when the Account had to be created and no password was given (an empty entry, or
 * nothing on standard input). Nothing was changed. The installer (ADR 0102 §8) leaves its owner step
 * pending on this status, and a later run resumes it.
 */
export const PASSWORD_NOT_GIVEN_EXIT_STATUS = 3;

const usage =
  "Usage: pnpm identity:create-initial-owner -- --email <address> [--name <display name>]\n" +
  "The password is never taken from the command line. It is asked for only when the account will\n" +
  "be created: prompted for when a terminal is attached, and otherwise read from standard input:\n" +
  "  printf '%s' \"$PASSWORD\" | pnpm identity:create-initial-owner -- --email owner@example.org\n" +
  `Exit status: 0 done; ${PASSWORD_NOT_GIVEN_EXIT_STATUS} a password was needed and none was given (nothing was changed); 1 anything else.`;

interface ParsedArgs {
  readonly email: string;
  readonly name?: string;
}

/** A minimal, hand-rolled flag parser, exactly like `bootstrap-platform-owner.ts` and
 * `set-module-enabled.ts`. There is deliberately no `--password`: see `readPassword`. */
function parseArgs(argv: readonly string[]): ParsedArgs {
  let email: string | undefined;
  let name: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--email") {
      email = argv[index + 1];
      index += 1;
    } else if (flag === "--name") {
      name = argv[index + 1];
      index += 1;
    } else if (flag === "--password" || flag?.startsWith("--password=") === true) {
      // Refused explicitly rather than ignored, so an operator who tries it learns why instead of
      // wondering why their password was not used.
      throw new InitialOwnerCliError(
        "--password is not supported: a command-line password is visible in shell history and in the process list.\n" +
          usage,
      );
    }
  }
  if (email === undefined || email.trim().length === 0) {
    throw new InitialOwnerCliError(usage);
  }
  return name === undefined ? { email } : { email, name };
}

/** Reads one line without echoing it. No dependency is added for this: the command needs exactly
 * one hidden field, and Node's own raw-mode stdin is enough. */
function promptHidden(prompt: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const input = process.stdin;
    process.stdout.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    let value = "";
    const finish = (settle: () => void): void => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write("\n");
      settle();
    };
    const onData = (chunk: string): void => {
      for (const character of chunk) {
        if (character === "\r" || character === "\n" || character === "\u0004") {
          finish(() => resolve(value));
          return;
        }
        if (character === "\u0003") {
          finish(() => reject(new InitialOwnerCliError("Cancelled. No changes were made.")));
          return;
        }
        // Backspace and delete, so a mistyped character can be corrected in a field nobody can see.
        if (character === "\u007f" || character === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += character;
      }
    };
    input.on("data", onData);
  });
}

/** Reads standard input to end, for automated deployment. */
function readStdin(): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let buffer = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      buffer += chunk;
    });
    process.stdin.on("end", () => resolve(buffer));
    process.stdin.on("error", () =>
      reject(new InitialOwnerCliError("Standard input could not be read.")),
    );
  });
}

/**
 * Obtains the password without it ever appearing in `argv`, an environment variable, or the
 * terminal, and checks it against the password policy straight away (ADR 0101 §8;
 * `new-password-prompt.ts`).
 *
 * A command-line password is visible in shell history and to every other process on the machine via
 * the process list, and an environment variable tends to become permanent — a bootstrap password
 * belongs to one invocation, not to the deployment's configuration, so this command deliberately
 * reads no environment variable for it and none is added to `.env.example`.
 */
function readPassword(
  context: PasswordEvaluationContext,
  breachChecker: PasswordBreachChecker | undefined,
): Promise<NewPassword> {
  return promptForNewPassword(
    {
      interactive: process.stdin.isTTY === true,
      prompt: promptHidden,
      readPiped: readStdin,
      report: (line) => console.error(line),
    },
    context,
    breachChecker === undefined ? {} : { breachChecker },
  );
}

async function main(): Promise<void> {
  const { email, name } = parseArgs(process.argv.slice(2));

  // Read only when this command actually executes — never merely by importing this module.
  const databaseUrl = process.env.DATABASE_URL;
  if (typeof databaseUrl !== "string" || databaseUrl.trim().length === 0) {
    throw new InitialOwnerCliError("DATABASE_URL is required.");
  }

  // The installation's origins (ADR 0101 §10), validated as the API validates them, before any
  // password is asked for: none configured is an explicit absence; an invalid value stops here.
  const host = loadHostConfiguration(process.env);
  const origins = resolveConfiguredIdentityOrigins(host.identity, {
    environment: host.environment,
  });
  const domains = passwordInstallationDomains(origins);
  // The breach check's setting, from the same env file as the API's (ADR 0101 §6): off unless the
  // operator chose it. Validated before any password is asked for.
  const breachChecker = createPasswordBreachChecker(
    parsePasswordBreachCheckSetting(host.passwordBreachCheck),
  );

  // Asserted before any connection is constructed, so an unsafe production transport never opens a
  // client at all — identical to every other Core executable.
  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const databaseOptions = {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 30_000,
    transport,
  };
  const authorization = createAuthorizationDrizzleDatabase(databaseUrl, databaseOptions);
  const identity = createIdentityDrizzleDatabase(databaseUrl, databaseOptions);
  try {
    // Bootstrap's state and the address first (ADR 0101 §8): a password is asked for only when the
    // Account will be created. A completed bootstrap needs none, and an existing Account is adopted:
    // its password is never set, and so never judged.
    const state = await initialOwnerPreflight(
      { authorizationDb: authorization.db, identityDb: identity.db },
      email,
    );
    if (state === "completed") {
      throw new InitialPlatformOwnerError("INITIAL_OWNER_ALREADY_COMPLETED");
    }
    if (state === "unusable") {
      throw new InitialPlatformOwnerError("INITIAL_OWNER_IDENTITY_UNUSABLE");
    }
    // The church's name as stored now (ADR 0101 §10, ADR 0102 §9), or not configured. A read that
    // fails stops here, before any password is asked for: the policy never runs without it.
    const installation: PasswordInstallationContext = {
      churchName: await readInstallationName(identity.db),
      domains,
    };
    const displayName = name ?? email;
    const chosen =
      state === "absent"
        ? await readPassword(
            {
              account: { email: email.trim().toLowerCase(), name: displayName },
              installation,
            },
            breachChecker,
          )
        : undefined;

    const create = () =>
      createInitialPlatformOwner(
        {
          authorizationDb: authorization.db,
          createIdentity: createBootstrapIdentityCreator(
            identity.db,
            installation,
            breachChecker === undefined ? {} : { breachChecker },
          ),
          identityDb: identity.db,
        },
        {
          email,
          name: displayName,
          ...(chosen === undefined ? {} : { password: chosen.password }),
        },
      );
    // The early check's handoff (ADR 0101 §6): the seam re-runs every local check, and reuses this
    // check's breach outcome instead of asking the range service again.
    const result =
      chosen?.handoff === undefined
        ? await create()
        : await runWithPasswordHandoff(chosen.handoff, create);

    // Never the password, its length, a hash, a session token, a user id, or the database URL.
    console.log(
      result.identity === "created"
        ? "Initial platform owner created successfully."
        : "An account already existed for that address; platform ownership was granted to it and its password was left unchanged.",
    );
    console.log(`Email: ${result.email}`);
    console.log("You can now sign in to the Ekklesia dashboard.");
  } finally {
    await Promise.all([
      authorization.close().catch(() => undefined),
      identity.close().catch(() => undefined),
    ]);
  }
}

function reportInitialOwnerCliError(error: unknown): void {
  if (error instanceof InitialOwnerCliError || error instanceof NewPasswordPromptError) {
    console.error(error.message);
    return;
  }
  if (error instanceof InitialPlatformOwnerError) {
    console.error(`[${error.code}] ${error.message}`);
    return;
  }
  if (error instanceof PasswordBreachCheckSettingError) {
    // The breach check's setting (ADR 0101 §6): a fixed message naming the variable, never its value.
    console.error(`[${error.code}] ${error.message} No changes were made.`);
    return;
  }
  if (error instanceof InstallationStoreError) {
    // The church's settings could not be read (ADR 0101 §10): a sanitized code, never a cause.
    console.error(`[${error.code}] ${error.message} No changes were made.`);
    return;
  }
  if (error instanceof IdentityConfigError) {
    // The installation's origin configuration (ADR 0101 §10): a sanitized code, never the value.
    console.error(`[${error.code}] ${error.message} No changes were made.`);
    return;
  }
  // Deliberately generic: the caught value may carry SQL, a connection string, a driver detail, or
  // the password itself if it were ever interpolated into a message upstream.
  console.error("Initial platform owner creation failed unexpectedly.");
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    reportInitialOwnerCliError(error);
    process.exitCode =
      error instanceof NewPasswordNotGivenError ? PASSWORD_NOT_GIVEN_EXIT_STATUS : 1;
  });
}
