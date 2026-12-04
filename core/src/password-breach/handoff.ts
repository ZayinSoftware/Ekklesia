/**
 * The handoff (ADR 0101 §6): an early check's breach outcome, carried in-process to the seam, so the
 * range service is asked once per password, by the early check, and not again when the Account is
 * created.
 *
 * - **Made only by Core's own early check** (`evaluateNewPasswordForHandoff`), and carried only in
 *   that code's async context (`runWithPasswordHandoff`). Nothing in a request can create, name, or
 *   supply one: not its body, headers, query, or cookies.
 * - **Reused only when all of these hold:** it is in the current async context, it is for the
 *   identical candidate, it is under 5 minutes old, and it is unused. It is consumed on use.
 *   Otherwise it is ignored, and the seam checks for itself.
 * - **Whatever the outcome was** is reused: found, not found, or degraded. The seam still runs every
 *   local check.
 * - **Never persisted, never printable:** the object carries nothing. Its state, a keyed
 *   fingerprint of the candidate rather than the candidate, lives in a private table.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { PasswordBreachOutcome } from "./checker.js";

/** How long a handoff can be used (ADR 0101 §6). */
export const PASSWORD_HANDOFF_LIFETIME_MILLISECONDS = 5 * 60_000;

declare const handoffBrand: unique symbol;

/** An opaque handoff. It has no fields, and can't be made outside Core. */
export interface PasswordHandoff {
  readonly [handoffBrand]: true;
}

interface HandoffState {
  readonly fingerprint: Buffer;
  readonly outcome: PasswordBreachOutcome;
  readonly createdAt: number;
  used: boolean;
}

const states = new WeakMap<object, HandoffState>();
const scope = new AsyncLocalStorage<object>();
/** Per process, never stored: a fingerprint means nothing outside this process. */
const fingerprintKey = randomBytes(32);

function fingerprintOf(candidate: string): Buffer {
  return createHmac("sha256", fingerprintKey).update(candidate, "utf8").digest();
}

/** Core-internal: the early check makes one for the candidate it just checked. */
export function createPasswordHandoff(
  candidate: string,
  outcome: PasswordBreachOutcome,
  now: number = performance.now(),
): PasswordHandoff {
  const handoff = Object.freeze(Object.create(null) as object);
  states.set(handoff, {
    createdAt: now,
    fingerprint: fingerprintOf(candidate),
    outcome,
    used: false,
  });
  return handoff as PasswordHandoff;
}

/** Runs `work` with the handoff in its async context, where the seam can find it. */
export function runWithPasswordHandoff<T>(
  handoff: PasswordHandoff,
  work: () => Promise<T>,
): Promise<T> {
  if (!states.has(handoff)) {
    throw new TypeError("Only a handoff made by Core's early check can be carried.");
  }
  return scope.run(handoff, work);
}

/**
 * The seam's side: the outcome the current scope's handoff holds for exactly this candidate, if it
 * is unexpired and unused, consumed now. Otherwise `undefined`, and the handoff is left as it was.
 */
export function takePasswordHandoff(
  candidate: string,
  now: number = performance.now(),
): PasswordBreachOutcome | undefined {
  const handoff = scope.getStore();
  if (handoff === undefined) {
    return undefined;
  }
  const state = states.get(handoff);
  if (
    state === undefined ||
    state.used ||
    now < state.createdAt ||
    now - state.createdAt > PASSWORD_HANDOFF_LIFETIME_MILLISECONDS ||
    !timingSafeEqual(fingerprintOf(candidate), state.fingerprint)
  ) {
    return undefined;
  }
  state.used = true;
  return state.outcome;
}
