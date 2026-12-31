import { createDatabaseProvisioningSql } from "../database/provisioning.js";
import { DatabaseRoleError } from "../database/roles.js";
import {
  discoverRepositoryMigrations,
  installedModulePrefixes,
} from "./migration-command-support.js";
import { reportMigrationCommandError } from "./migration-command-errors.js";
import {
  ProvisioningConfigurationError,
  invalid,
  readProvisioningEnvironment,
} from "./provisioning-environment.js";

/**
 * Prints the SQL that provisions this installation's owner, runtime, and sealer roles (ADR 0084,
 * phases P1a and P4) and a login for each installed module (ADR 0153 §6), for the bootstrap superuser
 * to run through `psql`. It never connects to anything itself, and it
 * never holds the superuser's credential: that stays with whoever runs `psql`, normally on the
 * database container's own socket (`scripts/provision-development-database.sh`).
 *
 * The three connection URLs are the single source of every value: `DATABASE_URL` is the runtime
 * role's, `EKKLESIA_MIGRATION_DATABASE_URL` the owner role's, and `EKKLESIA_SEALER_DATABASE_URL` the
 * audit worker's sealer role's. Each must name the role D2 derives from the database. Modules' logins
 * need no URL: their names and passwords come from the database's name, the module's id and
 * `EKKLESIA_MODULE_DATABASE_SECRET`.
 *
 * The output holds SCRAM verifiers, not passwords, and is written only to a pipe: a terminal is
 * refused, so the verifiers do not land on a screen or in a scrollback.
 */

async function main(): Promise<void> {
  if (process.stdout.isTTY) {
    invalid(
      "The provisioning SQL holds password verifiers; pipe it into psql instead of printing it.",
    );
  }
  const provisioning = readProvisioningEnvironment(process.env);
  const aggregate = await discoverRepositoryMigrations();
  process.stdout.write(
    createDatabaseProvisioningSql({
      ...provisioning,
      modulePrefixes: installedModulePrefixes(aggregate),
    }),
  );
}

main().catch((error: unknown) => {
  if (error instanceof ProvisioningConfigurationError) {
    console.error(`[DATABASE_PROVISIONING_CONFIGURATION_INVALID] ${error.message}`);
  } else if (error instanceof DatabaseRoleError) {
    console.error(`[${error.code}] ${error.message}`);
  } else {
    reportMigrationCommandError(error);
  }
  process.exitCode = 1;
});
