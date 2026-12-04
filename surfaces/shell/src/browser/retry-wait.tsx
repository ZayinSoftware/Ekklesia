import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";

/**
 * A rate limit's wait (design §3.2, §3.4, §8 P12), shared by Find an Account and Accounts: how long
 * until the viewer may ask again, counting down while they look at it, from the `Retry-After` the API
 * answered (readable in either topology, ADR 0098).
 *
 * - **Measured on a monotonic clock** (`performance.now()` in a browser), so changing the computer's
 *   clock neither shortens nor lengthens it. The wall clock is never used.
 * - **Never invented.** A missing or malformed `Retry-After` is an unknown wait: the page says to try
 *   later, and nothing is disabled on a guess.
 * - **Nothing is asked when it ends.** The page says it may continue now; asking again is the
 *   viewer's own click (no automatic retry, design §8 P12).
 * - **Its timer is cleared** when the wait is cleared, replaced, or the page closes.
 */

/** Milliseconds on a clock that only moves forward. */
export type MonotonicClock = () => number;

export type RetryWaitState =
  /** No limit in force. */
  | { readonly kind: "none" }
  /** Limited, for a time the page could not read. */
  | { readonly kind: "unknown" }
  /** Limited for `seconds` more whole seconds (rounded up). */
  | { readonly kind: "waiting"; readonly seconds: number }
  /** A known wait has ended. */
  | { readonly kind: "over" };

export interface RetryWait {
  readonly state: RetryWaitState;
  /** Whether controls that would ask again are disabled: only during a known wait. */
  readonly blocked: boolean;
  /** Begins a wait from a `Retry-After` in whole seconds, or an unknown one for `undefined`. */
  readonly start: (retryAfterSeconds: number | undefined) => void;
  /** Ends whatever wait there was, without saying anything. */
  readonly clear: () => void;
}

const NONE: RetryWaitState = Object.freeze({ kind: "none" });
const UNKNOWN: RetryWaitState = Object.freeze({ kind: "unknown" });
const OVER: RetryWaitState = Object.freeze({ kind: "over" });

/** The most a wait may be: a day, the longer limit's window. A larger answer is unreadable. */
const LONGEST_WAIT_SECONDS = 24 * 60 * 60;

export function useRetryWait(clock: MonotonicClock): RetryWait {
  const clockRef = useRef(clock);
  clockRef.current = clock;
  const [deadline, setDeadline] = useState<{ readonly at: number } | undefined>(undefined);
  const [state, setState] = useState<RetryWaitState>(NONE);

  useEffect(() => {
    if (deadline === undefined) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const left = deadline.at - clockRef.current();
      if (left <= 0) {
        setState(OVER);
        return;
      }
      const seconds = Math.ceil(left / 1000);
      setState((previous) =>
        previous.kind === "waiting" && previous.seconds === seconds
          ? previous
          : { kind: "waiting", seconds },
      );
      // Next when the whole seconds left go down by one, so it never runs ahead of the real wait.
      timer = setTimeout(tick, Math.max(1, left - (seconds - 1) * 1000));
    };
    tick();
    return () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [deadline]);

  const start = useCallback((retryAfterSeconds: number | undefined) => {
    if (
      retryAfterSeconds === undefined ||
      !Number.isSafeInteger(retryAfterSeconds) ||
      retryAfterSeconds <= 0 ||
      retryAfterSeconds > LONGEST_WAIT_SECONDS
    ) {
      setDeadline(undefined);
      setState(UNKNOWN);
      return;
    }
    // A new object each time, so a second limit restarts the timer even at the same instant.
    setDeadline({ at: clockRef.current() + retryAfterSeconds * 1000 });
    setState({ kind: "waiting", seconds: retryAfterSeconds });
  }, []);

  const clear = useCallback(() => {
    setDeadline(undefined);
    setState(NONE);
  }, []);

  return { blocked: state.kind === "waiting", clear, start, state };
}

/** "6 minutes", "1 minute", "45 seconds", "1 second": whole minutes, rounded up, above a minute,
 * and seconds within the last minute. */
export function waitPhrase(seconds: number): string {
  if (seconds > 60) {
    return `${Math.ceil(seconds / 60)} minutes`;
  }
  if (seconds === 60) {
    return "1 minute";
  }
  return seconds === 1 ? "1 second" : `${seconds} seconds`;
}

/**
 * A rate limit's sentence: what happened, then when the viewer may go on. Shown inside the page's
 * polite live region, so it is announced when it appears and again, once, when the wait ends. The
 * countdown itself is `aria-live="off"`: it changes every second near the end, and a screen reader
 * reading each change would be noise.
 */
export function RetryWaitMessage(props: {
  readonly wait: RetryWaitState;
  /** "You've viewed a lot of Accounts in a short time." */
  readonly lead: string;
  /** "You can continue", completed with " in 6 minutes." or " now." */
  readonly resume: string;
  readonly testId: string;
}): ReactElement {
  const { wait } = props;
  return (
    <p className="ek-shell-access-note" data-testid={props.testId}>
      {props.lead}{" "}
      {wait.kind === "waiting" ? (
        <span aria-live="off" data-testid={`${props.testId}-wait`}>
          {`${props.resume} in ${waitPhrase(wait.seconds)}.`}
        </span>
      ) : wait.kind === "over" ? (
        `${props.resume} now.`
      ) : (
        "Try again later."
      )}
    </p>
  );
}
