// TEST-ONLY. The installer suite's clients of a proxy on another machine's listener
// (scripts/test-installer.sh, "A proxy on another machine"; ADR 0104 §13, ADR 0114). It runs in the
// installation's own image, as root, in a stand-in source's network namespace: a container on the
// listener's network holding the stand-in address the test gives it, so the listener sees exactly that
// address. Certificates and keys are read from /check (the installation CA at /check/ca.crt, the
// client's at /check/client.crt and /check/client.key), and nothing of them is printed.
//
//   node remote-streams.mjs get <address> <port> <host name> [<X-Forwarded-For>]
//       One request for /, with the client certificate; prints the answer's body on one line, or
//       "error <code>" when the connection or handshake failed.
//   node remote-streams.mjs hold <address> <port> <host name>
//       Two keep-alive sessions, each with a request answered, and one TLS connection idle after its
//       handshake, all with the client certificate; prints "established 3". Then it waits until every
//       one has ended, printing "ended <ms>", the system clock's milliseconds when the last ended,
//       which the suite compares with its own; or "timeout" after 60 s.

import { readFileSync } from "node:fs";
import https from "node:https";
import tls from "node:tls";

const HOLD_LIMIT_MS = 60_000;

const [mode, address, port, servername, forwarded] = process.argv.slice(2);
const credentials = {
  ca: readFileSync("/check/ca.crt"),
  cert: readFileSync("/check/client.crt"),
  key: readFileSync("/check/client.key"),
};

function get() {
  const request = https.request(
    {
      host: address,
      port: Number(port),
      servername,
      path: "/",
      headers: { host: servername, ...(forwarded ? { "x-forwarded-for": forwarded } : {}) },
      timeout: 10_000,
      ...credentials,
    },
    (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("end", () => console.log(body.trim().replace(/\s*\n\s*/gu, " | ")));
    },
  );
  request.on("timeout", () =>
    request.destroy(Object.assign(new Error("timeout"), { code: "TIMEOUT" })),
  );
  request.on("error", (error) => console.log(`error ${error.code ?? "unknown"}`));
  request.end();
}

function hold() {
  let open = 0;
  let established = 0;
  const ended = () => {
    open -= 1;
    if (open === 0) {
      console.log(`ended ${Date.now()}`);
      process.exit(0);
    }
  };
  const connect = (session) => {
    open += 1;
    const socket = tls.connect({
      host: address,
      port: Number(port),
      servername,
      ALPNProtocols: ["http/1.1"],
      ...credentials,
    });
    let answered = !session;
    socket.on("secureConnect", () => {
      if (session) {
        socket.write(
          `GET /api/v1/health/ready HTTP/1.1\r\nHost: ${servername}\r\nConnection: keep-alive\r\n\r\n`,
        );
      } else {
        established += 1;
        if (established === 3) console.log("established 3");
      }
    });
    socket.on("data", () => {
      if (answered) return;
      answered = true;
      established += 1;
      if (established === 3) console.log("established 3");
    });
    socket.on("error", () => {});
    socket.on("close", ended);
  };
  connect(true);
  connect(true);
  connect(false);
  setTimeout(() => {
    console.log("timeout");
    process.exit(1);
  }, HOLD_LIMIT_MS).unref();
}

if (mode === "get") get();
else if (mode === "hold") hold();
else {
  console.log("failed: unknown mode");
  process.exit(64);
}
