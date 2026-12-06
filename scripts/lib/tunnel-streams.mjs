// TEST-ONLY. The installer suite's measurements through a tunnel's exposure gate
// (scripts/test-installer.sh, "An existing Cloudflare Tunnel"; ADR 0109 §8 and §10, ADR 0113 §5). It runs
// in the installation's own image, as node, and prints no secret.
//
//   node tunnel-streams.mjs prepare
//       On the installation's ingress network, with S3_ACCESS_KEY, S3_SECRET_KEY and STORAGE_HOSTNAME:
//       puts a 32 MiB object in object storage with Core's own provider, as the API does, and prints
//       the path of a signed URL that reads it for an hour.
//   node tunnel-streams.mjs hold <gate address> <port> <host name> <storage host name> <signed path> <lease file> <all|gate>
//       In the gate's network namespace, standing where the connector stands: opens two keep-alive
//       sessions and a download it reads slowly, each through the gate, verified against the
//       installation CA (/check/ca.crt), and prints "established <ms> <n>". Then, every 25 ms, it
//       counts the namespace's established TCP connections: the gate's own (from the connector, and to
//       the routing service) and this process's, to the gate. It prints "connections <the gate's> <its
//       own> <ms>" when a count changes, and "renewed <ms>" when the guard's lease file changes. It ends
//       when none (with `gate`, none of the gate's own) has been established for a second, printing
//       "ended <ms>", the first moment none was; or after 40 s, printing "timeout". Times are the system
//       clock's milliseconds, which the suite compares with its own.
//
//       `gate` is for a gate that dies, killed by its watchdog: the kernel closes a dead process's
//       sockets without a reset, so what the gate had queued for this process's stalled download stays
//       queued ahead of the end, here, in a namespace this process keeps alive. A real connector is in
//       a namespace of its own, which the dead gate's container no longer reaches at all.
//
// The gate carries bytes, not messages: a held keep-alive session is what a WebSocket or an SSE stream
// is to it. tests/tunnel-exposure.test.ts proves the real gate ends a WebSocket, an SSE stream and a
// download, each as such; this proves the deployed gate ends what it carries, within its bounds.

import { readFileSync } from "node:fs";
import tls from "node:tls";

const HOLD_LIMIT_MS = 40_000;
const QUIET_MS = 1_000;
const POLL_MS = 25;

function fail(message) {
  console.log(`failed ${message}`);
  process.exit(1);
}

function required(name) {
  const value = process.env[name];
  if (!value) fail(`${name} is not set`);
  return value;
}

async function prepare() {
  const { createS3StorageProvider, createStorageProviderConfig } = await import(
    "/opt/ekklesia/core/dist/storage/index.js"
  );
  const provider = createS3StorageProvider(
    createStorageProviderConfig(
      {
        accessKey: required("S3_ACCESS_KEY"),
        bucketPrefix: "ekklesia-tunnel-test",
        deliveryEndpoint: `https://${required("STORAGE_HOSTNAME")}`,
        endpoint: "https://object-storage:8443",
        forcePathStyle: true,
        region: "us-east-1",
        secretKey: required("S3_SECRET_KEY"),
      },
      { environment: "production" },
    ),
  );
  const bucket = "ekklesia-tunnel-test-streams";
  const body = new Uint8Array(32 * 1024 * 1024);
  await provider.ensureBucket(bucket);
  await provider.put(bucket, "download.bin", body, {
    contentLength: body.byteLength,
    contentType: "application/octet-stream",
  });
  const url = new URL(
    (await provider.createReadUrl(bucket, "download.bin", { expiresInSeconds: 3600 })).url,
  );
  console.log(`${url.pathname}${url.search}`);
}

/** An IPv4 address and port as /proc/net/tcp writes them: the address's bytes reversed, in hex. */
function procAddress(address, port) {
  const bytes = address
    .split(".")
    .map((part) => Number(part).toString(16).toUpperCase().padStart(2, "0"));
  return `${bytes.reverse().join("")}:${port.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** Established TCP connections in this network namespace: the gate's own (accepted on <port>, or made
 * to <port> elsewhere, the routing service's) and this process's, made to the gate. */
function established(address, port) {
  const gate = procAddress(address, port);
  const suffix = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
  const counts = { gate: 0, own: 0 };
  for (const line of readFileSync("/proc/net/tcp", "utf8").split("\n").slice(1)) {
    const [, local = "", remote = "", state] = line.trim().split(/\s+/u);
    if (state !== "01") continue;
    if (remote === gate) counts.own += 1;
    else if (local.endsWith(suffix) || remote.endsWith(suffix)) counts.gate += 1;
  }
  return counts;
}

/** A TLS connection to the gate as the connector makes one, and an HTTP/1.1 request on it; resolves
 * once the response has begun, and leaves the connection open. */
function open(address, port, host, path, ca, slow) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: address,
      port,
      servername: host,
      ca,
      ALPNProtocols: ["http/1.1"],
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`no answer for ${host}`));
    }, 15_000);
    socket.once("secureConnect", () => {
      socket.write(`GET ${path} HTTP/1.1\r\nhost: ${host}\r\nconnection: keep-alive\r\n\r\n`);
    });
    socket.once("data", (chunk) => {
      clearTimeout(timer);
      const status = /^HTTP\/1\.1 (\d{3})/u.exec(chunk.toString("latin1"))?.[1];
      if (status !== "200") {
        socket.destroy();
        reject(new Error(`${host}${path.split("?")[0]} answered ${status ?? "something else"}`));
        return;
      }
      if (slow) {
        // Read a little every 200 ms: the download stays in progress, held back by its own window.
        socket.pause();
        const trickle = setInterval(() => {
          const piece = socket.read(16 * 1024);
          if (piece === null && socket.destroyed) clearInterval(trickle);
        }, 200);
        socket.once("close", () => clearInterval(trickle));
      } else {
        socket.resume();
      }
      resolve(socket);
    });
    // Ended by the gate, a connection may be reset: that is the end being measured, never a failure.
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function hold([address, portText, host, storageHost, signedPath, leaseFile, scope]) {
  if (!address || !portText || !host || !storageHost || !signedPath || !leaseFile) {
    fail(
      "usage: hold <gate address> <port> <host name> <storage host name> <signed path> <lease file> <all|gate>",
    );
  }
  if (scope !== "all" && scope !== "gate") fail("the scope must be all or gate");
  const port = Number(portText);
  const ca = readFileSync("/check/ca.crt");
  try {
    await Promise.all([
      open(address, port, host, "/api/v1/health/ready", ca, false),
      open(address, port, host, "/api/v1/health/ready", ca, false),
      open(address, port, storageHost, signedPath, ca, true),
    ]);
  } catch (error) {
    fail(`the streams could not be opened through the gate: ${error.message}`);
  }
  const lease = () => {
    try {
      return readFileSync(leaseFile, "utf8");
    } catch {
      return "";
    }
  };
  const measured = (counts) => (scope === "gate" ? counts.gate : counts.gate + counts.own);
  let counts = established(address, port);
  let seen = lease();
  const started = Date.now();
  console.log(`established ${started} ${counts.gate + counts.own}`);
  let none = measured(counts) === 0 ? started : 0;
  const timer = setInterval(() => {
    const now = Date.now();
    const current = lease();
    if (current !== seen) {
      seen = current;
      console.log(`renewed ${now}`);
    }
    const next = established(address, port);
    if (next.gate !== counts.gate || next.own !== counts.own) {
      if (measured(next) === 0 && measured(counts) !== 0) none = now;
      counts = next;
      console.log(`connections ${counts.gate} ${counts.own} ${now}`);
    }
    if (measured(counts) === 0 && now - none >= QUIET_MS) {
      clearInterval(timer);
      console.log(`ended ${none}`);
      process.exit(0);
    }
    if (now - started > HOLD_LIMIT_MS) {
      clearInterval(timer);
      console.log("timeout");
      process.exit(1);
    }
  }, POLL_MS);
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "prepare") {
  await prepare().catch((error) => fail(`the object could not be prepared: ${error.message}`));
} else if (mode === "hold") {
  await hold(rest);
} else {
  fail("usage: tunnel-streams.mjs prepare | hold ...");
}
