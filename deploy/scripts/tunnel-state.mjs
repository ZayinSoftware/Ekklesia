// The tunnel's exposure state (ADR 0109 §8, slice S3a part 2b), one module for the guard
// (tunnel-guard.mjs) and the exposure gate (tunnel-gate.mjs), so both decide "open" the same way.
//
// The state directory holds two files, neither a credential: `clear`, the clearance, and `fence`.
// The path is OPEN only when, in one evaluation:
//   - the directory is read without error;
//   - `clear` is read and parsed without error, and names the expected installation and generation
//     (the guard expects the journal's, the gate its own configuration's): its existence opens nothing;
//   - `fence` is genuinely absent: looking it up fails with ENOENT. Any other result (it exists, or the
//     lookup fails with EACCES, EIO, a missing or stale mount) counts as present.
// Anything else is CLOSED. No error is ever read as an absent fence or a valid clearance.
//
// The guard's health lease is judged by the gate's own monotonic clock, from the last change of the
// guard's counter it observed (LeaseObserver), so a change of the system clock never extends it.
//
// Every file here is small and has a fixed format: `key=value` lines, in a fixed order, the first
// naming the format and the second its version. Nothing else is accepted. At most READ_LIMIT bytes of
// any of them are ever read, so a damaged or hostile file cannot hold the reader's memory.

import { constants as fsConstants, promises as fsPromises } from "node:fs";
import path from "node:path";

export const READ_LIMIT = 1024;
// An evaluation that has not completed within this bound counts as closed (a hung file system never
// holds the path open).
export const EVALUATION_BOUND_MS = 500;
// The gate closes the path when the guard's counter has not changed for longer than this.
export const LEASE_EXPIRY_MS = 10_000;

const INSTALLATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const GENERATION = /^[1-9][0-9]{0,8}$/u;
const COUNTER = /^[0-9a-f]{16}:[0-9]{1,15}$/u;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;
const MOMENT = /^(-|[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)$/u;

/** The formats, each `key: pattern` in its fixed order after `format` and `version`. */
export const FORMATS = Object.freeze({
  clearance: {
    name: "ekklesia-tunnel-clearance",
    version: "1",
    keys: ["installation", "generation"],
  },
  gate: { name: "ekklesia-tunnel-gate", version: "1", keys: ["installation", "generation"] },
  lease: {
    name: "ekklesia-tunnel-lease",
    version: "1",
    keys: ["installation", "generation", "counter"],
  },
  // ADR 0109 §5's journal, as C1 keeps it (S3c extends the same schema). The installer writes it; the
  // guard reads it, and never writes it.
  journal: {
    name: "ekklesia-tunnel-journal",
    version: "1",
    keys: [
      "kind",
      "installation",
      "generation",
      "binding-machine",
      "binding-hardware",
      "binding-state",
      "exposure",
      "cleared-at",
      "fenced-at",
    ],
  },
});

const PATTERNS = {
  installation: INSTALLATION,
  generation: GENERATION,
  counter: COUNTER,
  kind: /^(existing|managed)$/u,
  "binding-machine": DIGEST,
  "binding-hardware": /^(none|sha256:[0-9a-f]{64})$/u,
  "binding-state": /^[1-9][0-9]{0,19}$/u,
  exposure: /^(closed|cleared|closing|removed)$/u,
  "cleared-at": MOMENT,
  "fenced-at": MOMENT,
};

/**
 * parseRecord <format> <text>: the record's values, or null for anything that is not exactly that
 * format: another format or version, a missing, repeated, extra or malformed line.
 */
export function parseRecord(format, text) {
  if (typeof text !== "string" || text.length > READ_LIMIT || !text.endsWith("\n")) return null;
  const lines = text.slice(0, -1).split("\n");
  const keys = ["format", "version", ...format.keys];
  if (lines.length !== keys.length) return null;
  const values = {};
  for (const [index, key] of keys.entries()) {
    const line = lines[index];
    const prefix = `${key}=`;
    if (!line?.startsWith(prefix)) return null;
    const value = line.slice(prefix.length);
    if (key === "format" && value !== format.name) return null;
    if (key === "version" && value !== format.version) return null;
    if (key !== "format" && key !== "version" && !PATTERNS[key]?.test(value)) return null;
    values[key] = value;
  }
  delete values.format;
  delete values.version;
  return values;
}

/** formatRecord <format> <values>: the record's text, exactly as parseRecord accepts it. */
export function formatRecord(format, values) {
  const lines = [`format=${format.name}`, `version=${format.version}`];
  for (const key of format.keys) lines.push(`${key}=${values[key]}`);
  const text = `${lines.join("\n")}\n`;
  if (parseRecord(format, text) === null) throw new Error(`not a valid ${format.name} record`);
  return text;
}

/** readSmall <fs> <file>: at most READ_LIMIT + 1 bytes of a regular file, as UTF-8. Throws otherwise. */
export async function readSmall(fs, file) {
  const handle = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw Object.assign(new Error("not a regular file"), { code: "EINVAL" });
    const buffer = Buffer.alloc(READ_LIMIT + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** readRecord <fs> <file> <format>: the parsed record, or null when it cannot be read or parsed. */
export async function readRecord(fs, file, format) {
  try {
    return parseRecord(format, await readSmall(fs, file));
  } catch {
    return null;
  }
}

/**
 * evaluateState: whether the path is open, by ADR 0109 §8's three conditions, with the reason it is
 * not. `expected` is { installation, generation }, or null when the caller has none it can trust (an
 * unreadable journal or configuration): then the path is closed whatever the directory holds.
 */
export async function evaluateState({ directory, expected, fs = fsPromises }) {
  try {
    await fs.readdir(directory);
  } catch (error) {
    return { open: false, reason: `the state directory cannot be read (${code(error)})` };
  }
  let fencePresent = true;
  let fenceReason = "the fence is present";
  try {
    await fs.lstat(path.join(directory, "fence"));
  } catch (error) {
    if (code(error) === "ENOENT") {
      fencePresent = false;
    } else {
      fenceReason = `the fence's lookup failed (${code(error)}), which counts as present`;
    }
  }
  if (fencePresent) return { open: false, reason: fenceReason };
  let text;
  try {
    text = await readSmall(fs, path.join(directory, "clear"));
  } catch (error) {
    return { open: false, reason: `there is no readable clearance (${code(error)})` };
  }
  const clearance = parseRecord(FORMATS.clearance, text);
  if (clearance === null) return { open: false, reason: "the clearance is not a valid record" };
  if (expected === null || expected === undefined) {
    return { open: false, reason: "there is nothing valid to compare the clearance with" };
  }
  if (clearance.installation !== expected.installation) {
    return { open: false, reason: "the clearance names another installation" };
  }
  if (clearance.generation !== expected.generation) {
    return { open: false, reason: "the clearance names another generation" };
  }
  return { open: true, reason: "the clearance is valid and the fence is absent" };
}

/** A fixed, short name for an error: its code, never its message (which can hold a path). */
export function code(error) {
  const value = error?.code;
  return typeof value === "string" && /^[A-Z][A-Z0-9_]{1,40}$/u.test(value) ? value : "error";
}

/**
 * withDeadline <promise> <ms>: { completed: true, value } when it settles within the bound,
 * { completed: false } otherwise (a rejection counts as completed, with `error`). The promise is left
 * to settle on its own; its late result is ignored.
 */
export function withDeadline(promise, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ completed: false }), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve({ completed: true, value });
      },
      (error) => {
        clearTimeout(timer);
        resolve({ completed: true, error });
      },
    );
  });
}

/**
 * LeaseObserver: the guard's health lease, as the gate sees it, by the gate's monotonic clock.
 *   - The first lease it reads (or none) is only its starting point: a renewal is a change of the
 *     counter after that, so a lease left by a guard that has since failed never opens anything.
 *   - The lease is current while the last change it saw is at most `expiryMs` old, and the latest
 *     lease read names the expected installation and generation.
 *   - Only the times given to it (a monotonic clock's) count, never the lease's own content or the
 *     system clock.
 */
export class LeaseObserver {
  constructor(expiryMs = LEASE_EXPIRY_MS) {
    this.expiryMs = expiryMs;
    this.started = false;
    this.counter = undefined;
    this.renewedAt = undefined;
    this.latest = null;
  }

  /** observe <lease or null> <monotonic time of the read> */
  observe(lease, at) {
    const counter = lease?.counter;
    if (!this.started) {
      this.started = true;
      this.counter = counter;
    } else if (counter !== undefined && counter !== this.counter) {
      this.counter = counter;
      this.renewedAt = at;
    }
    this.latest = lease;
  }

  /** current <expected> <monotonic now>: whether the lease keeps the path open now. */
  current(expected, now) {
    if (this.renewedAt === undefined || this.latest === null || expected === null) return false;
    if (now - this.renewedAt > this.expiryMs || now < this.renewedAt) return false;
    return (
      this.latest.installation === expected.installation &&
      this.latest.generation === expected.generation
    );
  }

  /** Forget everything: the next lease read is a starting point again. */
  reset() {
    this.started = false;
    this.counter = undefined;
    this.renewedAt = undefined;
    this.latest = null;
  }
}
