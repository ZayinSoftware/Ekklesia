import { formatMigrationPlanReport } from "./migration-report.js";
import {
  discoverRepositoryMigrations,
  resolveMigrationConnection,
} from "./migration-command-support.js";
import { reportMigrationCommandError } from "./migration-command-errors.js";
import { resolveExecutableDatabaseTransport } from "./database-transport-environment.js";
import { createPostgresMigrationDatabase, planModuleMigrations } from "../migrations/index.js";

async function main(): Promise<void> {
  const aggregate = await discoverRepositoryMigrations();
  // Split-role mode uses the owner role's own connection; single-role mode uses DATABASE_URL, as
  // before (ADR 0084). Never one as a fallback for the other.
  const connection = resolveMigrationConnection(aggregate);
  const databaseUrl = connection.databaseUrl;
  // Resolved and asserted before any client exists: an unsafe production transport fails
  // here rather than after opening a connection.
  const transport =
    typeof databaseUrl === "string" ? resolveExecutableDatabaseTransport(databaseUrl) : undefined;
  const database = createPostgresMigrationDatabase(databaseUrl, {
    ...(transport === undefined ? {} : { transport }),
  });
  const plan = await planModuleMigrations({ aggregate, database });

  for (const line of formatMigrationPlanReport(plan)) {
    console.log(line);
  }
}

main().catch((error: unknown) => {
  reportMigrationCommandError(error);
  process.exitCode = 1;
});
