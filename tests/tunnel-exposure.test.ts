import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chownSync, promises as fsPromises, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { endianness, tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classify, readiness } from "../deploy/scripts/tunnel-check.mjs";
import { createGate, type Gate } from "../deploy/scripts/tunnel-gate.mjs";
import { createGuard, identifierDigest } from "../deploy/scripts/tunnel-guard.mjs";
import {
  EVALUATION_BOUND_MS,
  evaluateState,
  FORMATS,
  formatRecord,
  LEASE_EXPIRY_MS,
  LeaseObserver,
  parseRecord,
  type StateFileSystem,
} from "../deploy/scripts/tunnel-state.mjs";
import { repositoryRoot } from "./release-test-support.ts";

// The tunnel's exposure enforcement (ADR 0109 §7-§8, ADR 0113; slice S3a part 2b): the state both the
// guard and the gate evaluate, the gate on the data path, the guard and its lease, and the gate's
// watchdog. The bounds are measured with the production timings, and printed.

const scripts = path.join(repositoryRoot, "deploy", "scripts");
const INSTALLATION = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const OTHER_INSTALLATION = "11111111-2222-3333-4444-555555555555";
const CLOSED_BOUND_MS = 2_000;
const GUARD_BOUND_MS = 12_000;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function temporary(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-tunnel-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Written as the installer and the guard write: a temporary name, then a rename. */
async function atomically(file: string, content: string): Promise<void> {
  await writeFile(`${file}.next`, content);
  await rename(`${file}.next`, file);
}

function record(kind: keyof typeof FORMATS, values: Record<string, string>): string {
  return formatRecord(FORMATS[kind], values);
}

function failure(code: string): Error {
  return Object.assign(new Error(`${code} (test)`), { code });
}

/** node:fs/promises, with a fault injected into the calls the test chooses. */
function faulty(faults: { readdir?: () => Promise<never>; lstat?: () => Promise<never> }) {
  return {
    readdir: (p: string) => (faults.readdir ? faults.readdir() : fsPromises.readdir(p)),
    lstat: (p: string) => (faults.lstat ? faults.lstat() : fsPromises.lstat(p)),
    open: (p: string, flags: number | string) => fsPromises.open(p, flags),
    stat: (p: string, options?: { bigint: boolean }) => fsPromises.stat(p, options),
  } as unknown as StateFileSystem;
}

describe("the exposure state: open only on a valid clearance and a genuinely absent fence (ADR 0109 §8)", () => {
  const expected = { installation: INSTALLATION, generation: "3" };
  const clear = record("clearance", expected);

  async function stateWith(files: Record<string, string>): Promise<string> {
    const directory = path.join(await temporary(), "state");
    await mkdir(directory);
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(directory, name), content);
    }
    return directory;
  }

  it("is open with this installation's clearance for this generation and no fence, and closed otherwise", async () => {
    const open = await evaluateState({ directory: await stateWith({ clear }), expected });
    expect(open).toEqual({ open: true, reason: "the clearance is valid and the fence is absent" });
    const cases: [string, Record<string, string>, typeof expected | null, RegExp][] = [
      ["no clearance", {}, expected, /no readable clearance \(ENOENT\)/u],
      [
        "a corrupt clearance",
        { clear: "format=ekklesia-tunnel-clearance\n" },
        expected,
        /not a valid record/u,
      ],
      [
        "a clearance of another installation",
        { clear: record("clearance", { ...expected, installation: OTHER_INSTALLATION }) },
        expected,
        /another installation/u,
      ],
      [
        "a clearance of another generation",
        { clear: record("clearance", { ...expected, generation: "2" }) },
        expected,
        /another generation/u,
      ],
      [
        "the fence, with a valid clearance",
        { clear, fence: "fenced" },
        expected,
        /fence is present/u,
      ],
      ["nothing valid to compare with", { clear }, null, /nothing valid to compare/u],
    ];
    for (const [what, files, against, reason] of cases) {
      const result = await evaluateState({ directory: await stateWith(files), expected: against });
      expect(result.open, what).toBe(false);
      expect(result.reason, what).toMatch(reason);
    }
  });

  it("reads any failure to look the fence up, or to read the directory, as closed: only ENOENT is absent", async () => {
    const directory = await stateWith({ clear });
    for (const errorCode of ["EACCES", "EIO", "ESTALE", "ENOTCONN"]) {
      const fence = await evaluateState({
        directory,
        expected,
        fs: faulty({ lstat: () => Promise.reject(failure(errorCode)) }),
      });
      expect(fence).toEqual({
        open: false,
        reason: `the fence's lookup failed (${errorCode}), which counts as present`,
      });
      const listing = await evaluateState({
        directory,
        expected,
        fs: faulty({ readdir: () => Promise.reject(failure(errorCode)) }),
      });
      expect(listing).toEqual({
        open: false,
        reason: `the state directory cannot be read (${errorCode})`,
      });
    }
    const missing = await evaluateState({ directory: path.join(directory, "gone"), expected });
    expect(missing).toEqual({ open: false, reason: "the state directory cannot be read (ENOENT)" });
    // A fence that is a directory, or a link, is present too.
    await mkdir(path.join(directory, "fence"));
    expect((await evaluateState({ directory, expected })).open).toBe(false);
  });

  it("accepts a record only in exactly its format", () => {
    const valid = record("lease", { ...expected, counter: "0123456789abcdef:7" });
    expect(parseRecord(FORMATS.lease, valid)).toEqual({
      ...expected,
      counter: "0123456789abcdef:7",
    });
    for (const text of [
      valid.slice(0, -1), // no final newline
      `${valid}extra=1\n`,
      valid.replace("version=1", "version=2"),
      valid.replace("format=ekklesia-tunnel-lease", "format=ekklesia-tunnel-clearance"),
      valid.replace("generation=3", "generation=03"),
      valid.replace(INSTALLATION, INSTALLATION.toUpperCase()),
      valid.replace(":7", ":x"),
      `x${"=".repeat(2000)}\n`,
    ]) {
      expect(parseRecord(FORMATS.lease, text)).toBeNull();
    }
    expect(() => formatRecord(FORMATS.gate, { installation: "nope", generation: "1" })).toThrow();
  });
});

describe("the guard's lease, by the gate's own monotonic clock (ADR 0109 §8)", () => {
  const expected = { installation: INSTALLATION, generation: "1" };
  const lease = (counter: number) => ({ ...expected, counter: `0123456789abcdef:${counter}` });

  it("counts only a change of the counter after the first read, and expires 10 s after the last", () => {
    const observer = new LeaseObserver();
    observer.observe(lease(1), 0);
    // A lease left by a guard that has since failed opens nothing: the first read is a starting point.
    expect(observer.current(expected, 0)).toBe(false);
    observer.observe(lease(1), 500);
    expect(observer.current(expected, 500)).toBe(false);
    observer.observe(lease(2), 1_000);
    expect(observer.current(expected, 1_000)).toBe(true);
    expect(observer.current(expected, 1_000 + LEASE_EXPIRY_MS)).toBe(true);
    expect(observer.current(expected, 1_001 + LEASE_EXPIRY_MS)).toBe(false);
    // The same counter read again never extends it.
    observer.observe(lease(2), 9_000);
    expect(observer.current(expected, 1_001 + LEASE_EXPIRY_MS)).toBe(false);
    // A monotonic time before the renewal is never current.
    expect(observer.current(expected, 999)).toBe(false);
  });

  it("never lets a change of the system clock extend it", () => {
    vi.useFakeTimers();
    try {
      const observer = new LeaseObserver();
      observer.observe(lease(1), 0);
      observer.observe(lease(2), 100);
      vi.setSystemTime(new Date("2099-01-01T00:00:00Z"));
      expect(observer.current(expected, 100 + LEASE_EXPIRY_MS + 1)).toBe(false);
      vi.setSystemTime(new Date("1999-01-01T00:00:00Z"));
      expect(observer.current(expected, 100 + LEASE_EXPIRY_MS + 1)).toBe(false);
      expect(observer.current(expected, 200)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a lease naming another installation or generation", () => {
    const observer = new LeaseObserver();
    observer.observe({ ...lease(1), generation: "2" }, 0);
    observer.observe({ ...lease(2), generation: "2" }, 10);
    expect(observer.current(expected, 20)).toBe(false);
    observer.observe({ ...lease(3), installation: OTHER_INSTALLATION }, 30);
    expect(observer.current(expected, 40)).toBe(false);
    observer.observe(lease(4), 50);
    expect(observer.current(expected, 60)).toBe(true);
  });
});

// --- The gate, on real sockets ----------------------------------------------------------------------

/** The application behind the gate: an event stream, a long download and a WebSocket, none ending. */
const BODY_BYTES = 16 * 1024 * 1024;

async function application(): Promise<{ port: number }> {
  const server = http.createServer((request, response) => {
    const timers: NodeJS.Timeout[] = [];
    response.on("close", () => {
      for (const timer of timers) clearInterval(timer);
    });
    if (request.url === "/events") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      let n = 0;
      timers.push(setInterval(() => response.write(`data: ${n++}\n\n`), 100));
    } else if (request.url === "/download") {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      const chunk = Buffer.alloc(16_384, 1);
      timers.push(setInterval(() => response.write(chunk), 50));
    } else if (request.url === "/flood") {
      // As fast as the reader takes it: every buffer on the way fills once the reader stops.
      response.writeHead(200, { "content-type": "application/octet-stream" });
      const chunk = Buffer.alloc(65_536, 1);
      const pump = () => {
        while (!response.destroyed && response.write(chunk)) {}
        if (!response.destroyed) response.once("drain", pump);
      };
      pump();
    } else if (request.url?.startsWith("/body") === true) {
      // A whole response, then the connection closed, as a server does for `Connection: close`.
      const bytes = request.url === "/body/small" ? 65_536 : BODY_BYTES;
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(bytes),
        connection: "close",
      });
      response.end(Buffer.alloc(bytes, 7));
    } else {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
    }
  });
  server.on("upgrade", (request, socket) => {
    const key = String(request.headers["sec-websocket-key"] ?? "");
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    // A text frame ("ping") every 100 ms.
    const frame = Buffer.from([0x81, 0x04, 0x70, 0x69, 0x6e, 0x67]);
    const timer = setInterval(() => socket.write(frame), 100);
    socket.on("close", () => clearInterval(timer));
    socket.on("error", () => clearInterval(timer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { port: (server.address() as net.AddressInfo).port };
}

interface Stream {
  kind: string;
  bytes: number;
  closedAt: Promise<number>;
}

/** One long-lived connection through the gate: it records the bytes it receives and when it ends. */
function stream(port: number, kind: "events" | "download" | "websocket"): Stream {
  const socket = net.connect({ host: "127.0.0.1", port });
  const result: Stream = {
    kind,
    bytes: 0,
    closedAt: new Promise((resolve) => socket.on("close", () => resolve(performance.now()))),
  };
  socket.on("error", () => {});
  socket.on("data", (chunk: Buffer) => {
    result.bytes += chunk.length;
  });
  socket.on("connect", () => {
    if (kind === "websocket") {
      socket.write(
        "GET /ws HTTP/1.1\r\nHost: ekklesia.example.org\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
      );
    } else {
      socket.write(`GET /${kind} HTTP/1.1\r\nHost: ekklesia.example.org\r\n\r\n`);
    }
  });
  cleanups.push(() => {
    socket.destroy();
  });
  return result;
}

/** Whether a new connection through the gate is refused: closed without a byte. */
function refused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let data = false;
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 1_500);
    socket.on("error", () => {});
    socket.on("connect", () =>
      socket.write("GET / HTTP/1.1\r\nHost: ekklesia.example.org\r\n\r\n"),
    );
    socket.on("data", () => {
      data = true;
    });
    socket.on("close", () => {
      clearTimeout(timer);
      resolve(!data);
    });
  });
}

/** One TCP connection's two ends, as /proc/net/tcp writes them: an IPv4 address as the kernel's 32-bit
 * word in this host's byte order, and the port, both in hex. */
interface Connection {
  local: string;
  remote: string;
}

function procEndpoint(address: string | undefined, port: number | undefined): string {
  const octets = (address ?? "").split(".").map(Number);
  if (
    octets.length !== 4 ||
    !octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255) ||
    port === undefined
  ) {
    throw new Error("not a connected IPv4 endpoint");
  }
  const bytes = Buffer.from(octets);
  const word = endianness() === "LE" ? bytes.readUInt32LE(0) : bytes.readUInt32BE(0);
  return `${word.toString(16).toUpperCase().padStart(8, "0")}:${port.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** A connected socket's connection, taken while it is connected: once it is reset, Node may no longer
 * know its ends. */
function connectionOf(socket: net.Socket): Connection {
  return {
    local: procEndpoint(socket.localAddress, socket.localPort),
    remote: procEndpoint(socket.remoteAddress, socket.remotePort),
  };
}

/** The kernel's state of a TCP connection ("01" is established), or "gone" once the kernel no longer
 * holds it. Read from /proc, so it holds whether or not the socket is being read. /proc/net/tcp lists
 * every connection in the network namespace, every process's, so it is matched by both ends: Linux
 * reuses a local port for a connection to another destination while an earlier connection from that
 * port is still in TIME_WAIT ("06"), and that line can come first (#166). */
function tcpState(connection: Connection): string {
  for (const line of readFileSync("/proc/net/tcp", "utf8").split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/u);
    if (fields[1] === connection.local && fields[2] === connection.remote) {
      return fields[3] ?? "gone";
    }
  }
  return "gone";
}

async function until(condition: () => boolean | Promise<boolean>, ms: number): Promise<void> {
  const deadline = performance.now() + ms;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

interface Rig {
  gate: Gate;
  port: number;
  directory: string;
  state: string;
  faults: { readdir?: () => Promise<never>; lstat?: () => Promise<never> };
  renew(): Promise<number>;
  renewing(intervalMs: number): () => void;
  lastRenewal: number;
  /** When that write began: the gate can see the lease any time from then on. */
  lastRenewalBegan: number;
}

/** A gate in front of the application, with its state, configuration and lease in a directory. */
async function rig(
  options: { maxConnections?: number; drainTimeoutMs?: number } = {},
): Promise<Rig> {
  const directory = await temporary();
  const state = path.join(directory, "state");
  await mkdir(state);
  await mkdir(path.join(directory, "gate"));
  await mkdir(path.join(directory, "lease"));
  const values = { installation: INSTALLATION, generation: "1" };
  await atomically(path.join(directory, "gate", "config"), record("gate", values));
  await atomically(path.join(state, "clear"), record("clearance", values));
  const upstream = await application();
  const faults: Rig["faults"] = {};
  const gate = createGate({
    listenHost: "127.0.0.1",
    listenPort: 0,
    upstreamHost: "127.0.0.1",
    upstreamPort: upstream.port,
    paths: {
      state,
      config: path.join(directory, "gate", "config"),
      lease: path.join(directory, "lease", "lease"),
      heartbeat: path.join(directory, "heartbeat"),
    },
    fs: faulty(faults),
    log: () => {},
    ...(options.maxConnections === undefined ? {} : { maxConnections: options.maxConnections }),
    ...(options.drainTimeoutMs === undefined ? {} : { drainTimeoutMs: options.drainTimeoutMs }),
  });
  await gate.start();
  cleanups.push(() => gate.close());
  let counter = 0;
  const result: Rig = {
    gate,
    port: (gate.address() as net.AddressInfo).port,
    directory,
    state,
    faults,
    lastRenewal: Number.NaN,
    lastRenewalBegan: Number.NaN,
    async renew() {
      counter += 1;
      const began = performance.now();
      await atomically(
        path.join(directory, "lease", "lease"),
        record("lease", { ...values, counter: `0123456789abcdef:${counter}` }),
      );
      result.lastRenewalBegan = began;
      result.lastRenewal = performance.now();
      return result.lastRenewal;
    },
    renewing(intervalMs) {
      void result.renew();
      const timer = setInterval(() => void result.renew(), intervalMs);
      const stop = () => clearInterval(timer);
      cleanups.push(stop);
      return stop;
    },
  };
  return result;
}

async function openStreams(port: number): Promise<Stream[]> {
  const streams = [stream(port, "events"), stream(port, "download"), stream(port, "websocket")];
  await until(() => streams.every((s) => s.bytes > 0), 3_000);
  return streams;
}

/** The longest any of the streams took to end after the moment given. */
async function ended(streams: Stream[], since: number): Promise<number> {
  const times = await Promise.all(streams.map((s) => s.closedAt));
  return Math.max(...times) - since;
}

/** A server that ends each connection once its client has ended it, so the client closes first. */
async function plainServer(): Promise<number> {
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.on("end", () => socket.end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (server.address() as net.AddressInfo).port;
}

describe("one connection's state, read from /proc/net/tcp (these tests' own reading, #166)", () => {
  it("reads each connection's own line, while an earlier one from the same local port is still in TIME_WAIT", async () => {
    const first = await plainServer();
    const second = await plainServer();
    // The earlier connection: its client closes first, so the kernel keeps its end in TIME_WAIT.
    const earlier = net.connect({ host: "127.0.0.1", port: first, localAddress: "127.0.0.1" });
    earlier.on("error", () => {});
    cleanups.push(() => {
      earlier.destroy();
    });
    await new Promise<void>((resolve) => earlier.once("connect", () => resolve()));
    const localPort = earlier.localPort;
    const old = connectionOf(earlier);
    earlier.end();
    await until(() => tcpState(old) === "06", 2_000);
    // A connection to another destination from that same local port, as Linux may choose for itself.
    const later = net.connect({
      host: "127.0.0.1",
      port: second,
      localAddress: "127.0.0.1",
      ...(localPort === undefined ? {} : { localPort }),
    });
    later.on("error", () => {});
    cleanups.push(() => {
      later.destroy();
    });
    await new Promise<void>((resolve) => later.once("connect", () => resolve()));
    const current = connectionOf(later);
    expect(current.local).toBe(old.local);
    expect(current.remote).not.toBe(old.remote);
    // Both lines are in the table; each reading finds its own, whichever the kernel lists first.
    expect(tcpState(current)).toBe("01");
    expect(tcpState(old)).toBe("06");
  });
});

describe("the exposure gate (ADR 0109 §8): closed by default, and every connection ended when the path closes", () => {
  it("starts closed, and opens only after a full evaluation and a renewal seen since it started", async () => {
    const setup = await rig();
    // A lease left from before it started is only its starting point.
    await setup.renew();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(setup.gate.open()).toBe(false);
    expect(await refused(setup.port)).toBe(true);
    await setup.renew();
    await until(() => setup.gate.open(), 2_000);
    expect(await refused(setup.port)).toBe(false);
  });

  const closings: [string, (setup: Rig) => Promise<void>][] = [
    ["the fence written", (s) => atomically(path.join(s.state, "fence"), "fenced\n")],
    ["the clearance removed", (s) => rm(path.join(s.state, "clear"))],
    [
      "the clearance corrupted",
      (s) =>
        atomically(path.join(s.state, "clear"), "format=ekklesia-tunnel-clearance\nversion=1\n"),
    ],
    [
      "a clearance of another generation",
      (s) =>
        atomically(
          path.join(s.state, "clear"),
          record("clearance", { installation: INSTALLATION, generation: "2" }),
        ),
    ],
    [
      "the state directory unreadable (EACCES)",
      async (s) => {
        s.faults.readdir = () => Promise.reject(failure("EACCES"));
      },
    ],
    [
      "the fence's lookup failing with EACCES",
      async (s) => {
        s.faults.lstat = () => Promise.reject(failure("EACCES"));
      },
    ],
    [
      "the fence's lookup failing with EIO",
      async (s) => {
        s.faults.lstat = () => Promise.reject(failure("EIO"));
      },
    ],
    [
      "the state hanging (an evaluation that never completes)",
      async (s) => {
        s.faults.readdir = () => new Promise<never>(() => {});
      },
    ],
  ];

  it.each(
    closings,
  )("ends an established WebSocket, event stream and long download within 2 s of %s, and refuses a new connection", async (what, close) => {
    const setup = await rig();
    setup.renewing(1_000);
    await until(() => setup.gate.open(), 3_000);
    const streams = await openStreams(setup.port);
    const at = performance.now();
    await close(setup);
    const took = await ended(streams, at);
    console.log(`closed bound, ${what}: every connection ended ${Math.round(took)} ms after it`);
    expect(took).toBeLessThanOrEqual(CLOSED_BOUND_MS);
    expect(await refused(setup.port)).toBe(true);
  });

  it("resets a connection whose reader stopped reading, so nothing still queued reaches it after the path closes", async () => {
    const setup = await rig();
    setup.renewing(500);
    await until(() => setup.gate.open(), 3_000);
    const socket = net.connect({ host: "127.0.0.1", port: setup.port });
    socket.on("error", () => {});
    cleanups.push(() => {
      socket.destroy();
    });
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    const connection = connectionOf(socket);
    socket.write("GET /flood HTTP/1.1\r\nHost: ekklesia.example.org\r\n\r\n");
    await new Promise<void>((resolve) => socket.once("data", () => resolve()));
    // The reader stops: its window closes, and what the gate has queued for it stays queued.
    socket.pause();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(tcpState(connection)).toBe("01");
    const at = performance.now();
    await atomically(path.join(setup.state, "fence"), "fenced\n");
    // A plain close would leave the connection established, its end queued behind the data the
    // reader never takes. A reset ends it at once.
    await until(() => tcpState(connection) !== "01", CLOSED_BOUND_MS);
    console.log(
      `closed bound, a reader that stopped reading: its connection was reset ${Math.round(performance.now() - at)} ms after the fence`,
    );
  });

  it("delivers every byte of a response whose server closed once it was sent, and then closes cleanly", async () => {
    const setup = await rig();
    setup.renewing(500);
    await until(() => setup.gate.open(), 3_000);
    const socket = net.connect({ host: "127.0.0.1", port: setup.port });
    const chunks: Buffer[] = [];
    let failure: string | undefined;
    socket.on("error", (error: NodeJS.ErrnoException) => {
      failure = error.code ?? "error";
    });
    // A reader slower than the server, throughout: when the server has sent everything and closed,
    // the gate still holds the end of the response for the reader.
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      socket.pause();
      setTimeout(() => socket.resume(), 2);
    });
    cleanups.push(() => {
      socket.destroy();
    });
    const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    socket.write("GET /body HTTP/1.1\r\nHost: ekklesia.example.org\r\nConnection: close\r\n\r\n");
    await closed;
    const response = Buffer.concat(chunks);
    const body = response.subarray(response.indexOf("\r\n\r\n") + 4);
    expect(failure).toBeUndefined();
    expect(body.length).toBe(BODY_BYTES);
    expect(setup.gate.status().connections).toBe(0);
  });

  it("resets a connection whose reader takes nothing of a finished response within the drain bound", async () => {
    const setup = await rig({ drainTimeoutMs: 1_000 });
    setup.renewing(500);
    await until(() => setup.gate.open(), 3_000);
    const socket = net.connect({ host: "127.0.0.1", port: setup.port });
    socket.on("error", () => {});
    socket.pause();
    cleanups.push(() => {
      socket.destroy();
    });
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    const connection = connectionOf(socket);
    socket.write(
      "GET /body/small HTTP/1.1\r\nHost: ekklesia.example.org\r\nConnection: close\r\n\r\n",
    );
    await until(() => setup.gate.status().connections === 1, 3_000);
    // The server sent everything and closed; the reader never reads, so its side never closes.
    await until(() => setup.gate.status().connections === 0, 3_000);
    await until(() => tcpState(connection) !== "01", 1_000);
  });

  it("ends every connection within 12 s of the guard's last renewal when the guard stops, with nothing else changed", async () => {
    const setup = await rig();
    const stop = setup.renewing(2_000);
    await until(() => setup.gate.open(), 4_000);
    const streams = await openStreams(setup.port);
    // The guard hangs, is stopped or killed: it renews no more. Nothing else changes.
    stop();
    const last = setup.lastRenewal;
    const began = setup.lastRenewalBegan;
    const took = await ended(streams, last);
    console.log(
      `guard bound: every connection ended ${Math.round(took)} ms after the last renewal`,
    );
    expect(took).toBeLessThanOrEqual(GUARD_BOUND_MS);
    // Not before the lease's own expiry: the gate does not close on a healthy lease. It counts from when it
    // sees the lease, which can be before the write that renewed it has returned here (#263).
    expect(took + last - began).toBeGreaterThanOrEqual(LEASE_EXPIRY_MS);
    expect(await refused(setup.port)).toBe(true);
  }, 40_000);

  it("refuses a lease naming another generation than its configuration", async () => {
    const setup = await rig();
    setup.renewing(500);
    await until(() => setup.gate.open(), 3_000);
    const streams = await openStreams(setup.port);
    const at = performance.now();
    await atomically(
      path.join(setup.directory, "gate", "config"),
      record("gate", { installation: INSTALLATION, generation: "7" }),
    );
    expect(await ended(streams, at)).toBeLessThanOrEqual(CLOSED_BOUND_MS);
  });

  it("holds its cap on connections, refusing beyond it", async () => {
    const setup = await rig({ maxConnections: 2 });
    setup.renewing(500);
    await until(() => setup.gate.open(), 3_000);
    const first = stream(setup.port, "events");
    const second = stream(setup.port, "events");
    await until(() => first.bytes > 0 && second.bytes > 0, 3_000);
    expect(await refused(setup.port)).toBe(true);
    expect(setup.gate.status()).toMatchObject({ connections: 2 });
  });

  it("counts an evaluation not completed within its bound as closed", () => {
    expect(EVALUATION_BOUND_MS).toBe(500);
  });
});

// --- The guard -------------------------------------------------------------------------------------

describe("the guard (ADR 0109 §7-§8): the token and the lease only from its own open evaluation", () => {
  const TOKEN = "eyJhIjoiZmFrZS1hY2NvdW50IiwidCI6ImZha2UtdHVubmVsIiwicyI6ImZha2Utc2VjcmV0In0=";

  async function guardRig(
    journal: Partial<Record<string, string>> = {},
    owner?: { uid: number; chown: (file: string, uid: number, gid: number) => void },
  ) {
    const root = await temporary();
    const etc = path.join(root, "etc");
    for (const directory of ["state", "connector", "gate"]) {
      await mkdir(path.join(etc, directory), { recursive: true });
    }
    for (const directory of ["token", "lease", "host/state", "guard"]) {
      await mkdir(path.join(root, directory), { recursive: true });
    }
    await writeFile(path.join(root, "host", "machine-id"), "0123456789abcdef0123456789abcdef\n");
    const inode = String((await stat(path.join(root, "host", "state"), { bigint: true })).ino);
    const values = {
      kind: "existing",
      installation: INSTALLATION,
      generation: "1",
      "binding-machine": identifierDigest("0123456789abcdef0123456789abcdef\n") ?? "",
      "binding-hardware": "none",
      "binding-state": inode,
      exposure: "cleared",
      "cleared-at": "2026-12-06T00:00:00Z",
      "fenced-at": "-",
      ...journal,
    } as Record<string, string>;
    await atomically(path.join(etc, "journal"), record("journal", values));
    await atomically(
      path.join(etc, "state", "clear"),
      record("clearance", { installation: INSTALLATION, generation: "1" }),
    );
    await writeFile(path.join(etc, "connector", "token"), TOKEN);
    const owners: [string, number, number][] = [];
    const logs: string[] = [];
    const faults: Rig["faults"] = {};
    const paths = {
      tunnel: etc,
      token: path.join(root, "token"),
      lease: path.join(root, "lease"),
      machineId: path.join(root, "host", "machine-id"),
      hardware: path.join(root, "host", "product_uuid"),
      state: path.join(root, "host", "state"),
      heartbeat: path.join(root, "guard", "heartbeat"),
    };
    const guard = createGuard({
      paths,
      fs: faulty(faults),
      log: (line) => logs.push(line),
      chown: (file, uid, gid) => {
        owners.push([path.basename(file), uid, gid]);
        owner?.chown(file, uid, gid);
      },
      ...(owner ? { connectorUid: owner.uid } : {}),
    });
    cleanups.push(() => guard.stop());
    const lease = async () => {
      try {
        return parseRecord(FORMATS.lease, await readFile(path.join(paths.lease, "lease"), "utf8"));
      } catch {
        return null;
      }
    };
    const token = async () => {
      try {
        return await readFile(path.join(paths.token, "token"), "utf8");
      } catch {
        return null;
      }
    };
    return { root, etc, paths, guard, owners, logs, faults, lease, token };
  }

  it("copies the token, readable by the connector's user alone, and renews the lease, while the path is open", async () => {
    const setup = await guardRig();
    await setup.guard.cycle();
    expect(setup.guard.isOpen()).toBe(true);
    expect(await setup.token()).toBe(TOKEN);
    expect((await stat(path.join(setup.paths.token, "token"))).mode & 0o777).toBe(0o400);
    expect(setup.owners).toEqual([[".token.next", 65_532, 65_532]]);
    const first = await setup.lease();
    expect(first).toMatchObject({ installation: INSTALLATION, generation: "1" });
    await setup.guard.cycle();
    const second = await setup.lease();
    expect(second?.counter).not.toBe(first?.counter);
    // Each copy is given to the connector's user before it is renamed into place.
    expect(
      setup.owners.every(
        ([name, uid, gid]) => name === ".token.next" && uid === 65_532 && gid === 65_532,
      ),
    ).toBe(true);
    // It never logs the token.
    expect(setup.logs.join("\n")).not.toContain(TOKEN.slice(0, 12));
  });

  it("copies the token again only when the copy is absent or different", async () => {
    const uid = process.getuid?.() ?? 0;
    const setup = await guardRig({}, { uid, chown: (file, u, g) => chownSync(file, u, g) });
    await setup.guard.cycle();
    await setup.guard.cycle();
    expect(setup.owners).toHaveLength(1);
    await writeFile(path.join(setup.paths.token, "token"), "another", { mode: 0o400 }).catch(
      async () => {
        await rm(path.join(setup.paths.token, "token"));
        await writeFile(path.join(setup.paths.token, "token"), "another", { mode: 0o400 });
      },
    );
    await setup.guard.cycle();
    expect(setup.owners).toHaveLength(2);
    expect(await setup.token()).toBe(TOKEN);
  });

  const closed: [string, (setup: Awaited<ReturnType<typeof guardRig>>) => Promise<void>][] = [
    ["the fence", (s) => writeFile(path.join(s.etc, "state", "fence"), "fenced")],
    ["no clearance", (s) => rm(path.join(s.etc, "state", "clear"))],
    [
      "a damaged journal",
      (s) => writeFile(path.join(s.etc, "journal"), "format=ekklesia-tunnel-journal\n"),
    ],
    [
      "another host's machine id",
      (s) => writeFile(s.paths.machineId, "fedcba9876543210fedcba9876543210\n"),
    ],
    [
      "another state directory",
      async (s) => {
        // Restored or cloned: a directory of the same name, which is another directory.
        await rename(s.paths.state, `${s.paths.state}.old`);
        await mkdir(s.paths.state);
      },
    ],
    ["no stored token", (s) => rm(path.join(s.etc, "connector", "token"))],
    [
      "the fence's lookup failing (EIO)",
      async (s) => {
        s.faults.lstat = () => Promise.reject(failure("EIO"));
      },
    ],
  ];

  it.each(closed)("empties the token and renews nothing with %s", async (_what, change) => {
    const setup = await guardRig();
    await setup.guard.cycle();
    const before = await setup.lease();
    expect(await setup.token()).toBe(TOKEN);
    await change(setup);
    await setup.guard.cycle();
    expect(setup.guard.isOpen()).toBe(false);
    expect(await setup.token()).toBeNull();
    expect(await setup.lease()).toEqual(before);
  });

  it("is closed for a journal recording the tunnel closing or removed", async () => {
    for (const exposure of ["closing", "removed"]) {
      const setup = await guardRig({ exposure });
      await setup.guard.cycle();
      expect(setup.guard.isOpen()).toBe(false);
      expect(await setup.token()).toBeNull();
      expect(await setup.lease()).toBeNull();
    }
  });

  it("checks the hardware binding where the journal recorded one", async () => {
    const setup = await guardRig({
      "binding-hardware": identifierDigest("4C4C4544-0000-1111-2222-333344445555") ?? "",
    });
    await setup.guard.cycle();
    expect(setup.guard.isOpen()).toBe(false);
    await writeFile(setup.paths.hardware, "4C4C4544-0000-1111-2222-333344445555\n");
    await setup.guard.cycle();
    expect(setup.guard.isOpen()).toBe(true);
    await writeFile(setup.paths.hardware, "4C4C4544-9999-1111-2222-333344445555\n");
    await setup.guard.cycle();
    expect(setup.guard.isOpen()).toBe(false);
  });

  it("never renews from a delayed evaluation, which counts as closed", async () => {
    const setup = await guardRig();
    await setup.guard.cycle();
    const before = await setup.lease();
    // The state read takes longer than the evaluation's bound, then succeeds: still no renewal.
    setup.faults.readdir = () =>
      new Promise((resolve) =>
        setTimeout(() => resolve([] as never), EVALUATION_BOUND_MS + 200),
      ) as Promise<never>;
    await setup.guard.cycle();
    expect(setup.guard.isOpen()).toBe(false);
    expect(await setup.token()).toBeNull();
    expect(await setup.lease()).toEqual(before);
    // While that read is still pending, no other evaluation starts, and nothing is renewed.
    await setup.guard.cycle();
    expect(await setup.lease()).toEqual(before);
  });

  it("empties a token an earlier run left behind as soon as it starts", async () => {
    const setup = await guardRig({ exposure: "closing" });
    await writeFile(path.join(setup.paths.token, "token"), TOKEN);
    setup.guard.start();
    expect(await setup.token()).toBeNull();
  });
});

// --- The watchdog: lease-enforcer.sh ------------------------------------------------------------------

describe("the gate's watchdog, lease-enforcer.sh (ADR 0113 §5)", () => {
  const enforcer = path.join(scripts, "lease-enforcer.sh");

  function run(args: string[]): {
    child: ChildProcess;
    exited: Promise<{ code: number | null; at: number }>;
  } {
    const child = spawn("sh", [enforcer, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    cleanups.push(() => {
      child.kill("SIGKILL");
    });
    const exited = new Promise<{ code: number | null; at: number }>((resolve) =>
      child.on("exit", (code) => resolve({ code, at: performance.now() })),
    );
    return { child, exited };
  }

  /** A process that beats its heartbeat every 250 ms, as the gate does, for as long as it runs. */
  const beating = (heartbeat: string, seconds: number) => [
    process.execPath,
    "-e",
    `const fs = require("node:fs");
     const beat = () => { fs.writeFileSync(${JSON.stringify(`${heartbeat}.n`)}, fs.readFileSync("/proc/uptime", "utf8").split(" ")[0] + "\\n"); fs.renameSync(${JSON.stringify(`${heartbeat}.n`)}, ${JSON.stringify(heartbeat)}); };
     beat(); setInterval(beat, 250); setTimeout(() => process.exit(0), ${seconds * 1000});`,
  ];

  it("kills a process that never beats within its bound, and exits 70", async () => {
    const heartbeat = path.join(await temporary(), "heartbeat");
    const started = performance.now();
    const { exited } = run([heartbeat, "200", "sleep", "60"]);
    const { code, at } = await exited;
    console.log(
      `watchdog: a process that never beat was killed ${Math.round(at - started)} ms after it started`,
    );
    expect(code).toBe(70);
    expect(at - started).toBeLessThanOrEqual(3_000);
  });

  it("leaves a beating process alone, and exits with its status", async () => {
    const heartbeat = path.join(await temporary(), "heartbeat");
    const { exited } = run([heartbeat, "200", ...beating(heartbeat, 4)]);
    expect((await exited).code).toBe(0);
  });

  it("kills a process whose event loop stops (SIGSTOP) within its bound", async () => {
    const heartbeat = path.join(await temporary(), "heartbeat");
    const { child, exited } = run([heartbeat, "200", ...beating(heartbeat, 60)]);
    await until(async () => (await readFile(heartbeat, "utf8").catch(() => "")) !== "", 3_000);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    // The enforcer's child: the beating process, by its command line (not the enforcer's `sleep`).
    const children = (await readFile(`/proc/${child.pid}/task/${child.pid}/children`, "utf8"))
      .trim()
      .split(/\s+/u)
      .map(Number);
    const commands = await Promise.all(
      children.map((id) => readFile(`/proc/${id}/cmdline`, "utf8").catch(() => "")),
    );
    const pid = Number(
      children[commands.findIndex((command) => command.startsWith(`${process.execPath}\0`))],
    );
    expect(pid).toBeGreaterThan(0);
    process.kill(pid, "SIGSTOP");
    const stopped = performance.now();
    const { code, at } = await exited;
    console.log(
      `watchdog: a stopped process was killed ${Math.round(at - stopped)} ms after it stopped`,
    );
    expect(code).toBe(70);
    expect(at - stopped).toBeLessThanOrEqual(3_000);
    // Gone, or a zombie waiting to be reaped, at once: never running again. The kernel finishes a
    // SIGKILL asynchronously, so the enforcer can exit a moment before its child has.
    await until(async () => {
      const state = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
      return state === "" || / Z /u.test(state);
    }, 1_000);
  });

  it("kills the real gate when its event loop stops", async () => {
    const directory = await temporary();
    const heartbeat = path.join(directory, "heartbeat");
    const port = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as net.AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    const { child, exited } = run([
      heartbeat,
      "200",
      process.execPath,
      path.join(scripts, "tunnel-gate.mjs"),
      "127.0.0.1",
      String(port),
      "127.0.0.1",
      "9",
      heartbeat,
    ]);
    await until(async () => (await readFile(heartbeat, "utf8").catch(() => "")) !== "", 5_000);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(child.exitCode).toBeNull();
    const pid = Number(
      (await readFile(`/proc/${child.pid}/task/${child.pid}/children`, "utf8"))
        .trim()
        .split(/\s+/u)[0],
    );
    process.kill(pid, "SIGSTOP");
    const stopped = performance.now();
    const { code, at } = await exited;
    console.log(
      `watchdog: the stopped gate was killed ${Math.round(at - stopped)} ms after it stopped`,
    );
    expect(code).toBe(70);
    expect(at - stopped).toBeLessThanOrEqual(3_000);
  });

  it("only reports in its health check, and never counts a stale heartbeat as fresh", async () => {
    const directory = await temporary();
    const heartbeat = path.join(directory, "heartbeat");
    const check = (file: string) =>
      new Promise<number | null>((resolve) =>
        spawn("sh", [enforcer, "--check", file, "200"]).on("exit", (code) => resolve(code)),
      );
    expect(await check(heartbeat)).toBe(1);
    const uptime = (await readFile("/proc/uptime", "utf8")).split(" ")[0] ?? "";
    await writeFile(heartbeat, `${uptime}\n`);
    expect(await check(heartbeat)).toBe(0);
    await writeFile(heartbeat, "1.00\n");
    expect(await check(heartbeat)).toBe(1);
    await writeFile(heartbeat, "garbage\n");
    expect(await check(heartbeat)).toBe(1);
    await chmod(heartbeat, 0o600);
  });
});

describe("the tunnel's readiness checks (tunnel-check.mjs)", () => {
  it("reads the connector's /ready, and prints a connector id only when it is one", () => {
    expect(
      readiness(
        '{"status":200,"readyConnections":4,"connectorId":"0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9"}',
      ),
    ).toEqual({ connections: 4, connectorId: "0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9" });
    expect(readiness('{"readyConnections":0}')).toEqual({ connections: 0, connectorId: null });
    expect(readiness('{"readyConnections":1,"connectorId":"<script>"}')).toEqual({
      connections: 1,
      connectorId: null,
    });
    expect(readiness("not json")).toBeNull();
    expect(readiness('{"readyConnections":"many"}')).toBeNull();
  });

  it("describes a failure in fixed words, never its message", () => {
    const secret = Object.assign(new Error("token=abc host=10.0.0.1"), { code: "ECONNREFUSED" });
    expect(classify(secret)).toBe("nothing answers at that address");
    expect(classify(Object.assign(new Error("x"), { code: "ENOTFOUND" }))).toBe(
      "the host name does not resolve",
    );
    expect(classify(new Error("timeout"))).toBe("no answer in time");
  });
});
