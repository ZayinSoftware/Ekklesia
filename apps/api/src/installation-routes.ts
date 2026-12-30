import { createHash } from "node:crypto";
import {
  type InstallationLogoReference,
  type InstallationPresentation,
  type InstallationSidebar,
  type InstallationStore,
  isInstallationLogoDigest,
} from "@ekklesia/core/installation";
import { type Context, Hono } from "hono";
import { etagMatches } from "./conditional-request.js";

/**
 * The church's name and branding as every screen shows them (ADR 0102 §9, ADR 0046): three public
 * routes, read at run time, so a change in Settings appears without a restart and the Dashboard
 * page's own bytes and `ETag` never change with it.
 *
 * - `GET /api/v1/installation/presentation` answers before sign-in, because the sign-in and
 *   recovery pages and the display's pairing screen show the name. It carries the name or `null`,
 *   the sidebar's choice, and the logo's URL by its digest, never anything else: no revision, no
 *   time, no account. Its strong `ETag` is computed from the exact bytes it sends, so a browser
 *   revalidates it with `If-None-Match` and an unchanged presentation costs a `304`.
 * - `GET /api/v1/installation/logo/<digest>` serves the current logo only. Its bytes are checked
 *   again before they are served (the store's `readLogo`), and the response can't run anything:
 *   `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `nosniff`,
 *   so an SVG opened directly is a sandboxed document that loads nothing and runs nothing. A URL
 *   names its bytes, so it is cached as `immutable`. A digest that isn't the current logo's, an old
 *   one included, is the platform's ordinary `404`.
 * - `GET /api/v1/installation/time-zone` gives the church's time zone (ADR 0142), or `null` while none
 *   is set, for the hosts that mount module UI: the Dashboard, and a display, which has no signed-in
 *   person. It is apart from the presentation, which an older page still open in a browser parses
 *   strictly. It says less about the church than its name does.
 *
 * No route here reads a cookie or a session, so none varies by one. A read failure is a
 * sanitized `503` that is never cached.
 */

export const INSTALLATION_PRESENTATION_PATH = "/api/v1/installation/presentation";
export const INSTALLATION_TIME_ZONE_PATH = "/api/v1/installation/time-zone";
export const INSTALLATION_LOGO_PATH_PREFIX = "/api/v1/installation/logo/";

/** The logo's own address: root-relative, resolved by the shell against the API's origin, like a
 * module UI's server-produced URL. */
export function installationLogoUrl(digest: string): string {
  return `${INSTALLATION_LOGO_PATH_PREFIX}${digest}`;
}

/** The presentation's answer. `logo.url` is root-relative. */
export interface InstallationPresentationResponse {
  readonly name: string | null;
  readonly sidebar: InstallationSidebar;
  readonly logo: { readonly url: string; readonly mediaType: string } | null;
}

/** The church's time zone: an IANA name, or `null` while none is set (ADR 0142). */
export interface InstallationTimeZoneResponse {
  readonly timeZone: string | null;
}

/** ADR 0102 §9's delivery policy for the logo: nothing in it may load or run. */
export const INSTALLATION_LOGO_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/** A logo's URL names its bytes, so they never change at that URL. */
export const INSTALLATION_LOGO_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** Revalidated on every use: the presentation changes when the owner saves a setting. */
export const INSTALLATION_PRESENTATION_CACHE_CONTROL = "no-cache";

export interface CreateInstallationRoutesOptions {
  readonly store: Pick<InstallationStore, "readLogo" | "readPresentation" | "readTimeZone">;
}

/** The logo as a response names it. */
export function installationLogoView(
  logo: InstallationLogoReference | null,
): InstallationPresentationResponse["logo"] {
  return logo === null
    ? null
    : { mediaType: logo.mediaType, url: installationLogoUrl(logo.digest) };
}

/** The presentation's exact response body. Its key order is fixed here, so equal presentations are
 * equal bytes and have equal `ETag`s. */
export function presentationBody(presentation: InstallationPresentation): string {
  return JSON.stringify({
    logo: installationLogoView(presentation.logo),
    name: presentation.name,
    sidebar: presentation.sidebar,
  } satisfies InstallationPresentationResponse);
}

function presentationEtag(body: string): string {
  return `"${createHash("sha256").update(body).digest("base64url")}"`;
}

function readFailed(c: Context): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ code: "INSTALLATION_READ_FAILED" }, 503);
}

function notFound(c: Context): Response {
  c.header("Cache-Control", "no-store");
  return c.json({ code: "NOT_FOUND" }, 404);
}

export function createInstallationRoutes(options: CreateInstallationRoutesOptions): Hono {
  const routes = new Hono();
  const store = options.store;

  routes.get(INSTALLATION_PRESENTATION_PATH, async (c) => {
    let presentation: InstallationPresentation;
    try {
      presentation = await store.readPresentation();
    } catch {
      return readFailed(c);
    }
    const body = presentationBody(presentation);
    const etag = presentationEtag(body);
    const headers = {
      "Cache-Control": INSTALLATION_PRESENTATION_CACHE_CONTROL,
      ETag: etag,
    };
    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304, headers);
    }
    return c.body(body, 200, { ...headers, "Content-Type": "application/json; charset=UTF-8" });
  });

  routes.get(INSTALLATION_TIME_ZONE_PATH, async (c) => {
    try {
      const { timeZone } = await store.readTimeZone();
      c.header("Cache-Control", "no-store");
      return c.json({ timeZone } satisfies InstallationTimeZoneResponse, 200);
    } catch {
      return readFailed(c);
    }
  });

  routes.get(`${INSTALLATION_LOGO_PATH_PREFIX}:digest`, async (c) => {
    const digest = c.req.param("digest");
    if (!isInstallationLogoDigest(digest)) {
      return notFound(c);
    }
    let logo: Awaited<ReturnType<InstallationStore["readLogo"]>>;
    try {
      logo = await store.readLogo(digest);
    } catch {
      return readFailed(c);
    }
    if (logo === undefined) {
      return notFound(c);
    }
    // On every answer, a `304` included, so a revalidated cache entry never keeps an older set.
    const headers = {
      "Cache-Control": INSTALLATION_LOGO_CACHE_CONTROL,
      "Content-Security-Policy": INSTALLATION_LOGO_CONTENT_SECURITY_POLICY,
      ETag: `"${logo.digest}"`,
      "X-Content-Type-Options": "nosniff",
    };
    if (etagMatches(c.req.header("if-none-match"), headers.ETag)) {
      return c.body(null, 304, headers);
    }
    return c.body(new Uint8Array(logo.bytes), 200, { ...headers, "Content-Type": logo.mediaType });
  });

  return routes;
}
