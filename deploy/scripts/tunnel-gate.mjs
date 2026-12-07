// The exposure gate (ADR 0109 §8, slice S3a part 2b): the only way from the tunnel's connector to the
// routing service. It forwards each connection's bytes and nothing more: it does no routing and never
// terminates TLS, so the connector's verified HTTPS to the routing service (D2.1) passes through it
// unchanged. It enforces the tunnel's exposure state on the data path, independently of the guard and of
// any installer run:
//
//   - every EVALUATION_INTERVAL_MS it evaluates the state directory (tunnel-state.mjs), its own
//     configuration (the installation and generation the installer wrote for it), and the guard's lease;
//     an evaluation not completed within EVALUATION_BOUND_MS counts as closed, and none starts while
//     one is still pending, so a hung file system holds at most one read;
//   - a new connection is admitted only while the latest evaluation, at most VERDICT_MAX_AGE_MS old,
//     found the path open, and the lease is current by the gate's own monotonic clock;
//   - the moment the path is not open, every connection it carries is destroyed: WebSockets, event
//     streams, long downloads, and every request in progress;
//   - it starts closed, and opens only after a full evaluation and a lease renewal seen since it started.
//
// Bounded: a cap on connections and on connections still being set up, a listen backlog, and pipes that
// respect the streams' high-water marks, so nothing is buffered beyond them. A connection one side ends
// normally is ended on the other side gracefully, after everything still queued for it, which then has
// DRAIN_TIMEOUT_MS to finish; an error, a connection not made within CONNECT_TIMEOUT_MS, a drain past
// its bound, and the path closing each reset both sides.
//
// Its container's init is lease-enforcer.sh, which kills it when the heartbeat it writes here (its
// /proc/uptime reading, from its event loop, every HEARTBEAT_INTERVAL_MS) is more than 2 s stale: a gate
// whose event loop hangs is killed, and every connection with it.
//
//   node tunnel-gate.mjs <listen address> <listen port> <routing address> <routing port> [heartbeat]
//
// with the state at /run/ekklesia-tunnel/state, its configuration at /run/ekklesia-tunnel/gate/config,
// the lease at /run/ekklesia-tunnel/lease/lease and the heartbeat at /run/ekklesia-gate/heartbeat (or
// the file given, which only the tests give).
// It logs only transitions, in fixed words: never an address, a path or a payload.

import { promises as fsPromises, readFileSync, renameSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  EVALUATION_BOUND_MS,
  evaluateState,
  FORMATS,
  LEASE_EXPIRY_MS,
  LeaseObserver,
  readRecord,
  withDeadline,
} from "./tunnel-state.mjs";

export const EVALUATION_INTERVAL_MS = 500;
export const VERDICT_MAX_AGE_MS = 1_000;
export const ENFORCE_INTERVAL_MS = 250;
export const HEARTBEAT_INTERVAL_MS = 250;
export const MAX_CONNECTIONS = 512;
export const MAX_PENDING = 64;
export const BACKLOG = 64;
export const CONNECT_TIMEOUT_MS = 5_000;
export const DRAIN_TIMEOUT_MS = 30_000;

export const DEFAULT_PATHS = Object.freeze({
  state: "/run/ekklesia-tunnel/state",
  config: "/run/ekklesia-tunnel/gate/config",
  lease: "/run/ekklesia-tunnel/lease/lease",
  heartbeat: "/run/ekklesia-gate/heartbeat",
});

/** The kernel's monotonic clock as /proc/uptime gives it, which lease-enforcer.sh compares with. */
export function procUptime() {
  return readFileSync("/proc/uptime", "utf8").split(" ")[0];
}

/**
 * Ends a connection at once, with a reset: what is still queued either way is discarded. A plain
 * close would leave the kernel delivering what it has queued, after the path closed, to a peer that
 * reads slowly, for as long as that peer keeps its window shut.
 */
export function reset(socket) {
  if (socket.destroyed) return;
  try {
    socket.resetAndDestroy();
  } catch {
    socket.destroy();
  }
}

/**
 * createGate: the gate, not yet listening. Everything it reads and every clock it uses can be given,
 * so its tests drive it with their own; its defaults are the container's.
 */
export function createGate({
  listenHost,
  listenPort,
  upstreamHost,
  upstreamPort,
  paths = DEFAULT_PATHS,
  fs = fsPromises,
  now = () => performance.now(),
  uptime = procUptime,
  log = (line) => console.log(`tunnel-gate: ${line}`),
  evaluationIntervalMs = EVALUATION_INTERVAL_MS,
  evaluationBoundMs = EVALUATION_BOUND_MS,
  verdictMaxAgeMs = VERDICT_MAX_AGE_MS,
  leaseExpiryMs = LEASE_EXPIRY_MS,
  enforceIntervalMs = ENFORCE_INTERVAL_MS,
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
  maxConnections = MAX_CONNECTIONS,
  maxPending = MAX_PENDING,
  backlog = BACKLOG,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
  drainTimeoutMs = DRAIN_TIMEOUT_MS,
}) {
  const lease = new LeaseObserver(leaseExpiryMs);
  const connections = new Set();
  let pending = 0;
  let verdict = { open: false, at: -Infinity, reason: "not evaluated yet" };
  let config = null;
  let inFlight = null;
  let wasOpen = false;
  let lastReason = "";
  const timers = [];
  const counts = { admitted: 0, refused: 0, ended: 0 };

  function pathOpen(at = now()) {
    return (
      verdict.open &&
      at - verdict.at <= verdictMaxAgeMs &&
      at >= verdict.at &&
      lease.current(config, at)
    );
  }

  function whyClosed(at) {
    if (!verdict.open) return verdict.reason;
    if (at - verdict.at > verdictMaxAgeMs) return "no evaluation completed in time";
    return "the guard's lease is not current";
  }

  /** Ends every connection the moment the path is not open, and logs each transition once. */
  function enforce() {
    const at = now();
    const open = pathOpen(at);
    if (open && !wasOpen) log("open");
    if (!open) {
      const reason = whyClosed(at);
      if (wasOpen || reason !== lastReason) log(`closed: ${reason}`);
      lastReason = reason;
      if (connections.size > 0) {
        const ended = connections.size;
        for (const pair of connections) pair.destroy();
        connections.clear();
        counts.ended += ended;
        log(`ended ${ended} connection(s)`);
      }
    } else {
      lastReason = "";
    }
    wasOpen = open;
  }

  async function evaluate() {
    const read = await readRecord(fs, paths.config, FORMATS.gate);
    const state = await evaluateState({ directory: paths.state, expected: read, fs });
    const observed = await readRecord(fs, paths.lease, FORMATS.lease);
    return { read, state, observed };
  }

  async function tick() {
    const startedAt = now();
    if (inFlight !== null) {
      // The previous evaluation is still pending: past its bound, the path is closed.
      if (startedAt - inFlight > evaluationBoundMs) {
        verdict = { open: false, at: startedAt, reason: "the state could not be read in time" };
        enforce();
      }
      return;
    }
    inFlight = startedAt;
    const work = evaluate();
    const outcome = await withDeadline(work, evaluationBoundMs);
    if (!outcome.completed) {
      verdict = { open: false, at: startedAt, reason: "the state could not be read in time" };
      enforce();
      // Only one read at a time: the next evaluation waits for this one to settle.
      work.then(
        () => {
          inFlight = null;
        },
        () => {
          inFlight = null;
        },
      );
      return;
    }
    inFlight = null;
    if (outcome.error !== undefined || now() - startedAt > evaluationBoundMs) {
      verdict = { open: false, at: startedAt, reason: "the state could not be read in time" };
      enforce();
      return;
    }
    const { read, state, observed } = outcome.value;
    config = read;
    lease.observe(observed, startedAt);
    if (read === null) {
      verdict = { open: false, at: startedAt, reason: "the gate's configuration is not valid" };
    } else if (
      observed !== null &&
      (observed.installation !== read.installation || observed.generation !== read.generation)
    ) {
      verdict = {
        open: false,
        at: startedAt,
        reason: "the lease names another installation or generation",
      };
    } else {
      verdict = { open: state.open, at: startedAt, reason: state.reason };
    }
    enforce();
  }

  function heartbeat() {
    // Synchronous, on memory-only storage: it never waits behind a pending read of the state.
    try {
      writeFileSync(`${paths.heartbeat}.next`, `${uptime()}\n`);
      renameSync(`${paths.heartbeat}.next`, paths.heartbeat);
    } catch {
      // A heartbeat that cannot be written goes stale, and the enforcer ends the gate.
    }
  }

  function admit(client) {
    if (!pathOpen() || connections.size >= maxConnections || pending >= maxPending) {
      counts.refused += 1;
      reset(client);
      return;
    }
    pending += 1;
    client.pause();
    const upstream = net.connect({ host: upstreamHost, port: upstreamPort });
    let settled = false;
    let timeout;
    let drain;
    const pair = {
      destroy() {
        reset(client);
        reset(upstream);
      },
    };
    // An error, a connection not made in time, or a drain past its bound: both sides reset.
    const finish = () => {
      clearTimeout(timeout);
      clearTimeout(drain);
      if (!settled) {
        settled = true;
        pending -= 1;
      }
      connections.delete(pair);
      pair.destroy();
    };
    // One side closed. Closed normally once connected, the other side is ended gracefully, after
    // everything still queued for it (a reset would discard the end of a response), within the drain
    // bound; the pair stays counted, and reset if the path closes, until both sides are closed.
    const closed = (hadError) => {
      if (hadError || !settled) {
        finish();
        return;
      }
      if (client.destroyed && upstream.destroyed) {
        clearTimeout(drain);
        connections.delete(pair);
        return;
      }
      if (drain === undefined) {
        const other = client.destroyed ? upstream : client;
        if (!other.writableEnded) other.end();
        drain = setTimeout(finish, drainTimeoutMs);
      }
    };
    timeout = setTimeout(finish, connectTimeoutMs);
    client.on("error", finish);
    upstream.on("error", finish);
    client.on("close", closed);
    upstream.on("close", closed);
    upstream.on("connect", () => {
      clearTimeout(timeout);
      settled = true;
      pending -= 1;
      // The path may have closed while it was being set up.
      if (!pathOpen()) {
        counts.refused += 1;
        pair.destroy();
        return;
      }
      connections.add(pair);
      counts.admitted += 1;
      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    });
  }

  const server = net.createServer({ pauseOnConnect: true }, admit);
  server.maxConnections = maxConnections + maxPending;
  server.on("error", (error) => log(`listener error (${error?.code ?? "error"})`));

  return {
    async start() {
      heartbeat();
      timers.push(setInterval(heartbeat, heartbeatIntervalMs));
      timers.push(setInterval(enforce, enforceIntervalMs));
      timers.push(setInterval(() => void tick(), evaluationIntervalMs));
      void tick();
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen({ host: listenHost, port: listenPort, backlog }, () => {
          server.off("error", reject);
          resolve();
        });
      });
      log("listening, closed until the state is open and the guard's lease is renewed");
    },
    address() {
      return server.address();
    },
    open() {
      return pathOpen();
    },
    status() {
      return { open: pathOpen(), connections: connections.size, pending, ...counts };
    },
    async close() {
      for (const timer of timers) clearInterval(timer);
      for (const pair of connections) pair.destroy();
      connections.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function main(argv) {
  const [listenHost, listenPort, upstreamHost, upstreamPort, heartbeat, ...extra] = argv;
  const port = Number(listenPort);
  const target = Number(upstreamPort);
  if (
    net.isIP(listenHost ?? "") === 0 ||
    net.isIP(upstreamHost ?? "") === 0 ||
    !Number.isInteger(port) ||
    !Number.isInteger(target) ||
    port < 1 ||
    port > 65_535 ||
    target < 1 ||
    target > 65_535 ||
    (heartbeat !== undefined && !path.isAbsolute(heartbeat)) ||
    extra.length > 0
  ) {
    console.error(
      "Usage: node tunnel-gate.mjs <listen address> <listen port> <routing address> <routing port> [heartbeat file]",
    );
    process.exit(64);
  }
  const gate = createGate({
    listenHost,
    listenPort: port,
    upstreamHost,
    upstreamPort: target,
    ...(heartbeat === undefined ? {} : { paths: { ...DEFAULT_PATHS, heartbeat } }),
  });
  gate.start().catch((error) => {
    console.error(`tunnel-gate: the listener could not start (${error?.code ?? "error"})`);
    process.exit(1);
  });
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      void gate.close().finally(() => process.exit(0));
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
