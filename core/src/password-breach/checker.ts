/**
 * The optional breach check (ADR 0101 §6), one per process: the variants, one shared deadline, and
 * the process's bounds on what it sends.
 *
 * - **The variants:** the SHA-1 of the UTF-8 NFKC form, and of the form as received when that
 *   differs. Two variants with the same 5-character prefix share one request, so an evaluation makes
 *   at most two requests, sent together. Only the prefix leaves the process.
 * - **One deadline:** 2 seconds per evaluation, in total, shared by its requests, including any wait
 *   for a request slot. One attempt each, no retry. When it passes, everything outstanding is
 *   cancelled and the evaluation completes on what it has.
 * - **Found** when any variant's suffix has a count of at least 1, even if the other variant's
 *   request failed. **Not found** when every request answered. Otherwise **degraded**.
 * - **The process's bounds:**
 *   - at most 4 requests in flight; an evaluation that can't get its slots before its deadline is
 *     degraded (`busy`) and sends nothing;
 *   - at most 60 requests sent in any rolling 60 seconds, each counted from when it is sent; an
 *     evaluation that would exceed it is degraded (`busy`) and sends nothing;
 *   - the breaker: after 3 consecutive degraded checks (timeout, unavailable, or invalid), requests
 *     stop for 60 seconds, and evaluations are degraded (`unavailable`) without a request. Then one
 *     designated evaluation's requests probe the service, and only its result closes or reopens it.
 *     An evaluation rechecks the breaker just before it sends, and a result from before the breaker
 *     last opened or closed changes nothing.
 * - **It never throws.** Every failure, a bug included, is a degraded outcome: the check fails open,
 *   so it can never stop a password from being set, recovery included.
 * - **No cache:** a prefix is derived from a password, so no answer is kept.
 */
import { createHash } from "node:crypto";
import {
  httpsRangeTransport,
  type RangeLookup,
  type RangeTransport,
  readRangeAnswer,
} from "./client.js";
import type { PasswordBreachCheckSetting } from "./setting.js";

/** Why a check degraded (ADR 0101 §7's `cause`). */
export type PasswordBreachCheckDegradedCause =
  | "timeout"
  | "unavailable"
  | "invalid-response"
  | "busy";

export type PasswordBreachOutcome =
  | { readonly kind: "found" }
  | { readonly kind: "not-found" }
  | { readonly kind: "degraded"; readonly cause: PasswordBreachCheckDegradedCause };

/** ADR 0101 §6's constants. Changed only through a reviewed change to the ADR. */
export const PASSWORD_BREACH_CHECK_LIMITS = Object.freeze({
  budgetPerMinute: 60,
  breakerOpenMilliseconds: 60_000,
  breakerThreshold: 3,
  deadlineMilliseconds: 2_000,
  maxInFlight: 4,
});

export interface PasswordBreachChecker {
  /** Checks one candidate. Resolves; never rejects. */
  check(candidate: string): Promise<PasswordBreachOutcome>;
}

/** What a checker uses besides the setting. Production gives none of these. */
export interface PasswordBreachCheckerOptions {
  readonly transport?: RangeTransport;
  /** A monotonic clock, in milliseconds. */
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, milliseconds: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

const FOUND: PasswordBreachOutcome = Object.freeze({ kind: "found" });
const NOT_FOUND: PasswordBreachOutcome = Object.freeze({ kind: "not-found" });

function degraded(cause: PasswordBreachCheckDegradedCause): PasswordBreachOutcome {
  return Object.freeze({ cause, kind: "degraded" });
}

function sha1(value: string): string {
  return createHash("sha1").update(value, "utf8").digest("hex").toUpperCase();
}

/** The requests one candidate needs: each prefix with the suffixes it is asked about. */
export function breachCheckRequests(candidate: string): ReadonlyMap<string, ReadonlySet<string>> {
  const hashes = new Set([sha1(candidate.normalize("NFKC")), sha1(candidate)]);
  const requests = new Map<string, Set<string>>();
  for (const hash of hashes) {
    const prefix = hash.slice(0, 5);
    requests.set(prefix, (requests.get(prefix) ?? new Set()).add(hash.slice(5)));
  }
  return requests;
}

interface SlotWaiter {
  readonly count: number;
  readonly grant: (granted: boolean) => void;
}

/** A first-come, first-served pool of request slots, waited for until a deadline. */
class Slots {
  #free: number;
  readonly #waiting: SlotWaiter[] = [];

  constructor(size: number) {
    this.#free = size;
  }

  acquire(count: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) {
      return Promise.resolve(false);
    }
    if (this.#waiting.length === 0 && this.#free >= count) {
      this.#free -= count;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const waiter: SlotWaiter = {
        count,
        grant: (granted: boolean) => {
          signal.removeEventListener("abort", onAbort);
          resolve(granted);
        },
      };
      const onAbort = (): void => {
        const index = this.#waiting.indexOf(waiter);
        if (index >= 0) {
          this.#waiting.splice(index, 1);
          waiter.grant(false);
          this.#drain();
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#waiting.push(waiter);
    });
  }

  release(count: number): void {
    this.#free += count;
    this.#drain();
  }

  #drain(): void {
    while (this.#waiting.length > 0 && this.#free >= (this.#waiting[0]?.count ?? 0)) {
      const waiter = this.#waiting.shift() as SlotWaiter;
      this.#free -= waiter.count;
      waiter.grant(true);
    }
  }

  /** For tests: slots currently free. */
  get free(): number {
    return this.#free;
  }
}

/** The checker for a setting, or `undefined` when the check is off. One per process. */
export function createPasswordBreachChecker(
  setting: PasswordBreachCheckSetting,
  options: PasswordBreachCheckerOptions = {},
): (PasswordBreachChecker & { readonly freeSlots: () => number }) | undefined {
  if (setting.mode === "off") {
    return undefined;
  }
  const transport = options.transport ?? httpsRangeTransport();
  const now = options.now ?? (() => performance.now());
  const setTimer =
    options.setTimer ?? ((callback, milliseconds) => setTimeout(callback, milliseconds));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const limits = PASSWORD_BREACH_CHECK_LIMITS;
  const slots = new Slots(limits.maxInFlight);

  /**
   * The rolling budget: at most 60 requests in any 60 seconds (a request sent at time t counts until
   * t + 60 s, exclusive). Two things count against it:
   * - **`sentAt`:** when each request actually went out, so a request that waited for a slot is
   *   counted from when it was sent, not from when it was reserved;
   * - **`reserved`:** capacity taken atomically by evaluations that haven't sent yet, so concurrent
   *   evaluations can't overrun it between checking and sending. Converted to `sentAt` on sending,
   *   or returned when nothing is sent.
   */
  const sentAt: number[] = [];
  let reserved = 0;
  const sentInWindow = (at: number): number => {
    while (sentAt.length > 0 && (sentAt[0] as number) <= at - 60_000) {
      sentAt.shift();
    }
    return sentAt.length;
  };

  /**
   * The breaker. `generation` changes whenever it opens or closes, so a result from an evaluation
   * that began in an earlier generation is stale and changes nothing. While it is open, only the
   * one designated probe (`probe`) may send, and only the probe's result closes or reopens it.
   */
  const breaker: {
    open: boolean;
    openUntil: number;
    consecutive: number;
    generation: number;
    probe: object | undefined;
  } = { consecutive: 0, generation: 0, open: false, openUntil: 0, probe: undefined };

  interface Ticket {
    readonly generation: number;
    /** Set for the designated probe only. */
    readonly probe?: object;
  }

  /** Whether an evaluation may go ahead now: the breaker's own answer is `undefined`. */
  const admit = (at: number): Ticket | undefined => {
    if (!breaker.open) {
      return { generation: breaker.generation };
    }
    if (at < breaker.openUntil || breaker.probe !== undefined) {
      return undefined;
    }
    const probe = {};
    breaker.probe = probe;
    return { generation: breaker.generation, probe };
  };

  /** Rechecked once an evaluation holds its slots, just before it would send. */
  const stillAdmitted = (ticket: Ticket): boolean =>
    ticket.probe !== undefined ? breaker.probe === ticket.probe : !breaker.open;

  const settle = (ticket: Ticket, outcome: PasswordBreachOutcome, at: number): void => {
    const busy = outcome.kind === "degraded" && outcome.cause === "busy";
    const failed = outcome.kind === "degraded" && !busy;
    if (ticket.probe !== undefined) {
      if (breaker.probe !== ticket.probe) {
        return;
      }
      breaker.probe = undefined;
      if (busy) {
        // It never sent: the breaker stays open, and the next evaluation may probe instead.
        return;
      }
      breaker.generation += 1;
      breaker.consecutive = 0;
      if (failed) {
        breaker.openUntil = at + limits.breakerOpenMilliseconds;
      } else {
        breaker.open = false;
      }
      return;
    }
    // Busy is the process's own limit, not the service's health: it neither counts nor resets. A
    // result from before the breaker opened, or from an earlier generation, is stale: it can neither
    // close an open breaker nor count toward opening a new one.
    if (busy || breaker.open || breaker.generation !== ticket.generation) {
      return;
    }
    if (failed) {
      breaker.consecutive += 1;
      if (breaker.consecutive >= limits.breakerThreshold) {
        breaker.open = true;
        breaker.openUntil = at + limits.breakerOpenMilliseconds;
        breaker.consecutive = 0;
        breaker.generation += 1;
      }
    } else {
      breaker.consecutive = 0;
    }
  };

  const evaluate = async (candidate: string): Promise<PasswordBreachOutcome> => {
    const requests = breachCheckRequests(candidate);
    const startedAt = now();
    const ticket = admit(startedAt);
    if (ticket === undefined) {
      // The breaker's own answer: never counted, never a request.
      return degraded("unavailable");
    }
    const count = requests.size;
    let holdsReservation = false;
    let holdsSlots = false;
    const controller = new AbortController();
    // Armed before the wait for a slot, so the wait counts against the same 2 seconds.
    const timer = setTimer(() => controller.abort(), limits.deadlineMilliseconds);
    try {
      // All or nothing: an evaluation that needs two requests and has one left sends neither.
      if (sentInWindow(startedAt) + reserved + count > limits.budgetPerMinute) {
        settle(ticket, degraded("busy"), startedAt);
        return degraded("busy");
      }
      reserved += count;
      holdsReservation = true;
      if (!(await slots.acquire(count, controller.signal))) {
        settle(ticket, degraded("busy"), now());
        return degraded("busy");
      }
      holdsSlots = true;
      if (!stillAdmitted(ticket)) {
        // The breaker opened while this evaluation waited for a slot: it sends nothing.
        return degraded("unavailable");
      }
      const sendingAt = now();
      reserved -= count;
      holdsReservation = false;
      for (let index = 0; index < count; index += 1) {
        sentAt.push(sendingAt);
      }
      // The deadline holds whatever a transport does: each lookup races the evaluation's own abort,
      // so one that never settles still ends at 2 seconds.
      const aborted = new Promise<RangeLookup>((resolve) => {
        const timedOut = (): void => resolve({ cause: "timeout", kind: "failed" });
        if (controller.signal.aborted) {
          timedOut();
        } else {
          controller.signal.addEventListener("abort", timedOut, { once: true });
        }
      });
      const lookups = await Promise.all(
        [...requests].map(async ([prefix, wanted]) => {
          try {
            const lookup = await Promise.race([
              Promise.resolve().then(() =>
                transport(new URL(`${setting.rangeBase}/range/${prefix}`), controller.signal),
              ),
              aborted,
            ]);
            if (lookup.kind === "failed") {
              return { cause: lookup.cause, found: false, kind: "failed" as const };
            }
            const found = readRangeAnswer(lookup.body, wanted);
            return found === undefined
              ? { cause: "invalid-response" as const, found: false, kind: "failed" as const }
              : { found: found.size > 0, kind: "answered" as const };
          } catch {
            return {
              cause: controller.signal.aborted ? ("timeout" as const) : ("unavailable" as const),
              found: false,
              kind: "failed" as const,
            };
          }
        }),
      );
      let outcome: PasswordBreachOutcome;
      // A positive match wins, even if the other variant's request failed.
      if (lookups.some((lookup) => lookup.found)) {
        outcome = FOUND;
      } else if (lookups.every((lookup) => lookup.kind === "answered")) {
        outcome = NOT_FOUND;
      } else {
        const causes = new Set(
          lookups.flatMap((lookup) => ("cause" in lookup ? [lookup.cause] : [])),
        );
        outcome = degraded(
          causes.has("timeout")
            ? "timeout"
            : causes.has("invalid-response")
              ? "invalid-response"
              : "unavailable",
        );
      }
      settle(ticket, outcome, now());
      return outcome;
    } finally {
      clearTimer(timer);
      controller.abort();
      // Whatever happened, even an unexpected throw: unsent capacity goes back, the slots are
      // released, and a probe that didn't settle lets the next one probe.
      if (holdsReservation) {
        reserved -= count;
      }
      // Released only now, after the outcome has settled the breaker, so an evaluation queued for
      // these slots sees the breaker as this result left it. Every lookup ends by the deadline, so a
      // slot is never held longer than it.
      if (holdsSlots) {
        slots.release(count);
      }
      if (ticket.probe !== undefined && breaker.probe === ticket.probe) {
        breaker.probe = undefined;
      }
    }
  };

  return Object.freeze({
    async check(candidate: string): Promise<PasswordBreachOutcome> {
      try {
        return await evaluate(candidate);
      } catch {
        // Fail open, always: a bug here degrades the check, never the password's setting.
        return degraded("unavailable");
      }
    },
    freeSlots: () => slots.free,
  });
}
