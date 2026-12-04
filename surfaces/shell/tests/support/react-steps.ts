import { act as reactAct } from "react";

/**
 * React's `act`, for test files that share one root between tests, guarded so a test that timed out
 * cannot break the tests after it (issue #180).
 *
 * Vitest does not stop a test that times out: it runs the file's `afterEach` and moves on, and the
 * test's body keeps running. In a file whose tests share a module-level `root` and `container`, that
 * abandoned body then unmounts the **next** test's root, creates roots on its container, and runs
 * `act` calls that overlap the next test's. Every following test sees an empty or foreign screen and
 * fails in milliseconds, so one slow test reports as many failures.
 *
 * A file that uses this calls `beginSteps()` first in `beforeEach` and `await endSteps(teardown)` in
 * `afterEach`. From `endSteps` until the next `beginSteps`, every `act` is refused, and one already
 * running when its test ended throws as soon as it finishes. Either way the abandoned body stops at
 * its next step, before the next test begins.
 *
 * Nothing here schedules a timer, so files that use fake timers can use it. A step that never
 * finishes fails `afterEach` at `hookTimeout` rather than silently spoiling the tests after it.
 */

let accepting = false;
let generation = 0;
const inFlight = new Set<Promise<void>>();

function abandoned(): Error {
  return new Error("This test already ended (it timed out), so its remaining steps are stopped.");
}

export async function act(work: () => unknown): Promise<void> {
  if (!accepting) {
    throw abandoned();
  }
  const started = generation;
  const running = reactAct(async () => {
    await work();
  });
  inFlight.add(running);
  try {
    await running;
  } finally {
    inFlight.delete(running);
  }
  if (started !== generation) {
    throw abandoned();
  }
}

/** The test's own steps may run. Call first in `beforeEach`. */
export function beginSteps(): void {
  accepting = true;
}

/**
 * Ends the test's steps, then runs its teardown (unmounting its root) in React's own `act`. Any step
 * still in flight is waited for first; when it finishes, it sees that its test has ended, and throws.
 */
export async function endSteps(teardown: () => void = () => undefined): Promise<void> {
  accepting = false;
  generation += 1;
  await Promise.allSettled([...inFlight]);
  // One more turn of the microtask queue, so the abandoned body observes its step's rejection.
  await Promise.resolve();
  await reactAct(async () => {
    teardown();
  });
}
