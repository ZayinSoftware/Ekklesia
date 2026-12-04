import {
  type AuthorizationScope,
  type EkklesiaPrincipal,
  safeParseAuthorizationScope,
} from "@ekklesia/contracts";
import {
  type DelegationAuthority,
  type ManagementReach,
  NO_SCOPE_CONTAINMENT,
  type ScopeContainment,
} from "@ekklesia/core/authorization";
import type { Context } from "hono";
import type { RequirePermissionHooks } from "./authorization-middleware.js";
import {
  NO_SCOPE_DIRECTORY_ACCESS,
  type ScopeDirectoryAccess,
  type ScopeDirectorySession,
  shownLabels,
} from "./scope-directory-access.js";

/**
 * The management routes' shared scope rules (ADR 0095 §4–§6): admission from a delegable reach, the
 * request's one directory session, the scopes a listing may show, and the strict scope a request may
 * name.
 */

/** A scope in a request is at most this long: its security audit record holds no more. */
export const MANAGEMENT_SCOPE_MAX_LENGTH = 200;

/**
 * A scope a management request names, under 0094 §4's strict resource-scope rule: exactly a valid
 * scope (never trimmed or changed), a type, a colon, and an identifier that is not empty, and at most
 * {@link MANAGEMENT_SCOPE_MAX_LENGTH} characters. Whether the permission accepts its type is the
 * store's decision.
 */
export function parseManagementScope(value: unknown): AuthorizationScope | undefined {
  if (typeof value !== "string" || value.length > MANAGEMENT_SCOPE_MAX_LENGTH) return undefined;
  const parsed = safeParseAuthorizationScope(value);
  const at = value.indexOf(":");
  if (!parsed.success || parsed.data !== value || at < 1 || at === value.length - 1) {
    return undefined;
  }
  return parsed.data;
}

const REACH_KEY = "ekklesiaManagementReach";
const SESSION_KEY = "ekklesiaScopeDirectorySession";

/**
 * Admission to a management route (ADR 0095 §5): the management permission held from a delegable
 * source anywhere, unscoped or at a scope. The reach is kept for the handler, so admission and the
 * handler's coverage come from one read.
 */
export function admitByReach(
  delegation: Pick<DelegationAuthority, "reach">,
  management: Parameters<DelegationAuthority["reach"]>[1],
): NonNullable<RequirePermissionHooks["decide"]> {
  return async (c, principal) => {
    const reach = await delegation.reach(principal, management);
    c.set(REACH_KEY, reach);
    return reach.kind !== "none";
  };
}

/** The reach `admitByReach` decided this request by. */
export function admittedReach(c: Context): ManagementReach {
  const reach = c.get(REACH_KEY) as ManagementReach | undefined;
  if (reach === undefined) {
    throw new Error("admittedReach called on a route admitByReach did not admit.");
  }
  return reach;
}

/** This request's one directory session (one deadline, one budget), started on first use. */
export function sessionOf(
  c: Context,
  access: ScopeDirectoryAccess | undefined,
): ScopeDirectorySession {
  let session = c.get(SESSION_KEY) as ScopeDirectorySession | undefined;
  if (session === undefined) {
    session = (access ?? NO_SCOPE_DIRECTORY_ACCESS).begin();
    c.set(SESSION_KEY, session);
  }
  return session;
}

/** This request's containment, from its one directory session. */
export function containmentOf(
  c: Context,
  access: ScopeDirectoryAccess | undefined,
): ScopeContainment {
  return access === undefined ? NO_SCOPE_CONTAINMENT : sessionOf(c, access);
}

/**
 * The scopes a listing may show (ADR 0095 §5): `all` for an unscoped delegate; otherwise exactly the
 * scopes a change by id would find covered, or `unavailable` when they cannot all be known. Computed
 * from the delegate's own reach and the directories alone, before anything about the person listed is
 * read, so nothing the delegate cannot see changes the answer.
 */
export type ListableScopes =
  | { readonly kind: "all" }
  | { readonly kind: "scopes"; readonly scopes: readonly string[] }
  | { readonly kind: "unavailable" };

/**
 * A scoped delegate's listable scopes: their own scopes, and everything the hierarchical directories
 * list strictly within them (`within`). A flat type covers by equality alone.
 */
export async function listableScopes(
  reach: ManagementReach,
  session: ScopeDirectorySession,
): Promise<ListableScopes> {
  if (reach.kind === "all") return Object.freeze({ kind: "all" as const });
  if (reach.kind === "none") return Object.freeze({ kind: "scopes" as const, scopes: [] });
  const covering = await session.covering(reach.scopes);
  if (!covering.available) return Object.freeze({ kind: "unavailable" as const });
  return Object.freeze({
    kind: "scopes" as const,
    scopes: Object.freeze([...new Set<string>([...reach.scopes, ...covering.scopes])].sort()),
  });
}

/** A listing whose coverage cannot be known: the same answer whoever is listed (ADR 0095 §5). */
export function coverageUnavailable(c: Context): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ code: "SCOPE_COVERAGE_UNAVAILABLE" }, 503);
}

/**
 * The scope labels one listing page shows (ADR 0097 §8, ADR 0095 §7): asked for the viewer, about the
 * scoped rows of the page **already filtered by coverage and cut to its size**, and nothing else. Only
 * a label the owning module shows this viewer is returned. A failure only leaves labels out, and
 * never changes which rows are listed.
 */
export async function pageScopeLabels(
  session: ScopeDirectorySession,
  viewer: EkklesiaPrincipal,
  scopes: readonly (string | null)[],
): Promise<ReadonlyMap<string, string>> {
  const asked = [...new Set(scopes.filter((scope): scope is string => scope !== null))];
  if (asked.length === 0) return new Map();
  try {
    return shownLabels(await session.labels(viewer, asked as AuthorizationScope[]));
  } catch {
    return new Map();
  }
}

/** A listed row with its scope's label, when the owning module shows it to the viewer (ADR 0097 §8).
 * Every other field is unchanged. */
export function withScopeLabel<Row extends { readonly scope: string | null }>(
  row: Row,
  labels: ReadonlyMap<string, string>,
): Row | (Row & { readonly scopeLabel: string }) {
  const label = row.scope === null ? undefined : labels.get(row.scope);
  return label === undefined ? row : { ...row, scopeLabel: label };
}
