// The installer's readiness check (ADR 0102 §7, slice S3a), run by deploy/ekklesia-install in a
// throwaway container from the installation's own image. It makes the requests a browser would, over
// HTTPS with the certificate verified, and checks what the application answers, not just that a
// proxy is up:
//
//   - the Dashboard's page, which must name the API's origin (ADR 0045's ekklesia-api-origin);
//   - the API's readiness, which includes its database.
//
// CHECK_API_ORIGIN and CHECK_DASHBOARD_ORIGIN are https origins (one origin in the same-origin
// topology). CHECK_ADDRESS, when set, sends every request to that address instead of resolving the
// host names: the proxy's own address on the installation's ingress network, for local readiness, or
// the address that an update tries the new release's proxy at. An installation reached by its address
// alone (ADR 0125) is asked there too, and its certificate verified for the address that it names.
// CHECK_CA_FILE, when set, is trusted besides the public CAs: a proxy whose certificate is issued by a
// private CA. Verification is never turned off.
//
// CHECK_PORT, when set, is the port every request goes to instead of 443: the routing service's tunnel
// listener and the exposure gate of PROXY=tunnel listen on 8443. The Host header then names the host
// alone, as the tunnel's connector sends it.
//
// CHECK_SOCKET, when set, sends every request over that Unix socket instead: the routing endpoint of
// PROXY=other, whose certificate the installation CA issues for the installation's host names. A proxy
// on that socket names its client, so CHECK_FORWARDED_FOR (an IP address) is sent as X-Forwarded-For,
// as such a proxy would send it.
//
// CHECK_CLIENT_CERT and CHECK_CLIENT_KEY, when set, are files holding a client certificate and its key,
// presented on every connection: the verification container of a proxy on another machine requires one
// (ADR 0104 §13, "Readiness"). Neither is ever printed.
//
// One line per check; exit 0 when all pass. Nothing printed carries a response body, a header value,
// or an address beyond the ones it was given.
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity, rootCertificates } from "node:tls";

const apiOrigin = required("CHECK_API_ORIGIN");
const dashboardOrigin = required("CHECK_DASHBOARD_ORIGIN");
const address = optional("CHECK_ADDRESS");
const caFile = optional("CHECK_CA_FILE");
const socketPath = optional("CHECK_SOCKET");
const forwardedFor = optional("CHECK_FORWARDED_FOR");
const port = optional("CHECK_PORT");
const clientCertFile = optional("CHECK_CLIENT_CERT");
const clientKeyFile = optional("CHECK_CLIENT_KEY");
if ((clientCertFile === undefined) !== (clientKeyFile === undefined)) {
  console.log("failed: CHECK_CLIENT_CERT and CHECK_CLIENT_KEY go together");
  process.exit(2);
}
const client = clientCertFile
  ? { cert: readFileSync(clientCertFile), key: readFileSync(clientKeyFile) }
  : undefined;
if (port !== undefined && !/^[1-9][0-9]{0,4}$/u.test(port)) {
  console.log("failed: CHECK_PORT must be a port number");
  process.exit(2);
}
if (forwardedFor !== undefined && !isIP(forwardedFor)) {
  console.log("failed: CHECK_FORWARDED_FOR must be an IP address");
  process.exit(2);
}
const ca = caFile ? [...rootCertificates, readFileSync(caFile, "utf8")] : undefined;
const timeoutMs = 10_000;

function optional(name) {
  return process.env[name] || undefined;
}

function required(name) {
  const value = process.env[name];
  if (!value || !/^https:\/\/[a-z0-9.-]+$/u.test(value)) {
    console.log(`failed: ${name} must be an https origin`);
    process.exit(2);
  }
  return value;
}

/** GET <url>: its status, content type, and up to 64 KiB of its body, which is never printed. */
function get(url) {
  return new Promise((resolve) => {
    const target = new URL(url);
    const options = {
      method: "GET",
      // Where it connects to. A `lookup` can't say this: Node never looks an address up.
      host: address ?? target.hostname,
      // An address (an address-only trial, ADR 0125) is verified as one, and sent as no SNI.
      ...(isIP(target.hostname) ? {} : { servername: target.hostname }),
      checkServerIdentity: (_host, certificate) =>
        checkServerIdentity(target.hostname, certificate),
      path: target.pathname,
      ...(port ? { port: Number(port) } : {}),
      headers: {
        accept: "text/html,application/json",
        origin: dashboardOrigin,
        ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
        // The host alone, without the port: as a browser sends it, and a tunnel's connector.
        host: target.hostname,
      },
      timeout: timeoutMs,
      ...(ca ? { ca } : {}),
      ...(client ?? {}),
      ...(socketPath ? { socketPath } : {}),
    };
    const req = request(options, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        if (body.length < 65_536) body += chunk;
      });
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          type: String(response.headers["content-type"] ?? ""),
          body,
        }),
      );
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (error) => resolve({ error: classify(error) }));
    req.end();
  });
}

/** A fixed description of why a request failed, never the error's own message. */
function classify(error) {
  const code = String(error?.code ?? "");
  if (error?.message === "timeout" || code === "ETIMEDOUT") return "no answer in time";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "the host name does not resolve";
  if (
    code === "ECONNREFUSED" ||
    code === "EHOSTUNREACH" ||
    code === "ENETUNREACH" ||
    code === "ENOENT"
  )
    return "nothing answers at that address";
  if (code === "EACCES") return "the endpoint refused access";
  if (code.startsWith("ERR_TLS") || code.includes("CERT") || code === "DEPTH_ZERO_SELF_SIGNED_CERT")
    return "the certificate could not be verified";
  return "the connection failed";
}

let failed = 0;
function report(ok, what, why) {
  if (ok) {
    console.log(`ok     ${what}`);
  } else {
    failed += 1;
    console.log(`failed ${what}: ${why}`);
  }
}

const page = await get(`${dashboardOrigin}/`);
// As apps/api/src/dashboard-host-assets.ts writes it, and the deploy smoke checks it.
const expected = `<meta content="${apiOrigin}" name="ekklesia-api-origin" />`;
if (page.error) {
  report(false, `the Dashboard at ${dashboardOrigin}`, page.error);
} else {
  report(
    page.status === 200 && page.type.startsWith("text/html") && page.body.includes(expected),
    `the Dashboard at ${dashboardOrigin}, naming the API's origin`,
    `it answered ${page.status} without the Dashboard's page`,
  );
}

const ready = await get(`${apiOrigin}/api/v1/health/ready`);
if (ready.error) {
  report(false, `the API's readiness at ${apiOrigin}`, ready.error);
} else {
  report(
    ready.status === 200 && ready.type.startsWith("application/json"),
    `the API's readiness at ${apiOrigin}, with its database`,
    `it answered ${ready.status}`,
  );
}

process.exit(failed === 0 ? 0 : 1);
