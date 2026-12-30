import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeTimeZone,
  deviceTimeZone,
  matchingTimeZones,
  timeZoneChoices,
} from "../src/browser/time-zones.js";

/** How Settings names and finds a time zone (ADR 0142): by place and by what its time is called. */

const SUMMER = new Date("2026-07-01T18:30:00Z");
const WINTER = new Date("2026-12-26T18:30:00Z");

afterEach(() => vi.restoreAllMocks());

describe("describeTimeZone", () => {
  it("says the place, what its time is called, and what a clock there shows", () => {
    expect(describeTimeZone("America/Denver", WINTER, "en-US")).toEqual({
      id: "America/Denver",
      name: "Mountain Time",
      place: "Denver",
      time: expect.stringMatching(/^11:30\sAM$/u),
    });
    // The name is the same all year; only the clock follows the season.
    expect(describeTimeZone("America/Denver", SUMMER, "en-US")).toMatchObject({
      name: "Mountain Time",
      time: expect.stringMatching(/^12:30\sPM$/u),
    });
  });

  it("reads a place as a person writes it", () => {
    const place = (id: string) => describeTimeZone(id, WINTER, "en-US").place;
    expect(place("America/Argentina/Buenos_Aires")).toBe("Buenos Aires");
    expect(place("America/Port-au-Prince")).toBe("Port-au-Prince");
    expect(place("America/St_Johns")).toBe("St. Johns");
  });

  it("still shows the place of a time zone this browser doesn't know", () => {
    expect(describeTimeZone("America/New_Town", WINTER)).toEqual({
      id: "America/New_Town",
      name: "",
      place: "New Town",
      time: "",
    });
  });
});

describe("deviceTimeZone", () => {
  const device = (timeZone: string | undefined) => {
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
      timeZone,
    } as Intl.ResolvedDateTimeFormatOptions);
    return deviceTimeZone();
  };

  it("is suggested only when it is a place, which UTC and an offset aren't", () => {
    expect(device("Europe/Lisbon")).toBe("Europe/Lisbon");
    for (const timeZone of ["UTC", "Etc/UTC", "Etc/GMT+7", "+05:00", undefined]) {
      expect(device(timeZone), String(timeZone)).toBeUndefined();
    }
  });
});

describe("choosing from the list", () => {
  const choices = timeZoneChoices([null, undefined, "America/New_Town"], WINTER, "en-US");
  const found = (typed: string) => matchingTimeZones(choices, typed).map((choice) => choice.id);

  it("holds every place once, by name, with the one that is set even if this browser doesn't know it", () => {
    const ids = choices.map((choice) => choice.id);
    expect(ids.length).toBeGreaterThan(300);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("America/New_Town");
    expect(ids.some((id) => id === "UTC" || id.startsWith("Etc/"))).toBe(false);
    const places = choices.map((choice) => choice.place);
    expect(places).toEqual([...places].sort((left, right) => left.localeCompare(right, "en-US")));
  });

  it("finds a place by its name, its region, or what its time is called", () => {
    expect(found("denver")).toEqual(["America/Denver"]);
    expect(found("Mountain Time")).toContain("America/Denver");
    expect(found("sao paulo")).toEqual(["America/Sao_Paulo"]);
    expect(found("são")).toContain("America/Sao_Paulo");
    expect(found("europe lis")).toEqual(["Europe/Lisbon"]);
    expect(found("st johns")).toContain("America/St_Johns");
    // Words match from their start, so a few letters don't bring up half the world.
    expect(found("enver")).toEqual([]);
    expect(found("nowhere at all")).toEqual([]);
    expect(found("   ")).toHaveLength(choices.length);
  });
});
