import type { BackupRuns, InstallationReportReading } from "./installation-report.js";
import { installationReportProblemDetails } from "./storage-encryption-check.js";

/**
 * `pnpm doctor`'s `backup.recent` (ADR 0102 §11; decision B4; slice S6b): whether this installation
 * has a recent backup, **as the installer last recorded it**. Doctor runs in a container: it never
 * runs a backup, reads the share, or opens a repository. The installer records every run's end in
 * the installation report, and this check reads that.
 *
 * - **`pass`** when the last run succeeded and was checked, no longer ago than BACKUP_WARN_HOURS
 *   (decision B4's default: 26 hours), and found nothing a stopped run left behind.
 * - **`warning`** when there is no successful backup yet, the last success is older than
 *   BACKUP_WARN_HOURS, the last run failed, the last run found a stopped run's staging, or the
 *   nightly schedule is not set up; and when a configured report can't be used. A missing backup is
 *   a warning, never a failure: the installation still runs without one, and decision B4 asks for a
 *   warning.
 * - **`warning`** too when the last weekly restore check failed, or none has passed for more than
 *   {@link CHECK_WARN_HOURS} hours (slice S6c). Before the first check, it says when that runs.
 * - **`skipped`** when no report is configured, as in a manual deployment, and when backups are not
 *   configured or not reported, which `backup.storage` already warns about.
 *
 * **Nothing from the host.** Run identifiers, fixed words and times only: why a run failed stays on
 * the host (`ekklesia-install status`), since it may name a path there.
 */

export type BackupRecentCheckId = "backup.recent";
export const BACKUP_RECENT_CHECK_ID: BackupRecentCheckId = "backup.recent";

export interface BackupRecentCheck {
  readonly id: BackupRecentCheckId;
  readonly status: "pass" | "skipped" | "warning";
  readonly summary: string;
  readonly details: readonly string[];
}

const RECORDED_ONLY =
  "As the installer last recorded it: Doctor does not run backups or read the backup storage.";

const WHY = "`sudo deploy/ekklesia-install status` on the host says why the last run failed.";

const HOUR = 60 * 60 * 1000;

/** A week and a day: one missed or late weekly check is not yet a warning; a second is. */
export const CHECK_WARN_HOURS = 8 * 24;

function check(
  status: BackupRecentCheck["status"],
  summary: string,
  details: readonly string[],
): BackupRecentCheck {
  return Object.freeze({
    details: Object.freeze([...details]),
    id: BACKUP_RECENT_CHECK_ID,
    status,
    summary,
  });
}

/** Milliseconds since `then`; a time after `now` (a clock set back) counts as just now. */
function elapsedSince(then: string, now: number): number {
  return Math.max(0, now - Date.parse(then));
}

function hours(count: number): string {
  return count === 1 ? "1 hour" : `${count} hours`;
}

function runsCheck(runs: BackupRuns, now: number): BackupRecentCheck {
  const { last, lastSuccess, stagingLeft, warnAfterHours } = runs;
  // The limit is compared with the elapsed time itself; whole hours are only for display.
  const elapsed =
    lastSuccess === undefined ? undefined : elapsedSince(lastSuccess.completedAt, now);
  const age = elapsed === undefined ? undefined : Math.floor(elapsed / HOUR);
  const details = [
    RECORDED_ONLY,
    `Doctor warns once the last successful, checked backup is more than ${hours(warnAfterHours)} old (BACKUP_WARN_HOURS).`,
    last === undefined
      ? "Last run: none yet. The first runs at the next scheduled time; run one now with `sudo deploy/ekklesia-install backup`."
      : last.result === "succeeded"
        ? `Last run: ${last.run}, completed ${last.completedAt}: succeeded, read back and checked.`
        : `Last run: ${last.run}, ended ${last.completedAt}: FAILED. ${WHY}`,
    lastSuccess === undefined || age === undefined
      ? "Last successful backup: none yet."
      : `Last successful backup: ${lastSuccess.run}, completed ${lastSuccess.completedAt}, ${hours(age)} ago.`,
  ];
  const { lastCheck, lastCheckPass } = runs;
  const checkElapsed =
    lastCheckPass === undefined ? undefined : elapsedSince(lastCheckPass.completedAt, now);
  const checkAge = checkElapsed === undefined ? undefined : Math.floor(checkElapsed / HOUR);
  details.push(
    lastCheck === undefined
      ? "Restore check: none yet. Each week the newest complete run's database is restored into a disposable PostgreSQL, and the migration plan against it must be empty; run one now with `sudo deploy/ekklesia-install backup --check`."
      : lastCheck.result === "passed"
        ? `Last restore check: ${lastCheck.check}, completed ${lastCheck.completedAt}: passed, run ${lastCheck.run ?? "unknown"} restored and its migration plan empty.`
        : `Last restore check: ${lastCheck.check}, ended ${lastCheck.completedAt}: FAILED. \`sudo deploy/ekklesia-install status\` on the host says why.`,
  );
  if (lastCheck !== undefined) {
    details.push(
      lastCheckPass === undefined || checkAge === undefined
        ? "Last passing restore check: none yet."
        : `Last passing restore check: ${lastCheckPass.check}, run ${lastCheckPass.run}, ${hours(checkAge)} ago.`,
    );
  }
  if (stagingLeft) {
    details.push(
      "The last run found what an earlier, stopped run had left in the backup staging, and removed it. Something stopped that run before it finished: the host shutting down, or the run being killed.",
    );
  }
  if (lastSuccess === undefined || elapsed === undefined || age === undefined) {
    return check(
      "warning",
      last === undefined ? "No backup yet" : "No successful backup yet",
      details,
    );
  }
  if (elapsed > warnAfterHours * HOUR) {
    return check(
      "warning",
      `Last successful backup is more than ${hours(warnAfterHours)} old (${hours(age)})`,
      details,
    );
  }
  if (last?.result === "failed") {
    return check("warning", "Last backup run failed", details);
  }
  if (stagingLeft) {
    return check("warning", "A backup run was stopped before it finished", details);
  }
  if (lastCheck?.result === "failed") {
    return check("warning", "Last restore check failed", details);
  }
  if (
    checkElapsed !== undefined &&
    checkAge !== undefined &&
    checkElapsed > CHECK_WARN_HOURS * HOUR
  ) {
    return check(
      "warning",
      `No restore check has passed for more than ${hours(CHECK_WARN_HOURS)} (${hours(checkAge)})`,
      details,
    );
  }
  return check("pass", `Last backup ${hours(age)} ago, read back and checked`, details);
}

/** The check, from a reading of the installation report, at `now` (milliseconds since the epoch). */
export function backupRecentCheck(
  reading: InstallationReportReading,
  now: number,
): BackupRecentCheck {
  if (reading.kind === "not-configured") {
    return check("skipped", "Backup runs not recorded", [
      "No installation report is configured (EKKLESIA_INSTALLATION_REPORT_FILE). The installer writes one with every backup run it makes; a manual deployment has none.",
    ]);
  }
  if (reading.kind === "unreadable") {
    return check("warning", "Backup runs: no usable installation report", [
      ...installationReportProblemDetails(reading),
      RECORDED_ONLY,
    ]);
  }
  const section = reading.report.backups;
  if (section === undefined || section.destination === "not-configured") {
    return check("skipped", "Backups not configured", [
      "This installation has no backup destination, so nothing is backed up: backup.storage says so.",
    ]);
  }
  if (section.runs === undefined) {
    return check("warning", "Nightly backup not scheduled", [
      "The installation report holds no backup runs: the installer has not set up the nightly backup's schedule yet. Run the installer again on the host.",
    ]);
  }
  return runsCheck(section.runs, now);
}

/** The check when reading the report failed in a way the reader did not foresee: never a pass. */
export function unreadableBackupRecentCheck(): BackupRecentCheck {
  return check("warning", "Backup runs: no usable installation report", [
    "The installation report could not be read.",
    "Nothing in it is shown or relied on.",
  ]);
}
