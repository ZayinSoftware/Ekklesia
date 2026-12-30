import type { EkklesiaUserId } from "@ekklesia/contracts";
import { type SecurityAuditRecordInput, securityAuditContextFields } from "@ekklesia/core/audit";
import type { AuthorizationPlatformOwnerPort } from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import type { SetupOpener } from "@ekklesia/core/setup";
import { type Context, Hono } from "hono";
import { getAuthorizedPrincipal, requireTrustedOrigin } from "./authorization-middleware.js";
import { CORE_MUTATION_MAX_BODY_BYTES, platformBodyLimit } from "./body-limits.js";
import { refuseCrossSite } from "./fetch-metadata.js";
import { requirePlatformOwner } from "./platform-owner-gate.js";
import { serviceAuditContext } from "./request-audit-context.js";

/**
 * Opening the guided setup from the Dashboard (ADR 0135 §8), where an owner moves the installation,
 * makes a new recovery kit, or sets up its backups.
 *
 * The API can do none of that. It leaves this server one fixed request, and gets back the setup's
 * address with a new pairing code, which only the owner who asked is shown.
 *
 * - Both routes are the platform owner's alone, behind the cross-site refusal, and asking also needs a
 *   trusted `Origin` and **the owner's password again**: a session that was left open is not enough.
 *   After five wrong ones that Account waits 15 minutes.
 * - The request is recorded in the security audit before it is made. One that can't be recorded isn't.
 * - One request is open at a time. A newer one ends it, as the server's new code ends the earlier.
 */

export const INSTALLATION_SETUP_PATH = "/api/v1/installation/setup";

export const SETUP_PASSWORD_LIMIT = Object.freeze({ count: 5, windowMs: 15 * 60 * 1000 });

export interface InstallationSetupOptions {
  readonly opener: SetupOpener;
  readonly isPasswordOf: (accountId: EkklesiaUserId, password: string) => Promise<boolean>;
  /** Appends to the security audit. */
  readonly record: (record: SecurityAuditRecordInput) => Promise<unknown>;
  /** Tests only. */
  readonly now?: () => number;
}

export interface CreateInstallationSetupRoutesOptions {
  readonly setup: InstallationSetupOptions;
  readonly runtime: EkklesiaIdentityRuntime;
  readonly platformOwners: AuthorizationPlatformOwnerPort;
  readonly trustedOrigins: ReadonlySet<string>;
}

export type InstallationSetupResponse =
  | { readonly state: "waiting" }
  | { readonly state: "failed" }
  /** `link` opens the setup at once; `code` is for whoever goes to the address by hand. */
  | { readonly state: "opened"; readonly link: string; readonly code: string };

/** The password from `{ "password": … }`, and nothing beside it. */
async function readPassword(c: Context): Promise<string | undefined> {
  const body: unknown = await c.req.json().catch(() => undefined);
  if (typeof body !== "object" || body === null || Object.keys(body).join() !== "password") {
    return undefined;
  }
  const { password } = body as { readonly password: unknown };
  return typeof password === "string" && password !== "" && password.length <= 1024
    ? password
    : undefined;
}

export function createInstallationSetupRoutes(options: CreateInstallationSetupRoutesOptions): Hono {
  const routes = new Hono();
  const { isPasswordOf, now = Date.now, opener, record } = options.setup;
  const requireOwner = requirePlatformOwner({
    platformOwners: options.platformOwners,
    runtime: options.runtime,
  });
  const tries = new Map<EkklesiaUserId, readonly number[]>();
  let open: { readonly accountId: EkklesiaUserId; readonly id: string } | undefined;
  // The owner gate admits only an authenticated Account.
  const accountOf = (c: Context): EkklesiaUserId =>
    (getAuthorizedPrincipal(c) as { readonly userId: EkklesiaUserId }).userId;

  routes.post(
    INSTALLATION_SETUP_PATH,
    refuseCrossSite,
    requireTrustedOrigin(options.trustedOrigins),
    platformBodyLimit(CORE_MUTATION_MAX_BODY_BYTES),
    requireOwner,
    async (c) => {
      c.header("Cache-Control", "no-store");
      const password = await readPassword(c);
      if (password === undefined) {
        return c.json({ code: "INVALID_REQUEST" }, 400);
      }
      if (!(await opener.listens())) {
        return c.json({ code: "SETUP_UNAVAILABLE" }, 409);
      }
      const accountId = accountOf(c);
      const entry = {
        action: "settings.setup.open",
        actor: { id: accountId, kind: "account" },
        ...securityAuditContextFields(await serviceAuditContext(c, options.runtime, accountId)),
      } as const;
      const refused = (reasonCode: string) =>
        record({ ...entry, outcome: "failed", reasonCode }).catch(() => undefined);

      const at = now();
      const recent = (tries.get(accountId) ?? []).filter(
        (tried) => tried > at - SETUP_PASSWORD_LIMIT.windowMs,
      );
      if (recent.length >= SETUP_PASSWORD_LIMIT.count) {
        await refused("too-many-tries");
        return c.json({ code: "TOO_MANY_TRIES" }, 429);
      }
      // Counted before it is checked, so that several at once are several.
      tries.set(accountId, [...recent, at]);
      try {
        if (!(await isPasswordOf(accountId, password))) {
          await refused("password");
          return c.json({ code: "PASSWORD_WRONG" }, 403);
        }
        tries.delete(accountId);
        await record(entry);
        open = { accountId, id: await opener.ask() };
        return c.json({ id: open.id }, 202);
      } catch {
        return c.json({ code: "SETUP_REQUEST_FAILED" }, 503);
      }
    },
  );

  routes.get(`${INSTALLATION_SETUP_PATH}/:id`, refuseCrossSite, requireOwner, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
    const id = c.req.param("id");
    if (open?.id !== id || open.accountId !== accountOf(c)) {
      return c.json({ code: "NOT_FOUND" }, 404);
    }
    const told = await opener.told(id);
    return c.json(
      (told.state === "opened"
        ? {
            code: told.setup.code,
            link: `${told.setup.address}/${told.setup.code}`,
            state: "opened",
          }
        : told) satisfies InstallationSetupResponse,
      200,
    );
  });

  return routes;
}
