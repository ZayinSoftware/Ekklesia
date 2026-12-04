import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { APIError } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import type {
  PasswordBreachCheckDegradedCause,
  PasswordBreachChecker,
} from "../password-breach/index.js";
import { TRUSTED_CLIENT_ADDRESS_HEADER } from "./client-address.js";
import {
  evaluateNewPassword,
  type PasswordAccountContext,
  type PasswordEvaluation,
  type PasswordInstallationContext,
  type PasswordRefusalReason,
} from "./password-policy.js";

/**
 * Where the password policy is enforced (ADR 0101 §2): Better Auth's documented
 * `emailAndPassword.password.hash` option, on every Better Auth instance Core builds.
 *
 * Every endpoint that sets a password calls the instance's `password.hash` with the new password
 * before it writes anything, so a password refused here is never stored, a reset token stays
 * unspent, and no session is revoked. The seam classifies each call by the endpoint that made it:
 *
 * - **evaluated:** `/sign-up/email` (every in-process creation, and development sign-up),
 *   `/reset-password`, and `/change-password`, with the Account context of §2a;
 * - **passed through:** `/sign-in/email`, which hashes only to equalize timing and stores nothing;
 * - **refused:** any other path, or a call with no endpoint at all, with the generic
 *   `PASSWORD_CHECK_FAILED`. Nothing is ever hashed unchecked.
 *
 * The stored format and `verify` stay Better Auth's own, so every existing hash still verifies.
 *
 * The endpoint context is Better Auth's own (`@better-auth/core/context`), the same one its Have I
 * Been Pwned plugin reads. It lives in a process-wide store Better Auth keys by a global symbol, so
 * there is exactly one, however the package is loaded.
 */

/** The endpoints that set a password (ADR 0101 §2), evaluated. */
export const PASSWORD_SETTING_PATHS = Object.freeze([
  "/sign-up/email",
  "/reset-password",
  "/change-password",
] as const);
export type PasswordSettingPath = (typeof PASSWORD_SETTING_PATHS)[number];

/** The endpoints that hash only to equalize timing, passed through unevaluated. */
export const TIMING_ONLY_HASH_PATHS = Object.freeze(["/sign-in/email"] as const);

/**
 * Better Auth's own bounds become outer guards (ADR 0101 §3), in UTF-16 code units of the raw
 * input. The floor is defense in depth: if the seam were ever missing, Better Auth alone would still
 * require 15. The maximum admits every existing password at sign-in (at most 128 code units under the
 * old rule). The policy itself decides in code points.
 */
export const BETTER_AUTH_OUTER_MIN_PASSWORD_LENGTH = 15;
export const BETTER_AUTH_OUTER_MAX_PASSWORD_LENGTH = 512;

/** ADR 0101 §2a and §8: not a refusal, a `503` that fails closed. */
export const PASSWORD_CHECK_FAILED_MESSAGE = "The password couldn't be checked. Try again.";

function passwordCheckFailed(): APIError {
  return new APIError("SERVICE_UNAVAILABLE", {
    code: "PASSWORD_CHECK_FAILED",
    message: PASSWORD_CHECK_FAILED_MESSAGE,
  });
}

/**
 * One refusal, for the process's boundary recorder (ADR 0101 §7). It names an outcome class and
 * who it concerned, never the password, a hash, or anything derived from it.
 */
export interface PasswordRefusalEvent {
  readonly reason: PasswordRefusalReason;
  readonly path: PasswordSettingPath;
  /** The Account the password was for, when the path names one (reset, change). */
  readonly subjectAccountId?: string;
  /** Who asked: anonymous for a reset or a sign-up, the session's Account for a change. */
  readonly actor:
    | { readonly kind: "anonymous" }
    | { readonly kind: "account"; readonly id: string; readonly sessionId?: string };
  /** As the transport saw it: the trusted client address (ADR 0017) and the user agent. */
  readonly client?: { readonly address?: string; readonly userAgent?: string };
  readonly correlationId?: string;
}

/**
 * An accepted password whose breach check degraded (ADR 0101 §7's `auth.password.check.degraded`),
 * reported once per evaluation, including a degraded outcome reused from a handoff. Never a prefix,
 * a URL, or anything derived from the password: only the cause class.
 */
export interface PasswordCheckDegradedEvent extends Omit<PasswordRefusalEvent, "reason"> {
  readonly cause: PasswordBreachCheckDegradedCause;
}

/** The request-scoped values the runtime knows and the endpoint context does not. */
export interface PasswordEnforcementRequestContext {
  readonly correlationId?: string;
}

export interface PasswordEnforcementOptions {
  /**
   * The installation's context (ADR 0101 §10): present or not configured. Either the value, when the
   * caller knows it for the instance's lifetime, or a reader the seam calls for each password, when
   * it can change at run time, as the church's name can (ADR 0102 §9). A reader that throws fails
   * the check closed (`PASSWORD_CHECK_FAILED`): nothing is hashed unchecked.
   */
  readonly installation: PasswordInstallationContext | (() => Promise<PasswordInstallationContext>);
  /**
   * The hook to the process's boundary recorder (ADR 0101 §7). The API supplies it. The host
   * commands have none: they print their refusals. Never throws into the request: a failing hook is
   * ignored, as a boundary record is best effort.
   */
  readonly reportRefusal?: (event: PasswordRefusalEvent) => void;
  /** The same hook's sibling for a degraded breach check (ADR 0101 §7). Best effort, like it. */
  readonly reportDegraded?: (event: PasswordCheckDegradedEvent) => void;
  /**
   * The breach checker, when the operator turned the check on (ADR 0101 §6). The seam asks it only
   * when no handoff in the current async context already holds this candidate's outcome.
   */
  readonly breachChecker?: PasswordBreachChecker;
  /** Reads the current request's own context (its correlation id), when the caller has one. */
  readonly requestContext?: () => PasswordEnforcementRequestContext | undefined;
  /** For tests only: how the seam reads the endpoint context. Defaults to Better Auth's own. */
  readonly endpointContext?: () => unknown;
  /**
   * For tests only: where the common-password list is read from (ADR 0101 §4). Always held to the
   * pinned digest, so no location can weaken the policy. Defaults to the bundled list.
   */
  readonly passwordListLocation?: URL;
}

/** The slice of Better Auth's endpoint context the seam reads (pinned 1.7.19). */
interface EndpointContextView {
  readonly path?: unknown;
  readonly body?: unknown;
  readonly query?: unknown;
  readonly request?: { readonly headers?: Headers } | undefined;
  readonly context?: {
    readonly session?: {
      readonly user?: { readonly id?: unknown };
      readonly session?: { readonly id?: unknown };
    } | null;
    readonly internalAdapter?: {
      findVerificationValue(identifier: string): Promise<{ readonly value?: unknown } | null>;
      findUserById(id: string): Promise<{
        readonly id?: unknown;
        readonly email?: unknown;
        readonly name?: unknown;
      } | null>;
    };
  };
}

interface ResolvedAccount {
  readonly account: PasswordAccountContext;
  readonly accountId?: string;
  readonly actor: PasswordRefusalEvent["actor"];
}

function stringField(source: unknown, key: string): string | undefined {
  if (typeof source !== "object" || source === null) {
    return undefined;
  }
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** The Account row a resolution ends at, read through Better Auth's own adapter. */
async function accountRow(
  context: EndpointContextView,
  accountId: string,
): Promise<PasswordAccountContext> {
  const adapter = context.context?.internalAdapter;
  if (adapter === undefined) {
    throw passwordCheckFailed();
  }
  const user = await adapter.findUserById(accountId);
  const email = stringField(user, "email");
  const name = stringField(user, "name");
  if (user === null || stringField(user, "id") !== accountId || email === undefined) {
    throw passwordCheckFailed();
  }
  // An empty or absent display name is the Account's real state: it adds no words (ADR 0101 §2a).
  return { email, name: name ?? "" };
}

/**
 * ADR 0101 §2a: the Account context, from the source that is authoritative for the path. Any failure
 * throws `PASSWORD_CHECK_FAILED`: the predictable rule is never skipped or run with partial context.
 */
async function resolveAccount(
  context: EndpointContextView,
  path: PasswordSettingPath,
): Promise<ResolvedAccount> {
  try {
    if (path === "/sign-up/email") {
      // The Account being created: exactly what Better Auth will store, the email lower-cased.
      const email = stringField(context.body, "email");
      const name = stringField(context.body, "name");
      if (email === undefined || name === undefined) {
        throw passwordCheckFailed();
      }
      return { account: { email: email.toLowerCase(), name }, actor: { kind: "anonymous" } };
    }
    if (path === "/reset-password") {
      // The Account the reset token names: Better Auth's own two lookups, repeated in the same
      // request through the same adapter. The token is taken as Better Auth takes it.
      const token = stringField(context.body, "token") || stringField(context.query, "token");
      const adapter = context.context?.internalAdapter;
      if (token === undefined || token.length === 0 || adapter === undefined) {
        throw passwordCheckFailed();
      }
      const verification = await adapter.findVerificationValue(`reset-password:${token}`);
      const accountId = stringField(verification, "value");
      if (accountId === undefined) {
        throw passwordCheckFailed();
      }
      return {
        account: await accountRow(context, accountId),
        accountId,
        actor: { kind: "anonymous" },
      };
    }
    // `/change-password`: the session's Account, re-read from its row by id, never a cached copy.
    const accountId = stringField(context.context?.session?.user, "id");
    if (accountId === undefined) {
      throw passwordCheckFailed();
    }
    const sessionId = stringField(context.context?.session?.session, "id");
    return {
      account: await accountRow(context, accountId),
      accountId,
      actor:
        sessionId === undefined
          ? { kind: "account", id: accountId }
          : { kind: "account", id: accountId, sessionId },
    };
  } catch (error) {
    if (error instanceof APIError) {
      throw error;
    }
    // A raw adapter or driver failure: reduced to the generic failure, never surfaced.
    throw passwordCheckFailed();
  }
}

function isSettingPath(path: string): path is PasswordSettingPath {
  return (PASSWORD_SETTING_PATHS as readonly string[]).includes(path);
}

function isTimingOnlyPath(path: string): boolean {
  return (TIMING_ONLY_HASH_PATHS as readonly string[]).includes(path);
}

/**
 * The `emailAndPassword` options every Core Better Auth instance takes from here (ADR 0101 §2's
 * options builder): the outer bounds and the seam. An instance built without them fails a test.
 */
export function passwordPolicyEmailAndPasswordOptions(options: PasswordEnforcementOptions): {
  readonly minPasswordLength: number;
  readonly maxPasswordLength: number;
  readonly password: { readonly hash: (password: string) => Promise<string> };
} {
  const readEndpointContext = options.endpointContext ?? tryGetCurrentAuthEndpointContext;
  return Object.freeze({
    maxPasswordLength: BETTER_AUTH_OUTER_MAX_PASSWORD_LENGTH,
    minPasswordLength: BETTER_AUTH_OUTER_MIN_PASSWORD_LENGTH,
    password: Object.freeze({
      hash: async (password: string): Promise<string> => {
        const context = readEndpointContext() as EndpointContextView | undefined;
        const path = typeof context?.path === "string" ? context.path : undefined;
        if (path !== undefined && isTimingOnlyPath(path)) {
          return hashPassword(password);
        }
        if (context === undefined || path === undefined || !isSettingPath(path)) {
          throw passwordCheckFailed();
        }
        const resolved = await resolveAccount(context, path);
        let evaluation: PasswordEvaluation;
        try {
          const installation =
            typeof options.installation === "function"
              ? await options.installation()
              : options.installation;
          evaluation = await evaluateNewPassword(
            password,
            { account: resolved.account, installation },
            {
              useHandoff: true,
              ...(options.breachChecker === undefined
                ? {}
                : { breachChecker: options.breachChecker }),
              ...(options.passwordListLocation === undefined
                ? {}
                : { passwordListLocation: options.passwordListLocation }),
            },
          );
        } catch {
          // A missing or damaged common-password list (ADR 0101 §4), an installation context that
          // could not be read (§10), or anything else unexpected: nothing is hashed unchecked, and
          // the response says only that the check failed.
          throw passwordCheckFailed();
        }
        if (evaluation.accepted && evaluation.breachCheckDegraded !== undefined) {
          report(options, context, path, resolved, { degraded: evaluation.breachCheckDegraded });
        }
        if (!evaluation.accepted) {
          report(options, context, path, resolved, { refused: evaluation.reason });
          throw new APIError("BAD_REQUEST", {
            code: evaluation.code,
            message: evaluation.message,
          });
        }
        return hashPassword(password);
      },
    }),
  });
}

function report(
  options: PasswordEnforcementOptions,
  context: EndpointContextView,
  path: PasswordSettingPath,
  resolved: ResolvedAccount,
  outcome:
    | { readonly refused: PasswordRefusalReason }
    | { readonly degraded: PasswordBreachCheckDegradedCause },
): void {
  const hook =
    "refused" in outcome
      ? options.reportRefusal === undefined
        ? undefined
        : (event: Omit<PasswordRefusalEvent, "reason">) =>
            options.reportRefusal?.(Object.freeze({ ...event, reason: outcome.refused }))
      : options.reportDegraded === undefined
        ? undefined
        : (event: Omit<PasswordRefusalEvent, "reason">) =>
            options.reportDegraded?.(Object.freeze({ ...event, cause: outcome.degraded }));
  if (hook === undefined) {
    return;
  }
  try {
    const headers = context.request?.headers;
    const address = headers?.get(TRUSTED_CLIENT_ADDRESS_HEADER) ?? undefined;
    const userAgent = headers?.get("user-agent") ?? undefined;
    const correlationId = options.requestContext?.()?.correlationId;
    hook(
      Object.freeze({
        actor: resolved.actor,
        path,
        ...(resolved.accountId === undefined ? {} : { subjectAccountId: resolved.accountId }),
        ...(address === undefined && userAgent === undefined
          ? {}
          : {
              client: {
                ...(address === undefined ? {} : { address }),
                ...(userAgent === undefined ? {} : { userAgent }),
              },
            }),
        ...(correlationId === undefined ? {} : { correlationId }),
      }),
    );
  } catch {
    // A boundary record is best effort (ADR 0080 §5): it never changes the response.
  }
}

/**
 * The installation's domains (ADR 0101 §10), from origins the caller has already validated: present
 * with their host names, or not configured when there are none.
 */
export function passwordInstallationDomains(
  origins: readonly string[],
): PasswordInstallationContext["domains"] {
  const hostnames = [...new Set(origins.map((origin) => new URL(origin).hostname))];
  return hostnames.length === 0
    ? { state: "not-configured" }
    : { state: "present", value: Object.freeze(hostnames) };
}
