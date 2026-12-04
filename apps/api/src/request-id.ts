import { randomUUID } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";

/**
 * Request correlation (ADR 0080 §2): every request gets one id at the API's outer boundary. It is
 * returned as `X-Request-Id`, written on every sanitized log line for the request, and carried as
 * the `correlationId` of every security audit record the request writes, so an error a person
 * reports can be found in the logs and in the audit alike.
 *
 * The id is always the server's own. A client's `X-Request-Id` is never trusted or echoed: the
 * transport boundary (`wrapFetchWithClientAddress`) overwrites it before anything else reads the
 * request, exactly as it does the trusted client-address header.
 */
export const REQUEST_ID_HEADER = "x-request-id";
const REQUEST_ID_CONTEXT_KEY = "ekklesiaRequestId";
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function newRequestId(): string {
  return randomUUID();
}

/**
 * Assigns the request's id and sets `X-Request-Id` on whatever response leaves, including an error,
 * a redirect, a CORS preflight, and a 404. Mounted first. In production the transport has already
 * written a fresh id onto the request; this reads that one, and only a request that did not come
 * through the transport (a test calling `app.fetch` directly) gets a fresh one here.
 */
export function requestIdMiddleware(): MiddlewareHandler {
  return async (c: Context, next) => {
    const assigned = c.req.raw.headers.get(REQUEST_ID_HEADER);
    const requestId =
      assigned !== null && requestIdPattern.test(assigned) && isFromTransport(c)
        ? assigned
        : newRequestId();
    c.set(REQUEST_ID_CONTEXT_KEY, requestId);
    await next();
    c.header("X-Request-Id", requestId);
  };
}

/** The current request's id. Always present below `requestIdMiddleware`. */
export function getRequestId(c: Context): string | undefined {
  return c.get(REQUEST_ID_CONTEXT_KEY) as string | undefined;
}

const transportMarker = Symbol.for("ekklesia.request-id.transport");

/** Marks a request whose id the transport assigned, so a client-supplied header never counts. */
export function markTransportRequestId(request: Request): Request {
  Object.defineProperty(request, transportMarker, { value: true });
  return request;
}

function isFromTransport(c: Context): boolean {
  return isTransportRequest(c.req.raw);
}

/** Whether a request came through the API's Node transport (`wrapFetchWithClientAddress`), rather
 * than in process (a test calling `app.fetch` or `app.request`). */
export function isTransportRequest(request: Request): boolean {
  return (request as unknown as Record<symbol, unknown>)[transportMarker] === true;
}
