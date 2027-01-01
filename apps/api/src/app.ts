import {
  isAuthenticatedPrincipal,
  type ModuleSecretSource,
  type RegisteredModuleHttpRoute,
} from "@ekklesia/contracts";
import type {
  AccountDirectory,
  AccountReadAuditPool,
  AccountStore,
  DisplayNameQueryable,
} from "@ekklesia/core/account";
import type { SecurityAuditBoundaryRecorder } from "@ekklesia/core/audit";
import type {
  AccessInspection,
  AuthorizationEvaluator,
  AuthorizationStore,
  DelegationAuthority,
  PermissionCatalog,
  PermissionRegistry,
  PermissionReview,
  RoleStore,
} from "@ekklesia/core/authorization";
import type { BackupRequests } from "@ekklesia/core/backup";
import type { DashboardStore } from "@ekklesia/core/dashboard";
import type { DeviceStore, RoomStore } from "@ekklesia/core/devices";
import type { BuildIdentity, InstallationReportReading } from "@ekklesia/core/diagnostics";
import { type EkklesiaIdentityRuntime, IdentityRuntimeError } from "@ekklesia/core/identity";
import type { InstallationStore } from "@ekklesia/core/installation";
import type {
  AnyModuleRuntimeServices,
  DiscoveredModule,
  ModuleConfigurationLookup,
  ModuleConfigurationSettings,
  ModuleConfigurationStore,
  ModuleLifecycleSnapshot,
  ModuleLifecycleStore,
  ModuleRealtimeRegistry,
  ModuleRuntimeServicesLookup,
  ModuleStorageLookup,
  ModuleUiPublicationRegistry,
} from "@ekklesia/core/modules";
import type { SetupOpener } from "@ekklesia/core/setup";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createAccessRoutes } from "./access-routes.js";
import type { AccountDirectoryAuthority } from "./account-directory-gate.js";
import { createAccountDirectoryRoutes } from "./account-directory-routes.js";
import type { AccountReadLimiter } from "./account-read-limiter.js";
import { createAccountRoutes } from "./account-routes.js";
import { prepareAuthAudit, recordAuthOutcome } from "./auth-audit.js";
import { isSupportedAuthRequest } from "./auth-endpoints.js";
import { AUTH_REQUEST_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import type { DashboardHostAssets } from "./dashboard-host-assets.js";
import { createDashboardHostRoutes } from "./dashboard-host-routes.js";
import { createDashboardRoutes } from "./dashboard-routes.js";
import { createDashboardSettingsRoutes } from "./dashboard-settings-routes.js";
import { createDeviceRoutes, renewDeviceSessionCookie } from "./device-routes.js";
import type { DisplayHostAssets } from "./display-host-assets.js";
import { createGrantsRoutes } from "./grants-routes.js";
import { type ApiHealthOptions, createHealthRoutes } from "./health-routes.js";
import {
  createInstallationBackupRoutes,
  type InstallationBackupOptions,
} from "./installation-backup-routes.js";
import {
  createInstallationMailRoutes,
  type InstallationMailOptions,
} from "./installation-mail-routes.js";
import { createInstallationRoutes } from "./installation-routes.js";
import { createInstallationSettingsRoutes } from "./installation-settings-routes.js";
import {
  createInstallationSetupRoutes,
  type InstallationSetupOptions,
} from "./installation-setup-routes.js";
import { createInstallationSystemRoutes } from "./installation-system-routes.js";
import { createModuleConfigurationRoutes } from "./module-configuration-routes.js";
import { mountModuleDisplayRoutes } from "./module-display-routes.js";
import { canonicalizeVaryHeader, mountModuleHttpRoutes } from "./module-http-routes.js";
import {
  createModuleInstallerRoutes,
  type ModuleInstallerOptions,
} from "./module-installer-routes.js";
import { createModuleLifecycleRoutes } from "./module-lifecycle-routes.js";
import { mountModuleRealtimeRoutes } from "./module-realtime-routes.js";
import type { ModulePermissionScopeTypes } from "./module-request-authorization.js";
import { createModuleUiInventoryRoutes } from "./module-ui-inventory.js";
import { createModuleUiRoutes } from "./module-ui-routes.js";
import { createPeopleAtWork } from "./people-at-work.js";
import { createPermissionCatalogRoutes } from "./permission-catalog-routes.js";
import { createPermissionReviewRoutes } from "./permission-review-routes.js";
import { FROM_ACCOUNT_HEADER } from "./platform-owner-gate.js";
import {
  createPlatformUpdateRoutes,
  type PlatformUpdateOptions,
} from "./platform-update-routes.js";
import { getRequestId, requestIdMiddleware } from "./request-id.js";
import { createRoleRoutes } from "./role-routes.js";
import type { ScopeDirectoryAccess } from "./scope-directory-access.js";
import { createServerNoticeRoutes } from "./server-notice-routes.js";

export interface CreateApiAppAuthorizationOptions {
  readonly evaluator: AuthorizationEvaluator;
  /** The complete platform permission registry (Core's own declarations plus every installed
   * module's) — always the caller-composed registry `startApi` produces via
   * `prepareStartupModuleInventory`, never a Core-only fallback constructed here. */
  readonly registry: PermissionRegistry;
  readonly store: AuthorizationStore;
  /** Who may change access (ADR 0076 §6, ADR 0091), for the grants and role routes. */
  readonly delegation: DelegationAuthority;
  /** Roles and assignments (ADR 0087), administered by the role routes (task 17a). */
  readonly roles: RoleStore;
  /** Effective access and explanations (ADR 0092): an Account's own, and an inspector's. */
  readonly inspection: AccessInspection;
  /** The administrator's review of permission records (ADR 0093). */
  readonly review: PermissionReview;
  /** The running modules' scope directories (ADR 0095): containment for scoped delegation, and
   * labels in explanations. Absent: only equal and unscoped sources cover, and no labels. */
  readonly scopes?: ScopeDirectoryAccess;
  /** The permission catalog (ADR 0097 §7) and the scope choices beside it (§8). Absent (a test
   * composition): neither route is mounted. */
  readonly catalog?: PermissionCatalog;
}

export interface CreateApiAppOptions {
  readonly authorization: CreateApiAppAuthorizationOptions;
  /** The started module runtime's published, immutable route snapshot — always the caller-started
   * runtime's exact `routes` (`startDiscoveredModuleRuntime`, `apps/api/src/server.ts`), mounted in
   * publication order under `/api/v1/modules/<module-id>`. Required rather than defaulted so a
   * caller not exercising modules must say so explicitly (an empty frozen array), never rely on an
   * implicit fallback. */
  readonly moduleRoutes: readonly RegisteredModuleHttpRoute[];
  /** The started runtime's immutable module-owned realtime registry. Required explicitly even when
   * empty, for the same reason as module routes: application composition never guesses what ran. */
  readonly moduleRealtime: ModuleRealtimeRegistry;
  /** The same per-module service lookup the caller's started module runtime used for every
   * module's `start`/`stop` hooks (`apps/api/src/server.ts`) — each handler receives its module's
   * reference-identical service object, never a fresh facade or executor built per request. */
  readonly moduleServices: ModuleRuntimeServicesLookup | AnyModuleRuntimeServices;
  /** Display names for module routes (ADR 0088 §8): the running modules that declare them, and the
   * connection names are read on. Omitted, no module route gets a resolver. */
  readonly moduleAccountDisplayNames?: {
    readonly declaredBy: ReadonlySet<string>;
    readonly queryable: DisplayNameQueryable;
  };
  /**
   * The administrative Account reads (ADR 0097 §2–§4): the directory, the exact-email lookup, and
   * display names, with where their records are written. Absent (a test composition): none of their
   * routes is mounted. Production always supplies it.
   */
  readonly accountDirectory?: {
    readonly directory: AccountDirectory;
    readonly auditPool: AccountReadAuditPool;
    readonly displayNames: DisplayNameQueryable;
    /** Test-only: limiters with an injected clock. Production creates the ADR's. */
    readonly lookupLimiter?: AccountReadLimiter;
    readonly directoryLimiter?: AccountReadLimiter;
    /** Test-only: a stand-in for the directory's authority (ADR 0097 §2). */
    readonly directoryAuthority?: AccountDirectoryAuthority;
  };
  /**
   * Module runtime authorization (ADR 0094): each running module's own permissions with the scope
   * types each accepts, for its handlers' `authorization`; the environment, under which a misused
   * call throws (development) or denies (production); and where an unchecked `in-handler` response
   * is logged. Omitted, permissions are read from the registry as accepting no scope types, in
   * `production`, with no log.
   */
  readonly moduleAuthorization?: {
    readonly permissionScopeTypes: ModulePermissionScopeTypes;
    readonly environment: "development" | "production";
    readonly log?: (line: string) => void;
  };
  /** The platform's module UI publication policy — always the one Core builds from the exact
   * discovered inventory this runtime started (`createModuleUiPublicationRegistry`,
   * `apps/api/src/server.ts`). Required rather than defaulted, for the same reason `moduleRoutes`
   * is: a caller that publishes no module UI must say so explicitly with an empty registry, never
   * fall through to an implicit one. See `./module-ui-routes.js`. */
  readonly moduleUi: ModuleUiPublicationRegistry;
  /**
   * Managed display devices. Optional so every existing composition — and every test that has no
   * interest in devices — builds unchanged; when it is absent no pairing route is mounted, no
   * device cookie is ever read, and a device principal simply cannot come into being.
   */
  readonly devices?: {
    readonly store: DeviceStore;
    /** The rooms devices are in (ADR 0138 §2). */
    readonly rooms: RoomStore;
    /** Whether the deployment is reached over https, so the device cookies can assert `Secure`
     * without becoming unusable on a plaintext development origin. */
    readonly secureCookies: boolean;
  };
  /** Surface-owned display host assets, read once by production startup. Optional only when the
   * eligible publication registry contains no display entrypoint and `devices` is absent: device
   * support always serves the platform's `/display/setup` page (ADR 0065). Route composition rejects
   * an inconsistent composition synchronously. */
  readonly displayHostAssets?: DisplayHostAssets;
  /**
   * The platform's operational module lifecycle: the store holding which modules are enabled, and the
   * boot snapshot describing what this process actually discovered, resolved, and started (ADR 0028).
   * Required rather than defaulted, like every other module option here — a caller exercising no
   * modules says so with an empty snapshot, never falls through to an implicit one.
   *
   * The snapshot must come from the same boot as `moduleRoutes` and `moduleUi`; that is what makes
   * "running" an observation of this process rather than a prediction. See
   * `./module-lifecycle-routes.js`.
   */
  readonly moduleLifecycle: {
    readonly snapshot: ModuleLifecycleSnapshot;
    readonly store: ModuleLifecycleStore;
  };
  /**
   * The platform's module configuration resource (ADR 0029): the discovered inventory whose
   * manifests declare what may be configured, the settings this process resolved at boot (used only
   * to compute `restartRequired`), the deployment's secret source, and the store.
   *
   * Required rather than defaulted, like every other module option here. `secrets` is explicit for
   * the same reason: a caller that supplies no module secrets says so, and a module requiring one is
   * then reported `secret_missing` rather than silently starting without it.
   */
  readonly moduleConfiguration: {
    readonly discoveredModules: readonly DiscoveredModule[];
    readonly bootSettings: ModuleConfigurationSettings;
    readonly secrets: ModuleSecretSource;
    readonly store: ModuleConfigurationStore;
    /** The per-module frozen snapshots the started runtime is actually using — the identical map
     * `startDiscoveredModuleRuntime` received, so a module's HTTP handler and its lifecycle hooks
     * read the same object rather than two independently resolved values. */
    readonly snapshots: ModuleConfigurationLookup;
  };
  /**
   * The platform's module object storage (ADR 0030): the per-module scoped facades the runtime
   * started with, and whether a host provider is configured at all.
   *
   * Required rather than defaulted, like every other module option here — a caller exercising no
   * storage says so with an empty map and `providerConfigured: false`, never falls through to an
   * implicit one. Nothing here carries an endpoint, a region, or a credential: those never leave
   * Core's provider.
   */
  readonly moduleStorage: {
    readonly snapshots: ModuleStorageLookup;
    readonly providerConfigured: boolean;
  };
  /** Core's persistence for how this Dashboard presents installed modules (ADR 0027). Required
   * rather than defaulted, like every other module option here: a caller that exercises no
   * Dashboard says so with an explicit store, never falls through to an implicit one. Grouping is
   * presentation only — nothing reachable through this store influences discovery, dependency
   * ordering, module startup, or any authorization decision. */
  readonly dashboard: DashboardStore;
  /** Core's persistence for a signed-in person's own account summary and preferences (ADR 0062).
   * Required like `dashboard`: every installation has accounts. Reachable only through routes that
   * take the account from the session, never from the request. */
  readonly account: AccountStore;
  /**
   * The installation's outbound email, as `startApi` resolved it (ADR 0107): Settings → Email's
   * owner-only routes. Optional so a composition without mail builds unchanged; production always
   * supplies it. See `./installation-mail-routes.js`.
   */
  readonly installationMail?: InstallationMailOptions;
  /**
   * Core's store for the church's name and branding (ADR 0102 §9): the public presentation and logo
   * routes, and Settings → General and Branding's owner-only routes. Optional so a composition
   * without it builds unchanged, as `installationMail` is; production always supplies it. See
   * `./installation-routes.js` and `./installation-settings-routes.js`.
   */
  readonly installation?: InstallationStore;
  /**
   * Settings → System's facts (ADR 0130): the build this process runs, and a fresh reading of the
   * installer's report on each request. Optional so a composition without it builds unchanged;
   * production always supplies it. See `./installation-system-routes.js`.
   */
  readonly system?: {
    readonly build: BuildIdentity;
    readonly readInstallationReport: () => Promise<InstallationReportReading>;
    /** Whether this server can open the guided setup for the Dashboard. */
    readonly setup: Pick<SetupOpener, "listens">;
    readonly backupRequests: Pick<BackupRequests, "listens" | "state">;
    /** For tests: the clock the report's dates are judged against. */
    readonly now?: () => Date;
  };
  /**
   * Opening the guided setup from the Dashboard (ADR 0135 §8), for an owner who gives the password
   * again. Optional as `system` is. See `./installation-setup-routes.js`.
   */
  readonly setup?: InstallationSetupOptions;
  /**
   * "Back up now" (ADR 0167 §13): asking this server for a backup. Optional as `system` is. See
   * `./installation-backup-routes.js`.
   */
  readonly backup?: InstallationBackupOptions;
  /**
   * Discover and Installed (ADR 0143): asking this server to install and remove modules, and what it
   * says. Optional as `system` is. See `./module-installer-routes.js`.
   */
  readonly moduleInstaller?: ModuleInstallerOptions;
  /**
   * Updating the platform itself (ADR 0152): what this server has found and prepared, and asking it to
   * update. Optional as `system` is. See `./platform-update-routes.js`.
   */
  readonly platformUpdate?: PlatformUpdateOptions;
  /**
   * The built Dashboard's two files, read once by production startup (ADR 0044). Required rather
   * than optional, unlike `displayHostAssets`: every installation has a Dashboard, and a missing
   * shell build fails startup instead of leaving this origin answering `/` with a 404. See
   * `./dashboard-host-routes.js`.
   */
  readonly dashboardHostAssets: DashboardHostAssets;
  /**
   * The readiness inputs behind the unauthenticated health routes (ADR 0044). Required rather than
   * defaulted, like every other dependency here: a composition that cannot reach a database says so
   * with a check that rejects, never falls through to an implicitly healthy one. `checkDatabase` is
   * the bare query; the routes themselves bound and serialize it. See `./health-routes.js`.
   */
  readonly health: ApiHealthOptions;
  readonly runtime: EkklesiaIdentityRuntime;
  /**
   * The security audit's boundary recorder (ADR 0080 §1 and §5): failed sign-ins, sign-outs,
   * refused tokens, and refused grant changes, written best effort after the response. Optional so a
   * composition without an audit store builds unchanged; production always supplies it
   * (`./server.js`). Records Better Auth's own writes need no recorder: the capture triggers write
   * them in the writing transaction.
   */
  readonly audit?: {
    readonly recorder: SecurityAuditBoundaryRecorder;
  };
  /** Exact allowed browser origins. Never a wildcard; combined with `credentials: true`, only an
   * exact, reflected match is ever returned in `Access-Control-Allow-Origin`. Also the trusted set
   * `requireTrustedOrigin` checks for grant- and module-route-mutation routes — there is no second,
   * competing origin configuration. */
  readonly trustedOrigins: readonly string[];
}

function sanitizedErrorResponse(c: Context, error: unknown, status: 500 | 503) {
  const code = error instanceof IdentityRuntimeError ? error.code : "INTERNAL_ERROR";
  c.header("Cache-Control", "no-store");
  return c.json({ code }, status);
}

const EMAIL_SIGN_IN_PATH = "/api/auth/sign-in/email";
const EMAIL_SIGN_IN_SUCCESS_BODY = JSON.stringify({ ok: true });

const PASSWORD_RESET_REQUEST_PATH = "/api/auth/request-password-reset";
/**
 * Better Auth's own answer to a password-reset request (pinned 1.7.19), for an address with an
 * Account and without one alike. `auth-audit.integration.ts` holds it byte-equal to what the endpoint
 * returns for an unknown address.
 */
const PASSWORD_RESET_REQUEST_ACCEPTED_BODY = JSON.stringify({
  status: true,
  message: "If this email exists in our system, check your email for the reset link",
});
const PASSWORD_RESET_REQUEST_FAILED_LOG_MESSAGE =
  "[auth] A password-reset request failed on the server and was answered generically;";

/**
 * Only a request for an address **with** an Account writes anything (its reset row), so only that
 * request can fail on a write: while the security audit refuses appends, ADR 0080 fails the write
 * closed. Answering that with a 500 while an unknown address gets Better Auth's 200 would disclose
 * that the Account exists. So a server-side failure of this one endpoint is answered exactly as an
 * unknown address is. The failed write already rolled back with its record, so nothing is left
 * changed and unaudited, and no message is sent. The operator sees one sanitized log line with the
 * request id, and Doctor's `audit.*` checks name an audit outage. Every other response of this
 * endpoint (validation, origin, rate limiting) is untouched, and none of those depends on the
 * address.
 */
function isPasswordResetRequest(request: Request): boolean {
  return (
    request.method === "POST" && decodedRequestPathname(request) === PASSWORD_RESET_REQUEST_PATH
  );
}

function undisclosedPasswordResetFailure(requestId: string | undefined): Response {
  console.error(`${PASSWORD_RESET_REQUEST_FAILED_LOG_MESSAGE} request=${requestId ?? "unknown"}`);
  return new Response(PASSWORD_RESET_REQUEST_ACCEPTED_BODY, {
    headers: { "Cache-Control": "no-store", "Content-Type": "application/json" },
    status: 200,
  });
}

function decodedRequestPathname(request: Request): string | undefined {
  const encodedPathname = new URL(request.url).pathname;
  try {
    // URL.pathname intentionally preserves percent escapes. Decode exactly once before comparing,
    // matching the maximum decoding a downstream HTTP router may safely perform; malformed
    // encodings are denied rather than delegated through an ambiguous parser boundary.
    return decodeURIComponent(encodedPathname);
  } catch {
    return undefined;
  }
}

/**
 * Better Auth's native successful email sign-in response includes the newly created session token
 * and the complete user object in its JSON body even though the browser already received the
 * session through an HttpOnly cookie. The browser boundary must never make either value visible to
 * application JavaScript. Keep this deliberately narrower than a general Better Auth response
 * adapter: only the exact supported POST endpoint and a body-bearing successful response are
 * normalized. Every sign-in failure and every other delegated auth endpoint remains Better Auth's
 * native contract; an endpoint not on the allow list (`./auth-endpoints.js`) is never delegated.
 */
function browserSafeAuthResponse(request: Request, response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");

  if (
    request.method === "POST" &&
    decodedRequestPathname(request) === EMAIL_SIGN_IN_PATH &&
    response.ok &&
    response.status !== 204 &&
    response.status !== 205
  ) {
    // The upstream length describes the deliberately discarded token/user JSON. Retaining it could
    // truncate or stall the replacement payload once an HTTP adapter serializes this response.
    headers.delete("Content-Length");
    headers.set("Content-Type", "application/json; charset=UTF-8");
    return new Response(EMAIL_SIGN_IN_SUCCESS_BODY, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  }

  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

/**
 * The response headers a trusted Dashboard origin's scripts may read beyond the CORS-safelisted ones
 * (ADR 0098, amending ADR 0045's CORS clause): a rate limit's `Retry-After`, so a split-origin
 * Dashboard counts down exactly as a same-origin one does, and the request's `X-Request-Id` for a
 * failure's details. Exactly these two, never a wildcard.
 */
export const BROWSER_READABLE_RESPONSE_HEADERS = Object.freeze(["Retry-After", "X-Request-Id"]);

/**
 * Hono's `cors()` adds `Access-Control-Expose-Headers` to every response, whatever its origin. It
 * grants nothing without `Access-Control-Allow-Origin`, but a same-origin or untrusted response has
 * no business carrying it: this keeps it only on an actual response the trusted-origin check allowed
 * (ADR 0098), so every other response, preflights included, is exactly what it was. Like
 * `withCanonicalVary`, it handles both a mutated `c.res` and a preflight's returned `Response`, and
 * never touches a body.
 */
function withExposureOnlyToAllowedOrigins(middleware: MiddlewareHandler): MiddlewareHandler {
  return async (c, next) => {
    const result = await middleware(c, next);
    if (result instanceof Response) {
      // A preflight: exposure applies only to the actual response, so a preflight carries none,
      // whoever asks. Hono adopts a returned response by merging the context's headers back into
      // it, so the header goes from both.
      result.headers.delete("Access-Control-Expose-Headers");
      c.res.headers.delete("Access-Control-Expose-Headers");
      return result;
    }
    if (c.res.headers.get("Access-Control-Allow-Origin") === null) {
      c.header("Access-Control-Expose-Headers", undefined);
    }
    return result;
  };
}

/**
 * Hono's own `cors()` unconditionally appends its own "Vary: Origin" after every response with a
 * dynamic-function `origin` — including one that already has its own `Vary` (module responses
 * force `Origin`/`Cookie`; `/api/v1/principal` sets `Origin, Cookie` directly; an `OPTIONS`
 * preflight sets its own) — so the header `cors()` itself leaves behind can still be an invalid
 * combined "*, Origin" or contain a case-different duplicate. This wraps `middleware` and
 * canonicalizes whatever `Vary` remains only *after* it has fully finished, using
 * `canonicalizeVaryHeader` — the same shared parsing/dedup primitive `mergedVaryHeader` (module
 * responses) builds on, so there is one implementation to keep in sync, not two that could diverge
 * — but never `mergedVaryHeader` itself: this boundary wraps *every* response, `OPTIONS` preflights
 * included, and must never inject `Origin`/`Cookie` onto a response that never had them, only
 * de-duplicate what is already there. Two return shapes have to be handled: a normal request lets
 * `middleware` call `next()` and mutate `c.res` in place, so the fix-up goes through `c.header()`
 * (reassigning `c.res` directly triggers Hono's own header-preserving merge and would silently
 * restore the uncanonicalized value); an `OPTIONS` preflight makes `cors()` return a new `Response`
 * directly without ever touching `c.res`, so the fix-up mutates that returned response's headers
 * instead. Neither path reads or clones the response body, so a streaming body is untouched either
 * way. Status, body, content type, ordinary headers, authorization, trusted-origin behavior, and
 * route ordering are all unaffected — only the final `Vary` value changes.
 */
function withCanonicalVary(middleware: MiddlewareHandler): MiddlewareHandler {
  return async (c, next) => {
    const result = await middleware(c, next);
    if (result instanceof Response) {
      const existingVary = result.headers.get("Vary");
      if (existingVary !== null) {
        result.headers.set("Vary", canonicalizeVaryHeader(existingVary));
      }
      return result;
    }
    const existingVary = c.res.headers.get("Vary");
    if (existingVary !== null) {
      c.header("Vary", canonicalizeVaryHeader(existingVary));
    }
    return result;
  };
}

/**
 * Pure Hono application factory: no I/O, no environment reads, no process side effects, and it
 * never invokes a module route handler while composing routes. Suitable for unit and integration
 * tests via `app.fetch` directly, with a fully injected identity runtime and authorization
 * evaluator/store standing in for real Better Auth/PostgreSQL where appropriate. Synchronously
 * throws `ModuleRouteConfigurationError` (`./module-http-routes.js`) if `moduleRoutes` and
 * `authorization.registry` are inconsistent — a route naming a permission the registry does not
 * register, which should never happen since both derive from the same discovered inventory, but is
 * checked explicitly rather than silently mounting an unenforceable route.
 */
export function createApiApp(options: CreateApiAppOptions): Hono {
  const { runtime } = options;
  const allowedOrigins = new Set(options.trustedOrigins);

  const app = new Hono();

  // First, so every response — an error, a redirect, a preflight, a 404 — carries its request's
  // `X-Request-Id`, and every audit record the request writes carries the same id (ADR 0080 §2).
  app.use("*", requestIdMiddleware());

  const corsMiddleware = withCanonicalVary(
    withExposureOnlyToAllowedOrigins(
      cors({
        allowHeaders: ["Content-Type", FROM_ACCOUNT_HEADER],
        allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        credentials: true,
        exposeHeaders: [...BROWSER_READABLE_RESPONSE_HEADERS],
        maxAge: 600,
        origin: (origin) => (origin && allowedOrigins.has(origin) ? origin : undefined),
      }),
    ),
  );
  app.use("/api/auth/*", corsMiddleware);
  app.use("/api/v1/*", corsMiddleware);

  // The allow list (#193, `./auth-endpoints.js`). It precedes the body limiter and the Better Auth
  // delegate, and covers every method: a request for anything Ekklesia does not support reads no
  // body and runs no identity code, so its answer — the platform's fixed 404 — cannot depend on a
  // password, a session, or an address in it. Query strings do not affect the comparison, and the
  // CORS middleware above has already applied the trusted-origin policy (and answered preflights).
  app.all("/api/auth/*", async (c, next) => {
    if (isSupportedAuthRequest(c.req.raw)) {
      return next();
    }
    c.header("Cache-Control", "no-store");
    return c.json({ code: "NOT_FOUND" }, 404);
  });

  const authBodyLimit = platformBodyLimit(AUTH_REQUEST_MAX_BODY_BYTES);
  app.on(["POST", "GET"], "/api/auth/*", authBodyLimit, async (c) => {
    try {
      const recorder = options.audit?.recorder;
      // Read before delegation: the sign-in address (for the Account lookup only, never stored)
      // and the session a sign-out ends. Same work whether the audit store is up or down.
      const prepared =
        recorder === undefined ? undefined : await prepareAuthAudit(c.req.raw, runtime.audit);
      // The request's correlation id reaches the password seam's refusal record (ADR 0101 §7).
      const requestId = getRequestId(c);
      const response = await runtime.handleAuthRequest(
        c.req.raw,
        requestId === undefined ? {} : { correlationId: requestId },
      );
      if (recorder !== undefined && prepared !== undefined) {
        await recordAuthOutcome(
          recorder,
          runtime.audit,
          prepared,
          c.req.raw,
          response,
          getRequestId(c),
        );
      }
      if (response.status >= 500 && isPasswordResetRequest(c.req.raw)) {
        return undisclosedPasswordResetFailure(getRequestId(c));
      }
      // Every Better Auth response — including a session cookie — must never be cached by an
      // intermediary; constructing a fresh Response (rather than relying on `c.header()`, which
      // only affects `c.res`) guarantees this regardless of how the handler produced its result,
      // and never reads or buffers the body.
      return browserSafeAuthResponse(c.req.raw, response);
    } catch (error) {
      if (isPasswordResetRequest(c.req.raw)) {
        return undisclosedPasswordResetFailure(getRequestId(c));
      }
      return sanitizedErrorResponse(c, error, 500);
    }
  });

  app.get("/api/v1/principal", async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
    try {
      const principal = await runtime.resolvePrincipal(c.req.raw.headers);
      return c.json(
        isAuthenticatedPrincipal(principal)
          ? { kind: "authenticated" as const, userId: principal.userId }
          : { kind: "anonymous" as const },
        200,
      );
    } catch (error) {
      return sanitizedErrorResponse(c, error, 503);
    }
  });

  // Unauthenticated liveness/readiness under a platform-owned sibling prefix: like every route below,
  // it is mounted before module routes and never inside `/api/v1/modules/`, which installed modules
  // own entirely. See `./health-routes.js`.
  app.route("/", createHealthRoutes(options.health));

  // The Dashboard page and its one script, at fixed paths outside `/api/` (ADR 0044, ADR 0057): the
  // page at `/`, the Dashboard's platform pages, and every discovered module with a Dashboard UI at
  // `/<module-id>`. They grant no authority and resolve no principal; the page asks
  // `/api/v1/principal` itself. See `./dashboard-host-routes.js`.
  app.route(
    "/",
    createDashboardHostRoutes(options.dashboardHostAssets, {
      modulePages: options.moduleLifecycle.snapshot.discoveredModules
        .filter((module) => module.entrypoints.ui !== undefined)
        .map((module) => module.manifest.id),
    }),
  );

  app.route(
    "/",
    createGrantsRoutes({
      ...(options.audit === undefined ? {} : { audit: options.audit }),
      delegation: options.authorization.delegation,
      evaluator: options.authorization.evaluator,
      registry: options.authorization.registry,
      runtime,
      ...(options.authorization.scopes === undefined
        ? {}
        : { scopes: options.authorization.scopes }),
      store: options.authorization.store,
      trustedOrigins: allowedOrigins,
    }),
  );
  app.route(
    "/",
    createRoleRoutes({
      ...(options.audit === undefined ? {} : { audit: options.audit }),
      delegation: options.authorization.delegation,
      evaluator: options.authorization.evaluator,
      registry: options.authorization.registry,
      roles: options.authorization.roles,
      runtime,
      ...(options.authorization.scopes === undefined
        ? {}
        : { scopes: options.authorization.scopes }),
      trustedOrigins: allowedOrigins,
    }),
  );
  app.route(
    "/",
    createPermissionReviewRoutes({
      ...(options.audit === undefined ? {} : { audit: options.audit }),
      evaluator: options.authorization.evaluator,
      registry: options.authorization.registry,
      review: options.authorization.review,
      runtime,
      trustedOrigins: allowedOrigins,
    }),
  );
  app.route(
    "/",
    createAccessRoutes({
      ...(options.audit === undefined ? {} : { audit: options.audit }),
      evaluator: options.authorization.evaluator,
      inspection: options.authorization.inspection,
      registry: options.authorization.registry,
      runtime,
      ...(options.authorization.scopes === undefined
        ? {}
        : { scopes: options.authorization.scopes }),
    }),
  );

  // The administrative Account reads (ADR 0097 §2–§4): the owner's directory, the exact-email
  // lookup, and display names. See `./account-directory-routes.js`.
  if (options.accountDirectory !== undefined) {
    const accounts = options.accountDirectory;
    app.route(
      "/",
      createAccountDirectoryRoutes({
        ...(options.audit === undefined ? {} : { audit: options.audit }),
        auditPool: accounts.auditPool,
        delegation: options.authorization.delegation,
        directory: accounts.directory,
        ...(accounts.directoryAuthority === undefined
          ? {}
          : { directoryAuthority: accounts.directoryAuthority }),
        ...(accounts.directoryLimiter === undefined
          ? {}
          : { directoryLimiter: accounts.directoryLimiter }),
        displayNames: accounts.displayNames,
        evaluator: options.authorization.evaluator,
        ...(accounts.lookupLimiter === undefined ? {} : { lookupLimiter: accounts.lookupLimiter }),
        platformOwners: options.authorization.store,
        registry: options.authorization.registry,
        runtime,
        trustedOrigins: allowedOrigins,
      }),
    );
  }

  // The permission catalog and the scope choices (ADR 0097 §7–§8): informational, for choosing what
  // to give and where. See `./permission-catalog-routes.js`.
  if (options.authorization.catalog !== undefined) {
    app.route(
      "/",
      createPermissionCatalogRoutes({
        catalog: options.authorization.catalog,
        delegation: options.authorization.delegation,
        evaluator: options.authorization.evaluator,
        registry: options.authorization.registry,
        runtime,
        ...(options.authorization.scopes === undefined
          ? {}
          : { scopes: options.authorization.scopes }),
      }),
    );
  }

  // A platform-owned route, mounted exactly like Core's own: it serves only artifacts the injected
  // publication registry already approved, and it can never collide with a module's own routes,
  // which all live under `/api/v1/modules/`. See `./module-ui-routes.js` for why it is a sibling of
  // that prefix rather than nested inside it.
  app.route("/", createModuleUiRoutes({ registry: options.moduleUi }));

  // The browser host's bootstrap query, at the collection root of that same prefix. Unlike the
  // artifact route above it is authenticated (`core.modules.ui.read`) and per-principal, because it
  // is the module enumeration ADR 0025 deliberately withheld from the anonymous artifact route.
  app.route(
    "/",
    createModuleUiInventoryRoutes({
      evaluator: options.authorization.evaluator,
      moduleUi: options.moduleUi,
      registry: options.authorization.registry,
      runtime,
    }),
  );

  // A separate, chrome-free browser host. Exact page and descriptor routes are derived from the
  // same eligible/running publication registry as artifact bytes; a display-only module never
  // enters Dashboard navigation, and no request value can select a file or permission.
  mountModuleDisplayRoutes(app, {
    evaluator: options.authorization.evaluator,
    moduleUi: options.moduleUi,
    registry: options.authorization.registry,
    runtime,
    ...(options.displayHostAssets ? { assets: options.displayHostAssets } : {}),
    ...(options.devices
      ? {
          platformSetup: true,
          renewDeviceCredential: (c: Context) =>
            renewDeviceSessionCookie(c, options.devices?.secureCookies ?? true),
        }
      : {}),
  });

  if (options.devices) {
    // Host-owned device identity. Siblings of `/api/v1/modules/...`, reachable by no module, and
    // mounted only when the deployment actually composed device support.
    app.route(
      "/",
      createDeviceRoutes({
        ...(options.audit === undefined ? {} : { audit: options.audit }),
        devices: options.devices.store,
        evaluator: options.authorization.evaluator,
        moduleUi: options.moduleUi,
        registry: options.authorization.registry,
        rooms: options.devices.rooms,
        runtime,
        secureCookies: options.devices.secureCookies,
        trustedOrigins: allowedOrigins,
      }),
    );
  }

  // Layered deliberately on top of the generic inventory above rather than merged into it: the
  // inventory stays the host-neutral "what is mountable" contract a standalone host could consume,
  // and this adds Ekklesia's own presentation of those same modules. See `./dashboard-routes.js`.
  app.route(
    "/",
    createDashboardRoutes({
      evaluator: options.authorization.evaluator,
      moduleUi: options.moduleUi,
      registry: options.authorization.registry,
      runtime,
      snapshot: options.moduleLifecycle.snapshot,
      store: options.dashboard,
      trustedOrigins: allowedOrigins,
    }),
  );

  // Which Settings destinations the viewer may see (ADR 0061): server-evaluated presentation hints
  // beside the navigation, never authority. See `./dashboard-settings-routes.js`.
  app.route(
    "/",
    createDashboardSettingsRoutes({
      delegation: options.authorization.delegation,
      ...(options.accountDirectory?.directoryAuthority === undefined
        ? {}
        : { directoryAuthority: options.accountDirectory.directoryAuthority }),
      evaluator: options.authorization.evaluator,
      ...(options.moduleInstaller === undefined
        ? {}
        : { moduleRequests: options.moduleInstaller.requests }),
      platformOwners: options.authorization.store,
      ...(options.platformUpdate === undefined
        ? {}
        : { platformUpdateRequests: options.platformUpdate.requests }),
      registry: options.authorization.registry,
      runtime,
      snapshot: options.moduleLifecycle.snapshot,
    }),
  );

  // What everyone who has the Dashboard open is told: that the server goes away soon, and whether there is a newer
  // Dashboard (ADR 0152 §10). See `./server-notice-routes.js`.
  const people = createPeopleAtWork();
  app.route(
    "/",
    createServerNoticeRoutes({
      assets: options.dashboardHostAssets,
      evaluator: options.authorization.evaluator,
      people,
      registry: options.authorization.registry,
      ...(options.platformUpdate === undefined
        ? {}
        : { requests: options.platformUpdate.requests }),
      runtime,
    }),
  );

  // Settings → Email (ADR 0102 §10, ADR 0107): the platform owner's mail settings and test message,
  // the one route file that may reach the mail module. See `./installation-mail-routes.js`.
  if (options.installationMail !== undefined) {
    app.route(
      "/",
      createInstallationMailRoutes({
        account: options.account,
        mail: options.installationMail,
        platformOwners: options.authorization.store,
        runtime,
        trustedOrigins: allowedOrigins,
      }),
    );
  }

  // The church's name and branding (ADR 0102 §9): the public presentation every screen reads at run
  // time, the current logo, and the platform owner's Settings → General and Branding routes.
  if (options.installation !== undefined) {
    app.route("/", createInstallationRoutes({ store: options.installation }));
    app.route(
      "/",
      createInstallationSettingsRoutes({
        platformOwners: options.authorization.store,
        runtime,
        store: options.installation,
        trustedOrigins: allowedOrigins,
      }),
    );
  }

  // Settings → System (ADR 0130): read-only, and the platform owner's alone. See
  // `./installation-system-routes.js`.
  if (options.system !== undefined) {
    app.route(
      "/",
      createInstallationSystemRoutes({
        build: options.system.build,
        moduleConfiguration: {
          secrets: options.moduleConfiguration.secrets,
          store: options.moduleConfiguration.store,
        },
        moduleLifecycle: options.moduleLifecycle,
        moduleStorage: { providerConfigured: options.moduleStorage.providerConfigured },
        ...(options.system.now === undefined ? {} : { now: options.system.now }),
        platformOwners: options.authorization.store,
        readInstallationReport: options.system.readInstallationReport,
        runtime,
        setup: options.system.setup,
        backupRequests: options.system.backupRequests,
      }),
    );
  }

  if (options.backup !== undefined) {
    app.route(
      "/",
      createInstallationBackupRoutes({
        backup: options.backup,
        platformOwners: options.authorization.store,
        runtime,
        trustedOrigins: allowedOrigins,
      }),
    );
  }

  if (options.setup !== undefined) {
    app.route(
      "/",
      createInstallationSetupRoutes({
        platformOwners: options.authorization.store,
        runtime,
        setup: options.setup,
        trustedOrigins: allowedOrigins,
      }),
    );
  }

  // The signed-in person's own account and preferences (ADR 0062). Self-only by construction: the
  // account is always the session's, and no request value can name another. See
  // `./account-routes.js`.
  app.route(
    "/",
    createAccountRoutes({
      evaluator: options.authorization.evaluator,
      registry: options.authorization.registry,
      runtime,
      store: options.account,
      trustedOrigins: allowedOrigins,
    }),
  );

  // Mounted before module routes and, critically, under its own sibling prefix: `/api/v1/modules/`
  // belongs entirely to installed modules, so the platform's own lifecycle resource lives beside it
  // rather than inside it. See `./module-lifecycle-routes.js`.
  app.route(
    "/",
    createModuleLifecycleRoutes({
      evaluator: options.authorization.evaluator,
      registry: options.authorization.registry,
      runtime,
      configuration: {
        secrets: options.moduleConfiguration.secrets,
        store: options.moduleConfiguration.store,
      },
      storage: { providerConfigured: options.moduleStorage.providerConfigured },
      snapshot: options.moduleLifecycle.snapshot,
      store: options.moduleLifecycle.store,
      trustedOrigins: allowedOrigins,
    }),
  );

  // Discover and Installed (ADR 0143), under a sibling prefix for the same reason. See
  // `./module-installer-routes.js`.
  if (options.moduleInstaller !== undefined) {
    app.route(
      "/",
      createModuleInstallerRoutes({
        configuration: {
          secrets: options.moduleConfiguration.secrets,
          store: options.moduleConfiguration.store,
        },
        evaluator: options.authorization.evaluator,
        installer: options.moduleInstaller,
        platformOwners: options.authorization.store,
        registry: options.authorization.registry,
        review: options.authorization.review,
        runtime,
        snapshot: options.moduleLifecycle.snapshot,
        storage: { providerConfigured: options.moduleStorage.providerConfigured },
        store: options.moduleLifecycle.store,
        trustedOrigins: allowedOrigins,
      }),
    );
  }

  // Updating the platform itself (ADR 0152). See `./platform-update-routes.js`.
  if (options.platformUpdate !== undefined) {
    app.route(
      "/",
      createPlatformUpdateRoutes({
        moduleNames: new Map(
          options.moduleLifecycle.snapshot.discoveredModules.map(({ manifest }) => [
            manifest.id,
            manifest.name,
          ]),
        ),
        people,
        platformOwners: options.authorization.store,
        platformUpdate: options.platformUpdate,
        runtime,
        trustedOrigins: allowedOrigins,
      }),
    );
  }

  // Same sibling-prefix rule as the lifecycle resource above: `/api/v1/modules/` belongs entirely
  // to installed modules. See `./module-configuration-routes.js`.
  app.route(
    "/",
    createModuleConfigurationRoutes({
      bootSettings: options.moduleConfiguration.bootSettings,
      discoveredModules: options.moduleConfiguration.discoveredModules,
      evaluator: options.authorization.evaluator,
      registry: options.authorization.registry,
      runtime,
      secrets: options.moduleConfiguration.secrets,
      store: options.moduleConfiguration.store,
      trustedOrigins: allowedOrigins,
    }),
  );

  // A sibling platform-owned prefix, never nested under `/api/v1/modules/` where installed modules
  // own every path. One exact route per runtime-published channel, authorized before subscription.
  mountModuleRealtimeRoutes(app, {
    evaluator: options.authorization.evaluator,
    realtime: options.moduleRealtime,
    registry: options.authorization.registry,
    runtime,
  });

  mountModuleHttpRoutes(app, options.moduleRoutes, {
    configurations: options.moduleConfiguration.snapshots,
    storages: options.moduleStorage.snapshots,
    evaluator: options.authorization.evaluator,
    registry: options.authorization.registry,
    realtime: options.moduleRealtime,
    runtime,
    services: options.moduleServices,
    trustedOrigins: allowedOrigins,
    ...(options.moduleAccountDisplayNames === undefined
      ? {}
      : { accountDisplayNames: options.moduleAccountDisplayNames }),
    ...(options.moduleAuthorization === undefined
      ? {}
      : {
          environment: options.moduleAuthorization.environment,
          permissionScopeTypes: options.moduleAuthorization.permissionScopeTypes,
          ...(options.moduleAuthorization.log === undefined
            ? {}
            : { log: options.moduleAuthorization.log }),
        }),
  });

  app.notFound((c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ code: "NOT_FOUND" }, 404);
  });
  app.onError((_error, c) => sanitizedErrorResponse(c, _error, 500));

  return app;
}
