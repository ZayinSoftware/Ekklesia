import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_DIRECTORY_LIMITS,
  ACCOUNT_LOOKUP_LIMITS,
  createAccountReadLimiter,
} from "../src/account-read-limiter.js";

/**
 * The per-Account limits of ADR 0097 §2–§3, with a fake clock: both windows, rolling boundaries,
 * `Retry-After`, the one refusal record an hour, separate state per Account and per limiter, bounded
 * storage, and the sweep.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function clock(start = 1_000_000) {
  let now = start;
  return {
    advance(ms: number) {
      now += ms;
    },
    now: () => now,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the exact-email lookup's limit (20 in 10 minutes, 100 in 24 hours)", () => {
  it("admits 20 in any rolling 10 minutes, then refuses until the oldest leaves the window", () => {
    const time = clock();
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_LOOKUP_LIMITS,
      sweepIntervalMs: 0,
    });
    for (let index = 0; index < 20; index += 1) {
      expect(limiter.admit("u_a").admitted).toBe(true);
      time.advance(1_000);
    }
    // 20 admitted at t0..t0+19s; now t0+20s.
    const refused = limiter.admit("u_a");
    expect(refused).toEqual({ admitted: false, record: true, retryAfterSeconds: 580 });
    // One millisecond before the first admission leaves the window: still refused.
    time.advance(10 * MINUTE - 20_000 - 1);
    expect(limiter.admit("u_a").admitted).toBe(false);
    // Exactly when it leaves: admitted again, and only one more.
    time.advance(1);
    expect(limiter.admit("u_a").admitted).toBe(true);
    expect(limiter.admit("u_a").admitted).toBe(false);
  });

  it("also enforces 100 in any rolling 24 hours", () => {
    const time = clock();
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_LOOKUP_LIMITS,
      sweepIntervalMs: 0,
    });
    // 20 every 10 minutes and a bit: the 10-minute window never refuses, the day does.
    let admitted = 0;
    for (let round = 0; round < 6; round += 1) {
      for (let index = 0; index < 20; index += 1) {
        if (limiter.admit("u_a").admitted) admitted += 1;
      }
      time.advance(10 * MINUTE + 1);
    }
    expect(admitted).toBe(100);
    const refused = limiter.admit("u_a");
    expect(refused.admitted).toBe(false);
    // Until the first of the day's admissions is 24 hours old.
    if (!refused.admitted) expect(refused.retryAfterSeconds).toBeGreaterThan(20 * 60 * 60);
  });

  it("does not count a refused request: a client looping while limited regains nothing more", () => {
    const time = clock();
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_LOOKUP_LIMITS,
      sweepIntervalMs: 0,
    });
    for (let index = 0; index < 20; index += 1) limiter.admit("u_a");
    for (let index = 0; index < 1_000; index += 1) {
      expect(limiter.admit("u_a").admitted).toBe(false);
    }
    expect(limiter.size()).toEqual({ accounts: 1, times: 20 });
    time.advance(10 * MINUTE);
    let admitted = 0;
    for (let index = 0; index < 50; index += 1) {
      if (limiter.admit("u_a").admitted) admitted += 1;
    }
    expect(admitted).toBe(20);
  });

  it("lets a refusal be recorded at most once an hour per Account, reserved before any record is tried", () => {
    const time = clock();
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_LOOKUP_LIMITS,
      sweepIntervalMs: 0,
    });
    for (let index = 0; index < 20; index += 1) limiter.admit("u_a");
    const records: boolean[] = [];
    // Many refusals in the hour, as concurrent requests would make them: one slot.
    for (let index = 0; index < 1_000; index += 1) {
      const admission = limiter.admit("u_a");
      if (!admission.admitted) records.push(admission.record);
      time.advance(5_000);
    }
    // 1,000 × 5 s is about 83 minutes: a second slot opens once the first hour has passed.
    expect(records.filter(Boolean)).toHaveLength(2);
    expect(records[0]).toBe(true);
  });

  it("keeps each Account's limit to itself, whatever its sessions", () => {
    const time = clock();
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_LOOKUP_LIMITS,
      sweepIntervalMs: 0,
    });
    for (let index = 0; index < 20; index += 1) limiter.admit("u_a");
    expect(limiter.admit("u_a").admitted).toBe(false);
    expect(limiter.admit("u_b").admitted).toBe(true);
  });

  it("keeps the lookup's and the directory's state apart", () => {
    const time = clock();
    const lookup = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_LOOKUP_LIMITS,
      sweepIntervalMs: 0,
    });
    const directory = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_DIRECTORY_LIMITS,
      sweepIntervalMs: 0,
    });
    for (let index = 0; index < 20; index += 1) lookup.admit("u_a");
    expect(lookup.admit("u_a").admitted).toBe(false);
    let admitted = 0;
    for (let index = 0; index < 130; index += 1) {
      if (directory.admit("u_a").admitted) admitted += 1;
    }
    expect(admitted).toBe(120);
  });
});

describe("storage and cleanup", () => {
  it("never holds more than the 24-hour limit of times per Account", () => {
    const time = clock();
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_DIRECTORY_LIMITS,
      sweepIntervalMs: 0,
    });
    for (let index = 0; index < 5_000; index += 1) {
      limiter.admit("u_a");
      time.advance(1_000);
    }
    expect(limiter.size().times).toBeLessThanOrEqual(1_000);
  });

  it("drops expired times and sweeps Accounts with nothing left", () => {
    const time = clock();
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: ACCOUNT_LOOKUP_LIMITS,
      sweepIntervalMs: 0,
    });
    limiter.admit("u_a");
    for (let index = 0; index < 21; index += 1) limiter.admit("u_b");
    expect(limiter.size()).toEqual({ accounts: 2, times: 21 });
    // A day later every time has expired, and u_b's refusal record was a day ago too.
    time.advance(24 * HOUR + 1);
    limiter.sweep();
    expect(limiter.size()).toEqual({ accounts: 0, times: 0 });
  });

  it("keeps an Account whose refusal slot is still taken, after its times expire, until the hour ends", () => {
    const time = clock();
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: { refusalRecordIntervalMs: HOUR, windows: [{ durationMs: 10 * MINUTE, max: 1 }] },
      sweepIntervalMs: 0,
    });
    expect(limiter.admit("u_c").admitted).toBe(true);
    time.advance(9 * MINUTE);
    expect(limiter.admit("u_c")).toMatchObject({ admitted: false, record: true });
    // The admitted time has expired; the slot taken a minute ago has not, so the sweep keeps it.
    time.advance(MINUTE + 1);
    limiter.sweep();
    expect(limiter.size()).toEqual({ accounts: 1, times: 0 });
    // Once the hour has passed, nothing is left.
    time.advance(HOUR);
    limiter.sweep();
    expect(limiter.size()).toEqual({ accounts: 0, times: 0 });
  });

  it("sweeps on a timer that never holds the process open, and stops on close", () => {
    const unref = vi.fn();
    const handle = { unref } as unknown as ReturnType<typeof setInterval>;
    const setter = vi.spyOn(globalThis, "setInterval").mockReturnValue(handle);
    const clearer = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => undefined);
    const limiter = createAccountReadLimiter({ policy: ACCOUNT_LOOKUP_LIMITS });
    expect(setter).toHaveBeenCalledWith(expect.any(Function), 10 * MINUTE);
    expect(unref).toHaveBeenCalledTimes(1);
    limiter.close();
    expect(clearer).toHaveBeenCalledWith(handle);
  });
});

/**
 * The production clock (review of #264): the default must be monotonic elapsed time, so a change to
 * the system's wall clock, forward or back, can neither expire admission history or a refusal-record
 * slot early nor undercount a window. Both clocks are driven by hand, the wall clock wildly and the
 * monotonic one only as real time passes; the limiter is built with no injected clock.
 */
describe("the production clock is monotonic, whatever the wall clock does", () => {
  function clocks() {
    let wall = Date.UTC(2026, 10, 25, 12);
    let mono = 5_000;
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    vi.spyOn(performance, "now").mockImplementation(() => mono);
    return {
      /** Real time passing: both clocks move together. */
      elapse(ms: number) {
        wall += ms;
        mono += ms;
      },
      /** An administrator, NTP, or a VM restore sets the wall clock; elapsed time is unchanged. */
      setWall(ms: number) {
        wall += ms;
      },
    };
  }

  it("keeps admission history when the wall clock jumps forward a day", () => {
    const time = clocks();
    const limiter = createAccountReadLimiter({ policy: ACCOUNT_LOOKUP_LIMITS, sweepIntervalMs: 0 });
    for (let index = 0; index < 20; index += 1) expect(limiter.admit("u_a").admitted).toBe(true);
    time.setWall(2 * 24 * HOUR);
    time.elapse(1_000);
    expect(limiter.admit("u_a").admitted).toBe(false);
  });

  it("never undercounts a window when the wall clock goes back and then returns", () => {
    const time = clocks();
    const limiter = createAccountReadLimiter({ policy: ACCOUNT_LOOKUP_LIMITS, sweepIntervalMs: 0 });
    for (let index = 0; index < 19; index += 1) expect(limiter.admit("u_a").admitted).toBe(true);
    time.setWall(-HOUR);
    expect(limiter.admit("u_a").admitted).toBe(true);
    time.setWall(HOUR);
    time.elapse(5 * MINUTE);
    // Twenty admitted in the last five minutes of real time: nothing more for five more minutes.
    let more = 0;
    for (let index = 0; index < 30; index += 1) if (limiter.admit("u_a").admitted) more += 1;
    expect(more).toBe(0);
  });

  it("keeps a refusal-record slot taken for the real hour when the wall clock jumps forward", () => {
    const time = clocks();
    const limiter = createAccountReadLimiter({
      policy: { refusalRecordIntervalMs: HOUR, windows: [{ durationMs: 30 * 24 * HOUR, max: 1 }] },
      sweepIntervalMs: 0,
    });
    expect(limiter.admit("u_a").admitted).toBe(true);
    expect(limiter.admit("u_a")).toMatchObject({ admitted: false, record: true });
    time.setWall(2 * HOUR);
    time.elapse(1_000);
    expect(limiter.admit("u_a")).toMatchObject({ admitted: false, record: false });
    time.elapse(HOUR);
    expect(limiter.admit("u_a")).toMatchObject({ admitted: false, record: true });
  });

  it("computes Retry-After from elapsed time, not from a wall clock set back a day", () => {
    const time = clocks();
    const limiter = createAccountReadLimiter({ policy: ACCOUNT_LOOKUP_LIMITS, sweepIntervalMs: 0 });
    for (let index = 0; index < 20; index += 1) limiter.admit("u_a");
    time.setWall(-24 * HOUR);
    time.elapse(MINUTE);
    expect(limiter.admit("u_a")).toEqual({ admitted: false, record: true, retryAfterSeconds: 540 });
  });

  it("keeps an Account's history through a sweep after the wall clock jumps forward", () => {
    const time = clocks();
    const limiter = createAccountReadLimiter({ policy: ACCOUNT_LOOKUP_LIMITS, sweepIntervalMs: 0 });
    for (let index = 0; index < 21; index += 1) limiter.admit("u_b");
    time.setWall(2 * 24 * HOUR);
    time.elapse(1_000);
    limiter.sweep();
    expect(limiter.size()).toEqual({ accounts: 1, times: 20 });
    expect(limiter.admit("u_b").admitted).toBe(false);
  });

  it("works with the real default clock, unmocked", () => {
    const limiter = createAccountReadLimiter({ policy: ACCOUNT_LOOKUP_LIMITS, sweepIntervalMs: 0 });
    for (let index = 0; index < 20; index += 1) expect(limiter.admit("u_a").admitted).toBe(true);
    const refused = limiter.admit("u_a");
    expect(refused.admitted).toBe(false);
    if (!refused.admitted) {
      expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(599);
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(600);
    }
    limiter.sweep();
    expect(limiter.size()).toEqual({ accounts: 1, times: 20 });
    limiter.close();
  });
});

describe("the injected clock's contract: elapsed milliseconds that never go back", () => {
  it("starts anywhere, zero included", () => {
    const time = clock(0);
    const limiter = createAccountReadLimiter({
      now: time.now,
      policy: { refusalRecordIntervalMs: HOUR, windows: [{ durationMs: 10 * MINUTE, max: 1 }] },
      sweepIntervalMs: 0,
    });
    expect(limiter.admit("u_a").admitted).toBe(true);
    expect(limiter.admit("u_a")).toEqual({ admitted: false, record: true, retryAfterSeconds: 600 });
    expect(limiter.admit("u_a")).toMatchObject({ admitted: false, record: false });
    limiter.sweep();
    expect(limiter.size()).toEqual({ accounts: 1, times: 1 });
    time.advance(10 * MINUTE);
    expect(limiter.admit("u_a").admitted).toBe(true);
  });

  it("holds time still, never backwards, if an injected clock breaks the contract", () => {
    let now = 10 * HOUR;
    const limiter = createAccountReadLimiter({
      now: () => now,
      policy: ACCOUNT_LOOKUP_LIMITS,
      sweepIntervalMs: 0,
    });
    for (let index = 0; index < 19; index += 1) limiter.admit("u_a");
    now -= HOUR;
    expect(limiter.admit("u_a").admitted).toBe(true);
    now += HOUR + 5 * MINUTE;
    let more = 0;
    for (let index = 0; index < 30; index += 1) if (limiter.admit("u_a").admitted) more += 1;
    expect(more).toBe(0);
  });
});
