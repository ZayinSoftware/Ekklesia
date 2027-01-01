import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadHostConfiguration } from "../host/index.js";
import {
  createIdentityDrizzleDatabase,
  IdentityConfigError,
  resolveConfiguredIdentityOrigins,
  switchOffIdentityTelemetry,
} from "../identity/index.js";
import {
  findOwnerForPasswordReset,
  OWNER_PASSWORD_RESET_REASONS,
  OwnerPasswordResetError,
  type OwnerPasswordResetReason,
  resetOwnerPassword,
} from "../identity/owner-password-reset.js";
import { passwordInstallationDomains } from "../identity/password-enforcement.js";
import type { PasswordInstallationContext } from "../identity/password-policy.js";
import { InstallationStoreError, readInstallationName } from "../installation/store.js";
import {
  createPasswordBreachChecker,
  PasswordBreachCheckSettingError,
  parsePasswordBreachCheckSetting,
} from "../password-breach/index.js";
import {
  AuditCommandUsageError,
  operatingSystemUser,
  parseAuditArguments,
  requireOperatorLabel,
  singleValue,
} from "./audit-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import { argumentExactness, argumentRefusal } from "./exact-arguments.js";
import { promptHidden } from "./hidden-prompt.js";
import { NewPasswordPromptError, promptForNewPassword } from "./new-password-prompt.js";

/**
 * Resets a platform owner's password at the server's terminal (ADR 0117), so an installation is
 * recoverable with no external service working, mail included:
 *
 *   pnpm accounts:reset-owner-password -- --email <address> --reason lost-access|compromise --operator <label>
 *   docker compose run --rm -it migrate node core/dist/cli/reset-owner-password.js --email … --reason … --operator …
 *
 * - **Owner only** (§2): an unrevoked platform owner, not deactivated, with a password sign-in.
 * - **Operator access** (§3): an executable on the server, like `identity:create-initial-owner`, with
 *   the same connection (`DATABASE_URL`), the installation's origins, and its breach-check setting.
 *   It serves no route and starts no server.
 * - **Better Auth's own reset** (§4), through ADR 0101's seam, in one transaction with the operator's
 *   audit records (§7). It ends the owner's sessions and reset tokens (§6) and signs nobody in (§9).
 * - **A terminal only** (§5): the new password is typed without echo, checked straight away, and
 *   confirmed. It is never read from an argument, an environment variable, a file, or a pipe.
 *
 * It needs only the database (§10): no mail, no running API. It applies no migration.
 */

class OwnerPasswordResetCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OwnerPasswordResetCliError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

export const RESET_OWNER_PASSWORD_USAGE =
  "Usage: pnpm accounts:reset-owner-password -- --email <address> --reason lost-access|compromise --operator <label>";

export interface OwnerPasswordResetArguments {
  readonly email: string;
  readonly reason: OwnerPasswordResetReason;
  readonly operator: string;
}

/**
 * The command's arguments, strictly (ADR 0117 §1, §5). Pure, so each rule is tested without a process
 * or a database, and every refusal comes before anything connects. A password is never an argument:
 * `--password` is refused with its reason, as any unknown option is.
 */
export function parseOwnerPasswordResetArguments(
  argv: readonly string[],
): OwnerPasswordResetArguments {
  if (argv.some((argument) => argument === "--password" || argument.startsWith("--password="))) {
    throw new OwnerPasswordResetCliError(
      "--password is not supported: the new password is typed at the terminal, never given as an argument. No changes were made.",
    );
  }
  let parsed: ReturnType<typeof parseAuditArguments>;
  try {
    parsed = parseAuditArguments(argv, { values: ["--email", "--reason", "--operator"] });
  } catch (error) {
    throw new OwnerPasswordResetCliError(
      error instanceof AuditCommandUsageError
        ? `${error.message} ${RESET_OWNER_PASSWORD_USAGE}`
        : RESET_OWNER_PASSWORD_USAGE,
    );
  }
  const email = singleValue(parsed, "--email");
  const reason = singleValue(parsed, "--reason");
  if (email === undefined || email.trim().length === 0 || reason === undefined) {
    throw new OwnerPasswordResetCliError(RESET_OWNER_PASSWORD_USAGE);
  }
  if (!(OWNER_PASSWORD_RESET_REASONS as readonly string[]).includes(reason)) {
    throw new OwnerPasswordResetCliError(
      `--reason is lost-access or compromise. ${RESET_OWNER_PASSWORD_USAGE}`,
    );
  }
  let operator: string;
  try {
    operator = requireOperatorLabel(parsed);
  } catch (error) {
    throw new OwnerPasswordResetCliError(
      error instanceof AuditCommandUsageError ? error.message : RESET_OWNER_PASSWORD_USAGE,
    );
  }
  return Object.freeze({ email, operator, reason: reason as OwnerPasswordResetReason });
}

/**
 * ADR 0117 §5: the new password comes from an interactive terminal and nowhere else. Checked before
 * anything connects, so a pipe, a file, or an unattended caller is refused with nothing asked for.
 */
export function requireTerminal(stdinIsTerminal: boolean): void {
  if (!stdinIsTerminal) {
    throw new OwnerPasswordResetCliError(
      "This command reads the new password only from a terminal, without echo. Run it interactively (for example with docker compose run -it). No changes were made.",
    );
  }
}

async function main(): Promise<void> {
  switchOffIdentityTelemetry(process.env);
  const argv = process.argv.slice(2);
  const refusal = argumentRefusal(argumentExactness(argv), "an Account");
  if (refusal !== undefined) {
    throw new OwnerPasswordResetCliError(refusal);
  }
  const args = parseOwnerPasswordResetArguments(argv);
  requireTerminal(process.stdin.isTTY === true);

  // Read only when this command actually executes, never merely by importing this module.
  const databaseUrl = process.env.DATABASE_URL;
  if (typeof databaseUrl !== "string" || databaseUrl.trim().length === 0) {
    throw new OwnerPasswordResetCliError("DATABASE_URL is required. No changes were made.");
  }
  // The installation's origins and breach-check setting (ADR 0101 §6, §10), validated as the API
  // validates them, before any password is asked for.
  const host = loadHostConfiguration(process.env);
  const origins = resolveConfiguredIdentityOrigins(host.identity, {
    environment: host.environment,
  });
  const domains = passwordInstallationDomains(origins);
  const breachChecker = createPasswordBreachChecker(
    parsePasswordBreachCheckSetting(host.passwordBreachCheck),
  );

  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const identity = createIdentityDrizzleDatabase(databaseUrl, {
    connectionTimeoutMs: 10_000,
    operationTimeoutMs: 30_000,
    transport,
  });
  try {
    // The owner first (ADR 0117 §2; ADR 0101 §8): no password is asked for an Account this command
    // would refuse.
    const owner = await findOwnerForPasswordReset(identity.db, args.email);
    const installation: PasswordInstallationContext = {
      churchName: await readInstallationName(identity.db),
      domains,
    };
    console.error(`Resetting the password of the platform owner ${owner.email}.`);
    if (args.reason === "compromise") {
      console.error(
        "In a compromise, run this with the API stopped or before the installation is published: a sign-in already in progress can outlast the reset.",
      );
    }
    const chosen = await promptForNewPassword(
      {
        interactive: true,
        prompt: promptHidden,
        readPiped: () =>
          Promise.reject(
            new NewPasswordPromptError("A terminal is required. No changes were made."),
          ),
        report: (line) => console.error(line),
      },
      { account: { email: owner.email, name: owner.name }, installation },
      breachChecker === undefined ? {} : { breachChecker },
    );

    const result = await resetOwnerPassword(identity.db, {
      correlationId: `cli-${randomUUID()}`,
      email: owner.email,
      installation,
      operator: { label: args.operator, systemUser: operatingSystemUser() },
      password: chosen.password,
      reason: args.reason,
      ...(breachChecker === undefined ? {} : { breachChecker }),
      ...(chosen.handoff === undefined ? {} : { handoff: chosen.handoff }),
    });

    // Never the password, its length, a hash, a token, or the database URL.
    const sessions = `${result.sessionsEnded} session${result.sessionsEnded === 1 ? "" : "s"}`;
    const links = `${result.resetTokensDeleted} password-reset link${result.resetTokensDeleted === 1 ? "" : "s"}`;
    console.log(`Reset the password of ${result.email}. Ended ${sessions} and cancelled ${links}.`);
    console.log(
      "Nobody was signed in: the owner signs in with the new password on the sign-in page.",
    );
    if (!result.emailVerified) {
      console.log(
        "This account's address isn't verified, so signing in will first send a verification email.",
      );
    }
  } finally {
    await identity.close().catch(() => undefined);
  }
}

function reportOwnerPasswordResetCliError(error: unknown): void {
  if (error instanceof OwnerPasswordResetCliError || error instanceof NewPasswordPromptError) {
    console.error(error.message);
    return;
  }
  if (error instanceof OwnerPasswordResetError) {
    console.error(`[${error.code}] ${error.message}`);
    return;
  }
  if (
    error instanceof PasswordBreachCheckSettingError ||
    error instanceof InstallationStoreError ||
    error instanceof IdentityConfigError
  ) {
    // A sanitized code and fixed message, never a value or a cause (ADR 0101 §6, §10).
    console.error(`[${error.code}] ${error.message} No changes were made.`);
    return;
  }
  // Deliberately generic: the caught value may carry SQL, a connection string, or a driver detail.
  console.error(
    "The password could not be reset. No changes were made. Run pnpm doctor for the cause.",
  );
}

function isDirectExecution(): boolean {
  const entrypoint = process.argv[1];
  return (
    entrypoint !== undefined && import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
  );
}

if (isDirectExecution()) {
  main().catch((error: unknown) => {
    reportOwnerPasswordResetCliError(error);
    process.exitCode = 1;
  });
}
