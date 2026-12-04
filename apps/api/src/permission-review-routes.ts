import {
  type EkklesiaPrincipal,
  isAuthenticatedPrincipal,
  type PermissionId,
  safeParsePermissionId,
} from "@ekklesia/contracts";
import type { SecurityAuditActor, SecurityAuditBoundaryRecorder } from "@ekklesia/core/audit";
import {
  CORE_AUTHORIZATION_ROLES_MANAGE,
  type PermissionReview,
  PermissionReviewError,
} from "@ekklesia/core/authorization";
import type { Context } from "hono";
import { Hono } from "hono";
import {
  type AuthorizationMiddlewareOptions,
  getAuthorizedPrincipal,
  requirePermission,
  requireTrustedOrigin,
} from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import { requestAuditContext, serviceAuditContext } from "./request-audit-context.js";

/**
 * The administrator's review of permission records (ADR 0076 §11, ADR 0093; Stage 2 plan, task 17c),
 * for holders of `core.authorization.roles.manage`:
 *
 * - `GET /api/v1/permission-reviews`: every permission that waits for a decision, with its
 *   compatibility facts;
 * - `GET /api/v1/permission-reviews/:permissionId`: one of them;
 * - `POST /api/v1/permission-reviews/:permissionId/keep-dormant`: keep a suspended permission
 *   dormant. Nothing changes; the decision is recorded (`permission.dormant.keep`) in the same
 *   transaction, or the request fails.
 *
 * Reactivating, starting fresh, and accepting an expansion are the host operator's commands
 * (`hostActions` names which apply); nothing here widens access. Facts are counts and metadata,
 * never an Account id. Every response is `no-store`.
 */

export interface CreatePermissionReviewRoutesOptions extends AuthorizationMiddlewareOptions {
  readonly review: PermissionReview;
  readonly trustedOrigins: ReadonlySet<string>;
  readonly audit?: { readonly recorder: SecurityAuditBoundaryRecorder };
}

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

function failure(c: Context, error: unknown): Response {
  c.header("Cache-Control", "no-store");
  if (error instanceof PermissionReviewError) {
    const status =
      error.code === "PERMISSION_REVIEW_NOT_FOUND"
        ? 404
        : error.code === "PERMISSION_REVIEW_NOT_SUSPENDED"
          ? 409
          : 503;
    return c.json({ code: error.code }, status);
  }
  return c.json({ code: "PERMISSION_REVIEW_FAILED" }, 503);
}

export function createPermissionReviewRoutes(options: CreatePermissionReviewRoutesOptions): Hono {
  const routes = new Hono();
  const requireOrigin = requireTrustedOrigin(options.trustedOrigins);
  const bodyLimit = platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES);
  const requireReader = requirePermission(options, CORE_AUTHORIZATION_ROLES_MANAGE);
  /** Keeping dormant is a decision: a refused attempt is recorded, as for the other changes. */
  const requireReviewer = requirePermission(options, CORE_AUTHORIZATION_ROLES_MANAGE, {
    // Refused at the gate: the permission named in the path is not read, so it is not recorded as
    // the target; it stays the permission the attempt named (review of #254).
    onDenied: (c, principal) => {
      const permission = safeParsePermissionId(c.req.param("permissionId"));
      try {
        options.audit?.recorder.record({
          input: {
            ...requestAuditContext(c),
            action: "permission.dormant.keep",
            actor: auditActorOf(principal),
            outcome: "refused",
            reasonCode: "not-permitted",
            ...(permission.success ? { permissionId: permission.data } : {}),
          },
        });
      } catch {
        // A refusal's record is best effort; it never changes the refusal.
      }
    },
  });

  const permissionParam = (c: Context): PermissionId | undefined => {
    const parsed = safeParsePermissionId(c.req.param("permissionId"));
    return parsed.success ? parsed.data : undefined;
  };

  routes.get("/api/v1/permission-reviews", requireReader, async (c) => {
    c.header("Cache-Control", "no-store");
    if (new URL(c.req.url).search !== "") {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    try {
      return c.json({ items: await options.review.list() }, 200);
    } catch (error) {
      return failure(c, error);
    }
  });

  routes.get("/api/v1/permission-reviews/:permissionId", requireReader, async (c) => {
    c.header("Cache-Control", "no-store");
    const permission = permissionParam(c);
    if (permission === undefined || new URL(c.req.url).search !== "") {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    try {
      const item = await options.review.get(permission);
      return item === undefined
        ? c.json({ code: "PERMISSION_REVIEW_NOT_FOUND" }, 404)
        : c.json({ item }, 200);
    } catch (error) {
      return failure(c, error);
    }
  });

  routes.post(
    "/api/v1/permission-reviews/:permissionId/keep-dormant",
    requireOrigin,
    bodyLimit,
    requireReviewer,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const principal = getAuthorizedPrincipal(c);
      if (!isAuthenticatedPrincipal(principal)) {
        return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      }
      const permission = permissionParam(c);
      // No body, or an empty object: the decision carries no free text (ADR 0080 §4).
      const text = await c.req.text();
      let empty = text.trim() === "";
      if (!empty) {
        try {
          const body: unknown = JSON.parse(text);
          empty =
            typeof body === "object" &&
            body !== null &&
            !Array.isArray(body) &&
            Object.keys(body).length === 0;
        } catch {
          empty = false;
        }
      }
      if (permission === undefined || !empty) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      try {
        const item = await options.review.keepDormant({
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          permission,
          reviewer: principal.userId,
        });
        return c.json({ item }, 200);
      } catch (error) {
        return failure(c, error);
      }
    },
  );

  return routes;
}
