import { type ModuleId, moduleTablePrefix } from "@ekklesia/contracts";
import type { QueryResultRow } from "pg";
import {
  MODULE_LOGIN_MARKER_PREFIX,
  moduleOfLoginMarker,
  moduleOfTablesMarker,
  moduleTablesRoleName,
  MODULE_TABLES_MARKER_PREFIX,
} from "./module-roles.js";
import { createValidatedPostgresPool, type PostgresPoolOptions } from "./pool.js";
import {
  BACKUP_DATABASE_ROLE_PURPOSE,
  type DatabaseRoleNames,
  databaseRoleMarker,
  databaseRoleNames,
} from "./roles.js";

/**
 * What PostgreSQL's catalogs say about this installation's roles, ownership, and grants, read by
 * whatever role `DATABASE_URL` names (normally the runtime role). Facts only: Doctor
 * (`core/src/diagnostics/database-role-checks.ts`) decides what they mean, against Core's manifest
 * and the installed modules.
 *
 * Every query reads catalogs every role may read; nothing here needs ownership or superuser, and
 * nothing writes. Object names and role names are reported because they are not secrets; no row
 * content, setting value, or password verifier is ever read.
 */

export interface RoleAttributes {
  readonly name: string;
  readonly superuser: boolean;
  readonly createDatabase: boolean;
  readonly createRole: boolean;
  readonly replication: boolean;
  readonly bypassRowSecurity: boolean;
  readonly memberOf: readonly string[];
  /** The roles that are members OF this one (`pg_auth_members.roleid`), whatever their options: a
   * member can inherit this role's privileges or `SET ROLE` to it. */
  readonly members: readonly string[];
}

export interface ProvisionedRole extends RoleAttributes {
  /** Whether the role carries the marker provisioning records for this database and purpose. */
  readonly marked: boolean;
}

export interface CatalogRelation {
  readonly schema: string;
  readonly name: string;
  /** `r` table, `p` partitioned table, `v` view, `m` materialized view, `f` foreign table,
   * `S` sequence, `c` composite type. */
  readonly kind: string;
  readonly owner: string;
  readonly securityInvoker: boolean;
}

export interface CatalogRoutine {
  readonly schema: string;
  readonly name: string;
  /** `name(argument types)`, as `oidvectortypes` writes them. */
  readonly signature: string;
  /** `f` function, `p` procedure, `a` aggregate, `w` window function. */
  readonly kind: string;
  readonly owner: string;
  readonly securityDefiner: boolean;
  /** Whether the function's own settings switch role or session authorization. */
  readonly setsRole: boolean;
}

export interface CatalogGrant {
  /** `database`, `schema`, `table`, `sequence`, `column`, or `routine`. */
  readonly kind: string;
  /** Schema-qualified where it has a schema; a column as `schema.table.column`. */
  readonly object: string;
  /** `PUBLIC`, or a role name. */
  readonly grantee: string;
  readonly privilege: string;
}

export interface CatalogNamedObject {
  readonly kind: string;
  readonly object: string;
  readonly owner?: string;
}

export interface CatalogType extends CatalogNamedObject {
  /** The type's own name, unquoted and without its schema: it says whose the type is. */
  readonly name: string;
}

/** One place a function runs with its owner's privileges, or is reached from one (D10). */
export interface CatalogExecutionPath {
  /** `index-expression`, `statistics-expression`, `cascade-trigger`, `cascade-default`,
   * `cascade-check`, or `core-table-trigger`. */
  readonly path: string;
  readonly object: string;
  readonly table: string;
  readonly function: string;
}

/** One membership a role holds, with PostgreSQL 16's grant options. */
export interface RoleMembership {
  readonly role: string;
  /** Who granted it: one role may hold the same membership more than once, from different grantors,
   * each with its own options. */
  readonly grantor: string;
  readonly inherit: boolean;
  readonly set: boolean;
  readonly admin: boolean;
}

/** Something the backup role may do beyond reading, found from the catalogs (`has_*_privilege`). */
export interface EffectivePrivilege {
  /** `table`, `column`, `sequence`, `schema`, `database`, or `routine`. */
  readonly kind: string;
  readonly object: string;
  readonly privilege: string;
}

/**
 * The backup role (ADR 0102 §6, slice S1a), as the catalogs show it. Its effective privileges are
 * computed with PostgreSQL's own `has_*_privilege` functions, so whatever it holds directly, through
 * a membership, or through `PUBLIC` is counted, not only what Core's manifest grants.
 */
export interface BackupRoleDiagnosis extends RoleAttributes {
  readonly marked: boolean;
  readonly login: boolean;
  /** Each role it is a member of, with its options; `undefined` below PostgreSQL 16, which has no
   * per-membership `INHERIT` or `SET` option to read. */
  readonly memberships: readonly RoleMembership[] | undefined;
  /** Objects it owns, across relations, routines, schemas, types, databases, and large objects. */
  readonly ownedObjects: number;
  /** Default-privilege entries that would grant it something on future objects. */
  readonly defaultPrivileges: number;
  /** Everything it may do beyond reading, in this database. */
  readonly writable: readonly EffectivePrivilege[];
  /** Large objects it cannot read. `pg_read_all_data` does not cover large objects, so `pg_dump` as
   * the backup role fails on any of these: no complete backup can be made while one exists. */
  readonly unreadableLargeObjects: number;
}

/** A module's own login (ADR 0153 §1), known by the marker provisioning gave it. */
export interface ModuleLoginDiagnosis extends RoleAttributes {
  readonly moduleId: string;
  /** Whether it can sign in. A removed module's login is closed. */
  readonly login: boolean;
  /** The most sessions it may have, or -1 for no bound. */
  readonly connectionLimit: number;
}

/** The role that owns a module's tables (ADR 0153 §1), known by the marker provisioning gave it. */
export interface ModuleTablesRoleDiagnosis extends RoleAttributes {
  readonly moduleId: string;
  /** Whether it can sign in. It never may. */
  readonly login: boolean;
}

export interface DatabaseRoleDiagnosis {
  readonly database: string;
  readonly expected: DatabaseRoleNames;
  readonly session: RoleAttributes & { readonly sessionUser: string };
  /** The derived roles as they exist, or `undefined` when absent. */
  readonly owner: ProvisionedRole | undefined;
  /** What the owner role may act as, with each membership's options: the owners of modules' tables
   * (ADR 0153 §1). `undefined` below PostgreSQL 16, which has no options to read. */
  readonly ownerMemberships: readonly RoleMembership[] | undefined;
  readonly runtime: ProvisionedRole | undefined;
  /** The audit worker's role (ADR 0084 P4), or `undefined` when absent. */
  readonly sealer: ProvisionedRole | undefined;
  /** The backup role (ADR 0102 §6), or `undefined` when absent: optional for an installation made
   * before it. */
  readonly backup?: BackupRoleDiagnosis | undefined;
  /** Every module login of this database, a removed module's included. */
  readonly moduleLogins: readonly ModuleLoginDiagnosis[];
  /** Every owner of a module's tables in this database, a removed module's included. */
  readonly moduleTablesRoles: readonly ModuleTablesRoleDiagnosis[];
  /** The modules whose migrations this database holds, installed or removed (ADR 0048): a name
   * belongs to the only one whose prefix fits. */
  readonly retainedModules: readonly string[];
  /** The connections the server has for roles that aren't superusers. */
  readonly availableConnections: number;
  /** Every schema other than PostgreSQL's own, with its owner. */
  readonly schemas: readonly { readonly name: string; readonly owner: string }[];
  readonly relations: readonly CatalogRelation[];
  readonly routines: readonly CatalogRoutine[];
  /** Enum, domain, range, base, and free-standing composite types. */
  readonly types: readonly CatalogType[];
  /** Operators, casts, conversions, collations, text-search objects, statistics objects, rules,
   * policies, and event triggers created after initialization, outside any extension. */
  readonly otherObjects: readonly CatalogNamedObject[];
  /** Every grant to any role but the object's owner (`PUBLIC` included) on the database, every
   * non-system schema, and every relation, column, and routine in one, including PostgreSQL's
   * built-in defaults. */
  readonly grants: readonly CatalogGrant[];
  /** Objects anywhere in the database that the session's role owns. */
  readonly ownedBySession: readonly CatalogNamedObject[];
  /** `database: name` for database-level `ekklesia.*` settings and `role: name` for any setting
   * on the runtime role or a module's login. Values are never read out. */
  readonly settings: readonly string[];
  readonly defaultPrivilegeEntries: number;
  readonly executionPaths: readonly CatalogExecutionPath[];
  /** Non-internal triggers, as `table.trigger -> function(args)`, on every table in a user schema. */
  readonly triggers: readonly {
    readonly table: string;
    readonly trigger: string;
    readonly function: string;
  }[];
}

const userSchemaCondition = (column: string) =>
  `${column} NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace, 'pg_toast'::regnamespace) AND (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = ${column}) !~ '^pg_(temp|toast_temp)_'`;

/**
 * A user schema the session's role can reach: `public`, or any other it holds `USAGE` on. Ekklesia
 * owns only `public`; an operator's own schema elsewhere that the runtime role cannot even use is
 * none of Doctor's business, and is neither reported as wrongly owned nor scanned for owner-rights
 * objects. A schema the runtime role *can* use is scanned like `public`, and the `USAGE` grant itself
 * is reported, since only `public`'s is in the manifest.
 */
const reachableSchemaCondition = (column: string) =>
  `${userSchemaCondition(column)} AND (${column} = 'public'::regnamespace OR pg_catalog.has_schema_privilege(${column}, 'USAGE'))`;

const notExtensionMember = (catalog: string, column: string) =>
  `NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS ext WHERE ext.classid = '${catalog}'::regclass AND ext.objid = ${column} AND ext.deptype = 'e')`;

/** A function a user created, not PostgreSQL's own and not an extension's. */
const userFunctionCondition = (column: string) =>
  `(SELECT ${userSchemaCondition("p.pronamespace")} AND ${notExtensionMember("pg_catalog.pg_proc", "p.oid")} FROM pg_catalog.pg_proc AS p WHERE p.oid = ${column})`;

const sessionSql = `
SELECT current_database() AS database, current_user::text AS name, session_user::text AS session_user,
       r.rolsuper AS superuser, r.rolcreatedb AS create_database, r.rolcreaterole AS create_role,
       r.rolreplication AS replication, r.rolbypassrls AS bypass_row_security,
       ARRAY(SELECT pg_catalog.pg_get_userbyid(m.roleid)::text FROM pg_catalog.pg_auth_members AS m
              WHERE m.member = r.oid ORDER BY 1) AS member_of,
       ARRAY(SELECT DISTINCT pg_catalog.pg_get_userbyid(m.member)::text FROM pg_catalog.pg_auth_members AS m
              WHERE m.roleid = r.oid ORDER BY 1) AS members
  FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user`;

const rolesSql = `
SELECT r.rolname AS name, r.rolsuper AS superuser, r.rolcreatedb AS create_database,
       r.rolcreaterole AS create_role, r.rolreplication AS replication,
       r.rolbypassrls AS bypass_row_security,
       pg_catalog.shobj_description(r.oid, 'pg_authid') AS marker,
       ARRAY(SELECT pg_catalog.pg_get_userbyid(m.roleid)::text FROM pg_catalog.pg_auth_members AS m
              WHERE m.member = r.oid ORDER BY 1) AS member_of,
       ARRAY(SELECT DISTINCT pg_catalog.pg_get_userbyid(m.member)::text FROM pg_catalog.pg_auth_members AS m
              WHERE m.roleid = r.oid ORDER BY 1) AS members
  FROM pg_catalog.pg_roles AS r WHERE r.rolname = ANY ($1::text[])`;

const moduleRolesSql = `
SELECT r.rolname AS name, r.rolsuper AS superuser, r.rolcreatedb AS create_database,
       r.rolcreaterole AS create_role, r.rolreplication AS replication,
       r.rolbypassrls AS bypass_row_security, r.rolcanlogin AS login,
       r.rolconnlimit AS connection_limit, c.marker,
       ARRAY(SELECT pg_catalog.pg_get_userbyid(m.roleid)::text FROM pg_catalog.pg_auth_members AS m
              WHERE m.member = r.oid ORDER BY 1) AS member_of,
       ARRAY(SELECT DISTINCT pg_catalog.pg_get_userbyid(m.member)::text FROM pg_catalog.pg_auth_members AS m
              WHERE m.roleid = r.oid ORDER BY 1) AS members
  FROM pg_catalog.pg_roles AS r
 CROSS JOIN LATERAL (SELECT pg_catalog.shobj_description(r.oid, 'pg_authid') AS marker) AS c
 WHERE starts_with(c.marker, $1) ORDER BY 1`;

const backupRoleSql = `
SELECT r.rolname AS name, r.rolsuper AS superuser, r.rolcreatedb AS create_database,
       r.rolcreaterole AS create_role, r.rolreplication AS replication,
       r.rolbypassrls AS bypass_row_security, r.rolcanlogin AS login,
       pg_catalog.shobj_description(r.oid, 'pg_authid') AS marker,
       ARRAY(SELECT pg_catalog.pg_get_userbyid(m.roleid)::text FROM pg_catalog.pg_auth_members AS m
              WHERE m.member = r.oid ORDER BY 1) AS member_of,
       ARRAY(SELECT DISTINCT pg_catalog.pg_get_userbyid(m.member)::text FROM pg_catalog.pg_auth_members AS m
              WHERE m.roleid = r.oid ORDER BY 1) AS members,
       (SELECT count(*) FROM pg_catalog.pg_class WHERE relowner = r.oid)
         + (SELECT count(*) FROM pg_catalog.pg_proc WHERE proowner = r.oid)
         + (SELECT count(*) FROM pg_catalog.pg_namespace WHERE nspowner = r.oid)
         -- Types made in their own right: not a relation's row type, an array type, or the
         -- multirange a range brings, which follow what they belong to.
         + (SELECT count(*) FROM pg_catalog.pg_type AS t
             WHERE t.typowner = r.oid AND t.typrelid = 0 AND t.typtype <> 'm'
               AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type AS a WHERE a.typarray = t.oid))
         + (SELECT count(*) FROM pg_catalog.pg_database WHERE datdba = r.oid)
         -- Large objects: PostgreSQL lets any role that can connect create one, and no privilege
         -- prevents it, so one it made is found here instead.
         + (SELECT count(*) FROM pg_catalog.pg_largeobject_metadata WHERE lomowner = r.oid) AS owned_objects,
       (SELECT count(*) FROM pg_catalog.pg_default_acl AS d, aclexplode(d.defaclacl) AS a
         WHERE a.grantee = r.oid)::int AS default_privileges
  FROM pg_catalog.pg_roles AS r WHERE r.rolname = $1`;

/** PostgreSQL 16's per-membership options. Run only on 16 or later, where the columns exist. */
const membershipsSql = `
SELECT pg_catalog.pg_get_userbyid(m.roleid)::text AS role,
       pg_catalog.pg_get_userbyid(m.grantor)::text AS grantor, m.inherit_option AS inherit,
       m.set_option AS "set", m.admin_option AS admin
  FROM pg_catalog.pg_auth_members AS m
 WHERE m.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
 ORDER BY 1, 2`;

/** A large-object privilege of the backup role's: PostgreSQL 17's function where it exists, and on 16
 * the owner and the object's own ACL (its only other route, a membership, is checked by itself). */
const largeObjectPrivilege = (serverVersion: number, privilege: "SELECT" | "UPDATE") =>
  serverVersion >= 170_000
    ? `pg_catalog.has_largeobject_privilege(b.oid, m.oid, '${privilege}')`
    : `(m.lomowner = b.oid OR EXISTS (SELECT 1 FROM aclexplode(m.lomacl) AS a
         WHERE a.grantee IN (b.oid, 0) AND a.privilege_type = '${privilege}'))`;

/** Large objects the backup role cannot read; with lo_compat_privileges on, none is unreadable. */
const backupUnreadableLargeObjectsSql = (serverVersion: number) => `
WITH b AS (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
SELECT count(*)::int AS count FROM pg_catalog.pg_largeobject_metadata AS m, b
 WHERE NOT pg_catalog.current_setting('lo_compat_privileges')::boolean
   AND NOT ${largeObjectPrivilege(serverVersion, "SELECT")}`;

/** Everything the backup role may do beyond reading, from PostgreSQL's own privilege functions, so a
 * privilege held directly, through a membership, or through PUBLIC is counted alike. */
const backupWritableSql = (serverVersion: number) => {
  const tablePrivileges = [
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
    ...(serverVersion >= 170_000 ? ["MAINTAIN"] : []),
  ]
    .map((privilege) => `'${privilege}'`)
    .join(", ");
  return `
WITH b AS (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1)
SELECT 'table' AS kind, c.oid::regclass::text AS object, p.privilege
  FROM pg_catalog.pg_class AS c, b, unnest(ARRAY[${tablePrivileges}]) AS p(privilege)
 WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${userSchemaCondition("c.relnamespace")}
   AND pg_catalog.has_table_privilege(b.oid, c.oid, p.privilege)
UNION ALL
SELECT 'column', c.oid::regclass::text, p.privilege
  FROM pg_catalog.pg_class AS c, b, unnest(ARRAY['INSERT', 'UPDATE', 'REFERENCES']) AS p(privilege)
 WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${userSchemaCondition("c.relnamespace")}
   AND NOT pg_catalog.has_table_privilege(b.oid, c.oid, p.privilege)
   AND pg_catalog.has_any_column_privilege(b.oid, c.oid, p.privilege)
UNION ALL
SELECT 'sequence', c.oid::regclass::text, p.privilege
  FROM pg_catalog.pg_class AS c, b, unnest(ARRAY['USAGE', 'UPDATE']) AS p(privilege)
 WHERE c.relkind = 'S' AND ${userSchemaCondition("c.relnamespace")}
   AND pg_catalog.has_sequence_privilege(b.oid, c.oid, p.privilege)
UNION ALL
SELECT 'schema', n.nspname::text, 'CREATE'
  FROM pg_catalog.pg_namespace AS n, b
 WHERE ${userSchemaCondition("n.oid")} AND pg_catalog.has_schema_privilege(b.oid, n.oid, 'CREATE')
UNION ALL
SELECT 'database', pg_catalog.current_database()::text, p.privilege
  FROM b, unnest(ARRAY['CREATE', 'TEMPORARY']) AS p(privilege)
 WHERE pg_catalog.has_database_privilege(b.oid, pg_catalog.current_database(), p.privilege)
UNION ALL
SELECT 'routine', p.oid::regprocedure::text, 'EXECUTE (SECURITY DEFINER)'
  FROM pg_catalog.pg_proc AS p, b
 WHERE p.prosecdef
   AND p.pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
   AND pg_catalog.has_function_privilege(b.oid, p.oid, 'EXECUTE')
UNION ALL
SELECT 'large object', m.oid::text, 'UPDATE'
  FROM pg_catalog.pg_largeobject_metadata AS m, b
 WHERE ${largeObjectPrivilege(serverVersion, "UPDATE")}
UNION ALL
-- With lo_compat_privileges on, PostgreSQL checks no large-object privilege at all: every role may
-- read and write every large object.
SELECT 'setting', 'lo_compat_privileges', 'have every large object (it is on)'
 WHERE pg_catalog.current_setting('lo_compat_privileges')::boolean
 ORDER BY 1, 2, 3`;
};

/**
 * What the owner of a module's tables may do beyond that module's own objects: `$1` is the role and `$2`
 * the module's table prefix. From PostgreSQL's own privilege functions as for the backup role, so a right
 * held through PUBLIC counts like one of its own, unless it is in a schema the role can't use; what an
 * extension brought is as open as the extension made it. And every grant to the role itself, on whatever
 * kind of object, but for schema `public`.
 */
const moduleTablesReachSql = (serverVersion: number) => {
  const beyond = (catalog: string, alias: string, schema: string, name: string) =>
    `${userSchemaCondition(`${alias}.${schema}`)}
     AND pg_catalog.has_schema_privilege(b.oid, ${alias}.${schema}, 'USAGE')
     AND NOT (${alias}.${schema} = 'public'::regnamespace AND starts_with(${alias}.${name}::text, $2))
     AND ${notExtensionMember(catalog, `${alias}.oid`)}`;
  const relation = beyond("pg_catalog.pg_class", "c", "relnamespace", "relname");
  const tablePrivileges = [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
    ...(serverVersion >= 170_000 ? ["MAINTAIN"] : []),
  ]
    .map((privilege) => `'${privilege}'`)
    .join(", ");
  return `
WITH b AS (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = $1),
     d AS (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
SELECT r.kind, r.object, string_agg(r.privilege, ', ' ORDER BY r.privilege) AS privilege FROM (
  SELECT 'table' AS kind, c.oid::regclass::text AS object, p.privilege
    FROM pg_catalog.pg_class AS c, b, unnest(ARRAY[${tablePrivileges}]) AS p(privilege)
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${relation}
     AND pg_catalog.has_table_privilege(b.oid, c.oid, p.privilege)
  UNION ALL
  SELECT 'columns of table', c.oid::regclass::text, p.privilege
    FROM pg_catalog.pg_class AS c, b,
         unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) AS p(privilege)
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND ${relation}
     AND NOT pg_catalog.has_table_privilege(b.oid, c.oid, p.privilege)
     AND pg_catalog.has_any_column_privilege(b.oid, c.oid, p.privilege)
  UNION ALL
  SELECT 'sequence', c.oid::regclass::text, p.privilege
    FROM pg_catalog.pg_class AS c, b, unnest(ARRAY['SELECT', 'USAGE', 'UPDATE']) AS p(privilege)
   WHERE c.relkind = 'S' AND ${relation}
     AND pg_catalog.has_sequence_privilege(b.oid, c.oid, p.privilege)
  UNION ALL
  SELECT 'schema', n.nspname::text, 'CREATE'
    FROM pg_catalog.pg_namespace AS n, b
   WHERE ${userSchemaCondition("n.oid")} AND pg_catalog.has_schema_privilege(b.oid, n.oid, 'CREATE')
  UNION ALL
  SELECT 'database', pg_catalog.current_database()::text, p.privilege
    FROM b, unnest(ARRAY['CREATE', 'TEMPORARY']) AS p(privilege)
   WHERE pg_catalog.has_database_privilege(b.oid, pg_catalog.current_database(), p.privilege)
  UNION ALL
  -- One that runs as its caller gives a module nothing it hasn't already.
  SELECT 'routine', p.oid::regprocedure::text, 'EXECUTE (SECURITY DEFINER)'
    FROM pg_catalog.pg_proc AS p, b
   WHERE p.prosecdef AND ${beyond("pg_catalog.pg_proc", "p", "pronamespace", "proname")}
     AND pg_catalog.has_function_privilege(b.oid, p.oid, 'EXECUTE')
  UNION ALL
  SELECT 'large object', m.oid::text, p.privilege
    FROM pg_catalog.pg_largeobject_metadata AS m, b, unnest(ARRAY['SELECT', 'UPDATE']) AS p(privilege)
   WHERE m.lomowner <> b.oid
     AND (pg_catalog.current_setting('lo_compat_privileges')::boolean
          OR CASE p.privilege WHEN 'SELECT' THEN ${largeObjectPrivilege(serverVersion, "SELECT")}
                              ELSE ${largeObjectPrivilege(serverVersion, "UPDATE")} END)
  UNION ALL
  SELECT 'grant', pg_catalog.pg_describe_object(s.classid, s.objid, s.objsubid), ''
    FROM pg_catalog.pg_shdepend AS s, b, d
   WHERE s.refclassid = 'pg_catalog.pg_authid'::regclass AND s.refobjid = b.oid AND s.deptype = 'a'
     AND (s.dbid = d.oid
          OR (s.dbid = 0 AND (s.classid <> 'pg_catalog.pg_database'::regclass OR s.objid = d.oid)))
     AND NOT (s.classid = 'pg_catalog.pg_namespace'::regclass AND s.objid = 'public'::regnamespace)
) AS r
 GROUP BY r.kind, r.object
 ORDER BY r.kind = 'grant', 1, 2`;
};

const schemasSql = `
SELECT n.nspname AS name, pg_catalog.pg_get_userbyid(n.nspowner) AS owner
  FROM pg_catalog.pg_namespace AS n
 WHERE ${userSchemaCondition("n.oid")} AND ${notExtensionMember("pg_catalog.pg_namespace", "n.oid")}
 ORDER BY 1`;

const relationsSql = `
SELECT n.nspname AS schema, c.relname AS name, c.relkind::text AS kind,
       pg_catalog.pg_get_userbyid(c.relowner) AS owner,
       coalesce(c.reloptions && ARRAY['security_invoker=true', 'security_invoker=on'], false) AS security_invoker
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S', 'c') AND ${reachableSchemaCondition("c.relnamespace")}
   AND ${notExtensionMember("pg_catalog.pg_class", "c.oid")}
 ORDER BY 1, 2`;

const routinesSql = `
SELECT n.nspname AS schema, p.proname AS name,
       p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')' AS signature,
       p.prokind::text AS kind, pg_catalog.pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer,
       coalesce(EXISTS (SELECT 1 FROM unnest(p.proconfig) AS c(setting)
                         WHERE lower(c.setting) LIKE 'role=%' OR lower(c.setting) LIKE 'session_authorization=%'), false) AS sets_role
  FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
 WHERE ${reachableSchemaCondition("p.pronamespace")} AND ${notExtensionMember("pg_catalog.pg_proc", "p.oid")}
 ORDER BY 1, 3`;

const typesSql = `
SELECT CASE t.typtype WHEN 'e' THEN 'enum' WHEN 'd' THEN 'domain' WHEN 'r' THEN 'range'
                      WHEN 'm' THEN 'multirange' WHEN 'b' THEN 'base type' WHEN 'p' THEN 'pseudo-type'
                      ELSE 'composite type' END AS kind,
       t.oid::regtype::text AS object, t.typname::text AS name,
       pg_catalog.pg_get_userbyid(t.typowner) AS owner
  FROM pg_catalog.pg_type AS t
 WHERE ${reachableSchemaCondition("t.typnamespace")} AND ${notExtensionMember("pg_catalog.pg_type", "t.oid")}
   AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type AS a WHERE a.typarray = t.oid)
   AND (t.typtype IN ('e', 'd', 'r', 'm', 'b', 'p')
        OR (t.typtype = 'c' AND (SELECT c.relkind FROM pg_catalog.pg_class AS c WHERE c.oid = t.typrelid) = 'c'))
 ORDER BY 2`;

const otherObjectsSql = `
SELECT 'operator' AS kind, o.oid::regoperator::text AS object, pg_catalog.pg_get_userbyid(o.oprowner) AS owner
  FROM pg_catalog.pg_operator AS o
 WHERE ${reachableSchemaCondition("o.oprnamespace")} AND ${notExtensionMember("pg_catalog.pg_operator", "o.oid")}
UNION ALL
SELECT 'cast', c.castsource::regtype::text || ' AS ' || c.casttarget::regtype::text, NULL
  FROM pg_catalog.pg_cast AS c
 WHERE c.oid >= 16384 AND ${notExtensionMember("pg_catalog.pg_cast", "c.oid")}
UNION ALL
SELECT 'conversion', c.conname::text, pg_catalog.pg_get_userbyid(c.conowner)
  FROM pg_catalog.pg_conversion AS c
 WHERE ${reachableSchemaCondition("c.connamespace")} AND ${notExtensionMember("pg_catalog.pg_conversion", "c.oid")}
UNION ALL
SELECT 'collation', c.collname::text, pg_catalog.pg_get_userbyid(c.collowner)
  FROM pg_catalog.pg_collation AS c
 WHERE ${reachableSchemaCondition("c.collnamespace")} AND ${notExtensionMember("pg_catalog.pg_collation", "c.oid")}
UNION ALL
SELECT 'text search configuration', c.cfgname::text, pg_catalog.pg_get_userbyid(c.cfgowner)
  FROM pg_catalog.pg_ts_config AS c
 WHERE ${reachableSchemaCondition("c.cfgnamespace")} AND ${notExtensionMember("pg_catalog.pg_ts_config", "c.oid")}
UNION ALL
SELECT 'text search dictionary', d.dictname::text, pg_catalog.pg_get_userbyid(d.dictowner)
  FROM pg_catalog.pg_ts_dict AS d
 WHERE ${reachableSchemaCondition("d.dictnamespace")} AND ${notExtensionMember("pg_catalog.pg_ts_dict", "d.oid")}
UNION ALL
SELECT 'statistics object', s.stxname::text, pg_catalog.pg_get_userbyid(s.stxowner)
  FROM pg_catalog.pg_statistic_ext AS s
 WHERE ${reachableSchemaCondition("s.stxnamespace")}
UNION ALL
SELECT 'rule', r.rulename || ' ON ' || r.ev_class::regclass::text, NULL
  FROM pg_catalog.pg_rewrite AS r JOIN pg_catalog.pg_class AS c ON c.oid = r.ev_class
 WHERE r.rulename <> '_RETURN' AND ${reachableSchemaCondition("c.relnamespace")}
UNION ALL
SELECT 'policy', p.polname || ' ON ' || p.polrelid::regclass::text, NULL
  FROM pg_catalog.pg_policy AS p JOIN pg_catalog.pg_class AS c ON c.oid = p.polrelid
 WHERE ${reachableSchemaCondition("c.relnamespace")}
UNION ALL
SELECT 'event trigger', e.evtname::text, pg_catalog.pg_get_userbyid(e.evtowner)
  FROM pg_catalog.pg_event_trigger AS e
 ORDER BY 1, 2`;

// Raw role names, never `::regrole::text`, which quotes any name outside [a-z0-9_$] and would then
// never match the derived name it is compared with.
const grantee = `CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END`;
/** Every grantee but the object's owner, whose rights are implicit. */
const granteeCondition = (ownerColumn: string) => `a.grantee <> ${ownerColumn}`;

const grantsSql = `
SELECT 'database' AS kind, d.datname::text AS object, ${grantee} AS grantee, a.privilege_type AS privilege
  FROM pg_catalog.pg_database AS d, aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) AS a
 WHERE d.datname = current_database() AND ${granteeCondition("d.datdba")}
UNION ALL
SELECT 'schema', n.nspname::text, ${grantee}, a.privilege_type
  FROM pg_catalog.pg_namespace AS n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) AS a
 WHERE ${userSchemaCondition("n.oid")} AND ${granteeCondition("n.nspowner")}
UNION ALL
SELECT CASE WHEN c.relkind = 'S' THEN 'sequence' ELSE 'table' END,
       n.nspname || '.' || c.relname, ${grantee}, a.privilege_type
  FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace,
       aclexplode(coalesce(c.relacl, acldefault(CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END::"char", c.relowner))) AS a
 WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND ${reachableSchemaCondition("c.relnamespace")}
   AND ${notExtensionMember("pg_catalog.pg_class", "c.oid")} AND ${granteeCondition("c.relowner")}
UNION ALL
SELECT 'column', n.nspname || '.' || c.relname || '.' || att.attname, ${grantee}, a.privilege_type
  FROM pg_catalog.pg_attribute AS att JOIN pg_catalog.pg_class AS c ON c.oid = att.attrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace, aclexplode(att.attacl) AS a
 WHERE att.attacl IS NOT NULL AND att.attnum > 0 AND NOT att.attisdropped
   AND ${reachableSchemaCondition("c.relnamespace")} AND ${granteeCondition("c.relowner")}
UNION ALL
SELECT 'routine', n.nspname || '.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')',
       ${grantee}, a.privilege_type
  FROM pg_catalog.pg_proc AS p JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace,
       aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
 WHERE ${reachableSchemaCondition("p.pronamespace")} AND ${notExtensionMember("pg_catalog.pg_proc", "p.oid")}
   AND ${granteeCondition("p.proowner")}
 ORDER BY 1, 2, 3, 4`;

const ownedBySessionSql = `
SELECT 'relation' AS kind, c.oid::regclass::text AS object FROM pg_catalog.pg_class AS c
 WHERE c.relowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
UNION ALL
SELECT 'routine', p.oid::regprocedure::text FROM pg_catalog.pg_proc AS p
 WHERE p.proowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
UNION ALL
SELECT 'type', t.oid::regtype::text FROM pg_catalog.pg_type AS t
 WHERE t.typowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
   AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type AS a WHERE a.typarray = t.oid)
   AND (t.typrelid = 0 OR (SELECT c.relkind FROM pg_catalog.pg_class AS c WHERE c.oid = t.typrelid) = 'c')
UNION ALL
SELECT 'schema', n.nspname::text FROM pg_catalog.pg_namespace AS n
 WHERE n.nspowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
UNION ALL
SELECT 'database', d.datname::text FROM pg_catalog.pg_database AS d
 WHERE d.datname = current_database()
   AND d.datdba = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
 ORDER BY 1, 2`;

const settingsSql = `
SELECT CASE WHEN s.setrole = 0 THEN 'database: ' ELSE 'role: ' END || split_part(x.setting, '=', 1) AS setting
  FROM pg_catalog.pg_db_role_setting AS s, unnest(s.setconfig) AS x(setting)
 WHERE (s.setrole = 0
        AND s.setdatabase = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
        AND lower(x.setting) LIKE 'ekklesia.%')
    OR (s.setrole IN (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = ANY ($1::text[]))
        AND s.setdatabase IN (0, (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())))
 ORDER BY 1`;

/** Expression indexes, expression statistics, and anything run on behalf of a cascading foreign key,
 * that call a user-created function: PostgreSQL runs these as the table's owner (ANALYZE, autovacuum,
 * REINDEX; and `ON DELETE/UPDATE CASCADE, SET NULL, SET DEFAULT`), whoever caused them. */
const executionPathsSql = `
WITH cascade_targets AS (
  SELECT DISTINCT con.conrelid AS relid FROM pg_catalog.pg_constraint AS con
   WHERE con.contype = 'f' AND (con.confdeltype IN ('c', 'n', 'd') OR con.confupdtype IN ('c', 'n', 'd'))
)
SELECT 'index-expression' AS path, i.indexrelid::regclass::text AS object,
       i.indrelid::regclass::text AS "table", d.refobjid::regprocedure::text AS function
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indrelid
  JOIN pg_catalog.pg_depend AS d ON d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = i.indexrelid
                                AND d.refclassid = 'pg_catalog.pg_proc'::regclass
 WHERE ${reachableSchemaCondition("c.relnamespace")} AND ${userFunctionCondition("d.refobjid")}
UNION ALL
SELECT 'statistics-expression', s.stxname::text, s.stxrelid::regclass::text, d.refobjid::regprocedure::text
  FROM pg_catalog.pg_statistic_ext AS s
  JOIN pg_catalog.pg_depend AS d ON d.classid = 'pg_catalog.pg_statistic_ext'::regclass AND d.objid = s.oid
                                AND d.refclassid = 'pg_catalog.pg_proc'::regclass
 WHERE ${reachableSchemaCondition("s.stxnamespace")} AND ${userFunctionCondition("d.refobjid")}
UNION ALL
SELECT 'cascade-trigger', t.tgname::text, t.tgrelid::regclass::text, t.tgfoid::regprocedure::text
  FROM pg_catalog.pg_trigger AS t JOIN cascade_targets AS ct ON ct.relid = t.tgrelid
 WHERE NOT t.tgisinternal
UNION ALL
SELECT 'cascade-default', att.attname::text, ad.adrelid::regclass::text, d.refobjid::regprocedure::text
  FROM pg_catalog.pg_attrdef AS ad JOIN cascade_targets AS ct ON ct.relid = ad.adrelid
  JOIN pg_catalog.pg_attribute AS att ON att.attrelid = ad.adrelid AND att.attnum = ad.adnum
  JOIN pg_catalog.pg_depend AS d ON d.classid = 'pg_catalog.pg_attrdef'::regclass AND d.objid = ad.oid
                                AND d.refclassid = 'pg_catalog.pg_proc'::regclass
 WHERE ${userFunctionCondition("d.refobjid")}
UNION ALL
SELECT 'cascade-check', con.conname::text, con.conrelid::regclass::text, d.refobjid::regprocedure::text
  FROM pg_catalog.pg_constraint AS con JOIN cascade_targets AS ct ON ct.relid = con.conrelid
  JOIN pg_catalog.pg_depend AS d ON d.classid = 'pg_catalog.pg_constraint'::regclass AND d.objid = con.oid
                                AND d.refclassid = 'pg_catalog.pg_proc'::regclass
 WHERE con.contype = 'c' AND ${userFunctionCondition("d.refobjid")}
 ORDER BY 1, 3, 2`;

const triggersSql = `
SELECT c.relname::text AS "table", t.tgname::text AS trigger,
       p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')' AS function
  FROM pg_catalog.pg_trigger AS t JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
  JOIN pg_catalog.pg_proc AS p ON p.oid = t.tgfoid
 WHERE NOT t.tgisinternal AND ${reachableSchemaCondition("c.relnamespace")}
 ORDER BY 1, 2`;

function rowsOf<T>(rows: readonly QueryResultRow[], map: (row: QueryResultRow) => T): readonly T[] {
  return Object.freeze(rows.map((row) => Object.freeze(map(row))));
}

function stringList(value: unknown): readonly string[] {
  return Object.freeze(Array.isArray(value) ? value.map(String) : []);
}

function attributes(row: QueryResultRow): RoleAttributes {
  return {
    bypassRowSecurity: row.bypass_row_security === true,
    createDatabase: row.create_database === true,
    createRole: row.create_role === true,
    memberOf: stringList(row.member_of),
    members: stringList(row.members),
    name: String(row.name),
    replication: row.replication === true,
    superuser: row.superuser === true,
  };
}

/** Anything that runs one query: a pool client, or a migration's own connection. */
export interface DatabaseRoleDiagnosisQueryable {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

/**
 * Reads the diagnosis on the caller's connection, inside whatever transaction it already holds, so
 * every list describes the same moment. Doctor reads it in its own read-only transaction
 * ({@link readDatabaseRoleDiagnosis}); the migration runner reads it inside the migration's
 * transaction, before commit (database trust boundaries P3). Throws on any failure; the caller
 * reports a sanitized message.
 */
export async function readDatabaseRoleDiagnosisOn(
  client: DatabaseRoleDiagnosisQueryable,
): Promise<DatabaseRoleDiagnosis> {
  const session = (await client.query(sessionSql)).rows[0];
  if (session === undefined) {
    throw new Error("The session role is not visible.");
  }
  const database = String(session.database);
  const expected = databaseRoleNames(database);
  const roles = (
    await client.query(rolesSql, [[expected.owner, expected.runtime, expected.sealer]])
  ).rows;
  const provisioned = (name: string, purpose: "owner" | "runtime" | "sealer") => {
    const row = roles.find((candidate) => candidate.name === name);
    return row === undefined
      ? undefined
      : Object.freeze({
          ...attributes(row),
          marked: row.marker === databaseRoleMarker(database, purpose),
        });
  };
  const read = async (sql: string) => (await client.query(sql)).rows;
  const moduleLogins = (
    await client.query(moduleRolesSql, [MODULE_LOGIN_MARKER_PREFIX])
  ).rows.flatMap((row): ModuleLoginDiagnosis[] => {
    const moduleId = moduleOfLoginMarker(database, String(row.marker));
    return moduleId === undefined
      ? []
      : [
          Object.freeze({
            ...attributes(row),
            connectionLimit: Number(row.connection_limit),
            login: row.login === true,
            moduleId,
          }),
        ];
  });
  const moduleTablesRoles = (
    await client.query(moduleRolesSql, [MODULE_TABLES_MARKER_PREFIX])
  ).rows.flatMap((row): ModuleTablesRoleDiagnosis[] => {
    const moduleId = moduleOfTablesMarker(database, String(row.marker));
    return moduleId === undefined
      ? []
      : [Object.freeze({ ...attributes(row), login: row.login === true, moduleId })];
  });
  const serverVersion = Number(
    (await read("SELECT pg_catalog.current_setting('server_version_num')::integer AS version"))[0]
      ?.version,
  );
  const membershipsOf = async (role: string): Promise<readonly RoleMembership[] | undefined> =>
    serverVersion >= 160_000
      ? rowsOf((await client.query(membershipsSql, [role])).rows, (row) => ({
          admin: row.admin === true,
          grantor: String(row.grantor),
          inherit: row.inherit === true,
          role: String(row.role),
          set: row.set === true,
        }))
      : undefined;
  const [connections] = await read(
    `SELECT pg_catalog.current_setting('max_connections')::integer
              - pg_catalog.current_setting('superuser_reserved_connections')::integer
              - coalesce(pg_catalog.current_setting('reserved_connections', true)::integer, 0) AS available`,
  );
  const hasLedger =
    (await read("SELECT to_regclass('public.ekklesia_core_migrations') IS NOT NULL AS present"))[0]
      ?.present === true;
  const retainedModules = hasLedger
    ? (
        await read(
          "SELECT DISTINCT module_id FROM public.ekklesia_core_migrations WHERE module_id <> 'core' ORDER BY 1",
        )
      ).map((row) => String(row.module_id))
    : [];
  const backupRow = (await client.query(backupRoleSql, [expected.backup])).rows[0];
  let backup: BackupRoleDiagnosis | undefined;
  if (backupRow !== undefined) {
    backup = Object.freeze({
      ...attributes(backupRow),
      defaultPrivileges: Number(backupRow.default_privileges ?? 0),
      login: backupRow.login === true,
      marked: backupRow.marker === databaseRoleMarker(database, BACKUP_DATABASE_ROLE_PURPOSE),
      memberships: await membershipsOf(expected.backup),
      ownedObjects: Number(backupRow.owned_objects ?? 0),
      unreadableLargeObjects: Number(
        (await client.query(backupUnreadableLargeObjectsSql(serverVersion), [expected.backup]))
          .rows[0]?.count ?? 0,
      ),
      writable: rowsOf(
        (await client.query(backupWritableSql(serverVersion), [expected.backup])).rows,
        (row) => ({
          kind: String(row.kind),
          object: String(row.object),
          privilege: String(row.privilege),
        }),
      ),
    });
  }
  const diagnosis: DatabaseRoleDiagnosis = Object.freeze({
    availableConnections: Number(connections?.available),
    backup,
    database,
    defaultPrivilegeEntries: Number(
      (await read("SELECT count(*)::int AS count FROM pg_catalog.pg_default_acl"))[0]?.count ?? 0,
    ),
    executionPaths: rowsOf(await read(executionPathsSql), (row) => ({
      function: String(row.function),
      object: String(row.object),
      path: String(row.path),
      table: String(row.table),
    })),
    expected,
    grants: rowsOf(await read(grantsSql), (row) => ({
      grantee: String(row.grantee),
      kind: String(row.kind),
      object: String(row.object),
      privilege: String(row.privilege),
    })),
    otherObjects: rowsOf(await read(otherObjectsSql), (row) => ({
      kind: String(row.kind),
      object: String(row.object),
      ...(row.owner === null ? {} : { owner: String(row.owner) }),
    })),
    moduleLogins: Object.freeze(moduleLogins),
    moduleTablesRoles: Object.freeze(moduleTablesRoles),
    owner: provisioned(expected.owner, "owner"),
    ownerMemberships: await membershipsOf(expected.owner),
    ownedBySession: rowsOf(await read(ownedBySessionSql), (row) => ({
      kind: String(row.kind),
      object: String(row.object),
    })),
    relations: rowsOf(await read(relationsSql), (row) => ({
      kind: String(row.kind),
      name: String(row.name),
      owner: String(row.owner),
      schema: String(row.schema),
      securityInvoker: row.security_invoker === true,
    })),
    routines: rowsOf(await read(routinesSql), (row) => ({
      kind: String(row.kind),
      name: String(row.name),
      owner: String(row.owner),
      schema: String(row.schema),
      securityDefiner: row.security_definer === true,
      setsRole: row.sets_role === true,
      signature: String(row.signature),
    })),
    retainedModules: Object.freeze(retainedModules),
    runtime: provisioned(expected.runtime, "runtime"),
    sealer: provisioned(expected.sealer, "sealer"),
    schemas: rowsOf(await read(schemasSql), (row) => ({
      name: String(row.name),
      owner: String(row.owner),
    })),
    session: Object.freeze({
      ...attributes(session),
      sessionUser: String(session.session_user),
    }),
    // The runtime role's settings, by its derived name, and those of modules' logins: Doctor reads
    // them as the runtime role, and the migration runner as the owner (database trust boundaries P3).
    settings: Object.freeze(
      (
        await client.query(settingsSql, [
          [expected.runtime, ...moduleLogins.map((login) => login.name)],
        ])
      ).rows.map((row) => String(row.setting)),
    ),
    triggers: rowsOf(await read(triggersSql), (row) => ({
      function: String(row.function),
      table: String(row.table),
      trigger: String(row.trigger),
    })),
    types: rowsOf(await read(typesSql), (row) => ({
      kind: String(row.kind),
      name: String(row.name),
      object: String(row.object),
      owner: String(row.owner),
    })),
  });
  return diagnosis;
}

/**
 * What the owner of a module's tables may do beyond that module's own objects, one entry for each object:
 * nothing, once provisioning or a migration run has reconciled the grants. The migration runner asks
 * before it runs any SQL of the module's (ADR 0153 §5), on its own connection. An attribute or a
 * membership isn't in it: the diagnosis has those.
 */
export async function readModuleTablesReachOn(
  client: DatabaseRoleDiagnosisQueryable,
  databaseName: string,
  moduleId: string,
): Promise<readonly EffectivePrivilege[]> {
  const version = await client.query(
    "SELECT pg_catalog.current_setting('server_version_num')::integer AS version",
  );
  const { rows } = await client.query(moduleTablesReachSql(Number(version.rows[0]?.version)), [
    moduleTablesRoleName(databaseName, moduleId),
    moduleTablePrefix(moduleId as ModuleId),
  ]);
  return rowsOf(rows, (row) => ({
    kind: String(row.kind),
    object: String(row.object),
    privilege: String(row.privilege),
  }));
}

/**
 * Reads the diagnosis in one read-only transaction, so every list describes the same moment. Opens
 * its own short-lived pool and always closes it. Throws on any failure; the caller reports a
 * sanitized message.
 */
export async function readDatabaseRoleDiagnosis(
  connectionString: string,
  options: PostgresPoolOptions,
): Promise<DatabaseRoleDiagnosis> {
  const handle = createValidatedPostgresPool(connectionString, options);
  try {
    const client = await handle.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      try {
        return await readDatabaseRoleDiagnosisOn(client);
      } finally {
        await client.query("ROLLBACK").catch(() => undefined);
      }
    } finally {
      client.release();
    }
  } finally {
    await handle.close();
  }
}
