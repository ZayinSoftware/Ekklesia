import type {
  AuthorizationScope,
  EkklesiaPrincipal,
  EkklesiaUserId,
  GrantId,
  PermissionId,
} from "@ekklesia/contracts";
import {
  createUserActor,
  isAuthenticatedPrincipal,
  safeParseGrantId,
  safeParsePermissionId,
} from "@ekklesia/contracts";
import type { SecurityAuditActor, SecurityAuditBoundaryRecorder } from "@ekklesia/core/audit";
import {
  AUTHORIZATION_GRANT_LIST_MAX_LIMIT,
  AuthorizationEvaluationError,
  type AuthorizationStore,
  AuthorizationStoreError,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  type DelegationAuthority,
  type DelegationDecision,
  extendsAccess,
  type GrantPageBoundary,
  type GrantRecord,
} from "@ekklesia/core/authorization";
import type { Context } from "hono";
import { Hono } from "hono";
import {
  type AccountReferenceResult,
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

export interface CreateGrantsRoutesOptions extends AuthorizationMiddlewareOptions {
  readonly store: AuthorizationStore;
  /** ADR 0076 §6 (ADR 0091): who may grant, revoke, or change the expiry of a grant. The route's
   * own `grants.manage` gate is not enough: the delegator must also hold what they grant. */
  readonly delegation: DelegationAuthority;
  readonly trustedOrigins: ReadonlySet<string>;
  /** Injected only so expiration validation is deterministic under test. Production composition
   * leaves this unset and the routes read real time. */
  readonly now?: () => Date;
  /** The security audit's boundary recorder, for refused grant changes (ADR 0080 §5). Optional so a
   * composition without an audit store builds unchanged. */
  readonly audit?: { readonly recorder: SecurityAuditBoundaryRecorder };
  /** The running modules' scope directories (ADR 0095 §4): absent, only equal and unscoped sources
   * cover. */
  readonly scopes?: ScopeDirectoryAccess;
}

const DEFAULT_LIST_LIMIT = 50;

function auditActorOf(principal: EkklesiaPrincipal): SecurityAuditActor {
  switch (principal.kind) {
    case "authenticated":
      return { kind: "account", id: principal.userId };
    case "device":
      return { kind: "device", id: principal.deviceId };
    default:
      return { kind: "anonymous" };
  }
}

/** `409`: the permission, or one it implies, is dormant or waiting for review (ADR 0091 §5). It
 * names the suspended permission, so an administrator knows what to review. */
function suspendedResponse(c: Context, permission: PermissionId | undefined): Response {
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      code: "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
      ...(permission === undefined ? {} : { permission }),
    },
    409,
  );
}

function sanitizedStoreErrorResponse(c: Context, error: unknown): Response {
  c.header("Cache-Control", "no-store");
  if (error instanceof AuthorizationStoreError) {
    if (error.code === "AUTHORIZATION_GRANT_NOT_FOUND") {
      return c.json({ code: error.code }, 404);
    }
    // The one conflict the caller can act on. It deliberately reveals nothing about the grant that
    // already exists — not its id, actor, scope, source reference, or expiry — only that an
    // equivalent authorization is already effective for this subject.
    if (error.code === "AUTHORIZATION_GRANT_ALREADY_EXISTS") {
      return c.json({ code: error.code }, 409);
    }
    // A dormant or pending permission waits for review (ADR 0076 §11): granting it afresh would
    // bypass the review.
    if (error.code === "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED") {
      return suspendedResponse(c, error.permission);
    }
    // A scope of a type the permission does not accept (ADR 0095 §6): the request's problem.
    if (error.code === "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED") {
      return c.json({ code: error.code }, 400);
    }
    // Defense in depth: the routes below reject each of these before ever reaching the store, so
    // arriving here means a request-shaped problem slipped through. It is still a client input
    // failure, never an infrastructure one, and it reports exactly like any other malformed
    // request rather than leaking the store's internal distinction.
    if (
      error.code === "AUTHORIZATION_GRANT_EXPIRATION_INVALID" ||
      error.code === "AUTHORIZATION_GRANT_LIMIT_INVALID" ||
      error.code === "AUTHORIZATION_GRANT_SCOPE_INVALID"
    ) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    return c.json({ code: error.code }, 503);
  }
  // The §6 decision could not read the delegator's access: a failure, never a refusal.
  if (error instanceof AuthorizationEvaluationError) {
    return c.json({ code: error.code }, 503);
  }
  return c.json({ code: "INTERNAL_ERROR" }, 503);
}

interface ParsedCreateGrantBody {
  readonly expiresAt?: Date;
  readonly permission: PermissionId;
  readonly scope?: AuthorizationScope;
  readonly subjectUserId: EkklesiaUserId;
}

const CREATE_GRANT_ALLOWED_KEYS = new Set(["subjectUserId", "permission", "expiresAt", "scope"]);

/**
 * The one accepted expiration representation: `YYYY-MM-DDTHH:mm:ss.sssZ`, byte-for-byte equal to
 * the parsed `Date`'s own `toISOString()`.
 *
 * `new Date(value)` alone was far too permissive. It silently *normalized* impossible dates
 * (`2026-02-31T00:00:00.000Z` became March 3rd) and accepted locale-shaped input
 * (`"March 5, 2027"`), date-only values, offsets, and missing milliseconds — so what an operator
 * typed and what the platform stored could differ without any error. The regular expression pins
 * the lexical form and the round-trip comparison rejects every value the parser would otherwise
 * quietly rewrite.
 */
const CANONICAL_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

function parseCanonicalFutureInstant(value: unknown, now: Date): Date | undefined {
  if (typeof value !== "string" || !CANONICAL_INSTANT_PATTERN.test(value)) {
    return undefined;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    return undefined;
  }
  // Strictly future: an expiration equal to or before the acceptance clock produces a grant that
  // is already dead, which is never what the caller meant.
  if (parsed.getTime() <= now.getTime()) {
    return undefined;
  }
  return parsed;
}

/**
 * Accepts only `subjectUserId`, `permission`, an optional `expiresAt`, and an optional `scope`. Any
 * other key present — `actor`, `sourceKind`, `sourceRef`, any audit field, `createdAt`, `revokedAt`,
 * a grant id, or anything claiming owner/effective-permission state — makes the whole body invalid
 * rather than being silently dropped, so a caller cannot smuggle server-derived fields through a
 * request that otherwise looks well-formed.
 *
 * **`scope`** (ADR 0095 §6) follows 0094 §4's strict resource-scope rule (`parseManagementScope`):
 * exactly a valid scope with a non-empty identifier, at most 200 characters, never `null` or empty.
 * Module routes decide at scopes (0094), so a scoped grant authorizes; the store refuses a scope type
 * the permission does not accept.
 */
function parseCreateGrantBody(raw: unknown, now: Date): ParsedCreateGrantBody | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => !CREATE_GRANT_ALLOWED_KEYS.has(key))) {
    return undefined;
  }

  const subjectUserId = parseExactAccountId(body.subjectUserId);
  if (!subjectUserId.success) {
    return undefined;
  }
  const permission = safeParsePermissionId(body.permission);
  if (!permission.success) {
    return undefined;
  }

  let expiresAt: Date | undefined;
  if (body.expiresAt !== undefined) {
    expiresAt = parseCanonicalFutureInstant(body.expiresAt, now);
    if (expiresAt === undefined) {
      return undefined;
    }
  }
  let scope: AuthorizationScope | undefined;
  if (Object.hasOwn(body, "scope")) {
    scope = parseManagementScope(body.scope);
    if (scope === undefined) {
      return undefined;
    }
  }

  return Object.freeze({
    ...(expiresAt === undefined ? {} : { expiresAt }),
    permission: permission.data,
    ...(scope === undefined ? {} : { scope }),
    subjectUserId: subjectUserId.data,
  });
}

const CURSOR_VERSION = 1;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/u;

/**
 * An opaque pagination *position*, not an authorization token. It carries only the subject user id,
 * the boundary row's creation instant, and the boundary grant id — never a permission, scope,
 * source reference, actor, credential, or secret — so there is nothing in it worth protecting.
 *
 * It is deliberately unsigned. Signing would imply the cursor carries authority it does not have:
 * the permission check and the server-side subject filter remain authoritative on every page, and
 * a forged cursor can at most name a different position within grants the caller is already
 * entitled to list. The strict decode below still refuses anything that is not exactly what this
 * function would emit.
 */
function encodeCursor(userId: EkklesiaUserId, boundary: GrantPageBoundary): string {
  return Buffer.from(
    JSON.stringify({
      g: boundary.id,
      t: boundary.createdAt.toISOString(),
      u: userId,
      v: CURSOR_VERSION,
    }),
    "utf8",
  ).toString("base64url");
}

/**
 * Strict in every dimension: canonical unpadded base64url, valid UTF-8 JSON, an object with exactly
 * the four expected keys, the exact version, a subject matching the *requested* one, a canonical
 * `toISOString()` timestamp, a canonical `GrantId`, and — the catch-all — a re-encoding that
 * reproduces the supplied string byte-for-byte, which rejects padding, trailing data, and any
 * alternative encoding of the same payload. A rejected cursor reveals nothing it decoded.
 */
function decodeCursor(raw: string, userId: EkklesiaUserId): GrantPageBoundary | undefined {
  if (!BASE64URL_PATTERN.test(raw)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const payload = parsed as Record<string, unknown>;
  if (Object.keys(payload).sort().join(",") !== "g,t,u,v") {
    return undefined;
  }
  if (payload.v !== CURSOR_VERSION || payload.u !== userId || typeof payload.t !== "string") {
    return undefined;
  }
  const createdAt = new Date(payload.t);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== payload.t) {
    return undefined;
  }
  const id = safeParseGrantId(payload.g);
  if (!id.success) {
    return undefined;
  }
  const boundary: GrantPageBoundary = Object.freeze({ createdAt, id: id.data });
  if (encodeCursor(userId, boundary) !== raw) {
    return undefined;
  }
  return boundary;
}

const LIST_ALLOWED_QUERY_KEYS = new Set(["userId", "encodedUserId", "limit", "cursor"]);
/** Canonical base-10, no sign, no leading zero, no decimal point, no whitespace, no exponent. */
const CANONICAL_POSITIVE_INTEGER_PATTERN = /^[1-9][0-9]*$/u;

interface ParsedListQuery {
  readonly after?: GrantPageBoundary;
  readonly limit: number;
  readonly subjectUserId: EkklesiaUserId;
}

/** Fully validated before any store or database work happens, so an invalid page request never
 * becomes a query, and never becomes a way to probe which subjects or grants exist. */
function parseListQuery(
  c: Context,
): ParsedListQuery | Extract<AccountReferenceResult, { success: false }> | undefined {
  const searchParams = new URL(c.req.url).searchParams;
  for (const key of searchParams.keys()) {
    if (!LIST_ALLOWED_QUERY_KEYS.has(key) || searchParams.getAll(key).length > 1) {
      return undefined;
    }
  }

  // `userId` (plain) or `encodedUserId`, exactly one, read from the raw target (ADR 0100 §8).
  const subjectUserId = accountReferenceFromQuery(c);
  if (!subjectUserId.success) {
    return subjectUserId;
  }

  let limit = DEFAULT_LIST_LIMIT;
  const rawLimit = searchParams.get("limit");
  if (rawLimit !== null) {
    if (!CANONICAL_POSITIVE_INTEGER_PATTERN.test(rawLimit)) {
      return undefined;
    }
    limit = Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > AUTHORIZATION_GRANT_LIST_MAX_LIMIT) {
      return undefined;
    }
  }

  let after: GrantPageBoundary | undefined;
  const rawCursor = searchParams.get("cursor");
  if (rawCursor !== null) {
    after = decodeCursor(rawCursor, subjectUserId.data);
    if (after === undefined) {
      return undefined;
    }
  }

  return Object.freeze({
    ...(after === undefined ? {} : { after }),
    limit,
    subjectUserId: subjectUserId.data,
  });
}

function serializeGrant(grant: GrantRecord) {
  return {
    createdAt: grant.createdAt.toISOString(),
    expiresAt: grant.expiresAt ? grant.expiresAt.toISOString() : null,
    id: grant.id,
    permission: grant.permission,
    revokedAt: grant.revokedAt ? grant.revokedAt.toISOString() : null,
    scope: grant.scope ?? null,
    sourceKind: grant.sourceKind,
    userId: grant.userId,
  };
}

/**
 * The v1 explicit-grant management API: list, create, and revoke *explicit* grants only. Every
 * route requires `core.authorization.grants.manage`; a platform owner passes through the
 * evaluator's existing owner bypass without ever needing an explicit grant of this permission
 * themselves — that bypass is exactly how a platform owner deliberately delegates grant
 * administration to another account by granting them this one permission.
 *
 * Relationship-derived grants are never reachable through this API in either direction: creation
 * always hard-codes `sourceKind: "explicit"` server-side (the request body cannot supply a
 * `sourceKind` at all), and revocation is constrained to `sourceKind: "explicit"`, so attempting
 * to revoke a relationship-derived grant by id behaves exactly like the grant does not exist —
 * those grants remain owned by the module operation that established the relationship.
 *
 * Every route admits a holder of `grants.manage` from a delegable source, unscoped or at a scope
 * (ADR 0095 §5). A scoped holder lists only the grants at scopes they cover, and a change by id to
 * one outside their coverage answers exactly as a grant that does not exist, while the attempt is
 * recorded as refused. Creation takes an optional scope; see `parseCreateGrantBody`.
 */
/** `{ "expiresAt": "<UTC instant with milliseconds>" | null }`, nothing else; an instant must be
 * strictly in the future. */
function parseExpiryChange(body: unknown, now: Date): Date | null | "invalid" {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "invalid";
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "expiresAt") return "invalid";
  const value = (body as { readonly expiresAt: unknown }).expiresAt;
  if (value === null) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) {
    return "invalid";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) return "invalid";
  return parsed.getTime() > now.getTime() ? parsed : "invalid";
}

export function createGrantsRoutes(options: CreateGrantsRoutesOptions): Hono {
  const routes = new Hono();
  const now = options.now ?? ((): Date => new Date());
  // Admission from the delegable reach (ADR 0095 §5): anyone holding grants.manage from a role or
  // an explicit grant, unscoped or at a scope.
  const admit = admitByReach(options.delegation, CORE_AUTHORIZATION_GRANTS_MANAGE);
  const requireManagePermission = requirePermission(options, CORE_AUTHORIZATION_GRANTS_MANAGE, {
    decide: admit,
  });
  // A refused grant change is worth reviewing (ADR 0080 §5): its boundary record names who tried
  // and, for a revoke, which grant. A refused list is not recorded; it changes nothing.
  const recordRefusal = (
    c: Context,
    principal: EkklesiaPrincipal,
    action: "grant.create" | "grant.revoke" | "grant.expiry.change",
    reasonCode: string,
    extra: {
      readonly targetId?: string;
      readonly subjectAccountId?: string;
      readonly permissionId?: string;
    } = {},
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
  const requireManageToCreate = requirePermission(options, CORE_AUTHORIZATION_GRANTS_MANAGE, {
    decide: admit,
    onDenied: (c, principal) => recordRefusal(c, principal, "grant.create", "not-permitted"),
  });
  // A refusal at the gate has read nothing: the grant id the caller named is not a known target,
  // so it is not recorded as one (review of #254). Refusals after the grant is read keep its id.
  const requireManageToRevoke = requirePermission(options, CORE_AUTHORIZATION_GRANTS_MANAGE, {
    decide: admit,
    onDenied: (c, principal) => recordRefusal(c, principal, "grant.revoke", "not-permitted"),
  });
  const requireManageToChangeExpiry = requirePermission(options, CORE_AUTHORIZATION_GRANTS_MANAGE, {
    decide: admit,
    onDenied: (c, principal) => recordRefusal(c, principal, "grant.expiry.change", "not-permitted"),
  });
  /** A refused §6 decision (ADR 0091): `403`, naming the rule, and the permission the delegator
   * lacks when it is about one. Recorded as a refused attempt. */
  const refuseDelegation = (
    c: Context,
    principal: EkklesiaPrincipal,
    action: "grant.create" | "grant.revoke" | "grant.expiry.change",
    decision: Extract<DelegationDecision, { allowed: false }>,
    extra: { readonly targetId?: string; readonly subjectAccountId?: string } = {},
  ): Response => {
    // A suspended permission is the data's conflict, not the caller's lack of authority: the same
    // `409` the store gives an owner, unrecorded like every conflict (ADR 0091 §5).
    if (decision.reason === "suspended") {
      return suspendedResponse(c, decision.permission);
    }
    recordRefusal(c, principal, action, decision.reason, {
      ...extra,
      ...(decision.permission === undefined ? {} : { permissionId: decision.permission }),
    });
    return c.json(
      {
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        reason: decision.reason,
        ...(decision.permission === undefined ? {} : { permission: decision.permission }),
      },
      403,
    );
  };
  /**
   * A change by id to a grant outside the delegate's coverage (ADR 0095 §5): answered exactly as a
   * grant that does not exist, decided before anything that could tell them apart, and recorded as
   * a refused attempt.
   */
  const outsideCoverage = (
    c: Context,
    principal: EkklesiaPrincipal,
    action: "grant.revoke" | "grant.expiry.change",
    grant: GrantRecord,
  ): Response => {
    recordRefusal(c, principal, action, "not-permitted", {
      subjectAccountId: grant.userId,
      targetId: grant.id,
    });
    return c.json({ code: "AUTHORIZATION_GRANT_NOT_FOUND" }, 404);
  };
  /**
   * A change by id to no live explicit grant (none with that id, revoked, or a relationship grant):
   * recorded on the same refusal path, so repeated probing is visible, with `target-not-found` and no
   * target, subject, or permission, so the record never claims the grant exists (ADR 0095 §5).
   */
  const noSuchGrant = (
    c: Context,
    principal: EkklesiaPrincipal,
    action: "grant.revoke" | "grant.expiry.change",
  ): Response => {
    recordRefusal(c, principal, action, "target-not-found");
    return c.json({ code: "AUTHORIZATION_GRANT_NOT_FOUND" }, 404);
  };
  const requireOrigin = requireTrustedOrigin(options.trustedOrigins);
  // Origin is checked first (a rejected cross-origin mutation must never have its body read), then
  // the body-size limit runs before permission evaluation, so an oversized mutation never reaches
  // authorization work or the store.
  const mutationBodyLimit = platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES);

  routes.get("/api/v1/grants", requireManagePermission, async (c) => {
    c.header("Cache-Control", "no-store");
    // Reached only after `requireManagePermission` allowed the caller, so query validation can
    // never disclose a validation distinction — or the existence of any subject or grant — to an
    // unauthorized caller.
    const query = parseListQuery(c);
    if (!query) {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    if ("success" in query) {
      return c.json({ code: query.code }, 400);
    }
    try {
      // A scoped delegate sees only the grants at scopes they cover, filtered in the query so the
      // page, its size, and its cursor hold only those (ADR 0095 §5). The coverage is known from the
      // delegate's scopes and the directories before anything about the person is read, or the
      // listing answers that it is unavailable, the same for whoever is listed.
      const listable = await listableScopes(admittedReach(c), sessionOf(c, options.scopes));
      if (listable.kind === "unavailable") return coverageUnavailable(c);
      const page = await options.store.listGrantsForUser(query.subjectUserId, {
        ...(query.after === undefined ? {} : { after: query.after }),
        limit: query.limit,
        ...(listable.kind === "scopes" ? { scopes: listable.scopes } : {}),
        sourceKind: "explicit",
      });
      // Labels for this page's own rows only, after filtering and paging, for the viewer
      // (ADR 0097 §8). A failure only leaves a label out.
      const labels = await pageScopeLabels(
        sessionOf(c, options.scopes),
        getAuthorizedPrincipal(c),
        page.grants.map((grant) => grant.scope ?? null),
      );
      return c.json(
        {
          grants: page.grants.map((grant) => withScopeLabel(serializeGrant(grant), labels)),
          nextCursor:
            page.nextBoundary === undefined
              ? null
              : encodeCursor(query.subjectUserId, page.nextBoundary),
        },
        200,
      );
    } catch (error) {
      return sanitizedStoreErrorResponse(c, error);
    }
  });

  routes.post(
    "/api/v1/grants",
    requireOrigin,
    mutationBodyLimit,
    requireManageToCreate,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const principal = getAuthorizedPrincipal(c);
      if (!isAuthenticatedPrincipal(principal)) {
        return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      }

      let rawBody: unknown;
      try {
        // The body names the subject Account, so it is read from its own bytes (ADR 0100, 273a).
        rawBody = await readJsonExactly(c);
      } catch {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      const parsed = parseCreateGrantBody(rawBody, now());
      if (!parsed) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }

      // A well-formed PermissionId is not necessarily a *registered* one. Only the trusted registry
      // (never the request) decides what may be granted — the same registry `requireManagePermission`
      // already consults for the caller's own `core.authorization.grants.manage` check — so a caller
      // cannot pre-create a dormant grant for an invented identifier that later becomes effective the
      // moment someone registers it. Sanitized identically to any other denial: this must never reveal
      // whether the identifier was malformed (400, above) or simply unregistered (403, here).
      if (!options.registry.has(parsed.permission)) {
        recordRefusal(c, principal, "grant.create", "unknown-permission", {
          subjectAccountId: parsed.subjectUserId,
        });
        return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      }

      try {
        // ADR 0076 §6: the delegator must hold the permission and everything it implies, from
        // their own role assignments or explicit grants (or the bypass), for at least as long as
        // the grant lasts, and an administrative permission only from an unscoped source.
        const decision = await options.delegation.grant({
          containment: containmentOf(c, options.scopes),
          management: CORE_AUTHORIZATION_GRANTS_MANAGE,
          permissions: [parsed.permission],
          principal,
          scope: parsed.scope ?? null,
          until: parsed.expiresAt ?? null,
        });
        if (!decision.allowed) {
          return refuseDelegation(c, principal, "grant.create", decision, {
            subjectAccountId: parsed.subjectUserId,
          });
        }
        const grant = await options.store.createGrant({
          actor: createUserActor(principal.userId),
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          ...(parsed.expiresAt === undefined ? {} : { expiresAt: parsed.expiresAt }),
          permission: parsed.permission,
          ...(parsed.scope === undefined ? {} : { scope: parsed.scope }),
          sourceKind: "explicit",
          userId: parsed.subjectUserId,
        });
        return c.json({ grant: serializeGrant(grant) }, 201);
      } catch (error) {
        return sanitizedStoreErrorResponse(c, error);
      }
    },
  );

  routes.post(
    "/api/v1/grants/:grantId/revoke",
    requireOrigin,
    mutationBodyLimit,
    requireManageToRevoke,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const principal = getAuthorizedPrincipal(c);
      if (!isAuthenticatedPrincipal(principal)) {
        return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      }

      // Canonical-UUID validation happens after authorization but strictly before any store or
      // database call: a malformed id previously reached PostgreSQL's own UUID comparison and came
      // back as an indistinguishable infrastructure failure (503) rather than a request problem.
      const grantId = safeParseGrantId(c.req.param("grantId"));
      if (!grantId.success) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }

      try {
        // ADR 0076 §6: revoking administrative access needs that access, unscoped (peer or
        // higher); revoking anything else needs only `grants.manage`.
        const grant = await options.store.getGrant(grantId.data);
        if (
          grant === undefined ||
          grant.revokedAt !== undefined ||
          grant.sourceKind !== "explicit"
        ) {
          return noSuchGrant(c, principal, "grant.revoke");
        }
        const decision = await options.delegation.revoke({
          containment: containmentOf(c, options.scopes),
          management: CORE_AUTHORIZATION_GRANTS_MANAGE,
          permissions: [grant.permission],
          principal,
          scope: grant.scope ?? null,
        });
        // Management is decided first, at the grant's scope: outside coverage is a missing grant.
        if (!decision.allowed && decision.reason === "not-permitted") {
          return outsideCoverage(c, principal, "grant.revoke", grant);
        }
        if (!decision.allowed) {
          return refuseDelegation(c, principal, "grant.revoke", decision, {
            subjectAccountId: grant.userId,
            targetId: grant.id,
          });
        }
        await options.store.revokeGrant({
          actor: createUserActor(principal.userId),
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          grantId: grantId.data satisfies GrantId,
          sourceKind: "explicit",
        });
        return c.json({ success: true }, 200);
      } catch (error) {
        return sanitizedStoreErrorResponse(c, error);
      }
    },
  );

  /**
   * Changing an explicit grant's expiry (ADR 0076 §4): `{ "expiresAt": "<instant>" | null }`. An
   * extension (later, never, or out of an expiry already past) is granting; a shortening is
   * revoking (§6). One `grant.expiry.change`, never a revoke-and-recreate.
   */
  routes.put(
    "/api/v1/grants/:grantId/expiry",
    requireOrigin,
    mutationBodyLimit,
    requireManageToChangeExpiry,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const principal = getAuthorizedPrincipal(c);
      if (!isAuthenticatedPrincipal(principal)) {
        return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
      }
      const grantId = safeParseGrantId(c.req.param("grantId"));
      let rawBody: unknown;
      try {
        rawBody = await c.req.json();
      } catch {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      const expiresAt = parseExpiryChange(rawBody, now());
      if (!grantId.success || expiresAt === "invalid") {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      try {
        const grant = await options.store.getGrant(grantId.data);
        if (
          grant === undefined ||
          grant.revokedAt !== undefined ||
          grant.sourceKind !== "explicit"
        ) {
          return noSuchGrant(c, principal, "grant.expiry.change");
        }
        const containment = containmentOf(c, options.scopes);
        const decision = extendsAccess(grant.expiresAt ?? null, expiresAt, now())
          ? await options.delegation.grant({
              containment,
              management: CORE_AUTHORIZATION_GRANTS_MANAGE,
              permissions: [grant.permission],
              principal,
              scope: grant.scope ?? null,
              until: expiresAt,
            })
          : await options.delegation.revoke({
              containment,
              management: CORE_AUTHORIZATION_GRANTS_MANAGE,
              permissions: [grant.permission],
              principal,
              scope: grant.scope ?? null,
            });
        // Management is decided first, at the grant's scope: outside coverage is a missing grant.
        if (!decision.allowed && decision.reason === "not-permitted") {
          return outsideCoverage(c, principal, "grant.expiry.change", grant);
        }
        if (!decision.allowed) {
          return refuseDelegation(c, principal, "grant.expiry.change", decision, {
            subjectAccountId: grant.userId,
            targetId: grant.id,
          });
        }
        const changed = await options.store.changeGrantExpiry({
          actor: createUserActor(principal.userId),
          audit: await serviceAuditContext(c, options.runtime, principal.userId),
          expiresAt,
          grantId: grantId.data,
          sourceKind: "explicit",
        });
        return c.json({ grant: serializeGrant(changed) }, 200);
      } catch (error) {
        return sanitizedStoreErrorResponse(c, error);
      }
    },
  );

  return routes;
}
