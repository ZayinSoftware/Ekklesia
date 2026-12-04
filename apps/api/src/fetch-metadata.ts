import type { Context } from "hono";

/**
 * Refuses a request the browser itself marks cross-site (Fetch Metadata), before anything else, so it
 * is neither counted, authorized, read, nor recorded (ADR 0092 §2, ADR 0097 §2–§4).
 *
 * The session cookie is `SameSite=Lax`, so a top-level navigation from another site would carry it.
 * Same-origin and same-site (the split topology, ADR 0045) requests, and clients that send no fetch
 * metadata, are unaffected. `Origin` cannot be required of a `GET`: the same-origin Dashboard's GETs
 * send none. A `POST` also needs the trusted `Origin` (`requireTrustedOrigin`).
 */
export async function refuseCrossSite(c: Context, next: () => Promise<void>) {
  if (c.req.header("sec-fetch-site")?.toLowerCase() === "cross-site") {
    c.header("Cache-Control", "no-store");
    return c.json({ code: "CROSS_SITE_REQUEST_REFUSED" }, 403);
  }
  await next();
  return undefined;
}
