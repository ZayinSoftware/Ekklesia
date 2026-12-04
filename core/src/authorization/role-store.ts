import type { AuthorizationActor, EkklesiaUserId, PermissionId } from "@ekklesia/contracts";
import { isUserActor, scopeTypeIdSchema } from "@ekklesia/contracts";
import { and, asc, count, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
  appendSecurityAuditRecord,
  recordableScope,
  SECURITY_AUDIT_TEXT_MAX_LENGTH,
  type SecurityAuditActor,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import { extendsAccess } from "./delegation.js";
import { NO_DECLARED_SCOPE_TYPES, scopeType as scopeTypeOfScope } from "./holders.js";
import { CORE_ANY_SCOPE_TYPE_PERMISSIONS, type PermissionRegistry } from "./permissions.js";
import {
  ekklesiaCorePermissionRecord,
  ekklesiaCoreRole,
  ekklesiaCoreRoleAssignment,
  ekklesiaCoreRolePermission,
} from "./schema.js";
import { storeAcceptsScopeType } from "./scope-types.js";
import { lockPermissionRecords, suspendedAmong } from "./suspension.js";

/**
 * Roles and role assignments (ADR 0076 §3–§4, ADR 0087 §1 and §5): storage, with the rules the data
 * itself requires. **Who may make each change (ADR 0076 §6) is not checked here**: the routes that
 * call this store check it (task 17). Nothing reads these tables for an authorization decision yet
 * (task 16). Every change commits with its security audit records, or not at all.
 */

export type RoleStoreErrorCode =
  | "ROLE_NOT_FOUND"
  | "ROLE_ARCHIVED"
  | "ROLE_NOT_ARCHIVED"
  | "ROLE_NAME_INVALID"
  | "ROLE_DESCRIPTION_INVALID"
  | "ROLE_SCOPE_TYPE_INVALID"
  | "ROLE_SCOPE_TYPE_IN_USE"
  | "ROLE_PERMISSION_UNREGISTERED"
  | "ROLE_PERMISSION_NOT_ACTIVE"
  | "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED"
  | "ROLE_PERMISSION_ALREADY_PRESENT"
  | "ROLE_PERMISSION_NOT_PRESENT"
  | "ROLE_CHANGE_FAILED"
  | "ROLE_LOOKUP_FAILED"
  | "ROLE_ASSIGNMENT_SCOPE_INVALID"
  | "ROLE_ASSIGNMENT_EXPIRATION_INVALID"
  | "ROLE_ASSIGNMENT_ALREADY_EXISTS"
  | "ROLE_ASSIGNMENT_NOT_FOUND"
  | "ROLE_ASSIGNMENT_LIMIT_INVALID"
  | "ROLE_ASSIGNMENT_CHANGE_FAILED"
  | "ROLE_ASSIGNMENT_LOOKUP_FAILED";

const messages: Readonly<Record<RoleStoreErrorCode, string>> = Object.freeze({
  ROLE_ARCHIVED: "The role is archived.",
  ROLE_ASSIGNMENT_ALREADY_EXISTS: "An equivalent role assignment is already in effect.",
  ROLE_ASSIGNMENT_CHANGE_FAILED: "The role assignment could not be changed.",
  ROLE_ASSIGNMENT_EXPIRATION_INVALID:
    "A role assignment's expiry must be a valid instant in the future.",
  ROLE_ASSIGNMENT_LIMIT_INVALID: "The role assignment page size is invalid.",
  ROLE_ASSIGNMENT_LOOKUP_FAILED: "The role assignments could not be read.",
  ROLE_ASSIGNMENT_NOT_FOUND: "The role assignment was not found or is already revoked.",
  ROLE_ASSIGNMENT_SCOPE_INVALID: "The scope is not valid for this role.",
  ROLE_CHANGE_FAILED: "The role could not be changed.",
  ROLE_DESCRIPTION_INVALID: "A role's description is at most 500 characters.",
  ROLE_LOOKUP_FAILED: "The roles could not be read.",
  ROLE_NAME_INVALID: "A role's name is 1 to 80 characters, with no surrounding spaces.",
  ROLE_NOT_ARCHIVED: "The role is not archived.",
  ROLE_NOT_FOUND: "The role was not found.",
  ROLE_PERMISSION_ALREADY_PRESENT: "The role already contains this permission.",
  ROLE_PERMISSION_NOT_ACTIVE:
    "A permission this change would give is dormant or awaiting review, so the change must wait until it is reviewed.",
  ROLE_PERMISSION_NOT_PRESENT: "The role does not contain this permission.",
  ROLE_PERMISSION_SCOPE_NOT_ACCEPTED: "The permission cannot be held at the role's scope type.",
  ROLE_PERMISSION_UNREGISTERED: "The permission is not registered.",
  ROLE_SCOPE_TYPE_INVALID: "The scope type is not a valid scope type identifier.",
  ROLE_SCOPE_TYPE_IN_USE:
    "A role's scope type cannot change while it has assignments. Create a new role instead.",
});

/** Never carries the underlying database error, SQL text, or stack. */
export class RoleStoreError extends Error {
  readonly code: RoleStoreErrorCode;
  /** For `ROLE_PERMISSION_NOT_ACTIVE`: the permission that is suspended, so an administrator knows
   * what to review. A permission id only, never anything read from the request. */
  readonly permission?: PermissionId;

  constructor(code: RoleStoreErrorCode, permission?: PermissionId) {
    super(messages[code]);
    this.name = "RoleStoreError";
    this.code = code;
    if (permission !== undefined) {
      this.permission = permission;
    }
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export interface RoleRecord {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly scopeType?: string;
  /** Sorted. */
  readonly permissions: readonly PermissionId[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly archivedAt?: Date;
}

export interface RoleAssignmentRecord {
  readonly id: string;
  readonly userId: EkklesiaUserId;
  readonly roleId: string;
  readonly scope?: string;
  readonly createdAt: Date;
  readonly expiresAt?: Date;
  readonly revokedAt?: Date;
}

interface Audited {
  readonly actor: AuthorizationActor;
  /** The request this came from, for its security audit records (ADR 0080 §2). */
  readonly audit?: SecurityAuditRequestContext;
}

export interface CreateRoleInput extends Audited {
  readonly name: string;
  readonly description?: string;
  readonly scopeType?: string;
  readonly permissions: readonly PermissionId[];
}

export interface RoleChangeInput extends Audited {
  readonly roleId: string;
}

export interface AssignRoleInput extends Audited {
  readonly userId: EkklesiaUserId;
  readonly roleId: string;
  readonly scope?: string;
  /** Absent means the assignment never expires. */
  readonly expiresAt?: Date;
}

export interface ChangeAssignmentExpiryInput extends Audited {
  readonly assignmentId: string;
  /** Null makes the assignment permanent. */
  readonly expiresAt: Date | null;
}

export const ROLE_ASSIGNMENT_LIST_MAX_LIMIT = 100;

export interface RoleAssignmentPage {
  readonly assignments: readonly RoleAssignmentRecord[];
  readonly nextBoundary?: { readonly createdAt: Date; readonly id: string };
}

export interface RoleStore {
  createRole(input: CreateRoleInput): Promise<RoleRecord>;
  renameRole(input: RoleChangeInput & { readonly name: string }): Promise<RoleRecord>;
  describeRole(input: RoleChangeInput & { readonly description: string }): Promise<RoleRecord>;
  addRolePermission(
    input: RoleChangeInput & { readonly permission: PermissionId },
  ): Promise<RoleRecord>;
  removeRolePermission(
    input: RoleChangeInput & { readonly permission: PermissionId },
  ): Promise<RoleRecord>;
  /** Null makes the role unscoped. Refused while the role has any unrevoked assignment. */
  changeRoleScopeType(
    input: RoleChangeInput & { readonly scopeType: string | null },
  ): Promise<RoleRecord>;
  archiveRole(input: RoleChangeInput): Promise<RoleRecord>;
  unarchiveRole(input: RoleChangeInput): Promise<RoleRecord>;
  getRole(roleId: string): Promise<RoleRecord | undefined>;
  listRoles(options?: { readonly includeArchived?: boolean }): Promise<readonly RoleRecord[]>;
  assignRole(input: AssignRoleInput): Promise<RoleAssignmentRecord>;
  /** Revokes every unrevoked assignment equivalent to the addressed one (ADR 0019). */
  revokeAssignment(input: Audited & { readonly assignmentId: string }): Promise<void>;
  changeAssignmentExpiry(input: ChangeAssignmentExpiryInput): Promise<RoleAssignmentRecord>;
  /** One assignment by id, revoked or not, or undefined. */
  getAssignment(assignmentId: string): Promise<RoleAssignmentRecord | undefined>;
  listAssignmentsForUser(
    userId: EkklesiaUserId,
    options: {
      readonly limit: number;
      readonly after?: { readonly createdAt: Date; readonly id: string };
      /** Only assignments at one of these scopes, never an unscoped one: a scoped delegate's
       * coverage (ADR 0095 §5), in the query. An empty list returns nothing. */
      readonly scopes?: readonly string[];
    },
  ): Promise<RoleAssignmentPage>;
}

export interface CreateRoleStoreOptions {
  /** This start's registry: only a registered permission can be added (ADR 0076 §3). */
  readonly registry: PermissionRegistry;
  /** The scope types the running modules declare (ADR 0095 §3): a role bound to one of them may
   * hold the two management permissions. Empty by default. */
  readonly declaredScopeTypes?: ReadonlySet<string>;
  /** The scope types the installed modules declare (ADR 0076 §2): nothing is given at a type no
   * installed module owns. Absent: owners are not checked. */
  readonly installedScopeTypes?: ReadonlySet<string>;
  /** Injected only so expiry validation is deterministic under test. */
  readonly now?: () => Date;
}

type Transaction = Parameters<Parameters<AuthorizationDrizzleDatabase["transaction"]>[0]>[0];

function auditActor(actor: AuthorizationActor): SecurityAuditActor {
  return isUserActor(actor) ? { kind: "account", id: actor.userId } : { kind: "system" };
}

function actorId(actor: AuthorizationActor): string | null {
  return isUserActor(actor) ? actor.userId : null;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A role or assignment id that is not a UUID can name nothing; refused before any query. */
function isUuid(value: string): boolean {
  return typeof value === "string" && uuidPattern.test(value);
}

function validName(name: string): string {
  if (typeof name !== "string" || name.length < 1 || name.length > 80 || name.trim() !== name) {
    throw new RoleStoreError("ROLE_NAME_INVALID");
  }
  return name;
}

function validDescription(description: string): string {
  if (typeof description !== "string" || description.length > 500) {
    throw new RoleStoreError("ROLE_DESCRIPTION_INVALID");
  }
  return description;
}

function validScopeType(scopeType: string): string {
  if (!scopeTypeIdSchema.safeParse(scopeType).success) {
    throw new RoleStoreError("ROLE_SCOPE_TYPE_INVALID");
  }
  return scopeType;
}

/**
 * A scope is `<scope type>:<id>`, at most 256 characters (ADR 0076 §1). An unscoped role takes no
 * scope; a scoped role takes none, or one of its own type.
 */
export function validAssignmentScope(
  scope: string | undefined,
  roleScopeType: string | null,
): string | null {
  if (scope === undefined) {
    return null;
  }
  const separator = typeof scope === "string" ? scope.indexOf(":") : -1;
  if (
    roleScopeType === null ||
    separator < 1 ||
    // The assignment's security audit record holds a scope of at most 200 characters.
    scope.length > SECURITY_AUDIT_TEXT_MAX_LENGTH ||
    scope.slice(0, separator) !== roleScopeType ||
    scope.length === separator + 1 ||
    /\s/u.test(scope)
  ) {
    throw new RoleStoreError("ROLE_ASSIGNMENT_SCOPE_INVALID");
  }
  return scope;
}

function assertFutureExpiry(expiresAt: Date | undefined | null, now: Date): void {
  if (expiresAt === undefined || expiresAt === null) {
    return;
  }
  if (
    !(expiresAt instanceof Date) ||
    Number.isNaN(expiresAt.getTime()) ||
    expiresAt.getTime() <= now.getTime()
  ) {
    throw new RoleStoreError("ROLE_ASSIGNMENT_EXPIRATION_INVALID");
  }
}

function rethrow(error: unknown, code: RoleStoreErrorCode): never {
  if (error instanceof RoleStoreError) {
    throw error;
  }
  throw new RoleStoreError(code);
}

interface RoleRow {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly scopeType: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly archivedAt: Date | null;
}

function toRoleRecord(row: RoleRow, permissions: readonly string[]): RoleRecord {
  return Object.freeze({
    createdAt: row.createdAt,
    description: row.description,
    id: row.id,
    name: row.name,
    permissions: Object.freeze([...permissions].sort() as PermissionId[]),
    updatedAt: row.updatedAt,
    ...(row.scopeType === null ? {} : { scopeType: row.scopeType }),
    ...(row.archivedAt === null ? {} : { archivedAt: row.archivedAt }),
  });
}

interface AssignmentRow {
  readonly id: string;
  readonly userId: string;
  readonly roleId: string;
  readonly scope: string | null;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
}

function toAssignmentRecord(row: AssignmentRow): RoleAssignmentRecord {
  return Object.freeze({
    createdAt: row.createdAt,
    id: row.id,
    roleId: row.roleId,
    userId: row.userId as EkklesiaUserId,
    ...(row.scope === null ? {} : { scope: row.scope }),
    ...(row.expiresAt === null ? {} : { expiresAt: row.expiresAt }),
    ...(row.revokedAt === null ? {} : { revokedAt: row.revokedAt }),
  });
}

/** The values that make two assignments the same source (ADR 0076 §4). */
interface AssignmentEquivalence {
  readonly userId: string;
  readonly roleId: string;
  readonly scope: string | null;
}

/**
 * Serializes every assign, revoke, and expiry change touching one equivalence tuple, as grants are
 * (ADR 0019), in the same single-key advisory lock space. The tuple's first element is a tag no grant
 * tuple has, so an assignment and a grant never share a key by construction; a hash collision could
 * only serialize two unrelated tuples, never hide a conflict, because the decision is the exact query
 * below.
 */
async function lockAssignmentEquivalence(
  tx: Transaction,
  equivalence: AssignmentEquivalence,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
      'role-assignment'::text,
      ${equivalence.userId}::text,
      ${equivalence.roleId}::text,
      ${equivalence.scope}::text
    )::text, 0))`,
  );
}

function equivalenceCondition(equivalence: AssignmentEquivalence) {
  return and(
    eq(ekklesiaCoreRoleAssignment.userId, equivalence.userId),
    eq(ekklesiaCoreRoleAssignment.roleId, equivalence.roleId),
    sql`${ekklesiaCoreRoleAssignment.scope} is not distinct from ${equivalence.scope}::text`,
  );
}

const unexpired = () =>
  or(
    isNull(ekklesiaCoreRoleAssignment.expiresAt),
    gt(ekklesiaCoreRoleAssignment.expiresAt, sql`now()`),
  );

export function createRoleStore(
  db: AuthorizationDrizzleDatabase,
  options: CreateRoleStoreOptions,
): RoleStore {
  const now = options.now ?? ((): Date => new Date());
  const registry = options.registry;

  /** The role, locked for this transaction: `update` for an edit, `share` to rely on it. */
  const lockRole = async (
    tx: Transaction,
    roleId: string,
    mode: "update" | "share",
  ): Promise<RoleRow> => {
    if (!isUuid(roleId)) {
      throw new RoleStoreError("ROLE_NOT_FOUND");
    }
    const query = tx
      .select({
        archivedAt: ekklesiaCoreRole.archivedAt,
        createdAt: ekklesiaCoreRole.createdAt,
        description: ekklesiaCoreRole.description,
        id: ekklesiaCoreRole.id,
        name: ekklesiaCoreRole.name,
        scopeType: ekklesiaCoreRole.scopeType,
        updatedAt: ekklesiaCoreRole.updatedAt,
      })
      .from(ekklesiaCoreRole)
      .where(eq(ekklesiaCoreRole.id, roleId));
    const [row] = await (mode === "update" ? query.for("update") : query.for("share"));
    if (row === undefined) {
      throw new RoleStoreError("ROLE_NOT_FOUND");
    }
    return row;
  };

  const permissionsOf = async (
    tx: Pick<Transaction, "select">,
    roleId: string,
  ): Promise<string[]> =>
    (
      await tx
        .select({ permissionId: ekklesiaCoreRolePermission.permissionId })
        .from(ekklesiaCoreRolePermission)
        .where(eq(ekklesiaCoreRolePermission.roleId, roleId))
    ).map((row) => row.permissionId);

  /**
   * ADR 0087 §5: registered, its record `active`, and, in a scoped role, accepting the role's scope
   * type by its **approved** declaration. ADR 0091 §5: nothing it implies is suspended either. The
   * record table is locked (`suspendedAmong`), so the startup comparison and the operator's recovery
   * cannot change a state between this check and the commit.
   */
  const assertAddable = async (
    tx: Transaction,
    permission: PermissionId,
    scopeType: string | null,
  ): Promise<void> => {
    if (!registry.has(permission)) {
      throw new RoleStoreError("ROLE_PERMISSION_UNREGISTERED");
    }
    const suspended = await suspendedAmong(tx, [permission]);
    if (suspended !== undefined) {
      throw new RoleStoreError("ROLE_PERMISSION_NOT_ACTIVE", suspended);
    }
    const [record] = await tx
      .select({
        approvedScopes: ekklesiaCorePermissionRecord.approvedScopes,
        state: ekklesiaCorePermissionRecord.state,
      })
      .from(ekklesiaCorePermissionRecord)
      .where(eq(ekklesiaCorePermissionRecord.permissionId, permission));
    if (record === undefined || record.state !== "active") {
      throw new RoleStoreError("ROLE_PERMISSION_NOT_ACTIVE", permission);
    }
    if (
      scopeType !== null &&
      !(await storeAcceptsScopeType(
        tx,
        permission,
        record.approvedScopes,
        scopeType,
        options.declaredScopeTypes ?? NO_DECLARED_SCOPE_TYPES,
        options.installedScopeTypes,
      ))
    ) {
      throw new RoleStoreError("ROLE_PERMISSION_SCOPE_NOT_ACCEPTED");
    }
  };

  /**
   * ADR 0091 §5: refuses a change that would give a role's permissions while any of them, or
   * anything they imply, is suspended. Takes the record table's lock (`suspendedAmong`). At a scope
   * type, also ADR 0095 §3: a management permission the role holds must accept the type **now**
   * (declared by a running module and reviewed), so nothing gives scoped management at a returned
   * module's scope before its review.
   */
  const assertActive = async (
    tx: Transaction,
    roleId: string,
    scopeType: string | null = null,
  ): Promise<void> => {
    const permissions = await permissionsOf(tx, roleId);
    const suspended = await suspendedAmong(tx, permissions);
    if (suspended !== undefined) {
      throw new RoleStoreError("ROLE_PERMISSION_NOT_ACTIVE", suspended);
    }
    if (scopeType === null) return;
    // A type no installed module owns gives nothing (ADR 0076 §2): nothing new is given at it.
    if (
      options.installedScopeTypes !== undefined &&
      !options.installedScopeTypes.has(scopeType) &&
      !permissions.every((permission) => CORE_ANY_SCOPE_TYPE_PERMISSIONS.has(permission))
    ) {
      throw new RoleStoreError("ROLE_PERMISSION_SCOPE_NOT_ACCEPTED");
    }
    for (const permission of permissions) {
      if (!CORE_ANY_SCOPE_TYPE_PERMISSIONS.has(permission)) continue;
      const [record] = await tx
        .select({ approvedScopes: ekklesiaCorePermissionRecord.approvedScopes })
        .from(ekklesiaCorePermissionRecord)
        .where(eq(ekklesiaCorePermissionRecord.permissionId, permission));
      if (
        record === undefined ||
        !(await storeAcceptsScopeType(
          tx,
          permission,
          record.approvedScopes,
          scopeType,
          options.declaredScopeTypes ?? NO_DECLARED_SCOPE_TYPES,
          options.installedScopeTypes,
        ))
      ) {
        throw new RoleStoreError("ROLE_PERMISSION_SCOPE_NOT_ACCEPTED");
      }
    }
  };

  const touch = async (tx: Transaction, roleId: string, values: Partial<RoleRow> = {}) => {
    await tx
      .update(ekklesiaCoreRole)
      .set({ ...values, updatedAt: sql`now()` })
      .where(eq(ekklesiaCoreRole.id, roleId));
  };

  const recordRole = async (
    tx: Transaction,
    input: Audited,
    action: "role.create" | "role.update" | "role.archive" | "role.unarchive",
    roleId: string,
    extra: {
      readonly permissionId?: string;
      readonly metadata?: Readonly<Record<string, string>>;
    } = {},
  ) => {
    await appendSecurityAuditRecord(tx, {
      action,
      actor: auditActor(input.actor),
      ...securityAuditContextFields(input.audit),
      ...(extra.permissionId === undefined ? {} : { permissionId: extra.permissionId }),
      ...(extra.metadata === undefined ? {} : { metadata: extra.metadata }),
      targetId: roleId,
    });
  };

  const readRole = async (tx: Pick<Transaction, "select">, roleId: string): Promise<RoleRecord> => {
    const [row] = await tx.select().from(ekklesiaCoreRole).where(eq(ekklesiaCoreRole.id, roleId));
    if (row === undefined) {
      throw new RoleStoreError("ROLE_NOT_FOUND");
    }
    return toRoleRecord(row, await permissionsOf(tx, roleId));
  };

  /** One role edit: lock the role, change it, record it, return it. */
  const editRole = async (
    input: RoleChangeInput,
    change: (tx: Transaction, role: RoleRow) => Promise<void>,
  ): Promise<RoleRecord> => {
    try {
      return await db.transaction(async (tx) => {
        const role = await lockRole(tx, input.roleId, "update");
        await change(tx, role);
        return readRole(tx, role.id);
      });
    } catch (error) {
      rethrow(error, "ROLE_CHANGE_FAILED");
    }
  };

  const store: RoleStore = {
    createRole: async (input: CreateRoleInput): Promise<RoleRecord> => {
      const name = validName(input.name);
      const description = validDescription(input.description ?? "");
      const scopeType = input.scopeType === undefined ? null : validScopeType(input.scopeType);
      const permissions = [...new Set(input.permissions)].sort();
      try {
        return await db.transaction(async (tx) => {
          for (const permission of permissions) {
            await assertAddable(tx, permission as PermissionId, scopeType);
          }
          const [row] = await tx
            .insert(ekklesiaCoreRole)
            .values({
              createdByActorId: actorId(input.actor),
              createdByActorType: input.actor.type,
              description,
              name,
              scopeType,
            })
            .returning({ id: ekklesiaCoreRole.id });
          if (row === undefined) {
            throw new Error("role insert returned no row");
          }
          await recordRole(tx, input, "role.create", row.id, {
            ...(scopeType === null ? {} : { metadata: { scopeType } }),
          });
          for (const permission of permissions) {
            await tx.insert(ekklesiaCoreRolePermission).values({
              addedByActorId: actorId(input.actor),
              addedByActorType: input.actor.type,
              permissionId: permission,
              roleId: row.id,
            });
            await recordRole(tx, input, "role.update", row.id, {
              metadata: { change: "permission-added" },
              permissionId: permission,
            });
          }
          return readRole(tx, row.id);
        });
      } catch (error) {
        rethrow(error, "ROLE_CHANGE_FAILED");
      }
    },

    renameRole: async (input) => {
      const name = validName(input.name);
      return editRole(input, async (tx, role) => {
        if (role.name === name) {
          return;
        }
        await touch(tx, role.id, { name });
        await recordRole(tx, input, "role.update", role.id, { metadata: { change: "renamed" } });
      });
    },

    describeRole: async (input) => {
      const description = validDescription(input.description);
      return editRole(input, async (tx, role) => {
        if (role.description === description) {
          return;
        }
        await touch(tx, role.id, { description });
        await recordRole(tx, input, "role.update", role.id, {
          metadata: { change: "description-changed" },
        });
      });
    },

    addRolePermission: async (input) =>
      editRole(input, async (tx, role) => {
        if (role.archivedAt !== null) {
          throw new RoleStoreError("ROLE_ARCHIVED");
        }
        if ((await permissionsOf(tx, role.id)).includes(input.permission)) {
          throw new RoleStoreError("ROLE_PERMISSION_ALREADY_PRESENT");
        }
        await assertAddable(tx, input.permission, role.scopeType);
        await tx.insert(ekklesiaCoreRolePermission).values({
          addedByActorId: actorId(input.actor),
          addedByActorType: input.actor.type,
          permissionId: input.permission,
          roleId: role.id,
        });
        await touch(tx, role.id);
        await recordRole(tx, input, "role.update", role.id, {
          metadata: { change: "permission-added" },
          permissionId: input.permission,
        });
      }),

    removeRolePermission: async (input) =>
      editRole(input, async (tx, role) => {
        const removed = await tx
          .delete(ekklesiaCoreRolePermission)
          .where(
            and(
              eq(ekklesiaCoreRolePermission.roleId, role.id),
              eq(ekklesiaCoreRolePermission.permissionId, input.permission),
            ),
          )
          .returning({ permissionId: ekklesiaCoreRolePermission.permissionId });
        if (removed.length === 0) {
          throw new RoleStoreError("ROLE_PERMISSION_NOT_PRESENT");
        }
        await touch(tx, role.id);
        await recordRole(tx, input, "role.update", role.id, {
          metadata: { change: "permission-removed" },
          permissionId: input.permission,
        });
      }),

    changeRoleScopeType: async (input) => {
      const scopeType = input.scopeType === null ? null : validScopeType(input.scopeType);
      return editRole(input, async (tx, role) => {
        if (role.scopeType === scopeType) {
          return;
        }
        // Any unrevoked assignment, expired or not: an expired one can still be extended.
        const [inUse] = await tx
          .select({ value: count() })
          .from(ekklesiaCoreRoleAssignment)
          .where(
            and(
              eq(ekklesiaCoreRoleAssignment.roleId, role.id),
              isNull(ekklesiaCoreRoleAssignment.revokedAt),
            ),
          );
        if ((inUse?.value ?? 0) > 0) {
          throw new RoleStoreError("ROLE_SCOPE_TYPE_IN_USE");
        }
        if (scopeType !== null) {
          // The table lock, as every check of the records takes it, rather than a row lock per
          // record: one lock, taken in one place, cannot deadlock with the startup comparison.
          await lockPermissionRecords(tx);
          for (const permission of await permissionsOf(tx, role.id)) {
            const [record] = await tx
              .select({ approvedScopes: ekklesiaCorePermissionRecord.approvedScopes })
              .from(ekklesiaCorePermissionRecord)
              .where(eq(ekklesiaCorePermissionRecord.permissionId, permission));
            // The same rule as adding a permission (ADR 0095 §3): a management permission accepts
            // a declared, reviewed scope type too.
            if (
              record === undefined ||
              !(await storeAcceptsScopeType(
                tx,
                permission,
                record.approvedScopes,
                scopeType,
                options.declaredScopeTypes ?? NO_DECLARED_SCOPE_TYPES,
                options.installedScopeTypes,
              ))
            ) {
              throw new RoleStoreError("ROLE_PERMISSION_SCOPE_NOT_ACCEPTED");
            }
          }
        }
        await touch(tx, role.id, { scopeType });
        await recordRole(tx, input, "role.update", role.id, {
          metadata: {
            change: "scope-type-changed",
            ...(scopeType === null ? {} : { scopeType }),
          },
        });
      });
    },

    archiveRole: async (input) =>
      editRole(input, async (tx, role) => {
        if (role.archivedAt !== null) {
          throw new RoleStoreError("ROLE_ARCHIVED");
        }
        await tx
          .update(ekklesiaCoreRole)
          .set({
            archivedAt: sql`now()`,
            archivedByActorId: actorId(input.actor),
            archivedByActorType: input.actor.type,
            updatedAt: sql`now()`,
          })
          .where(eq(ekklesiaCoreRole.id, role.id));
        await recordRole(tx, input, "role.archive", role.id);
      }),

    unarchiveRole: async (input) =>
      editRole(input, async (tx, role) => {
        if (role.archivedAt === null) {
          throw new RoleStoreError("ROLE_NOT_ARCHIVED");
        }
        // Unarchiving gives every assignment of the role its effect again (ADR 0091 §5).
        await assertActive(tx, role.id, role.scopeType);
        await tx
          .update(ekklesiaCoreRole)
          .set({
            archivedAt: null,
            archivedByActorId: null,
            archivedByActorType: null,
            updatedAt: sql`now()`,
          })
          .where(eq(ekklesiaCoreRole.id, role.id));
        await recordRole(tx, input, "role.unarchive", role.id);
      }),

    getRole: async (roleId) => {
      if (!isUuid(roleId)) {
        return undefined;
      }
      try {
        return await readRole(db, roleId);
      } catch (error) {
        if (error instanceof RoleStoreError && error.code === "ROLE_NOT_FOUND") {
          return undefined;
        }
        rethrow(error, "ROLE_LOOKUP_FAILED");
      }
    },

    listRoles: async (listOptions = {}) => {
      try {
        const rows = await db
          .select()
          .from(ekklesiaCoreRole)
          .where(
            listOptions.includeArchived === true ? undefined : isNull(ekklesiaCoreRole.archivedAt),
          )
          .orderBy(asc(ekklesiaCoreRole.name), asc(ekklesiaCoreRole.id));
        const entries = await db
          .select({
            permissionId: ekklesiaCoreRolePermission.permissionId,
            roleId: ekklesiaCoreRolePermission.roleId,
          })
          .from(ekklesiaCoreRolePermission);
        const byRole = new Map<string, string[]>();
        for (const entry of entries) {
          byRole.set(entry.roleId, [...(byRole.get(entry.roleId) ?? []), entry.permissionId]);
        }
        return Object.freeze(rows.map((row) => toRoleRecord(row, byRole.get(row.id) ?? [])));
      } catch (error) {
        rethrow(error, "ROLE_LOOKUP_FAILED");
      }
    },

    assignRole: async (input) => {
      assertFutureExpiry(input.expiresAt, now());
      try {
        return await db.transaction(async (tx) => {
          const role = await lockRole(tx, input.roleId, "share");
          if (role.archivedAt !== null) {
            throw new RoleStoreError("ROLE_ARCHIVED");
          }
          const scope = validAssignmentScope(input.scope, role.scopeType);
          const equivalence = { roleId: role.id, scope, userId: input.userId };
          await lockAssignmentEquivalence(tx, equivalence);
          const [effective] = await tx
            .select({ id: ekklesiaCoreRoleAssignment.id })
            .from(ekklesiaCoreRoleAssignment)
            .where(
              and(
                equivalenceCondition(equivalence),
                isNull(ekklesiaCoreRoleAssignment.revokedAt),
                unexpired(),
              ),
            )
            .limit(1);
          if (effective !== undefined) {
            throw new RoleStoreError("ROLE_ASSIGNMENT_ALREADY_EXISTS");
          }
          // A new assignment gives everything the role yields (ADR 0091 §5): never a suspended
          // permission, which would take effect at its recovery without a review, nor management at
          // a scope type waiting for review (ADR 0095 §3).
          await assertActive(tx, role.id, scope === null ? null : scopeTypeOfScope(scope));
          const [row] = await tx
            .insert(ekklesiaCoreRoleAssignment)
            .values({
              createdByActorId: actorId(input.actor),
              createdByActorType: input.actor.type,
              expiresAt: input.expiresAt ?? null,
              roleId: role.id,
              scope,
              userId: input.userId,
            })
            .returning();
          if (row === undefined) {
            throw new Error("assignment insert returned no row");
          }
          await appendSecurityAuditRecord(tx, {
            action: "role.assign",
            actor: auditActor(input.actor),
            ...securityAuditContextFields(input.audit),
            metadata: {
              roleId: role.id,
              ...(input.expiresAt === undefined
                ? {}
                : { expiresAt: input.expiresAt.toISOString() }),
            },
            scope,
            subjectAccountId: input.userId,
            targetId: row.id,
          });
          return toAssignmentRecord(row);
        });
      } catch (error) {
        rethrow(error, "ROLE_ASSIGNMENT_CHANGE_FAILED");
      }
    },

    revokeAssignment: async (input) => {
      if (!isUuid(input.assignmentId)) {
        throw new RoleStoreError("ROLE_ASSIGNMENT_NOT_FOUND");
      }
      try {
        await db.transaction(async (tx) => {
          // The tuple is immutable, so it is safe to read before the lock; whether the revocation
          // may proceed is settled only under it, exactly as `revokeGrant` does.
          const [target] = await tx
            .select({
              roleId: ekklesiaCoreRoleAssignment.roleId,
              scope: ekklesiaCoreRoleAssignment.scope,
              userId: ekklesiaCoreRoleAssignment.userId,
            })
            .from(ekklesiaCoreRoleAssignment)
            .where(
              and(
                eq(ekklesiaCoreRoleAssignment.id, input.assignmentId),
                isNull(ekklesiaCoreRoleAssignment.revokedAt),
              ),
            );
          if (target === undefined) {
            throw new RoleStoreError("ROLE_ASSIGNMENT_NOT_FOUND");
          }
          await lockAssignmentEquivalence(tx, target);
          const [addressed] = await tx
            .select({ id: ekklesiaCoreRoleAssignment.id })
            .from(ekklesiaCoreRoleAssignment)
            .where(
              and(
                eq(ekklesiaCoreRoleAssignment.id, input.assignmentId),
                isNull(ekklesiaCoreRoleAssignment.revokedAt),
                equivalenceCondition(target),
              ),
            );
          if (addressed === undefined) {
            throw new RoleStoreError("ROLE_ASSIGNMENT_NOT_FOUND");
          }
          const revoked = await tx
            .update(ekklesiaCoreRoleAssignment)
            .set({
              revokedAt: sql`now()`,
              revokedByActorId: actorId(input.actor),
              revokedByActorType: input.actor.type,
            })
            .where(and(equivalenceCondition(target), isNull(ekklesiaCoreRoleAssignment.revokedAt)))
            .returning({ id: ekklesiaCoreRoleAssignment.id });
          for (const row of revoked.sort((left, right) => left.id.localeCompare(right.id))) {
            await appendSecurityAuditRecord(tx, {
              action: "role.assignment.revoke",
              actor: auditActor(input.actor),
              ...securityAuditContextFields(input.audit),
              metadata: { roleId: target.roleId },
              scope: recordableScope(target.scope),
              subjectAccountId: target.userId,
              targetId: row.id,
            });
          }
        });
      } catch (error) {
        rethrow(error, "ROLE_ASSIGNMENT_CHANGE_FAILED");
      }
    },

    changeAssignmentExpiry: async (input) => {
      if (!isUuid(input.assignmentId)) {
        throw new RoleStoreError("ROLE_ASSIGNMENT_NOT_FOUND");
      }
      assertFutureExpiry(input.expiresAt, now());
      try {
        return await db.transaction(async (tx) => {
          const [target] = await tx
            .select({
              roleId: ekklesiaCoreRoleAssignment.roleId,
              scope: ekklesiaCoreRoleAssignment.scope,
              userId: ekklesiaCoreRoleAssignment.userId,
            })
            .from(ekklesiaCoreRoleAssignment)
            .where(
              and(
                eq(ekklesiaCoreRoleAssignment.id, input.assignmentId),
                isNull(ekklesiaCoreRoleAssignment.revokedAt),
              ),
            );
          if (target === undefined) {
            throw new RoleStoreError("ROLE_ASSIGNMENT_NOT_FOUND");
          }
          // The role before the tuple, as `assignRole` takes them, so its permissions cannot change
          // while an extension is decided on them.
          await lockRole(tx, target.roleId, "share");
          await lockAssignmentEquivalence(tx, target);
          const [addressed] = await tx
            .select()
            .from(ekklesiaCoreRoleAssignment)
            .where(
              and(
                eq(ekklesiaCoreRoleAssignment.id, input.assignmentId),
                isNull(ekklesiaCoreRoleAssignment.revokedAt),
              ),
            );
          if (addressed === undefined) {
            throw new RoleStoreError("ROLE_ASSIGNMENT_NOT_FOUND");
          }
          // Extending an expired assignment makes it effective again: refused if another
          // equivalent already is, as creating a second one would be.
          const [other] = await tx
            .select({ id: ekklesiaCoreRoleAssignment.id })
            .from(ekklesiaCoreRoleAssignment)
            .where(
              and(
                equivalenceCondition(target),
                isNull(ekklesiaCoreRoleAssignment.revokedAt),
                unexpired(),
                sql`${ekklesiaCoreRoleAssignment.id} <> ${addressed.id}::uuid`,
              ),
            )
            .limit(1);
          if (other !== undefined) {
            throw new RoleStoreError("ROLE_ASSIGNMENT_ALREADY_EXISTS");
          }
          const from = addressed.expiresAt;
          const to = input.expiresAt;
          if ((from?.getTime() ?? null) === (to?.getTime() ?? null)) {
            return toAssignmentRecord(addressed);
          }
          // Extending or reviving gives everything the role yields for longer (ADR 0091 §5);
          // shortening only takes access away, and is never refused for a suspended permission.
          if (extendsAccess(from, to, now())) {
            await assertActive(
              tx,
              target.roleId,
              addressed.scope === null ? null : scopeTypeOfScope(addressed.scope),
            );
          }
          const [row] = await tx
            .update(ekklesiaCoreRoleAssignment)
            .set({ expiresAt: to })
            .where(eq(ekklesiaCoreRoleAssignment.id, addressed.id))
            .returning();
          if (row === undefined) {
            throw new Error("assignment update returned no row");
          }
          await appendSecurityAuditRecord(tx, {
            action: "role.assignment.expiry.change",
            actor: auditActor(input.actor),
            ...securityAuditContextFields(input.audit),
            metadata: {
              roleId: target.roleId,
              ...(from === null ? {} : { fromExpiresAt: from.toISOString() }),
              ...(to === null ? {} : { toExpiresAt: to.toISOString() }),
            },
            scope: recordableScope(target.scope),
            subjectAccountId: target.userId,
            targetId: addressed.id,
          });
          return toAssignmentRecord(row);
        });
      } catch (error) {
        rethrow(error, "ROLE_ASSIGNMENT_CHANGE_FAILED");
      }
    },

    getAssignment: async (assignmentId) => {
      if (!isUuid(assignmentId)) {
        return undefined;
      }
      try {
        const [row] = await db
          .select()
          .from(ekklesiaCoreRoleAssignment)
          .where(eq(ekklesiaCoreRoleAssignment.id, assignmentId));
        return row === undefined ? undefined : toAssignmentRecord(row);
      } catch {
        throw new RoleStoreError("ROLE_ASSIGNMENT_LOOKUP_FAILED");
      }
    },

    listAssignmentsForUser: async (userId, listOptions) => {
      const limit = listOptions.limit;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > ROLE_ASSIGNMENT_LIST_MAX_LIMIT) {
        throw new RoleStoreError("ROLE_ASSIGNMENT_LIMIT_INVALID");
      }
      if (listOptions.scopes !== undefined && listOptions.scopes.length === 0) {
        return Object.freeze({ assignments: Object.freeze([]) });
      }
      try {
        const after = listOptions.after;
        const rows = await db
          .select()
          .from(ekklesiaCoreRoleAssignment)
          .where(
            and(
              eq(ekklesiaCoreRoleAssignment.userId, userId),
              listOptions.scopes === undefined
                ? undefined
                : inArray(ekklesiaCoreRoleAssignment.scope, [...listOptions.scopes]),
              after === undefined
                ? undefined
                : sql`(${ekklesiaCoreRoleAssignment.createdAt}, ${ekklesiaCoreRoleAssignment.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
            ),
          )
          .orderBy(desc(ekklesiaCoreRoleAssignment.createdAt), desc(ekklesiaCoreRoleAssignment.id))
          .limit(limit + 1);
        const page = rows.slice(0, limit).map(toAssignmentRecord);
        const last = page.at(-1);
        return Object.freeze({
          assignments: Object.freeze(page),
          ...(rows.length > limit && last !== undefined
            ? { nextBoundary: Object.freeze({ createdAt: last.createdAt, id: last.id }) }
            : {}),
        });
      } catch (error) {
        rethrow(error, "ROLE_ASSIGNMENT_LOOKUP_FAILED");
      }
    },
  };
  return Object.freeze(store);
}
