// The tunnel's guard (ADR 0109 §7–§8, slice S3a part 2b): the only thing that hands the connector its
// token, and the source of the health lease the exposure gate (tunnel-gate.mjs) requires. Docker starts
// it at boot, and after a crash, with no installer run, so it decides for itself, every
// CYCLE_INTERVAL_MS, from what it can read:
//
//   - the journal (<etc>/tunnel/journal, through its directory): its installation, generation and host
//     binding, validated on every read;
//   - the exposure state (tunnel-state.mjs), against the journal's installation and generation;
//   - the host binding: this host's machine id, its hardware (DMI product) UUID where the journal
//     recorded one, and the instance's state directory, against the journal;
//   - the stored connector token (<etc>/tunnel/connector/token).
//
// Only when all of it holds, in one evaluation that started after its previous renewal and finished
// within EVALUATION_BOUND_MS, does it copy the token into the connector's memory-only volume (when it is
// absent or different), readable by the connector's user alone, and renew the lease: the installation,
// the generation and a counter, written atomically to the lease's memory-only volume, which the gate
// alone reads. Otherwise it renews nothing and empties the token volume, so a restart of the connector
// alone finds no token. A delayed evaluation never renews an expired authorization; a guard that hangs,
// crashes or cannot read closes the path at the gate when its lease expires.
//
// It never logs the token, a path or a host identifier: only transitions, in fixed words.

import { createHash, randomBytes } from "node:crypto";
import {
  chownSync,
  closeSync,
  promises as fsPromises,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  code,
  EVALUATION_BOUND_MS,
  evaluateState,
  FORMATS,
  formatRecord,
  READ_LIMIT,
  readRecord,
  readSmall,
  withDeadline,
} from "./tunnel-state.mjs";

export const CYCLE_INTERVAL_MS = 2_000;
// cloudflare/cloudflared's user (deploy/compose.tunnel.yaml pins the image): the token copy is its alone.
export const CONNECTOR_UID = 65_532;
export const TOKEN_NAME = "token";
export const LEASE_NAME = "lease";

export const DEFAULT_PATHS = Object.freeze({
  tunnel: "/run/ekklesia-tunnel/etc",
  token: "/run/ekklesia-tunnel/token",
  lease: "/run/ekklesia-tunnel/lease",
  machineId: "/run/ekklesia-host/machine-id",
  hardware: "/run/ekklesia-host/product_uuid",
  state: "/run/ekklesia-host/state",
  heartbeat: "/run/ekklesia-guard/heartbeat",
});

/** sha256:<hex> of a host identifier's first line, as the installer records it. */
export function identifierDigest(text) {
  const first = text.split("\n")[0]?.trim() ?? "";
  if (first === "") return null;
  return `sha256:${createHash("sha256").update(first).digest("hex")}`;
}

/**
 * createGuard: the guard, not yet started. Its paths, file system, clocks and owner are parameters, so
 * its tests drive it with their own; the defaults are its container's.
 */
export function createGuard({
  paths = DEFAULT_PATHS,
  fs = fsPromises,
  now = () => performance.now(),
  uptime = () => readFileSync("/proc/uptime", "utf8").split(" ")[0],
  log = (line) => console.log(`tunnel-guard: ${line}`),
  connectorUid = CONNECTOR_UID,
  chown = chownSync,
  cycleIntervalMs = CYCLE_INTERVAL_MS,
  evaluationBoundMs = EVALUATION_BOUND_MS,
}) {
  const nonce = randomBytes(8).toString("hex");
  let counter = 0;
  let lastRenewalAt = -Infinity;
  let inFlight = false;
  let lastReason = "";
  let open = false;
  let timer;

  /** One evaluation: everything the guard needs, or the reason the path is closed. */
  async function evaluate() {
    const journal = await readRecord(fs, path.join(paths.tunnel, "journal"), FORMATS.journal);
    if (journal === null) return { open: false, reason: "the journal is missing or not valid" };
    if (journal.exposure === "closing" || journal.exposure === "removed") {
      return { open: false, reason: "the journal records the tunnel as closed" };
    }
    const state = await evaluateState({
      directory: path.join(paths.tunnel, "state"),
      expected: journal,
      fs,
    });
    if (!state.open) return { open: false, reason: state.reason };
    const binding = await bindingProblem(journal);
    if (binding !== null) return { open: false, reason: binding };
    let token;
    try {
      token = await readToken(path.join(paths.tunnel, "connector", TOKEN_NAME));
    } catch (error) {
      return { open: false, reason: `the stored token cannot be read (${code(error)})` };
    }
    return { open: true, journal, token };
  }

  async function bindingProblem(journal) {
    try {
      if (identifierDigest(await readSmall(fs, paths.machineId)) !== journal["binding-machine"]) {
        return "this host's machine id is not the one the installation is bound to";
      }
    } catch (error) {
      return `this host's machine id cannot be read (${code(error)})`;
    }
    if (journal["binding-hardware"] !== "none") {
      try {
        if (identifierDigest(await readSmall(fs, paths.hardware)) !== journal["binding-hardware"]) {
          return "this host's hardware is not the one the installation is bound to";
        }
      } catch (error) {
        return `this host's hardware id cannot be read (${code(error)})`;
      }
    }
    try {
      const info = await fs.stat(paths.state, { bigint: true });
      if (!info.isDirectory() || String(info.ino) !== journal["binding-state"]) {
        return "the instance's state directory is not the one the installation is bound to";
      }
    } catch (error) {
      return `the instance's state directory cannot be read (${code(error)})`;
    }
    return null;
  }

  /** The stored token: a regular file of at most READ_LIMIT bytes, never empty. */
  async function readToken(file) {
    const handle = await fs.open(file, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size === 0 || info.size > READ_LIMIT) {
        throw Object.assign(new Error("unusable"), { code: "EINVAL" });
      }
      const buffer = Buffer.alloc(Number(info.size));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== buffer.length) throw Object.assign(new Error("short"), { code: "EIO" });
      return buffer;
    } finally {
      await handle.close();
    }
  }

  function tokenCopyMatches(token) {
    const file = path.join(paths.token, TOKEN_NAME);
    try {
      const info = statSync(file);
      if (!info.isFile() || info.uid !== connectorUid || (info.mode & 0o777) !== 0o400)
        return false;
      return readFileSync(file).equals(token);
    } catch {
      return false;
    }
  }

  function copyToken(token) {
    if (tokenCopyMatches(token)) return;
    const temporary = path.join(paths.token, `.${TOKEN_NAME}.next`);
    try {
      unlinkSync(temporary);
    } catch {
      // Not there.
    }
    const descriptor = openSync(temporary, "wx", 0o400);
    try {
      writeSync(descriptor, token);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    chown(temporary, connectorUid, connectorUid);
    renameSync(temporary, path.join(paths.token, TOKEN_NAME));
  }

  function emptyToken() {
    for (const name of [TOKEN_NAME, `.${TOKEN_NAME}.next`]) {
      try {
        unlinkSync(path.join(paths.token, name));
      } catch (error) {
        if (code(error) !== "ENOENT") log(`the token volume could not be emptied (${code(error)})`);
      }
    }
  }

  function renew(journal) {
    counter += 1;
    const text = formatRecord(FORMATS.lease, {
      installation: journal.installation,
      generation: journal.generation,
      counter: `${nonce}:${counter}`,
    });
    const temporary = path.join(paths.lease, `.${LEASE_NAME}.next`);
    writeFileSync(temporary, text, { mode: 0o644 });
    renameSync(temporary, path.join(paths.lease, LEASE_NAME));
  }

  function heartbeat() {
    try {
      writeFileSync(`${paths.heartbeat}.next`, `${uptime()}\n`);
      renameSync(`${paths.heartbeat}.next`, paths.heartbeat);
    } catch {
      // Reported by the health check, which only reports.
    }
  }

  function close(reason) {
    emptyToken();
    if (open || reason !== lastReason) log(`closed: ${reason}`);
    open = false;
    lastReason = reason;
  }

  async function cycle() {
    heartbeat();
    const startedAt = now();
    if (inFlight) {
      close("the previous evaluation has not completed");
      return;
    }
    inFlight = true;
    const work = evaluate();
    const outcome = await withDeadline(work, evaluationBoundMs);
    if (!outcome.completed) {
      void work.then(
        (result) => {
          result?.token?.fill(0);
          inFlight = false;
        },
        () => {
          inFlight = false;
        },
      );
      close("the state could not be read in time");
      return;
    }
    inFlight = false;
    const result = outcome.value;
    try {
      if (outcome.error !== undefined) {
        close(`the evaluation failed (${code(outcome.error)})`);
      } else if (!result.open) {
        close(result.reason);
      } else if (now() - startedAt > evaluationBoundMs || startedAt <= lastRenewalAt) {
        // A delayed evaluation never renews an authorization that may have expired meanwhile.
        close("the evaluation took longer than its bound");
      } else {
        copyToken(result.token);
        renew(result.journal);
        lastRenewalAt = now();
        if (!open) log("open: the token is with the connector and the lease is renewed");
        open = true;
        lastReason = "";
      }
    } catch (error) {
      close(`the token or the lease could not be written (${code(error)})`);
    } finally {
      result?.token?.fill(0);
    }
  }

  return {
    start() {
      // Closed until it has evaluated the path open itself: nothing an earlier run left is trusted.
      emptyToken();
      log("started, closed until the path is evaluated open");
      timer = setInterval(() => void cycle(), cycleIntervalMs);
      void cycle();
    },
    cycle,
    isOpen() {
      return open;
    },
    stop() {
      clearInterval(timer);
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const guard = createGuard({});
  guard.start();
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      guard.stop();
      process.exit(0);
    });
  }
}
