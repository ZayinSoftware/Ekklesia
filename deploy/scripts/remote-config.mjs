// remote-config.mjs: the configuration of `routing-remote`, the listener of a proxy on another machine
// (ADR 0104 §13, as ADR 0114 amends it; slice S3a part 2c). The installer runs it in its own image:
//
//   node remote-config.mjs <mode> <listen port> <client address>[,<client address>...]   <adapted JSON on stdin
//
// Its input is the routing service's own sites (the Caddyfile examples, as caddyfile_sites writes them,
// each served on the listener's port with the routing certificate), adapted to JSON by the pinned Caddy.
// Its output is the whole configuration the listener runs, built here rather than adapted, so that its
// TLS connection policies are exactly these (ADR 0114 §1):
//
//   - every policy matches one of the installation's host names (SNI) AND a peer address in the client
//     list, so an unlisted address is refused at the handshake, before any certificate is exchanged;
//   - every policy requires a client certificate that chains to the installation's client CA alone, and
//     is an exact pinned leaf, read from a folder of `*.pem` files;
//   - no policy lacks either: Caddy's Caddyfile adapter adds a catch-all policy without client
//     authentication, which this never writes;
//   - the first route of the server aborts a peer not in the list (defense in depth), ahead of every
//     other route: in JSON, routes run in the order given;
//   - X-Forwarded-For is trusted only from a listed peer, strictly, rightmost entry;
//   - HTTP/1.1 and HTTP/2 only (no HTTP/3 listener), a one-second grace period, no administration
//     endpoint, no persisted configuration, and no TLS session tickets.
//
// The modes:
//   open    the application's routes, for PROXY_CLIENTS;
//   verify  one route only, answering with the peer address the listener saw and the client
//           certificate's fingerprint, and an access log of every accepted request (ADR 0114 §3);
//   check   the verification container's: the application's routes, for the checker's own address
//           (ADR 0104 §13, "Readiness"; ADR 0114 §1). Never published.
//
// Inside the container the configuration, the client CA and the pins are the guard's copy in /run.

import { pathToFileURL } from "node:url";

export const ACTIVE_DIRECTORY = "/run/ekklesia-remote/active";
export const CLIENT_CA_FILE = `${ACTIVE_DIRECTORY}/client-ca.crt`;
export const PINS_FOLDER = `${ACTIVE_DIRECTORY}/pins`;
export const CERTIFICATE_TAG = "routing";
export const MODES = Object.freeze(["open", "verify", "check"]);
export const VERIFY_LOGGER = "verify";

const IPV4 =
  /^(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$/u;

export class RemoteConfigError extends Error {}

function fail(message) {
  throw new RemoteConfigError(message);
}

/** The adapted server: exactly one, listening on the port, every route matching host names. */
function adaptedServer(adapted, port) {
  const servers = adapted?.apps?.http?.servers;
  if (servers === null || typeof servers !== "object")
    fail("the adapted configuration has no server");
  const list = Object.values(servers);
  if (list.length !== 1) fail("the adapted configuration must hold exactly one server");
  const [server] = list;
  if (JSON.stringify(server.listen) !== JSON.stringify([`:${port}`])) {
    fail(`the adapted server must listen on :${port} alone`);
  }
  if (!Array.isArray(server.routes) || server.routes.length === 0)
    fail("the adapted server has no route");
  const hosts = [];
  for (const route of server.routes) {
    const matchers = route.match;
    if (!Array.isArray(matchers) || matchers.length !== 1)
      fail("every site route must match its host names");
    const names = matchers[0]?.host;
    if (!Array.isArray(names) || names.length === 0 || Object.keys(matchers[0]).length !== 1) {
      fail("every site route must match its host names alone");
    }
    hosts.push(...names);
  }
  return { routes: server.routes, hosts: [...new Set(hosts)].sort() };
}

/** The adapted routing certificate: exactly one pair of files. */
function adaptedCertificate(adapted) {
  const files = adapted?.apps?.tls?.certificates?.load_files;
  if (!Array.isArray(files) || files.length !== 1)
    fail("the adapted configuration must load exactly one certificate");
  const [{ certificate, key }] = files;
  if (typeof certificate !== "string" || typeof key !== "string")
    fail("the adapted certificate is incomplete");
  return { certificate, key };
}

/**
 * remoteConfig: the listener's whole configuration, as an object. Throws RemoteConfigError when the
 * adapted input is not the routing service's sites, or a parameter is not valid.
 */
export function remoteConfig(adapted, { mode, port, clients }) {
  if (!MODES.includes(mode)) fail(`the mode must be one of ${MODES.join(", ")}`);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) fail("the port must be a TCP port");
  if (!Array.isArray(clients) || clients.length === 0)
    fail("at least one client address is required");
  for (const client of clients) {
    if (typeof client !== "string" || !IPV4.test(client))
      fail("every client address must be an IPv4 address");
  }
  const peers = [...new Set(clients)].sort();
  const { routes, hosts } = adaptedServer(adapted, port);
  const { certificate, key } = adaptedCertificate(adapted);
  const unlisted = {
    match: [{ not: [{ remote_ip: { ranges: peers } }] }],
    handle: [{ handler: "static_response", abort: true }],
    terminal: true,
  };
  const verifyRoute = {
    match: [{ host: hosts }],
    handle: [
      {
        handler: "static_response",
        status_code: 200,
        headers: { "Content-Type": ["text/plain; charset=utf-8"], "Cache-Control": ["no-store"] },
        body: "peer {http.request.remote.host}\ncertificate sha256:{http.request.tls.client.fingerprint}\n",
      },
    ],
    terminal: true,
  };
  const server = {
    listen: [`:${port}`],
    protocols: ["h1", "h2"],
    routes: [unlisted, ...(mode === "verify" ? [verifyRoute] : routes)],
    tls_connection_policies: [
      {
        match: { sni: hosts, remote_ip: { ranges: peers } },
        certificate_selection: { any_tag: [CERTIFICATE_TAG] },
        client_authentication: {
          ca: { provider: "file", pem_files: [CLIENT_CA_FILE] },
          verifiers: [
            {
              verifier: "leaf",
              leaf_certs_loaders: [{ loader: "folder", folders: [PINS_FOLDER] }],
            },
          ],
          mode: "require_and_verify",
        },
      },
    ],
    automatic_https: { disable: true },
    trusted_proxies: { source: "static", ranges: peers.map((peer) => `${peer}/32`) },
    client_ip_headers: ["X-Forwarded-For"],
    trusted_proxies_strict: 1,
  };
  if (mode === "verify") server.logs = { default_logger_name: VERIFY_LOGGER };
  const config = {
    admin: { disabled: true, config: { persist: false } },
    ...(mode === "verify"
      ? {
          logging: {
            logs: {
              [VERIFY_LOGGER]: {
                writer: { output: "stdout" },
                encoder: { format: "json" },
                include: [`http.log.access.${VERIFY_LOGGER}`],
              },
            },
          },
        }
      : {}),
    apps: {
      http: { grace_period: "1s", servers: { remote: server } },
      tls: {
        certificates: { load_files: [{ certificate, key, tags: [CERTIFICATE_TAG] }] },
        session_tickets: { disabled: true },
      },
    },
  };
  assertRemoteConfig(config, peers);
  return config;
}

/**
 * assertRemoteConfig: the properties ADR 0114 §1 requires of any configuration the listener runs.
 * Checked on every configuration generated, and by the tests on what the generator writes.
 */
export function assertRemoteConfig(config, clients) {
  const peers = [...clients].sort();
  const servers = Object.values(config?.apps?.http?.servers ?? {});
  if (servers.length !== 1) fail("exactly one server");
  const [server] = servers;
  if (JSON.stringify(server.protocols) !== JSON.stringify(["h1", "h2"]))
    fail("HTTP/1.1 and HTTP/2 only");
  if (config?.admin?.disabled !== true || config?.admin?.config?.persist !== false) {
    fail("no administration endpoint and no persisted configuration");
  }
  if (config?.apps?.tls?.session_tickets?.disabled !== true) fail("no TLS session tickets");
  const policies = server.tls_connection_policies;
  if (!Array.isArray(policies) || policies.length === 0) fail("at least one TLS connection policy");
  for (const policy of policies) {
    const ranges = policy?.match?.remote_ip?.ranges;
    if (!Array.isArray(ranges) || JSON.stringify([...ranges].sort()) !== JSON.stringify(peers)) {
      fail("every TLS connection policy matches the client addresses");
    }
    if (!Array.isArray(policy?.match?.sni) || policy.match.sni.length === 0)
      fail("every TLS connection policy matches SNI");
    const authentication = policy.client_authentication;
    if (authentication?.mode !== "require_and_verify")
      fail("every TLS connection policy requires a client certificate");
    if (
      JSON.stringify(authentication?.ca) !==
      JSON.stringify({ provider: "file", pem_files: [CLIENT_CA_FILE] })
    ) {
      fail("every TLS connection policy trusts the client CA alone");
    }
    const verifiers = authentication?.verifiers;
    if (
      !Array.isArray(verifiers) ||
      verifiers.length !== 1 ||
      verifiers[0].verifier !== "leaf" ||
      JSON.stringify(verifiers[0].leaf_certs_loaders) !==
        JSON.stringify([{ loader: "folder", folders: [PINS_FOLDER] }])
    ) {
      fail("every TLS connection policy pins exact leaves");
    }
  }
  const [first] = server.routes ?? [];
  if (
    JSON.stringify(first?.match) !==
      JSON.stringify([{ not: [{ remote_ip: { ranges: peers } }] }]) ||
    first?.handle?.[0]?.abort !== true
  ) {
    fail("the first route aborts an unlisted peer");
  }
  if (
    server.trusted_proxies?.source !== "static" ||
    JSON.stringify(server.trusted_proxies?.ranges) !==
      JSON.stringify(peers.map((peer) => `${peer}/32`)) ||
    server.trusted_proxies_strict !== 1 ||
    JSON.stringify(server.client_ip_headers) !== JSON.stringify(["X-Forwarded-For"])
  ) {
    fail("X-Forwarded-For is trusted from the client addresses alone, strictly");
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv) {
  const [mode, port, clients] = argv;
  if (argv.length !== 3 || !/^[0-9]{1,5}$/u.test(port ?? "")) {
    process.stderr.write(
      "Usage: remote-config.mjs <open|verify|check> <port> <address>[,<address>...]\n",
    );
    return 64;
  }
  let adapted;
  try {
    adapted = JSON.parse(await readStdin());
  } catch {
    process.stderr.write("remote-config: the adapted configuration is not JSON\n");
    return 65;
  }
  try {
    const config = remoteConfig(adapted, { mode, port: Number(port), clients: clients.split(",") });
    process.stdout.write(`${JSON.stringify(config, null, "\t")}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof RemoteConfigError)) throw error;
    process.stderr.write(`remote-config: ${error.message}\n`);
    return 65;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
