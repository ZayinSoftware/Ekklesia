import { describe, expect, it } from "vitest";
import { backupRecentCheck } from "../src/diagnostics/backup-recent-check.js";
import { backupStanding, CHECK_WARN_HOURS } from "../src/diagnostics/backup-state.js";
import {
  BACKUP_PROTECTIONS,
  parseInstallationReport,
} from "../src/diagnostics/installation-report.js";

/**
 * The six backup states (ADR 0135 §9), each from the report its real cause leaves, and gone once the
 * cause is.
 */

type Entry = Record<string, unknown>;

const NOW = Date.parse("2027-06-03T12:00:00Z");
const RUN = "20270603T023012Z-0123abcd";
const CHECK = "20270603T030000Z-0000000c";

/** So many hours before now, as the installer records a time. */
function ago(hours: number): string {
  return new Date(NOW - hours * 3_600_000).toISOString().replace(/\.\d{3}Z$/u, "Z");
}

/** The audit's checkpoints beside the backups: a copy that holds one, unless a test says otherwise. */
const COPIED: Entry = {
  lastAttempt: { at: ago(1), result: "succeeded" },
  lastCopy: { at: ago(1), through: "48" },
};

function standing(runs?: Entry, anchors: Entry | null = COPIED) {
  const reading = parseInstallationReport({
    backups: {
      ...(anchors === null ? {} : { anchors }),
      destination: "share",
      protections: BACKUP_PROTECTIONS.map((id) => ({ id, state: "unverified" })),
      ...(runs === undefined
        ? {}
        : {
            runs: {
              checkSchedule: "sun 04:30",
              checkScheduledAt: ago(1),
              stagingLeft: false,
              warnAfterHours: 26,
              ...runs,
            },
          }),
    },
    format: "ekklesia-installation-report",
    version: 1,
  });
  expect(reading.kind).toBe("read");
  return { doctor: backupRecentCheck(reading, NOW), ...backupStanding(reading, NOW) };
}

const succeeded = (hours: number): Entry => ({
  last: { completedAt: ago(hours), result: "succeeded", run: RUN },
  lastSuccess: { completedAt: ago(hours), run: RUN },
});
const passed = (hours: number): Entry => ({
  lastCheck: { check: CHECK, completedAt: ago(hours), result: "passed", run: RUN },
  lastCheckPass: { check: CHECK, completedAt: ago(hours), run: RUN },
});

describe("the six backup states (ADR 0135 §9)", () => {
  it("knows a place without a backup, before and after the schedule is set up", () => {
    expect(standing()).toMatchObject({ state: "place-set" });
    expect(standing({})).toMatchObject({ state: "place-set" });
  });

  it("knows the first backup, from its start until one was restored to check it", () => {
    expect(standing({ firstStartedAt: ago(0.1) })).toMatchObject({ state: "first-running" });
    expect(standing(succeeded(0.1))).toMatchObject({
      lastSuccessAt: ago(0.1),
      state: "first-running",
    });
    expect(standing({ ...succeeded(0.1), ...passed(0) })).toMatchObject({ state: "backed-up" });
  });

  it("waits for an audit checkpoint beside the backup, which a restore needs", () => {
    const checked = { ...succeeded(0.1), ...passed(0) };
    const lastAttempt = { at: ago(0.1), result: "succeeded" };
    for (const anchors of [
      null,
      { lastAttempt: { ...lastAttempt, result: "failed" } },
      { lastAttempt, lastCopy: { at: ago(0.1) } },
    ]) {
      expect(standing(checked, anchors)).toMatchObject({ state: "first-running" });
      // Something is wrong when none came for as long as a check may be late.
      expect(
        standing({ ...checked, checkScheduledAt: ago(CHECK_WARN_HOURS + 1) }, anchors),
      ).toMatchObject({ problem: "check", state: "overdue" });
    }
    expect(standing(checked)).toMatchObject({ state: "backed-up" });
  });

  it("calls a first backup that never came, or never ended, overdue", () => {
    const late = { problem: "backup", state: "overdue" };
    expect(standing({ checkScheduledAt: ago(27) })).toMatchObject(late);
    expect(standing({ firstStartedAt: ago(27) })).toMatchObject(late);
    expect(standing({ checkScheduledAt: ago(27), firstStartedAt: ago(0.1) })).toMatchObject({
      state: "first-running",
    });
  });

  it("calls the first backup overdue an hour after it was due, and not once it has started", () => {
    expect(standing({ firstDueAt: ago(0.9) })).toMatchObject({ state: "place-set" });
    expect(standing({ firstDueAt: ago(1.1) })).toMatchObject({
      problem: "backup",
      state: "overdue",
    });
    expect(standing({ firstStartedAt: ago(1.1) })).toMatchObject({ state: "first-running" });
  });

  it("says since when a backup has been under way, beside how the ones before it left things", () => {
    const failed = { last: { completedAt: ago(1), result: "failed", run: RUN } };
    for (const [runs, state] of [
      [{ firstStartedAt: ago(0.1) }, "first-running"],
      [{ ...succeeded(20), ...passed(19) }, "backed-up"],
      [failed, "failed"],
    ] as const) {
      expect(standing({ ...runs, startedAt: ago(0.1) })).toMatchObject({
        runningSince: ago(0.1),
        state,
      });
      expect(standing(runs)).not.toHaveProperty("runningSince");
      // No backup runs for longer than one may be late: this server went away in the middle of it.
      expect(standing({ ...runs, startedAt: ago(26.1) })).not.toHaveProperty("runningSince");
    }
    expect(standing({ ...failed, startedAt: ago(0.1) }).doctor.details).toContain(
      `A run has been under way since ${ago(0.1)}.`,
    );
  });

  it("says that the newest backup failed, whether or not an earlier one succeeded", () => {
    const failed = { last: { completedAt: ago(1), result: "failed", run: RUN } };
    expect(standing(failed)).toMatchObject({ problem: "backup", state: "failed" });
    for (const hours of [25, 60]) {
      expect(
        standing({
          ...failed,
          ...passed(20),
          lastSuccess: { completedAt: ago(hours), run: "20270602T023012Z-0123abcd" },
        }),
      ).toMatchObject({ lastSuccessAt: ago(hours), problem: "backup", state: "failed" });
    }
  });

  it("is overdue without a recent backup, or without a recent check of one", () => {
    expect(standing({ ...succeeded(25.9), ...passed(20) })).toMatchObject({ state: "backed-up" });
    expect(standing({ ...succeeded(26.1), ...passed(20) })).toMatchObject({
      problem: "backup",
      state: "overdue",
    });
    const unchecked = { problem: "check", state: "overdue" };
    const checkedAgo = (hours: number) => standing({ ...succeeded(1), ...passed(hours) });
    expect(checkedAgo(CHECK_WARN_HOURS - 1)).toMatchObject({ state: "backed-up" });
    expect(checkedAgo(CHECK_WARN_HOURS + 1)).toMatchObject(unchecked);
    expect(
      standing({ ...succeeded(1), checkScheduledAt: ago(CHECK_WARN_HOURS + 1) }),
    ).toMatchObject(unchecked);
  });

  it("says that a check failed, and is backed up again once one passes", () => {
    const failedCheck = {
      ...succeeded(1),
      lastCheck: { check: CHECK, completedAt: ago(0.5), result: "failed" },
    };
    expect(standing(failedCheck)).toMatchObject({ problem: "check", state: "failed" });
    expect(standing({ ...failedCheck, ...passed(0.1) })).toMatchObject({ state: "backed-up" });
  });

  it("is backed up only when Doctor finds nothing wrong either, but for what a run left behind", () => {
    const good = standing({ ...succeeded(1), ...passed(0.5) });
    expect(good.doctor.status).toBe("pass");
    expect(good.doctor.details.join("\n")).toContain("State: backed up");
    const left = standing({ ...succeeded(1), ...passed(0.5), stagingLeft: true });
    expect(left).toMatchObject({ doctor: { status: "warning" }, state: "backed-up" });
  });

  it("refuses a report that says the first backup is due or under way after it was", () => {
    const kind = (runs: Entry) =>
      parseInstallationReport({
        backups: {
          destination: "share",
          protections: BACKUP_PROTECTIONS.map((id) => ({ id, state: "unverified" })),
          runs: { stagingLeft: false, warnAfterHours: 26, ...runs },
        },
        format: "ekklesia-installation-report",
        version: 1,
      }).kind;
    expect(kind({ firstDueAt: ago(2) })).toBe("read");
    expect(kind({ firstStartedAt: ago(2), startedAt: ago(2) })).toBe("read");
    expect(kind({ ...succeeded(1), startedAt: ago(0) })).toBe("read");
    for (const runs of [
      { ...succeeded(1), firstStartedAt: ago(2) },
      { ...succeeded(1), firstDueAt: ago(2) },
      { firstDueAt: ago(2), firstStartedAt: ago(1) },
      { firstDueAt: "yesterday" },
      { startedAt: "just now" },
    ]) {
      expect(kind(runs), JSON.stringify(runs)).toBe("unreadable");
    }
  });
});
