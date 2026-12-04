import { securityAuditActionDefinition } from "./actions.js";
import { clientNetworkOf } from "./client.js";
import { isSecurityAuditError } from "./errors.js";
import {
  appendSecurityAuditRecordWith,
  type SecurityAuditQueryable,
  type SecurityAuditRecordInput,
} from "./writer.js";

/**
 * Boundary records (ADR 0080 §1 and §5): outcomes with nothing to commit, such as a failed sign-in,
 * a refused token, or a refused grant change. Their own transaction rolled back or never existed, so
 * they are written afterwards, separately, and **best effort**:
 *
 * - **Off the response's timing path.** `record` returns at once and never throws; the write, and any
 *   lookup it needs, run after the caller has answered. Whether the store is up or down, a response
 *   takes the same time, so a record adds no enumeration signal (ADR 0079 §6).
 * - **Flood-bounded, per process.** At most 20 records per (action, client network) per 10 minutes,
 *   and 1 000 per action per hour. Beyond that each is counted, and one `audit.records.suppressed`
 *   record per action and window carries the counts, so an attacker cannot fill the store and the
 *   volume still shows.
 * - **Lost, and counted, when the database is unreachable.** One sanitized log line marks the start of
 *   an outage; the count is carried into the next suppression record once writing works again, where
 *   `pnpm doctor` reads it.
 * - **Refused, never confused with an outage** (#267, ADR 0099). A record the writer refuses, because
 *   it doesn't match its action's schema, never reached the database: it is a defect in the code that
 *   built it. It is not counted as lost, it neither starts nor ends an outage, and it is never reported
 *   as written. Each is logged, one sanitized line naming only the action and how many have been
 *   refused since the process started, never a value of the record. No record holds that count: the
 *   suppression record's schema has no place for it.
 *
 * Boundary records are never deduplicated: two failed sign-ins are two attempts.
 */

export const BOUNDARY_NETWORK_LIMIT = 20;
export const BOUNDARY_NETWORK_WINDOW_SECONDS = 600;
export const BOUNDARY_ACTION_LIMIT = 1_000;
export const BOUNDARY_ACTION_WINDOW_SECONDS = 3_600;
/** Writes waiting at once; beyond this a record is counted as suppressed rather than queued. */
export const BOUNDARY_QUEUE_LIMIT = 200;

/** What the caller knows now, plus what it can only learn off the response path. */
export interface BoundaryRecord {
  readonly input: SecurityAuditRecordInput;
  /** Looked up after the response, for example the Account an address belongs to. */
  readonly complete?: () => Promise<Partial<SecurityAuditRecordInput>>;
}

export interface SecurityAuditBoundaryRecorder {
  /** Never throws, never waits: the record is written later, or counted. */
  record(record: BoundaryRecord): void;
  /** Waits for every record taken so far, then writes any due suppression summary. For tests and shutdown. */
  flush(): Promise<void>;
  /** Writes the remaining summaries and stops the summary timer. */
  stop(): Promise<void>;
}

export interface SecurityAuditBoundaryRecorderOptions {
  readonly pool: SecurityAuditQueryable;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  /** Checks for due suppression summaries this often (default 60 s; 0 disables the timer). */
  readonly summaryIntervalMs?: number;
}

interface Counts {
  suppressed: number;
  lost: number;
}

export function createSecurityAuditBoundaryRecorder(
  options: SecurityAuditBoundaryRecorderOptions,
): SecurityAuditBoundaryRecorder {
  const now = options.now ?? (() => Date.now());
  const log = options.log ?? ((line: string) => console.error(line));
  const networkCounts = new Map<string, number>();
  const actionCounts = new Map<string, number>();
  /** Per action, per 10-minute window start: what was held back or lost. */
  const pendingCounts = new Map<string, Map<number, Counts>>();
  let pending = 0;
  let inFlight: Promise<void> = Promise.resolve();
  let outage = false;
  let refused = 0;

  const windowStart = (seconds: number) => Math.floor(now() / 1000 / seconds) * seconds;

  const tally = (action: string, kind: keyof Counts) => {
    const window = windowStart(BOUNDARY_NETWORK_WINDOW_SECONDS);
    const byWindow = pendingCounts.get(action) ?? new Map<number, Counts>();
    const counts = byWindow.get(window) ?? { suppressed: 0, lost: 0 };
    counts[kind] += 1;
    byWindow.set(window, counts);
    pendingCounts.set(action, byWindow);
  };

  const admit = (input: SecurityAuditRecordInput): boolean => {
    const network = clientNetworkOf(input.client?.address) ?? "none";
    const networkKey = `${input.action}|${windowStart(BOUNDARY_NETWORK_WINDOW_SECONDS)}|${network}`;
    const actionKey = `${input.action}|${windowStart(BOUNDARY_ACTION_WINDOW_SECONDS)}`;
    const forNetwork = networkCounts.get(networkKey) ?? 0;
    const forAction = actionCounts.get(actionKey) ?? 0;
    if (
      forNetwork >= BOUNDARY_NETWORK_LIMIT ||
      forAction >= BOUNDARY_ACTION_LIMIT ||
      pending >= BOUNDARY_QUEUE_LIMIT
    ) {
      return false;
    }
    networkCounts.set(networkKey, forNetwork + 1);
    actionCounts.set(actionKey, forAction + 1);
    return true;
  };

  const forget = () => {
    // Old windows' counters no longer decide anything.
    const network = windowStart(BOUNDARY_NETWORK_WINDOW_SECONDS);
    const action = windowStart(BOUNDARY_ACTION_WINDOW_SECONDS);
    for (const key of networkCounts.keys()) {
      if (Number(key.split("|")[1]) < network) networkCounts.delete(key);
    }
    for (const key of actionCounts.keys()) {
      if (Number(key.split("|")[1]) < action) actionCounts.delete(key);
    }
  };

  /**
   * `written`; `refused` by the writer before any SQL, which says nothing about the database; or
   * `failed`, an outage.
   */
  const write = async (
    input: SecurityAuditRecordInput,
  ): Promise<"written" | "refused" | "failed"> => {
    try {
      await appendSecurityAuditRecordWith(options.pool, input);
      if (outage) {
        outage = false;
        log("Security audit boundary records are being written again.");
      }
      return "written";
    } catch (error) {
      if (isSecurityAuditError(error, "SECURITY_AUDIT_RECORD_INVALID")) {
        refused += 1;
        // The action's name only when it is one of the catalog's, which are fixed names.
        const action =
          typeof input?.action === "string" &&
          securityAuditActionDefinition(input.action) !== undefined
            ? input.action
            : "a record of an unknown action";
        log(
          `A security audit boundary record (${action}) was refused: it doesn't match its action's schema, so it was not written. The database is not at fault. ${refused} refused since this process started.`,
        );
        return "refused";
      }
      if (!outage) {
        outage = true;
        log(
          "Security audit boundary records could not be written; they are counted until writing works again.",
        );
      }
      return "failed";
    }
  };

  /** Summaries for every window that has ended, or every window at all when `all`. */
  const summarize = async (all: boolean): Promise<void> => {
    const current = windowStart(BOUNDARY_NETWORK_WINDOW_SECONDS);
    for (const [action, byWindow] of pendingCounts) {
      for (const [window, counts] of byWindow) {
        if (!all && window >= current) continue;
        const written = await write({
          action: "audit.records.suppressed",
          actor: { kind: "system" },
          metadata: {
            forAction: action,
            suppressed: counts.suppressed,
            lost: counts.lost,
            windowSeconds: BOUNDARY_NETWORK_WINDOW_SECONDS,
          },
        });
        // A refused summary can never be written, and trying again would only refuse it again, so
        // its window is dropped. Its suppressed and lost counts are not kept anywhere: the refusal's
        // log line names only the action and the cumulative number refused since the process started.
        if (written !== "failed") {
          byWindow.delete(window);
        }
      }
      if (byWindow.size === 0) pendingCounts.delete(action);
    }
    forget();
  };

  const schedule = (work: () => Promise<void>) => {
    inFlight = inFlight.then(work, work).catch(() => undefined);
  };

  const interval = options.summaryIntervalMs ?? 60_000;
  const timer =
    interval > 0 ? setInterval(() => schedule(() => summarize(false)), interval) : undefined;
  timer?.unref?.();

  return Object.freeze({
    record(record: BoundaryRecord): void {
      try {
        if (!admit(record.input)) {
          tally(record.input.action, "suppressed");
          return;
        }
        pending += 1;
        // A macrotask later: the caller has answered before any of this runs.
        setImmediate(() =>
          schedule(async () => {
            try {
              const extra = record.complete ? await record.complete().catch(() => ({})) : {};
              const written = await write({ ...record.input, ...extra });
              if (written === "failed") {
                tally(record.input.action, "lost");
              }
            } finally {
              pending -= 1;
            }
          }),
        );
      } catch {
        // Never let accounting fail a response.
      }
    },
    async flush(): Promise<void> {
      await new Promise((resolve) => setImmediate(resolve));
      await inFlight;
      schedule(() => summarize(false));
      await inFlight;
    },
    async stop(): Promise<void> {
      if (timer !== undefined) clearInterval(timer);
      await new Promise((resolve) => setImmediate(resolve));
      await inFlight;
      schedule(() => summarize(true));
      await inFlight;
    },
  });
}
