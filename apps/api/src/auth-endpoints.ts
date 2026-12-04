/**
 * The Better Auth endpoints Ekklesia exposes over HTTP, and nothing else (#193).
 *
 * Better Auth publishes a general-purpose route for everything it can do: thirty in the pinned
 * 1.7.19 with Ekklesia's configuration. Ekklesia has a client for a handful of them. Delegating the
 * rest by default exposed operations nobody had reviewed: `POST /verify-password` answered whether a
 * password was right for whoever held a session, at the global rate limit and with no audit record,
 * which turns a stolen session into a password oracle and would defeat ADR 0078 §5's step-up.
 *
 * So this is an allow list. Each entry is one method and one path, with the flow it serves. A request
 * that matches none is answered with the platform's 404 before its body is read and before any
 * identity code runs. An endpoint a future Better Auth release adds is therefore closed until someone
 * adds it here, and `auth-endpoints.test.ts` fails on such an upgrade so it is reviewed rather than
 * silently ignored.
 *
 * **What is compared.** The request's pathname exactly as `new URL(request.url)` gives it: still
 * percent-encoded, with dot segments and `\` already resolved by the URL parser. That is the very
 * string Better Auth's router matches on (`better-call`'s `processRequest`), so the two cannot
 * disagree about which endpoint a request names. Nothing is decoded, lowercased, or trimmed here: a
 * spelling that is not byte-for-byte an allowed path — encoded, differently cased, with a trailing or
 * doubled `/` — is refused, as Better Auth itself would refuse to route it. The method must match
 * exactly too, so `HEAD` is not a `GET`.
 *
 * **What is deliberately absent**, among others: `verify-password` (step-up will be Core's own route,
 * task 28); `update-user`, `change-password`, `change-email`, `delete-user` (no account-management
 * UI calls them; account changes go through Core); `get-session`, `list-sessions`, `update-session`
 * (they return session tokens; the browser reads only `/api/v1/principal`); `list-accounts`,
 * `account-info`, and every social, OAuth, and token route (none is configured). Better Auth's
 * server-side API (`auth.api.*`) is unaffected: Core can still call any of them in process.
 */

export interface SupportedAuthEndpoint {
  readonly method: "GET" | "POST";
  /** Below `/api/auth`, exactly as Better Auth names the route. */
  readonly path: string;
  /** The Ekklesia flow that calls it. */
  readonly usedBy: string;
}

export const AUTH_BASE_PATH = "/api/auth";

export const SUPPORTED_AUTH_ENDPOINTS: readonly SupportedAuthEndpoint[] = Object.freeze([
  { method: "POST", path: "/sign-in/email", usedBy: "Dashboard sign-in form" },
  { method: "POST", path: "/sign-out", usedBy: "Dashboard sign-out" },
  {
    method: "POST",
    path: "/sign-up/email",
    usedBy:
      "Public sign-up where configured (IdentityConfig.publicSignupEnabled; Better Auth refuses it otherwise, and production never enables it)",
  },
  {
    method: "POST",
    path: "/request-password-reset",
    usedBy: "Dashboard “forgot password” form (ADR 0038)",
  },
  {
    method: "GET",
    path: "/reset-password/:token",
    usedBy: "The emailed reset link, which redirects to the Dashboard (ADR 0038)",
  },
  { method: "POST", path: "/reset-password", usedBy: "Dashboard new-password form (ADR 0038)" },
  {
    method: "POST",
    path: "/send-verification-email",
    usedBy: "Dashboard “send the link again” (ADR 0038)",
  },
  { method: "GET", path: "/verify-email", usedBy: "The emailed verification link (ADR 0038)" },
  {
    method: "POST",
    path: "/revoke-session",
    usedBy: "Ending one of the caller's own sessions; recorded as auth.sessions.revoke (ADR 0080)",
  },
  {
    method: "POST",
    path: "/revoke-sessions",
    usedBy: "Ending all of the caller's own sessions; recorded as auth.sessions.revoke (ADR 0080)",
  },
  {
    method: "POST",
    path: "/revoke-other-sessions",
    usedBy: "Ending the caller's other sessions; recorded as auth.sessions.revoke (ADR 0080)",
  },
] satisfies SupportedAuthEndpoint[]);

/**
 * The one variable segment any supported path has: the reset token in the emailed link.
 *
 * Exactly one non-empty segment, which is precisely what Better Auth's `/reset-password/:token`
 * route matches, so it can only ever reach that one endpoint. Its content is deliberately not judged
 * here. Better Auth mints the token as letters and digits, but a link a mail client has mangled
 * must still reach Better Auth, which refuses the token and records `auth.token.refused` (ADR 0080).
 * Answering it here would lose that record.
 */
const RESET_TOKEN_SEGMENT = /^[^/]{1,512}$/u;

const exactEndpoints: ReadonlySet<string> = new Set(
  SUPPORTED_AUTH_ENDPOINTS.filter((endpoint) => !endpoint.path.includes("/:")).map(
    (endpoint) => `${endpoint.method} ${AUTH_BASE_PATH}${endpoint.path}`,
  ),
);

const RESET_LINK_PREFIX = `${AUTH_BASE_PATH}/reset-password/`;

/** Whether this request names a supported endpoint, byte for byte, with its own method. */
export function isSupportedAuthRequest(request: Request): boolean {
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return false;
  }
  if (exactEndpoints.has(`${request.method} ${pathname}`)) {
    return true;
  }
  return (
    request.method === "GET" &&
    pathname.startsWith(RESET_LINK_PREFIX) &&
    RESET_TOKEN_SEGMENT.test(pathname.slice(RESET_LINK_PREFIX.length))
  );
}
