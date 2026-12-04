import {
  AccountLookupError,
  type EkklesiaPrincipal,
  type EkklesiaUserId,
  isAuthenticatedPrincipal,
  isEkklesiaUserId,
} from "@ekklesia/contracts";
import {
  ACCOUNT_DIRECTORY_DEFAULT_LIMIT,
  ACCOUNT_DIRECTORY_MAX_LIMIT,
  ACCOUNT_DIRECTORY_QUERY_MAX_LENGTH,
  ACCOUNT_DIRECTORY_QUERY_MIN_LENGTH,
  type AccountDirectory,
  AccountDirectoryError,
  type AccountDirectoryStatusFilter,
  type AccountReadAuditPool,
  type AccountReadRecord,
  createAccountDisplayNameResolver,
  type DisplayNameQueryable,
  recordAccountRead,
} from "@ekklesia/core/account";
import type { SecurityAuditBoundaryRecorder } from "@ekklesia/core/audit";
import {
  type AuthorizationPlatformOwnerPort,
  CORE_ACCOUNTS_DISPLAY_NAMES_READ,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  type DelegationAuthority,
} from "@ekklesia/core/authorization";
import { parseSignInEmail } from "@ekklesia/core/identity";
import type { Context } from "hono";
import { Hono } from "hono";
import {
  ACCOUNT_DIRECTORY_AUTHORITY,
  type AccountDirectoryAuthority,
  admitsAccountDirectory,
} from "./account-directory-gate.js";
import { accountPaths, accountReferenceFromPath, readJsonExactly } from "./account-identifiers.js";
import {
  ACCOUNT_DIRECTORY_LIMITS,
  ACCOUNT_LOOKUP_LIMITS,
  type AccountReadLimiter,
  createAccountReadLimiter,
} from "./account-read-limiter.js";
import {
  type AuthorizationMiddlewareOptions,
  getAuthorizedPrincipal,
  requirePermission,
  requireTrustedOrigin,
} from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import { refuseCrossSite } from "./fetch-metadata.js";
import { requestAuditContext, serviceAuditContext } from "./request-audit-context.js";

/**
 * The administrative Account reads (ADR 0097 §2–§4):
 *
 * - `POST /api/v1/accounts/directory` and `GET /api/v1/accounts/:userId`: the Account directory, a
 *   page or one Account, through the directory's one swappable gate (`./account-directory-gate.ts`),
 *   recorded (`account.directory.read`) before anything is answered, and limited per acting Account.
 * - `POST /api/v1/accounts/lookup`: one Account by its exact sign-in email, for a holder of
 *   `roles.assign` or `grants.manage` reach, an inspector, or the owner; recorded (`account.lookup`,
 *   the actor and `found` only) before anything is answered, and limited per acting Account. It finds
 *   an identifier, never authority: every change is still decided by the existing routes, and finding
 *   inspects nothing.
 * - `POST /api/v1/accounts/display-names`: names, for a holder of `core.accounts.display-names.read`,
 *   through Core's existing resolver. Not recorded.
 *
 * **The order of checks** (ADR 0097 §2–§3), each only if the earlier passed:
 * 1. a request the browser marks cross-site, refused first;
 * 2. for a `POST`, the trusted `Origin`, then the body limit;
 * 3. an authenticated Account (anything else is refused, neither counted nor recorded);
 * 4. the route's limit, counted atomically before the gate and before anything is read (a limited
 *    request is not counted, reads nothing, and is recorded at most once an hour per Account);
 * 5. the gate (a refusal is recorded as `not-permitted`, with no target, bounded by step 4);
 * 6. the body (a malformed one counts, and writes no record);
 * 7. the read (a failure answers a sanitized `503`, and writes no record);
 * 8. the record, written and committed before anything is answered: if it cannot be, a `503` and
 *    nothing else, though the read may have happened;
 * 9. the answer, `no-store`.
 *
 * Nothing here logs: no request body, address, search text, or Account is ever written to a log, and
 * every error is a fixed code.
 */

export interface CreateAccountDirectoryRoutesOptions extends AuthorizationMiddlewareOptions {
  readonly directory: AccountDirectory;
  /** Where the read records are written before an answer. */
  readonly auditPool: AccountReadAuditPool;
  /** Refusals' boundary records (ADR 0080 §5), best effort, after the response. */
  readonly audit?: { readonly recorder: SecurityAuditBoundaryRecorder };
  readonly delegation: Pick<DelegationAuthority, "reach">;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  /** The connection Core's display-name resolver reads on. */
  readonly displayNames: DisplayNameQueryable;
  readonly trustedOrigins: ReadonlySet<string>;
  /** The directory's authority: {@link ACCOUNT_DIRECTORY_AUTHORITY} unless a test swaps it. */
  readonly directoryAuthority?: AccountDirectoryAuthority;
  /** The per-Account limits; created with the ADR's policies when absent. */
  readonly lookupLimiter?: AccountReadLimiter;
  readonly directoryLimiter?: AccountReadLimiter;
}

type ReadAction = "account.lookup" | "account.directory.read";

const DIRECTORY_STATUSES: ReadonlySet<string> = new Set(["all", "active", "deactivated"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every body here names an Account, or an address, or (the directory's cursor) encodes one, so each
 * is read from its own bytes (ADR 0100, step 273a). */
async function readJsonObject(c: Context): Promise<Record<string, unknown> | undefined> {
  try {
    const body: unknown = await readJsonExactly(c);
    return isRecord(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

function onlyKeys(body: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(body).every((key) => allowed.includes(key));
}

export function createAccountDirectoryRoutes(options: CreateAccountDirectoryRoutesOptions): Hono {
  const routes = new Hono();
  const requireOrigin = requireTrustedOrigin(options.trustedOrigins);
  const bodyLimit = platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES);
  const authority = options.directoryAuthority ?? ACCOUNT_DIRECTORY_AUTHORITY;
  const lookupLimiter =
    options.lookupLimiter ?? createAccountReadLimiter({ policy: ACCOUNT_LOOKUP_LIMITS });
  const directoryLimiter =
    options.directoryLimiter ?? createAccountReadLimiter({ policy: ACCOUNT_DIRECTORY_LIMITS });

  const noStore = (c: Context) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie");
  };

  /** A refusal's boundary record: the actor, the reason, and nothing about what was asked. */
  const recordRefusal = (
    c: Context,
    accountId: EkklesiaUserId,
    action: ReadAction,
    reasonCode: "not-permitted" | "rate-limited",
  ): void => {
    try {
      options.audit?.recorder.record({
        input: {
          ...requestAuditContext(c),
          action,
          actor: { id: accountId, kind: "account" },
          outcome: "refused",
          reasonCode,
        },
      });
    } catch {
      // Best effort: a refusal's record never changes the refusal (ADR 0080 §5).
    }
  };

  /**
   * Steps 3–5: the acting Account, its limit, then the gate. Answers the refusal itself, or returns
   * the Account and the gate's result for the handler.
   */
  const admit = async <Gate>(
    c: Context,
    action: ReadAction,
    limiter: AccountReadLimiter,
    gate: (principal: EkklesiaPrincipal) => Promise<Gate | false>,
  ): Promise<{ readonly accountId: EkklesiaUserId; readonly gate: Gate } | Response> => {
    noStore(c);
    let principal: EkklesiaPrincipal;
    try {
      principal = await options.runtime.resolvePrincipal(c.req.raw.headers);
    } catch {
      return c.json({ code: "PRINCIPAL_RESOLUTION_FAILED" }, 503);
    }
    if (!isAuthenticatedPrincipal(principal)) {
      return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    }
    const admission = limiter.admit(principal.userId);
    if (!admission.admitted) {
      if (admission.record) recordRefusal(c, principal.userId, action, "rate-limited");
      c.header("Retry-After", String(admission.retryAfterSeconds));
      return c.json(
        {
          code:
            action === "account.lookup"
              ? "ACCOUNT_LOOKUP_RATE_LIMITED"
              : "ACCOUNT_DIRECTORY_RATE_LIMITED",
        },
        429,
      );
    }
    let decided: Gate | false;
    try {
      decided = await gate(principal);
    } catch {
      return c.json({ code: "AUTHORIZATION_EVALUATION_FAILED" }, 503);
    }
    if (decided === false) {
      recordRefusal(c, principal.userId, action, "not-permitted");
      return c.json({ code: "AUTHORIZATION_DENIED" }, 403);
    }
    return { accountId: principal.userId, gate: decided };
  };

  /** Step 8: recorded and committed, or a `503` and nothing else. */
  const recorded = async (
    c: Context,
    accountId: EkklesiaUserId,
    record: AccountReadRecord,
  ): Promise<boolean> => {
    try {
      await recordAccountRead(options.auditPool, {
        actor: accountId,
        audit: await serviceAuditContext(c, options.runtime, accountId),
        record,
      });
      return true;
    } catch {
      return false;
    }
  };

  const directoryGate = async (principal: EkklesiaPrincipal): Promise<true | false> =>
    (await admitsAccountDirectory(principal, {
      authority,
      evaluator: options.evaluator,
      platformOwners: options.platformOwners,
      registry: options.registry,
    }))
      ? true
      : false;

  // ----- The directory -------------------------------------------------------------------------

  routes.post(
    "/api/v1/accounts/directory",
    refuseCrossSite,
    requireOrigin,
    bodyLimit,
    async (c) => {
      const admitted = await admit(c, "account.directory.read", directoryLimiter, directoryGate);
      if (admitted instanceof Response) return admitted;
      const body = await readJsonObject(c);
      if (body === undefined || !onlyKeys(body, ["cursor", "limit", "query", "status"])) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      let query: string | undefined;
      if (body.query !== undefined) {
        if (typeof body.query !== "string") return c.json({ code: "INVALID_REQUEST" }, 400);
        query = body.query.trim();
        if (
          query.length < ACCOUNT_DIRECTORY_QUERY_MIN_LENGTH ||
          query.length > ACCOUNT_DIRECTORY_QUERY_MAX_LENGTH
        ) {
          return c.json({ code: "INVALID_REQUEST" }, 400);
        }
      }
      // A default applies only to an absent field: an explicit `null` is not omission (review of #264).
      const status = Object.hasOwn(body, "status") ? body.status : "all";
      if (typeof status !== "string" || !DIRECTORY_STATUSES.has(status)) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      if (body.cursor !== undefined && typeof body.cursor !== "string") {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      const limit = Object.hasOwn(body, "limit") ? body.limit : ACCOUNT_DIRECTORY_DEFAULT_LIMIT;
      if (
        typeof limit !== "number" ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > ACCOUNT_DIRECTORY_MAX_LIMIT
      ) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      let page: Awaited<ReturnType<AccountDirectory["list"]>>;
      try {
        page = await options.directory.list({
          ...(body.cursor === undefined ? {} : { cursor: body.cursor }),
          limit,
          ...(query === undefined ? {} : { query }),
          status: status as AccountDirectoryStatusFilter,
        });
      } catch (error) {
        if (
          error instanceof AccountDirectoryError &&
          error.code === "ACCOUNT_DIRECTORY_CURSOR_INVALID"
        ) {
          return c.json({ code: "INVALID_REQUEST" }, 400);
        }
        return c.json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503);
      }
      const record: AccountReadRecord = {
        kind: "list",
        returned: page.accounts.length,
        searched: query !== undefined,
        statusFiltered: status !== "all",
      };
      if (!(await recorded(c, admitted.accountId, record))) {
        return c.json({ code: "ACCOUNT_DIRECTORY_NOT_RECORDED" }, 503);
      }
      return c.json({ accounts: page.accounts, nextCursor: page.nextCursor }, 200);
    },
  );

  // One definition for both forms of the reference (ADR 0100 §8): a plain identifier at
  // `/api/v1/accounts/<id>`, any other at `/api/v1/encoded-accounts/<encoded>`. Only the reading of
  // the reference differs; admission, the limiter, the gate, and the record are the same.
  routes.on("GET", accountPaths(), refuseCrossSite, async (c) => {
    const admitted = await admit(c, "account.directory.read", directoryLimiter, directoryGate);
    if (admitted instanceof Response) return admitted;
    const subject = accountReferenceFromPath(c);
    if (!subject.success) return c.json({ code: subject.code }, 400);
    if (new URL(c.req.url).search !== "") {
      return c.json({ code: "INVALID_REQUEST" }, 400);
    }
    let account: Awaited<ReturnType<AccountDirectory["get"]>>;
    try {
      account = await options.directory.get(subject.data);
    } catch {
      return c.json({ code: "ACCOUNT_DIRECTORY_FAILED" }, 503);
    }
    // A missing Account is recorded too, naming no subject, before its `404` is answered.
    const record: AccountReadRecord =
      account === undefined
        ? { kind: "detail" }
        : { account: account.id as EkklesiaUserId, kind: "detail" };
    if (!(await recorded(c, admitted.accountId, record))) {
      return c.json({ code: "ACCOUNT_DIRECTORY_NOT_RECORDED" }, 503);
    }
    if (account === undefined) return c.json({ code: "ACCOUNT_NOT_FOUND" }, 404);
    return c.json({ account }, 200);
  });

  // ----- The exact-email lookup ------------------------------------------------------------------

  /** Admission (ADR 0097 §3): `roles.assign` or `grants.manage` reach from a delegable source, an
   * inspector, or the owner (whose bypass is reach everywhere). Decided with whether the viewer
   * independently holds `core.accounts.display-names.read`. */
  const lookupGate = async (
    principal: EkklesiaPrincipal,
  ): Promise<{ readonly names: boolean } | false> => {
    const admitted =
      (await options.delegation.reach(principal, CORE_AUTHORIZATION_ROLES_ASSIGN)).kind !==
        "none" ||
      (await options.delegation.reach(principal, CORE_AUTHORIZATION_GRANTS_MANAGE)).kind !==
        "none" ||
      (
        await options.evaluator.authorize({
          baseline: "restricted",
          permission: CORE_AUTHORIZATION_ACCESS_INSPECT,
          principal,
        })
      ).allowed;
    if (!admitted) return false;
    const names = (
      await options.evaluator.authorize({
        baseline: "restricted",
        permission: CORE_ACCOUNTS_DISPLAY_NAMES_READ,
        principal,
      })
    ).allowed;
    return { names };
  };

  routes.post("/api/v1/accounts/lookup", refuseCrossSite, requireOrigin, bodyLimit, async (c) => {
    const admitted = await admit(c, "account.lookup", lookupLimiter, lookupGate);
    if (admitted instanceof Response) return admitted;
    const body = await readJsonObject(c);
    const keys = body === undefined ? [] : Object.keys(body);
    const email =
      body !== undefined && keys.length === 1 && keys[0] === "email"
        ? parseSignInEmail(body.email)
        : undefined;
    if (email === undefined) return c.json({ code: "INVALID_REQUEST" }, 400);
    let match: Awaited<ReturnType<AccountDirectory["findBySignInEmail"]>>;
    try {
      match = await options.directory.findBySignInEmail(email);
    } catch {
      return c.json({ code: "ACCOUNT_LOOKUP_FAILED" }, 503);
    }
    if (!(await recorded(c, admitted.accountId, { found: match !== undefined, kind: "lookup" }))) {
      // The read may have happened; its result is withheld.
      return c.json({ code: "ACCOUNT_LOOKUP_NOT_RECORDED" }, 503);
    }
    if (match === undefined) return c.json({ match: null }, 200);
    return c.json(
      {
        match: {
          id: match.id,
          status: match.status,
          ...(admitted.gate.names ? { displayName: match.displayName } : {}),
        },
      },
      200,
    );
  });

  // ----- Display names ---------------------------------------------------------------------------

  const requireNames = requirePermission(options, CORE_ACCOUNTS_DISPLAY_NAMES_READ);

  routes.post(
    "/api/v1/accounts/display-names",
    refuseCrossSite,
    requireOrigin,
    bodyLimit,
    requireNames,
    async (c) => {
      noStore(c);
      const body = await readJsonObject(c);
      const ids = body?.ids;
      if (
        body === undefined ||
        !onlyKeys(body, ["ids"]) ||
        !Array.isArray(ids) ||
        ids.some((id) => !isEkklesiaUserId(id))
      ) {
        // A value outside the Account identifier contract (a lone surrogate, U+0000, empty, or over
        // 128 code points) names no Account, so it is refused before any query (ADR 0100 §2), never
        // answered as an unknown Account.
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      // Core's own resolver and its checks (ADR 0075 §2, ADR 0088 §8): at most 100, the viewer an
      // authenticated human holding the permission, and an unknown identifier `null`.
      const resolver = createAccountDisplayNameResolver({
        declared: true,
        evaluator: options.evaluator,
        principal: getAuthorizedPrincipal(c),
        queryable: options.displayNames,
      });
      try {
        const results = await resolver.displayNames(ids as EkklesiaUserId[]);
        const names: Record<string, string | null> = {};
        for (const result of results) {
          Object.defineProperty(names, result.accountId, {
            configurable: true,
            enumerable: true,
            value: result.displayName,
            writable: true,
          });
        }
        return c.json({ names }, 200);
      } catch (error) {
        if (error instanceof AccountLookupError) {
          return error.code === "ACCOUNT_LOOKUP_TOO_MANY_IDENTIFIERS"
            ? c.json({ code: "INVALID_REQUEST" }, 400)
            : c.json({ code: "AUTHORIZATION_DENIED" }, 403);
        }
        return c.json({ code: "ACCOUNT_READ_FAILED" }, 503);
      }
    },
  );

  return routes;
}
