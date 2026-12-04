/**
 * The per-Account limits of ADR 0097 §2–§3: the exact-email lookup's and the Account directory's,
 * one implementation with separate state.
 *
 * - **Keyed by the acting Account**, so every session of one Account shares its limit. The state holds
 *   Account identifiers and times only: never an address, a search text, or anything else asked.
 * - **Atomic admission.** `admit` checks every window and counts the request in one synchronous step,
 *   with no `await` in between, so concurrent requests on this process can never be admitted past a
 *   limit.
 * - **What counts:** only admitted requests. A limited request is not counted, and the caller reads
 *   nothing for it.
 * - **Bounded refusal records.** A limited request may be recorded only if this Account's limiter
 *   recorded none in the last {@link AccountReadLimitPolicy.refusalRecordIntervalMs}. The slot is
 *   reserved in the same synchronous step, **before** the record is attempted, and is not given back
 *   if the record fails, so a failing audit is never a retry path.
 * - **Bounded storage.** An Account keeps at most its longest window's limit of times, plus the time
 *   of its last refusal record. Expired times are dropped on every access, and a periodic sweep, whose
 *   timer never holds the process open, removes Accounts with nothing left.
 * - **Monotonic time** (review of #264). Every time here, the windows, the refusal-record interval,
 *   `Retry-After`, and the sweep, is elapsed milliseconds from one clock that never goes back:
 *   `performance.now()` by default, never the wall clock. Setting the system's clock, forward or back,
 *   so changes nothing: it can neither expire an Account's history or its refusal-record slot early
 *   nor leave times out of order, which would let a window be undercounted. The times mean nothing
 *   outside this process and are never stored.
 * - **Process-local.** A restart resets every counter, with the limits and the write bounds they give,
 *   and several API processes would not share them. The reference deployment runs one API process.
 *   Every admitted read is in the audit whatever the counter says.
 */

export interface AccountReadLimitWindow {
  readonly durationMs: number;
  readonly max: number;
}

export interface AccountReadLimitPolicy {
  /** Every window is enforced. */
  readonly windows: readonly AccountReadLimitWindow[];
  /** At most one refusal record per Account in any such interval. */
  readonly refusalRecordIntervalMs: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The exact-email lookup (ADR 0097 §3): 20 in any 10 minutes, 100 in any 24 hours. */
export const ACCOUNT_LOOKUP_LIMITS: AccountReadLimitPolicy = Object.freeze({
  refusalRecordIntervalMs: HOUR,
  windows: Object.freeze([
    Object.freeze({ durationMs: 10 * MINUTE, max: 20 }),
    Object.freeze({ durationMs: DAY, max: 100 }),
  ]),
});

/** The Account directory, list and detail together (ADR 0097 §2): 120 in any 10 minutes, 1,000 in any
 * 24 hours. */
export const ACCOUNT_DIRECTORY_LIMITS: AccountReadLimitPolicy = Object.freeze({
  refusalRecordIntervalMs: HOUR,
  windows: Object.freeze([
    Object.freeze({ durationMs: 10 * MINUTE, max: 120 }),
    Object.freeze({ durationMs: DAY, max: 1_000 }),
  ]),
});

export type AccountReadAdmission =
  | { readonly admitted: true }
  | {
      readonly admitted: false;
      /** Whole seconds until a request would be admitted, at least 1. Depends only on this Account's
       * own counter. */
      readonly retryAfterSeconds: number;
      /** Whether this refusal may be recorded: the Account's one slot for the interval, now taken. */
      readonly record: boolean;
    };

export interface AccountReadLimiter {
  admit(accountId: string): AccountReadAdmission;
  /** The Accounts currently tracked, and the times held in all: for tests and bounds. */
  size(): { readonly accounts: number; readonly times: number };
  /** Drops what has expired now, as the periodic sweep does. */
  sweep(): void;
  /** Stops the periodic sweep. */
  close(): void;
}

interface AccountState {
  /** Admitted times, oldest first. */
  times: number[];
  lastRecordAt?: number;
}

export interface CreateAccountReadLimiterOptions {
  readonly policy: AccountReadLimitPolicy;
  /**
   * The clock, injectable for tests: elapsed milliseconds, from any origin, that never decrease.
   * `performance.now()` when absent. Never the wall clock (`Date.now()`), which can be set back or
   * forward. A value lower than one already read is treated as the earlier one: time stands still,
   * never goes back.
   */
  readonly now?: () => number;
  /** How often the sweep runs; 10 minutes by default. 0 disables it (tests sweep by hand). */
  readonly sweepIntervalMs?: number;
}

export function createAccountReadLimiter(
  options: CreateAccountReadLimiterOptions,
): AccountReadLimiter {
  const policy = options.policy;
  // Called on `performance`, never detached: `performance.now` needs its receiver.
  const clock = options.now ?? (() => performance.now());
  let latest = Number.NEGATIVE_INFINITY;
  /** The current time, never earlier than any time already read, so `times` stays in order. */
  const now = () => {
    const at = clock();
    if (at > latest) latest = at;
    return latest;
  };
  const longest = Math.max(...policy.windows.map((window) => window.durationMs));
  const capacity = Math.max(...policy.windows.map((window) => window.max));
  const accounts = new Map<string, AccountState>();

  /** Drops times outside the longest window. Synchronous. */
  const prune = (state: AccountState, at: number) => {
    const horizon = at - longest;
    let drop = 0;
    while (drop < state.times.length && (state.times[drop] as number) <= horizon) drop += 1;
    if (drop > 0) state.times.splice(0, drop);
  };

  const expired = (state: AccountState, at: number) =>
    state.times.length === 0 &&
    (state.lastRecordAt === undefined || at - state.lastRecordAt >= policy.refusalRecordIntervalMs);

  const sweep = () => {
    const at = now();
    for (const [accountId, state] of accounts) {
      prune(state, at);
      if (expired(state, at)) accounts.delete(accountId);
    }
  };

  const interval = options.sweepIntervalMs ?? 10 * MINUTE;
  const timer = interval > 0 ? setInterval(sweep, interval) : undefined;
  // Never what keeps the process alive: shutdown is not delayed by it.
  timer?.unref?.();

  return Object.freeze({
    admit(accountId: string): AccountReadAdmission {
      // One synchronous step: read, decide, and count or reserve, with nothing awaited.
      const at = now();
      let state = accounts.get(accountId);
      if (state === undefined) {
        state = { times: [] };
        accounts.set(accountId, state);
      }
      prune(state, at);
      let wait = 0;
      for (const window of policy.windows) {
        const since = at - window.durationMs;
        // Times inside this window, oldest first: those after `since`.
        let first = state.times.length;
        while (first > 0 && (state.times[first - 1] as number) > since) first -= 1;
        const inside = state.times.length - first;
        if (inside >= window.max) {
          // Admitted again once enough of the oldest inside times leave the window.
          const freeing = state.times[first + (inside - window.max)] as number;
          wait = Math.max(wait, freeing + window.durationMs - at);
        }
      }
      if (wait > 0) {
        const record =
          state.lastRecordAt === undefined ||
          at - state.lastRecordAt >= policy.refusalRecordIntervalMs;
        if (record) state.lastRecordAt = at;
        return Object.freeze({
          admitted: false as const,
          record,
          retryAfterSeconds: Math.max(1, Math.ceil(wait / 1000)),
        });
      }
      state.times.push(at);
      // Never more than the largest limit: a time past it could never decide anything.
      if (state.times.length > capacity) state.times.splice(0, state.times.length - capacity);
      return Object.freeze({ admitted: true as const });
    },
    size() {
      let times = 0;
      for (const state of accounts.values()) times += state.times.length;
      return Object.freeze({ accounts: accounts.size, times });
    },
    sweep,
    close() {
      if (timer !== undefined) clearInterval(timer);
    },
  });
}
