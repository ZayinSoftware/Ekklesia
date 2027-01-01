import type { EkklesiaUserId } from "@ekklesia/contracts";
import { CORE_MODULES_UI_READ } from "@ekklesia/core/authorization";
import type { PlatformUpdate, PlatformUpdateRequests } from "@ekklesia/core/platform-update";
import { Hono } from "hono";
import {
  type AuthorizationMiddlewareOptions,
  getAuthorizedPrincipal,
  requirePermission,
} from "./authorization-middleware.js";
import type { DashboardHostAssets } from "./dashboard-host-assets.js";
import type { PeopleAtWork } from "./people-at-work.js";

/**
 * What everyone who has the Dashboard open is told about the server (ADR 0152 §10): that it goes away soon, for
 * about how long, and which build of the Dashboard it serves, so that a page that is still open after an update can
 * say that there is a newer one.
 *
 * An open Dashboard asks about twice a minute, whether or not anyone sits in front of it: that is no activity of a
 * person's, and nothing may count it as one but who is told of an update. For everyone signed in, and nothing but these: never which version, who
 * planned the update, or that one is planned at all before the notice's time has come. That is System's, for an owner.
 */

export const SERVER_NOTICE_PATH = "/api/v1/server-notice";

/** How long before a planned update people are told. "Now" is planned two minutes ahead, by the server. */
export const SERVER_NOTICE_AHEAD_MS = 15 * 60_000;

export interface ServerNoticeResponse {
  readonly away: {
    /** In so many seconds, so that it doesn't matter how a browser's clock is set. 0: now. */
    readonly inSeconds: number;
    /** For about how many seconds, when the server can tell. */
    readonly seconds: number | null;
  } | null;
  /** Changes with the Dashboard's own files, and says nothing else about them. */
  readonly dashboard: string;
}

export interface CreateServerNoticeRoutesOptions extends AuthorizationMiddlewareOptions {
  readonly assets: DashboardHostAssets;
  readonly now?: () => Date;
  readonly people: PeopleAtWork;
  /** Where this server can be updated from the Dashboard. */
  readonly requests?: Pick<PlatformUpdateRequests, "state">;
}

/** When the Dashboard goes away for an update, once people have to know. */
function goesAway(state: PlatformUpdate | undefined, now: Date): ServerNoticeResponse["away"] {
  if (state === undefined) {
    return null;
  }
  const { offer, plan, running } = state;
  // It has begun, and this API is about to stop: after the first step, no API answers until the update has ended.
  const inMs =
    running !== null
      ? running.step === "backing-up"
        ? 0
        : undefined
      : plan === null
        ? undefined
        : Math.max(0, Date.parse(plan.at) - now.getTime());
  return inMs === undefined || inMs > SERVER_NOTICE_AHEAD_MS
    ? null
    : { inSeconds: Math.round(inMs / 1_000), seconds: offer?.seconds ?? null };
}

export function createServerNoticeRoutes(options: CreateServerNoticeRoutesOptions): Hono {
  const routes = new Hono();
  const now = options.now ?? (() => new Date());
  const { appearanceScriptEtag, htmlEtag, scriptEtag } = options.assets;
  const dashboard = [htmlEtag, appearanceScriptEtag, scriptEtag]
    .map((etag) => etag.replaceAll('"', ""))
    .join(".");
  routes.get(SERVER_NOTICE_PATH, requirePermission(options, CORE_MODULES_UI_READ), async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Origin, Cookie");
    const principal = getAuthorizedPrincipal(c) as { readonly userId?: EkklesiaUserId };
    if (principal.userId !== undefined) {
      options.people.seen(principal.userId);
    }
    try {
      const away = goesAway(await options.requests?.state(), now());
      return c.json({ away, dashboard } satisfies ServerNoticeResponse, 200);
    } catch {
      return c.json({ code: "SERVER_NOTICE_READ_FAILED" }, 503);
    }
  });
  return routes;
}
