import { setTimeout as delay } from "node:timers/promises";
import { SecurityAuditError } from "./errors.js";

/** How often a waiting worker looks whether the door is open. */
export const AUDIT_WORKER_DOOR_LOOK_MS = 200;
/** How often it says how it is, and checks again if it could not begin. */
export const AUDIT_WORKER_DOOR_SAY_MS = 10_000;

export interface AuditWorkerDoorOptions {
  /** Whether the installer keeps the door closed now (`installerDoorIsClosed`). */
  readonly isClosed: () => Promise<boolean>;
  /** What the worker checks before it begins, writing nothing (`checkSecurityAuditStandby`). */
  readonly check: () => Promise<string>;
  /** Tells the healthcheck what was found; null once the door is open. */
  readonly record: (outcome: string | null) => void;
  readonly log: (line: string) => void;
  /** Aborted when the worker is asked to stop. */
  readonly signal: AbortSignal;
  /** Tests only. */
  readonly lookMs?: number;
  /** Tests only. */
  readonly sayMs?: number;
}

/**
 * Waits while this server's installer tries a change that it can still undo (ADR 0152 §6).
 *
 * Undoing it puts the whole database back. A link sealed or a checkpoint signed meanwhile would then
 * vouch for records that never were, outside the database as well: in this host's checkpoint file, and
 * in its copy off the host. So nothing is sealed, signed or written until the door is open. What the
 * worker can do is check that it could begin, and say so.
 *
 * Resolves to `open` at once when the door isn't closed, and to `stopped` when the worker is asked to
 * stop first: there is nothing to finish then.
 */
export async function waitBehindInstallerDoor(
  options: AuditWorkerDoorOptions,
): Promise<"open" | "stopped"> {
  // A stop that comes just as the door opens is still a stop: nobody else hears it here.
  const open = () => (options.signal.aborted ? "stopped" : "open");
  if (!(await options.isClosed())) {
    return open();
  }
  options.log(
    "This server's installer is trying a change that it can still undo. Nothing is sealed or signed until it has decided.",
  );
  let outcome: string | undefined;
  let saidAt = Number.NEGATIVE_INFINITY;
  while (await options.isClosed()) {
    if (options.signal.aborted) {
      return "stopped";
    }
    const now = performance.now();
    if (now - saidAt >= (options.sayMs ?? AUDIT_WORKER_DOOR_SAY_MS)) {
      saidAt = now;
      // Once in order it stays so: nothing seals meanwhile, and both jobs check again as they begin.
      if (outcome !== "ready") {
        const found = await options.check().catch(failure);
        if (found !== outcome) {
          options.log(
            found === "ready"
              ? "The audit's protections and chain are in order: the worker can begin once the door is open."
              : `The audit worker could not begin as things are (${found}). It checks again.`,
          );
        }
        outcome = found;
      }
      options.record(outcome);
    }
    await delay(options.lookMs ?? AUDIT_WORKER_DOOR_LOOK_MS, undefined, {
      signal: options.signal,
    }).catch(() => undefined);
  }
  if (open() === "stopped") {
    return "stopped";
  }
  options.record(null);
  options.log("The installer has decided. The audit worker begins.");
  return "open";
}

function failure(error: unknown): string {
  return `error:${error instanceof SecurityAuditError ? error.code : "SECURITY_AUDIT_STORE_UNAVAILABLE"}`;
}
