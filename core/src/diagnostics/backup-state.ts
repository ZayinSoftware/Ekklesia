import type {
  BackupAnchors,
  BackupRuns,
  InstallationReportReading,
} from "./installation-report.js";

/**
 * How well backups protect this installation, in one of six states (ADR 0135 §9), from what the
 * installer last recorded. Settings → System and the Overview show it and Doctor's `backup.recent`
 * names it, so they can't disagree. Only a backup that was restored once to check it counts as
 * protection: neither a backup place, a recovery kit nor a backup alone does.
 */

const HOUR = 60 * 60 * 1000;

/** A week and a day: one missed or late weekly check is not yet a warning; a second is. */
export const CHECK_WARN_HOURS = 8 * 24;

/** The first backup starts by itself within 15 minutes of being due, unless something else runs there. */
const FIRST_BACKUP_LATE_HOURS = 1;

/**
 * - `not-set-up`: there is no backup place.
 * - `place-set`: there is one, and no backup has started.
 * - `first-running`: the first backup is being made, or has not been checked yet, or no audit
 *   checkpoint is beside it yet, which a restore needs.
 * - `backed-up`: the newest backup succeeded and is recent, one was restored to check it, and an
 *   audit checkpoint is there.
 * - `failed`: the newest backup, or the newest check of one, failed.
 * - `overdue`: no backup, or no check of one, has succeeded for longer than it may, or the first of all
 *   has not started an hour after it was due.
 *
 * And two that say nothing about backups: `not-reported` without a report, as in a manual deployment,
 * and `unreadable` with one that can't be used.
 */
export type BackupState =
  | "not-set-up"
  | "place-set"
  | "first-running"
  | "backed-up"
  | "failed"
  | "overdue"
  | "not-reported"
  | "unreadable";

export interface BackupStanding {
  readonly state: BackupState;
  /** With `failed` and `overdue`: which of the two it is about. */
  readonly problem?: "backup" | "check";
  /** When the last backup that was read back completed, RFC 3339 in UTC. */
  readonly lastSuccessAt?: string;
  /**
   * Since when a backup has been under way, whoever or whatever started it. The state beside it is still
   * that of the ones before it: a backup that has not ended protects nothing.
   */
  readonly runningSince?: string;
}

/** Milliseconds since `then`; a time after `now` (a clock set back) counts as just now. */
export function elapsedSince(then: string, now: number): number {
  return Math.max(0, now - Date.parse(then));
}

function judge(
  runs: BackupRuns,
  anchors: BackupAnchors | undefined,
  now: number,
): Pick<BackupStanding, "problem" | "state"> {
  const { checkSchedule, checkScheduledAt, firstDueAt, firstStartedAt, last } = runs;
  const { lastCheck, lastCheckPass } = runs;
  const longerAgo = (then: string, hours: number): boolean =>
    elapsedSince(then, now) > hours * HOUR;
  if (last?.result === "failed") {
    return { problem: "backup", state: "failed" };
  }
  if (runs.lastSuccess === undefined) {
    if (firstDueAt !== undefined && longerAgo(firstDueAt, FIRST_BACKUP_LATE_HOURS)) {
      return { problem: "backup", state: "overdue" };
    }
    // The schedule's start stands for the setup's: the installer records both in one run.
    const since = firstStartedAt ?? checkScheduledAt;
    if (since !== undefined && longerAgo(since, runs.warnAfterHours)) {
      return { problem: "backup", state: "overdue" };
    }
    return { state: firstStartedAt === undefined ? "place-set" : "first-running" };
  }
  if (longerAgo(runs.lastSuccess.completedAt, runs.warnAfterHours)) {
    return { problem: "backup", state: "overdue" };
  }
  if (lastCheck?.result === "failed") {
    return { problem: "check", state: "failed" };
  }
  // A restore compares the audit history with a copied checkpoint, and stops when there is none. The
  // first copy comes some minutes after the installation, so often after the first check.
  if (lastCheckPass === undefined || anchors?.lastCopy?.through === undefined) {
    const due =
      checkSchedule !== undefined &&
      checkScheduledAt !== undefined &&
      !longerAgo(checkScheduledAt, CHECK_WARN_HOURS);
    return due ? { state: "first-running" } : { problem: "check", state: "overdue" };
  }
  return longerAgo(lastCheckPass.completedAt, CHECK_WARN_HOURS)
    ? { problem: "check", state: "overdue" }
    : { state: "backed-up" };
}

/** The state, from a reading of the installation report, at `now` (milliseconds since the epoch). */
export function backupStanding(reading: InstallationReportReading, now: number): BackupStanding {
  if (reading.kind === "not-configured") return Object.freeze({ state: "not-reported" });
  if (reading.kind === "unreadable") return Object.freeze({ state: "unreadable" });
  const section = reading.report.backups;
  if (section === undefined || section.destination === "not-configured") {
    return Object.freeze({ state: "not-set-up" });
  }
  // The place is recorded before the nightly schedule is.
  if (section.runs === undefined) return Object.freeze({ state: "place-set" });
  const lastSuccessAt = section.runs.lastSuccess?.completedAt;
  const { startedAt, warnAfterHours } = section.runs;
  // The installer ends one that was stopped at its next tick. Where no tick comes, none is under way.
  const running =
    startedAt !== undefined && elapsedSince(startedAt, now) <= warnAfterHours * HOUR
      ? startedAt
      : undefined;
  return Object.freeze({
    ...judge(section.runs, section.anchors, now),
    ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }),
    ...(running === undefined ? {} : { runningSince: running }),
  });
}
