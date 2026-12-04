import type { EkklesiaUserId } from "@ekklesia/contracts";
import type { AccountStore } from "@ekklesia/core/account";
import type { AuthorizationPlatformOwnerPort } from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  type DashboardMailBlock,
  type DashboardMailPendingState,
  type DashboardMailProvider,
  type DashboardMailStore,
  DashboardMailStoreError,
  type DashboardMailStoreErrorCode,
  isMailRevision,
  type MailChangeActor,
  type MailChangeRequest,
  MailConfigError,
  MailDirectoryError,
  type MailErrorCode,
  type MailProvider,
  type MailProviderConfig,
  type MailSource,
  type MailTestResult,
  type MailTestSender,
  type MailTransitionPool,
  sendMailTestMessage,
} from "@ekklesia/core/mail";
import { type Context, Hono } from "hono";
import { getAuthorizedPrincipal, requireTrustedOrigin } from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import { refuseCrossSite } from "./fetch-metadata.js";
import { requirePlatformOwner } from "./platform-owner-gate.js";
import { serviceAuditContext } from "./request-audit-context.js";

/**
 * Settings → Email's API (ADR 0102 §10, ADR 0107): the owner reads, saves, removes and tests the
 * installation's outbound email, without a restart.
 *
 * This is the **only** route file that may reach the mail module (`core/tests/mail-boundaries.test.ts`
 * allows exactly it), and the only route that can send: one fixed message, to the owner's own
 * verified address, at most 3 an hour. There is no route that sends anything a request chose.
 *
 * - Every route is the platform owner's alone (`requirePlatformOwner`), behind the cross-site
 *   refusal; a mutation also needs a trusted `Origin` and fits the platform body limit.
 * - The password is write-only: no response, error, or record ever carries it. `GET` says only
 *   whether one is set. A `PUT` keeps it when the body omits it, clears it with `null`, and sets it
 *   with a string.
 * - Every change, clearing included, goes through Core's one store and its recorded transition
 *   (ADR 0107 §3), against the revision the owner read: a stale revision is a `409`.
 * - When the server's `EKKLESIA_SMTP_*` settings are present they win (D4): the details are shown
 *   read-only, saving and removing are `409`, and the test message still works.
 */

export const INSTALLATION_MAIL_PATH = "/api/v1/installation/mail";
export const INSTALLATION_MAIL_TEST_PATH = "/api/v1/installation/mail/test";
export const INSTALLATION_MAIL_DISCARD_PATH = "/api/v1/installation/mail/discard";

/** The test message's limit (D6): 3 an hour for the whole installation, in this process. */
export const MAIL_TEST_LIMIT = Object.freeze({ count: 3, windowMs: 60 * 60 * 1000 });

export interface MailTestLimiter {
  /** Counts an attempt when admitted. */
  admit(
    nowMs: number,
  ): { readonly admitted: true } | { readonly admitted: false; readonly retryAfterSeconds: number };
}

/**
 * A sliding window over the installation's test messages. Process-local, like the Account read
 * limiter: it resets when the API restarts, which the limit's purpose (bounding how fast an owner's
 * session can make the relay send) accepts.
 */
export function createMailTestLimiter(
  policy: { readonly count: number; readonly windowMs: number } = MAIL_TEST_LIMIT,
): MailTestLimiter {
  const admitted: number[] = [];
  return Object.freeze({
    admit(nowMs: number) {
      while (admitted.length > 0 && (admitted[0] ?? 0) <= nowMs - policy.windowMs) {
        admitted.shift();
      }
      if (admitted.length >= policy.count) {
        const oldest = admitted[0] ?? nowMs;
        return Object.freeze({
          admitted: false as const,
          retryAfterSeconds: Math.max(1, Math.ceil((oldest + policy.windowMs - nowMs) / 1000)),
        });
      }
      admitted.push(nowMs);
      return Object.freeze({ admitted: true as const });
    },
  });
}

/** The installation's mail, as `startApi` resolved it. */
/**
 * Settings → Email's inputs. `source` and `provider` are the source as resolved (D4): the server's
 * settings with their provider, Dashboard mail with its revision-pinned provider, or none.
 */
export type InstallationMailOptions = (
  | { readonly source: "host"; readonly provider: MailProvider }
  | { readonly source: "dashboard"; readonly provider: DashboardMailProvider }
  | { readonly source: "none"; readonly provider?: undefined }
) & {
  /** The server's settings, when they exist: shown read-only. */
  readonly host?: MailProviderConfig | undefined;
  /** Dashboard mail's store, whenever the deployment names its directory. */
  readonly store?: DashboardMailStore | undefined;
  /** The pool the test message's records are appended through. */
  readonly pool: MailTransitionPool;
  /** Tests only. */
  readonly testLimiter?: MailTestLimiter;
  readonly now?: () => number;
};

export interface CreateInstallationMailRoutesOptions {
  readonly mail: InstallationMailOptions;
  readonly runtime: EkklesiaIdentityRuntime;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  /** Where the owner's own verified address is read from. */
  readonly account: Pick<AccountStore, "readVerifiedEmail">;
  readonly trustedOrigins: ReadonlySet<string>;
}

/** What Settings → Email shows. Never the password: only whether one is set. */
export interface InstallationMailSettingsView {
  readonly host: string;
  readonly port: number;
  readonly security: MailProviderConfig["security"];
  readonly username?: string;
  readonly passwordSet: boolean;
  readonly fromAddress: string;
  readonly fromName?: string;
  readonly heloName?: string;
}

export interface InstallationMailView {
  readonly source: MailSource;
  /** Whether Settings may save or remove the settings: Dashboard mail only. */
  readonly editable: boolean;
  /** `ready`, `unavailable` (no source at all), or why Dashboard mail can't send. */
  readonly status: "ready" | "unavailable" | DashboardMailBlock;
  /** The revision a save or removal must name: `null` when there are no settings. */
  readonly revision: string | null;
  readonly settings: InstallationMailSettingsView | null;
  /** The directory's fault code, when it has one. */
  readonly fault?: string;
  /** A pending change: an unresolved one may be discarded. */
  readonly pending?: {
    readonly changeId: string | null;
    readonly state: DashboardMailPendingState;
  };
}

export interface InstallationMailTestResponse {
  readonly attempt: string;
  readonly result: MailTestResult;
  readonly code?: MailErrorCode;
}

const PUT_KEYS: ReadonlySet<string> = new Set([
  "revision",
  "host",
  "port",
  "security",
  "username",
  "password",
  "fromAddress",
  "fromName",
  "heloName",
]);

const STORE_STATUS: Readonly<Record<DashboardMailStoreErrorCode, 400 | 404 | 409 | 503>> =
  Object.freeze({
    MAIL_AUDIT_NOT_DURABLE: 503,
    MAIL_AUDIT_UNAVAILABLE: 503,
    MAIL_CHANGE_NOT_FOUND: 404,
    MAIL_CHANGE_PENDING: 409,
    MAIL_CHANGE_UNRESOLVED: 503,
    MAIL_DIRECTORY_NOT_READY: 409,
    MAIL_NOTHING_TO_CLEAR: 409,
    MAIL_PASSWORD_MISSING: 400,
    MAIL_REVISION_STALE: 409,
    MAIL_WRITE_FAILED: 503,
  });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hostView(config: MailProviderConfig): InstallationMailSettingsView {
  return {
    fromAddress: config.fromAddress,
    host: config.host,
    passwordSet: config.password !== undefined,
    port: config.port,
    security: config.security,
    ...(config.fromName === undefined ? {} : { fromName: config.fromName }),
    ...(config.heloName === undefined ? {} : { heloName: config.heloName }),
    ...(config.username === undefined ? {} : { username: config.username }),
  };
}

/** Answers a failure with its fixed code only: never a value, a path, or a cause. */
function failure(c: Context, error: unknown): Response {
  c.header("Cache-Control", "no-store");
  if (error instanceof MailConfigError) {
    return c.json({ code: error.code }, 400);
  }
  if (error instanceof DashboardMailStoreError) {
    return c.json({ code: error.code }, STORE_STATUS[error.code]);
  }
  if (error instanceof MailDirectoryError) {
    return c.json({ code: error.code }, 503);
  }
  return c.json({ code: "INTERNAL_ERROR" }, 500);
}

/** A JSON object body, or `undefined` for anything else, a parse failure included. */
async function readObject(c: Context): Promise<Record<string, unknown> | undefined> {
  try {
    const body: unknown = await c.req.json();
    return isRecord(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

const optionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === "string";

/** The `PUT` body as the store's request, or `undefined` when it isn't one. Values are checked by the
 * store's own validator; this checks only shape and type. */
function parseChange(body: Record<string, unknown>): Omit<
  MailChangeRequest,
  "actor" | "settings"
> & {
  readonly settings: NonNullable<MailChangeRequest["settings"]>;
} {
  if (Object.keys(body).some((key) => !PUT_KEYS.has(key))) throw new TypeError("shape");
  const { fromAddress, fromName, heloName, host, password, port, revision, security, username } =
    body;
  if (!(revision === null || isMailRevision(revision))) throw new TypeError("shape");
  if (typeof host !== "string" || typeof security !== "string") throw new TypeError("shape");
  if (typeof fromAddress !== "string") throw new TypeError("shape");
  if (typeof port !== "number" || !Number.isInteger(port)) throw new TypeError("shape");
  if (!optionalString(username) || !optionalString(fromName) || !optionalString(heloName)) {
    throw new TypeError("shape");
  }
  if (!(password === undefined || password === null || typeof password === "string")) {
    throw new TypeError("shape");
  }
  if (password === "") throw new TypeError("shape");
  return {
    expectedRevision: revision,
    password:
      password === undefined
        ? { keep: true }
        : password === null
          ? { clear: true }
          : { set: password },
    settings: {
      fromAddress,
      host,
      port,
      // The validator refuses anything but "starttls" and "implicit-tls" (D7, R7).
      security: security as NonNullable<MailChangeRequest["settings"]>["security"],
      ...(username === undefined ? {} : { username }),
      ...(fromName === undefined ? {} : { fromName }),
      ...(heloName === undefined ? {} : { heloName }),
    },
  };
}

export function createInstallationMailRoutes(options: CreateInstallationMailRoutesOptions): Hono {
  const routes = new Hono();
  const mail = options.mail;
  const requireOwner = requirePlatformOwner({
    platformOwners: options.platformOwners,
    runtime: options.runtime,
  });
  const requireOrigin = requireTrustedOrigin(options.trustedOrigins);
  const bodyLimit = platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES);
  const limiter = mail.testLimiter ?? createMailTestLimiter();
  const now = mail.now ?? Date.now;

  const noStore = (c: Context) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
  };

  const actorFor = async (c: Context): Promise<MailChangeActor> => {
    const principal = getAuthorizedPrincipal(c);
    // The owner gate admits only an authenticated Account.
    const accountId = (principal as { readonly userId: EkklesiaUserId }).userId;
    return { accountId, context: await serviceAuditContext(c, options.runtime, accountId) };
  };

  const view = async (): Promise<InstallationMailView> => {
    if (mail.source === "host" && mail.host !== undefined) {
      return {
        editable: false,
        revision: null,
        settings: hostView(mail.host),
        source: "host",
        status: "ready",
      };
    }
    if (mail.store === undefined) {
      return {
        editable: false,
        revision: null,
        settings: null,
        source: "none",
        status: "unavailable",
      };
    }
    const state = await mail.store.describe();
    return {
      editable: true,
      revision: state.revision,
      settings: state.settings ?? null,
      source: "dashboard",
      status: state.status,
      ...(state.fault === undefined ? {} : { fault: state.fault }),
      ...(state.pending === undefined ? {} : { pending: state.pending }),
    };
  };

  /** Saving and removing are Dashboard mail's alone. */
  const dashboardStore = (c: Context): DashboardMailStore | Response => {
    if (mail.source === "host") {
      c.header("Cache-Control", "no-store");
      return c.json({ code: "MAIL_MANAGED_ON_SERVER" }, 409);
    }
    if (mail.store === undefined) {
      c.header("Cache-Control", "no-store");
      return c.json({ code: "MAIL_DASHBOARD_UNAVAILABLE" }, 409);
    }
    return mail.store;
  };

  routes.get(INSTALLATION_MAIL_PATH, refuseCrossSite, requireOwner, async (c) => {
    noStore(c);
    try {
      return c.json(await view(), 200);
    } catch (error) {
      return failure(c, error);
    }
  });

  routes.put(
    INSTALLATION_MAIL_PATH,
    refuseCrossSite,
    requireOrigin,
    bodyLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      const store = dashboardStore(c);
      if (store instanceof Response) return store;
      const body = await readObject(c);
      let change: ReturnType<typeof parseChange>;
      try {
        if (body === undefined) throw new TypeError("shape");
        change = parseChange(body);
      } catch {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      try {
        const result = await store.change({ ...change, actor: await actorFor(c) });
        if (result.status === "abandoned") {
          return c.json({ code: "MAIL_CHANGE_ABANDONED" }, 409);
        }
        return c.json(await view(), 200);
      } catch (error) {
        return failure(c, error);
      }
    },
  );

  routes.delete(
    INSTALLATION_MAIL_PATH,
    refuseCrossSite,
    requireOrigin,
    bodyLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      const store = dashboardStore(c);
      if (store instanceof Response) return store;
      const body = await readObject(c);
      const revision = body?.revision;
      if (
        body === undefined ||
        Object.keys(body).some((key) => key !== "revision") ||
        !isMailRevision(revision)
      ) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      try {
        const result = await store.change({
          actor: await actorFor(c),
          expectedRevision: revision,
          password: { keep: true },
          settings: null,
        });
        if (result.status === "abandoned") {
          return c.json({ code: "MAIL_CHANGE_ABANDONED" }, 409);
        }
        return c.json(await view(), 200);
      } catch (error) {
        return failure(c, error);
      }
    },
  );

  // The owner's recovery control for an unresolved change (ADR 0107 §3): records it `discarded`, which
  // can never authorize anything, and removes the pending file.
  routes.post(
    INSTALLATION_MAIL_DISCARD_PATH,
    refuseCrossSite,
    requireOrigin,
    bodyLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      const store = dashboardStore(c);
      if (store instanceof Response) return store;
      const body = await readObject(c);
      const changeId = body?.changeId;
      if (
        body === undefined ||
        Object.keys(body).some((key) => key !== "changeId") ||
        !(changeId === null || isMailRevision(changeId))
      ) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      try {
        const state = await store.describe();
        if (state.pending?.state !== "unresolved" && state.pending?.state !== "unreadable") {
          // Only an unresolved change needs the owner. One in progress or waiting settles by itself.
          return c.json({ code: "MAIL_CHANGE_NOT_UNRESOLVED" }, 409);
        }
        await store.discard({ actor: await actorFor(c), changeId });
        return c.json(await view(), 200);
      } catch (error) {
        return failure(c, error);
      }
    },
  );

  routes.post(
    INSTALLATION_MAIL_TEST_PATH,
    refuseCrossSite,
    requireOrigin,
    bodyLimit,
    requireOwner,
    async (c) => {
      noStore(c);
      // Nothing about the message comes from the request: its body must be empty.
      let bytes: ArrayBuffer;
      try {
        bytes = await c.req.arrayBuffer();
      } catch {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      if (bytes.byteLength !== 0) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      let sender: MailTestSender;
      if (mail.source === "host") {
        sender = { provider: mail.provider, source: "host" };
      } else if (mail.source === "dashboard") {
        if (mail.store === undefined) {
          return c.json({ code: "MAIL_NOT_CONFIGURED" }, 409);
        }
        try {
          const authorization = await mail.store.authorize();
          if (!authorization.usable) {
            // Nothing could be sent, so nothing is attempted, counted, or recorded.
            return c.json({ code: "MAIL_NOT_CONFIGURED" }, 409);
          }
          // The attempt is recorded for this revision, and sent with it or not at all.
          sender = {
            provider: mail.provider,
            revision: authorization.revision,
            source: "dashboard",
          };
        } catch (error) {
          return failure(c, error);
        }
      } else {
        return c.json({ code: "MAIL_NOT_CONFIGURED" }, 409);
      }
      const actor = await actorFor(c);
      let to: string | undefined;
      try {
        to = await options.account.readVerifiedEmail(actor.accountId as EkklesiaUserId);
      } catch {
        return c.json({ code: "ACCOUNT_READ_FAILED" }, 503);
      }
      if (to === undefined) {
        return c.json({ code: "MAIL_TEST_RECIPIENT_UNVERIFIED" }, 409);
      }
      // The limit, before anything connects or is recorded (D6).
      const admission = limiter.admit(now());
      if (!admission.admitted) {
        c.header("Retry-After", String(admission.retryAfterSeconds));
        return c.json({ code: "MAIL_TEST_RATE_LIMITED" }, 429);
      }
      try {
        const outcome = await sendMailTestMessage({ actor, pool: mail.pool, sender, to });
        return c.json(
          {
            attempt: outcome.attemptId,
            result: outcome.result,
            ...(outcome.code === undefined ? {} : { code: outcome.code }),
          } satisfies InstallationMailTestResponse,
          200,
        );
      } catch (error) {
        return failure(c, error);
      }
    },
  );

  return routes;
}
