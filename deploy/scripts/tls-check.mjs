// The installer's check of the installation's own TLS (ADR 0112 §8), run by deploy/ekklesia-install in
// a throwaway container from the installation's own image, after a server certificate was renewed or
// the installation CA's trust changed. It connects as the services' clients do and verifies each
// server's certificate by its name and its chain to the CA file it is given, alone: no public CA, and
// verification never turned off. Then it prints the SHA-256 fingerprint of the certificate the server
// presented, so the installer can tell that the server serves the certificate it renewed, not the one
// it had when it started.
//
//   node tls-check.mjs <CA file> <target>...
//
// A target is one of:
//   postgres:<host>:<port>        PostgreSQL's TLS (its SSLRequest first), the name <host>;
//   https:<host>:<port>           TLS straight away, the name <host>;
//   tls:<address>:<port>:<server name>
//                                 TLS straight away to an address, the name <server name>; a server
//                                 name that is an IPv4 address (an address-only trial, ADR 0125) is
//                                 verified as one and sent as no SNI (RFC 6066 has none for it);
//   socket:<path>:<server name>   TLS over a Unix socket, the name <server name>.
//
// One line per target, `ok <target> <fingerprint>` or `failed <target> <reason>`; exit 0 when every
// target passed. The reason is an error code, never a message: nothing printed carries an address,
// a certificate's contents or a path beyond the ones given.
import { readFileSync } from "node:fs";
import { connect as connectTcp, isIPv4 } from "node:net";
import { checkServerIdentity, connect as connectTls } from "node:tls";

const timeoutMs = 10_000;
// PostgreSQL's SSLRequest: length 8, then the code 80877103.
const sslRequest = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

const [caFile, ...targets] = process.argv.slice(2);
if (!caFile || targets.length === 0) {
  console.log("failed: usage: tls-check.mjs <CA file> <target>...");
  process.exit(2);
}
let ca;
try {
  ca = readFileSync(caFile, "utf8");
} catch {
  console.log("failed: the CA file could not be read");
  process.exit(2);
}

/** Resolves with the fingerprint of the certificate the server presented, after verification. */
function handshake(options) {
  return new Promise((resolve, reject) => {
    const socket = connectTls({ ...options, ca, rejectUnauthorized: true });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
    }, timeoutMs);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const fingerprint = socket.getPeerCertificate()?.fingerprint256;
      socket.destroy();
      if (typeof fingerprint === "string" && fingerprint.length > 0) resolve(fingerprint);
      else reject(Object.assign(new Error("no certificate"), { code: "NO_CERTIFICATE" }));
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    });
  });
}

/** PostgreSQL's TLS: the SSLRequest on a plain connection, an `S`, then the handshake on it. */
function postgres(host, port) {
  return new Promise((resolve, reject) => {
    const plain = connectTcp({ host, port });
    const timer = setTimeout(() => {
      plain.destroy();
      reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
    }, timeoutMs);
    plain.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    plain.once("connect", () => plain.write(sslRequest));
    plain.once("data", (answer) => {
      clearTimeout(timer);
      plain.removeAllListeners("error");
      if (answer.length !== 1 || answer[0] !== 0x53) {
        plain.destroy();
        reject(Object.assign(new Error("no TLS"), { code: "TLS_REFUSED" }));
        return;
      }
      handshake({ socket: plain, servername: host, host }).then(resolve, reject);
    });
  });
}

function check(target) {
  const match = /^(postgres|https):([a-z0-9.-]+):(\d{1,5})$/u.exec(target);
  if (match) {
    const [, kind, host, port] = match;
    return kind === "postgres"
      ? postgres(host, Number(port))
      : handshake({ host, port: Number(port), servername: host });
  }
  const named = /^tls:([0-9.]+|[a-z0-9.-]+):(\d{1,5}):([a-z0-9.-]+)$/u.exec(target);
  if (named) {
    const [, host, port, servername] = named;
    if (isIPv4(servername))
      return handshake({
        host,
        port: Number(port),
        checkServerIdentity: (_host, certificate) => checkServerIdentity(servername, certificate),
      });
    return handshake({ host, port: Number(port), servername });
  }
  const socket = /^socket:(\/[^:]+):([a-z0-9.-]+)$/u.exec(target);
  if (socket) {
    const [, path, servername] = socket;
    return handshake({ path, servername, host: servername });
  }
  return Promise.reject(Object.assign(new Error("target"), { code: "BAD_TARGET" }));
}

let failed = false;
for (const target of targets) {
  try {
    console.log(`ok ${target} ${await check(target)}`);
  } catch (error) {
    failed = true;
    const code =
      typeof error?.code === "string" && /^[A-Z0-9_]+$/u.test(error.code) ? error.code : "ERROR";
    console.log(`failed ${target} ${code}`);
  }
}
process.exit(failed ? 1 : 0);
