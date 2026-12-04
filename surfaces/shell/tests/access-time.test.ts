import { describe, expect, it } from "vitest";
import {
  customEnd,
  endDateTime,
  inSevenDays,
  instantOf,
  presetEnd,
  throughSunday,
  wallInputs,
  whenPhrase,
  zonedParts,
} from "../src/browser/access-time.js";

/**
 * When access ends (DESIGN.md §10.5, ADR 0097 design §3.9): every preset in the viewer's own time
 * zone, across calendar boundaries and daylight-saving changes, and what is sent to the API.
 */

const CHICAGO = "America/Chicago";
const LONDON = "Europe/London";
const AUCKLAND = "Pacific/Auckland";

describe("Through Sunday", () => {
  it("is the end of the coming Sunday, 23:59:59 in the viewer's time zone", () => {
    // Wednesday 26 November 2026, 10:00 in Chicago (16:00 UTC).
    const now = new Date("2026-11-26T16:00:00.000Z");
    const end = throughSunday(now, CHICAGO);
    expect(zonedParts(end, CHICAGO)).toMatchObject({
      day: 29,
      hour: 23,
      minute: 59,
      month: 11,
      second: 59,
      weekday: 0,
    });
    expect(end.toISOString()).toBe("2026-11-30T05:59:59.000Z");
  });

  it("is the end of today on a Sunday, however late", () => {
    // Sunday 29 November 2026, 23:30 in Chicago.
    const now = new Date("2026-11-30T05:30:00.000Z");
    expect(throughSunday(now, CHICAGO).toISOString()).toBe("2026-11-30T05:59:59.000Z");
  });

  it("is read in the viewer's zone, not UTC's: Saturday evening in Chicago is Sunday in UTC", () => {
    // Saturday 28 November 2026, 20:00 in Chicago is already Sunday 02:00 UTC.
    const now = new Date("2026-11-29T02:00:00.000Z");
    expect(zonedParts(now, CHICAGO).weekday).toBe(6);
    expect(throughSunday(now, CHICAGO).toISOString()).toBe("2026-11-30T05:59:59.000Z");
  });

  it("crosses a month and a year", () => {
    // Thursday 31 December 2026 in London.
    const now = new Date("2026-12-31T12:00:00.000Z");
    expect(throughSunday(now, LONDON).toISOString()).toBe("2027-01-03T23:59:59.000Z");
  });

  it("ends in the zone's own offset after a daylight-saving change during the week", () => {
    // Friday 27 March 2026 in London (GMT); the clocks go forward on Sunday 29 March, so Sunday ends
    // at 23:59:59 BST, 22:59:59 UTC.
    const now = new Date("2026-03-27T12:00:00.000Z");
    expect(throughSunday(now, LONDON).toISOString()).toBe("2026-03-29T22:59:59.000Z");
    // Friday 23 October 2026; clocks go back on Sunday 25 October: Sunday ends at 23:59:59 GMT.
    expect(throughSunday(new Date("2026-10-23T12:00:00.000Z"), LONDON).toISOString()).toBe(
      "2026-10-25T23:59:59.000Z",
    );
  });

  it("works in a zone ahead of UTC across the date line", () => {
    // Saturday 28 November 2026, 22:00 in Auckland (NZDT, +13) is Saturday 09:00 UTC.
    const now = new Date("2026-11-28T09:00:00.000Z");
    expect(throughSunday(now, AUCKLAND).toISOString()).toBe("2026-11-29T10:59:59.000Z");
  });
});

describe("In 7 days", () => {
  it("keeps the time of day across a daylight-saving change", () => {
    // Friday 6 March 2026, 18:00 in Chicago (CST); clocks go forward on 8 March.
    const now = new Date("2026-03-07T00:00:00.000Z");
    const end = inSevenDays(now, CHICAGO);
    expect(zonedParts(end, CHICAGO)).toMatchObject({ day: 13, hour: 18, minute: 0, month: 3 });
    // 18:00 CDT is 23:00 UTC: one hour short of 7 × 24 hours.
    expect(end.toISOString()).toBe("2026-03-13T23:00:00.000Z");
  });
});

describe("On a date, at a time", () => {
  it("reads the inputs in the viewer's time zone", () => {
    expect(customEnd("2026-12-02", "18:00", CHICAGO)?.toISOString()).toBe(
      "2026-12-03T00:00:00.000Z",
    );
  });

  it("moves a time the clocks skip forward by the change", () => {
    // 02:30 on 8 March 2026 does not exist in Chicago: the clocks go from 02:00 to 03:00.
    const end = customEnd("2026-03-08", "02:30", CHICAGO);
    expect(end?.toISOString()).toBe("2026-03-08T08:30:00.000Z");
    expect(end === undefined ? undefined : zonedParts(end, CHICAGO).hour).toBe(3);
  });

  it("takes the first of a time the clocks repeat", () => {
    // 01:30 on 1 November 2026 happens twice in Chicago: first CDT (06:30 UTC), then CST.
    expect(customEnd("2026-11-01", "01:30", CHICAGO)?.toISOString()).toBe(
      "2026-11-01T06:30:00.000Z",
    );
  });

  it("refuses what is not a real date or time", () => {
    for (const [date, time] of [
      ["2026-02-30", "10:00"],
      ["2026-13-01", "10:00"],
      ["2026-12-01", "24:00"],
      ["2026-12-01", "10:60"],
      ["", "10:00"],
      ["2026-12-01", ""],
      ["tomorrow", "noon"],
    ] as const) {
      expect(customEnd(date, time, CHICAGO), `${date} ${time}`).toBeUndefined();
    }
  });

  it("starts its fields from an instant, in the viewer's zone", () => {
    expect(wallInputs(new Date("2026-12-03T00:00:00.000Z"), CHICAGO)).toEqual({
      date: "2026-12-02",
      time: "18:00",
    });
  });
});

describe("what is sent", () => {
  it("sends a whole second, as the API's canonical instant, and nothing for No end", () => {
    const now = new Date("2026-11-26T16:00:00.123Z");
    expect(presetEnd("none", now, CHICAGO)).toBeNull();
    expect(presetEnd("24h", now, CHICAGO)?.toISOString()).toBe("2026-11-27T16:00:00.000Z");
    expect(presetEnd("7d", now, CHICAGO)?.toISOString()).toBe("2026-12-03T16:00:00.000Z");
    expect(presetEnd("sunday", now, CHICAGO)?.toISOString()).toBe("2026-11-30T05:59:59.000Z");
    expect(
      presetEnd("custom", now, CHICAGO, { date: "2026-12-02", time: "18:00" })?.toISOString(),
    ).toBe("2026-12-03T00:00:00.000Z");
    expect(presetEnd("custom", now, CHICAGO, { date: "", time: "" })).toBeUndefined();
  });

  it("round-trips through instantOf for every hour of a daylight-saving day", () => {
    for (let hour = 0; hour < 24; hour += 1) {
      const instant = instantOf(
        { day: 25, hour, minute: 15, month: 10, second: 0, year: 2026 },
        LONDON,
      );
      const back = zonedParts(instant, LONDON);
      expect(back.day, String(hour)).toBe(25);
      expect(back.minute).toBe(15);
    }
  });
});

describe("how an end reads", () => {
  it("names the day and time in the viewer's zone", () => {
    expect(endDateTime(new Date("2026-11-30T05:59:59.000Z"), CHICAGO, "en-GB")).toBe(
      "Sun 29 Nov, 23:59",
    );
  });

  it("says today or tomorrow with the time, and otherwise the date", () => {
    const now = new Date("2026-11-26T16:00:00.000Z");
    expect(whenPhrase(new Date("2026-11-26T23:00:00.000Z"), now, CHICAGO, "en-GB")).toBe(
      "today at 17:00",
    );
    expect(whenPhrase(new Date("2026-11-27T15:30:00.000Z"), now, CHICAGO, "en-GB")).toBe(
      "tomorrow at 09:30",
    );
    expect(whenPhrase(new Date("2026-12-10T15:30:00.000Z"), now, CHICAGO, "en-GB")).toBe("10 Dec");
    expect(whenPhrase(new Date("2027-02-10T15:30:00.000Z"), now, CHICAGO, "en-GB")).toBe(
      "10 Feb 2027",
    );
  });
});
