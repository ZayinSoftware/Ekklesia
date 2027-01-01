import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  type InstallationReportReading,
  parseInstallationReport,
  REPORTED_UPDATES_MAX,
} from "../src/diagnostics/installation-report.js";
import { platformUpdateCheck } from "../src/diagnostics/platform-update-check.js";

/**
 * The platform's own updates in the installation report, and what Doctor says of what one left (ADR 0152 §7, §13).
 * The fixture is what the installer wrote (tests/installer-platform-update.test.ts).
 */

const reading = (updates: unknown): InstallationReportReading =>
  parseInstallationReport({ format: "ekklesia-installation-report", updates, version: 1 });
const entry = (change: Record<string, unknown> = {}) => ({
  at: "2026-12-30T09:00:00Z",
  from: "0.2.15",
  reason: null,
  result: "installed",
  to: "0.2.16",
  ...change,
});
const section = (change: Record<string, unknown> = {}) => ({
  copyLeft: false,
  history: [entry()],
  oldProxy: false,
  stuck: false,
  ...change,
});

describe("updates in the installation report", () => {
  it("are read as the installer writes them", async () => {
    const lines = (
      await readFile(new URL("fixtures/platform-update/updates.jsonl", import.meta.url), "utf8")
    )
      .trim()
      .split("\n");
    for (const line of lines) {
      expect(reading(JSON.parse(line)), line).toEqual({
        kind: "read",
        report: { updates: JSON.parse(line), version: 1 },
      });
    }
  });

  it.each([
    ["one that was installed for a reason", [entry({ reason: "FAILED" })]],
    ["one that was undone for none", [entry({ result: "undone" })]],
    [
      "one that was undone because the server was off",
      [entry({ reason: "OFF", result: "undone" })],
    ],
    ["one that ended in another way", [entry({ result: "lost" })]],
    ["one to no version", [entry({ to: "the newest" })]],
    ["one with the server's own words", [entry({ log: "/var/lib" })]],
    ["one at no moment", [entry({ at: "yesterday" })]],
    ["more of them than are told", Array.from({ length: REPORTED_UPDATES_MAX + 1 }, () => entry())],
  ])("make the report unreadable with %s", (_, history) => {
    expect(reading(section()).kind).toBe("read");
    expect(reading(section({ history })).kind).toBe("unreadable");
  });
});

describe("platform.update", () => {
  it("passes when nothing is left, whatever became of the last one", () => {
    for (const updates of [
      undefined,
      section(),
      section({ history: [entry({ reason: "NOT_WELL", result: "undone" })] }),
    ]) {
      expect(platformUpdateCheck(reading(updates))).toMatchObject({ status: "pass" });
    }
  });

  it("warns of a copy or a proxy that is left, and of an update that can't be undone, and never fails", () => {
    expect(platformUpdateCheck(reading(section({ copyLeft: true })))).toMatchObject({
      status: "warning",
      summary: "A copy of the database is left from an update",
    });
    expect(platformUpdateCheck(reading(section({ copyLeft: true, stuck: true })))).toMatchObject({
      status: "warning",
      summary: "An update could not be undone",
    });
    expect(platformUpdateCheck(reading(section({ oldProxy: true })))).toMatchObject({
      status: "warning",
      summary: "The proxy is still the one from before an update",
    });
  });

  it("is skipped where no report says it", () => {
    for (const none of [
      { kind: "not-configured" },
      { kind: "unreadable", problem: "missing" },
    ] as const) {
      expect(platformUpdateCheck(none)).toMatchObject({ status: "skipped" });
    }
  });
});
