import type { SecurityAuditBoundaryRecorder, SecurityAuditRecordInput } from "@ekklesia/core/audit";
import {
  type IdentityAuditLookups,
  type PasswordCheckDegradedEvent,
  type PasswordRefusalEvent,
  TRUSTED_CLIENT_ADDRESS_HEADER,
} from "@ekklesia/core/identity";

/**
 * The API's boundary records for Better Auth (ADR 0080 §1 and §5): the outcomes that commit nothing,
 * so no capture trigger can see them. A failed sign-in, a sign-out, a revoke of sessions, and a
 * refused reset or verification token. Everything Better Auth **writes** (a session, a password, a verified flag, a
 * reset request) is recorded by the capture triggers in the writing transaction instead, so nothing
 * here duplicates them.
 *
 * Nothing is recorded from the request or response beyond what the action's schema declares. The
 * sign-in address is read from a copy of the request body only to find the Account it belongs to,
 * after the response, and is then dropped: before encryption is activated, a failed sign-in for an
 * address with no Account is recorded **without any form of the address** (ADR 0083 §2). No
 * password, token, cookie, body, or header value is ever passed to the recorder.
 *
 * Better Auth itself is not changed: this reads its HTTP exchange from outside, using only its
 * documented status codes and error codes (pinned 1.7.19).
 */

const AUTH_PREFIX = "/api/auth";

type FailedSignInReason =
  | "invalid-credentials"
  | "email-unverified"
  | "rate-limited"
  | "account-inactive";

/** Better Auth's revoke endpoints, by which sessions each ends (ADR 0080 §3, `auth.sessions.revoke`). */
const REVOKE_PATHS: Readonly<Record<string, "one" | "all" | "others">> = Object.freeze({
  "/revoke-other-sessions": "others",
  "/revoke-session": "one",
  "/revoke-sessions": "all",
});

/** Exchanges whose record needs the caller's session read before Better Auth ends it. */
const SESSION_ENDING_PATHS: ReadonlySet<string> = new Set([
  "/sign-out",
  ...Object.keys(REVOKE_PATHS),
]);

/** What must be read before Better Auth consumes the request. */
export interface PreparedAuthAudit {
  readonly path: string;
  readonly method: string;
  readonly signInEmail?: string;
  readonly session?: { readonly accountId: string; readonly sessionId: string };
}

function authPath(request: Request): string | undefined {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    return undefined;
  }
  if (!pathname.startsWith(`${AUTH_PREFIX}/`)) {
    return undefined;
  }
  return pathname.slice(AUTH_PREFIX.length).replace(/\/+$/u, "") || "/";
}

/**
 * Reads, before delegation, the two things a record needs that Better Auth will have consumed or
 * ended afterwards: the address a sign-in names (from a copy of the bounded body) and, for a
 * sign-out, the session it ends. Never throws; anything it cannot read is simply absent.
 */
export async function prepareAuthAudit(
  request: Request,
  lookups: IdentityAuditLookups | undefined,
): Promise<PreparedAuthAudit | undefined> {
  const path = authPath(request);
  if (path === undefined) {
    return undefined;
  }
  const method = request.method;
  if (method === "POST" && path === "/sign-in/email") {
    try {
      const body = (await request.clone().json()) as unknown;
      const email =
        typeof body === "object" && body !== null && "email" in body
          ? (body as { email?: unknown }).email
          : undefined;
      return typeof email === "string" && email.length <= 320
        ? { method, path, signInEmail: email }
        : { method, path };
    } catch {
      return { method, path };
    }
  }
  if (method === "POST" && SESSION_ENDING_PATHS.has(path) && lookups !== undefined) {
    const session = await lookups.sessionOf(request.headers).catch(() => undefined);
    return session === undefined ? { method, path } : { method, path, session };
  }
  return { method, path };
}

async function errorCodeOf(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.clone().json()) as unknown;
    const code =
      typeof body === "object" && body !== null && "code" in body
        ? (body as { code?: unknown }).code
        : undefined;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

function redirectErrorOf(response: Response): string | undefined {
  if (response.status < 300 || response.status > 399) {
    return undefined;
  }
  const location = response.headers.get("location");
  if (location === null) {
    return undefined;
  }
  try {
    return new URL(location, "http://ekklesia.invalid").searchParams.get("error") ?? undefined;
  } catch {
    return undefined;
  }
}

async function failedSignInReason(response: Response): Promise<FailedSignInReason | undefined> {
  if (response.status === 401) {
    return "invalid-credentials";
  }
  if (response.status === 429) {
    return "rate-limited";
  }
  if (response.status === 403) {
    const code = await errorCodeOf(response);
    if (code === "EMAIL_NOT_VERIFIED") {
      return "email-unverified";
    }
    // A deactivated Account's correct password (ADR 0088 §4): ADR 0080 §3's `account-inactive`.
    if (code === "ACCOUNT_DEACTIVATED") {
      return "account-inactive";
    }
  }
  return undefined;
}

/** `invalid` or `expired` for a refused token, from Better Auth's error code; undefined otherwise. */
function tokenRefusal(code: string | undefined): "invalid" | "expired" | undefined {
  if (code === "INVALID_TOKEN") {
    return "invalid";
  }
  if (code === "TOKEN_EXPIRED") {
    return "expired";
  }
  return undefined;
}

async function refusedToken(
  prepared: PreparedAuthAudit,
  response: Response,
): Promise<
  { purpose: "password-reset" | "email-verification"; reason: "invalid" | "expired" } | undefined
> {
  const { method, path } = prepared;
  if (method === "GET" && path.startsWith("/reset-password/")) {
    const reason = tokenRefusal(redirectErrorOf(response));
    return reason === undefined ? undefined : { purpose: "password-reset", reason };
  }
  if (method === "POST" && path === "/reset-password" && response.status === 400) {
    const reason = tokenRefusal(await errorCodeOf(response));
    return reason === undefined ? undefined : { purpose: "password-reset", reason };
  }
  if (method === "GET" && path === "/verify-email") {
    const reason = tokenRefusal(
      response.status === 401 ? await errorCodeOf(response) : redirectErrorOf(response),
    );
    return reason === undefined ? undefined : { purpose: "email-verification", reason };
  }
  return undefined;
}

/**
 * Hands the exchange's boundary record, if it has one, to the recorder, which writes it after the
 * response. Reads only the status, the `Location` header, and the small JSON error body Better Auth
 * returns for a refusal (from a copy). Never throws.
 */
export async function recordAuthOutcome(
  recorder: SecurityAuditBoundaryRecorder,
  lookups: IdentityAuditLookups | undefined,
  prepared: PreparedAuthAudit,
  request: Request,
  response: Response,
  correlationId: string | undefined,
): Promise<void> {
  try {
    const common: Pick<SecurityAuditRecordInput, "client" | "correlationId"> = {
      client: {
        address: request.headers.get(TRUSTED_CLIENT_ADDRESS_HEADER) ?? undefined,
        userAgent: request.headers.get("user-agent") ?? undefined,
      },
      ...(correlationId === undefined ? {} : { correlationId }),
    };

    if (prepared.method === "POST" && prepared.path === "/sign-in/email") {
      const reason = await failedSignInReason(response);
      if (reason === undefined) {
        return;
      }
      const email = prepared.signInEmail;
      recorder.record({
        input: {
          ...common,
          action: "auth.signin.failed",
          actor: { kind: "anonymous" },
          outcome: "failed",
          reasonCode: reason,
        },
        // Off the response path, and only when the flood bounds admit the record. An address with
        // an Account names the Account; one without is recorded with no form of the address at
        // all (ADR 0083 §2: no keyed hash exists before encryption is activated).
        ...(email === undefined || lookups === undefined
          ? {}
          : {
              complete: async () => {
                const accountId = await lookups.accountIdForEmail(email);
                return accountId === undefined
                  ? {}
                  : { subjectAccountId: accountId, targetId: accountId };
              },
            }),
      });
      return;
    }

    if (prepared.method === "POST" && prepared.path === "/sign-out") {
      const session = prepared.session;
      if (session === undefined || !response.ok) {
        return;
      }
      recorder.record({
        input: {
          ...common,
          action: "auth.signout",
          actor: { kind: "account", id: session.accountId },
          actorSessionId: session.sessionId,
          subjectAccountId: session.accountId,
          targetId: session.accountId,
        },
      });
      return;
    }

    const which = prepared.method === "POST" ? REVOKE_PATHS[prepared.path] : undefined;
    if (which !== undefined) {
      const session = prepared.session;
      if (session === undefined || !response.ok) {
        return;
      }
      recorder.record({
        input: {
          ...common,
          action: "auth.sessions.revoke",
          actor: { kind: "account", id: session.accountId },
          actorSessionId: session.sessionId,
          metadata: { which },
          subjectAccountId: session.accountId,
          targetId: session.accountId,
        },
      });
      return;
    }

    const refusal = await refusedToken(prepared, response);
    if (refusal !== undefined) {
      recorder.record({
        input: {
          ...common,
          action: "auth.token.refused",
          actor: { kind: "anonymous" },
          outcome: "refused",
          reasonCode: refusal.reason,
          metadata: { purpose: refusal.purpose },
        },
      });
    }
  } catch {
    // A record is best effort (ADR 0080 §5); it never changes the response.
  }
}

/**
 * ADR 0101 §7: one password-policy refusal, as the boundary record `auth.password.refused`. The seam
 * reports it once per attempt through the identity runtime's hook; it is never derived from the
 * response, so it is never recorded twice. Only the reason class, never the password or anything
 * derived from it. The writer requires a reason code on a refused record, so it repeats the class.
 */
/** Who and what a password-policy record is about: the same for a refusal and a degraded check. */
function passwordPolicyParticipants(
  event: Omit<PasswordRefusalEvent, "reason">,
): Omit<SecurityAuditRecordInput, "action"> {
  const subject =
    event.subjectAccountId === undefined
      ? {}
      : { subjectAccountId: event.subjectAccountId, targetId: event.subjectAccountId };
  const actor =
    event.actor.kind === "account"
      ? {
          actor: { kind: "account" as const, id: event.actor.id },
          ...(event.actor.sessionId === undefined ? {} : { actorSessionId: event.actor.sessionId }),
        }
      : { actor: { kind: "anonymous" as const } };
  return {
    ...actor,
    ...subject,
    ...(event.client === undefined ? {} : { client: event.client }),
    ...(event.correlationId === undefined ? {} : { correlationId: event.correlationId }),
  };
}

export function passwordRefusalRecord(event: PasswordRefusalEvent): SecurityAuditRecordInput {
  return {
    ...passwordPolicyParticipants(event),
    action: "auth.password.refused",
    metadata: { reason: event.reason },
    outcome: "refused",
    reasonCode: event.reason,
  };
}

/**
 * `auth.password.check.degraded` (ADR 0101 §7): an accepted password whose breach check degraded,
 * judged by the local checks alone. `failed`, with the cause class as its reason: the check failed,
 * not the password. Never a prefix, a URL, or anything derived from the password.
 */
export function passwordCheckDegradedRecord(
  event: PasswordCheckDegradedEvent,
): SecurityAuditRecordInput {
  return {
    ...passwordPolicyParticipants(event),
    action: "auth.password.check.degraded",
    metadata: { cause: event.cause },
    outcome: "failed",
    reasonCode: event.cause,
  };
}
