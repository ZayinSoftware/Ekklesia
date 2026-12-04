import {
  discoverModuleMigrations,
  type ModuleDiscoveryOptions,
  type ModuleMigrationAggregate,
  ModuleMigrationDiscoveryError,
} from "../modules/index.js";
import { CORE_MIGRATION_SOURCE_ID, discoverCoreMigrations } from "./core-source.js";

export interface DiscoverAllMigrationsOptions {
  readonly coreMigrationsDirectory: string;
  readonly moduleDiscovery: ModuleDiscoveryOptions;
}

/**
 * Discovers Core's own migrations and every installed module's migrations, then merges them into
 * one frozen `ModuleMigrationAggregate` with Core's migrations ordered first. Core has no
 * dependency relationship with feature modules, so it is not part of the module dependency graph;
 * it simply precedes every module in the aggregate the planner and runner already consume
 * unmodified. There remains exactly one migration aggregate and one executor.
 */
export async function discoverAllMigrations(
  options: DiscoverAllMigrationsOptions,
): Promise<ModuleMigrationAggregate> {
  const [coreMigrations, moduleAggregate] = await Promise.all([
    discoverCoreMigrations({ coreMigrationsDirectory: options.coreMigrationsDirectory }),
    discoverModuleMigrations(options.moduleDiscovery),
  ]);

  if (moduleAggregate.modules.some((module) => module.moduleId === CORE_MIGRATION_SOURCE_ID)) {
    throw new ModuleMigrationDiscoveryError([
      {
        code: "MODULE_MIGRATION_ID_DUPLICATE",
        message: `The identifier "${CORE_MIGRATION_SOURCE_ID}" is reserved for Core-owned migrations and cannot be used by an installed module.`,
        moduleId: CORE_MIGRATION_SOURCE_ID,
      },
    ]);
  }

  return Object.freeze({
    discoveredModules: moduleAggregate.discoveredModules,
    migrations: Object.freeze([...coreMigrations, ...moduleAggregate.migrations]),
    modules: Object.freeze([
      Object.freeze({ migrations: coreMigrations, moduleId: CORE_MIGRATION_SOURCE_ID }),
      ...moduleAggregate.modules,
    ]),
  });
}
