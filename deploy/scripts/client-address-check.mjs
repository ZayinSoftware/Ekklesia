// client-address-check.mjs: the managed proxy's attended client-address check (ADR 0112 §2, ADR 0126),
// run by deploy/ekklesia-install in a throwaway container from the installation's own image, never in
// the routing service itself:
//
//   node client-address-check.mjs probe <host name> <address> <path>         (CHECK_CA_FILE)
//       GET https://<host name><path>, sent to <address> port 443, its certificate verified for the host
//       name against the public roots and CHECK_CA_FILE when it is set. Prints `peer <IPv4 address>`,
//       the address the check route says it saw, and exits 0; otherwise `failed <reason>` and 69.
//   node client-address-check.mjs seen <path>             <the routing service's output on stdin
//       Every distinct address the check route's access log shows a request for exactly <path> from,
//       one per line, in the order first seen. Every other line, and any other path, is ignored.
//
// Nothing printed carries a header, a certificate or a body other than the check route's one fixed
// answer. Verification is never turned off.

import { readFileSync } from "node:fs";
import { request } from "node:https";
import { isIP } from "node:net";
import { rootCertificates } from "node:tls";
import { pathToFileURL } from "node:url";

/** The access log the check route alone writes (the installer's Caddyfile names it). */
export const CHECK_LOGGER = "http.log.access.ekklesia-client-address";
/** The check address's path: this prefix, then the one-time token (32 lower-case hex digits). */
export const CHECK_PATH = /^\/\.well-known\/ekklesia-client-address\/[0-9a-f]{32}$/u;

const IPV4 =
  /^(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$/u;
const HOST_NAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const MOST_BYTES = 256;

/** peerFrom: the address in the check route's answer, `peer <IPv4 address>`, or undefined. */
export function peerFrom(body) {
  const match = /^peer ([0-9.]{7,15})\n?$/u.exec(String(body ?? ""));
  return match && IPV4.test(match[1]) ? match[1] : undefined;
}

/**
 * seenAddresses: from the routing service's output, every distinct address the check route's access
 * log shows a request for exactly `path` from, answered 200, in the order first seen.
 */
export function seenAddresses(lines, path) {
  const seen = [];
  for (const line of lines) {
    if (!line.startsWith("{")) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.logger !== CHECK_LOGGER || entry.status !== 200) continue;
    const address = entry.request?.remote_ip;
    if (entry.request?.uri !== path || typeof address !== "string" || !IPV4.test(address)) continue;
    if (!seen.includes(address)) seen.push(address);
  }
  return seen;
}

/**
 * probe: the check route's answer, through the listener at `address` (port 443; another only in this
 * file's tests), its certificate verified for `host`.
 */
export function probe({ host, address, path, ca, port = 443, timeoutMs = 10_000 }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = request(
      {
        host: address,
        port,
        path,
        method: "GET",
        // The certificate is verified for the host name; an address-only trial's host is its address.
        servername: isIP(host) ? undefined : host,
        headers: { host },
        ca: ca === undefined ? undefined : [...rootCertificates, ca],
        rejectUnauthorized: true,
        agent: false,
        timeout: timeoutMs,
      },
      (response) => {
        const chunks = [];
        let bytes = 0;
        response.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes <= MOST_BYTES) chunks.push(chunk);
        });
        response.on("end", () => {
          if (response.statusCode !== 200)
            return finish({ failed: `status ${response.statusCode}` });
          const peer =
            bytes <= MOST_BYTES ? peerFrom(Buffer.concat(chunks).toString("utf8")) : undefined;
          finish(peer ? { peer } : { failed: "not the check route's answer" });
        });
        response.on("error", () => finish({ failed: "the answer ended early" }));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      finish({ failed: "timeout" });
    });
    req.on("error", (error) => {
      const code = error?.code ?? "";
      if (code === "ECONNREFUSED") return finish({ failed: "refused" });
      if (/CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|HOSTNAME/u.test(code)) {
        return finish({ failed: "the certificate does not hold" });
      }
      finish({ failed: "no answer" });
    });
    req.end();
  });
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv) {
  const [mode, ...rest] = argv;
  if (mode === "probe" && rest.length === 3) {
    const [host, address, path] = rest;
    if (
      !(HOST_NAME.test(host) || IPV4.test(host)) ||
      !IPV4.test(address) ||
      !CHECK_PATH.test(path)
    ) {
      process.stdout.write(
        "failed: a host name, an IPv4 address and the check's path are required\n",
      );
      return 64;
    }
    const caFile = process.env.CHECK_CA_FILE;
    const result = await probe({
      host,
      address,
      path,
      ca: caFile ? readFileSync(caFile, "utf8") : undefined,
    });
    if (result.peer === undefined) {
      process.stdout.write(`failed ${result.failed}\n`);
      return 69;
    }
    process.stdout.write(`peer ${result.peer}\n`);
    return 0;
  }
  if (mode === "seen" && rest.length === 1 && CHECK_PATH.test(rest[0])) {
    for (const address of seenAddresses((await readStdin()).split("\n"), rest[0])) {
      process.stdout.write(`${address}\n`);
    }
    return 0;
  }
  process.stderr.write(
    "Usage: client-address-check.mjs probe <host name> <address> <path> | seen <path>\n",
  );
  return 64;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2));
}
