import { randomUUID } from "node:crypto";
import { AccountStatusError, deactivateAccount, reactivateAccount } from "../account/index.js";
import { createValidatedPostgresClient } from "../database/index.js";
import { databaseRoleNames } from "../database/roles.js";
import { parseAccountStatusArguments } from "./account-arguments.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import { argumentExactness, argumentRefusal } from "./exact-arguments.js";
import {
  MIGRATION_DATABASE_URL_VARIABLE,
  databaseNameFromUrl,
} from "./migration-command-support.js";

/**
 * Deactivates or reactivates one Account, out of band from the running API (ADR 0088 §1).
 *
 *   pnpm accounts:deactivate -- --account <account-id>
 *   pnpm accounts:reactivate -- --account <account-id>
 *   pnpm accounts:deactivate -- --account-encoded <encoded>   (and likewise for reactivate)
 *
 * The Account is named exactly once, by one option (ADR 0100 §8, step 273c): `--account` takes the
 * identifier itself, literally, never decoded; `--account-encoded` takes its encoded form (canonical
 * unpadded base64url of its UTF-8 bytes, as an Account's Dashboard address shows after `~/`), decoded
 * strictly. Both, neither, or either twice is a usage error, before any connection is made.
 *
 * The same shape as `authorization:bootstrap-owner` and `modules:enable`: explicit,
 * operator-invoked, never HTTP-exposed. It connects as the database's **owner** role, as
 * `migrations:apply` does, because the runtime role, which every module shares, may not change an
 * Account's status (ADR 0088 §3): `EKKLESIA_MIGRATION_DATABASE_URL` in split-role mode, `DATABASE_URL`
 * in single-role mode, and never the runtime role's credential.
 *
 * Deactivation ends the Account's sessions at once and refuses every new one; it keeps the Account,
 * its sign-in methods, preferences, grants, and everything modules hold. Reactivation lets it sign
 * in again, and restores no session and grants nothing. Each change writes its security audit
 * records and its account event in one transaction; a repeated one writes nothing.
 */

class AccountStatusCliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountStatusCliError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

/**
 * The owner's connection, by the migration commands' rule (ADR 0084): the migration URL when set,
 * otherwise `DATABASE_URL`, but never a URL naming this database's runtime role.
 */
function resolveAccountStatusDatabaseUrl(environment: NodeJS.ProcessEnv): string {
  const migrationUrl = environment[MIGRATION_DATABASE_URL_VARIABLE];
  const databaseUrl =
    migrationUrl !== undefined && migrationUrl.trim() !== ""
      ? migrationUrl
      : environment.DATABASE_URL;
  if (databaseUrl === undefined || databaseUrl.trim() === "") {
    throw new AccountStatusCliError(
      `Set ${MIGRATION_DATABASE_URL_VARIABLE} (or DATABASE_URL in single-role mode) to the database's owner connection.`,
    );
  }
  let user: string;
  try {
    user = decodeURIComponent(new URL(databaseUrl).username);
  } catch {
    throw new AccountStatusCliError("The database connection URL is not valid.");
  }
  if (user === databaseRoleNames(databaseNameFromUrl(databaseUrl)).runtime) {
    throw new AccountStatusCliError(
      `This command changes an Account's status as the database's owner role, never as the runtime role. Run it where ${MIGRATION_DATABASE_URL_VARIABLE} is set, for example the reference deployment's migrations service.`,
    );
  }
  return databaseUrl;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const refusal = argumentRefusal(argumentExactness(argv), "an Account");
  if (refusal !== undefined) {
    throw new AccountStatusCliError(refusal);
  }
  const parsed = parseAccountStatusArguments(argv);
  if (!parsed.ok) {
    throw new AccountStatusCliError(parsed.message);
  }
  const args = parsed.value;
  const databaseUrl = resolveAccountStatusDatabaseUrl(process.env);
  const transport = resolveExecutableDatabaseTransport(databaseUrl);
  const client = createValidatedPostgresClient(databaseUrl, { transport });
  await client.connect();
  try {
    const input = {
      accountId: args.accountId,
      actor: { kind: "operator" } as const,
      correlationId: `cli-${randomUUID()}`,
    };
    if (args.mode === "deactivate") {
      const result = await deactivateAccount(client, input);
      console.log(
        result.changed
          ? `Deactivated the account; ${result.sessionsEnded} session${result.sessionsEnded === 1 ? "" : "s"} ended. It cannot sign in until it is reactivated.`
          : "The account was already deactivated; nothing changed.",
      );
    } else {
      const result = await reactivateAccount(client, input);
      console.log(
        result.changed
          ? "Reactivated the account. It can sign in again; no session was restored."
          : "The account was already active; nothing changed.",
      );
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  if (error instanceof AccountStatusError || error instanceof AccountStatusCliError) {
    console.error(error.message);
  } else {
    console.error("The account's status could not be changed. Run pnpm doctor for the cause.");
  }
  process.exitCode = 1;
});
