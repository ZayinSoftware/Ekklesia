import { describe, expect, it } from "vitest";
import {
  INSTALLATION_TIME_ZONE_MAX_LENGTH,
  isInstallationTimeZone,
} from "../src/installation/index.js";

/** Which names the church's time zone can be set to (ADR 0142): places this server knows, only. */
describe("the church's time zone", () => {
  it("accepts every place this server can calculate with", () => {
    const places = Intl.supportedValuesOf("timeZone");
    expect(places.length).toBeGreaterThan(300);
    expect(places.filter((place) => !isInstallationTimeZone(place))).toEqual([]);
  });

  it("accepts either name of a place that has two, because browsers differ in which they give", () => {
    for (const name of ["Asia/Kolkata", "Asia/Calcutta", "Europe/Kyiv", "Europe/Kiev"]) {
      expect(isInstallationTimeZone(name), name).toBe(true);
    }
  });

  it("refuses an offset and UTC, which are wrong for part of the year where clocks change", () => {
    for (const name of ["UTC", "GMT", "Etc/UTC", "Etc/GMT+7", "+05:00", "EST", "CST6CDT"]) {
      expect(isInstallationTimeZone(name), name).toBe(false);
    }
  });

  it("refuses a place this server doesn't know, and anything that isn't a name", () => {
    for (const value of [
      "America/Springfield_Nowhere",
      "Mars/Phobos",
      "America/",
      "America",
      "america/denver",
      " America/Denver",
      "America/Denver\n",
      "America/Denver; DROP TABLE",
      `America/${"A".repeat(INSTALLATION_TIME_ZONE_MAX_LENGTH)}`,
      "",
      null,
      undefined,
      7,
      {},
    ]) {
      expect(isInstallationTimeZone(value), String(value)).toBe(false);
    }
  });
});
