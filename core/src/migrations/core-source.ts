import type { ModuleId } from "@ekklesia/contracts";
import {
  type DiscoveredModuleMigration,
  inspectMigrationsAtPath,
  ModuleMigrationDiscoveryError,
  type ModuleMigrationDiscoveryIssue,
} from "../modules/migration-discovery.js";

/**
 * The reserved migration-source identifier for Core-owned platform schema (starting with
 * identity). It is not a module: Core is never discovered through `discoverModules`, never has
 * an `ekklesia.module.json` manifest, and never runs a server entrypoint. It reuses the exact
 * same journal/checksum/breakpoint/destructive-policy validation as module migrations so there
 * remains exactly one migration format and one executor.
 */
export const CORE_MIGRATION_SOURCE_ID: ModuleId = "core";

/**
 * This release's newest Core migration. The checks the migration runner makes before commit
 * (database trust boundaries P3) describe the database after it: the audit's integrity constants
 * and the privilege manifest are this release's. A run that leaves the database at an earlier Core,
 * as a test reaching an earlier release's state does, has nothing those checks describe. A unit test
 * keeps it equal to the last migration in `core/drizzle`.
 */
export const NEWEST_CORE_MIGRATION_TAG = "0025_installation_identity_branding";

export interface CoreMigrationDiscoveryOptions {
  readonly coreMigrationsDirectory: string;
}

/**
 * Discovers Core's own migration inventory at `coreMigrationsDirectory` (the package-local
 * `core/drizzle` directory). Performs no PostgreSQL connection or module discovery; it only
 * validates packaged Drizzle migration artifacts, exactly like module migration discovery.
 */
export async function discoverCoreMigrations(
  options: CoreMigrationDiscoveryOptions,
): Promise<readonly DiscoveredModuleMigration[]> {
  const issues: ModuleMigrationDiscoveryIssue[] = [];
  const migrations = await inspectMigrationsAtPath(
    CORE_MIGRATION_SOURCE_ID,
    options.coreMigrationsDirectory,
    issues,
  );

  if (issues.length > 0) {
    throw new ModuleMigrationDiscoveryError(issues);
  }

  return migrations;
}
