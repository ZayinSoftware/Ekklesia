import { AsyncLocalStorage } from "node:async_hooks";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  isEkklesiaUserId,
} from "@ekklesia/contracts";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { getCookies } from "better-auth/cookies";
import { eq, sql } from "drizzle-orm";
import { clientKindOf, clientNetworkOf } from "../audit/client.js";
import { readInstallationName } from "../installation/store.js";
import type { PasswordBreachChecker } from "../password-breach/index.js";
import { TRUSTED_CLIENT_ADDRESS_HEADER } from "./client-address.js";
import type { IdentityConfig } from "./config.js";
import type { IdentityDrizzleDatabase } from "./database.js";
import type { IdentityNotifications } from "./notifications.js";
import {
  type PasswordCheckDegradedEvent,
  type PasswordEnforcementRequestContext,
  type PasswordRefusalEvent,
  passwordInstallationDomains,
  passwordPolicyEmailAndPasswordOptions,
} from "./password-enforcement.js";
import { identityVerificationOptions, RESET_PASSWORD_TOKEN_TTL_SECONDS } from "./reset-token.js";
import { ekklesiaCoreSession, ekklesiaCoreUser, identityAdapterSchema } from "./schema.js";
import { normalizeSignInEmail } from "./sign-in-email.js";
import { identityTelemetryOptions } from "./telemetry.js";

export type IdentityRuntimeErrorCode =
  | "AUTH_REQUEST_FAILED"
  | "IDENTITY_CONSTRUCTION_FAILED"
  | "PRINCIPAL_RESOLUTION_FAILED";

const runtimeErrorMessages: Readonly<Record<IdentityRuntimeErrorCode, string>> = Object.freeze({
  AUTH_REQUEST_FAILED: "The identity authentication request could not be handled.",
  IDENTITY_CONSTRUCTION_FAILED: "The identity runtime could not be constructed.",
  PRINCIPAL_RESOLUTION_FAILED: "The request principal could not be resolved.",
});

const identityDatabaseProbeTimeoutMs = 3_000;

/**
 * A fixed, generic replacement for whatever Better Auth actually logged. Better Auth's own log
 * call sites are not a stable contract Core can audit line by line, and several of them pass a
 * raw internal exception or interpolate user-controlled input directly into the message (for
 * example the origin-check middleware logs `Invalid origin: ${originHeader}`). Rather than trying
 * to sanitize Better Auth's message/argument payload case by case, the payload is dropped
 * entirely and only this fixed string is ever written.
 */
const sanitizedBetterAuthLogMessage = "[identity] Better Auth reported an error.";

/**
 * One hour, as the reset token's (`reset-token.ts`), matching the pinned release's own defaults but
 * stated rather than inherited.
 *
 * Short enough that a link sitting in a forwarded or archived mailbox stops working, long enough
 * that someone who reads their mail after lunch is not sent back to the start. The message bodies
 * state the same hour, so the two can be checked against each other.
 */
const EMAIL_VERIFICATION_TOKEN_TTL_SECONDS = 3600;

/**
 * Explicitly replaces Better Auth's default logger so its own message text and arguments — which
 * may include a raw exception, SQL, a connection string, a host/port, a filesystem path, a
 * session token, a password, or a user-controlled origin/referer header — are never written
 * anywhere. Only the fixed, generic message above is ever emitted, and only for error-level
 * events; this is deliberately not just "quiet under NODE_ENV=test": the same replacement applies
 * in every environment, so production logging is exactly as sanitized as test logging.
 */
function sanitizedBetterAuthLogger(level: string): void {
  if (level === "error") {
    console.error(sanitizedBetterAuthLogMessage);
  }
}

/** Never carries the underlying Better Auth error, database error, cause, stack, secret, or URL. */
export class IdentityRuntimeError extends Error {
  readonly code: IdentityRuntimeErrorCode;

  constructor(code: IdentityRuntimeErrorCode) {
    super(runtimeErrorMessages[code]);
    this.name = "IdentityRuntimeError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export interface IdentityRateLimitOverride {
  readonly max?: number;
  readonly window?: number;
}

export interface CreateIdentityRuntimeOptions {
  readonly config: IdentityConfig;
  readonly db: IdentityDrizzleDatabase;
  /**
   * How verification and password-reset messages are delivered.
   *
   * Injected rather than constructed here, for the same reason the database is: this file composes
   * Better Auth and must not decide what a message says or how it travels. Omitting it is a
   * complete, valid deployment — email verification and password recovery are then configured
   * exactly as they otherwise are, and each attempt reports `MAIL_NOT_CONFIGURED` out of band while
   * every HTTP response keeps its usual shape (ADR 0038).
   *
   * Note what omitting it does **not** do: it does not relax `requireEmailVerification`. An
   * installation with no mail cannot verify a new account, which is why the initial platform owner
   * is created already verified by a trusted operator command rather than by an email round trip.
   */
  readonly notifications?: IdentityNotifications;
  /**
   * A narrow, explicit override for the rate-limit windows on the four paths Better Auth treats
   * more strictly than its global default, and on ADR 0101 §7's reset rule, used only by test
   * composition that issues many such requests quickly. Rate limiting itself is always enabled;
   * production composition must leave this unset so Better Auth's own built-in defaults apply
   * unmodified — 3 requests / 10 seconds on sign-in and sign-up, and 3 requests / 60 seconds on
   * password-reset requests and verification resends, which are the two paths an attacker could
   * otherwise use to send mail repeatedly — together with the reset rule, 5 new-password submissions
   * / 60 seconds for each client address.
   *
   * That limiter is per-process and in-memory (ADR 0038): it is a real abuse control for a single
   * deployment and is deliberately **not** claimed to be a distributed one.
   */
  readonly rateLimitOverride?: IdentityRateLimitOverride;
  /**
   * The password policy's refusals, for the process's boundary recorder (ADR 0101 §7). The API
   * supplies it; each refusal is reported once, by the seam, and never derived from a response.
   * Omitting it records nothing, which is what a host command does.
   */
  readonly reportPasswordRefusal?: (event: PasswordRefusalEvent) => void;
  /**
   * For tests only: where the common-password list is read from (ADR 0101 §4). Always held to the
   * pinned digest; production never sets it and uses the bundled list.
   */
  readonly passwordListLocation?: URL;
  /**
   * The breach checker, when the operator turned the check on (ADR 0101 §6): one per process, made
   * by the composition root from `EKKLESIA_PASSWORD_BREACH_CHECK`. Absent means off.
   */
  readonly breachChecker?: PasswordBreachChecker;
  /**
   * A degraded breach check, for the process's boundary recorder (ADR 0101 §7): reported once per
   * evaluation by the seam, like a refusal.
   */
  readonly reportPasswordCheckDegraded?: (event: PasswordCheckDegradedEvent) => void;
}

/** What the transport knows about one auth request that Better Auth does not: its correlation id. */
export type IdentityRequestContext = PasswordEnforcementRequestContext;

/**
 * Deliberately narrow: exposes exactly two Fetch-standard capabilities and nothing else. It never
 * returns the Better Auth instance, `auth.api`, inferred user/session types, the Drizzle adapter,
 * the database, a session token, cookie contents, a password hash, or Better Auth configuration.
 */
export interface EkklesiaIdentityRuntime {
  /** Delegates directly to Better Auth's Fetch handler. Normal Better Auth HTTP responses
   * (including its own 4xx error responses) pass through unmodified; only a genuinely unexpected
   * failure is converted to a sanitized `IdentityRuntimeError`. */
  handleAuthRequest(request: Request, context?: IdentityRequestContext): Promise<Response>;
  /** Resolves the caller's Ekklesia principal from request headers. Returns the anonymous
   * principal for a missing, expired, revoked, or malformed session — never for an infrastructure
   * failure, which instead throws a sanitized `IdentityRuntimeError`. */
  resolvePrincipal(headers: Headers): Promise<EkklesiaPrincipal>;
  /**
   * What the security audit needs to know about a request and nothing more (ADR 0080 §2). Optional
   * so a runtime built for a test without an audit store composes unchanged.
   */
  readonly audit?: IdentityAuditLookups;
}

/** Lookups for security audit records only. Neither returns a token, an address, or a user row. */
export interface IdentityAuditLookups {
  /** The Account and the session **row id** behind the request's session cookie, or undefined for
   * none. Never the session token. */
  sessionOf(headers: Headers): Promise<{ accountId: string; sessionId: string } | undefined>;
  /** The id of the Account with this sign-in address, or undefined. The address itself is never
   * returned or kept; the boundary recorder calls this after the response (ADR 0083 §2). */
  accountIdForEmail(email: string): Promise<string | undefined>;
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the caller actually presented *the* configured Better Auth session cookie — not merely
 * some cookie. An arbitrary anonymous cookie (`Cookie: x=y`) is not evidence that Better Auth ever
 * attempted to resolve an Ekklesia session, so it must never trigger session-store work.
 *
 * Parsing deliberately mirrors RFC 6265's `cookie-string` grammar the same way Better Auth's own
 * parser does: split on `;`, take each pair's name as the text before its first `=`, and trim
 * surrounding whitespace. Matching is an exact, whole-name string comparison — never `includes`, a
 * substring test, or an unanchored regular expression — so `better-auth.session_token_x`,
 * `x_better-auth.session_token`, a differently-cased spelling, and a percent-encoded lookalike are
 * all correctly *not* the session cookie (cookie names are case-sensitive per RFC 6265 §4.1.1, and
 * cookie names are never percent-decoded).
 *
 * Ambiguity fails safe *towards* checking rather than away from it: a duplicated session-cookie
 * name still reports `true`, because reporting `false` is what would let a genuinely broken
 * session store be reported as an anonymous request. Returning `true` never grants access on its
 * own — it only means the readiness check runs and Better Auth's own result still governs.
 */
export function hasConfiguredSessionCookie(headers: Headers, cookieName: string): boolean {
  const cookieHeader = headers.get("cookie");
  if (cookieHeader === null) {
    return false;
  }
  for (const pair of cookieHeader.split(";")) {
    const separatorIndex = pair.indexOf("=");
    const name = (separatorIndex === -1 ? pair : pair.slice(0, separatorIndex)).trim();
    if (name === cookieName) {
      return true;
    }
  }
  return false;
}

/**
 * Whether the actual Better Auth session store is usable — not merely whether PostgreSQL can
 * execute a trivial statement.
 *
 * The previous `select 1` probe proved only that *a* connection could run *a* query, so a missing
 * session relation, a drifted/absent column, or a revoked `SELECT` privilege all still looked
 * "reachable", and Better Auth's ambiguous `null` was then reported as a genuinely anonymous
 * request. This instead plans a real read of the exact session relation and the exact columns the
 * adapter depends on, under a `where false` predicate: PostgreSQL still resolves the relation,
 * every named column, and the caller's `SELECT` privilege at plan time, while guaranteeing zero
 * rows are matched, read, or returned — so no session row, token, or user id can ever be
 * enumerated, logged, or exposed by the check itself.
 *
 * Uses the injected Identity Drizzle view (the API's one shared pool); it never constructs another
 * pool, client, connection string, or Drizzle instance. The bounded `withTimeout` guarantees the
 * public response is never blocked by a hung query, and `clearTimeout` in its `finally` leaves no
 * timer behind.
 */
/**
 * Whether an Account is deactivated (ADR 0088 §2): its row in `ekklesia_core_account_status`. Read as
 * the runtime role, which holds `SELECT` on that table. A failure throws; it is never an answer, so
 * an unreadable status is never taken as active (ADR 0088 §4).
 */
async function isAccountDeactivated(db: IdentityDrizzleDatabase, userId: string): Promise<boolean> {
  const result = await withTimeout(
    db.execute(
      sql`select 1 as deactivated from "ekklesia_core_account_status" where "user_id" = ${userId}`,
    ),
    identityDatabaseProbeTimeoutMs,
  );
  return result.rows.length > 0;
}

/**
 * The SQLSTATE the session table's refusal trigger raises for a deactivated Account (migration 0019,
 * ADR 0088 §4), and nothing else raises. A sign-in that loses the race with a deactivation passes
 * the `databaseHooks` check (the deactivation is not yet committed), then waits on the Account's row
 * lock, and its session insert is refused with this code.
 */
const DEACTIVATED_SESSION_REFUSAL_SQLSTATE = "EKD01";

/**
 * Whether a failure is that refusal: the driver's error, on the error or its cause chain (Drizzle
 * wraps it as `cause`). Only the code is read; no message, SQL, or parameter is.
 */
function isDeactivatedSessionRefusal(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth += 1) {
    if ((current as { readonly code?: unknown }).code === DEACTIVATED_SESSION_REFUSAL_SQLSTATE) {
      return true;
    }
    current = (current as { readonly cause?: unknown }).cause;
  }
  return false;
}

/** The same response the `databaseHooks` refusal gives (`403 ACCOUNT_DEACTIVATED`), and no cookie. */
function deactivatedAccountResponse(): Response {
  return Response.json(
    { code: "ACCOUNT_DEACTIVATED", message: "This account cannot sign in." },
    { status: 403 },
  );
}

async function probeSessionStore(db: IdentityDrizzleDatabase): Promise<boolean> {
  try {
    await withTimeout(
      db
        .select({
          expiresAt: ekklesiaCoreSession.expiresAt,
          id: ekklesiaCoreSession.id,
          token: ekklesiaCoreSession.token,
          userId: ekklesiaCoreSession.userId,
        })
        .from(ekklesiaCoreSession)
        .where(sql`false`),
      identityDatabaseProbeTimeoutMs,
    );
    return true;
  } catch {
    // Deliberately swallowed: the caught value may carry raw SQL, a relation/column name, a
    // driver detail, a host/port, or a stack. The caller converts `false` into the fixed,
    // sanitized `PRINCIPAL_RESOLUTION_FAILED` contract instead.
    return false;
  }
}

function constructBetterAuth<T>(build: () => T): T {
  try {
    return build();
  } catch {
    throw new IdentityRuntimeError("IDENTITY_CONSTRUCTION_FAILED");
  }
}

/**
 * The part of Better Auth's options that decides the session cookie's name, stated once: both a runtime
 * and whoever has to know that cookie without one (`kept-session.ts`) take it from here.
 */
function betterAuthCookieOptions(config: IdentityConfig) {
  return {
    advanced: {
      // Better Auth's own default is environment-sensitive: `skipOriginCheck` falls back to
      // `true` whenever `isTest()` is true (NODE_ENV=test, which Vitest sets, or TEST=1) unless
      // `disableOriginCheck` is explicitly set — and origin skip in turn also silently skips
      // CSRF validation as long as `disableCSRFCheck` is left unset (Better Auth's documented
      // backward-compatibility coupling). Left implicit, this means origin/CSRF protection is
      // silently *off* under the test runner and *on* in production: the exact same code path
      // behaves differently in the two places it matters most to verify. Setting both flags to
      // `false` explicitly removes the `isTest()` branch entirely, so the identical protection
      // is enforced in every environment, including under Vitest.
      disableCSRFCheck: false,
      disableOriginCheck: false,
      // The pinned release's own client-address resolution (`getIp`, `@better-auth/core/utils/
      // ip`) only ever reads request headers — it has no way to see the actual TCP socket peer.
      // Restricting `ipAddressHeaders` to exactly one platform-owned header name, rather than
      // leaving it on Better Auth's own default (`x-forwarded-for`, trusted directly with no
      // proxy policy), is what stops a caller from choosing its own rate-limit bucket: the named
      // header is populated only by `apps/api`'s transport boundary, after it has already
      // resolved and verified the caller's address against the actual socket peer (and, in
      // explicit proxy mode, a configured trusted-proxy chain) — see
      // `apps/api/src/client-address.ts`. `trustedProxies` is deliberately left unset here: that
      // option only inspects header *content* for proxy-shaped addresses and can never verify who
      // actually sent the request, so the equivalent trust decision is made once, correctly, at
      // the transport boundary instead of asked of Better Auth a second time.
      ipAddress: {
        ipAddressHeaders: [TRUSTED_CLIENT_ADDRESS_HEADER],
      },
    },
    baseURL: config.baseUrl,
  } satisfies BetterAuthOptions;
}

/** The name of the session cookie that a runtime with this configuration sets and reads. */
export function sessionCookieNameFor(config: IdentityConfig): string {
  return getCookies(betterAuthCookieOptions(config)).sessionToken.name;
}

/**
 * Core's Better Auth composition boundary and Fetch-compatible identity transport. Constructs
 * Better Auth explicitly from injected, already-validated configuration and an injected Drizzle
 * database — it never reads environment variables and enables no provider or plugin beyond the
 * four core models and email/password sign-up/sign-in required for this slice.
 */
export function createIdentityRuntime(
  options: CreateIdentityRuntimeOptions,
): EkklesiaIdentityRuntime {
  const rateLimitOverride = options.rateLimitOverride;
  // Per runtime, never module scope: carries one request's correlation id to the password seam.
  const requestContext = new AsyncLocalStorage<IdentityRequestContext>();
  // The installation's domains for the password policy (ADR 0101 §10): its configured origins.
  const installationDomains = passwordInstallationDomains([
    options.config.baseUrl,
    options.config.dashboardOrigin,
    ...options.config.trustedOrigins,
  ]);

  // One options object feeds both `betterAuth()` and `getCookies()` below, so the session-cookie
  // name this runtime detects is derived from the exact same configuration Better Auth itself
  // uses. That makes drift structurally impossible rather than merely tested: there is no second
  // hard-coded copy of the cookie name (or of the `__Secure-` prefix rule the configured HTTPS
  // `baseURL` implies) anywhere in this repository.
  const betterAuthOptions = {
    ...betterAuthCookieOptions(options.config),
    /**
     * A deactivated Account gets no session (ADR 0088 §4, layer 3), by any path that creates one:
     * sign-in, and any later Better Auth path. Refused after its password is checked, with a stable
     * `403 ACCOUNT_DEACTIVATED`, exactly as `EMAIL_NOT_VERIFIED` is, so the response reveals nothing
     * to someone without the password. A concurrent deactivation is covered by the session table's
     * own refusal trigger (layer 2), and any session that ever survives by principal resolution
     * (layer 1). A status that cannot be read fails the request; it is never taken as active.
     *
     * The row keeps only the client's network and browser family, never its address or user-agent
     * header (ADR 0081 §1). Rate limiting reads the address from the request, never from this row, and
     * the security audit describes the sign-in from the row the same as from the full values.
     */
    databaseHooks: {
      session: {
        create: {
          before: async (session: {
            readonly ipAddress?: string | null | undefined;
            readonly userAgent?: string | null | undefined;
            readonly userId: string;
          }) => {
            if (await isAccountDeactivated(options.db, session.userId)) {
              throw new APIError("FORBIDDEN", {
                code: "ACCOUNT_DEACTIVATED",
                message: "This account cannot sign in.",
              });
            }
            return {
              data: {
                ipAddress: clientNetworkOf(session.ipAddress) ?? null,
                userAgent: clientKindOf(session.userAgent) ?? null,
              },
            };
          },
        },
      },
    },
    database: drizzleAdapter(options.db, {
      provider: "pg",
      schema: identityAdapterSchema,
    }),
    // Better Auth reports nothing about the installation, as in every Core instance.
    telemetry: identityTelemetryOptions(),
    // A reset link is stored only as a hash (ADR 0121), as in every Core instance.
    verification: identityVerificationOptions(),
    emailAndPassword: {
      autoSignIn: false,
      // Public registration is disabled unless explicitly enabled (`IdentityConfig.
      // publicSignupEnabled`, `core/src/identity/config.ts`) — never a side effect of an absent,
      // misspelled, or loosely parsed configuration value. Better Auth's own `disableSignUp` gate
      // rejects every `/sign-up/email` call with a fixed `400 EMAIL_PASSWORD_SIGN_UP_DISABLED`
      // before ever looking up the email, so a disabled deployment never reveals whether an
      // address is already registered; sign-in and existing sessions are entirely unaffected.
      disableSignUp: !options.config.publicSignupEnabled,
      enabled: true,
      // The password policy (ADR 0101): its seam on `password.hash`, and Better Auth's own bounds as
      // outer guards (15 and 512 code units). Every Core instance takes these from the one builder,
      // so the reset endpoint and the host commands enforce the identical policy.
      ...passwordPolicyEmailAndPasswordOptions({
        // The church's name is read for each password, since the owner can change it at any time
        // (ADR 0102 §9); a failed read fails the check closed (ADR 0101 §10). The domains are this
        // instance's configured origins, fixed for its lifetime.
        installation: async () => ({
          churchName: await readInstallationName(options.db),
          domains: installationDomains,
        }),
        requestContext: () => requestContext.getStore(),
        ...(options.reportPasswordRefusal ? { reportRefusal: options.reportPasswordRefusal } : {}),
        ...(options.passwordListLocation
          ? { passwordListLocation: options.passwordListLocation }
          : {}),
        ...(options.breachChecker ? { breachChecker: options.breachChecker } : {}),
        ...(options.reportPasswordCheckDegraded
          ? { reportDegraded: options.reportPasswordCheckDegraded }
          : {}),
      }),
      /**
       * A person may not hold a session until their address is verified (ADR 0038).
       *
       * In the pinned release this is enforced *after* the password is checked and *before* any
       * session is created: the attempt fails with `403 EMAIL_NOT_VERIFIED` and no cookie is set.
       * That is the whole reason no "unverified principal" exists anywhere in this platform — a
       * correct password on an unverified account produces no session at all, so there is no
       * half-authenticated state for the Dashboard to misread. `/api/v1/principal` continues to
       * describe only anonymous, authenticated human, and device.
       */
      requireEmailVerification: true,
      /** Pinned rather than left on the release's `|| 3600` fallback, for the same reason the
       * password bounds are pinned. */
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TOKEN_TTL_SECONDS,
      /**
       * Every existing session for that account is deleted when its password is reset.
       *
       * Password reset is the recovery path someone uses precisely when they suspect their
       * credential is compromised, and leaving the attacker's session alive would make the recovery
       * cosmetic. This is Better Auth's own supported option (`deleteUserSessions` in the pinned
       * release), not a Core reach into the session table.
       *
       * It deletes *all* of that human's sessions, including the browser that performed the reset —
       * so the completion state returns to the sign-in form rather than pretending to be signed in.
       * Managed device sessions are a separate Ekklesia store keyed by device, hold no email and no
       * password, and are entirely unaffected (ADR 0036).
       */
      revokeSessionsOnPasswordReset: true,
      ...(options.notifications
        ? { sendResetPassword: options.notifications.sendResetPassword }
        : {}),
    },
    /**
     * Verification is configured identically whether or not mail is deliverable, so the policy an
     * installation enforces never depends on the state of its relay.
     */
    emailVerification: {
      /**
       * No session is minted from following an emailed link.
       *
       * A verification URL travels through mail infrastructure and is routinely fetched by things
       * that are not the recipient — link scanners, prefetchers, corporate mail gateways. Turning
       * that GET into a logged-in browser session would hand a session to whoever, or whatever,
       * dereferenced the link. Verification therefore only flips the flag, and the person signs in
       * afterwards through the ordinary form.
       */
      autoSignInAfterVerification: false,
      /** Pinned rather than left on the release's `|| 3600` fallback. */
      expiresIn: EMAIL_VERIFICATION_TOKEN_TTL_SECONDS,
      /**
       * A sign-in attempt against an unverified account re-sends the verification message.
       *
       * This is the resend path that costs nothing to secure: reaching it requires the correct
       * password, so it reveals nothing an attacker did not already know, and it means the common
       * case — the first link expired — is handled by the thing the person was already trying to do.
       * The standalone `/send-verification-email` endpoint remains available for the case where they
       * would rather not retype a password, and is enumeration-safe on its own.
       */
      sendOnSignIn: true,
      /**
       * Pinned rather than left on the release's "follow `requireEmailVerification`" fallback.
       *
       * It reaches nothing in production, where signup is refused outright — but stating it means a
       * development or test deployment that does enable signup behaves the way this platform
       * intends, rather than the way an inherited default happens to.
       */
      sendOnSignUp: true,
      ...(options.notifications
        ? { sendVerificationEmail: options.notifications.sendVerificationEmail }
        : {}),
    },
    logger: {
      disabled: false,
      level: "error",
      log: (level) => sanitizedBetterAuthLogger(level),
    },
    // A second, independent layer alongside `logger` above: the pinned release's own transport
    // dependency (`better-call`'s router) has an unconditional `console.error("# SERVER_ERROR:
    // ", error)` fallback for any thrown value it does not recognize as one of Better Auth's own
    // `APIError`s — this fires *before* Better Auth's `logger` option is ever consulted, so no
    // logger configuration can reach it. `onAPIError.throw: true` closes that gap: Better Auth's
    // own `APIError`s (wrong password, invalid origin, disabled sign-up, ...) still resolve to
    // their normal HTTP response completely unaffected, but a genuinely unexpected failure (for
    // example a database outage) now propagates out of `auth.handler()` instead of being caught
    // and printed raw internally, so it reaches `handleAuthRequest`'s own try/catch below and
    // becomes a sanitized `IdentityRuntimeError` like any other unexpected failure.
    onAPIError: {
      throw: true,
    },
    rateLimit: {
      enabled: true,
      max: 100,
      window: 10,
      customRules: {
        // ADR 0101 §7, extending ADR 0038's abuse controls: 5 new-password submissions a minute for
        // each client address. A refused reset leaves its token usable, so retries are bounded here.
        // Better Auth matches this path exactly, so the emailed `GET /reset-password/:token` link is
        // not counted. The key is the trusted client address (ADR 0017) and the path.
        "/reset-password": { max: 5, window: 60 },
        ...(rateLimitOverride
          ? {
              // The paths Better Auth applies a stricter-than-global default to, and the reset rule
              // above. Production composition never sets this override, so those defaults — 3
              // requests / 10 seconds on sign-in and sign-up, 3 requests / 60 seconds on the two
              // paths that trigger an email, and the reset rule — remain in force there, unmodified.
              "/request-password-reset": {
                max: rateLimitOverride.max ?? 100,
                window: rateLimitOverride.window ?? 10,
              },
              "/reset-password": {
                max: rateLimitOverride.max ?? 100,
                window: rateLimitOverride.window ?? 10,
              },
              "/send-verification-email": {
                max: rateLimitOverride.max ?? 100,
                window: rateLimitOverride.window ?? 10,
              },
              "/sign-in/email": {
                max: rateLimitOverride.max ?? 100,
                window: rateLimitOverride.window ?? 10,
              },
              "/sign-up/email": {
                max: rateLimitOverride.max ?? 100,
                window: rateLimitOverride.window ?? 10,
              },
            }
          : {}),
      },
    },
    secret: options.config.secret,
    trustedOrigins: [...options.config.trustedOrigins],
  } satisfies BetterAuthOptions;

  const auth = constructBetterAuth(() => betterAuth(betterAuthOptions));
  // `getCookies` is Better Auth's own supported, exported helper (`better-auth/cookies`) for
  // resolving the configured cookie names from an options object — not a dependency internal. It
  // is given the identical object above, so the returned `sessionToken.name` is exactly the name
  // the constructed runtime will read, including the `__Secure-` prefix an https `baseURL` implies.
  const sessionCookieName = constructBetterAuth(
    () => getCookies(betterAuthOptions).sessionToken.name,
  );

  return Object.freeze({
    handleAuthRequest: async (
      request: Request,
      context?: IdentityRequestContext,
    ): Promise<Response> => {
      try {
        return await requestContext.run(context ?? {}, () => auth.handler(request));
      } catch (error) {
        // A session insert refused by the trigger is reached only after the password was checked,
        // exactly like the hook's refusal, so it answers the same `403` (ADR 0088 §4). Every other
        // failure stays an unclassified, sanitized failure.
        if (isDeactivatedSessionRefusal(error)) {
          return deactivatedAccountResponse();
        }
        throw new IdentityRuntimeError("AUTH_REQUEST_FAILED");
      }
    },
    resolvePrincipal: async (headers: Headers): Promise<EkklesiaPrincipal> => {
      let session: Awaited<ReturnType<typeof auth.api.getSession>>;
      try {
        session = await auth.api.getSession({ headers });
      } catch {
        // Defense in depth: the pinned Better Auth release already catches internal failures and
        // resolves to null instead of throwing here, but a future release is not guaranteed to.
        throw new IdentityRuntimeError("PRINCIPAL_RESOLUTION_FAILED");
      }

      const userId = session?.user?.id;
      if (typeof userId === "string") {
        // A session is its own Account, exactly (ADR 0100 §2): the principal and the deactivation
        // check below use this same value, unchanged. A stored identifier outside the contract
        // authenticates as nobody, never as another Account.
        if (!isEkklesiaUserId(userId)) {
          return ANONYMOUS_PRINCIPAL;
        }
        const principal = createAuthenticatedPrincipal(userId);
        // The guarantee (ADR 0088 §4, layer 1): a deactivated Account authenticates as nobody,
        // whatever session it presents, including one that predates its deactivation. Its sessions
        // are deleted at deactivation, so this is defense in depth for any that survive.
        let deactivated: boolean;
        try {
          deactivated = await isAccountDeactivated(options.db, principal.userId);
        } catch {
          throw new IdentityRuntimeError("PRINCIPAL_RESOLUTION_FAILED");
        }
        return deactivated ? ANONYMOUS_PRINCIPAL : principal;
      }

      // Better Auth's getSession swallows infrastructure failures internally and returns null for
      // them exactly like a genuinely missing, expired, revoked, or malformed session — it never
      // throws. Only a request that actually presented *the configured session cookie* is
      // ambiguous enough to be worth disambiguating: with no cookie at all, or with only unrelated
      // cookies, Better Auth never resolved an Ekklesia session in the first place, so `null` is
      // unambiguous and no session-store work is performed. This is what keeps an arbitrary
      // anonymous cookie from causing identity database work on every request.
      if (hasConfiguredSessionCookie(headers, sessionCookieName)) {
        const sessionStoreUsable = await probeSessionStore(options.db);
        if (!sessionStoreUsable) {
          throw new IdentityRuntimeError("PRINCIPAL_RESOLUTION_FAILED");
        }
      }
      return ANONYMOUS_PRINCIPAL;
    },
    audit: Object.freeze({
      sessionOf: async (headers: Headers) => {
        if (!hasConfiguredSessionCookie(headers, sessionCookieName)) {
          return undefined;
        }
        const session = await auth.api.getSession({ headers });
        const accountId = session?.user?.id;
        const sessionId = session?.session?.id;
        return typeof accountId === "string" && typeof sessionId === "string"
          ? { accountId, sessionId }
          : undefined;
      },
      accountIdForEmail: async (email: string) => {
        // Better Auth stores and looks up addresses lower-cased; this matches the row it would.
        const [row] = await withTimeout(
          options.db
            .select({ id: ekklesiaCoreUser.id })
            .from(ekklesiaCoreUser)
            .where(eq(ekklesiaCoreUser.email, normalizeSignInEmail(email)))
            .limit(1),
          identityDatabaseProbeTimeoutMs,
        );
        return row?.id;
      },
    }),
  });
}
