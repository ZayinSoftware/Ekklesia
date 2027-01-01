import { type ModuleId, moduleTablePrefix } from "@ekklesia/contracts";
import {
  MODULE_LOGIN_CONNECTION_LIMIT,
  MODULE_POOL_CONNECTIONS,
  moduleIdOfTablePrefix,
  moduleLoginRoleName,
  moduleTablesRoleName,
  overlappingModules,
  owningModulePrefix,
} from "../database/module-roles.js";
import {
  CORE_FUNCTION_MANIFEST,
  CORE_TABLE_MANIFEST,
  CORE_TRIGGER_MANIFEST,
  isCoreObjectName,
  MODULE_SEQUENCE_PRIVILEGES,
  MODULE_TABLE_PRIVILEGES,
  normalizeModulePrefixes,
} from "../database/privileges.js";
import type { DatabaseRoleDiagnosis, EffectivePrivilege } from "../database/role-diagnosis.js";

/**
 * `pnpm doctor`'s database role checks (ADR 0084, phase P1a; ADR 0153):
 *
 * - `database.roles`: which role the installation connects as. A superuser is a **warning** in
 *   single-role mode, as D6 decides until activation; anything else wrong is a failure.
 * - `database.modules`: each installed module's own login, whether it can sign in, whether the server
 *   has connections enough for all of them (ADR 0153 §3), and the owner of each module's tables, a
 *   removed module's included: it can't sign in, and only Core's owner role may act as it (§1).
 * - `database.privileges`: the grants of the runtime role, the sealer role and each module's login
 *   compared **exactly** with Core's manifest and the module rule (which is for the logins alone). A
 *   missing or an extra
 *   privilege, a `PUBLIC` grant, a wrong owner, a default privilege, or an `ekklesia.*` setting is a
 *   failure; an extra privilege is never a pass.
 * - `database.owner-rights`: D10's detection of objects through which code runs with the owner's
 *   privileges whoever triggers it: Core's owner role's, or a module's tables' owner's. Any one is a
 *   failure, so Doctor never reports a database as ready while one exists.
 *
 * What these checks cannot see is stated on the passing results, not hidden.
 */

export type DatabaseRoleCheckId =
  | "database.roles"
  | "database.modules"
  | "database.privileges"
  | "database.owner-rights";
export type DatabaseRoleCheckStatus = "failure" | "pass" | "skipped" | "warning";

export interface DatabaseRoleCheck {
  readonly id: DatabaseRoleCheckId;
  readonly status: DatabaseRoleCheckStatus;
  readonly summary: string;
  readonly details: readonly string[];
}

export interface DatabaseRoleCheckOptions {
  /** Installed modules' table prefixes, from the modules Doctor discovered. */
  readonly modulePrefixes: readonly string[];
  /** Whether `EKKLESIA_MIGRATION_DATABASE_URL` is in this process's environment. */
  readonly migrationCredentialInEnvironment: boolean;
  /** Whether `EKKLESIA_SEALER_DATABASE_URL` is in this process's environment (ADR 0084 P4). */
  readonly sealerCredentialInEnvironment?: boolean;
  /** Whether `EKKLESIA_BACKUP_DATABASE_URL` is in this process's environment (ADR 0102 §6). */
  readonly backupCredentialInEnvironment?: boolean;
  /** Which installed modules could not sign in as themselves, or why that was not tried
   * (`checkModuleSignIns`). Absent where the caller only reads the catalogs. */
  readonly moduleSignIns?: ModuleSignIns | undefined;
}

/** What came of signing in as each installed module. */
export type ModuleSignIns =
  | { readonly kind: "tried"; readonly refused: readonly string[] }
  | { readonly kind: "secret-missing" }
  | { readonly kind: "secret-invalid" };

/** The connections everything but modules may open, at most: the API's own pool (10), one for each
 * event consumer being delivered to (4), the audit worker, the operator's commands, provisioning and
 * backups. Rounded up, for `database.modules` to warn in time. */
export const CORE_CONNECTIONS = 30;

/** The most entries one check lists; the rest are counted. */
export const DATABASE_ROLE_CHECK_LISTED = 20;

function check(
  id: DatabaseRoleCheckId,
  status: DatabaseRoleCheckStatus,
  summary: string,
  details: readonly string[] = [],
): DatabaseRoleCheck {
  return Object.freeze({ details: Object.freeze([...details]), id, status, summary });
}

function bounded(lines: readonly string[]): readonly string[] {
  if (lines.length <= DATABASE_ROLE_CHECK_LISTED) {
    return lines;
  }
  return [
    ...lines.slice(0, DATABASE_ROLE_CHECK_LISTED),
    `… and ${lines.length - DATABASE_ROLE_CHECK_LISTED} more.`,
  ];
}

const migrationCredentialLine =
  "EKKLESIA_MIGRATION_DATABASE_URL is in this process's environment. Only the migration commands may hold the owner role's credential; keep it in .env.migrations (ADR 0084 §6).";

const backupCredentialLine =
  "EKKLESIA_BACKUP_DATABASE_URL is in this process's environment. Only provisioning and the backups may hold the backup role's credential; keep it in .env.backup or backup.env (ADR 0102 §6).";

const sealerCredentialLine =
  "EKKLESIA_SEALER_DATABASE_URL is in this process's environment. Only the audit worker may hold the sealer role's credential; keep it in .env.audit or audit.env (ADR 0084 P4).";

export function skippedDatabaseRoleChecks(detail: string): readonly DatabaseRoleCheck[] {
  return Object.freeze([
    check("database.roles", "skipped", "Database roles skipped", [detail]),
    check("database.modules", "skipped", "Modules' database logins skipped", [detail]),
    check("database.privileges", "skipped", "Database privileges skipped", [detail]),
    check("database.owner-rights", "skipped", "Owner-rights objects skipped", [detail]),
  ]);
}

export function unavailableDatabaseRoleChecks(): readonly DatabaseRoleCheck[] {
  return Object.freeze([
    check("database.roles", "failure", "Database roles unavailable", [
      "The database's roles and grants could not be read safely.",
    ]),
    check("database.modules", "skipped", "Modules' database logins skipped", [
      "The database's roles could not be read.",
    ]),
    check("database.privileges", "skipped", "Database privileges skipped", [
      "The database's roles could not be read.",
    ]),
    check("database.owner-rights", "skipped", "Owner-rights objects skipped", [
      "The database's roles could not be read.",
    ]),
  ]);
}

function roleProblems(
  label: string,
  role: {
    readonly superuser: boolean;
    readonly createDatabase: boolean;
    readonly createRole: boolean;
    readonly replication: boolean;
    readonly bypassRowSecurity: boolean;
    readonly memberOf: readonly string[];
    readonly members?: readonly string[];
  },
): string[] {
  const problems: string[] = [];
  const attributes = [
    role.superuser && "SUPERUSER",
    role.createDatabase && "CREATEDB",
    role.createRole && "CREATEROLE",
    role.replication && "REPLICATION",
    role.bypassRowSecurity && "BYPASSRLS",
  ].filter((value): value is string => typeof value === "string");
  if (attributes.length > 0) {
    problems.push(`The ${label} role has ${attributes.join(", ")}.`);
  }
  if (role.memberOf.length > 0) {
    problems.push(`The ${label} role is a member of ${role.memberOf.join(", ")}.`);
  }
  // Members OF the role inherit what it may do, can SET ROLE to it, or, holding ADMIN, can grant it
  // to themselves, without any grant of their own showing. Reported for every Ekklesia role, whatever
  // the membership's options (ADR 0084 P4 for the sealer; #235 for the owner and runtime roles).
  if ((role.members ?? []).length > 0) {
    problems.push(
      `${(role.members ?? []).join(", ")} ${(role.members ?? []).length === 1 ? "is a member" : "are members"} of the ${label} role, so ${(role.members ?? []).length === 1 ? "it reaches" : "they reach"} everything the ${label} role may do. Revoke the membership; provisioning again also removes it.`,
    );
  }
  return problems;
}

/**
 * What makes the backup role more than read-only (ADR 0102 §6, slice S1a). It must hold exactly one
 * membership, `pg_read_all_data`, inherited and never settable or grantable; no other membership, no
 * member of its own, nothing owned, no default privilege, and nothing the catalogs say it may do
 * beyond reading. Any of these is a failure: a backup role that can write is worse than none.
 */
function backupProblems(backup: NonNullable<DatabaseRoleDiagnosis["backup"]>): string[] {
  const problems = roleProblems("backup", { ...backup, memberOf: [] });
  if (backup.memberships === undefined) {
    problems.push(
      "This server is older than PostgreSQL 16, so the backup role's membership options cannot be held or checked; the backup role needs PostgreSQL 16 or later.",
    );
  } else {
    // Every grant counts: one role may hold the same membership more than once, from different
    // grantors, and PostgreSQL honours the most permissive. A safe grant never hides an unsafe one.
    const reads = backup.memberships.filter((membership) => membership.role === "pg_read_all_data");
    const others = backup.memberships.filter(
      (membership) => membership.role !== "pg_read_all_data",
    );
    if (others.length > 0) {
      problems.push(
        `The backup role is a member of ${[...new Set(others.map((membership) => membership.role))].join(", ")}; it may be a member of pg_read_all_data only.`,
      );
    }
    if (reads.length === 0) {
      problems.push(
        "The backup role is not a member of pg_read_all_data, so it cannot read what a backup needs. Provision the roles again.",
      );
    }
    for (const read of reads.filter((grant) => !grant.inherit || grant.set || grant.admin)) {
      problems.push(
        `The backup role's membership of pg_read_all_data granted by ${read.grantor} must be inherited and neither settable nor grantable; it is ${[
          read.inherit ? "inherited" : "not inherited",
          read.set ? "settable (SET ROLE)" : "not settable",
          read.admin ? "grantable (ADMIN)" : "not grantable",
        ].join(", ")}.`,
      );
    }
  }
  if (backup.ownedObjects > 0) {
    problems.push(`The backup role owns ${backup.ownedObjects} object(s); it must own nothing.`);
  }
  if (backup.defaultPrivileges > 0) {
    problems.push(
      `${backup.defaultPrivileges} default-privilege entr${backup.defaultPrivileges === 1 ? "y grants" : "ies grant"} the backup role privileges on future objects.`,
    );
  }
  if (backup.unreadableLargeObjects > 0) {
    problems.push(
      `${backup.unreadableLargeObjects} large object(s) exist that the backup role cannot read: pg_read_all_data does not cover large objects, so pg_dump as it fails, and no complete backup can be made. Ekklesia stores none; find what made them.`,
    );
  }
  if (backup.writable.length > 0) {
    problems.push(
      `The backup role may do more than read: ${backup.writable.length} privilege(s), held directly, through a membership, or through PUBLIC.`,
      ...bounded(
        backup.writable.map(
          (entry) => `The backup role may ${entry.privilege} on ${entry.kind} ${entry.object}.`,
        ),
      ),
    );
  }
  return problems;
}

/** The modules this database may hold tables of: the installed ones, and those that were removed and
 * left theirs (ADR 0048), by their prefixes. */
function knownModulePrefixes(
  diagnosis: DatabaseRoleDiagnosis,
  modulePrefixes: readonly string[],
): readonly string[] {
  return normalizeModulePrefixes([
    ...modulePrefixes,
    ...diagnosis.retainedModules.map((moduleId) => moduleTablePrefix(moduleId as ModuleId)),
  ]);
}

type Mode = "split" | "superuser" | "unexpected-role";

function modeOf(diagnosis: DatabaseRoleDiagnosis): Mode {
  if (diagnosis.session.superuser) {
    return "superuser";
  }
  return diagnosis.session.name === diagnosis.expected.runtime ? "split" : "unexpected-role";
}

function rolesCheck(
  diagnosis: DatabaseRoleDiagnosis,
  options: DatabaseRoleCheckOptions,
): DatabaseRoleCheck {
  const { expected, session } = diagnosis;
  const credential = [
    ...(options.migrationCredentialInEnvironment ? [migrationCredentialLine] : []),
    ...(options.sealerCredentialInEnvironment === true ? [sealerCredentialLine] : []),
    ...(options.backupCredentialInEnvironment === true ? [backupCredentialLine] : []),
  ];
  const mode = modeOf(diagnosis);

  if (mode === "superuser" && diagnosis.owner?.marked === true) {
    // The installation was converted (its owner role carries this database's marker), yet the
    // connection is a superuser: either the conversion is unfinished or an operator has switched to
    // recovery mode (ADR 0084 §7). Neither is ordinary readiness, so this is a failure, never a pass
    // and never a mere warning.
    return check("database.roles", "failure", "Converted installation running as a superuser", [
      ...credential,
      `This database has been converted to ${expected.owner} and ${expected.runtime}, but DATABASE_URL connects as the superuser ${session.name}, which bypasses every privilege.`,
      "If the conversion is unfinished, point DATABASE_URL at the runtime role and restart. If this is deliberate recovery mode (ADR 0084 §7), end it the same way once the cause is repaired: provisioning again is idempotent.",
    ]);
  }

  if (mode === "superuser") {
    const details = [
      ...credential,
      "Single-role mode: the API, every module, and the migration commands connect as a PostgreSQL superuser, so no database privilege limits them (ADR 0084).",
      `Provision ${expected.owner} and ${expected.runtime} and point DATABASE_URL at the runtime role. In development: pnpm database:provision. Activation will refuse a superuser runtime role (D6).`,
    ];
    return credential.length > 0
      ? check("database.roles", "failure", "Migration credential in this process", details)
      : check("database.roles", "warning", "One database role, a superuser", details);
  }

  if (mode === "unexpected-role") {
    return check("database.roles", "failure", "Unexpected database role", [
      ...credential,
      `DATABASE_URL connects as ${session.name}, not ${expected.runtime}, the runtime role derived from database ${diagnosis.database} (ADR 0084 D2).`,
      ...(diagnosis.ownedBySession.length > 0
        ? [
            `That role owns ${diagnosis.ownedBySession.length} object(s), so it is not a runtime role.`,
          ]
        : []),
    ]);
  }

  const problems = [...credential, ...roleProblems("runtime", session)];
  if (session.sessionUser !== session.name) {
    problems.push(
      `The connection logged in as ${session.sessionUser} and switched role; the runtime role must log in as itself.`,
    );
  }
  if (diagnosis.ownedBySession.length > 0) {
    problems.push(
      ...bounded(
        diagnosis.ownedBySession.map(
          (object) => `The runtime role owns ${object.kind} ${object.object}.`,
        ),
      ),
    );
  }
  if (diagnosis.owner === undefined) {
    problems.push(`The owner role ${expected.owner} does not exist.`);
  } else {
    // It may act as the owners of modules' tables, and `database.modules` checks how (ADR 0153 §1).
    const tablesRoles = knownModulePrefixes(diagnosis, options.modulePrefixes).map((prefix) =>
      moduleTablesRoleName(diagnosis.database, moduleIdOfTablePrefix(prefix)),
    );
    problems.push(
      ...roleProblems("owner", {
        ...diagnosis.owner,
        memberOf: diagnosis.owner.memberOf.filter((role) => !tablesRoles.includes(role)),
      }),
    );
  }
  if (diagnosis.sealer === undefined) {
    problems.push(
      `The sealer role ${expected.sealer} does not exist, so the audit worker cannot seal or checkpoint (ADR 0084 P4). Provision the roles again, then give the audit service its credential.`,
    );
  } else {
    problems.push(...roleProblems("sealer", diagnosis.sealer));
  }
  if (diagnosis.backup !== undefined) {
    problems.push(...backupProblems(diagnosis.backup));
  }
  if (problems.length > 0) {
    return check("database.roles", "failure", "Database roles misconfigured", problems);
  }

  const unmarked = [diagnosis.owner, diagnosis.runtime, diagnosis.sealer, diagnosis.backup]
    .filter((role) => role !== undefined && !role.marked)
    .map((role) => role?.name);
  const details = [
    `The API connects as ${session.name}; migrations run as ${expected.owner}; the audit worker runs as ${expected.sealer}. None is a superuser, and neither the runtime role nor the sealer role owns anything.`,
  ];
  if (diagnosis.backup !== undefined) {
    details.push(
      `Backups run as ${expected.backup}: read-only, through pg_read_all_data alone, which it inherits and cannot switch to; it owns nothing, and the catalogs give it no privilege beyond reading (ADR 0102 §6). Like every role that can connect, it can still take advisory locks and send notifications.`,
    );
  }
  if (unmarked.length > 0) {
    return check("database.roles", "warning", "Database roles not provisioned by Ekklesia", [
      ...details,
      `${unmarked.join(", ")} lack${unmarked.length === 1 ? "s" : ""} the marker provisioning records; run provisioning so the roles are known to be this installation's.`,
    ]);
  }
  if (diagnosis.backup === undefined) {
    return check("database.roles", "warning", "No backup role", [
      ...details,
      `The backup role ${expected.backup} does not exist, so backups cannot run as a read-only role (ADR 0102 §6). Give provisioning its credential (backup.env, EKKLESIA_BACKUP_DATABASE_URL) and provision the roles again. An installation made by the installer always has it.`,
    ]);
  }
  return check(
    "database.roles",
    "pass",
    "Owner, runtime, sealer, and backup roles separated",
    details,
  );
}

/** The pairs that provisioning, the migration run and reconciliation refuse (ADR 0153), found here from
 * the installed modules and the database's own migration history. */
function overlapLines(
  diagnosis: DatabaseRoleDiagnosis,
  modulePrefixes: readonly string[],
): readonly string[] {
  return overlappingModules(
    normalizeModulePrefixes(modulePrefixes).map(moduleIdOfTablePrefix),
    diagnosis.retainedModules,
  ).map(
    ({ shorter, longer }) =>
      `Modules ${shorter} and ${longer}: a table named ${moduleTablePrefix(longer as ModuleId)}… could be either's.`,
  );
}

/** What is wrong with the owner of one module's tables (ADR 0153 §1). */
function tablesRoleProblems(diagnosis: DatabaseRoleDiagnosis, moduleId: string): string[] {
  const role = diagnosis.moduleTablesRoles.find((candidate) => candidate.moduleId === moduleId);
  if (role === undefined) {
    return [
      `Module ${moduleId}'s tables have no owner role of their own (${moduleTablesRoleName(diagnosis.database, moduleId)}).`,
    ];
  }
  const owner = diagnosis.expected.owner;
  const problems = roleProblems(`${moduleId} module's tables`, {
    ...role,
    members: role.members.filter((member) => member !== owner),
  });
  if (role.login) {
    problems.push(`The owner of module ${moduleId}'s tables can sign in; it never may.`);
  }
  const memberships = (diagnosis.ownerMemberships ?? []).filter(
    (membership) => membership.role === role.name,
  );
  // Every grant counts, as for the backup role: PostgreSQL honours the most permissive one.
  if (
    memberships.length === 0 ||
    memberships.some((membership) => membership.inherit || !membership.set || membership.admin)
  ) {
    problems.push(
      `${owner} must be able to act as the owner of module ${moduleId}'s tables, and inherit nothing from it.`,
    );
  }
  return problems;
}

/**
 * Why a module's migrations may not run yet: what is wrong with the role they run as, or, when nothing
 * is, what that role may do beyond the module's own objects (`readModuleTablesReachOn`). Reconciliation
 * would take a grant back only after they ran, and nothing would show what they had done with it.
 */
export function moduleMigrationRoleProblems(
  diagnosis: DatabaseRoleDiagnosis,
  moduleId: string,
  reach: readonly EffectivePrivilege[],
): readonly string[] {
  const problems = tablesRoleProblems(diagnosis, moduleId);
  if (problems.length > 0) {
    return Object.freeze(problems);
  }
  const who = `The owner of module ${moduleId}'s tables`;
  return Object.freeze(
    reach.map((entry) =>
      entry.kind === "grant"
        ? `${who} was given a right on ${entry.object}.`
        : `${who} may ${entry.privilege} on ${entry.kind} ${entry.object}.`,
    ),
  );
}

function modulesCheck(
  diagnosis: DatabaseRoleDiagnosis,
  options: DatabaseRoleCheckOptions,
): DatabaseRoleCheck {
  const moduleIds = normalizeModulePrefixes(options.modulePrefixes).map(moduleIdOfTablePrefix);
  const mode = modeOf(diagnosis);
  if (mode === "unexpected-role") {
    return check("database.modules", "skipped", "Modules' database logins skipped", [
      "The comparison needs the derived runtime role; see database.roles.",
    ]);
  }
  if (mode === "superuser") {
    return check("database.modules", "skipped", "Modules share the one database role", [
      "Until the roles are provisioned, a mistake in one module can reach every table; see database.roles.",
    ]);
  }

  const overlapping = overlapLines(diagnosis, options.modulePrefixes);
  if (overlapping.length > 0) {
    return check("database.modules", "failure", "Two modules' tables can't be told apart", [
      ...bounded(overlapping),
      "Take one of them out of module storage, then provision the database roles again. Until then nothing says for certain whose their tables are.",
    ]);
  }

  const problems = knownModulePrefixes(diagnosis, options.modulePrefixes)
    .map(moduleIdOfTablePrefix)
    .flatMap((moduleId) => tablesRoleProblems(diagnosis, moduleId));
  for (const moduleId of moduleIds) {
    const login = diagnosis.moduleLogins.find((candidate) => candidate.moduleId === moduleId);
    if (login === undefined) {
      problems.push(
        `Module ${moduleId} has no database login of its own (${moduleLoginRoleName(diagnosis.database, moduleId)}).`,
      );
      continue;
    }
    problems.push(...roleProblems(`${moduleId} module's`, login));
    if (!login.login) {
      problems.push(`Module ${moduleId} is installed, but its database login is closed.`);
    }
    if (login.connectionLimit !== MODULE_LOGIN_CONNECTION_LIMIT) {
      problems.push(
        `Module ${moduleId}'s database login must be bounded to ${MODULE_LOGIN_CONNECTION_LIMIT} sessions.`,
      );
    }
  }
  for (const login of diagnosis.moduleLogins) {
    if (login.login && !moduleIds.includes(login.moduleId)) {
      problems.push(
        `Module ${login.moduleId} is not installed, but its database login is still open.`,
      );
    }
  }
  const signIns = options.moduleSignIns;
  if (moduleIds.length > 0 && signIns !== undefined) {
    if (signIns.kind === "secret-missing") {
      problems.push("EKKLESIA_MODULE_DATABASE_SECRET is not set, so no module can sign in.");
    } else if (signIns.kind === "secret-invalid") {
      problems.push("EKKLESIA_MODULE_DATABASE_SECRET is not 64 lowercase hexadecimal digits.");
    } else if (problems.length === 0) {
      problems.push(
        ...signIns.refused.map(
          (moduleId) => `Module ${moduleId} could not sign in to the database.`,
        ),
      );
    }
  }
  if (problems.length > 0) {
    return check("database.modules", "failure", "Modules' database roles need provisioning", [
      ...bounded(problems),
      "Provision the database roles again: in development, pnpm database:provision. The API does not start a module on another role instead.",
    ]);
  }

  const needed = CORE_CONNECTIONS + moduleIds.length * MODULE_POOL_CONNECTIONS;
  const connections = `Together with everything else they may open ${needed} connections. The server has ${diagnosis.availableConnections}.`;
  if (needed > diagnosis.availableConnections) {
    return check("database.modules", "warning", "Not enough database connections", [
      connections,
      "Raise PostgreSQL's max_connections, or an installed module may have to wait.",
    ]);
  }
  return check(
    "database.modules",
    "pass",
    moduleIds.length === 0
      ? "No module needs a database login"
      : "Each module has a database login of its own",
    moduleIds.length === 0
      ? []
      : [
          `${moduleIds.join(", ")}: each reaches its own tables and Core's functions for modules, and nothing else. Its migrations run as the owner of its tables, which can't sign in.`,
          connections,
          "This limits mistakes and SQL injection. Modules still run in the API's process, so it does not stop a module written to do harm (ADR 0084 §3).",
        ],
  );
}

function key(kind: string, object: string, grantee: string, privilege: string): string {
  return `${kind}\u0000${object}\u0000${grantee}\u0000${privilege}`;
}

function describeKey(value: string): string {
  const [kind, object, grantee, privilege] = value.split("\u0000");
  return `${privilege} on ${kind} ${object} for ${grantee}`;
}

/** The exact grants Core's manifest and the module rule call for: for the runtime role, the sealer
 * role, and each installed module's login, which alone gets anything from the module rule. */
export function expectedRuntimeGrants(
  diagnosis: DatabaseRoleDiagnosis,
  modulePrefixes: readonly string[],
): ReadonlySet<string> {
  // The derived runtime role: Doctor compares as that role, the migration runner as the owner.
  const runtime = diagnosis.expected.runtime;
  const sealer = diagnosis.expected.sealer;
  const installed = normalizeModulePrefixes(modulePrefixes);
  const logins = new Map(
    installed.map((prefix) => [
      prefix,
      moduleLoginRoleName(diagnosis.database, moduleIdOfTablePrefix(prefix)),
    ]),
  );
  const owning = [
    ...installed,
    ...diagnosis.retainedModules.map((moduleId) => moduleTablePrefix(moduleId as ModuleId)),
  ];
  /** The login of the installed module a name belongs to; nobody's when two modules' names fit it. */
  const loginOf = (name: string): string | undefined => {
    const prefix = isCoreObjectName(name) ? undefined : owningModulePrefix(name, owning);
    return prefix === undefined ? undefined : logins.get(prefix);
  };
  const expected = new Set<string>([
    key("database", diagnosis.database, runtime, "CONNECT"),
    key("database", diagnosis.database, diagnosis.expected.owner, "CONNECT"),
    key("database", diagnosis.database, sealer, "CONNECT"),
    key("schema", "public", runtime, "USAGE"),
    key("schema", "public", sealer, "USAGE"),
    // The backup role, when it exists, may connect and nothing more: it reads through its
    // membership of pg_read_all_data, never through a grant (ADR 0102 §6).
    ...(diagnosis.backup === undefined
      ? []
      : [key("database", diagnosis.database, diagnosis.expected.backup, "CONNECT")]),
    ...[...logins.values()].flatMap((login) => [
      key("database", diagnosis.database, login, "CONNECT"),
      key("schema", "public", login, "USAGE"),
    ]),
    ...knownModulePrefixes(diagnosis, modulePrefixes).map((prefix) =>
      key(
        "schema",
        "public",
        moduleTablesRoleName(diagnosis.database, moduleIdOfTablePrefix(prefix)),
        "USAGE",
      ),
    ),
  ]);
  for (const relation of diagnosis.relations) {
    if (relation.schema !== "public") {
      continue;
    }
    const core = CORE_TABLE_MANIFEST[relation.name];
    const object = `public.${relation.name}`;
    if (core !== undefined) {
      for (const privilege of core.runtime) {
        expected.add(key("table", object, runtime, privilege));
      }
      for (const privilege of core.sealer) {
        expected.add(key("table", object, sealer, privilege));
      }
      for (const column of core.sealerUpdateColumns ?? []) {
        expected.add(key("column", `${object}.${column}`, sealer, "UPDATE"));
      }
      continue;
    }
    const login = loginOf(relation.name);
    if (login !== undefined) {
      if (relation.kind === "S") {
        for (const privilege of MODULE_SEQUENCE_PRIVILEGES) {
          expected.add(key("sequence", object, login, privilege));
        }
      } else if (
        relation.kind === "r" ||
        relation.kind === "p" ||
        (relation.kind === "v" && relation.securityInvoker)
      ) {
        for (const privilege of MODULE_TABLE_PRIVILEGES) {
          expected.add(key("table", object, login, privilege));
        }
      }
    }
  }
  for (const routine of diagnosis.routines) {
    if (routine.schema !== "public") {
      continue;
    }
    const core = CORE_FUNCTION_MANIFEST[routine.signature];
    const object = `public.${routine.signature}`;
    if (core !== undefined) {
      if (core.runtimeExecute) {
        expected.add(key("routine", object, runtime, "EXECUTE"));
      }
      if (core.sealerExecute) {
        expected.add(key("routine", object, sealer, "EXECUTE"));
      }
      if (core.moduleExecute) {
        for (const login of logins.values()) {
          expected.add(key("routine", object, login, "EXECUTE"));
        }
      }
      continue;
    }
    const login = loginOf(routine.name);
    if (
      login !== undefined &&
      !routine.securityDefiner &&
      (routine.kind === "f" || routine.kind === "p")
    ) {
      expected.add(key("routine", object, login, "EXECUTE"));
    }
  }
  return expected;
}

const auditSeparationLines = (sealer: string) => [
  "Strict form (ADR 0084 §5, P2): the runtime role appends audit records only through the definer append function, and cannot insert one directly or update the restore marker directly.",
  `Audit worker separated (ADR 0084 §6, P4): only ${sealer} inserts chain links, updates the sealer's five progress columns, and calls the re-baseline and the audit worker's claim and checkpoint functions. The runtime role holds none of these.`,
];

/**
 * The runtime role's, the sealer role's and modules' logins' grants, object ownership, settings, and default privileges compared
 * **exactly** with Core's manifest and the module rule: each difference as one sanitized line, or
 * none. Doctor's `database.privileges` reports them for the runtime role's session; the migration
 * runner checks them as the owner, inside its transaction, before commit (database trust boundaries
 * P3). It never decides by the session's role, so it never skips.
 */
export function privilegeDifferences(
  diagnosis: DatabaseRoleDiagnosis,
  modulePrefixes: readonly string[],
): readonly string[] {
  const expected = expectedRuntimeGrants(diagnosis, modulePrefixes);
  const actual = new Set(
    diagnosis.grants.map((grant) => key(grant.kind, grant.object, grant.grantee, grant.privilege)),
  );
  const missing = [...expected].filter((value) => !actual.has(value)).sort();
  const extra = [...actual].filter((value) => !expected.has(value)).sort();

  const owner = diagnosis.expected.owner;
  const known = knownModulePrefixes(diagnosis, modulePrefixes);
  /** A module's objects belong to the owner of that module's tables, and everything else to Core's
   * owner role (ADR 0153 §1). */
  const ownerOf = (name: string): string => {
    const prefix = isCoreObjectName(name) ? undefined : owningModulePrefix(name, known);
    return prefix === undefined
      ? owner
      : moduleTablesRoleName(diagnosis.database, moduleIdOfTablePrefix(prefix));
  };
  const wrongOwners = [
    ...diagnosis.schemas
      .filter((schema) => schema.name === "public")
      .map((schema) => ({ ...schema, expected: owner, what: `schema ${schema.name}` })),
    ...diagnosis.relations.map((relation) => ({
      expected: ownerOf(relation.name),
      owner: relation.owner,
      what: `relation ${relation.schema}.${relation.name}`,
    })),
    ...diagnosis.routines.map((routine) => ({
      expected: ownerOf(routine.name),
      owner: routine.owner,
      what: `routine ${routine.schema}.${routine.signature}`,
    })),
    ...diagnosis.types.map((type) => ({
      expected: ownerOf(type.name),
      owner: type.owner,
      what: `${type.kind} ${type.object}`,
    })),
  ].filter((object) => object.owner !== undefined && object.owner !== object.expected);

  const problems = [
    ...bounded(overlapLines(diagnosis, modulePrefixes)),
    ...bounded(missing.map((value) => `Missing: ${describeKey(value)}.`)),
    ...bounded(extra.map((value) => `Not in the manifest: ${describeKey(value)}.`)),
    ...bounded(
      wrongOwners.map(
        (object) => `Not owned by ${object.expected}: ${object.what} (owned by ${object.owner}).`,
      ),
    ),
    ...diagnosis.settings.map(
      (setting) =>
        `A ${setting.replace(/^(database|role): /u, "$1-level setting ")} is set; it can change how the runtime role or a module's login behaves without appearing in any grant.`,
    ),
    ...(diagnosis.defaultPrivilegeEntries > 0
      ? [
          `${diagnosis.defaultPrivilegeEntries} default-privilege entr${diagnosis.defaultPrivilegeEntries === 1 ? "y grants" : "ies grant"} privileges to future objects outside the manifest.`,
        ]
      : []),
  ];
  return Object.freeze(problems);
}

function privilegesCheck(
  diagnosis: DatabaseRoleDiagnosis,
  options: DatabaseRoleCheckOptions,
): DatabaseRoleCheck {
  const mode = modeOf(diagnosis);
  if (mode === "superuser") {
    return check("database.privileges", "skipped", "Database privileges not applicable", [
      "A superuser bypasses every privilege, so there is nothing to compare until the roles are provisioned.",
    ]);
  }
  if (mode === "unexpected-role") {
    return check("database.privileges", "skipped", "Database privileges skipped", [
      "The comparison needs the derived runtime role; see database.roles.",
    ]);
  }

  const expected = expectedRuntimeGrants(diagnosis, options.modulePrefixes);
  const problems = privilegeDifferences(diagnosis, options.modulePrefixes);
  if (problems.length > 0) {
    return check("database.privileges", "failure", "Database privileges differ from the manifest", [
      ...problems,
      "Run pnpm migrations:apply to reconcile grants, or provisioning to fix ownership and settings.",
    ]);
  }
  return check("database.privileges", "pass", "Database privileges match the manifest", [
    `${expected.size} grants, exactly as Core's manifest and the module rule require; no PUBLIC grant. Core's objects are owned by ${diagnosis.expected.owner}, and each module's by the owner of that module's tables.`,
    "The runtime role cannot change triggers, functions, grants, or ownership, or change or delete audit records, and holds nothing on a module's tables.",
    ...auditSeparationLines(diagnosis.expected.sealer),
  ]);
}

/** D10: every object or execution path through which code runs with the owner's privileges, or
 * which the allow list (ADR 0084 §4) does not admit for a module. */
export function ownerRightsFindings(
  diagnosis: DatabaseRoleDiagnosis,
  modulePrefixes: readonly string[],
): readonly string[] {
  const prefixes = normalizeModulePrefixes(modulePrefixes);
  const findings: string[] = [];
  const coreTriggers = new Set(CORE_TRIGGER_MANIFEST);

  for (const routine of diagnosis.routines) {
    const qualified = `${routine.schema}.${routine.signature}`;
    const core =
      routine.schema === "public" ? CORE_FUNCTION_MANIFEST[routine.signature] : undefined;
    if (routine.securityDefiner && core?.securityDefiner !== true) {
      findings.push(
        `SECURITY DEFINER function ${qualified}: it runs as its owner for every caller, and as a trigger function it needs no EXECUTE grant.`,
      );
    }
    if (routine.setsRole) {
      findings.push(`Function ${qualified} switches role in its own settings.`);
    }
    if (core !== undefined) {
      continue;
    }
    if (routine.kind === "a" || routine.kind === "w") {
      findings.push(`Aggregate ${qualified}: not an object kind a module may create.`);
    } else if (isCoreObjectName(routine.name)) {
      findings.push(`Function ${qualified} is in Core's namespace, but Core does not ship it.`);
    } else if (!prefixes.some((prefix) => routine.name.startsWith(prefix))) {
      findings.push(
        `Function ${qualified} has no installed module's prefix, so it can shadow a built-in or another function for every caller.`,
      );
    }
  }

  for (const relation of diagnosis.relations) {
    const qualified = `${relation.schema}.${relation.name}`;
    if (relation.kind === "v" && !relation.securityInvoker) {
      findings.push(
        `View ${qualified} is not security_invoker: it reads its tables with its owner's privileges.`,
      );
    } else if (relation.kind === "m") {
      findings.push(
        `Materialized view ${qualified}: its query runs with its owner's privileges whenever it is refreshed.`,
      );
    } else if (relation.kind === "f") {
      findings.push(`Foreign table ${qualified}: not an object kind a module may create.`);
    } else if (
      relation.schema === "public" &&
      relation.kind !== "S" &&
      relation.kind !== "c" &&
      isCoreObjectName(relation.name) &&
      CORE_TABLE_MANIFEST[relation.name] === undefined
    ) {
      findings.push(`Relation ${qualified} is in Core's namespace, but Core does not ship it.`);
    }
  }

  for (const type of diagnosis.types) {
    if (type.kind !== "enum" && type.kind !== "composite type") {
      findings.push(
        `${type.kind[0]?.toUpperCase()}${type.kind.slice(1)} ${type.object}: not an object kind a module may create.`,
      );
    }
  }

  for (const object of diagnosis.otherObjects) {
    const why =
      object.kind === "rule"
        ? "it runs its actions with the table owner's privileges for anyone who writes the table"
        : object.kind === "operator" || object.kind === "cast"
          ? "it can change how other code's expressions resolve"
          : "not an object kind a module may create";
    findings.push(
      `${object.kind[0]?.toUpperCase()}${object.kind.slice(1)} ${object.object}: ${why}.`,
    );
  }

  for (const path of diagnosis.executionPaths) {
    switch (path.path) {
      case "index-expression":
        findings.push(
          `Index ${path.object} on ${path.table} calls ${path.function}; ANALYZE, autovacuum, and REINDEX run it as the table's owner.`,
        );
        break;
      case "statistics-expression":
        findings.push(
          `Statistics object ${path.object} on ${path.table} calls ${path.function}; ANALYZE runs it as the table's owner.`,
        );
        break;
      case "cascade-trigger":
        if (!coreTriggers.has(`${path.table}.${path.object}`)) {
          findings.push(
            `Trigger ${path.object} on ${path.table} calls ${path.function}, and a cascading foreign key modifies ${path.table} as its owner, so the trigger can run with the owner's privileges.`,
          );
        }
        break;
      case "cascade-default":
        findings.push(
          `Column default ${path.table}.${path.object} calls ${path.function}, and a cascading foreign key can evaluate it as the table's owner.`,
        );
        break;
      case "cascade-check":
        findings.push(
          `Check constraint ${path.object} on ${path.table} calls ${path.function}, and a cascading foreign key can evaluate it as the table's owner.`,
        );
        break;
      default:
        findings.push(`${path.path}: ${path.object} on ${path.table} calls ${path.function}.`);
    }
  }

  for (const trigger of diagnosis.triggers) {
    if (
      CORE_TABLE_MANIFEST[trigger.table] !== undefined &&
      !coreTriggers.has(`${trigger.table}.${trigger.trigger}`)
    ) {
      findings.push(
        `Trigger ${trigger.trigger} on Core table ${trigger.table} calls ${trigger.function}, and Core does not ship it.`,
      );
    }
  }

  return Object.freeze(findings);
}

const ownerRightsLimits = [
  "Covers: SECURITY DEFINER and role-switching functions, rules, views without security_invoker, materialized views, operators, casts, aggregates, domains and other non-allowed kinds, functions without a module prefix, functions reached from expression indexes or statistics, and triggers, defaults, and checks reached through cascading foreign keys (D10).",
  "The migration runner refuses these objects when a module's migrations leave one behind, and refuses any change to Core's objects (database trust boundaries P3).",
  "Not covered: an object a migration created, used, and removed within its own run without touching Core's objects. A module's migrations run as the owner of its own tables, so they reach no other module's data, nor Core's (ADR 0153 §5). Isolating a malicious module needs a separate process (ADR 0084 §3).",
];

function ownerRightsCheck(
  diagnosis: DatabaseRoleDiagnosis,
  options: DatabaseRoleCheckOptions,
): DatabaseRoleCheck {
  const findings = ownerRightsFindings(diagnosis, options.modulePrefixes);
  if (findings.length > 0) {
    return check(
      "database.owner-rights",
      "failure",
      `${findings.length} owner-rights object${findings.length === 1 ? "" : "s"} found`,
      [
        ...bounded(findings),
        "Each lets code run with the privileges of the role that owns it: for a module's object, the owner of that module's tables; for any other, Core's owner role, which can alter the audit's protections. Remove the module or the object; nothing here is changed by Doctor.",
      ],
    );
  }
  return check("database.owner-rights", "pass", "No owner-rights objects found", ownerRightsLimits);
}

export function databaseRoleChecks(
  diagnosis: DatabaseRoleDiagnosis,
  options: DatabaseRoleCheckOptions,
): readonly DatabaseRoleCheck[] {
  return Object.freeze([
    rolesCheck(diagnosis, options),
    modulesCheck(diagnosis, options),
    privilegesCheck(diagnosis, options),
    ownerRightsCheck(diagnosis, options),
  ]);
}
