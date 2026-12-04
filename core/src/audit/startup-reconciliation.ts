/**
 * The retry loop of a startup reconciliation (ADR 0086 §3, ADR 0087 §3): something an API instance
 * observes when it starts, recorded in the security audit, best effort. The module inventory and the
 * permission records use it.
 *
 * The first attempt is awaited. If it fails, the failure is logged once, and retries run in the
 * background with the same observation, which is this process's and does not change while it runs.
 * A retry stops, as superseded, if what is recorded changed since this process's first attempt read
 * it: another process reconciled, and its observation is the newer one. The check and the write are
 * the attempt's, in one transaction under one lock, so an instance never overwrites what another
 * recorded meanwhile. If the first attempt failed before it could read, the first retry that reads
 * takes that as its reference and is unguarded, like any start.
 */

/** Retry delays after a failed attempt: then every last one, until it commits or is stopped. */
export const STARTUP_RECONCILIATION_RETRY_DELAYS_MS: readonly number[] = Object.freeze([
  5_000, 30_000, 120_000, 300_000,
]);

export type StartupReconciliationState =
  /** This process's observation is recorded. */
  | "recorded"
  /** It is not recorded yet, and a retry is scheduled. */
  | "retrying"
  /** Another process reconciled first: its observation, newer or equal, stands; this one stops. */
  | "superseded"
  | "stopped";

export interface StartupReconciliation {
  readonly state: () => StartupReconciliationState;
  /** How many attempts failed so far. */
  readonly failures: () => number;
  /** Cancels any retry and waits for an attempt in flight. Call before the pool closes. */
  stop(): Promise<void>;
}

/**
 * What an attempt is given. It must call `onRead` with what it read under its lock, and, when
 * `expected` is given and what it read differs, write nothing and return `"superseded"`.
 */
export interface StartupReconciliationGuard<Seen> {
  readonly expected?: Seen;
  readonly onRead: (seen: Seen) => void;
}

export interface StartupReconciliationMessages {
  /** Logged once, when the first attempt fails. */
  readonly failed: string;
  /** Logged when a retry finds another instance reconciled. */
  readonly superseded: string;
  /** Logged when a retry records after failures. */
  readonly recordedAfter: (failures: number) => string;
}

export interface StartStartupReconciliationOptions<Seen> {
  readonly attempt: (guard: StartupReconciliationGuard<Seen>) => Promise<"recorded" | "superseded">;
  /** Sanitized lines only: no error text, no value (the platform's logging rule). */
  readonly log: (line: string) => void;
  readonly messages: StartupReconciliationMessages;
  readonly delaysMs?: readonly number[];
}

export async function startStartupReconciliation<Seen>(
  options: StartStartupReconciliationOptions<Seen>,
): Promise<StartupReconciliation> {
  const delays =
    options.delaysMs !== undefined && options.delaysMs.length > 0
      ? options.delaysMs
      : STARTUP_RECONCILIATION_RETRY_DELAYS_MS;
  let state: StartupReconciliationState = "retrying";
  let failures = 0;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  let firstSeen: { readonly seen: Seen } | undefined;

  const attempt = async (): Promise<void> => {
    if (state !== "retrying") {
      return;
    }
    try {
      // The first attempt is unguarded, as any start is; it remembers what it read under the lock.
      // Every retry is guarded by that, checked under the same lock as its write.
      const result = await options.attempt({
        ...(firstSeen === undefined ? {} : { expected: firstSeen.seen }),
        onRead: (seen) => {
          firstSeen ??= { seen };
        },
      });
      if (result === "superseded") {
        state = "superseded";
        options.log(options.messages.superseded);
        return;
      }
      state = "recorded";
      if (failures > 0) {
        options.log(options.messages.recordedAfter(failures));
      }
    } catch {
      failures += 1;
      if (failures === 1) {
        options.log(options.messages.failed);
      }
      if (state === "retrying") {
        const delay = delays[Math.min(failures - 1, delays.length - 1)] ?? 300_000;
        timer = setTimeout(() => {
          timer = undefined;
          inFlight = attempt();
        }, delay);
        timer.unref?.();
      }
    }
  };

  inFlight = attempt();
  await inFlight;
  return Object.freeze({
    failures: () => failures,
    state: () => state,
    async stop() {
      if (state === "retrying") {
        state = "stopped";
      }
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      await inFlight.catch(() => undefined);
    },
  });
}
