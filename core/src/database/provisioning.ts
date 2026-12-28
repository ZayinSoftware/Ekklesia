import {
  MODULE_LOGIN_CONNECTION_LIMIT,
  MODULE_LOGIN_MARKER_PREFIX,
  MODULE_LOGIN_POSTGRES_VERSION,
  moduleDatabasePassword,
  moduleIdOfTablePrefix,
  moduleLoginRoleMarker,
  moduleLoginRoleName,
  OVERLAPPING_MODULES_SQL,
} from "./module-roles.js";
import {
  CORE_OBJECT_PREFIX,
  createPrivilegeReconciliationSql,
  KNOWN_MODULES_DECLARATIONS,
  normalizeModulePrefixes,
  EXTENSION_MEMBER_CONDITION as notExtensionMember,
  readKnownModulesSql,
  tablesRoleOfSql,
} from "./privileges.js";
import {
  assertDatabaseName,
  BACKUP_DATABASE_ROLE_PURPOSE,
  DATABASE_ROLE_MARKER_PREFIX,
  DATABASE_ROLE_PURPOSES,
  databaseRoleMarker,
  databaseRoleNames,
  dollarQuoteTag,
  type ProvisionedDatabaseRolePurpose,
  scramSha256Verifier,
  sqlLiteral,
} from "./roles.js";

export interface DatabaseProvisioningInput {
  /** The database whose roles are provisioned. The SQL refuses to run anywhere else. */
  readonly databaseName: string;
  /** The owner role's password: verified, turned into a SCRAM verifier here, never sent as text. */
  readonly ownerPassword: string;
  readonly runtimePassword: string;
  /** The sealer role's password: the audit worker's (ADR 0084 P4). */
  readonly sealerPassword: string;
  /**
   * The backup role's password (ADR 0102 §6, slice S1a), when the installation has a backup
   * credential. Without it no backup role is created; one that exists is still brought to the
   * read-only shape below, its password left as it is.
   */
  readonly backupPassword?: string;
  /** The installation's one secret for modules' logins (ADR 0153 §2): each one's password is derived
   * from it here, and only verifiers are sent. */
  readonly moduleDatabaseSecret: string;
  /** Installed modules' table prefixes: each module gets a login, and the module grant rule. */
  readonly modulePrefixes: readonly string[];
}

/**
 * The SQL that provisions an installation's owner, runtime, and sealer roles (ADR 0084 §1, §6, and
 * §7), and each module's two roles (ADR 0153 §1 and §6), for the bootstrap superuser to run, normally through `psql` on the database container's own socket, so
 * that no Ekklesia process ever holds the superuser's credential.
 *
 * One transaction, and idempotent: a clean database, an existing single-role database (every 0.2.x
 * installation), and a database provisioned before all converge on the same state.
 *
 * 1. **Guards.** It refuses unless it runs as a superuser, in exactly the named database. It refuses
 *    to adopt a role that exists without the marker naming this database and purpose, so a
 *    colliding name, or a person's own login, is never taken over. It refuses, naming them, when
 *    schema `public` holds objects that belong to neither Core nor an installed or retained module,
 *    and when the database or anything in `public` grants privileges to a role Ekklesia does not
 *    manage: neither is ever changed silently (ADR 0084, phase P1b).
 * 2. **Roles.** It creates each role, or updates it, as `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
 *    NOREPLICATION NOBYPASSRLS NOINHERIT`, with a SCRAM verifier computed on the client. It removes
 *    every role membership either role has or confers, and every role-level setting either holds.
 *    **The backup role** (ADR 0102 §6) is provisioned the same way when its credential is given, and
 *    then granted exactly one membership, `pg_read_all_data`, `WITH INHERIT TRUE, SET FALSE`: it
 *    reads every table through the membership and can never switch to it, or to anything else.
 *    PostgreSQL 16 is the first with those grant options; provisioning refuses the backup role below
 *    it.
 *    **Each installed module's login** (ADR 0153 §1) is provisioned the same way, with a bound on its
 *    sessions, and refused below PostgreSQL 18. **A removed module's login is closed:** it keeps its
 *    marker and can't sign in, until the module is installed again.
 *    **The owner of each module's tables** (ADR 0153 §1), of the installed modules and of the removed
 *    ones that left tables, can't sign in. Core's owner role may act as it and inherits nothing from it.
 * 3. **The database.** `PUBLIC`, and every role but the database's owner, lose every right on it
 *    (`CONNECT` and `TEMPORARY`); each of these roles gets `CONNECT` only, so none can create
 *    schemas or temporary objects, and no other role can connect. Database-level `ekklesia.*`
 *    settings, which could pre-set the audit's flags, are removed.
 * 4. **Ownership.** Schema `public` and Core's objects are given to the owner role, and each module's to
 *    the owner of that module's tables. No row is read or changed. Extension members stay as their
 *    extension made them.
 * 5. **Grants.** The privilege manifest is applied (`createPrivilegeReconciliationSql`).
 *
 * The superuser itself is never altered, so pointing an installation back at it remains possible
 * (ADR 0084 §7, recovery mode).
 */
export function createDatabaseProvisioningSql(input: DatabaseProvisioningInput): string {
  const database = assertDatabaseName(input.databaseName);
  const names = databaseRoleNames(database);
  const verifiers: Record<ProvisionedDatabaseRolePurpose, string> = {
    owner: scramSha256Verifier(input.ownerPassword),
    runtime: scramSha256Verifier(input.runtimePassword),
    sealer: scramSha256Verifier(input.sealerPassword),
  };
  const backupVerifier =
    input.backupPassword === undefined ? undefined : scramSha256Verifier(input.backupPassword);

  const modulePrefixes = normalizeModulePrefixes(input.modulePrefixes);
  const prefixes = modulePrefixes.map(sqlLiteral);
  const modules = modulePrefixes.map((prefix) => {
    const moduleId = moduleIdOfTablePrefix(prefix);
    return {
      login: moduleLoginRoleName(database, moduleId),
      marker: moduleLoginRoleMarker(database, moduleId),
      verifier: scramSha256Verifier(
        moduleDatabasePassword(input.moduleDatabaseSecret, database, moduleId),
      ),
    };
  });
  const moduleLogins = modules.map(({ login }) => sqlLiteral(login)).join(", ");
  const roleRows = [
    ...DATABASE_ROLE_PURPOSES.map(
      (purpose) =>
        `(${sqlLiteral(names[purpose])}, ${sqlLiteral(databaseRoleMarker(database, purpose))}, ${sqlLiteral(verifiers[purpose])}, -1)`,
    ),
    ...modules.map(
      ({ login, marker, verifier }) =>
        `(${sqlLiteral(login)}, ${sqlLiteral(marker)}, ${sqlLiteral(verifier)}, ${MODULE_LOGIN_CONNECTION_LIMIT})`,
    ),
  ].join(", ");

  const body = `
DECLARE
  target_database constant text := ${sqlLiteral(database)};
  owner_role constant text := ${sqlLiteral(names.owner)};
  runtime_role constant text := ${sqlLiteral(names.runtime)};
  sealer_role constant text := ${sqlLiteral(names.sealer)};
  backup_role constant text := ${sqlLiteral(names.backup)};
  backup_marker constant text := ${sqlLiteral(databaseRoleMarker(database, BACKUP_DATABASE_ROLE_PURPOSE))};
  backup_verifier constant text := ${backupVerifier === undefined ? "NULL" : sqlLiteral(backupVerifier)};
  module_logins constant text[] := ARRAY[${moduleLogins}]::text[];
  module_login text;
  ${KNOWN_MODULES_DECLARATIONS}
  role_entry record;
  member_entry record;
  setting_entry record;
  setting text;
  object record;
  installed_prefixes constant text[] := ARRAY[${prefixes.join(", ")}]::text[];
  retained_prefixes text[] := '{}'::text[];
  unexpected text;
  unexpected_count integer;
  unmanaged text;
BEGIN
  IF NOT coalesce((SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'ekklesia provisioning: run this as the bootstrap superuser';
  END IF;
  IF current_database() <> target_database THEN
    RAISE EXCEPTION 'ekklesia provisioning: connected to a different database than the one named';
  END IF;
  IF current_user IN (owner_role, runtime_role, sealer_role, backup_role)
     OR current_user = ANY (module_logins) THEN
    RAISE EXCEPTION 'ekklesia provisioning: a derived role name is the superuser running this';
  END IF;
  -- Core's functions for modules rely on it (ADR 0153 §4): an audit capture that waits for the commit
  -- runs as the role that made the change, not as the module's login.
  ${readKnownModulesSql(database, modulePrefixes.map(moduleIdOfTablePrefix))}
  IF cardinality(known_modules) > 0
     AND pg_catalog.current_setting('server_version_num')::integer < ${MODULE_LOGIN_POSTGRES_VERSION} THEN
    RAISE EXCEPTION 'ekklesia provisioning: modules'' database roles need PostgreSQL 18 or later';
  END IF;

  -- Everything provisioning is about to take over, it must recognise: Core's namespace, an
  -- installed module's prefix, or the prefix of a module whose migration history is retained
  -- (ADR 0048). Anything else was put there by someone else, so provisioning stops and names it
  -- instead of silently taking it over. Extension members are an extension's and are left alone.
  IF pg_catalog.to_regclass('public.ekklesia_core_migrations') IS NOT NULL THEN
    EXECUTE $retained$SELECT coalesce(array_agg(DISTINCT replace(module_id, '-', '_') || '_'), '{}'::text[])
      FROM public.ekklesia_core_migrations WHERE module_id <> 'core'$retained$ INTO retained_prefixes;
  END IF;
  -- Whose an object is must not depend on what is installed, so this comes before any role or grant.
  ${OVERLAPPING_MODULES_SQL("installed_prefixes", "retained_prefixes")} INTO unexpected;
  IF unexpected IS NOT NULL THEN
    RAISE EXCEPTION 'ekklesia provisioning: modules whose tables'' names cannot be told apart: %. A removed module counts, because its tables stay. Take one of them out of module storage, then run provisioning again.', unexpected;
  END IF;
  SELECT string_agg(o.name, ', ' ORDER BY o.name) FILTER (WHERE o.rank <= 20), count(*)
    INTO unexpected, unexpected_count
    FROM (
      SELECT x.name, row_number() OVER (ORDER BY x.name) AS rank FROM (
        SELECT c.relname::text AS name FROM pg_catalog.pg_class AS c
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
           AND ${notExtensionMember("pg_catalog.pg_class", "c.oid")}
        UNION ALL
        SELECT c.relname::text FROM pg_catalog.pg_class AS c
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
           AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS d
                            WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid
                              AND d.deptype IN ('a', 'i', 'e'))
        UNION ALL
        SELECT p.proname::text FROM pg_catalog.pg_proc AS p
         WHERE p.pronamespace = 'public'::regnamespace
           AND ${notExtensionMember("pg_catalog.pg_proc", "p.oid")}
        UNION ALL
        SELECT t.typname::text FROM pg_catalog.pg_type AS t
         WHERE t.typnamespace = 'public'::regnamespace
           AND (t.typtype IN ('e', 'd', 'r')
                OR (t.typtype = 'c' AND (SELECT c.relkind FROM pg_catalog.pg_class AS c WHERE c.oid = t.typrelid) = 'c'))
           AND ${notExtensionMember("pg_catalog.pg_type", "t.oid")}
      ) AS x
      WHERE NOT starts_with(x.name, ${sqlLiteral(CORE_OBJECT_PREFIX)})
        AND NOT EXISTS (SELECT 1 FROM unnest(installed_prefixes || retained_prefixes) AS m(prefix)
                         WHERE starts_with(x.name, m.prefix))
    ) AS o;
  IF unexpected_count > 0 THEN
    RAISE EXCEPTION 'ekklesia provisioning: % object(s) in schema public belong to neither Core nor an installed or retained module: %. Move them to another schema or remove them, then run provisioning again.',
      unexpected_count, unexpected;
  END IF;

  -- Database-level grants, likewise: only PUBLIC, superusers, and Ekklesia's own roles are revoked.
  SELECT string_agg(DISTINCT pg_catalog.pg_get_userbyid(a.grantee)::text, ', ') INTO unmanaged
    FROM pg_catalog.pg_database AS d, aclexplode(d.datacl) AS a
   WHERE d.datname = target_database AND a.grantee <> 0 AND a.grantee <> d.datdba
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_roles AS r
        WHERE r.oid = a.grantee
          AND (r.rolsuper OR r.rolname IN (owner_role, runtime_role, sealer_role, backup_role)
               OR coalesce(pg_catalog.shobj_description(r.oid, 'pg_authid'), '') LIKE ${sqlLiteral(`${DATABASE_ROLE_MARKER_PREFIX}%`)}));
  IF unmanaged IS NOT NULL THEN
    RAISE EXCEPTION 'ekklesia provisioning: the database grants privileges to roles Ekklesia does not manage: %. Revoke them, then run provisioning again.', unmanaged;
  END IF;

  FOR role_entry IN SELECT * FROM (VALUES ${roleRows}) AS r(name, marker, verifier, connection_limit) LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_entry.name) THEN
      IF pg_catalog.shobj_description(
           (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = role_entry.name), 'pg_authid')
         IS DISTINCT FROM role_entry.marker THEN
        RAISE EXCEPTION 'ekklesia provisioning: a role with a derived name exists and was not provisioned for this database';
      END IF;
      EXECUTE format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT %s VALID UNTIL %L PASSWORD %L',
        role_entry.name, role_entry.connection_limit, 'infinity', role_entry.verifier);
    ELSE
      EXECUTE format('CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT %s PASSWORD %L',
        role_entry.name, role_entry.connection_limit, role_entry.verifier);
      EXECUTE format('COMMENT ON ROLE %I IS %L', role_entry.name, role_entry.marker);
    END IF;

    FOR member_entry IN
      SELECT m.roleid::regrole::text AS granted, m.member::regrole::text AS member,
             m.grantor::regrole::text AS grantor
        FROM pg_catalog.pg_auth_members AS m
       WHERE m.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = role_entry.name)
          OR m.roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = role_entry.name)
    LOOP
      EXECUTE format('REVOKE %s FROM %s GRANTED BY %s',
        member_entry.granted, member_entry.member, member_entry.grantor);
    END LOOP;

    EXECUTE format('ALTER ROLE %I RESET ALL', role_entry.name);
    FOR setting_entry IN
      SELECT d.datname FROM pg_catalog.pg_db_role_setting AS s
        JOIN pg_catalog.pg_database AS d ON d.oid = s.setdatabase
       WHERE s.setrole = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = role_entry.name)
    LOOP
      EXECUTE format('ALTER ROLE %I IN DATABASE %I RESET ALL', role_entry.name, setting_entry.datname);
    END LOOP;
  END LOOP;

  -- A removed module's login is closed (ADR 0153 §1), and gets no right below. It isn't dropped, and
  -- installing the module again opens it. The marker says whose it is: only a superuser can write one.
  FOR role_entry IN
    SELECT r.rolname AS name FROM pg_catalog.pg_roles AS r
     CROSS JOIN LATERAL (SELECT pg_catalog.shobj_description(r.oid, 'pg_authid') AS marker) AS c
     WHERE c.marker = ${sqlLiteral(MODULE_LOGIN_MARKER_PREFIX)}
                      || substring(c.marker FROM '; module=([a-z0-9-]+); ')
                      || '; database=' || target_database
       AND NOT (r.rolname = ANY (module_logins))
  LOOP
    EXECUTE format('ALTER ROLE %I WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD NULL', role_entry.name);
  END LOOP;

  -- The owner of each module's tables (ADR 0153 §1), installed or removed: it can't sign in, and only
  -- Core's owner role may act as it, for that module's migrations and grants. Nothing is inherited.
  FOR role_entry IN SELECT * FROM unnest(known_tables_roles, known_tables_markers) AS r(name, marker) LOOP
    IF role_entry.name = current_user THEN
      RAISE EXCEPTION 'ekklesia provisioning: a derived role name is the superuser running this';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = role_entry.name) THEN
      IF pg_catalog.shobj_description(
           (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = role_entry.name), 'pg_authid')
         IS DISTINCT FROM role_entry.marker THEN
        RAISE EXCEPTION 'ekklesia provisioning: a role with a derived name exists and was not provisioned for this database';
      END IF;
      EXECUTE format('ALTER ROLE %I WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD NULL', role_entry.name);
    ELSE
      EXECUTE format('CREATE ROLE %I WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT', role_entry.name);
      EXECUTE format('COMMENT ON ROLE %I IS %L', role_entry.name, role_entry.marker);
    END IF;
    FOR member_entry IN
      SELECT m.roleid::regrole::text AS granted, m.member::regrole::text AS member,
             m.grantor::regrole::text AS grantor
        FROM pg_catalog.pg_auth_members AS m
       WHERE m.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = role_entry.name)
          OR m.roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = role_entry.name)
    LOOP
      EXECUTE format('REVOKE %s FROM %s GRANTED BY %s',
        member_entry.granted, member_entry.member, member_entry.grantor);
    END LOOP;
    EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE, ADMIN FALSE', role_entry.name, owner_role);
  END LOOP;

  -- The backup role (ADR 0102 §6): provisioned with its credential; one that exists without it is
  -- brought to the same read-only shape, its password left as it is. Never dropped.
  IF backup_verifier IS NOT NULL OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = backup_role) THEN
    IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
      RAISE EXCEPTION 'ekklesia provisioning: the backup role needs PostgreSQL 16 or later';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = backup_role) THEN
      IF pg_catalog.shobj_description(
           (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = backup_role), 'pg_authid')
         IS DISTINCT FROM backup_marker THEN
        RAISE EXCEPTION 'ekklesia provisioning: a role with a derived name exists and was not provisioned for this database';
      END IF;
      IF backup_verifier IS NOT NULL THEN
        EXECUTE format('ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT -1 VALID UNTIL %L PASSWORD %L',
          backup_role, 'infinity', backup_verifier);
      ELSE
        EXECUTE format('ALTER ROLE %I WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT -1',
          backup_role);
      END IF;
    ELSE
      EXECUTE format('CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD %L',
        backup_role, backup_verifier);
      EXECUTE format('COMMENT ON ROLE %I IS %L', backup_role, backup_marker);
    END IF;
    FOR member_entry IN
      SELECT m.roleid::regrole::text AS granted, m.member::regrole::text AS member,
             m.grantor::regrole::text AS grantor
        FROM pg_catalog.pg_auth_members AS m
       WHERE m.member = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = backup_role)
          OR m.roleid = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = backup_role)
    LOOP
      EXECUTE format('REVOKE %s FROM %s GRANTED BY %s',
        member_entry.granted, member_entry.member, member_entry.grantor);
    END LOOP;
    EXECUTE format('ALTER ROLE %I RESET ALL', backup_role);
    FOR setting_entry IN
      SELECT d.datname FROM pg_catalog.pg_db_role_setting AS s
        JOIN pg_catalog.pg_database AS d ON d.oid = s.setdatabase
       WHERE s.setrole = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = backup_role)
    LOOP
      EXECUTE format('ALTER ROLE %I IN DATABASE %I RESET ALL', backup_role, setting_entry.datname);
    END LOOP;
    -- Its one membership: it reads through pg_read_all_data and can never SET ROLE to it.
    EXECUTE format('GRANT pg_read_all_data TO %I WITH INHERIT TRUE, SET FALSE', backup_role);
  END IF;

  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC, %I, %I, %I CASCADE', target_database, owner_role, runtime_role, sealer_role);
  FOR member_entry IN
    SELECT DISTINCT a.grantee::regrole::text AS grantee
      FROM pg_catalog.pg_database AS d, aclexplode(d.datacl) AS a
     WHERE d.datname = target_database AND a.grantee <> 0 AND a.grantee <> d.datdba
  LOOP
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM %s CASCADE', target_database, member_entry.grantee);
  END LOOP;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I, %I, %I', target_database, owner_role, runtime_role, sealer_role);
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = backup_role) THEN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', target_database, backup_role);
  END IF;
  FOREACH module_login IN ARRAY module_logins LOOP
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', target_database, module_login);
  END LOOP;
  FOR setting IN
    SELECT split_part(c.setting, '=', 1)
      FROM pg_catalog.pg_db_role_setting AS s, unnest(s.setconfig) AS c(setting)
     WHERE s.setdatabase = (SELECT oid FROM pg_catalog.pg_database WHERE datname = target_database)
       AND s.setrole = 0
       AND starts_with(lower(c.setting), 'ekklesia.')
  LOOP
    EXECUTE format('ALTER DATABASE %I RESET %I', target_database, setting);
  END LOOP;

  IF pg_catalog.to_regnamespace('public') IS NULL THEN
    RAISE EXCEPTION 'ekklesia provisioning: schema public does not exist';
  END IF;
  EXECUTE format('ALTER SCHEMA public OWNER TO %I', owner_role);

  -- What is a module's by its name goes to the owner of that module's tables, and everything else to
  -- Core's owner role. Tables, views, materialized views, and foreign tables; their indexes, and the
  -- sequences a column owns, follow their table.
  FOR object IN
    SELECT c.oid, c.relkind, owning.role FROM pg_catalog.pg_class AS c
     CROSS JOIN LATERAL (SELECT ${tablesRoleOfSql("c.relname", "owner_role")} AS role) AS owning
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND c.relowner <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = owning.role)
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS ext
                        WHERE ext.classid = 'pg_catalog.pg_class'::regclass AND ext.objid = c.oid AND ext.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %s OWNER TO %I',
      CASE object.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
                          WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,
      object.oid::regclass, object.role);
  END LOOP;
  -- Sequences no column owns.
  FOR object IN
    SELECT c.oid, owning.role FROM pg_catalog.pg_class AS c
     CROSS JOIN LATERAL (SELECT ${tablesRoleOfSql("c.relname", "owner_role")} AS role) AS owning
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
       AND c.relowner <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = owning.role)
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS d
                        WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid
                          AND d.deptype IN ('a', 'i', 'e'))
  LOOP
    EXECUTE format('ALTER SEQUENCE %s OWNER TO %I', object.oid::regclass, object.role);
  END LOOP;
  -- Functions, procedures, and aggregates.
  FOR object IN
    SELECT p.oid, owning.role FROM pg_catalog.pg_proc AS p
     CROSS JOIN LATERAL (SELECT ${tablesRoleOfSql("p.proname", "owner_role")} AS role) AS owning
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proowner <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = owning.role)
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS ext
                        WHERE ext.classid = 'pg_catalog.pg_proc'::regclass AND ext.objid = p.oid AND ext.deptype = 'e')
  LOOP
    EXECUTE format('ALTER ROUTINE %s OWNER TO %I', object.oid::regprocedure, object.role);
  END LOOP;
  -- Enums, domains, ranges, and free-standing composite types. Array and multirange types, and a
  -- table's own row type, follow the type or table they belong to.
  FOR object IN
    SELECT t.oid, owning.role FROM pg_catalog.pg_type AS t
     CROSS JOIN LATERAL (SELECT ${tablesRoleOfSql("t.typname", "owner_role")} AS role) AS owning
     WHERE t.typnamespace = 'public'::regnamespace
       AND t.typowner <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = owning.role)
       AND (t.typtype IN ('e', 'd', 'r')
            OR (t.typtype = 'c' AND (SELECT c.relkind FROM pg_catalog.pg_class AS c WHERE c.oid = t.typrelid) = 'c'))
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS ext
                        WHERE ext.classid = 'pg_catalog.pg_type'::regclass AND ext.objid = t.oid AND ext.deptype = 'e')
  LOOP
    EXECUTE format('ALTER TYPE %s OWNER TO %I', object.oid::regtype, object.role);
  END LOOP;
  -- Operators. Doctor reports any that exist (D10); they still belong to the owner, not the superuser.
  FOR object IN
    SELECT o.oid FROM pg_catalog.pg_operator AS o
     WHERE o.oprnamespace = 'public'::regnamespace
       AND o.oprowner <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = owner_role)
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS ext
                        WHERE ext.classid = 'pg_catalog.pg_operator'::regclass AND ext.objid = o.oid AND ext.deptype = 'e')
  LOOP
    EXECUTE format('ALTER OPERATOR %s OWNER TO %I', object.oid::regoperator, owner_role);
  END LOOP;
END
`;
  const tag = dollarQuoteTag(body, "ekklesia_provision");
  // A first block that carries no verifier: it refuses anyone but a superuser, then stops PostgreSQL
  // from writing a failing statement into the server log for the rest of this transaction, so the
  // verifiers in the block after it can never reach a log (log_min_error_statement and
  // log_statement are a superuser's to set).
  const guard = `
BEGIN
  IF NOT coalesce((SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'ekklesia provisioning: run this as the bootstrap superuser';
  END IF;
  PERFORM pg_catalog.set_config('log_min_error_statement', 'panic', true);
  PERFORM pg_catalog.set_config('log_statement', 'none', true);
END
`;
  const guardTag = dollarQuoteTag(guard, "ekklesia_provision_guard");
  return [
    "-- Ekklesia database role provisioning (ADR 0084). Run as the bootstrap superuser, in the",
    "-- named database, for example through psql on the database container's socket.",
    "BEGIN;",
    "SET LOCAL search_path = pg_catalog, pg_temp;",
    `DO ${guardTag}${guard}${guardTag};`,
    `DO ${tag}${body}${tag};`,
    createPrivilegeReconciliationSql({
      databaseName: database,
      modulePrefixes: input.modulePrefixes,
      runtimeRole: names.runtime,
      sealerRole: names.sealer,
    }),
    "COMMIT;",
    "",
  ].join("\n");
}
