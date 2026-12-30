import { type EkklesiaPrincipal, isAuthenticatedPrincipal } from "@ekklesia/contracts";
import type { AuthorizationPlatformOwnerPort } from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import type { Context, MiddlewareHandler, Next } from "hono";
import { setAuthorizedPrincipal } from "./authorization-middleware.js";

export interface PlatformOwnerGateOptions {
  readonly runtime: EkklesiaIdentityRuntime;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
}

export interface PlatformOwnerGateHooks {
  /**
   * Called, synchronously and before the `403`, when a signed-in Account that isn't an active platform
   * owner is refused: for a route whose refusals are worth reviewing to hand a boundary record to the
   * security audit (ADR 0080 §5). It must not wait or throw; a failure is ignored, and it never changes
   * the response.
   */
  readonly onDenied?: (c: Context, principal: EkklesiaPrincipal) => void;
}

/**
 * On a change that the Dashboard may send after its owner picked something else or left the page: the account it is
 * from. Between any look at who is signed in and the change itself, someone else can sign in in that browser, and the
 * session cookie is then theirs. Only here are both known at once, so the change is taken from that account or not at all.
 */
export const FROM_ACCOUNT_HEADER = "ekklesia-account";

function refuse(c: Context, status: 403 | 503, code: string): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ code }, status);
}

/**
 * The one middleware for a route only the installation's **platform owner** may use: the
 * installation's own settings (ADR 0102 §9, §10), which have no delegable permission yet.
 *
 * The principal is resolved through the injected identity runtime, exactly as `requirePermission`
 * resolves it, and ownership is asked of the authorization store's `isActivePlatformOwner`, the same
 * port the Settings hints and the Account directory use. Nothing in the request is trusted: what it says of whom it
 * is from ({@link FROM_ACCOUNT_HEADER}) can only have it refused, before ownership is asked or a denial recorded. An
 * anonymous or device principal, or an Account that isn't an active owner, gets `403`
 * `AUTHORIZATION_DENIED` and nothing else. A failure to resolve the principal or to ask is a sanitized
 * `503`, never folded into a refusal, so a caller is never told "not permitted" when the truth is
 * "could not be determined".
 *
 * On success the principal is stored for `getAuthorizedPrincipal`, as `requirePermission` stores it.
 */
export function requirePlatformOwner(
  options: PlatformOwnerGateOptions,
  hooks: PlatformOwnerGateHooks = {},
): MiddlewareHandler {
  return async (c: Context, next: Next) => {
    let principal: EkklesiaPrincipal;
    try {
      principal = await options.runtime.resolvePrincipal(c.req.raw.headers);
    } catch {
      return refuse(c, 503, "PRINCIPAL_RESOLUTION_FAILED");
    }
    if (!isAuthenticatedPrincipal(principal)) {
      return refuse(c, 403, "AUTHORIZATION_DENIED");
    }
    const from = c.req.header(FROM_ACCOUNT_HEADER);
    if (from !== undefined && from !== principal.userId) {
      return refuse(c, 403, "AUTHORIZATION_DENIED");
    }
    let owner: boolean;
    try {
      owner = await options.platformOwners.isActivePlatformOwner(principal.userId);
    } catch {
      return refuse(c, 503, "AUTHORIZATION_EVALUATION_FAILED");
    }
    if (!owner) {
      try {
        hooks.onDenied?.(c, principal);
      } catch {
        // A denial's record is best effort; it never changes the denial.
      }
      return refuse(c, 403, "AUTHORIZATION_DENIED");
    }
    setAuthorizedPrincipal(c, principal);
    await next();
    return;
  };
}
