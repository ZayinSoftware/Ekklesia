import { createHash, createHmac } from "node:crypto";
import {
  assertDatabaseName,
  DATABASE_ROLE_MARKER_PREFIX,
  DatabaseRoleError,
  databaseRoleNames,
  POSTGRES_IDENTIFIER_MAX_BYTES,
  truncateUtf8,
  utf8Length,
} from "./roles.js";

/**
 * Each module's own database login (ADR 0153 §1 to §3). The API uses it for that module's statements
 * and for nothing else. It holds that module's tables and the functions through which Core takes part
 * in a module's transaction, and it owns nothing.
 *
 * It protects against mistakes and SQL injection. Modules run in the API's process (ADR 0084 §3), so
 * it is no protection against a module written to do harm.
 */

/** The installation's one secret for modules' logins: each password is derived from it (ADR 0153 §2). */
export const MODULE_DATABASE_SECRET_VARIABLE = "EKKLESIA_MODULE_DATABASE_SECRET";

/** The most connections one module's pool opens (ADR 0153 §3). */
export const MODULE_POOL_CONNECTIONS = 5;

/** The most sessions one module's login may have: two pools' worth, so an API that starts isn't refused
 * while the last one's connections are still closing. */
export const MODULE_LOGIN_CONNECTION_LIMIT = 2 * MODULE_POOL_CONNECTIONS;

/** The first PostgreSQL release whose deferred triggers run as the role that queued them, which Core's
 * functions for modules need (ADR 0153 §4). */
export const MODULE_LOGIN_POSTGRES_VERSION = 180_000;

const moduleIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

function assertModuleId(moduleId: string): string {
  if (!moduleIdPattern.test(moduleId)) {
    throw new DatabaseRoleError(
      "DATABASE_ROLE_MODULE_INVALID",
      "The module id cannot be used to name its database role.",
    );
  }
  return moduleId;
}

/** The module whose tables carry `prefix` (`moduleTablePrefix`). A module id has no underscore, so each
 * prefix names exactly one. */
export function moduleIdOfTablePrefix(prefix: string): string {
  return assertModuleId(prefix.replace(/_$/u, "").replaceAll("_", "-"));
}

/**
 * The installed or retained module a name belongs to, by its table prefix: the longest one that fits,
 * so `signage-extra`'s objects are never taken for `signage`'s. `undefined` for anything else.
 */
export function owningModulePrefix(name: string, prefixes: readonly string[]): string | undefined {
  return prefixes
    .filter((prefix) => name.startsWith(prefix))
    .reduce<string | undefined>(
      (longest, prefix) =>
        longest === undefined || prefix.length > longest.length ? prefix : longest,
      undefined,
    );
}

/** `<database>_module_<module id>`, or, when PostgreSQL would cut that off, its beginning and eight hex
 * digits of its SHA-256. The marker settles which module and database a role belongs to. */
export function moduleLoginRoleName(databaseName: string, moduleId: string): string {
  const plain = `${assertDatabaseName(databaseName)}_module_${assertModuleId(moduleId)}`;
  if (utf8Length(plain) <= POSTGRES_IDENTIFIER_MAX_BYTES) {
    return plain;
  }
  const tail = `_${createHash("sha256").update(plain, "utf8").digest("hex").slice(0, 8)}`;
  return `${truncateUtf8(plain, POSTGRES_IDENTIFIER_MAX_BYTES - tail.length)}${tail}`;
}

/** What every module login's marker starts with. */
export const MODULE_LOGIN_MARKER_PREFIX = `${DATABASE_ROLE_MARKER_PREFIX}purpose=module; module=`;

/** The marker of a module's login. Only a superuser can write it, and Core's functions read the module
 * from it, never from what they are told (ADR 0153 §4). */
export function moduleLoginRoleMarker(databaseName: string, moduleId: string): string {
  return `${MODULE_LOGIN_MARKER_PREFIX}${assertModuleId(moduleId)}; database=${assertDatabaseName(databaseName)}`;
}

/** The module a marker names, when it is a module login's of this database. */
export function moduleOfLoginMarker(databaseName: string, marker: string): string | undefined {
  if (!marker.startsWith(MODULE_LOGIN_MARKER_PREFIX)) {
    return undefined;
  }
  const moduleId = marker.slice(MODULE_LOGIN_MARKER_PREFIX.length).split(";", 1)[0] ?? "";
  return moduleIdPattern.test(moduleId) && marker === moduleLoginRoleMarker(databaseName, moduleId)
    ? moduleId
    : undefined;
}

/** The secret as the installer writes it: 32 random bytes, as 64 lowercase hexadecimal digits. */
export function assertModuleDatabaseSecret(secret: unknown): string {
  if (typeof secret !== "string" || !/^[0-9a-f]{64}$/u.test(secret)) {
    throw new DatabaseRoleError(
      "DATABASE_ROLE_SECRET_INVALID",
      `${MODULE_DATABASE_SECRET_VARIABLE} must be 64 lowercase hexadecimal digits.`,
    );
  }
  return secret;
}

/** One module's password: an HMAC-SHA-256 with the installation's secret. Nobody types or stores it. */
export function moduleDatabasePassword(
  secret: string,
  databaseName: string,
  moduleId: string,
): string {
  return createHmac("sha256", Buffer.from(assertModuleDatabaseSecret(secret), "hex"))
    .update(
      [
        "ekklesia module database login v1",
        assertDatabaseName(databaseName),
        assertModuleId(moduleId),
      ].join("\u0000"),
      "utf8",
    )
    .digest("hex");
}

/** How this process reaches the database for modules (ADR 0153 §7). */
export type ModuleDatabaseAccess =
  /** Each module signs in as itself: the installation has separate database roles. */
  | { readonly kind: "logins"; readonly urlFor: (moduleId: string) => string }
  /** One role does everything: a development database, or an installation not yet converted. */
  | { readonly kind: "shared" };

/** Which form of Core's functions for modules' transactions fits (ADR 0153 §4): the one that takes the
 * module from its login, or the one that is told the module. */
export type ModuleAccessKind = ModuleDatabaseAccess["kind"];

/**
 * Decides it from Core's own connection. When that is the runtime role, modules sign in as themselves,
 * and without the secret there is no way for them: the error says so, and nothing falls back to the
 * runtime role. Any other role is the one role for everything.
 */
export function moduleDatabaseAccess(
  databaseUrl: string,
  secret: string | undefined,
): ModuleDatabaseAccess {
  const url = new URL(databaseUrl);
  const database = decodeURIComponent(url.pathname.replace(/^\//u, ""));
  if (database === "" || decodeURIComponent(url.username) !== databaseRoleNames(database).runtime) {
    return Object.freeze({ kind: "shared" });
  }
  if (secret === undefined || secret === "") {
    throw new DatabaseRoleError(
      "DATABASE_ROLE_SECRET_MISSING",
      `${MODULE_DATABASE_SECRET_VARIABLE} is not set, so modules can't sign in to the database.`,
    );
  }
  assertModuleDatabaseSecret(secret);
  return Object.freeze({
    kind: "logins",
    urlFor: (moduleId: string) => {
      const own = new URL(databaseUrl);
      own.username = encodeURIComponent(moduleLoginRoleName(database, moduleId));
      own.password = moduleDatabasePassword(secret, database, moduleId);
      return own.href;
    },
  });
}
