import {
  type AuthorizationScope,
  type EkklesiaPrincipal,
  isAuthenticatedPrincipal,
  type PermissionId,
  scopeTypeIdSchema,
} from "@ekklesia/contracts";
import {
  AuthorizationEvaluationError,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  type DelegationAuthority,
  type PermissionCatalog,
} from "@ekklesia/core/authorization";
import type { Context } from "hono";
import { Hono } from "hono";
import type { AuthorizationMiddlewareOptions } from "./authorization-middleware.js";
import { coverageUnavailable, listableScopes, sessionOf } from "./management-scope.js";
import type { ScopeDirectoryAccess } from "./scope-directory-access.js";

/**
 * The permission catalog and the scope choices (ADR 0097 §7–§8), for choosing what to give and where.
 * Both are informational: nothing either answers is authority to give anything, and every change is
 * still decided by ADR 0091's rules and ADR 0095 §4's coverage. Neither is recorded, nor is a refusal
 * of either (ADR 0097 §8, the maintainer's decision): they return metadata and choices, and are not
 * limited, so recording refusals would be an unbounded audit-write path. That removes no existing
 * audit requirement.
 *
 * - `GET /api/v1/permissions`: `roles.manage`, or `roles.assign` or `grants.manage` reach. Every
 *   recorded permission, with its approved declaration as recorded and the scope types Core accepts
 *   for it now (`createPermissionCatalog`, which reuses `acceptsScopeType`).
 * - `GET /api/v1/scope-choices?management=&type=`: reach with **that** management permission, never
 *   the other's. ADR 0095 §5's own coverage computation (`listableScopes`), subject-independent, with
 *   every bound and its `503`; labels resolved for the viewer, and only labelled scopes offered. With
 *   `type` omitted, or for an unscoped reach, nothing is enumerated: the answer only says whether the
 *   viewer's reach is everywhere.
 */

export interface CreatePermissionCatalogRoutesOptions extends AuthorizationMiddlewareOptions {
  readonly catalog: PermissionCatalog;
  readonly delegation: Pick<DelegationAuthority, "reach">;
  /** The running modules' scope directories (ADR 0095). Absent: no containment, and no labels. */
  readonly scopes?: ScopeDirectoryAccess;
}

const MANAGEMENT_PERMISSIONS: ReadonlySet<string> = new Set<string>([
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
]);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function createPermissionCatalogRoutes(options: CreatePermissionCatalogRoutesOptions): Hono {
  const routes = new Hono();

  /** The acting principal, or the sanitized answer. */
  const signedIn = async (c: Context): Promise<EkklesiaPrincipal | Response> => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie");
    try {
      const principal = await options.runtime.resolvePrincipal(c.req.raw.headers);
      return isAuthenticatedPrincipal(principal)
        ? principal
        : c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    } catch {
      return c.json({ code: "PRINCIPAL_RESOLUTION_FAILED" }, 503);
    }
  };

  routes.get("/api/v1/permissions", async (c) => {
    const principal = await signedIn(c);
    if (principal instanceof Response) return principal;
    let admitted: boolean;
    try {
      admitted =
        (
          await options.evaluator.authorize({
            baseline: "restricted",
            permission: CORE_AUTHORIZATION_ROLES_MANAGE,
            principal,
          })
        ).allowed ||
        (await options.delegation.reach(principal, CORE_AUTHORIZATION_ROLES_ASSIGN)).kind !==
          "none" ||
        (await options.delegation.reach(principal, CORE_AUTHORIZATION_GRANTS_MANAGE)).kind !==
          "none";
    } catch {
      return c.json({ code: "AUTHORIZATION_EVALUATION_FAILED" }, 503);
    }
    // A gate of more than one permission: its denial names none (ADR 0097 §10).
    if (!admitted) return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    if (new URL(c.req.url).search !== "") return c.json({ code: "INVALID_REQUEST" }, 400);
    try {
      return c.json({ permissions: await options.catalog.list() }, 200);
    } catch (error) {
      return c.json(
        {
          code:
            error instanceof AuthorizationEvaluationError
              ? error.code
              : "AUTHORIZATION_EVALUATION_FAILED",
        },
        503,
      );
    }
  });

  routes.get("/api/v1/scope-choices", async (c) => {
    const principal = await signedIn(c);
    if (principal instanceof Response) return principal;
    const url = new URL(c.req.url);
    const keys = [...url.searchParams.keys()];
    const management = url.searchParams.get("management");
    if (
      keys.some((key) => key !== "management" && key !== "type") ||
      new Set(keys).size !== keys.length ||
      management === null ||
      !MANAGEMENT_PERMISSIONS.has(management)
    ) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    let reach: Awaited<ReturnType<DelegationAuthority["reach"]>>;
    try {
      // The named permission's own reach, never the other management permission's.
      reach = await options.delegation.reach(principal, management as PermissionId);
    } catch {
      return c.json({ code: "AUTHORIZATION_EVALUATION_FAILED" }, 503);
    }
    if (reach.kind === "none") return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    const rawType = url.searchParams.get("type");
    if (rawType !== null && !scopeTypeIdSchema.safeParse(rawType).success) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    // Unscoped reach, or no type asked: whether the reach is everywhere, and nothing enumerated. The
    // directory contract has no way to list a type's scopes from the top (#263).
    if (rawType === null || reach.kind === "all") {
      return c.json({ everywhere: reach.kind === "all", scopes: [] }, 200);
    }
    // ADR 0095 §5's coverage, exactly as a listing computes it: the viewer's own scopes and what the
    // directories list within them, each confirmed by `contains`, under every bound and the deadline.
    const session = sessionOf(c, options.scopes);
    const listable = await listableScopes(reach, session);
    if (listable.kind === "unavailable") return coverageUnavailable(c);
    const ofType =
      listable.kind === "all"
        ? []
        : listable.scopes.filter((scope) => scope.startsWith(`${rawType}:`));
    // Labels for the viewer (ADR 0095 §7). Only `shown` is a choice: hidden, missing, and
    // unavailable are omitted, uncounted, and never offered by identifier.
    const outcomes = await session.labels(principal, ofType as AuthorizationScope[]);
    const choices: { readonly scope: string; readonly label: string }[] = [];
    for (const scope of ofType) {
      const outcome = outcomes.get(scope);
      if (outcome?.kind === "shown") choices.push({ label: outcome.label, scope });
    }
    choices.sort(
      (left, right) =>
        compareText(left.label.toLowerCase(), right.label.toLowerCase()) ||
        compareText(left.scope, right.scope),
    );
    return c.json({ everywhere: false, scopes: choices }, 200);
  });

  return routes;
}
