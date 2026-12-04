import {
  decodeEkklesiaUserId,
  type EkklesiaUserId,
  isEkklesiaUserId,
  isPlainEkklesiaUserId,
} from "@ekklesia/contracts";
import type { Context } from "hono";
import { routePath } from "hono/route";
import { isTransportRequest } from "./request-id.js";

/**
 * Account references in a request URL (ADR 0100 §8, step 273c), and Account identifiers in a JSON
 * body (steps 273a and 273b).
 *
 * **A URL carries an Account identifier in exactly one of two forms, fixed by its position:**
 * - **a plain position** (`/api/v1/accounts/<id>`, `?userId=<id>`) carries a plain identifier
 *   (`[A-Za-z0-9_-]{1,128}`) as itself. Its raw text must be plain, or it is refused and never
 *   decoded, so an older percent-encoded reference is refused rather than read as another Account;
 * - **an encoded position** (`/api/v1/encoded-accounts/<encoded>`, `?encodedUserId=<encoded>`)
 *   carries any other identifier as canonical unpadded base64url, decoded strictly by
 *   `decodeEkklesiaUserId`. A plain identifier is refused there, so each has one URL.
 *
 * No lookup decides which form a value is in, so a reference means the same whichever Accounts
 * exist, and the encoded form is decoded here, once, and never goes further: the handler, the
 * store, and the audit see only the identifier itself.
 *
 * **Read from the raw request target,** the request line exactly as the client sent it
 * (`IncomingMessage.url`, which the reference proxy forwards unchanged). The router's view isn't
 * used alone: Node's adapter resolves dot segments and backslashes before routing (so
 * `/api/v1/accounts/./x` would reach `x`), and the router decodes escapes in literal segments and
 * parameters (so `%61` reads as `a`). A target that isn't origin-form, or whose parsed path and
 * query differ from it in any way, is refused. A request that came through the Node transport
 * (`wrapFetchWithClientAddress`) and carries no raw target is refused too: never read from the
 * parsed URL instead. Only a request made in process (`app.request`, in tests), which has no request
 * line at all, is read from the URL its caller built; URL parsing has already normalized it, so the
 * refusals that depend on raw text are proved through the Node server and the transport.
 *
 * A refusal is the caller's `400`. A value that isn't plain, in a plain position, is
 * `ACCOUNT_REFERENCE_NOT_PLAIN`, a fixed code: the API never computes another form for it.
 */

/** The code for a plain position that holds anything but a plain identifier. */
export const ACCOUNT_REFERENCE_NOT_PLAIN = "ACCOUNT_REFERENCE_NOT_PLAIN";

/** The route prefixes for an Account path, plain and encoded. */
export const PLAIN_ACCOUNT_PATH = "/api/v1/accounts/:userId";
export const ENCODED_ACCOUNT_PATH = "/api/v1/encoded-accounts/:encodedUserId";

/** Both forms of one Account route, so one definition serves each, with one middleware chain,
 * limiter, authorization, and audit. */
export function accountPaths(suffix = ""): [string, string] {
  return [`${PLAIN_ACCOUNT_PATH}${suffix}`, `${ENCODED_ACCOUNT_PATH}${suffix}`];
}

/** The query parameters that carry an Account: exactly one, in a listing. */
const PLAIN_ACCOUNT_PARAMETER = "userId";
const ENCODED_ACCOUNT_PARAMETER = "encodedUserId";

const fatalUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A body's decoder: as strict, but it drops one leading byte-order mark, as `Request.text()` does,
 * so every body that parses today still parses. A mark anywhere else is kept. */
const fatalUtf8Body = new TextDecoder("utf-8", { fatal: true });

function hexValue(code: number): number | undefined {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x37;
  if (code >= 0x61 && code <= 0x66) return code - 0x57;
  return undefined;
}

/**
 * Percent-decodes `raw` exactly once, as UTF-8, or returns `undefined`. `plusIsSpace` reads `+` as a
 * space, as a query's form encoding defines it. Only visible ASCII may appear raw. Used for query
 * parameter names, so that an escaped spelling of an Account parameter is recognized and refused.
 */
export function decodeUriComponentExactly(raw: string, plusIsSpace = false): string | undefined {
  const bytes: number[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index);
    if (code === 0x25) {
      const high = hexValue(raw.charCodeAt(index + 1));
      const low = hexValue(raw.charCodeAt(index + 2));
      if (high === undefined || low === undefined) {
        return undefined;
      }
      bytes.push(high * 16 + low);
      index += 2;
    } else if (plusIsSpace && code === 0x2b) {
      bytes.push(0x20);
    } else if (code >= 0x21 && code <= 0x7e) {
      bytes.push(code);
    } else {
      return undefined;
    }
  }
  try {
    return fatalUtf8.decode(new Uint8Array(bytes));
  } catch {
    return undefined;
  }
}

interface RequestTarget {
  readonly path: string;
  /** The raw query after `?`, or `undefined` when the target has none. */
  readonly query: string | undefined;
}

/**
 * The request target as the client sent it, split at its first `?`, or `undefined` when it isn't
 * origin-form or the parsed URL differs from it (a dot segment resolved, a backslash turned into a
 * slash, a character escaped, an empty query dropped).
 */
export function rawRequestTarget(c: Context): RequestTarget | undefined {
  const parsed = new URL(c.req.url);
  const incoming = (c.env as { readonly incoming?: { readonly url?: unknown } } | undefined)
    ?.incoming;
  if (incoming === undefined && isTransportRequest(c.req.raw)) {
    return undefined;
  }
  const target = incoming === undefined ? `${parsed.pathname}${parsed.search}` : incoming.url;
  if (typeof target !== "string" || !target.startsWith("/") || target.startsWith("//")) {
    return undefined;
  }
  if (target !== `${parsed.pathname}${parsed.search}`) {
    return undefined;
  }
  const separator = target.indexOf("?");
  return separator < 0
    ? { path: target, query: undefined }
    : { path: target.slice(0, separator), query: target.slice(separator + 1) };
}

/** An Account reference, read: the identifier itself, or the `400` code that refuses it. */
export type AccountReferenceResult =
  | { readonly success: true; readonly data: EkklesiaUserId }
  | {
      readonly success: false;
      readonly code: "INVALID_REQUEST" | typeof ACCOUNT_REFERENCE_NOT_PLAIN;
    };

const INVALID: AccountReferenceResult = Object.freeze({
  code: "INVALID_REQUEST",
  success: false,
});
const NOT_PLAIN: AccountReferenceResult = Object.freeze({
  code: ACCOUNT_REFERENCE_NOT_PLAIN,
  success: false,
});

function accepted(value: string): AccountReferenceResult {
  return isEkklesiaUserId(value) ? Object.freeze({ data: value, success: true }) : INVALID;
}

/** A raw value in a plain position: itself when plain, never decoded. */
function plainReference(raw: string | undefined): AccountReferenceResult {
  if (raw === undefined || raw === "") return INVALID;
  return isPlainEkklesiaUserId(raw) ? accepted(raw) : NOT_PLAIN;
}

/** A raw value in an encoded position, decoded strictly. */
function encodedReference(raw: string | undefined): AccountReferenceResult {
  const decoded = decodeEkklesiaUserId(raw);
  return decoded === undefined ? INVALID : accepted(decoded);
}

/**
 * The Account a route's path names: `:userId` plain, `:encodedUserId` encoded. Every literal
 * segment of the raw target must be the route's own, exactly, and the router must have read the
 * same parameter.
 */
export function accountReferenceFromPath(c: Context): AccountReferenceResult {
  const pattern = routePath(c).split("/");
  const target = rawRequestTarget(c);
  if (target === undefined) return INVALID;
  const segments = target.path.split("/");
  if (segments.length !== pattern.length) return INVALID;
  let result: AccountReferenceResult | undefined;
  for (const [index, expected] of pattern.entries()) {
    const raw = segments[index];
    if (expected === ":userId" || expected === ":encodedUserId") {
      const name = expected.slice(1);
      result = expected === ":userId" ? plainReference(raw) : encodedReference(raw);
      // Plain and encoded text are unchanged by the router's decoding; anything else was refused.
      if (result.success && c.req.param(name) !== raw) return INVALID;
    } else if (!expected.startsWith(":") && raw !== expected) {
      return INVALID;
    }
  }
  return result ?? INVALID;
}

/**
 * The Account a listing's query names: `userId` (plain) or `encodedUserId` (encoded), exactly one,
 * once. Both, neither, either twice, an escaped spelling of either name, or a query that can't be
 * read reliably are refused. Other parameters are left to the listing.
 */
export function accountReferenceFromQuery(c: Context): AccountReferenceResult {
  const target = rawRequestTarget(c);
  if (target === undefined) return INVALID;
  let found: { readonly encoded: boolean; readonly raw: string } | undefined;
  for (const pair of (target.query ?? "").split("&")) {
    if (pair === "") continue;
    const separator = pair.indexOf("=");
    const rawName = separator < 0 ? pair : pair.slice(0, separator);
    const name = decodeUriComponentExactly(rawName, true);
    // A malformed query names nothing reliably, so nothing in it is used.
    if (name === undefined) return INVALID;
    if (name !== PLAIN_ACCOUNT_PARAMETER && name !== ENCODED_ACCOUNT_PARAMETER) continue;
    // `user%49d` is not another spelling of `userId`: an Account parameter is named as itself.
    if (rawName !== name || found !== undefined) return INVALID;
    found = {
      encoded: name === ENCODED_ACCOUNT_PARAMETER,
      raw: separator < 0 ? "" : pair.slice(separator + 1),
    };
  }
  if (found === undefined) return INVALID;
  return found.encoded ? encodedReference(found.raw) : plainReference(found.raw);
}

/**
 * A JSON request body, read from its own bytes as strict UTF-8 and then parsed, for a route whose
 * body names an Account (ADR 0100 §2, step 273a). `c.req.json()` decodes with replacement, so an
 * invalid byte inside an identifier would silently become U+FFFD, and name another Account.
 *
 * Throws, as `c.req.json()` does, when the body isn't valid UTF-8 or isn't JSON, so each caller's
 * existing `400` applies unchanged. Legitimately encoded text, U+FFFD included, is kept exactly.
 * It reads the body where `c.req.json()` did, after the route's origin check, body limit, and
 * admission, which it leaves as they are. If anything earlier read the body as text, its bytes can't
 * be recovered, so the body is refused rather than read from that text.
 */
export async function readJsonExactly(c: Context): Promise<unknown> {
  if (Object.keys(c.req.bodyCache).some((key) => key !== "arrayBuffer")) {
    throw new TypeError(
      "The request body was already read as text, so its bytes can't be checked.",
    );
  }
  return JSON.parse(fatalUtf8Body.decode(await c.req.arrayBuffer())) as unknown;
}

/** The outcome shape of the published `safeParseEkklesiaUserId`, for callers that branch on it. */
export type ExactAccountIdResult =
  | { readonly success: true; readonly data: EkklesiaUserId }
  | { readonly success: false };

/** A JSON body's identifier, exactly: the value itself, or not at all. */
export function parseExactAccountId(value: unknown): ExactAccountIdResult {
  return isEkklesiaUserId(value)
    ? Object.freeze({ data: value, success: true })
    : Object.freeze({ success: false });
}
