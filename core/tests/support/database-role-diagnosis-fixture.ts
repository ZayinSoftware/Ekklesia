import {
  CORE_FUNCTION_MANIFEST,
  CORE_TABLE_MANIFEST,
  CORE_TRIGGER_MANIFEST,
  type DatabaseRoleDiagnosis,
  databaseRoleNames,
  MODULE_LOGIN_CONNECTION_LIMIT,
  moduleLoginRoleName,
  moduleTablesRoleName,
} from "../../src/database/index.js";

/**
 * A diagnosis of a correctly provisioned and reconciled database (ADR 0084, P1a), derived from Core's
 * own manifest so it stays correct as the manifest grows. Tests change one field at a time from
 * here to exercise each of Doctor's database findings. `modules` are installed, without tables yet.
 */
export function healthyDatabaseRoleDiagnosis(
  database = "ekklesia",
  modules: readonly string[] = [],
): DatabaseRoleDiagnosis {
  const names = databaseRoleNames(database);
  const role = (name: string) =>
    Object.freeze({
      bypassRowSecurity: false,
      createDatabase: false,
      createRole: false,
      marked: true,
      memberOf: Object.freeze([]),
      members: Object.freeze([]),
      name,
      replication: false,
      superuser: false,
    });
  const logins = modules.map((moduleId) => moduleLoginRoleName(database, moduleId));
  const tablesRoles = modules.map((moduleId) => moduleTablesRoleName(database, moduleId));
  const grants = [
    ...logins.flatMap((grantee) => [
      { grantee, kind: "database", object: database, privilege: "CONNECT" },
      { grantee, kind: "schema", object: "public", privilege: "USAGE" },
    ]),
    ...tablesRoles.map((grantee) => ({
      grantee,
      kind: "schema",
      object: "public",
      privilege: "USAGE",
    })),
    { grantee: names.runtime, kind: "database", object: database, privilege: "CONNECT" },
    { grantee: names.owner, kind: "database", object: database, privilege: "CONNECT" },
    { grantee: names.sealer, kind: "database", object: database, privilege: "CONNECT" },
    { grantee: names.backup, kind: "database", object: database, privilege: "CONNECT" },
    { grantee: names.sealer, kind: "schema", object: "public", privilege: "USAGE" },
    { grantee: names.runtime, kind: "schema", object: "public", privilege: "USAGE" },
    ...Object.entries(CORE_TABLE_MANIFEST).flatMap(([table, entry]) =>
      entry.runtime.map((privilege) => ({
        grantee: names.runtime,
        kind: "table",
        object: `public.${table}`,
        privilege,
      })),
    ),
    ...Object.entries(CORE_TABLE_MANIFEST).flatMap(([table, entry]) =>
      entry.sealer.map((privilege) => ({
        grantee: names.sealer,
        kind: "table",
        object: `public.${table}`,
        privilege,
      })),
    ),
    ...Object.entries(CORE_TABLE_MANIFEST).flatMap(([table, entry]) =>
      (entry.sealerUpdateColumns ?? []).map((column) => ({
        grantee: names.sealer,
        kind: "column",
        object: `public.${table}.${column}`,
        privilege: "UPDATE",
      })),
    ),
    ...Object.entries(CORE_FUNCTION_MANIFEST).flatMap(([signature, entry]) =>
      [
        ...(entry.runtimeExecute ? [names.runtime] : []),
        ...(entry.sealerExecute ? [names.sealer] : []),
        ...(entry.moduleExecute ? logins : []),
      ].map((grantee) => ({
        grantee,
        kind: "routine",
        object: `public.${signature}`,
        privilege: "EXECUTE",
      })),
    ),
  ];
  return Object.freeze({
    availableConnections: 97,
    database,
    defaultPrivilegeEntries: 0,
    executionPaths: Object.freeze([]),
    expected: names,
    grants: Object.freeze(grants.map((grant) => Object.freeze(grant))),
    moduleLogins: Object.freeze(
      modules.map((moduleId) =>
        Object.freeze({
          ...role(moduleLoginRoleName(database, moduleId)),
          connectionLimit: MODULE_LOGIN_CONNECTION_LIMIT,
          login: true,
          moduleId,
        }),
      ),
    ),
    moduleTablesRoles: Object.freeze(
      modules.map((moduleId) =>
        Object.freeze({
          ...role(moduleTablesRoleName(database, moduleId)),
          login: false,
          members: Object.freeze([names.owner]),
          moduleId,
        }),
      ),
    ),
    otherObjects: Object.freeze([]),
    owner: Object.freeze({ ...role(names.owner), memberOf: Object.freeze(tablesRoles) }),
    ownerMemberships: Object.freeze(
      tablesRoles.map((name) =>
        Object.freeze({
          admin: false,
          grantor: "postgres",
          inherit: false,
          role: name,
          set: true,
        }),
      ),
    ),
    ownedBySession: Object.freeze([]),
    relations: Object.freeze(
      Object.keys(CORE_TABLE_MANIFEST).map((name) =>
        Object.freeze({
          kind: "r",
          name,
          owner: names.owner,
          schema: "public",
          securityInvoker: false,
        }),
      ),
    ),
    retainedModules: Object.freeze([...modules]),
    routines: Object.freeze(
      Object.entries(CORE_FUNCTION_MANIFEST).map(([signature, entry]) =>
        Object.freeze({
          kind: "f",
          name: signature.slice(0, signature.indexOf("(")),
          owner: names.owner,
          schema: "public",
          securityDefiner: entry.securityDefiner,
          setsRole: false,
          signature,
        }),
      ),
    ),
    runtime: role(names.runtime),
    sealer: role(names.sealer),
    // The backup role as provisioning leaves it (ADR 0102 §6): one inherited, unsettable membership
    // of pg_read_all_data, nothing owned, and nothing it may do beyond reading.
    backup: Object.freeze({
      ...role(names.backup),
      defaultPrivileges: 0,
      login: true,
      memberOf: Object.freeze(["pg_read_all_data"]),
      memberships: Object.freeze([
        Object.freeze({
          admin: false,
          grantor: "postgres",
          inherit: true,
          role: "pg_read_all_data",
          set: false,
        }),
      ]),
      ownedObjects: 0,
      unreadableLargeObjects: 0,
      writable: Object.freeze([]),
    }),
    schemas: Object.freeze([Object.freeze({ name: "public", owner: names.owner })]),
    session: Object.freeze({ ...role(names.runtime), sessionUser: names.runtime }),
    settings: Object.freeze([]),
    triggers: Object.freeze(
      CORE_TRIGGER_MANIFEST.map((entry) => {
        const [table, trigger] = entry.split(".") as [string, string];
        return Object.freeze({ function: "ekklesia_core_security_audit_refuse()", table, trigger });
      }),
    ),
    types: Object.freeze([]),
  });
}
