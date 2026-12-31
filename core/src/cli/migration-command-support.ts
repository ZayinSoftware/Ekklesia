import { readFile } from "node:fs/promises";
import path from "node:path";
import { moduleTablePrefix } from "@ekklesia/contracts";
import { assertDatabaseName, databaseRoleNames } from "../database/roles.js";
import type { HostEnvironment } from "../host/index.js";
import {
  discoverAllMigrations,
  type MigrationPrivilegePlan,
  MigrationRunnerError,
} from "../migrations/index.js";
import type { ModuleMigrationAggregate } from "../modules/index.js";
import { resolveCommandModulesDirectory } from "./modules-directory-environment.js";

interface PackageVersion {
  readonly version?: unknown;
}

async function readPackageVersion(packagePath: string): Promise<string> {
  const packageData = JSON.parse(await readFile(packagePath, "utf8")) as PackageVersion;
  if (typeof packageData.version !== "string") {
    throw new TypeError("A required workspace package does not declare a version.");
  }
  return packageData.version;
}

/**
 * Core's migrations come from the platform (`<repositoryRoot>/core/drizzle`); installed modules'
 * come from the configured modules directory, wherever it is (ADR 0048). Neither is ever derived
 * from the other.
 */
export async function discoverRepositoryMigrations(
  repositoryRoot = process.cwd(),
  environment: HostEnvironment = process.env,
): Promise<ModuleMigrationAggregate> {
  const modulesDirectory = resolveCommandModulesDirectory(environment, repositoryRoot);
  const [platformVersion, moduleSdkVersion] = await Promise.all([
    readPackageVersion(path.join(repositoryRoot, "package.json")),
    readPackageVersion(path.join(repositoryRoot, "packages/module-sdk/package.json")),
  ]);

  return discoverAllMigrations({
    coreMigrationsDirectory: path.join(repositoryRoot, "core", "drizzle"),
    moduleDiscovery: {
      moduleSdkVersion,
      ...modulesDirectory,
      platformVersion,
    },
  });
}

/** The environment variable that holds the owner role's connection (ADR 0084 §6). Only the migration
 * commands read it. The API refuses to start with it in its environment. */
export const MIGRATION_DATABASE_URL_VARIABLE = "EKKLESIA_MIGRATION_DATABASE_URL";

export interface MigrationConnection {
  readonly databaseUrl: string | undefined;
  /** Present in split-role mode only. */
  readonly privileges?: MigrationPrivilegePlan;
}

/** The installed modules' table prefixes, from the same discovery the migrations came from. */
export function installedModulePrefixes(aggregate: ModuleMigrationAggregate): readonly string[] {
  return Object.freeze(
    aggregate.discoveredModules.map((module) => moduleTablePrefix(module.manifest.id)),
  );
}

/**
 * Which connection a migration command uses (ADR 0084):
 *
 * - **Split-role mode**, when `EKKLESIA_MIGRATION_DATABASE_URL` is set: that connection, which must
 *   be the database's owner role, and a privilege plan for the runtime and sealer roles and each
 *   installed module's login, derived from the same database name (D2, ADR 0153 §1). `DATABASE_URL` is not used at all.
 * - **Single-role mode** otherwise: `DATABASE_URL`, exactly as before P1a, and no grants. This is
 *   what an installation not yet converted runs; Doctor reports it.
 *
 * Never a fallback between the two: a set but unusable migration URL is an error, not a reason to
 * try `DATABASE_URL`.
 */
export function resolveMigrationConnection(
  aggregate: ModuleMigrationAggregate,
  environment: HostEnvironment = process.env,
): MigrationConnection {
  const migrationUrl = environment[MIGRATION_DATABASE_URL_VARIABLE];
  if (migrationUrl === undefined || migrationUrl.trim() === "") {
    return Object.freeze({ databaseUrl: environment.DATABASE_URL });
  }
  const names = databaseRoleNames(databaseNameFromUrl(migrationUrl));
  return Object.freeze({
    databaseUrl: migrationUrl,
    privileges: Object.freeze({
      databaseName: names.database,
      modulePrefixes: installedModulePrefixes(aggregate),
      ownerRole: names.owner,
      runtimeRole: names.runtime,
      sealerRole: names.sealer,
    }),
  });
}

/** The database a PostgreSQL URL names, decoded, or a sanitized configuration error. */
export function databaseNameFromUrl(databaseUrl: string): string {
  let name: string;
  try {
    const parsed = new URL(databaseUrl);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new TypeError("Unsupported protocol.");
    }
    name = decodeURIComponent(parsed.pathname.replace(/^\//u, ""));
  } catch {
    throw new MigrationRunnerError("MIGRATION_CONFIGURATION_INVALID");
  }
  try {
    return assertDatabaseName(name);
  } catch {
    throw new MigrationRunnerError("MIGRATION_CONFIGURATION_INVALID");
  }
}

/**
 * `migrations:apply` refuses to run as the runtime role (ADR 0084): in single-role mode with
 * `DATABASE_URL` naming the role D2 derives for the runtime, every migration would fail at its first
 * DDL with a message that names nothing. That is the reference deployment's `migrate` service, which
 * holds only the runtime credential; migrations run in the `migrations` service instead.
 */
export function assertApplyConnection(connection: MigrationConnection): void {
  if (connection.privileges !== undefined || connection.databaseUrl === undefined) {
    return;
  }
  let user: string;
  try {
    user = decodeURIComponent(new URL(connection.databaseUrl).username);
  } catch {
    return;
  }
  if (user === databaseRoleNames(databaseNameFromUrl(connection.databaseUrl)).runtime) {
    throw new MigrationRunnerError("MIGRATION_ROLE_INVALID");
  }
}
