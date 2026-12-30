// A disposable fake of Cloudflare's API, TEST-ONLY (ADR 0109 §10; slice S3c part 1). It implements
// the endpoints ADR 0109's context table names, the tunnel connections endpoint included, keeps
// everything in memory, and refuses DNS records that conflict as Cloudflare documents. Tests reach it
// in-process, through `transport`, which takes the place of the client's HTTPS function, or over
// HTTPS through `serve`, with a certificate from a TEST-ONLY CA the test makes. Nothing here is ever
// part of an installation.
//
// It can inject, each once or a given number of times, matched by method and path:
//   - "lose-response": the change is made, and the answer is lost (the connection resets after it);
//   - "late": a creation is held back and lost; `landLate()` makes it later, after any lookup;
//   - "reset-before": the connection fails before anything reaches the fake;
//   - "duplicate": a tunnel creation makes two tunnels of the same name;
//   - { status, retryAfter, codes, apply }: that answer, with the change made only when `apply`;
//   - { redirect }: a redirect to that address;
//   - { delayMs, apply }: an answer that takes that long;
//   - { oversize }: an answer of that many bytes;
//   - { paging: { perPage, info, omit, repeat } }: a listing's page answered with a smaller page size
//     than asked for (and said so), `info`'s values in place of the true paging facts (for the
//     connections endpoint, which is not paged, too), no paging facts at all, or the first page's
//     items whatever page was asked for.
// And outside the installation: foreign or wildcard records, tunnels made, changed or deleted by
// someone else, a configuration changed, connectors connected and disconnected.

import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:https";

const API = "/client/v4";

function envelope(result, extra = {}) {
  return { success: true, errors: [], messages: [], result, ...extra };
}

function failure(status, codes) {
  return {
    status,
    body: {
      success: false,
      errors: codes.map((code) => ({ code, message: "TEST-ONLY fake error" })),
      messages: [],
      result: null,
    },
  };
}

const hex32 = () => randomBytes(16).toString("hex");

/**
 * createCloudflareFake: one fake account world. `accounts` is a list of { id, zones: [{ id, name,
 * status }] }, a zone's status active unless it is given;
 * `token` is the one administrative token it accepts.
 */
export function createCloudflareFake({
  token,
  accounts,
  clock = () => new Date(),
  nameFilter = "exact",
}) {
  const zones = new Map();
  for (const account of accounts) {
    for (const zone of account.zones) zones.set(zone.id, { ...zone, account: account.id });
  }
  const accountIds = new Set(accounts.map((account) => account.id));
  const tunnels = new Map();
  const records = new Map([...zones.keys()].map((id) => [id, new Map()]));
  const requests = [];
  const injections = [];
  const late = [];

  // --- State, as Cloudflare would hold it ---

  function makeTunnel({ account, name, configSource = "cloudflare", createdAt = clock() }) {
    const tunnel = {
      id: randomUUID(),
      account,
      name,
      created_at: createdAt.toISOString(),
      deleted_at: null,
      config_src: configSource,
      config: null,
      version: 0,
      token: randomBytes(96).toString("base64"),
      connectors: new Map(),
    };
    tunnels.set(tunnel.id, tunnel);
    return tunnel;
  }

  function tunnelView(tunnel) {
    return {
      id: tunnel.id,
      account_tag: tunnel.account,
      name: tunnel.name,
      created_at: tunnel.created_at,
      deleted_at: tunnel.deleted_at,
      config_src: tunnel.config_src,
      status: tunnel.connectors.size > 0 ? "healthy" : "inactive",
      tun_type: "cfd_tunnel",
      metadata: {},
    };
  }

  function conflicting(zone, name, type) {
    const here = [...records.get(zone).values()].filter((record) => record.name === name);
    if (type === "CNAME") return here.some((r) => ["A", "AAAA", "CNAME"].includes(r.type));
    if (type === "A" || type === "AAAA") return here.some((r) => r.type === "CNAME");
    return false;
  }

  function makeRecord(zone, { name, type, content, proxied = false, comment = null }) {
    const record = {
      id: hex32(),
      zone_id: zone,
      name,
      type,
      content,
      proxied,
      ttl: 1,
      comment,
      created_on: clock().toISOString(),
      modified_on: clock().toISOString(),
    };
    records.get(zone).set(record.id, record);
    return record;
  }

  // The paging injection of the request being answered, if any (see `respond`).
  let paging = null;

  // `total_count` is the total *without* the listing's filters, as Cloudflare documents it: `total`
  // is that unfiltered list's length.
  function page(list, query, view, total) {
    const asked = Math.min(Math.max(Number(query.get("per_page") ?? 20), 1), 1000);
    const perPage = Math.min(asked, paging?.perPage ?? asked);
    const number = Math.max(Number(query.get("page") ?? 1), 1);
    const start = paging?.repeat ? 0 : (number - 1) * perPage;
    const slice = list.slice(start, start + perPage);
    if (paging?.omit) return envelope(slice.map(view));
    return envelope(slice.map(view), {
      result_info: {
        page: number,
        per_page: perPage,
        count: slice.length,
        total_count: total,
        ...paging?.info,
      },
    });
  }

  /** A listing Cloudflare does not page: all of it, its count and total the whole list's. */
  function all(list, view) {
    return envelope(list.map(view), {
      result_info: {
        page: 1,
        per_page: list.length,
        count: list.length,
        total_count: list.length,
        ...paging?.info,
      },
    });
  }

  // --- The endpoints ---

  const zoneView = ({ account, id, name, status = "active" }) => ({
    id,
    name,
    status,
    account: { id: account },
  });

  function route(method, pathname, query, body) {
    if (pathname === "/zones" && method === "GET") {
      // Cloudflare refuses a page of more than 50 zones.
      if (Number(query.get("per_page") ?? 20) > 50) return failure(400, [1003]);
      return { status: 200, body: page([...zones.values()], query, zoneView, zones.size) };
    }
    let match = pathname.match(/^\/zones\/([0-9a-f]{32})$/u);
    if (match && method === "GET") {
      const zone = zones.get(match[1]);
      if (!zone) return failure(404, [1001]);
      return { status: 200, body: envelope(zoneView(zone)) };
    }
    match = pathname.match(/^\/accounts\/([0-9a-f]{32})\/cfd_tunnel$/u);
    if (match) {
      if (!accountIds.has(match[1])) return failure(403, [10000]);
      if (method === "GET") {
        const name = query.get("name");
        const deleted = query.get("is_deleted");
        const account = [...tunnels.values()].filter((tunnel) => tunnel.account === match[1]);
        const list = account.filter(
          (tunnel) =>
            (name === null ||
              (nameFilter === "prefix" ? tunnel.name.startsWith(name) : tunnel.name === name)) &&
            (deleted === null || (deleted === "true") === (tunnel.deleted_at !== null)),
        );
        return { status: 200, body: page(list, query, tunnelView, account.length) };
      }
      if (method === "POST") {
        if (typeof body?.name !== "string" || body.name.length === 0) return failure(400, [1003]);
        const tunnel = makeTunnel({
          account: match[1],
          name: body.name,
          configSource: body.config_src ?? "local",
        });
        return { status: 200, body: envelope(tunnelView(tunnel)), made: tunnel };
      }
    }
    match = pathname.match(
      /^\/accounts\/([0-9a-f]{32})\/cfd_tunnel\/([0-9a-f-]{36})(\/configurations|\/token|\/connections)?$/u,
    );
    if (match) {
      const tunnel = tunnels.get(match[2]);
      if (!accountIds.has(match[1])) return failure(403, [10000]);
      if (!tunnel || tunnel.account !== match[1]) return failure(404, [1003]);
      const sub = match[3] ?? "";
      if (sub === "" && method === "GET")
        return { status: 200, body: envelope(tunnelView(tunnel)) };
      if (sub === "" && method === "DELETE") {
        if (tunnel.deleted_at !== null) return failure(404, [1003]);
        if (tunnel.connectors.size > 0) return failure(400, [1022]);
        tunnel.deleted_at = clock().toISOString();
        return { status: 200, body: envelope(tunnelView(tunnel)) };
      }
      if (tunnel.deleted_at !== null) return failure(404, [1003]);
      if (sub === "/configurations" && method === "GET") {
        return {
          status: 200,
          body: envelope({
            tunnel_id: tunnel.id,
            account_id: tunnel.account,
            config: tunnel.config,
            source: "cloudflare",
            version: tunnel.version,
            created_at: clock().toISOString(),
          }),
        };
      }
      if (sub === "/configurations" && method === "PUT") {
        const ingress = body?.config?.ingress;
        if (!Array.isArray(ingress) || ingress.length === 0) return failure(400, [1055]);
        const last = ingress.at(-1);
        if (last.hostname !== undefined) return failure(400, [1056]);
        tunnel.config = structuredClone(body.config);
        tunnel.version += 1;
        return {
          status: 200,
          body: envelope({
            tunnel_id: tunnel.id,
            account_id: tunnel.account,
            config: tunnel.config,
            source: "cloudflare",
            version: tunnel.version,
          }),
        };
      }
      if (sub === "/token" && method === "GET")
        return { status: 200, body: envelope(tunnel.token) };
      if (sub === "/connections" && method === "GET") {
        const list = [...tunnel.connectors.values()];
        return {
          status: 200,
          body: all(list, (connector) => ({
            id: connector.id,
            arch: "linux_amd64",
            version: "2026.9.3",
            run_at: connector.runAt,
            conns: [1, 2].map(() => ({
              id: randomUUID(),
              uuid: randomUUID(),
              client_id: connector.id,
              client_version: "2026.9.3",
              colo_name: "TST",
              opened_at: connector.runAt,
              origin_ip: connector.originIp,
            })),
          })),
        };
      }
    }
    match = pathname.match(/^\/zones\/([0-9a-f]{32})\/dns_records(?:\/([0-9a-f]{32}))?$/u);
    if (match) {
      const zone = records.get(match[1]);
      if (!zone) return failure(404, [1001]);
      if (!match[2] && method === "GET") {
        const name = query.get("name");
        const list = [...zone.values()].filter((record) => name === null || record.name === name);
        const view = (record) => structuredClone(record);
        return { status: 200, body: page(list, query, view, zone.size) };
      }
      if (!match[2] && method === "POST") {
        const { name, type, content, proxied, comment } = body ?? {};
        if (typeof name !== "string" || typeof type !== "string" || typeof content !== "string") {
          return failure(400, [9005]);
        }
        if (typeof comment === "string" && comment.length > 100) return failure(400, [9102]);
        if (conflicting(match[1], name, type)) return failure(400, [81053]);
        const record = makeRecord(match[1], { name, type, content, proxied, comment });
        return { status: 200, body: envelope(structuredClone(record)), made: record };
      }
      const record = match[2] ? zone.get(match[2]) : undefined;
      if (!record) return failure(404, [81044]);
      if (method === "GET") return { status: 200, body: envelope(structuredClone(record)) };
      if (method === "DELETE") {
        zone.delete(record.id);
        return { status: 200, body: envelope({ id: record.id }) };
      }
    }
    return failure(404, [7003]);
  }

  // --- Injections ---

  function takeInjection(method, pathname) {
    const index = injections.findIndex(
      (injection) =>
        (injection.method === undefined || injection.method === method) &&
        (injection.path === undefined ||
          (injection.path instanceof RegExp
            ? injection.path.test(pathname)
            : injection.path === pathname)),
    );
    if (index < 0) return null;
    const injection = injections[index];
    injection.times -= 1;
    if (injection.times <= 0) injections.splice(index, 1);
    return injection.action;
  }

  /**
   * respond: one request, as the fake answers it: { status, headers, body } (a Buffer), or
   * { reset: true, sent } for a connection that ends with no answer, or with a delay first.
   */
  function respond({ method, url, headers, body }) {
    const authorized = headers?.authorization === `Bearer ${token}`;
    requests.push({ method, path: url.pathname, query: url.search, authorized });
    const pathname = url.pathname.startsWith(API) ? url.pathname.slice(API.length) : null;
    if (pathname === null) return json(404, failure(404, [7000]).body);
    const action = takeInjection(method, pathname);
    if (action === "reset-before") return { reset: true, sent: false };
    if (!authorized) return json(403, failure(403, [10000]).body);
    let parsed;
    if (body !== undefined && body !== null && body.length > 0) {
      try {
        parsed = JSON.parse(body.toString());
      } catch {
        return json(400, failure(400, [6007]).body);
      }
    }
    const query = url.searchParams;
    if (action === "late") {
      late.push(() => route(method, pathname, query, parsed));
      return { reset: true, sent: true };
    }
    if (action !== null && typeof action === "object" && action.redirect) {
      return { status: 302, headers: { location: action.redirect }, body: Buffer.alloc(0) };
    }
    if (action !== null && typeof action === "object" && action.oversize) {
      return { status: 200, headers: {}, body: Buffer.alloc(action.oversize, 0x20) };
    }
    if (action !== null && typeof action === "object" && action.status) {
      if (action.apply) route(method, pathname, query, parsed);
      const out = json(action.status, failure(action.status, action.codes ?? [10001]).body);
      if (action.retryAfter !== undefined) out.headers["retry-after"] = String(action.retryAfter);
      return out;
    }
    if (action !== null && typeof action === "object" && action.delayMs !== undefined) {
      const answer = action.apply === false ? null : route(method, pathname, query, parsed);
      return {
        delayMs: action.delayMs,
        after: answer ? json(answer.status, answer.body) : { reset: true, sent: true },
      };
    }
    paging = action !== null && typeof action === "object" ? (action.paging ?? null) : null;
    let answer;
    try {
      answer = route(method, pathname, query, parsed);
    } finally {
      paging = null;
    }
    if (
      action === "duplicate" &&
      answer.made &&
      answer.made.name !== undefined &&
      !answer.made.zone_id
    ) {
      makeTunnel({
        account: answer.made.account,
        name: answer.made.name,
        configSource: answer.made.config_src,
      });
    }
    if (action === "lose-response") return { reset: true, sent: true };
    return json(answer.status, answer.body);
  }

  function json(status, value) {
    return {
      status,
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify(value)),
    };
  }

  /** transport: the client's HTTP function, answered in-process, with the client's own bounds. */
  async function transport({ method, url, headers, body, timeoutMs, maxBytes }) {
    let answer = respond({
      method,
      url,
      headers,
      body: body === undefined ? undefined : Buffer.from(body),
    });
    if (answer.delayMs !== undefined) {
      if (answer.delayMs >= timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, timeoutMs));
        throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT", sent: true });
      }
      await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
      answer = answer.after;
    }
    if (answer.reset) {
      throw Object.assign(new Error("reset"), { code: "ECONNRESET", sent: answer.sent });
    }
    if (answer.body.length > maxBytes) {
      throw Object.assign(new Error("too large"), { code: "EKKLESIA_TOO_LARGE", sent: true });
    }
    return { status: answer.status, headers: answer.headers, body: answer.body };
  }

  /** serve: the fake over HTTPS, with the given TEST-ONLY certificate and key. */
  function serve({ key, cert, port = 0, host = "127.0.0.1" }) {
    const server = createServer({ key, cert }, (request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const url = new URL(request.url ?? "/", "https://fake.invalid");
        let answer = respond({
          method: request.method ?? "GET",
          url,
          headers: request.headers,
          body: Buffer.concat(chunks),
        });
        const send = (out) => {
          if (out.reset) {
            request.socket.destroy();
            return;
          }
          response.writeHead(out.status, out.headers);
          response.end(out.body);
        };
        if (answer.delayMs !== undefined) {
          const later = answer.after;
          setTimeout(() => send(later), answer.delayMs).unref();
          answer = null;
          return;
        }
        send(answer);
      });
    });
    return new Promise((resolve) => {
      server.listen(port, host, () => resolve(server));
    });
  }

  return {
    transport,
    serve,
    respond,
    requests,
    /** inject: one action for the next matching request(s). */
    inject(action, { method, path, times = 1 } = {}) {
      injections.push({ action, method, path, times });
    },
    /** landLate: every creation held back by "late" is made now. */
    landLate() {
      const made = late.splice(0).map((make) => make());
      return made.map((answer) => answer.made?.id ?? null);
    },
    tunnels: () =>
      [...tunnels.values()].map((tunnel) => ({
        ...tunnelView(tunnel),
        config: tunnel.config,
        version: tunnel.version,
      })),
    tunnel: (id) => tunnels.get(id),
    records: (zone) => [...records.get(zone).values()].map((record) => structuredClone(record)),
    /** Someone else, outside the installation. */
    addTunnel: (options) => tunnelView(makeTunnel(options)),
    changeTunnel(id, changes) {
      Object.assign(tunnels.get(id), changes);
    },
    deleteTunnel(id) {
      tunnels.get(id).deleted_at = clock().toISOString();
    },
    setConfiguration(id, config) {
      const tunnel = tunnels.get(id);
      tunnel.config = structuredClone(config);
      tunnel.version += 1;
    },
    addRecord: (zone, record) => structuredClone(makeRecord(zone, record)),
    changeRecord(zone, id, changes) {
      Object.assign(records.get(zone).get(id), changes);
    },
    deleteRecord(zone, id) {
      records.get(zone).delete(id);
    },
    connect(id, { connector = randomUUID(), originIp = "192.0.2.10" } = {}) {
      tunnels
        .get(id)
        .connectors.set(connector, { id: connector, originIp, runAt: clock().toISOString() });
      return connector;
    },
    disconnect(id, connector) {
      if (connector === undefined) tunnels.get(id).connectors.clear();
      else tunnels.get(id).connectors.delete(connector);
    },
  };
}
