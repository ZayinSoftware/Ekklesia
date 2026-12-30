import { describe, expect, it } from "vitest";
import { clocksDiffer, comingNight, isTonight, timeThere } from "../src/browser/tonight.js";

/**
 * "Tonight at 3 AM" for an update of the platform (ADR 0152 §11): the church's 3 AM, whatever this device's
 * time zone is, also in the night its clocks change.
 */

const night = (now: string, timeZone: string): string =>
  comingNight(new Date(now), timeZone).toISOString();

describe("the coming night", () => {
  it("is 3 AM where the church is", () => {
    expect(night("2026-12-30T21:00:00Z", "America/Chicago")).toBe("2026-12-31T09:00:00.000Z");
    expect(night("2026-12-30T21:00:00Z", "Asia/Tokyo")).toBe("2026-12-31T18:00:00.000Z");
    expect(night("2026-12-30T21:00:00Z", "Asia/Kathmandu")).toBe("2026-12-30T21:15:00.000Z");
    // One is still up at 1 AM: that night, not the next.
    expect(night("2026-12-31T07:00:00Z", "America/Chicago")).toBe("2026-12-31T09:00:00.000Z");
  });

  it("is the next one once people couldn't be told in time any more", () => {
    expect(night("2026-12-31T08:45:00Z", "America/Chicago")).toBe("2026-12-31T09:00:00.000Z");
    expect(night("2026-12-31T08:45:01Z", "America/Chicago")).toBe("2027-01-01T09:00:00.000Z");
    expect(night("2026-12-31T09:00:00Z", "America/Chicago")).toBe("2027-01-01T09:00:00.000Z");
  });

  it("is still 3 AM in the nights when the clocks change", () => {
    // Forward at 2 AM on 14 March 2027, and back on 7 November 2027.
    expect(night("2027-03-13T20:00:00Z", "America/Chicago")).toBe("2027-03-14T08:00:00.000Z");
    expect(night("2027-03-12T20:00:00Z", "America/Chicago")).toBe("2027-03-13T09:00:00.000Z");
    expect(night("2027-11-06T20:00:00Z", "America/Chicago")).toBe("2027-11-07T09:00:00.000Z");
    expect(night("2027-11-05T20:00:00Z", "America/Chicago")).toBe("2027-11-06T08:00:00.000Z");
    // Half an hour, and at 2 AM too.
    expect(night("2027-04-03T10:00:00Z", "Australia/Lord_Howe")).toBe("2027-04-03T16:30:00.000Z");
    // In Berlin clocks go back at 3 AM: the later one, once.
    expect(night("2027-10-30T20:00:00Z", "Europe/Berlin")).toBe("2027-10-31T02:00:00.000Z");
  });

  it("is always in the church's 3 AM and at most a day and a quarter of an hour away", () => {
    const start = Date.parse("2027-01-01T00:00:00Z");
    for (const timeZone of [
      "America/Chicago",
      "Europe/Berlin",
      "Australia/Sydney",
      "Asia/Kolkata",
    ]) {
      for (let step = 0; step < 365 * 4; step += 1) {
        const now = new Date(start + step * 6 * 3_600_000 + step * 61_000);
        const at = comingNight(now, timeZone);
        expect(timeThere(at, timeZone, "en-US"), `${timeZone} ${now.toISOString()}`).toBe("3 AM");
        const ahead = at.getTime() - now.getTime();
        expect(ahead).toBeGreaterThanOrEqual(15 * 60_000);
        expect(ahead).toBeLessThanOrEqual(25.25 * 3_600_000);
        expect(isTonight(at, now, timeZone) || ahead > 24.25 * 3_600_000).toBe(true);
      }
    }
  });
});

describe("how it is said", () => {
  const at = new Date("2026-12-31T09:00:00Z");
  it("is with the hour alone, and minutes where there are some", () => {
    expect(timeThere(at, "America/Chicago", "en-US")).toBe("3 AM");
    expect(timeThere(new Date("2026-12-31T09:10:00Z"), "America/Chicago", "en-US")).toBe("3:10 AM");
  });

  it("is tonight for the night to come, and not for a time of the day", () => {
    const now = new Date("2026-12-30T21:00:00Z");
    expect(isTonight(at, now, "America/Chicago")).toBe(true);
    expect(isTonight(new Date("2027-01-01T09:00:00Z"), now, "America/Chicago")).toBe(false);
    expect(isTonight(new Date("2026-12-31T18:00:00Z"), now, "America/Chicago")).toBe(false);
  });

  it("knows whether this device's clock shows the same", () => {
    const here = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(clocksDiffer(at, here)).toBe(false);
    expect(clocksDiffer(at, "Asia/Kathmandu")).toBe(true);
  });
});
