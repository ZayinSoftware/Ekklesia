import { formatMigrationValidationReport } from "./migration-report.js";
import { ModuleDiscoveryError, ModuleMigrationDiscoveryError } from "../modules/index.js";
import { discoverRepositoryMigrations } from "./migration-command-support.js";

async function main(): Promise<void> {
  const aggregate = await discoverRepositoryMigrations();

  for (const line of formatMigrationValidationReport(aggregate)) {
    console.log(line);
  }
}

main().catch((error: unknown) => {
  if (error instanceof ModuleDiscoveryError) {
    console.error(error.message);
    for (const issue of error.issues) {
      const issuePath = issue.path ? ` (${issue.path})` : "";
      console.error(`[${issue.code}] ${issue.moduleDirectory}${issuePath}: ${issue.message}`);
    }
  } else if (error instanceof ModuleMigrationDiscoveryError) {
    console.error(error.message);
    for (const issue of error.issues) {
      const issuePath = issue.path ? ` (${issue.path})` : "";
      console.error(`[${issue.code}] ${issue.moduleId}${issuePath}: ${issue.message}`);
    }
  } else {
    console.error("Migration validation failed unexpectedly.");
  }
  process.exitCode = 1;
});
