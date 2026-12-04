import {
  type AuthorizationScope,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  type EkklesiaUserId,
  isAuthenticatedPrincipal,
  type PermissionId,
  safeParseAuthorizationScope,
  safeParsePermissionId,
} from "@ekklesia/contracts";
import type { SecurityAuditActor, SecurityAuditBoundaryRecorder } from "@ekklesia/core/audit";
import {
  type AccessInspection,
  AccessInspectionError,
  AuthorizationEvaluationError,
  CORE_ACCOUNT_SELF_MANAGE,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
} from "@ekklesia/core/authorization";
import type { Context } from "hono";
import { Hono } from "hono";
import { accountPaths, accountReferenceFromPath } from "./account-identifiers.js";
import {
  type AuthorizationMiddlewareOptions,
  getAuthorizedPrincipal,
  requirePermission,
} from "./authorization-middleware.js";
import { refuseCrossSite } from "./fetch-metadata.js";
import { requestAuditContext, serviceAuditContext } from "./request-audit-context.js";
import { type ScopeDirectoryAccess, shownLabels } from "./scope-directory-access.js";

/**
 * Effective access and explanations (ADR 0076 §8, ADR 0092; Stage 2 plan, task 17b).
 *
 * - **Your own access**, `GET /api/v1/account/access[/explain]`: `core.account.self.manage` (baseline
 *   `authenticated`), and the account is always the session's, never the request's. Scopes are shown
 *   as stored, with their labels when the owning module shows them (ADR 0095 §7), and nothing is
 *   recorded.
 * - **Anyone's access**, `GET /api/v1/accounts/:userId/access[/explain]`:
 *   `core.authorization.access.inspect`. A scope is shown as its label when the owning module
 *   shows it to the inspector, and hidden otherwise, never as its id (ADR 0095 §7); an explanation
 *   takes no scope; and each inspection of another Account is recorded (`access.inspect`) before it
 *   is answered, and before any label is asked: one that cannot be recorded answers `503` and shows
 *   nothing. A refused attempt is recorded too.
 *
 * Every answer is the evaluator's own explanation; every response is `no-store`. GET only, with no
 * body.
 *
 * **Cross-site requests.** An inspection writes a record, and the session cookie is `SameSite=Lax`,
 * so a top-level navigation from another site would carry it. The inspector routes therefore refuse
 * a request the browser marks `Sec-Fetch-Site: cross-site`, before the permission gate, so it writes
 * nothing, not even a refusal. Same-origin and same-site (the split topology, ADR 0045) requests,
 * and clients that send no fetch metadata, are unaffected. `Origin` cannot be required: the
 * same-origin Dashboard's GETs send none.
 */

export interface CreateAccessRoutesOptions extends AuthorizationMiddlewareOptions {
  readonly inspection: AccessInspection;
  readonly audit?: { readonly recorder: SecurityAuditBoundaryRecorder };
  /** The running modules' scope directories, for labels (ADR 0095 §7). Absent: no labels. */
  readonly scopes?: ScopeDirectoryAccess;
}

type View = "effective-access" | "explanation";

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

/** The query an explanation takes: exactly `permission`, and `scope` where allowed, each once. */
function parseExplainQuery(
  c: Context,
  allowScope: boolean,
): { readonly permission: PermissionId; readonly scope?: AuthorizationScope } | "invalid" {
  const url = new URL(c.req.url);
  const keys = [...url.searchParams.keys()];
  const allowed = new Set(allowScope ? ["permission", "scope"] : ["permission"]);
  if (keys.some((key) => !allowed.has(key)) || new Set(keys).size !== keys.length) {
    return "invalid";
  }
  const permission = safeParsePermissionId(url.searchParams.get("permission"));
  if (!permission.success) {
    return "invalid";
  }
  const rawScope = url.searchParams.get("scope");
  if (rawScope === null) {
    return { permission: permission.data };
  }
  const scope = safeParseAuthorizationScope(rawScope);
  return scope.success ? { permission: permission.data, scope: scope.data } : "invalid";
}

function failure(c: Context, error: unknown): Response {
  if (error instanceof AccessInspectionError) {
    const status =
      error.code === "ACCESS_INSPECTION_ACCOUNT_NOT_FOUND"
        ? 404
        : error.code === "ACCESS_INSPECTION_SCOPE_NOT_ALLOWED"
          ? 400
          : 503;
    return c.json({ code: error.code }, status);
  }
  if (error instanceof AuthorizationEvaluationError) {
    return c.json({ code: error.code }, 503);
  }
  return c.json({ code: "INTERNAL_ERROR" }, 503);
}

export function createAccessRoutes(options: CreateAccessRoutesOptions): Hono {
  const routes = new Hono();
  const requireSelf = requirePermission(options, CORE_ACCOUNT_SELF_MANAGE);
  /** An inspector's gate, recording a refused attempt (ADR 0080 §5) with what is known of it. */
  const requireInspector = (view: View) =>
    requirePermission(options, CORE_AUTHORIZATION_ACCESS_INSPECT, {
      // Refused at the gate: whether the Account named in the path exists is not established, so
      // it is not recorded as the target; it stays the subject the attempt named (review of #254).
      onDenied: (c, principal) => {
        const subject = accountReferenceFromPath(c);
        try {
          options.audit?.recorder.record({
            input: {
              ...requestAuditContext(c),
              action: "access.inspect",
              actor: auditActorOf(principal),
              metadata: { view },
              outcome: "refused",
              reasonCode: "not-permitted",
              ...(subject.success ? { subjectAccountId: subject.data } : {}),
            },
          });
        } catch {
          // A refusal's record is best effort; it never changes the refusal.
        }
      },
    });

  /** The viewer's labels, from one directory session for this answer (ADR 0095 §7). */
  const labelsFor = (viewer: EkklesiaUserId) => {
    const scopes = options.scopes;
    if (scopes === undefined) return {};
    const session = scopes.begin();
    const principal = createAuthenticatedPrincipal(viewer);
    return {
      // Only what the module shows this viewer: hidden, missing, and unavailable are all hidden.
      labels: async (asked: readonly AuthorizationScope[]) =>
        shownLabels(await session.labels(principal, asked)),
    };
  };

  const signedIn = (c: Context): EkklesiaUserId | undefined => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie");
    const principal = getAuthorizedPrincipal(c);
    return isAuthenticatedPrincipal(principal) ? principal.userId : undefined;
  };

  routes.get("/api/v1/account/access", requireSelf, async (c) => {
    const viewer = signedIn(c);
    if (viewer === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    if (new URL(c.req.url).search !== "") return c.json({ code: "INVALID_REQUEST" }, 400);
    try {
      const access = await options.inspection.effectiveAccess({
        ...labelsFor(viewer),
        subject: viewer,
        viewer,
      });
      return c.json({ access }, 200);
    } catch (error) {
      return failure(c, error);
    }
  });

  routes.get("/api/v1/account/access/explain", requireSelf, async (c) => {
    const viewer = signedIn(c);
    if (viewer === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    const query = parseExplainQuery(c, true);
    if (query === "invalid") return c.json({ code: "INVALID_REQUEST" }, 400);
    try {
      const explanation = await options.inspection.explain({
        ...query,
        ...labelsFor(viewer),
        subject: viewer,
        viewer,
      });
      return c.json({ explanation }, 200);
    } catch (error) {
      return failure(c, error);
    }
  });

  // Each inspection route is one definition for both forms of the reference (ADR 0100 §8): only
  // its reading differs, never the gate, the refusal's record, or the inspection's audit.
  routes.on(
    "GET",
    accountPaths("/access"),
    refuseCrossSite,
    requireInspector("effective-access"),
    async (c) => {
      const viewer = signedIn(c);
      if (viewer === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const subject = accountReferenceFromPath(c);
      if (!subject.success) return c.json({ code: subject.code }, 400);
      if (new URL(c.req.url).search !== "") {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      try {
        const access = await options.inspection.effectiveAccess({
          audit: await serviceAuditContext(c, options.runtime, viewer),
          ...labelsFor(viewer),
          subject: subject.data,
          viewer,
        });
        return c.json({ access }, 200);
      } catch (error) {
        return failure(c, error);
      }
    },
  );

  routes.on(
    "GET",
    accountPaths("/access/explain"),
    refuseCrossSite,
    requireInspector("explanation"),
    async (c) => {
      const viewer = signedIn(c);
      if (viewer === undefined) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      const subject = accountReferenceFromPath(c);
      if (!subject.success) return c.json({ code: subject.code }, 400);
      // Inspecting yourself is your own view, which may name a scope.
      const query = parseExplainQuery(c, subject.data === viewer);
      if (query === "invalid") {
        // A scope named by an inspector is refused as such, so the reason is clear.
        if (subject.data !== viewer && new URL(c.req.url).searchParams.has("scope")) {
          return c.json({ code: "ACCESS_INSPECTION_SCOPE_NOT_ALLOWED" }, 400);
        }
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      try {
        const explanation = await options.inspection.explain({
          ...query,
          audit: await serviceAuditContext(c, options.runtime, viewer),
          ...labelsFor(viewer),
          subject: subject.data,
          viewer,
        });
        return c.json({ explanation }, 200);
      } catch (error) {
        return failure(c, error);
      }
    },
  );

  return routes;
}
