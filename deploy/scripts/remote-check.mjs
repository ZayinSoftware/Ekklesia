// remote-check.mjs: the installer's checks of `routing-remote`, the listener of a proxy on another machine
// (ADR 0104 §13; ADR 0114 §1, §3; slice S3a part 2c). The installer runs it in its own image, never on
// the listener itself:
//
//   node remote-check.mjs assert <client address>[,...]              <caddy.json on stdin
//       The configuration holds every property ADR 0114 §1 requires (remote-config.mjs's
//       assertRemoteConfig): the one the installer generated, or the one read back from the container.
//   node remote-check.mjs seen <client address>[,...]                 <the listener's log on stdin
//       What `verify` mode's access log shows: one line for each distinct peer address and client
//       certificate it accepted, `<address> <serial> <name>`. Exits 65 when any accepted connection came
//       from an address not in the list, printing `unlisted <address>` for each such address.
//   node remote-check.mjs handshake <address> <port> <server name>    (CHECK_CA_FILE, CHECK_CLIENT_CERT,
//                                                                       CHECK_CLIENT_KEY)
//       One TLS handshake, the server's certificate verified against CHECK_CA_FILE for the server name,
//       with the client certificate given (if any). Prints `accepted` or `refused`, and exits 0 either
//       way; 69 when nothing answered at all.
//
// Nothing printed carries a key, a certificate's content, or a response body. Addresses printed are
// the ones the listener's own log names, for the operator to compare with their machines.

import { readFileSync } from "node:fs";
import { connect } from "node:tls";
import { pathToFileURL } from "node:url";
import { assertRemoteConfig, RemoteConfigError, VERIFY_LOGGER } from "./remote-config.mjs";

const IPV4 =
  /^(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$/u;

export class RemoteCheckError extends Error {}

/** clientList: a comma-separated list of IPv4 addresses, sorted, or a RemoteCheckError. */
export function clientList(text) {
  const clients = String(text ?? "").split(",");
  if (clients.length === 0 || clients.some((client) => !IPV4.test(client))) {
    throw new RemoteCheckError("the client list must be IPv4 addresses, separated by commas");
  }
  return [...new Set(clients)].sort();
}

/** hexSerial: a certificate serial, decimal as Caddy logs it, in the lower-case hex openssl prints. */
export function hexSerial(decimal) {
  if (typeof decimal !== "string" || !/^[0-9]{1,80}$/u.test(decimal)) return "unknown";
  return BigInt(decimal).toString(16);
}

/**
 * seenConnections: from the verify listener's log lines, every distinct accepted peer and certificate,
 * and the peers that are not in the client list. Lines that are not the verify access log are ignored.
 */
export function seenConnections(lines, clients) {
  const listed = new Set(clients);
  const seen = new Map();
  const unlisted = new Set();
  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.logger !== `http.log.access.${VERIFY_LOGGER}`) continue;
    const address = entry?.request?.remote_ip;
    if (typeof address !== "string" || !IPV4.test(address)) {
      unlisted.add("an address that is not IPv4");
      continue;
    }
    const tls = entry.request.tls ?? {};
    const name =
      typeof tls.client_common_name === "string" &&
      /^[a-z0-9-]{1,40}$/u.test(tls.client_common_name)
        ? tls.client_common_name
        : "unnamed";
    const serial = hexSerial(tls.client_serial);
    seen.set(`${address} ${serial} ${name}`, { address, serial, name });
    if (!listed.has(address)) unlisted.add(address);
  }
  return { seen: [...seen.values()], unlisted: [...unlisted].sort() };
}

/** handshake: one TLS handshake; resolves `accepted`, `refused`, or `nothing` (no answer at all). */
export function handshake({ address, port, servername, ca, cert, key, timeoutMs = 10_000 }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    const socket = connect({
      host: address,
      port,
      servername,
      ca,
      ...(cert ? { cert, key } : {}),
      ALPNProtocols: ["http/1.1"],
      timeout: timeoutMs,
    });
    // At TLS 1.3 the server refuses a client certificate after the client's handshake is complete: a
    // refusal arrives as an alert, or as the connection ending, right after `secureConnect`. A request
    // and its first answer show acceptance.
    socket.on("secureConnect", () => {
      socket.write(`GET / HTTP/1.1\r\nHost: ${servername}\r\nConnection: close\r\n\r\n`);
    });
    socket.on("data", () => done("accepted"));
    socket.on("timeout", () => done("refused"));
    socket.on("end", () => done("refused"));
    socket.on("close", () => done("refused"));
    socket.on("error", (error) => {
      const code = String(error?.code ?? "");
      done(
        code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH"
          ? "nothing"
          : "refused",
      );
    });
  });
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv) {
  const [mode, ...rest] = argv;
  try {
    if (mode === "assert" && rest.length === 1) {
      let config;
      try {
        config = JSON.parse(await readStdin());
      } catch {
        process.stdout.write("failed: the configuration is not JSON\n");
        return 65;
      }
      assertRemoteConfig(config, clientList(rest[0]));
      process.stdout.write("ok\n");
      return 0;
    }
    if (mode === "seen" && rest.length === 1) {
      const { seen, unlisted } = seenConnections(
        (await readStdin()).split("\n"),
        clientList(rest[0]),
      );
      for (const { address, serial, name } of seen)
        process.stdout.write(`${address} ${serial} ${name}\n`);
      for (const address of unlisted) process.stdout.write(`unlisted ${address}\n`);
      return unlisted.length === 0 ? 0 : 65;
    }
    if (mode === "handshake" && rest.length === 3) {
      const [address, port, servername] = rest;
      if (!IPV4.test(address) || !/^[1-9][0-9]{0,4}$/u.test(port)) {
        process.stdout.write("failed: an IPv4 address and a port are required\n");
        return 64;
      }
      const file = (name) => (process.env[name] ? readFileSync(process.env[name]) : undefined);
      const result = await handshake({
        address,
        port: Number(port),
        servername,
        ca: file("CHECK_CA_FILE"),
        cert: file("CHECK_CLIENT_CERT"),
        key: file("CHECK_CLIENT_KEY"),
      });
      process.stdout.write(`${result === "nothing" ? "nothing answers" : result}\n`);
      return result === "nothing" ? 69 : 0;
    }
  } catch (error) {
    if (error instanceof RemoteConfigError || error instanceof RemoteCheckError) {
      process.stdout.write(`failed: ${error.message}\n`);
      return 65;
    }
    throw error;
  }
  process.stderr.write(
    "Usage: remote-check.mjs assert <addresses> | seen <addresses> | handshake <address> <port> <server name>\n",
  );
  return 64;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
