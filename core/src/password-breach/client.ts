/**
 * The breach check's dedicated HTTPS client (ADR 0101 §6): one range request, bounded, reduced.
 *
 * - **HTTPS only,** and **no redirect is followed:** `node:https` never follows one, and any status
 *   other than 200 is an invalid answer.
 * - **At most 1 MiB is read;** anything larger is an invalid answer.
 * - **The caller's deadline** aborts everything: the DNS lookup, the TLS handshake, and a body that
 *   trickles in.
 * - **No keep-alive:** each request has its own connection, closed after it, so no idle socket keeps
 *   a host command from exiting.
 * - **Nothing is logged or reported:** not the URL (it holds a prefix derived from a password), not a
 *   header, not the body. Every error becomes one cause class here, and only that class leaves; a raw
 *   error or its cause never does.
 */
import { request } from "node:https";

/** Why a request failed, as the breach check reports it (ADR 0101 §7). */
export type RangeRequestFailure = "timeout" | "unavailable" | "invalid-response";

export type RangeLookup =
  | { readonly kind: "answered"; readonly body: string }
  | { readonly kind: "failed"; readonly cause: RangeRequestFailure };

/**
 * Fetches one range, resolving with the body or a failure class. Never rejects, and never throws
 * afterwards: a late error from a cancelled request is absorbed.
 */
export type RangeTransport = (url: URL, signal: AbortSignal) => Promise<RangeLookup>;

/** The most of a response the client reads (ADR 0101 §6). */
export const RANGE_RESPONSE_MAX_BYTES = 1024 * 1024;

/** The User-Agent: the product's name, never the installation's (ADR 0101 §6). */
export const RANGE_USER_AGENT = "Ekklesia-password-check";

export interface HttpsRangeTransportOptions {
  /** Extra trusted certificates, for tests only. Production trusts Node's set and NODE_EXTRA_CA_CERTS. */
  readonly ca?: string;
}

export function httpsRangeTransport(options: HttpsRangeTransportOptions = {}): RangeTransport {
  return (url, signal) =>
    new Promise<RangeLookup>((resolve) => {
      let settled = false;
      const settle = (lookup: RangeLookup): void => {
        if (!settled) {
          settled = true;
          resolve(lookup);
        }
      };
      const failed = (cause: RangeRequestFailure): void => {
        settle({ cause: signal.aborted ? "timeout" : cause, kind: "failed" });
      };
      if (url.protocol !== "https:") {
        settle({ cause: "invalid-response", kind: "failed" });
        return;
      }
      if (signal.aborted) {
        settle({ cause: "timeout", kind: "failed" });
        return;
      }
      let outgoing: ReturnType<typeof request>;
      try {
        outgoing = request(url, {
          agent: false,
          ...(options.ca === undefined ? {} : { ca: options.ca }),
          headers: {
            accept: "text/plain",
            "add-padding": "true",
            "user-agent": RANGE_USER_AGENT,
          },
          method: "GET",
          signal,
        });
      } catch {
        settle({ cause: "unavailable", kind: "failed" });
        return;
      }
      // Kept for the request's whole life, so an error after settling, a late one from a cancelled
      // request included, is absorbed rather than unhandled.
      outgoing.on("error", () => failed("unavailable"));
      outgoing.on("response", (response) => {
        response.on("error", () => failed("unavailable"));
        if (response.statusCode !== 200) {
          // A redirect, a 503, anything but 200: an invalid answer, and nothing more is read.
          failed("invalid-response");
          response.destroy();
          outgoing.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > RANGE_RESPONSE_MAX_BYTES) {
            failed("invalid-response");
            response.destroy();
            outgoing.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          if (size <= RANGE_RESPONSE_MAX_BYTES) {
            settle({ body: Buffer.concat(chunks).toString("utf8"), kind: "answered" });
          }
        });
        response.on("aborted", () => failed("unavailable"));
      });
      outgoing.end();
    });
}

/**
 * Reads one range answer: lines of `<35 hex>:<count>`, LF or CRLF. With padding, entries with a
 * count of 0 are interleaved and discarded, so neither order nor a positive count is required.
 * Returns the suffixes with a positive count among those asked about, or `undefined` for an answer
 * with any malformed line, or none at all.
 */
export function readRangeAnswer(
  body: string,
  wanted: ReadonlySet<string>,
): ReadonlySet<string> | undefined {
  const found = new Set<string>();
  let entries = 0;
  for (const line of body.split("\n")) {
    const entry = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (entry === "") {
      continue;
    }
    if (!/^[0-9A-F]{35}:[0-9]{1,15}$/u.test(entry)) {
      return undefined;
    }
    entries += 1;
    const suffix = entry.slice(0, 35);
    if (wanted.has(suffix) && Number(entry.slice(36)) >= 1) {
      found.add(suffix);
    }
  }
  // A padded answer always holds at least 800 entries; an empty one is not an answer.
  return entries === 0 ? undefined : found;
}
