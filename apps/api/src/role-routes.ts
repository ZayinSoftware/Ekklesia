import {
  createUserActor,
  type EkklesiaPrincipal,
  type EkklesiaUserId,
  isAuthenticatedPrincipal,
  type PermissionId,
  safeParsePermissionId,
} from "@ekklesia/contracts";
import type { SecurityAuditActor, SecurityAuditBoundaryRecorder } from "@ekklesia/core/audit";
import {
  AuthorizationEvaluationError,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  type DelegationAuthority,
  type DelegationDecision,
  extendsAccess,
  ROLE_ASSIGNMENT_LIST_MAX_LIMIT,
  type RoleAssignmentRecord,
  type RoleRecord,
  type RoleStore,
  RoleStoreError,
} from "@ekklesia/core/authorization";
import type { Context } from "hono";
import { Hono } from "hono";
import {
  accountReferenceFromQuery,
  parseExactAccountId,
  readJsonExactly,
} from "./account-identifiers.js";
import {
  type AuthorizationMiddlewareOptions,
  getAuthorizedPrincipal,
  requirePermission,
  requireTrustedOrigin,
} from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import {
  admitByReach,
  admittedReach,
  containmentOf,
  coverageUnavailable,
  listableScopes,
  pageScopeLabels,
  parseManagementScope,
  sessionOf,
  withScopeLabel,
} from "./management-scope.js";
import { requestAuditContext, serviceAuditContext } from "./request-audit-context.js";
import type { ScopeDirectoryAccess } from "./scope-directory-access.js";

/**
 * Role and role-assignment administration (ADR 0076 §6, ADR 0091; Stage 2 plan, task 17a).
 *
 * Every route needs its management permission (`core.authorization.roles.manage` to edit roles,
 * `core.authorization.roles.assign` to assign them), and every change that gives or takes access is
 * then decided by the §6 rules (`DelegationAuthority`): granting, revoking, and role edits each
 * follow their own. A refusal is a `403` naming the rule, recorded in the security audit as a
 * refused attempt of the action it would have been. The store records every change it makes.
 *
 * `roles.assign` may be held at a scope (ADR 0095 §5): its holder lists only the assignments at
 * scopes they cover, and a change by id to one outside their coverage answers exactly as an
 * assignment that does not exist, while the attempt is recorded as refused. Every role is listed to
 * anyone who may assign roles. Editing roles stays `roles.manage`, unscoped.
 */

export interface CreateRoleRoutesOptions extends AuthorizationMiddlewareOptions {
  readonly roles: RoleStore;
  readonly delegation: DelegationAuthority;
  readonly trustedOrigins: ReadonlySet<string>;
  /** Injected only so expiry validation is deterministic under test. */
  readonly now?: () => Date;
  readonly audit?: { readonly recorder: SecurityAuditBoundaryRecorder };
  /** The running modules' scope directories (ADR 0095 §4): absent, only equal and unscoped sources
   * cover. */
  readonly scopes?: ScopeDirectoryAccess;
}

type RoleAction =
  | "role.create"
  | "role.update"
  | "role.archive"
  | "role.unarchive"
  | "role.assign"
  | "role.assignment.revoke"
  | "role.assignment.expiry.change";

/** What a refusal record names besides its actor and reason: only what is known by then, and only
 * what was validated (never a raw request value). */
interface RefusalDetail {
  readonly targetId?: string;
  readonly subjectAccountId?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

const DEFAULT_LIST_LIMIT = 50;
const ROLE_KEYS = new Set(["name", "description", "scopeType", "permissions"]);
const ROLE_CHANGE_KEYS = new Set(["name", "description"]);
const ASSIGN_KEYS = new Set(["userId", "roleId", "scope", "expiresAt"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

function auditActorOf(principal: EkklesiaPrincipal): SecurityAuditActor {
  switch (principal.kind) {
    case "authenticated":
      return { id: principal.userId, kind: "account" };
    case "device":
      return { id: principal.deviceId, kind: "device" };
    default:
      return { kind: "anonymous" };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(body: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(body).every((key) => allowed.has(key));
}

/** A strict UTC instant (`2027-01-01T00:00:00.000Z`) strictly in the future, as the grants API takes
 * one. `null` is "never"; `undefined` means the field was absent. */
function parseExpiry(value: unknown, now: Date): Date | null | undefined | "invalid" {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string" || !ISO_INSTANT.test(value)) return "invalid";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) return "invalid";
  return parsed.getTime() > now.getTime() ? parsed : "invalid";
}

function serializeRole(role: RoleRecord) {
  return {
    archivedAt: role.archivedAt?.toISOString() ?? null,
    createdAt: role.createdAt.toISOString(),
    description: role.description,
    id: role.id,
    name: role.name,
    permissions: role.permissions,
    scopeType: role.scopeType ?? null,
    updatedAt: role.updatedAt.toISOString(),
  };
}

function serializeAssignment(assignment: RoleAssignmentRecord) {
  return {
    createdAt: assignment.createdAt.toISOString(),
    expiresAt: assignment.expiresAt?.toISOString() ?? null,
    id: assignment.id,
    revokedAt: assignment.revokedAt?.toISOString() ?? null,
    roleId: assignment.roleId,
    scope: assignment.scope ?? null,
    userId: assignment.userId,
  };
}

const notFound = new Set(["ROLE_NOT_FOUND", "ROLE_ASSIGNMENT_NOT_FOUND"]);
const conflicts = new Set([
  "ROLE_ARCHIVED",
  "ROLE_NOT_ARCHIVED",
  "ROLE_SCOPE_TYPE_IN_USE",
  "ROLE_PERMISSION_ALREADY_PRESENT",
  "ROLE_PERMISSION_NOT_PRESENT",
  "ROLE_PERMISSION_NOT_ACTIVE",
  "ROLE_ASSIGNMENT_ALREADY_EXISTS",
]);
const invalid = new Set([
  "ROLE_NAME_INVALID",
  "ROLE_DESCRIPTION_INVALID",
  "ROLE_SCOPE_TYPE_INVALID",
  "ROLE_PERMISSION_UNREGISTERED",
  "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED",
  "ROLE_ASSIGNMENT_SCOPE_INVALID",
  "ROLE_ASSIGNMENT_EXPIRATION_INVALID",
  "ROLE_ASSIGNMENT_LIMIT_INVALID",
]);

/** The store's own codes and messages are already sanitized; anything else is a `503`. */
function storeErrorResponse(c: Context, error: unknown): Response {
  c.header("Cache-Control", "no-store");
  if (error instanceof RoleStoreError) {
    const status = notFound.has(error.code)
      ? 404
      : conflicts.has(error.code)
        ? 409
        : invalid.has(error.code)
          ? 400
          : 503;
    return c.json(
      {
        code: error.code,
        // The suspended permission, for ROLE_PERMISSION_NOT_ACTIVE (ADR 0091 §5).
        ...(error.permission === undefined ? {} : { permission: error.permission }),
      },
      status,
    );
  }
  // The §6 decision could not read the delegator's access: a failure, never a refusal.
  if (error instanceof AuthorizationEvaluationError) {
    return c.json({ code: error.code }, 503);
  }
  return c.json({ code: "INTERNAL_ERROR" }, 503);
}

function encodeCursor(boundary: { readonly createdAt: Date; readonly id: string }): string {
  return Buffer.from(
    JSON.stringify([boundary.createdAt.toISOString(), boundary.id]),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(
  cursor: string,
): { readonly createdAt: Date; readonly id: string } | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      typeof value[0] !== "string" ||
      typeof value[1] !== "string" ||
      !ISO_INSTANT.test(value[0]) ||
      !UUID.test(value[1])
    ) {
      return undefined;
    }
    return { createdAt: new Date(value[0]), id: value[1] };
  } catch {
    return undefined;
  }
}

export function createRoleRoutes(options: CreateRoleRoutesOptions): Hono {
  const routes = new Hono();
  const now = options.now ?? ((): Date => new Date());
  const requireOrigin = requireTrustedOrigin(options.trustedOrigins);
  const bodyLimit = platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES);

  const record = (
    c: Context,
    principal: EkklesiaPrincipal,
    action: RoleAction,
    reasonCode: string,
    extra: RefusalDetail & { readonly permissionId?: string } = {},
  ): void => {
    // Best effort: a record that cannot be taken never changes the response (ADR 0080 §5).
    try {
      options.audit?.recorder.record({
        input: {
          ...requestAuditContext(c),
          ...extra,
          action,
          actor: auditActorOf(principal),
          outcome: "refused",
          reasonCode,
        },
      });
    } catch {
      // The recorder never throws; if one did, the refusal still answers as it would.
    }
  };

  /** A refused §6 decision: `403`, naming the rule and, when it is about one, the permission the
   * delegator lacks. The delegator learns only about their own access. */
  const refuse = (
    c: Context,
    principal: EkklesiaPrincipal,
    action: RoleAction,
    decision: Extract<DelegationDecision, { allowed: false }>,
    extra: RefusalDetail = {},
  ): Response => {
    // A suspended permission is the data's conflict, not the caller's lack of authority: the same
    // `409` the store gives an owner, unrecorded like every conflict (ADR 0091 §5).
    if (decision.reason === "suspended") {
      c.header("Cache-Control", "no-store");
      return c.json(
        {
          code: "ROLE_PERMISSION_NOT_ACTIVE",
          ...(decision.permission === undefined ? {} : { permission: decision.permission }),
        },
        409,
      );
    }
    record(c, principal, action, decision.reason, {
      ...extra,
      ...(decision.permission === undefined ? {} : { permissionId: decision.permission }),
    });
    c.header("Cache-Control", "no-store");
    return c.json(
      {
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        reason: decision.reason,
        ...(decision.permission === undefined ? {} : { permission: decision.permission }),
      },
      403,
    );
  };

  // A refusal at a gate has read nothing: the role or assignment id the caller named is not a
  // known target, so it is not recorded as one (review of #254). Refusals after the route has read
  // the role or assignment keep its id.
  const gate = (permission: PermissionId, action: RoleAction) =>
    requirePermission(options, permission, {
      onDenied: (c, principal) => record(c, principal, action, "not-permitted"),
    });
  const manage = (action: RoleAction) => gate(CORE_AUTHORIZATION_ROLES_MANAGE, action);
  // Admission from the delegable reach (ADR 0095 §5): roles.assign held from a role or an explicit
  // grant, unscoped or at a scope.
  const admitAssigner = admitByReach(options.delegation, CORE_AUTHORIZATION_ROLES_ASSIGN);
  const assign = (action: RoleAction) =>
    requirePermission(options, CORE_AUTHORIZATION_ROLES_ASSIGN, {
      decide: admitAssigner,
      onDenied: (c, principal) => record(c, principal, action, "not-permitted"),
    });
  /**
   * A change by id to an assignment outside the delegate's coverage (ADR 0095 §5): answered exactly
   * as an assignment that does not exist, and recorded as a refused attempt.
   */
  const outsideCoverage = (
    c: Context,
    principal: EkklesiaPrincipal,
    action: RoleAction,
    assignment: RoleAssignmentRecord,
  ): Response => {
    record(c, principal, action, "not-permitted", {
      metadata: { roleId: assignment.roleId },
      subjectAccountId: assignment.userId,
      targetId: assignment.id,
    });
    return c.json({ code: "ROLE_ASSIGNMENT_NOT_FOUND" }, 404);
  };
  /**
   * A change by id to no live assignment (none with that id, or revoked): recorded on the same
   * refusal path, with `target-not-found` and no target or subject, so the record never claims the
   * assignment exists (ADR 0095 §5).
   */
  const noSuchAssignment = (c: Context, principal: EkklesiaPrincipal, action: RoleAction) => {
    record(c, principal, action, "target-not-found");
    return c.json({ code: "ROLE_ASSIGNMENT_NOT_FOUND" }, 404);
  };

  const signedIn = (c: Context) => {
    c.header("Cache-Control", "no-store");
    const principal = getAuthorizedPrincipal(c);
    return isAuthenticatedPrincipal(principal) ? principal : undefined;
  };

  const readBody = async (c: Context): Promise<Record<string, unknown> | undefined> => {
    try {
      const body: unknown = await c.req.json();
      return isRecord(body) ? body : undefined;
    } catch {
      return undefined;
    }
  };

  /** An assignment's body names its Account, so it is read from its own bytes (ADR 0100, 273a). */
  const readAccountBody = async (c: Context): Promise<Record<string, unknown> | undefined> => {
    try {
      const body: unknown = await readJsonExactly(c);
      return isRecord(body) ? body : undefined;
    } catch {
      return undefined;
    }
  };

  const role = async (roleId: string): Promise<RoleRecord | undefined> =>
    UUID.test(roleId) ? options.roles.getRole(roleId) : undefined;

  // ----- Reading roles: either management permission ------------------------------------------

  /** Listing and reading roles: holders of `roles.manage`, or of `roles.assign` from a delegable
   * source anywhere (an assigner chooses among roles; ADR 0095 §5). Every role is listed. */
  const requireRoleReader = async (c: Context, next: () => Promise<void>) => {
    c.header("Cache-Control", "no-store");
    let principal: EkklesiaPrincipal;
    try {
      principal = await options.runtime.resolvePrincipal(c.req.raw.headers);
    } catch {
      return c.json({ code: "PRINCIPAL_RESOLUTION_FAILED" }, 503);
    }
    let allowed: boolean;
    try {
      allowed =
        (
          await options.evaluator.authorize({
            baseline: "restricted",
            permission: CORE_AUTHORIZATION_ROLES_MANAGE,
            principal,
          })
        ).allowed ||
        (await options.delegation.reach(principal, CORE_AUTHORIZATION_ROLES_ASSIGN)).kind !==
          "none";
    } catch {
      return c.json({ code: "AUTHORIZATION_EVALUATION_FAILED" }, 503);
    }
    if (!allowed) {
      return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    }
    await next();
    return undefined;
  };

  routes.get("/api/v1/roles", requireRoleReader, async (c) => {
    const includeArchived = c.req.query("includeArchived");
    if (
      includeArchived !== undefined &&
      includeArchived !== "true" &&
      includeArchived !== "false"
    ) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    try {
      const roles = await options.roles.listRoles({ includeArchived: includeArchived === "true" });
      return c.json({ roles: roles.map(serializeRole) }, 200);
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });

  routes.get("/api/v1/roles/:roleId", requireRoleReader, async (c) => {
    try {
      const found = await role(c.req.param("roleId") ?? "");
      return found === undefined
        ? c.json({ code: "ROLE_NOT_FOUND" }, 404)
        : c.json({ role: serializeRole(found) }, 200);
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });

  // ----- Editing roles: roles.manage, and §6's editing rules ---------------------------------

  /** Creating a role gives nobody anything: only assigning does, under the granting rule. */
  routes.post("/api/v1/roles", requireOrigin, bodyLimit, manage("role.create"), async (c) => {
    const principal = signedIn(c);
    if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    const body = await readBody(c);
    if (
      body === undefined ||
      !onlyKeys(body, ROLE_KEYS) ||
      typeof body.name !== "string" ||
      (body.description !== undefined && typeof body.description !== "string") ||
      (body.scopeType !== undefined &&
        body.scopeType !== null &&
        typeof body.scopeType !== "string") ||
      (body.permissions !== undefined && !Array.isArray(body.permissions))
    ) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    const permissions: PermissionId[] = [];
    for (const value of (body.permissions as unknown[] | undefined) ?? []) {
      const parsed = safeParsePermissionId(value);
      if (!parsed.success) return c.json({ code: "INVALID_REQUEST" }, 400);
      permissions.push(parsed.data);
    }
    try {
      const created = await options.roles.createRole({
        actor: createUserActor(principal.userId),
        audit: await serviceAuditContext(c, options.runtime, principal.userId),
        name: body.name,
        permissions,
        ...(typeof body.description === "string" ? { description: body.description } : {}),
        ...(typeof body.scopeType === "string" ? { scopeType: body.scopeType } : {}),
      });
      return c.json({ role: serializeRole(created) }, 201);
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });

  /** Renaming and describing change no access. */
  routes.patch(
    "/api/v1/roles/:roleId",
    requireOrigin,
    bodyLimit,
    manage("role.update"),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const body = await readBody(c);
      if (
        body === undefined ||
        !onlyKeys(body, ROLE_CHANGE_KEYS) ||
        (body.name === undefined && body.description === undefined) ||
        (body.name !== undefined && typeof body.name !== "string") ||
        (body.description !== undefined && typeof body.description !== "string")
      ) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      const roleId = c.req.param("roleId");
      try {
        if ((await role(roleId)) === undefined) return c.json({ code: "ROLE_NOT_FOUND" }, 404);
        const actor = createUserActor(principal.userId);
        const audit = await serviceAuditContext(c, options.runtime, principal.userId);
        let updated: RoleRecord | undefined;
        if (typeof body.name === "string") {
          updated = await options.roles.renameRole({ actor, audit, name: body.name, roleId });
        }
        if (typeof body.description === "string") {
          updated = await options.roles.describeRole({
            actor,
            audit,
            description: body.description,
            roleId,
          });
        }
        return c.json({ role: serializeRole(updated as RoleRecord) }, 200);
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  /** Adding a permission expands every holder's access at once: the editor must hold everything it
   * newly yields, unscoped and without expiry (§6, expanding edits). */
  routes.post(
    "/api/v1/roles/:roleId/permissions",
    requireOrigin,
    bodyLimit,
    manage("role.update"),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const body = await readBody(c);
      const permission = safeParsePermissionId(body?.permission);
      if (body === undefined || Object.keys(body).length !== 1 || !permission.success) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      const roleId = c.req.param("roleId");
      try {
        const existing = await role(roleId);
        if (existing === undefined) return c.json({ code: "ROLE_NOT_FOUND" }, 404);
        const decision = await options.delegation.expandRole({
          added: [permission.data],
          existing: existing.archivedAt === undefined ? existing.permissions : [],
          principal,
        });
        if (!decision.allowed) {
          return refuse(c, principal, "role.update", decision, {
            metadata: { change: "permission-added" },
            targetId: roleId,
          });
        }
        const updated = await options.roles.addRolePermission({
          actor: createUserActor(principal.userId),
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          permission: permission.data,
          roleId,
        });
        return c.json({ role: serializeRole(updated) }, 200);
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  /** Removing a permission narrows every holder's access: peer or higher for any administrative
   * permission the role yields (§6, narrowing edits). */
  routes.delete(
    "/api/v1/roles/:roleId/permissions/:permissionId",
    requireOrigin,
    manage("role.update"),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const permission = safeParsePermissionId(c.req.param("permissionId"));
      if (!permission.success) return c.json({ code: "INVALID_REQUEST" }, 400);
      const roleId = c.req.param("roleId");
      try {
        const existing = await role(roleId);
        if (existing === undefined) return c.json({ code: "ROLE_NOT_FOUND" }, 404);
        const decision = await options.delegation.revoke({
          management: CORE_AUTHORIZATION_ROLES_MANAGE,
          permissions: existing.permissions,
          principal,
          scope: null,
        });
        if (!decision.allowed) {
          return refuse(c, principal, "role.update", decision, {
            metadata: { change: "permission-removed" },
            targetId: roleId,
          });
        }
        const updated = await options.roles.removeRolePermission({
          actor: createUserActor(principal.userId),
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          permission: permission.data,
          roleId,
        });
        return c.json({ role: serializeRole(updated) }, 200);
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  /** A role's scope type changes only while nobody holds it (the store refuses otherwise), so it
   * changes no one's access. */
  routes.put(
    "/api/v1/roles/:roleId/scope-type",
    requireOrigin,
    bodyLimit,
    manage("role.update"),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const body = await readBody(c);
      if (
        body === undefined ||
        Object.keys(body).length !== 1 ||
        !("scopeType" in body) ||
        (body.scopeType !== null && typeof body.scopeType !== "string")
      ) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      const roleId = c.req.param("roleId");
      try {
        if ((await role(roleId)) === undefined) return c.json({ code: "ROLE_NOT_FOUND" }, 404);
        const updated = await options.roles.changeRoleScopeType({
          actor: createUserActor(principal.userId),
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          roleId,
          scopeType: body.scopeType as string | null,
        });
        return c.json({ role: serializeRole(updated) }, 200);
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  /** Archiving ends every assignment's effect: a narrowing edit. */
  routes.post("/api/v1/roles/:roleId/archive", requireOrigin, manage("role.archive"), async (c) => {
    const principal = signedIn(c);
    if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    const roleId = c.req.param("roleId");
    try {
      const existing = await role(roleId);
      if (existing === undefined) return c.json({ code: "ROLE_NOT_FOUND" }, 404);
      const decision = await options.delegation.revoke({
        management: CORE_AUTHORIZATION_ROLES_MANAGE,
        permissions: existing.permissions,
        principal,
        scope: null,
      });
      if (!decision.allowed) {
        return refuse(c, principal, "role.archive", decision, { targetId: roleId });
      }
      const updated = await options.roles.archiveRole({
        actor: createUserActor(principal.userId),
        audit: await serviceAuditContext(c, options.runtime, principal.userId),
        roleId,
      });
      return c.json({ role: serializeRole(updated) }, 200);
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });

  /** Unarchiving gives every assignment its effect again: an expanding edit over everything the
   * role yields. */
  routes.post(
    "/api/v1/roles/:roleId/unarchive",
    requireOrigin,
    manage("role.unarchive"),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const roleId = c.req.param("roleId");
      try {
        const existing = await role(roleId);
        if (existing === undefined) return c.json({ code: "ROLE_NOT_FOUND" }, 404);
        const decision = await options.delegation.expandRole({
          added: existing.permissions,
          existing: [],
          principal,
        });
        if (!decision.allowed) {
          return refuse(c, principal, "role.unarchive", decision, { targetId: roleId });
        }
        const updated = await options.roles.unarchiveRole({
          actor: createUserActor(principal.userId),
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          roleId,
        });
        return c.json({ role: serializeRole(updated) }, 200);
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  // ----- Assignments: roles.assign, and §6's granting and revoking rules ---------------------

  // A refused listing changes nothing, so it is not recorded, as for grants.
  routes.get(
    "/api/v1/role-assignments",
    requirePermission(options, CORE_AUTHORIZATION_ROLES_ASSIGN, { decide: admitAssigner }),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      // `userId` (plain) or `encodedUserId`, exactly one (ADR 0100 §8); other keys are as before.
      const userId = accountReferenceFromQuery(c);
      if (!userId.success) return c.json({ code: userId.code }, 400);
      const rawLimit = c.req.query("limit");
      const limit = rawLimit === undefined ? DEFAULT_LIST_LIMIT : Number(rawLimit);
      const rawCursor = c.req.query("cursor");
      const after = rawCursor === undefined ? undefined : decodeCursor(rawCursor);
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > ROLE_ASSIGNMENT_LIST_MAX_LIMIT ||
        (rawCursor !== undefined && after === undefined)
      ) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      try {
        // A scoped assigner sees only the assignments at scopes they cover, filtered in the query
        // (ADR 0095 §5). The coverage is known before anything about the person is read, or the
        // listing answers that it is unavailable, the same for whoever is listed.
        const listable = await listableScopes(admittedReach(c), sessionOf(c, options.scopes));
        if (listable.kind === "unavailable") return coverageUnavailable(c);
        const page = await options.roles.listAssignmentsForUser(userId.data, {
          limit,
          ...(after === undefined ? {} : { after }),
          ...(listable.kind === "scopes" ? { scopes: listable.scopes } : {}),
        });
        // Labels for this page's own rows only, after filtering and paging, for the viewer
        // (ADR 0097 §8). A failure only leaves a label out.
        const labels = await pageScopeLabels(
          sessionOf(c, options.scopes),
          getAuthorizedPrincipal(c),
          page.assignments.map((assignment) => assignment.scope ?? null),
        );
        return c.json(
          {
            assignments: page.assignments.map((assignment) =>
              withScopeLabel(serializeAssignment(assignment), labels),
            ),
            nextCursor: page.nextBoundary === undefined ? null : encodeCursor(page.nextBoundary),
          },
          200,
        );
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  /** Assigning a role gives everything it yields at the assignment's scope until its expiry: the
   * granting rule (§6). */
  routes.post(
    "/api/v1/role-assignments",
    requireOrigin,
    bodyLimit,
    assign("role.assign"),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const body = await readAccountBody(c);
      const userId = parseExactAccountId(body?.userId);
      const expiresAt = parseExpiry(body?.expiresAt, now());
      if (
        body === undefined ||
        !onlyKeys(body, ASSIGN_KEYS) ||
        !userId.success ||
        typeof body.roleId !== "string" ||
        !UUID.test(body.roleId) ||
        (body.scope !== undefined && typeof body.scope !== "string") ||
        expiresAt === "invalid" ||
        expiresAt === null
      ) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      const roleId = body.roleId;
      // The strict resource-scope rule and the audit record's length (ADR 0095 §6), with the store's
      // own code; the store checks the role's scope type.
      const scope =
        typeof body.scope === "string" ? (parseManagementScope(body.scope) ?? false) : null;
      if (scope === false) {
        return c.json({ code: "ROLE_ASSIGNMENT_SCOPE_INVALID" }, 400);
      }
      try {
        const existing = await role(roleId);
        if (existing === undefined) return c.json({ code: "ROLE_NOT_FOUND" }, 404);
        const decision = await options.delegation.grant({
          containment: containmentOf(c, options.scopes),
          management: CORE_AUTHORIZATION_ROLES_ASSIGN,
          permissions: existing.permissions,
          principal,
          scope,
          until: expiresAt ?? null,
        });
        if (!decision.allowed) {
          return refuse(c, principal, "role.assign", decision, {
            metadata: {
              roleId,
              ...(expiresAt === undefined ? {} : { expiresAt: expiresAt.toISOString() }),
            },
            subjectAccountId: userId.data,
          });
        }
        const assignment = await options.roles.assignRole({
          actor: createUserActor(principal.userId),
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          roleId,
          userId: userId.data as EkklesiaUserId,
          ...(scope === null ? {} : { scope }),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        });
        return c.json({ assignment: serializeAssignment(assignment) }, 201);
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  /** Revoking: the revoking rule, peer or higher for administrative access; never the role's
   * content permissions (§6). */
  routes.post(
    "/api/v1/role-assignments/:assignmentId/revoke",
    requireOrigin,
    assign("role.assignment.revoke"),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const assignmentId = c.req.param("assignmentId");
      try {
        const assignment = UUID.test(assignmentId)
          ? await options.roles.getAssignment(assignmentId)
          : undefined;
        if (assignment === undefined || assignment.revokedAt !== undefined) {
          return noSuchAssignment(c, principal, "role.assignment.revoke");
        }
        const assigned = await options.roles.getRole(assignment.roleId);
        const decision = await options.delegation.revoke({
          containment: containmentOf(c, options.scopes),
          management: CORE_AUTHORIZATION_ROLES_ASSIGN,
          permissions: assigned?.permissions ?? [],
          principal,
          scope: assignment.scope ?? null,
        });
        // Management is decided first, at the assignment's scope: outside coverage is missing.
        if (!decision.allowed && decision.reason === "not-permitted") {
          return outsideCoverage(c, principal, "role.assignment.revoke", assignment);
        }
        if (!decision.allowed) {
          return refuse(c, principal, "role.assignment.revoke", decision, {
            metadata: { roleId: assignment.roleId },
            subjectAccountId: assignment.userId,
            targetId: assignmentId,
          });
        }
        await options.roles.revokeAssignment({
          actor: createUserActor(principal.userId),
          assignmentId,
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
        });
        return c.json({ success: true }, 200);
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  /** Changing an expiry: extending it (later, or never) is granting; shortening it is revoking (§6). */
  routes.put(
    "/api/v1/role-assignments/:assignmentId/expiry",
    requireOrigin,
    bodyLimit,
    assign("role.assignment.expiry.change"),
    async (c) => {
      const principal = signedIn(c);
      if (principal === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const body = await readBody(c);
      const expiresAt = parseExpiry(body?.expiresAt, now());
      if (
        body === undefined ||
        Object.keys(body).length !== 1 ||
        expiresAt === undefined ||
        expiresAt === "invalid"
      ) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      const assignmentId = c.req.param("assignmentId");
      try {
        const assignment = UUID.test(assignmentId)
          ? await options.roles.getAssignment(assignmentId)
          : undefined;
        if (assignment === undefined || assignment.revokedAt !== undefined) {
          return noSuchAssignment(c, principal, "role.assignment.expiry.change");
        }
        const assigned = await options.roles.getRole(assignment.roleId);
        const permissions = assigned?.permissions ?? [];
        const containment = containmentOf(c, options.scopes);
        const decision = extendsAccess(assignment.expiresAt ?? null, expiresAt, now())
          ? await options.delegation.grant({
              containment,
              management: CORE_AUTHORIZATION_ROLES_ASSIGN,
              permissions,
              principal,
              scope: assignment.scope ?? null,
              until: expiresAt,
            })
          : await options.delegation.revoke({
              containment,
              management: CORE_AUTHORIZATION_ROLES_ASSIGN,
              permissions,
              principal,
              scope: assignment.scope ?? null,
            });
        // Management is decided first, at the assignment's scope: outside coverage is missing.
        if (!decision.allowed && decision.reason === "not-permitted") {
          return outsideCoverage(c, principal, "role.assignment.expiry.change", assignment);
        }
        if (!decision.allowed) {
          return refuse(c, principal, "role.assignment.expiry.change", decision, {
            metadata: {
              roleId: assignment.roleId,
              ...(assignment.expiresAt === undefined
                ? {}
                : { fromExpiresAt: assignment.expiresAt.toISOString() }),
              ...(expiresAt === null ? {} : { toExpiresAt: expiresAt.toISOString() }),
            },
            subjectAccountId: assignment.userId,
            targetId: assignmentId,
          });
        }
        const changed = await options.roles.changeAssignmentExpiry({
          actor: createUserActor(principal.userId),
          assignmentId,
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          expiresAt,
        });
        return c.json({ assignment: serializeAssignment(changed) }, 200);
      } catch (error) {
        return storeErrorResponse(c, error);
      }
    },
  );

  return routes;
}
