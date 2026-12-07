// The installer's tunnel checks (ADR 0109 §11, ADR 0113 §6; slice S3a part 2b), run by
// deploy/ekklesia-install in a throwaway container from the installation's own image. Each is one
// line of the readiness report, and none is inferred from another:
//
//   node tunnel-check.mjs connector <address> <port>
//       The connector's own readiness: its metrics server's /ready, which reports its ready connections
//       to Cloudflare's edge and its connector id. Ready only with at least one connection. This is the
//       connector's view, never Cloudflare's: that needs an administrative token, which C1 never has.
//
//   node tunnel-check.mjs public <host name>...
//       Public DNS and TLS: each host name resolved through public resolvers queried directly (the
//       fixed PUBLIC_RESOLVERS, never the host's own resolver), then an HTTPS request to an address
//       they returned, naming the host name, with public trust only. A failure means "not verified",
//       never that the installation failed.
//
//   node tunnel-check.mjs refuses <address> <port>
//       The exposure gate refuses a new connection: it is closed by the gate, or refused, within
//       REFUSAL_WINDOW_MS, without a byte. Exit 0 when refused, 1 when it stayed open.
//
// One line per check; exit 0 when every check passes. Nothing printed carries a response body, a
// header value, or an address beyond the ones it was given, and an error is described in fixed words,
// never by its own message.
import { Resolver } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import net from "node:net";

export const PUBLIC_RESOLVERS = ["1.1.1.1", "8.8.8.8"];
export const REFUSAL_WINDOW_MS = 3_000;
const TIMEOUT_MS = 10_000;
const HOST_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/u;
const CONNECTOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** A fixed description of why a request failed, never the error's own message. */
export function classify(error) {
  const code = String(error?.code ?? "");
  if (error?.message === "timeout" || code === "ETIMEDOUT" || code === "ETIMEOUT") {
    return "no answer in time";
  }
  if (code === "ENOTFOUND" || code === "ENODATA" || code === "EAI_AGAIN" || code === "ESERVFAIL") {
    return "the host name does not resolve";
  }
  if (code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH") {
    return "nothing answers at that address";
  }
  if (
    code.startsWith("ERR_TLS") ||
    code.includes("CERT") ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT"
  ) {
    return "the certificate could not be verified with public trust";
  }
  return "the connection failed";
}

/**
 * readiness <body>: what the connector's /ready says, or null when it is not its JSON: the number of
 * ready connections, and the connector id when it is one.
 */
export function readiness(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const connections = parsed?.readyConnections;
  if (!Number.isInteger(connections) || connections < 0) return null;
  const id = typeof parsed.connectorId === "string" && CONNECTOR_ID.test(parsed.connectorId);
  return { connections, connectorId: id ? parsed.connectorId : null };
}

function validPort(value) {
  return /^[1-9][0-9]{0,4}$/u.test(value ?? "") && Number(value) <= 65_535;
}

function connector(address, port) {
  return new Promise((resolve) => {
    const req = httpRequest(
      { host: address, port: Number(port), path: "/ready", method: "GET", timeout: TIMEOUT_MS },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          if (body.length < 4_096) body += chunk;
        });
        response.on("end", () => {
          const ready = readiness(body);
          if (ready === null) {
            console.log("failed the connector's readiness could not be read");
            resolve(1);
          } else if (ready.connections < 1) {
            console.log("failed no connection to Cloudflare's edge is ready");
            resolve(1);
          } else {
            const id = ready.connectorId ? `, connector ${ready.connectorId}` : "";
            console.log(`ok ${ready.connections} connection(s) to Cloudflare's edge ready${id}`);
            resolve(0);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (error) => {
      console.log(`failed the connector's readiness could not be asked (${classify(error)})`);
      resolve(1);
    });
    req.end();
  });
}

function https(name, address) {
  return new Promise((resolve) => {
    const req = httpsRequest(
      {
        host: name,
        servername: name,
        path: "/",
        method: "GET",
        timeout: TIMEOUT_MS,
        lookup: (_host, options, callback) =>
          options?.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4),
      },
      (response) => {
        response.resume();
        resolve({ status: response.statusCode ?? 0 });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (error) => resolve({ error: classify(error) }));
    req.end();
  });
}

async function publicCheck(names) {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  resolver.setServers(PUBLIC_RESOLVERS);
  let failed = 0;
  for (const name of names) {
    let addresses;
    try {
      addresses = await resolver.resolve4(name);
    } catch (error) {
      console.log(`failed ${name}: ${classify(error)} through public resolvers`);
      failed += 1;
      continue;
    }
    if (addresses.length === 0) {
      console.log(`failed ${name}: the host name does not resolve through public resolvers`);
      failed += 1;
      continue;
    }
    const answer = await https(name, addresses[0]);
    if (answer.error) {
      console.log(`failed ${name}: resolves publicly, but ${answer.error}`);
      failed += 1;
    } else {
      console.log(
        `ok     ${name}: resolves publicly, and answers HTTPS with public trust (${answer.status})`,
      );
    }
  }
  return failed === 0 ? 0 : 1;
}

function refuses(address, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: address, port: Number(port) });
    let settled = false;
    const settle = (code, line) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      console.log(line);
      resolve(code);
    };
    const timer = setTimeout(
      () => settle(1, "failed the exposure gate kept a new connection open"),
      REFUSAL_WINDOW_MS,
    );
    socket.on("data", () => settle(1, "failed the exposure gate passed data on a new connection"));
    socket.on("end", () => settle(0, "ok     the exposure gate refuses a new connection"));
    socket.on("close", () => settle(0, "ok     the exposure gate refuses a new connection"));
    socket.on("error", (error) =>
      error?.code === "ECONNREFUSED" || error?.code === "ECONNRESET" || error?.code === "EPIPE"
        ? settle(0, "ok     the exposure gate refuses a new connection")
        : settle(1, `failed the exposure gate could not be reached (${classify(error)})`),
    );
  });
}

async function main(argv) {
  const [mode, ...rest] = argv;
  if (mode === "connector" && rest.length === 2 && net.isIPv4(rest[0]) && validPort(rest[1])) {
    return connector(rest[0], rest[1]);
  }
  if (mode === "refuses" && rest.length === 2 && net.isIPv4(rest[0]) && validPort(rest[1])) {
    return refuses(rest[0], rest[1]);
  }
  if (
    mode === "public" &&
    rest.length > 0 &&
    rest.length <= 3 &&
    rest.every((n) => HOST_NAME.test(n))
  ) {
    return publicCheck(rest);
  }
  console.log(
    "failed usage: tunnel-check.mjs connector <address> <port> | public <host name>... | refuses <address> <port>",
  );
  return 2;
}

if (process.argv[1]?.endsWith("tunnel-check.mjs")) {
  process.exit(await main(process.argv.slice(2)));
}
