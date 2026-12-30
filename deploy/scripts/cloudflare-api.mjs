// The Cloudflare API client (ADR 0109 §3; slice S3c part 1). The installer runs it, one phase at a
// time, in a short-lived container of the installation's own image (cloudflare-tunnel.mjs). Everything
// it may send the administrative token to, and everything it may trust, is a parameter: the origin, the
// API path and the trust come from cloudflare-endpoint.mjs alone in a real run, and the tests give their
// fake's instead, in-process (ADR 0109 §10). The HTTP function is a parameter for the same reason.
//
// Its HTTP rules (ADR 0109 §3):
//   - the origin is fixed, and so is the trust: no environment variable can change either, and the
//     client refuses to start when one that could is set (FORBIDDEN_ENVIRONMENT);
//   - redirects are refused, never followed, so the Authorization header goes to the origin alone;
//   - bounded: each request's duration, the phase's whole time, each answer's size, the pages read,
//     the retries, and how long a Retry-After may make it wait;
//   - success only when the status is 2xx, Cloudflare's envelope says `success: true`, and the result
//     has the shape the operation expects;
//   - a change whose outcome cannot be known (no answer after it was sent, a 5xx, an answer of the
//     wrong shape) is never sent again blindly: it is reported as ambiguous, and the caller reads the
//     resource back (ADR 0109 §6, §7);
//   - errors are sanitized: the operation, the HTTP status and Cloudflare's numeric error codes, in
//     fixed words. A response body, a header value or the token is never printed or logged.

import { Agent, request as httpsRequest } from "node:https";
import { isIP } from "node:net";

/**
 * Variables that could change where a request goes or what it trusts. The installer passes none of
 * them, and the client refuses to start when any is set, even empty (ADR 0109 §3).
 */
export const FORBIDDEN_ENVIRONMENT = Object.freeze([
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "NODE_USE_ENV_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
]);

/** forbiddenEnvironment <environment>: the forbidden variables that are set, by name. */
export function forbiddenEnvironment(environment) {
  return FORBIDDEN_ENVIRONMENT.filter((name) => Object.hasOwn(environment, name));
}

/** The bounds. A phase's whole time covers its every request, retry and wait. */
export const LIMITS = Object.freeze({
  requestTimeoutMs: 15_000,
  phaseMs: 240_000,
  responseBytes: 1_048_576,
  pages: 20,
  perPage: 100,
  retries: 3,
  retryAfterMaxMs: 30_000,
  backoffMs: 1_000,
});

/** The administrative token, as it arrives on standard input: one line of token characters. */
export const TOKEN_MAX_BYTES = 512;
const TOKEN = /^[A-Za-z0-9_-]{20,256}$/u;

const ACCOUNT_OR_ZONE = /^[0-9a-f]{32}$/u;
const RECORD_ID = /^[0-9a-f]{32}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const HOST_NAME = new RegExp(`^${LABEL}(\\.${LABEL})+$`, "u");
const CONNECTOR_TOKEN = /^[A-Za-z0-9+/=_.-]{1,4096}$/u;

export const isAccountId = (value) => typeof value === "string" && ACCOUNT_OR_ZONE.test(value);
export const isZoneId = isAccountId;
export const isTunnelId = (value) => typeof value === "string" && UUID.test(value);
export const isRecordId = (value) => typeof value === "string" && RECORD_ID.test(value);

/**
 * isHostName <value>: a canonical host name, as the installer requires: lower case, no trailing dot,
 * ASCII letters, digits and hyphens, at least two labels.
 */
export function isHostName(value) {
  return typeof value === "string" && value.length <= 253 && HOST_NAME.test(value);
}

/** parseToken <bytes>: the administrative token read from standard input, or null. */
export function parseToken(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > TOKEN_MAX_BYTES) return null;
  const text = bytes.toString("latin1").replace(/\r?\n$/u, "");
  return TOKEN.test(text) ? text : null;
}

/**
 * A failure, in fixed words. `kind` says what happened, `applied` whether the change it asked for
 * may have taken effect: "no", or "unknown" (the caller reads the resource back, never resends).
 */
export class CloudflareError extends Error {
  constructor(operation, { kind, status = null, codes = [], applied = "no", detail = "" }) {
    super(describe(operation, kind, status, codes, detail));
    this.name = "CloudflareError";
    this.operation = operation;
    this.kind = kind;
    this.status = status;
    this.codes = codes;
    this.applied = applied;
  }

  /** Cloudflare answered that the resource does not exist. */
  get notFound() {
    return this.kind === "refused" && this.status === 404;
  }
}

function describe(operation, kind, status, codes, detail) {
  const http = status === null ? "" : `HTTP ${status}`;
  const errors = codes.length > 0 ? `Cloudflare error ${codes.join(", ")}` : "";
  const facts = [http, errors, detail].filter(Boolean).join(", ");
  const suffix = facts ? ` (${facts})` : "";
  switch (kind) {
    case "refused":
      return `Cloudflare refused to ${operation}${suffix}.`;
    case "ambiguous":
      return `whether Cloudflare did ${operation} is not known${suffix}: it is read back, never sent again blindly.`;
    case "redirect":
      return `Cloudflare's answer to ${operation} was a redirect, which is never followed${suffix}.`;
    case "rate-limited":
      return `Cloudflare asked to wait longer than allowed before it would ${operation}${suffix}.`;
    case "unavailable":
      return `Cloudflare could not be reached to ${operation}${suffix}.`;
    case "trust":
      return `Cloudflare's certificate could not be verified to ${operation}${suffix}.`;
    case "shape":
      return `Cloudflare's answer to ${operation} was not of the expected shape${suffix}.`;
    case "paging":
      return `Cloudflare's answer to ${operation} was not a complete, consistent listing${suffix}: nothing is chosen from it.`;
    default:
      return `the request to ${operation} went beyond its bounds${suffix}.`;
  }
}

/** A transport failure, in fixed words, never its own message. */
function transportWords(error) {
  const code = String(error?.code ?? "");
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return "no answer in time";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "the name did not resolve";
  if (code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH") {
    return "nothing answered";
  }
  if (code === "ECONNRESET" || code === "EPIPE") return "the connection was reset";
  return "the connection failed";
}

// The certificate verification failures Node reports, by code: OpenSSL's verify errors and Node's own.
const TRUST_FAILURES = new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "INVALID_CA",
  "INVALID_PURPOSE",
  "PATH_LENGTH_EXCEEDED",
  "HOSTNAME_MISMATCH",
  "ERR_SSL_WRONG_VERSION_NUMBER",
]);

function trustFailure(error) {
  const code = String(error?.code ?? "");
  return (
    TRUST_FAILURES.has(code) ||
    code.startsWith("ERR_TLS") ||
    code.startsWith("ERR_SSL") ||
    code.includes("CERT")
  );
}

/**
 * httpsTransport: one HTTPS request, verified against the given trust alone, with a fresh agent (no
 * proxy, no pooled connection), never following a redirect (node:https never does). Resolves with the
 * status, the headers and the body; rejects with an error whose `sent` says whether the request could
 * have reached the server (its TLS handshake completed).
 */
export function httpsTransport({ method, url, headers, body, timeoutMs, maxBytes, ca }) {
  return new Promise((resolve, reject) => {
    const agent = new Agent({ keepAlive: false, maxSockets: 1 });
    let handshaken = false;
    let settled = false;
    const finish = (error, response) => {
      if (settled) return;
      settled = true;
      clearTimeout(overall);
      agent.destroy();
      if (error) {
        reject(Object.assign(error, { sent: handshaken }));
      } else {
        resolve(response);
      }
    };
    const request = httpsRequest(
      url,
      {
        method,
        headers,
        ca,
        agent,
        rejectUnauthorized: true,
        // A name is sent as the server name (SNI); an address, which only the installer suite's fake
        // has, never is (RFC 6066). Either way the certificate must name the host.
        servername: isIP(url.hostname) ? undefined : url.hostname,
        timeout: timeoutMs,
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            finish(Object.assign(new Error("too large"), { code: "EKKLESIA_TOO_LARGE" }));
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () =>
          finish(null, {
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
        response.on("error", (error) => finish(error));
      },
    );
    const overall = setTimeout(() => {
      finish(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
      request.destroy();
    }, timeoutMs);
    request.on("socket", (socket) => {
      socket.once("secureConnect", () => {
        handshaken = true;
      });
    });
    request.on("timeout", () => {
      finish(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
      request.destroy();
    });
    request.on("error", (error) => finish(error));
    if (body !== undefined) request.write(body);
    request.end();
  });
}

/** retryAfterMs <header>: a Retry-After in milliseconds (seconds, or an HTTP date), or null. */
export function retryAfterMs(header, wallNow = Date.now()) {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== "string" || value.trim() === "") return null;
  if (/^\s*\d{1,9}\s*$/u.test(value)) return Number(value.trim()) * 1_000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - wallNow);
}

function envelopeOf(body) {
  let parsed;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if (typeof parsed.success !== "boolean" || !Array.isArray(parsed.errors)) return null;
  return parsed;
}

function errorCodes(envelope) {
  return envelope.errors
    .map((error) => error?.code)
    .filter((code) => Number.isInteger(code) && code >= 0 && code <= 99_999_999)
    .slice(0, 5);
}

// --- Shapes ------------------------------------------------------------------------------------------

/** A shape failure inside a validator; the client turns it into a CloudflareError of kind "shape". */
class ShapeError extends Error {}

function shape(condition) {
  if (!condition) throw new ShapeError("shape");
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isMoment = (value) => typeof value === "string" && !Number.isNaN(Date.parse(value));

function tunnelOf(value) {
  shape(isObject(value) && isTunnelId(value.id) && typeof value.name === "string");
  shape(value.name.length > 0 && value.name.length <= 255 && isMoment(value.created_at));
  shape(value.deleted_at === undefined || value.deleted_at === null || isMoment(value.deleted_at));
  shape(value.config_src === undefined || typeof value.config_src === "string");
  return {
    id: value.id,
    name: value.name,
    createdAt: value.created_at,
    deletedAt: value.deleted_at ?? null,
    configSource: value.config_src ?? null,
  };
}

function zoneOf(value) {
  shape(isObject(value) && isZoneId(value.id) && typeof value.name === "string");
  shape(isObject(value.account) && isAccountId(value.account.id));
  return { id: value.id, name: value.name, account: value.account.id };
}

/** A zone as a listing gives it: `active` once the domain really uses Cloudflare. */
function listedZoneOf(value) {
  const zone = zoneOf(value);
  shape(typeof value.status === "string");
  return { ...zone, status: value.status };
}

function recordOf(value) {
  shape(isObject(value) && isRecordId(value.id));
  shape(typeof value.name === "string" && typeof value.type === "string");
  shape(typeof value.content === "string" && typeof value.proxied === "boolean");
  shape(value.comment === undefined || value.comment === null || typeof value.comment === "string");
  return {
    id: value.id,
    name: value.name,
    type: value.type,
    content: value.content,
    proxied: value.proxied,
    comment: value.comment ?? null,
  };
}

function connectorOf(value) {
  shape(isObject(value) && isTunnelId(value.id));
  shape(value.conns === undefined || Array.isArray(value.conns));
  const connections = (value.conns ?? []).map((connection) => {
    shape(isObject(connection));
    shape(connection.client_id === undefined || isTunnelId(connection.client_id));
    shape(connection.origin_ip === undefined || typeof connection.origin_ip === "string");
    return { client: connection.client_id ?? null, originIp: connection.origin_ip ?? null };
  });
  return { id: value.id, connections };
}

/**
 * A value Cloudflare may fill in by default, which says nothing the installation did not: false, 0,
 * an empty string, null, an empty list or object. Dropped on both sides before rules are compared.
 */
function defaultLike(value) {
  if (value === null || value === false || value === 0 || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isObject(value)) return Object.values(value).every(defaultLike);
  return false;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (!defaultLike(value[key])) out[key] = canonical(value[key]);
  }
  return out;
}

/**
 * canonicalRule <rule>: an ingress rule as the installation compares it: hostname, path, service, and
 * the origin settings that are not defaults, in a fixed key order.
 */
export function canonicalRule(rule) {
  shape(isObject(rule) && typeof rule.service === "string" && rule.service.length > 0);
  shape(rule.hostname === undefined || rule.hostname === null || typeof rule.hostname === "string");
  shape(rule.path === undefined || rule.path === null || typeof rule.path === "string");
  shape(
    rule.originRequest === undefined || rule.originRequest === null || isObject(rule.originRequest),
  );
  return canonical({
    hostname: rule.hostname ?? "",
    path: rule.path ?? "",
    service: rule.service,
    originRequest: rule.originRequest ?? {},
  });
}

/** sameRules <a> <b>: two rule lists that route the same, compared in their canonical form. */
export function sameRules(a, b) {
  if (a === null || b === null) return a === b;
  return JSON.stringify(a.map(canonicalRule)) === JSON.stringify(b.map(canonicalRule));
}

function configurationOf(value) {
  shape(value === null || value === undefined || isObject(value));
  const version = value?.version;
  shape(version === undefined || version === null || Number.isInteger(version));
  const config = value?.config;
  shape(config === undefined || config === null || isObject(config));
  const ingress = config?.ingress;
  shape(ingress === undefined || ingress === null || Array.isArray(ingress));
  const rules = ingress && ingress.length > 0 ? ingress : null;
  if (rules) rules.forEach(canonicalRule);
  // Anything else the configuration holds (origin settings for every rule, WARP routing) that is not
  // a default is reported, so a change made outside the installation is never missed.
  const { ingress: _ingress, ...others } = config ?? {};
  return {
    rules: rules ? rules.map((rule) => structuredClone(rule)) : null,
    version: version ?? null,
    otherSettings: Object.keys(canonical(others)).length > 0,
  };
}

// --- The client --------------------------------------------------------------------------------------

/**
 * createClient: an API client bound to one token, one origin and one trust, for one phase. The
 * deadline for the whole phase starts here.
 */
export function createClient({
  token,
  origin,
  apiPath,
  trust,
  transport = httpsTransport,
  limits = LIMITS,
  now = () => performance.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (typeof token !== "string" || !TOKEN.test(token)) throw new TypeError("token");
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.pathname !== "/" || base.search || base.hash) {
    throw new TypeError("origin");
  }
  const deadline = now() + limits.phaseMs;

  function urlOf(path, query) {
    const url = new URL(`${apiPath}${path}`, base);
    if (url.origin !== base.origin) throw new TypeError("path");
    for (const [key, value] of Object.entries(query ?? {}))
      url.searchParams.set(key, String(value));
    return url;
  }

  function backoff(attempt) {
    return Math.min(limits.backoffMs * 2 ** (attempt - 1), limits.retryAfterMaxMs);
  }

  /** call: one operation, retried within the bounds only where retrying cannot repeat a change. */
  async function call(operation, { method, path, query, body, validate }) {
    const mutation = method !== "GET";
    const url = urlOf(path, query);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      "user-agent": "ekklesia-installer",
      ...(payload === undefined
        ? {}
        : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }),
    };
    for (let attempt = 1; ; attempt += 1) {
      const remaining = deadline - now();
      if (remaining <= 0) {
        throw new CloudflareError(operation, {
          kind: "bounds",
          detail: "the phase ran out of time",
        });
      }
      let response;
      try {
        response = await transport({
          method,
          url,
          headers,
          body: payload,
          timeoutMs: Math.min(limits.requestTimeoutMs, remaining),
          maxBytes: limits.responseBytes,
          ca: trust,
        });
      } catch (error) {
        if (error?.code === "EKKLESIA_TOO_LARGE") {
          throw new CloudflareError(operation, {
            kind: "bounds",
            detail: "its answer was larger than allowed",
            applied: mutation ? "unknown" : "no",
          });
        }
        if (trustFailure(error)) {
          throw new CloudflareError(operation, { kind: "trust", applied: "no" });
        }
        const words = transportWords(error);
        if (mutation && error?.sent !== false) {
          throw new CloudflareError(operation, {
            kind: "ambiguous",
            detail: words,
            applied: "unknown",
          });
        }
        if (attempt > limits.retries) {
          throw new CloudflareError(operation, { kind: "unavailable", detail: words });
        }
        await sleep(backoff(attempt));
        continue;
      }
      const { status } = response;
      if (status >= 300 && status < 400) {
        throw new CloudflareError(operation, {
          kind: "redirect",
          status,
          applied: mutation ? "unknown" : "no",
        });
      }
      if (status === 429) {
        const wait = retryAfterMs(response.headers?.["retry-after"]) ?? backoff(attempt);
        if (attempt > limits.retries || wait > limits.retryAfterMaxMs || now() + wait >= deadline) {
          throw new CloudflareError(operation, { kind: "rate-limited", status });
        }
        await sleep(wait);
        continue;
      }
      if (status >= 500) {
        if (mutation) {
          throw new CloudflareError(operation, { kind: "ambiguous", status, applied: "unknown" });
        }
        if (attempt > limits.retries) {
          throw new CloudflareError(operation, { kind: "unavailable", status });
        }
        const wait = retryAfterMs(response.headers?.["retry-after"]) ?? backoff(attempt);
        if (wait > limits.retryAfterMaxMs || now() + wait >= deadline) {
          throw new CloudflareError(operation, { kind: "unavailable", status });
        }
        await sleep(wait);
        continue;
      }
      const envelope = envelopeOf(response.body);
      const ok = status >= 200 && status < 300;
      if (!ok) {
        throw new CloudflareError(operation, {
          kind: "refused",
          status,
          codes: envelope ? errorCodes(envelope) : [],
        });
      }
      if (envelope === null || envelope.success !== true) {
        throw new CloudflareError(operation, {
          kind: "shape",
          status,
          codes: envelope ? errorCodes(envelope) : [],
          applied: mutation ? "unknown" : "no",
        });
      }
      try {
        return validate(envelope.result, envelope);
      } catch (error) {
        if (!(error instanceof ShapeError)) throw error;
        throw new CloudflareError(operation, {
          kind: "shape",
          status,
          applied: mutation ? "unknown" : "no",
        });
      }
    }
  }

  /**
   * every: a whole listing, page by page, within the page bound (ADR 0109 §7: a lookup binds a tunnel
   * only once exactly one eligible result is established, so a listing is used only when it is known
   * to be complete). It ends by offset paging's own rule, from the facts Cloudflare documents for
   * it: pages are read in order, and the first page holding fewer results than the page size
   * Cloudflare says it used (its `result_info.per_page`, which may be smaller than the size asked
   * for, never larger) is the last. Each page must carry `result_info`'s page and per_page: the page
   * asked for, and one page size on every page. Cloudflare documents `total_count` as the total
   * *without* the listing's filters, so it is only an upper bound here: more listed than it is
   * refused. `count` is not relied on. A page larger than its size, an item listed twice, or
   * anything else that does not add up is a `paging` error, and the caller chooses nothing from it.
   */
  async function every(operation, path, query, item, perPage = limits.perPage) {
    const items = [];
    const seen = new Set();
    let size = null;
    const inconsistent = (detail) => new CloudflareError(operation, { kind: "paging", detail });
    const atLeast = (value, least) => Number.isSafeInteger(value) && value >= least;
    for (let page = 1; ; page += 1) {
      if (page > limits.pages) {
        throw new CloudflareError(operation, { kind: "bounds", detail: "more pages than allowed" });
      }
      const { list, info } = await call(operation, {
        method: "GET",
        path,
        query: { ...query, page, per_page: perPage },
        validate: (result, envelope) => {
          shape(Array.isArray(result));
          shape(envelope.result_info === undefined || isObject(envelope.result_info));
          return { list: result.map(item), info: envelope.result_info };
        },
      });
      if (!info || !atLeast(info.page, 1) || !atLeast(info.per_page, 1)) {
        throw inconsistent("its paging facts are missing");
      }
      if (info.page !== page) throw inconsistent("another page was answered");
      if (info.per_page > perPage) {
        throw inconsistent("a larger page than asked for was used");
      }
      if (size === null) size = info.per_page;
      else if (info.per_page !== size) throw inconsistent("the page size changed between pages");
      if (list.length > size) throw inconsistent("a page holds more than its size");
      for (const entry of list) {
        const id = isObject(entry) && typeof entry.id === "string" ? entry.id : null;
        if (id !== null && seen.has(id)) throw inconsistent("an item was listed twice");
        if (id !== null) seen.add(id);
        items.push(entry);
      }
      if (info.total_count !== undefined) {
        if (!atLeast(info.total_count, 0)) throw inconsistent("its total is not a count");
        if (items.length > info.total_count) throw inconsistent("more is listed than its total");
      }
      if (list.length < size) return items;
    }
  }

  /**
   * whole: a listing Cloudflare does not page (a tunnel's connectors): one answer, which must be all of
   * it when it says how many there are.
   */
  async function whole(operation, path, item) {
    const { list, info } = await call(operation, {
      method: "GET",
      path,
      validate: (result, envelope) => {
        shape(Array.isArray(result));
        shape(envelope.result_info === undefined || isObject(envelope.result_info));
        return { list: result.map(item), info: envelope.result_info };
      },
    });
    for (const key of ["count", "total_count"]) {
      if (info?.[key] !== undefined && info[key] !== list.length) {
        throw new CloudflareError(operation, {
          kind: "paging",
          detail: "it is not the whole list",
        });
      }
    }
    return list;
  }

  function account(id) {
    if (!isAccountId(id)) throw new TypeError("account");
    return `/accounts/${id}`;
  }
  function zonePath(id) {
    if (!isZoneId(id)) throw new TypeError("zone");
    return `/zones/${id}`;
  }
  function tunnelPath(accountId, id) {
    if (!isTunnelId(id)) throw new TypeError("tunnel");
    return `${account(accountId)}/cfd_tunnel/${id}`;
  }
  function recordPath(zoneId, id) {
    if (!isRecordId(id)) throw new TypeError("record");
    return `${zonePath(zoneId)}/dns_records/${id}`;
  }

  return {
    /** Every zone the token may read. Cloudflare gives at most 50 of them on a page. */
    listZones: () =>
      every("list the zones", "/zones", {}, listedZoneOf, Math.min(limits.perPage, 50)),

    getZone: (zoneId) =>
      call("read the zone", { method: "GET", path: zonePath(zoneId), validate: zoneOf }),

    /** Tunnels whose name is the given one, not deleted. The name is compared again by the caller. */
    listTunnels: (accountId, name) =>
      every(
        "list the tunnels by name",
        `${account(accountId)}/cfd_tunnel`,
        { name, is_deleted: "false" },
        tunnelOf,
      ),

    getTunnel: (accountId, id) =>
      call("read the tunnel", {
        method: "GET",
        path: tunnelPath(accountId, id),
        validate: tunnelOf,
      }),

    createTunnel: (accountId, name) =>
      call("create the tunnel", {
        method: "POST",
        path: `${account(accountId)}/cfd_tunnel`,
        body: { name, config_src: "cloudflare" },
        validate: tunnelOf,
      }),

    deleteTunnel: (accountId, id) =>
      call("delete the tunnel", {
        method: "DELETE",
        path: tunnelPath(accountId, id),
        validate: () => true,
      }),

    getConfiguration: (accountId, id) =>
      call("read the tunnel's ingress", {
        method: "GET",
        path: `${tunnelPath(accountId, id)}/configurations`,
        validate: configurationOf,
      }),

    putConfiguration: (accountId, id, rules) =>
      call("replace the tunnel's ingress", {
        method: "PUT",
        path: `${tunnelPath(accountId, id)}/configurations`,
        body: { config: { ingress: rules } },
        validate: configurationOf,
      }),

    /** The connector's token. A secret: returned to the caller alone, never in any error. */
    getConnectorToken: (accountId, id) =>
      call("fetch the connector's token", {
        method: "GET",
        path: `${tunnelPath(accountId, id)}/token`,
        validate: (result) => {
          shape(typeof result === "string" && CONNECTOR_TOKEN.test(result));
          return result;
        },
      }),

    listConnections: (accountId, id) =>
      whole(
        "list the tunnel's connectors",
        `${tunnelPath(accountId, id)}/connections`,
        connectorOf,
      ),

    /** Every record at exactly this name, of any type. The name is compared again by the caller. */
    listRecords: (zoneId, name) =>
      every(
        "list the DNS records at a name",
        `${zonePath(zoneId)}/dns_records`,
        { name, match: "all" },
        recordOf,
      ),

    getRecord: (zoneId, id) =>
      call("read the DNS record", {
        method: "GET",
        path: recordPath(zoneId, id),
        validate: recordOf,
      }),

    createRecord: (zoneId, record) =>
      call("create the DNS record", {
        method: "POST",
        path: `${zonePath(zoneId)}/dns_records`,
        body: record,
        validate: recordOf,
      }),

    deleteRecord: (zoneId, id) =>
      call("delete the DNS record", {
        method: "DELETE",
        path: recordPath(zoneId, id),
        validate: () => true,
      }),
  };
}
