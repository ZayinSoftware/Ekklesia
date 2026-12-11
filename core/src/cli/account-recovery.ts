import { randomUUID } from "node:crypto";
import {
  AccountRecoveryError,
  endEverySession,
  invalidateEveryPassword,
} from "../account/index.js";
import { createValidatedPostgresClient } from "../database/index.js";
import { databaseRoleNames } from "../database/roles.js";
import { parseAccountRecoveryArguments } from "./account-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import {
  MIGRATION_DATABASE_URL_VARIABLE,
  databaseNameFromUrl,
} from "./migration-command-support.js";

/**
 * Compromise recovery's credential commands (ADR 0102 §15, slice S12), out of band from the API:
 *
 *   pnpm accounts:end-every-session -- --reason recovery
 *   pnpm accounts:invalidate-passwords -- --reason recovery
 *
 * The first ends every session and deletes every outstanding verification and password-reset
 * token. The second also replaces every password with one nobody knows, so each person sets a new
 * one through the ordinary password reset (or the owner sets one at the terminal). Both keep every
 * Account, its sign-in methods, grants, and everything modules hold, and each writes its security
 * audit records in the same transaction.
 *
 * They change every Account, so they run with the API stopped or isolated, where nobody signs in or
 * asks for a reset while they run: a recovery does exactly that. Like `accounts:deactivate`, they
 * connect as the database's **owner** role (`EKKLESIA_MIGRATION_DATABASE_URL` in split-role mode,
 * `DATABASE_URL` in single-role mode), never as the runtime role, which every module shares.
 */

class AccountRecoveryCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountRecoveryCliError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * The owner's connection, by the migration commands' rule (ADR 0084): the migration URL when set,
 * otherwise `DATABASE_URL`, but never a URL naming this database's runtime role.
 */
function resolveAccountRecoveryDatabaseUrl(environment: NodeJS.ProcessEnv): string {
  const migrationUrl = environment[MIGRATION_DATABASE_URL_VARIABLE];
  const databaseUrl =
    migrationUrl !== undefined && migrationUrl.trim() !== ""
      ? migrationUrl
      : environment.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl.trim() === "") {
    throw new AccountRecoveryCliError(
      `Set ${MIGRATION_DATABASE_URL_VARIABLE} (or DATABASE_URL in single-role mode) to the database's owner connection.`,
    );
  }
  let user: string;
  try {
    user = decodeURIComponent(new URL(databaseUrl).username);
  } catch {
    throw new AccountRecoveryCliError("The database connection URL is not valid.");
  }
  if (user === databaseRoleNames(databaseNameFromUrl(databaseUrl)).runtime) {
    throw new AccountRecoveryCliError(
      `This command changes every Account's sign-in as the database's owner role, never as the runtime role. Run it where ${MIGRATION_DATABASE_URL_VARIABLE} is set, for example the reference deployment's migrations service.`,
    );
  }
  return databaseUrl;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

async function main(): Promise<void> {
  const parsed = parseAccountRecoveryArguments(process.argv.slice(2));
  if (!parsed.ok) {
    throw new AccountRecoveryCliError(parsed.message);
  }
  const args = parsed.value;
  const databaseUrl = resolveAccountRecoveryDatabaseUrl(process.env);
  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const client = createValidatedPostgresClient(databaseUrl, { transport });
  await client.connect();
  try {
    const input = {
      actor: { kind: "operator" } as const,
      correlationId: `cli-${randomUUID()}`,
      reason: args.reason,
    };
    if (args.mode === "end-every-session") {
      const result = await endEverySession(client, input);
      console.log(
        `Ended ${plural(result.sessions, "session")} of ${plural(result.accounts, "account")} and removed ${plural(result.verifications, "outstanding sign-in or reset link")}. Everyone signs in again.`,
      );
    } else {
      const result = await invalidateEveryPassword(client, input);
      console.log(
        `Replaced the passwords of ${plural(result.credentials, "account")} with ones nobody knows, ended ${plural(result.sessions, "session")}, and removed ${plural(result.verifications, "outstanding sign-in or reset link")}. Each person sets a new password through password reset.`,
      );
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  if (error instanceof AccountRecoveryError || error instanceof AccountRecoveryCliError) {
    console.error(error.message);
  } else {
    console.error(
      "Nothing was changed: the command could not complete. Run pnpm doctor for the cause.",
    );
  }
  process.exitCode = 1;
});
