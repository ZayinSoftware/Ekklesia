import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { type AddressInfo, createServer as createTcpServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  httpsRangeTransport,
  RANGE_RESPONSE_MAX_BYTES,
  RANGE_USER_AGENT,
  readRangeAnswer,
} from "../src/password-breach/index.js";
import { PROBE_PREFIX, probePasswordBreachCheck } from "../src/password-breach/probe.js";

/**
 * The breach check's dedicated HTTPS client (ADR 0101 §6) against a real local HTTPS server: what it
 * sends, the bounds it holds, and the one cause class every failure becomes. The certificate is
 * made by `openssl` for this run only, in a temporary directory, and never committed.
 */

let directory: string;
let ca: string;
let server: Server;
let base: string;
const seen: { url: string; headers: IncomingMessage["headers"] }[] = [];
let respond: (request: IncomingMessage, response: ServerResponse) => void = (_, response) =>
  response.end("");
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "breach-client-"));
  // A throwaway certificate for 127.0.0.1, trusted only by these tests.
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      join(directory, "key.pem"),
      "-out",
      join(directory, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  ca = readFileSync(join(directory, "cert.pem"), "utf8");
  server = createServer(
    { cert: ca, key: readFileSync(join(directory, "key.pem")) },
    (request, response) => {
      seen.push({ headers: request.headers, url: request.url ?? "" });
      respond(request, response);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.on("unhandledRejection", onUnhandled);
});

afterAll(async () => {
  process.off("unhandledRejection", onUnhandled);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(directory, { force: true, recursive: true });
});

function lookup(path: string, signal = new AbortController().signal) {
  return httpsRangeTransport({ ca })(new URL(`${base}${path}`), signal);
}

describe("what the client sends (ADR 0101 §6)", () => {
  it("asks GET <base>/range/<prefix> with padding and the product's User-Agent, and nothing else", async () => {
    seen.length = 0;
    respond = (_, response) => response.end(`${"A".repeat(35)}:2\r\n${"B".repeat(35)}:0`);
    expect(await lookup("/range/ABCDE")).toEqual({
      body: `${"A".repeat(35)}:2\r\n${"B".repeat(35)}:0`,
      kind: "answered",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("/range/ABCDE");
    expect(seen[0]?.headers["add-padding"]).toBe("true");
    expect(seen[0]?.headers["user-agent"]).toBe(RANGE_USER_AGENT);
    // No keep-alive: each request closes its own connection, so nothing keeps a host command open.
    expect(seen[0]?.headers.connection).toBe("close");
    expect(Object.keys(seen[0]?.headers ?? {}).sort()).toEqual([
      "accept",
      "add-padding",
      "connection",
      "host",
      "user-agent",
    ]);
  });

  it("refuses anything but HTTPS without sending a request", async () => {
    seen.length = 0;
    const result = await httpsRangeTransport({ ca })(
      new URL(`${base.replace("https", "http")}/range/ABCDE`),
      new AbortController().signal,
    );
    expect(result).toEqual({ cause: "invalid-response", kind: "failed" });
    expect(seen).toHaveLength(0);
  });
});

describe("the bounds, and one cause class for every failure (ADR 0101 §6)", () => {
  it("follows no redirect: it is an invalid answer, and the target is never asked", async () => {
    seen.length = 0;
    respond = (_, response) => {
      response.writeHead(302, { location: `${base}/elsewhere` });
      response.end();
    };
    expect(await lookup("/range/ABCDE")).toEqual({ cause: "invalid-response", kind: "failed" });
    expect(seen.map((entry) => entry.url)).toEqual(["/range/ABCDE"]);
  });

  it("treats a 503 as an invalid answer", async () => {
    respond = (_, response) => {
      response.writeHead(503);
      response.end("Service Unavailable");
    };
    expect(await lookup("/range/ABCDE")).toEqual({ cause: "invalid-response", kind: "failed" });
  });

  it("reads at most 1 MiB: a larger answer is invalid, and the rest isn't read", async () => {
    respond = (_, response) => {
      const line = `${"C".repeat(35)}:1\r\n`;
      const chunk = line.repeat(Math.ceil((64 * 1024) / line.length));
      let sent = 0;
      const write = () => {
        while (sent < 4 * RANGE_RESPONSE_MAX_BYTES) {
          sent += chunk.length;
          if (!response.write(chunk)) {
            response.once("drain", write);
            return;
          }
        }
        response.end();
      };
      response.on("error", () => undefined);
      write();
    };
    expect(await lookup("/range/ABCDE")).toEqual({ cause: "invalid-response", kind: "failed" });
  });

  it("is a timeout when the caller's deadline passes, even with a body still trickling in", async () => {
    respond = (_, response) => {
      response.writeHead(200);
      const timer = setInterval(() => response.write(`${"D".repeat(35)}:1\r\n`), 20);
      response.on("close", () => clearInterval(timer));
    };
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    const started = performance.now();
    expect(await lookup("/range/ABCDE", controller.signal)).toEqual({
      cause: "timeout",
      kind: "failed",
    });
    // Ended by the deadline, with a wide margin: never by the server finishing.
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("is unavailable when nothing answers, or the certificate isn't trusted", async () => {
    const closed = await new Promise<number>((resolve) => {
      const probe = createServer({ cert: ca, key: readFileSync(join(directory, "key.pem")) });
      probe.listen(0, "127.0.0.1", () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
      });
    });
    expect(
      await httpsRangeTransport({ ca })(
        new URL(`https://127.0.0.1:${closed}/range/ABCDE`),
        new AbortController().signal,
      ),
    ).toEqual({ cause: "unavailable", kind: "failed" });
    respond = (_, response) => response.end("");
    expect(
      await httpsRangeTransport()(new URL(`${base}/range/ABCDE`), new AbortController().signal),
    ).toEqual({ cause: "unavailable", kind: "failed" });
  });

  it("is a timeout when a server accepts the connection and never answers the handshake", async () => {
    const sockets: Socket[] = [];
    const silent = createTcpServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const { port } = silent.address() as AddressInfo;
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    try {
      expect(
        await httpsRangeTransport({ ca })(
          new URL(`https://127.0.0.1:${port}/range/ABCDE`),
          controller.signal,
        ),
      ).toEqual({ cause: "timeout", kind: "failed" });
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise((resolve) => silent.close(resolve));
    }
  });

  it("absorbs a cancelled request's late errors: no unhandled rejection, no output", async () => {
    unhandled.length = 0;
    respond = (request) => {
      // Hold, then drop the connection after the client has given up.
      setTimeout(() => request.socket.destroy(), 200);
    };
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    expect(await lookup("/range/ABCDE", controller.signal)).toEqual({
      cause: "timeout",
      kind: "failed",
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(unhandled).toEqual([]);
  });

  it("returns only the cause class: no URL, prefix, header, or raw error leaves it", async () => {
    respond = (_, response) => {
      response.writeHead(500, { "x-detail": "secret-detail" });
      response.end("upstream secret-detail at /range/ABCDE");
    };
    const result = await lookup("/range/ABCDE");
    expect(result).toEqual({ cause: "invalid-response", kind: "failed" });
    expect(JSON.stringify(result)).not.toMatch(/ABCDE|secret-detail|127\.0\.0\.1/u);
  });
});

describe("reading a padded answer (ADR 0101 §6)", () => {
  const wanted = new Set(["A".repeat(35), "B".repeat(35)]);

  it("takes count 0 lines as padding, in any order, LF or CRLF", () => {
    const body = [`${"F".repeat(35)}:0`, `${"B".repeat(35)}:7`, `${"A".repeat(35)}:0`].join("\r\n");
    expect([...(readRangeAnswer(body, wanted) ?? [])]).toEqual(["B".repeat(35)]);
    expect([...(readRangeAnswer(body.replaceAll("\r\n", "\n"), wanted) ?? [])]).toEqual([
      "B".repeat(35),
    ]);
  });

  it.each([
    ["an empty answer", ""],
    ["a lower-case suffix", `${"a".repeat(35)}:1`],
    ["a short suffix", `${"A".repeat(34)}:1`],
    ["a missing count", `${"A".repeat(35)}:`],
    ["an HTML page", "<html>Service Unavailable</html>"],
  ])("refuses %s as invalid", (_, body) => {
    expect(readRangeAnswer(body, wanted)).toBeUndefined();
  });
});

describe("Doctor's probe (ADR 0101 §7)", () => {
  it("asks for a fixed prefix, derived from no password, and reports reachability only", async () => {
    seen.length = 0;
    respond = (_, response) => response.end(`${"E".repeat(35)}:0`);
    const setting = { mode: "on", rangeBase: base, service: "local-range-server" } as const;
    expect(await probePasswordBreachCheck(setting, httpsRangeTransport({ ca }))).toBe("reachable");
    expect(seen.map((entry) => entry.url)).toEqual([`/range/${PROBE_PREFIX}`]);
    respond = (_, response) => {
      response.writeHead(503);
      response.end();
    };
    expect(await probePasswordBreachCheck(setting, httpsRangeTransport({ ca }))).toBe(
      "invalid-response",
    );
  });
});
