import { readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * The audit worker's liveness and readiness (ADR 0084 §6, P4), kept apart on purpose.
 *
 * - **Liveness** is the heartbeat file, rewritten every 30 s while the process runs. It says the
 *   process is alive, nothing more.
 * - **Readiness** is the status file: each of the worker's two functions, the sealer and the
 *   checkpoint signer, records the outcome of its latest pass and when. The worker is ready only
 *   while both have passed recently and neither has stopped. A worker whose sealing stopped on a
 *   changed protection, or whose checkpoints wait on a restore gap, is alive and **not** ready, so
 *   neither function can stop silently while the container looks healthy.
 *
 * A worker that waits behind a closed door (ADR 0152 §6) does neither job yet. It is ready when what it
 * checks before it begins was found in order: that is all it can say, and what the installer asks.
 *
 * Both files live in the container's own `/tmp` and hold outcome codes and times only: never a
 * record, a credential, or a path outside it. Doctor does not read them (it runs elsewhere); it reads
 * the same facts from the database (`audit.worker`, `audit.sealing`, `audit.checkpoints`).
 */

export const AUDIT_WORKER_HEARTBEAT_FILE = "/tmp/ekklesia-audit-worker.heartbeat";
export const AUDIT_WORKER_STATUS_FILE = "/tmp/ekklesia-audit-worker.status";

export type AuditWorkerFunction = "sealer" | "checkpointer";

export interface AuditWorkerFunctionStatus {
  /** The latest pass's outcome code (see `isHealthyAuditWorkerOutcome`). */
  readonly outcome: string;
  /** When that pass ended, as an ISO timestamp. */
  readonly at: string;
}

export interface AuditWorkerStatus {
  readonly version: 1;
  readonly sealer: AuditWorkerFunctionStatus | null;
  readonly checkpointer: AuditWorkerFunctionStatus | null;
  /** While it waits behind a closed door: what it found there (`SecurityAuditStandby`), and when it was
   * last alive to say so. Null once it works. */
  readonly waiting: AuditWorkerFunctionStatus | null;
  readonly stopping: boolean;
}

/** How long a waiting worker's word holds: many times its interval. */
export const AUDIT_WORKER_WAITING_STALE_MS = 2 * 60_000;

/** How long each function may go without finishing a pass: many times its interval, so one slow
 * pass (a large sweep, a long chain to verify) is not mistaken for a stop. */
export const AUDIT_WORKER_STALE_MS: Readonly<Record<AuditWorkerFunction, number>> = Object.freeze({
  sealer: 5 * 60_000,
  checkpointer: 15 * 60_000,
});

const healthy: Readonly<Record<AuditWorkerFunction, readonly string[]>> = Object.freeze({
  // `not-held`: another process holds the claim (in single-role mode the API may seal too). Doctor's
  // audit.worker names the holder, and fails when it is not the expected role.
  sealer: Object.freeze(["sealed", "idle", "rebaselined", "not-held"]),
  checkpointer: Object.freeze(["checkpointed", "idle", "not-held"]),
});

/** Whether an outcome means the function is doing its work. Anything else (a changed protection, a
 * detected restore or gap, a chain that does not verify, a missing store, an error) means it stopped. */
export function isHealthyAuditWorkerOutcome(kind: AuditWorkerFunction, outcome: string): boolean {
  return healthy[kind].includes(outcome);
}

export interface AuditWorkerReadiness {
  readonly ready: boolean;
  /** One fixed line per function that is not ready. */
  readonly reasons: readonly string[];
}

const label: Readonly<Record<AuditWorkerFunction, string>> = Object.freeze({
  sealer: "sealing",
  checkpointer: "checkpoints",
});

export function evaluateAuditWorkerReadiness(
  status: AuditWorkerStatus | null,
  now: Date,
): AuditWorkerReadiness {
  if (status === null) {
    return Object.freeze({ ready: false, reasons: Object.freeze(["No status has been written."]) });
  }
  const reasons: string[] = [];
  if (status.stopping) {
    reasons.push("The worker is stopping.");
  }
  if (status.waiting !== null) {
    const at = Date.parse(status.waiting.at);
    if (!Number.isFinite(at) || now.getTime() - at > AUDIT_WORKER_WAITING_STALE_MS) {
      reasons.push("waiting: nothing was said recently.");
    } else if (status.waiting.outcome !== "ready") {
      reasons.push(`waiting: could not begin (${status.waiting.outcome}).`);
    }
    return Object.freeze({ ready: reasons.length === 0, reasons: Object.freeze(reasons) });
  }
  for (const kind of ["sealer", "checkpointer"] as const) {
    const entry = status[kind];
    if (entry === null) {
      reasons.push(`${label[kind]}: no pass has finished yet.`);
      continue;
    }
    const at = Date.parse(entry.at);
    if (!Number.isFinite(at) || now.getTime() - at > AUDIT_WORKER_STALE_MS[kind]) {
      reasons.push(`${label[kind]}: no pass has finished recently.`);
    } else if (!isHealthyAuditWorkerOutcome(kind, entry.outcome)) {
      reasons.push(`${label[kind]}: stopped (${entry.outcome}).`);
    }
  }
  return Object.freeze({ ready: reasons.length === 0, reasons: Object.freeze(reasons) });
}

const outcomePattern = /^[a-z][a-z-]{0,40}(:[A-Z0-9_]{1,80})?$/u;

function parseFunctionStatus(value: unknown): AuditWorkerFunctionStatus | null {
  if (value === null || typeof value !== "object") {
    return null;
  }
  const { outcome, at } = value as { outcome?: unknown; at?: unknown };
  return typeof outcome === "string" && outcomePattern.test(outcome) && typeof at === "string"
    ? Object.freeze({ outcome, at })
    : null;
}

/** Reads the status file, or null when it is absent or not one the worker wrote. */
export function readAuditWorkerStatus(path = AUDIT_WORKER_STATUS_FILE): AuditWorkerStatus | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    (parsed as { version?: unknown }).version !== 1
  ) {
    return null;
  }
  const value = parsed as Record<string, unknown>;
  return Object.freeze({
    version: 1,
    sealer: parseFunctionStatus(value.sealer),
    checkpointer: parseFunctionStatus(value.checkpointer),
    waiting: parseFunctionStatus(value.waiting),
    stopping: value.stopping === true,
  });
}

/** Records outcomes as they arrive, and writes the file whole each time (write, then rename). */
export function createAuditWorkerStatusWriter(
  path = AUDIT_WORKER_STATUS_FILE,
  now: () => Date = () => new Date(),
): {
  record(kind: AuditWorkerFunction, outcome: string): void;
  /** What a worker behind a closed door found, or null once the door is open. */
  waiting(outcome: string | null): void;
  stopping(): void;
} {
  let status: AuditWorkerStatus = {
    version: 1,
    sealer: null,
    checkpointer: null,
    waiting: null,
    stopping: false,
  };
  const write = () => {
    try {
      writeFileSync(`${path}.next`, `${JSON.stringify(status)}\n`, { mode: 0o600 });
      renameSync(`${path}.next`, path);
    } catch {
      // No writable /tmp outside the container: the healthcheck is the file's only reader.
    }
  };
  return {
    record(kind, outcome) {
      status = { ...status, [kind]: { outcome, at: now().toISOString() } };
      write();
    },
    waiting(outcome) {
      status = {
        ...status,
        waiting: outcome === null ? null : { outcome, at: now().toISOString() },
      };
      write();
    },
    stopping() {
      status = { ...status, stopping: true };
      write();
    },
  };
}
