import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  breachCheckRequests,
  createPasswordBreachChecker,
  PASSWORD_BREACH_CHECK_LIMITS,
  type PasswordBreachCheckSetting,
  type RangeLookup,
  type RangeTransport,
} from "../src/password-breach/index.js";

/**
 * The breach check's own logic (ADR 0101 §6), with a fake transport and a fake clock: no network
 * and no real time, so its timing proofs can't be flaky. The real HTTPS client is proved in
 * `password-breach-client.test.ts`.
 */

const SETTING: PasswordBreachCheckSetting = {
  mode: "on",
  rangeBase: "https://range.example.test",
  service: "local-range-server",
};

const sha1 = (value: string) =>
  createHash("sha1").update(value, "utf8").digest("hex").toUpperCase();

/** A controllable clock and timer queue. */
function fakeTime() {
  let now = 0;
  let next = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    advance: async (milliseconds: number) => {
      now += milliseconds;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.callback();
        }
      }
      await settle();
    },
    clearTimer: (handle: unknown) => timers.delete(handle as number),
    now: () => now,
    pending: () => timers.size,
    setTimer: (callback: () => void, milliseconds: number) => {
      next += 1;
      timers.set(next, { at: now + milliseconds, callback });
      return next;
    },
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** A transport whose answers the test decides, request by request; each one waits until told. */
function fakeTransport() {
  const requests: { url: URL; signal: AbortSignal; answer: (lookup: RangeLookup) => void }[] = [];
  const transport: RangeTransport = (url, signal) =>
    new Promise((resolve) => {
      let done = false;
      const answer = (lookup: RangeLookup) => {
        if (!done) {
          done = true;
          resolve(lookup);
        }
      };
      signal.addEventListener("abort", () => answer({ cause: "timeout", kind: "failed" }), {
        once: true,
      });
      requests.push({ answer, signal, url });
    });
  return { requests, transport };
}

/** A body of padded range lines, with the given suffixes found at the given counts. */
function rangeBody(entries: Record<string, number>): string {
  const lines = Object.entries(entries).map(([suffix, count]) => `${suffix}:${count}`);
  lines.push(`${"0".repeat(35)}:0`, `${"F".repeat(35)}:0`);
  return lines.join("\r\n");
}

function checker(transport: RangeTransport, time = fakeTime()) {
  return {
    check: createPasswordBreachChecker(SETTING, {
      clearTimer: time.clearTimer,
      now: time.now,
      setTimer: time.setTimer,
      transport,
    }),
    time,
  };
}

describe("what leaves the process (ADR 0101 §6)", () => {
  it("asks only for the 5-character prefix of each variant, at most two, together", () => {
    // The same string twice when NFKC changes nothing: one hash, one request.
    expect([...breachCheckRequests("tangerine bicycle lantern").keys()]).toEqual([
      sha1("tangerine bicycle lantern").slice(0, 5),
    ]);
    // Full-width letters: the received form and its NFKC form differ, two hashes.
    const fullWidth = "ｔａｎｇｅｒｉｎｅ bicycle lantern";
    const requests = breachCheckRequests(fullWidth);
    const hashes = [sha1(fullWidth.normalize("NFKC")), sha1(fullWidth)];
    expect([...requests.keys()].sort()).toEqual(hashes.map((hash) => hash.slice(0, 5)).sort());
    for (const hash of hashes) {
      expect(requests.get(hash.slice(0, 5))?.has(hash.slice(5))).toBe(true);
    }
  });

  it("sends each request to <base>/range/<prefix>, with nothing else derived from the password", async () => {
    const { requests, transport } = fakeTransport();
    const { check } = checker(transport);
    const pending = check?.check("ｔａｎｇｅｒｉｎｅ bicycle lantern");
    await settle();
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.url.href).toMatch(/^https:\/\/range\.example\.test\/range\/[0-9A-F]{5}$/u);
      request.answer({ body: rangeBody({}), kind: "answered" });
    }
    expect(await pending).toEqual({ kind: "not-found" });
  });

  it("is absent when the setting is off", () => {
    expect(createPasswordBreachChecker({ mode: "off" })).toBeUndefined();
  });
});

describe("found, not found, degraded (ADR 0101 §6)", () => {
  const candidate = "ｔａｎｇｅｒｉｎｅ bicycle lantern";
  const nfkc = sha1(candidate.normalize("NFKC"));
  const received = sha1(candidate);

  it.each([
    ["the NFKC variant", nfkc],
    ["the variant as received", received],
  ])("is found by %s, with a count of at least 1", async (_, hash) => {
    const { requests, transport } = fakeTransport();
    const pending = checker(transport).check?.check(candidate);
    await settle();
    for (const request of requests) {
      const prefix = request.url.pathname.slice(-5);
      request.answer({
        body: rangeBody(prefix === hash.slice(0, 5) ? { [hash.slice(5)]: 3 } : {}),
        kind: "answered",
      });
    }
    expect(await pending).toEqual({ kind: "found" });
  });

  it("isn't found by an entry with a count of 0 (padding)", async () => {
    const { requests, transport } = fakeTransport();
    const pending = checker(transport).check?.check(candidate);
    await settle();
    for (const request of requests) {
      request.answer({
        body: rangeBody({ [nfkc.slice(5)]: 0, [received.slice(5)]: 0 }),
        kind: "answered",
      });
    }
    expect(await pending).toEqual({ kind: "not-found" });
  });

  it("is found even when the other variant's request failed", async () => {
    const { requests, transport } = fakeTransport();
    const pending = checker(transport).check?.check(candidate);
    await settle();
    for (const request of requests) {
      if (request.url.pathname.endsWith(nfkc.slice(0, 5))) {
        request.answer({ body: rangeBody({ [nfkc.slice(5)]: 1 }), kind: "answered" });
      } else {
        request.answer({ cause: "unavailable", kind: "failed" });
      }
    }
    expect(await pending).toEqual({ kind: "found" });
  });

  it.each([
    ["unavailable", { cause: "unavailable", kind: "failed" } as const, "unavailable"],
    [
      "a 503 or a redirect",
      { cause: "invalid-response", kind: "failed" } as const,
      "invalid-response",
    ],
    [
      "a malformed line",
      { body: "not a range answer", kind: "answered" } as const,
      "invalid-response",
    ],
    ["an empty answer", { body: "", kind: "answered" } as const, "invalid-response"],
  ])("is degraded on %s, never an error", async (_, lookup, cause) => {
    const { requests, transport } = fakeTransport();
    const pending = checker(transport).check?.check("tangerine bicycle lantern");
    await settle();
    requests[0]?.answer(lookup);
    expect(await pending).toEqual({ cause, kind: "degraded" });
  });

  it("is degraded, never thrown, when the transport throws or rejects", async () => {
    for (const transport of [
      (() => {
        throw new Error("boom");
      }) as RangeTransport,
      (() => Promise.reject(new Error("boom"))) as RangeTransport,
    ]) {
      expect(await checker(transport).check?.check("tangerine bicycle lantern")).toEqual({
        cause: "unavailable",
        kind: "degraded",
      });
    }
  });
});

describe("one deadline per evaluation (ADR 0101 §6)", () => {
  it("shares 2 seconds between both requests: a slow first answer doesn't extend the second", async () => {
    const { requests, transport } = fakeTransport();
    const { check, time } = checker(transport);
    const pending = check?.check("ｔａｎｇｅｒｉｎｅ bicycle lantern");
    await settle();
    expect(requests).toHaveLength(2);
    await time.advance(1_500);
    requests[0]?.answer({ body: rangeBody({}), kind: "answered" });
    await time.advance(499);
    expect(requests[1]?.signal.aborted).toBe(false);
    await time.advance(1);
    // Exactly 2 seconds after the evaluation began, the outstanding request is cancelled.
    expect(requests[1]?.signal.aborted).toBe(true);
    expect(await pending).toEqual({ cause: "timeout", kind: "degraded" });
    expect(time.pending()).toBe(0);
  });

  it("counts the wait for a request slot against the same deadline", async () => {
    const { requests, transport } = fakeTransport();
    const { check, time } = checker(transport);
    // Four evaluations take the four slots, and answer just before their own deadline.
    const holding = [1, 2, 3, 4].map((index) => check?.check(`holding slot ${index} of four`));
    await settle();
    expect(requests).toHaveLength(4);
    await time.advance(1_000);
    const waiting = check?.check("tangerine bicycle lantern");
    await settle();
    expect(requests).toHaveLength(4);
    await time.advance(999);
    for (const request of requests) {
      request.answer({ body: rangeBody({}), kind: "answered" });
    }
    await settle();
    // The waiter, begun at t = 1000, sends at t = 1999 and must still end at t = 3000.
    expect(requests).toHaveLength(5);
    await time.advance(1_000);
    expect(requests[4]?.signal.aborted).toBe(false);
    await time.advance(1);
    expect(requests[4]?.signal.aborted).toBe(true);
    expect(await waiting).toEqual({ cause: "timeout", kind: "degraded" });
    await Promise.all(holding);
  });
});

describe("a transport that misbehaves can't hold an evaluation (ADR 0101 §6)", () => {
  it("ends at the deadline even when the transport never settles and ignores the signal, and frees its slot", async () => {
    const neverSettles: RangeTransport = () => new Promise<RangeLookup>(() => undefined);
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport: neverSettles });
    const pending = created?.check("tangerine bicycle lantern");
    await settle();
    await time.advance(2_000);
    expect(await pending).toEqual({ cause: "timeout", kind: "degraded" });
    expect(created?.freeSlots()).toBe(PASSWORD_BREACH_CHECK_LIMITS.maxInFlight);
  });

  it("never leaves the breaker shut when its probe throws unexpectedly", async () => {
    const outcomes: RangeLookup[] = [
      { cause: "unavailable", kind: "failed" },
      { cause: "unavailable", kind: "failed" },
      { cause: "unavailable", kind: "failed" },
    ];
    const transport = vi.fn<RangeTransport>(
      async () => outcomes.shift() ?? { body: rangeBody({}), kind: "answered" },
    );
    const time = fakeTime();
    // Counts down the clock's calls; at zero, one call throws. The probe reads the clock when it
    // begins and when it sends, so a countdown of 2 throws as it settles, after it has sent.
    let throwAfter = -1;
    const created = createPasswordBreachChecker(SETTING, {
      ...time,
      now: () => {
        if (throwAfter === 0) {
          throwAfter = -1;
          throw new Error("a clock that fails once");
        }
        if (throwAfter > 0) {
          throwAfter -= 1;
        }
        return time.now();
      },
      transport,
    });
    for (const candidate of ["first failing", "second failing", "third failing"]) {
      await created?.check(candidate);
    }
    await time.advance(60_000);
    throwAfter = 2;
    expect(await created?.check("the probe that throws")).toEqual({
      cause: "unavailable",
      kind: "degraded",
    });
    expect(transport).toHaveBeenCalledTimes(4);
    // The probe is over: the next evaluation probes again, and a healthy answer closes the breaker.
    expect(await created?.check("the next probe")).toEqual({ kind: "not-found" });
    expect(transport).toHaveBeenCalledTimes(5);
  });
});

describe("the process's bounds (ADR 0101 §6)", () => {
  it("holds at most 4 requests in flight; a fifth waits for a slot within its own deadline", async () => {
    const { requests, transport } = fakeTransport();
    const { check, time } = checker(transport);
    const holding = [1, 2, 3, 4].map((index) => check?.check(`holding slot ${index} of four`));
    await settle();
    await time.advance(500);
    const waiting = check?.check("tangerine bicycle lantern");
    await settle();
    expect(requests).toHaveLength(4);
    // The holders answer at t = 1999; the waiter's deadline is t = 2500, so it gets a slot in time.
    await time.advance(1_499);
    for (const request of requests) {
      request.answer({ body: rangeBody({}), kind: "answered" });
    }
    await settle();
    expect(await Promise.all(holding)).toEqual(Array(4).fill({ kind: "not-found" }));
    expect(requests).toHaveLength(5);
    requests[4]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await waiting).toEqual({ kind: "not-found" });
  });

  it("makes an evaluation that can't get a slot before its deadline busy, and it sends nothing", async () => {
    const { requests, transport } = fakeTransport();
    const { check, time } = checker(transport);
    const holding = [1, 2, 3, 4].map((index) => check?.check(`holding slot ${index} of four`));
    const waiting = check?.check("tangerine bicycle lantern");
    await settle();
    await time.advance(2_000);
    expect(await waiting).toEqual({ cause: "busy", kind: "degraded" });
    await Promise.all(holding);
    expect(requests).toHaveLength(4);
  });

  it("releases every slot after timeouts, so a healthy request still gets one", async () => {
    const { requests, transport } = fakeTransport();
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    for (let round = 0; round < 3; round += 1) {
      const stalled = [1, 2, 3, 4].map((index) => created?.check(`stalled ${round} ${index}`));
      await settle();
      await time.advance(2_000);
      await Promise.all(stalled);
      // Let the breaker close again before the next round.
      await time.advance(PASSWORD_BREACH_CHECK_LIMITS.breakerOpenMilliseconds);
      const probe = created?.check(`probe ${round}`);
      await settle();
      requests.at(-1)?.answer({ body: rangeBody({}), kind: "answered" });
      await probe;
    }
    expect(created?.freeSlots()).toBe(PASSWORD_BREACH_CHECK_LIMITS.maxInFlight);
  });

  it("sends at most 60 requests a minute; past it, an evaluation is busy and sends nothing", async () => {
    const answering: RangeTransport = async () => ({ body: rangeBody({}), kind: "answered" });
    const transport = vi.fn(answering);
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    for (let index = 0; index < 60; index += 1) {
      expect(await created?.check(`passphrase number ${index} of sixty`)).toEqual({
        kind: "not-found",
      });
    }
    expect(await created?.check("one too many this minute")).toEqual({
      cause: "busy",
      kind: "degraded",
    });
    expect(transport).toHaveBeenCalledTimes(60);
    await time.advance(60_000);
    expect(await created?.check("a new minute begins")).toEqual({ kind: "not-found" });
  });

  it("sends neither of two requests when the budget has one left", async () => {
    const answering: RangeTransport = async () => ({ body: rangeBody({}), kind: "answered" });
    const transport = vi.fn(answering);
    const created = createPasswordBreachChecker(SETTING, { ...fakeTime(), transport });
    for (let index = 0; index < 59; index += 1) {
      await created?.check(`passphrase number ${index} of fifty nine`);
    }
    expect(await created?.check("ｔａｎｇｅｒｉｎｅ bicycle lantern")).toEqual({
      cause: "busy",
      kind: "degraded",
    });
    expect(transport).toHaveBeenCalledTimes(59);
  });

  it("opens after 3 degraded checks, stays open 60 seconds, then lets one evaluation probe", async () => {
    const { requests, transport } = fakeTransport();
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    const fail = async (candidate: string) => {
      const pending = created?.check(candidate);
      await settle();
      requests.at(-1)?.answer({ cause: "unavailable", kind: "failed" });
      return pending;
    };
    for (const candidate of ["first failing", "second failing", "third failing"]) {
      expect(await fail(candidate)).toEqual({ cause: "unavailable", kind: "degraded" });
    }
    expect(requests).toHaveLength(3);
    // Open: the breaker's own answers send nothing, and don't count toward anything.
    for (let index = 0; index < 5; index += 1) {
      expect(await created?.check(`while open ${index}`)).toEqual({
        cause: "unavailable",
        kind: "degraded",
      });
    }
    expect(requests).toHaveLength(3);
    await time.advance(59_999);
    expect(await created?.check("still open")).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(requests).toHaveLength(3);
    await time.advance(1);
    // One probe; while it runs, others send nothing.
    const probe = created?.check("the probe");
    await settle();
    expect(requests).toHaveLength(4);
    expect(await created?.check("during the probe")).toEqual({
      cause: "unavailable",
      kind: "degraded",
    });
    expect(requests).toHaveLength(4);
    // A failed probe reopens it for another 60 seconds.
    requests[3]?.answer({ cause: "unavailable", kind: "failed" });
    expect(await probe).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(await created?.check("reopened")).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(requests).toHaveLength(4);
    await time.advance(60_000);
    // A healthy probe closes it.
    const healthy = created?.check("the second probe");
    await settle();
    requests[4]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await healthy).toEqual({ kind: "not-found" });
    const after = created?.check("closed again");
    await settle();
    expect(requests).toHaveLength(6);
    requests[5]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await after).toEqual({ kind: "not-found" });
  });

  it("doesn't count busy toward the breaker, or let it reset the count", async () => {
    const outcomes: RangeLookup[] = [];
    const transport = vi.fn<RangeTransport>(
      async () => outcomes.shift() ?? { body: rangeBody({}), kind: "answered" },
    );
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    // 58 healthy checks, then 2 degraded ones: the count stands at 2, and the minute's budget is spent.
    for (let index = 0; index < 58; index += 1) {
      await created?.check(`healthy passphrase ${index} of the minute`);
    }
    outcomes.push(
      { cause: "unavailable", kind: "failed" },
      { cause: "unavailable", kind: "failed" },
    );
    await created?.check("first failing");
    await created?.check("second failing");
    // Busy, five times: no request, and neither counted nor resetting.
    for (let index = 0; index < 5; index += 1) {
      expect(await created?.check(`busy ${index}`)).toEqual({ cause: "busy", kind: "degraded" });
    }
    expect(transport).toHaveBeenCalledTimes(60);
    // A new minute: one more failure makes three in a row, so the breaker opens.
    await time.advance(60_000);
    outcomes.push({ cause: "unavailable", kind: "failed" });
    await created?.check("third failing");
    expect(transport).toHaveBeenCalledTimes(61);
    expect(await created?.check("after three")).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(transport).toHaveBeenCalledTimes(61);
  });
});

describe("the breaker under concurrency (review of #316)", () => {
  const TWO_VARIANTS = "ｔａｎｇｅｒｉｎｅ bicycle lantern";

  it("makes a queued evaluation recheck the breaker before sending, and ignores results from before it opened", async () => {
    const { requests, transport } = fakeTransport();
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    // A, B, C and D hold the four slots. W (two requests) and then Q (one) queue behind them.
    const [a, b, c, d] = ["A holds", "B holds", "C holds", "D holds"].map((candidate) =>
      created?.check(candidate),
    );
    await settle();
    const w = created?.check(TWO_VARIANTS);
    const q = created?.check("Q queued last");
    await settle();
    expect(requests).toHaveLength(4);
    // A fails: one slot frees, but W, first in line, needs two.
    requests[0]?.answer({ cause: "unavailable", kind: "failed" });
    expect(await a).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(requests).toHaveLength(4);
    // B fails: two slots free, and W sends both its requests while the breaker is still closed.
    requests[1]?.answer({ cause: "unavailable", kind: "failed" });
    expect(await b).toEqual({ cause: "unavailable", kind: "degraded" });
    await settle();
    expect(requests).toHaveLength(6);
    // C fails: the third in a row opens the breaker before C's slot reaches Q, so Q rechecks, finds
    // it open, and sends nothing.
    requests[2]?.answer({ cause: "unavailable", kind: "failed" });
    expect(await c).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(await q).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(requests).toHaveLength(6);
    // W and D began before it opened: W's healthy answer doesn't close it, and D's failure doesn't
    // extend it.
    requests[4]?.answer({ body: rangeBody({}), kind: "answered" });
    requests[5]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await w).toEqual({ kind: "not-found" });
    requests[3]?.answer({ cause: "unavailable", kind: "failed" });
    await d;
    expect(await created?.check("while open")).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(requests).toHaveLength(6);
    // Still exactly 60 seconds from when it opened: D's late failure didn't move it.
    await time.advance(59_999);
    expect(await created?.check("still open")).toEqual({ cause: "unavailable", kind: "degraded" });
    await time.advance(1);
    const probe = created?.check("the probe");
    await settle();
    expect(requests).toHaveLength(7);
    requests[6]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await probe).toEqual({ kind: "not-found" });
  });

  it("lets only the designated probe close an open breaker", async () => {
    const { requests, transport } = fakeTransport();
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    // X begins while the breaker is closed, and is still out when three others open it.
    const x = created?.check("X began first");
    await settle();
    for (const candidate of ["first failing", "second failing", "third failing"]) {
      const pending = created?.check(candidate);
      await settle();
      requests.at(-1)?.answer({ cause: "unavailable", kind: "failed" });
      await pending;
    }
    // X answers healthily after it opened: stale, so the breaker stays open.
    requests[0]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await x).toEqual({ kind: "not-found" });
    expect(await created?.check("after X")).toEqual({ cause: "unavailable", kind: "degraded" });
    expect(requests).toHaveLength(4);
    // The probe, once 60 seconds have passed, is the only one that sends; while it is out, others
    // send nothing, and its healthy answer alone closes the breaker.
    await time.advance(60_000);
    const probe = created?.check("the probe");
    await settle();
    expect(await created?.check("during the probe")).toEqual({
      cause: "unavailable",
      kind: "degraded",
    });
    expect(requests).toHaveLength(5);
    requests[4]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await probe).toEqual({ kind: "not-found" });
    const after = created?.check("closed again");
    await settle();
    expect(requests).toHaveLength(6);
    requests[5]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await after).toEqual({ kind: "not-found" });
  });

  it("never counts a result from an earlier generation toward opening it again", async () => {
    // A clock that moves on its own while the timers don't: an evaluation that outlives the whole
    // open period, which only a misbehaving timer could cause.
    const { requests, transport } = fakeTransport();
    let clock = 0;
    const timers = fakeTime();
    const created = createPasswordBreachChecker(SETTING, {
      clearTimer: timers.clearTimer,
      now: () => clock,
      setTimer: timers.setTimer,
      transport,
    });
    const stale = created?.check("began in generation zero");
    await settle();
    for (const candidate of ["first failing", "second failing", "third failing"]) {
      const pending = created?.check(candidate);
      await settle();
      requests.at(-1)?.answer({ cause: "unavailable", kind: "failed" });
      await pending;
    }
    clock = 60_000;
    const probe = created?.check("the probe");
    await settle();
    requests.at(-1)?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await probe).toEqual({ kind: "not-found" });
    // Closed again. The stale evaluation now fails: it counts for nothing.
    requests[0]?.answer({ cause: "unavailable", kind: "failed" });
    await stale;
    for (const candidate of ["new failing one", "new failing two"]) {
      const pending = created?.check(candidate);
      await settle();
      requests.at(-1)?.answer({ cause: "unavailable", kind: "failed" });
      await pending;
    }
    // Two in this generation, not three: still closed, so the next evaluation sends.
    const next = created?.check("still closed");
    await settle();
    expect(requests).toHaveLength(8);
    requests[7]?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await next).toEqual({ kind: "not-found" });
  });
});

describe("the rolling budget (review of #316)", () => {
  const answering: RangeTransport = async () => ({ body: rangeBody({}), kind: "answered" });

  it("counts a request from when it was sent, not when its evaluation reserved it", async () => {
    const { requests, transport } = fakeTransport();
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    // At t = 0, four holders send, and four more reserve and wait for their slots.
    const holders = [1, 2, 3, 4].map((index) => created?.check(`holder ${index}`));
    const waiters = [1, 2, 3, 4].map((index) => created?.check(`waiter ${index}`));
    await settle();
    expect(requests).toHaveLength(4);
    // At t = 1500 the holders answer, and the waiters send: their requests count from t = 1500.
    await time.advance(1_500);
    for (const request of requests.slice(0, 4)) {
      request.answer({ body: rangeBody({}), kind: "answered" });
    }
    await Promise.all(holders);
    await settle();
    expect(requests).toHaveLength(8);
    for (const request of requests.slice(4)) {
      request.answer({ body: rangeBody({}), kind: "answered" });
    }
    await Promise.all(waiters);
    // 52 more at t = 1500: 60 sent, 4 at t = 0 and 56 at t = 1500.
    for (let index = 0; index < 52; index += 1) {
      const pending = created?.check(`filler ${index}`);
      await settle();
      requests.at(-1)?.answer({ body: rangeBody({}), kind: "answered" });
      await pending;
    }
    expect(requests).toHaveLength(60);
    expect(await created?.check("one more at t = 1500")).toEqual({
      cause: "busy",
      kind: "degraded",
    });
    // At t = 60000, only the 4 sent at t = 0 have left the window: 4 fit, the fifth doesn't.
    await time.advance(58_500);
    for (let index = 0; index < 4; index += 1) {
      const pending = created?.check(`refill ${index}`);
      await settle();
      requests.at(-1)?.answer({ body: rangeBody({}), kind: "answered" });
      expect(await pending).toEqual({ kind: "not-found" });
    }
    expect(await created?.check("the fifth at t = 60000")).toEqual({
      cause: "busy",
      kind: "degraded",
    });
    expect(requests).toHaveLength(64);
    // At t = 61499 the 56 sent at t = 1500 are still in the window; at t = 61500 they leave it.
    await time.advance(1_499);
    expect(await created?.check("at t = 61499")).toEqual({ cause: "busy", kind: "degraded" });
    expect(requests).toHaveLength(64);
    await time.advance(1);
    const later = created?.check("at t = 61500");
    await settle();
    requests.at(-1)?.answer({ body: rangeBody({}), kind: "answered" });
    expect(await later).toEqual({ kind: "not-found" });
  });

  it("holds 60 in any 60 seconds at the boundary: the 61st is busy until exactly 60 seconds on", async () => {
    const transport = vi.fn(answering);
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    for (let index = 0; index < 60; index += 1) {
      await created?.check(`at t = 0, number ${index}`);
    }
    await time.advance(59_999);
    expect(await created?.check("at t = 59999")).toEqual({ cause: "busy", kind: "degraded" });
    expect(transport).toHaveBeenCalledTimes(60);
    await time.advance(1);
    expect(await created?.check("at t = 60000")).toEqual({ kind: "not-found" });
    expect(transport).toHaveBeenCalledTimes(61);
  });

  it("reserves atomically: 70 evaluations at the same instant send exactly 60 requests", async () => {
    const transport = vi.fn(answering);
    const created = createPasswordBreachChecker(SETTING, { ...fakeTime(), transport });
    const outcomes = await Promise.all(
      Array.from({ length: 70 }, (_, index) => created?.check(`all at once, number ${index}`)),
    );
    expect(transport).toHaveBeenCalledTimes(60);
    expect(outcomes.filter((outcome) => outcome?.kind === "not-found")).toHaveLength(60);
    expect(outcomes.filter((outcome) => outcome?.kind === "degraded")).toEqual(
      Array(10).fill({ cause: "busy", kind: "degraded" }),
    );
  });

  it("returns a reservation that sent nothing, so it never uses up the window", async () => {
    const { requests, transport } = fakeTransport();
    const time = fakeTime();
    const created = createPasswordBreachChecker(SETTING, { ...time, transport });
    // Two two-request holders fill the slots; a waiter reserves one request and never gets a slot.
    const holders = [TWO_VARIANT_CANDIDATES[0], TWO_VARIANT_CANDIDATES[1]].map((candidate) =>
      created?.check(candidate as string),
    );
    const waiter = created?.check("never gets a slot");
    await settle();
    expect(requests).toHaveLength(4);
    await time.advance(2_000);
    expect(await waiter).toEqual({ cause: "busy", kind: "degraded" });
    await Promise.all(holders);
    // Four were sent; the waiter's reservation came back, so 56 more fit, and the 57th doesn't.
    for (let index = 0; index < 56; index += 1) {
      const pending = created?.check(`after the refund, number ${index}`);
      await settle();
      requests.at(-1)?.answer({ body: rangeBody({}), kind: "answered" });
      expect(await pending).toEqual({ kind: "not-found" });
    }
    expect(await created?.check("the 57th")).toEqual({ cause: "busy", kind: "degraded" });
  });
});

/** Candidates whose received and NFKC forms differ, so each needs two requests. */
const TWO_VARIANT_CANDIDATES = ["ｔａｎｇｅｒｉｎｅ bicycle lantern", "ｃｏｐｐｅｒ candle river"];
