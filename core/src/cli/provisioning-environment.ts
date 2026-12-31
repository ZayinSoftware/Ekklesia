import {
  assertModuleDatabaseSecret,
  MODULE_DATABASE_SECRET_VARIABLE,
} from "../database/module-roles.js";
import { assertProvisionablePassword, databaseRoleNames } from "../database/roles.js";
import type { HostEnvironment } from "../host/index.js";
import {
  databaseNameFromUrl,
  MIGRATION_DATABASE_URL_VARIABLE,
} from "./migration-command-support.js";
import { SEALER_DATABASE_URL_VARIABLE } from "./sealer-connection.js";

/**
 * What provisioning reads: the three connection URLs (ADR 0084, phases P1a and P4), validated against
 * each other and against D2's role names, and the secret for modules' logins (ADR 0153 §2). Kept apart from the executable so it can be tested without
 * running it.
 */

export class ProvisioningConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProvisioningConfigurationError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

export function invalid(message: string): never {
  throw new ProvisioningConfigurationError(message);
}

interface RoleUrl {
  readonly database: string;
  readonly endpoint: string;
  readonly password: string;
  readonly user: string;
}

function readRoleUrl(value: string | undefined, variable: string): RoleUrl {
  if (value === undefined || value.trim() === "") {
    invalid(`${variable} is not set.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    invalid(`${variable} is not a valid PostgreSQL URL.`);
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    invalid(`${variable} is not a valid PostgreSQL URL.`);
  }
  let user: string;
  let password: string;
  try {
    user = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    invalid(`${variable} is not a valid PostgreSQL URL.`);
  }
  return {
    database: databaseNameFromUrl(value),
    endpoint: `${parsed.hostname}:${parsed.port}`,
    password,
    user,
  };
}

/** The backup role's connection (ADR 0102 §6, slice S1a), from `backup.env`. Optional: an
 * installation made before the backup role has none, and provisioning then creates no backup role. */
export const BACKUP_DATABASE_URL_VARIABLE = "EKKLESIA_BACKUP_DATABASE_URL";

export interface ProvisioningEnvironment {
  readonly databaseName: string;
  readonly ownerPassword: string;
  readonly runtimePassword: string;
  readonly sealerPassword: string;
  /** Present only when `EKKLESIA_BACKUP_DATABASE_URL` is set. */
  readonly backupPassword?: string;
  /** Modules' logins get their passwords from it (ADR 0153 §2). */
  readonly moduleDatabaseSecret: string;
}

function readModuleDatabaseSecret(environment: HostEnvironment): string {
  const secret = environment[MODULE_DATABASE_SECRET_VARIABLE];
  if (secret === undefined || secret.trim() === "") {
    invalid(`${MODULE_DATABASE_SECRET_VARIABLE} is not set.`);
  }
  try {
    return assertModuleDatabaseSecret(secret);
  } catch {
    invalid(`${MODULE_DATABASE_SECRET_VARIABLE} must be 64 lowercase hexadecimal digits.`);
  }
}

/** Validates the three URLs against each other and against D2's names, and returns what provisioning
 * needs. Messages name variables and roles, never a password or a whole URL. */
export function readProvisioningEnvironment(environment: HostEnvironment): ProvisioningEnvironment {
  const runtime = readRoleUrl(environment.DATABASE_URL, "DATABASE_URL");
  const owner = readRoleUrl(
    environment[MIGRATION_DATABASE_URL_VARIABLE],
    MIGRATION_DATABASE_URL_VARIABLE,
  );
  if (runtime.database !== owner.database || runtime.endpoint !== owner.endpoint) {
    invalid(
      `DATABASE_URL and ${MIGRATION_DATABASE_URL_VARIABLE} must name the same server and database.`,
    );
  }
  const names = databaseRoleNames(runtime.database);
  if (runtime.user !== names.runtime) {
    invalid(`DATABASE_URL must connect as the runtime role ${names.runtime}.`);
  }
  if (owner.user !== names.owner) {
    invalid(`${MIGRATION_DATABASE_URL_VARIABLE} must connect as the owner role ${names.owner}.`);
  }
  if (runtime.password === owner.password) {
    invalid("The runtime and owner roles must not share a password.");
  }
  // The audit worker's role (P4), checked after the other two so their messages come first.
  const sealer = readRoleUrl(
    environment[SEALER_DATABASE_URL_VARIABLE],
    SEALER_DATABASE_URL_VARIABLE,
  );
  if (runtime.database !== sealer.database || runtime.endpoint !== sealer.endpoint) {
    invalid(
      `DATABASE_URL and ${SEALER_DATABASE_URL_VARIABLE} must name the same server and database.`,
    );
  }
  if (sealer.user !== names.sealer) {
    invalid(`${SEALER_DATABASE_URL_VARIABLE} must connect as the sealer role ${names.sealer}.`);
  }
  if (sealer.password === runtime.password || sealer.password === owner.password) {
    invalid("The sealer role must not share a password with the runtime or the owner role.");
  }
  // The backup role's, when the installation has one: the same server and database, its own name,
  // and a password no other role shares.
  const backupValue = environment[BACKUP_DATABASE_URL_VARIABLE];
  const backup =
    backupValue === undefined || backupValue.trim() === ""
      ? undefined
      : readRoleUrl(backupValue, BACKUP_DATABASE_URL_VARIABLE);
  if (backup !== undefined) {
    if (runtime.database !== backup.database || runtime.endpoint !== backup.endpoint) {
      invalid(
        `DATABASE_URL and ${BACKUP_DATABASE_URL_VARIABLE} must name the same server and database.`,
      );
    }
    if (backup.user !== names.backup) {
      invalid(`${BACKUP_DATABASE_URL_VARIABLE} must connect as the backup role ${names.backup}.`);
    }
    if ([runtime.password, owner.password, sealer.password].includes(backup.password)) {
      invalid("The backup role must not share a password with any other role.");
    }
  }
  for (const [variable, password] of [
    ["DATABASE_URL", runtime.password],
    [MIGRATION_DATABASE_URL_VARIABLE, owner.password],
    [SEALER_DATABASE_URL_VARIABLE, sealer.password],
    ...(backup === undefined ? [] : [[BACKUP_DATABASE_URL_VARIABLE, backup.password] as const]),
  ] as const) {
    try {
      assertProvisionablePassword(password);
    } catch {
      invalid(`The password in ${variable} must be 16 to 1024 printable ASCII characters.`);
    }
  }
  return {
    databaseName: runtime.database,
    moduleDatabaseSecret: readModuleDatabaseSecret(environment),
    ownerPassword: owner.password,
    runtimePassword: runtime.password,
    sealerPassword: sealer.password,
    ...(backup === undefined ? {} : { backupPassword: backup.password }),
  };
}
