import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { backupRecentCheck } from "../src/diagnostics/backup-recent-check.js";
import {
  BACKUP_PROTECTIONS,
  type InstallationReportReading,
  parseInstallationReport,
} from "../src/diagnostics/installation-report.js";

/**
 * The report's backup runs and Doctor's `backup.recent` (ADR 0102 §11; decision B4; slice S6b). The
 * reader accepts the runs only whole and consistent, as the installer writes them; the check passes
 * only for a recent, checked backup, and warns, never fails, otherwise. The installer's own writer
 * is run at the end, so the two can't drift apart.
 */

type Entry = Record<string, unknown>;

const NIGHT = "20270603T023012Z-0123abcd";
const NIGHT_DONE = "2027-06-03T02:41:00Z";
const EARLIER = "20270601T023000Z-00000001";
const EARLIER_DONE = "2027-06-01T02:40:00Z";
const HOUR = 60 * 60 * 1000;

function report(runs: unknown): Entry {
  return {
    format: "ekklesia-installation-report",
    version: 1,
    backups: {
      destination: "share",
      transport: { state: "encrypted", checkedAt: NIGHT_DONE },
      ...(runs === undefined ? {} : { runs }),
      protections: BACKUP_PROTECTIONS.map((id) => ({ id, state: "unverified" })),
    },
  };
}

function succeeded(extra: Entry = {}): Entry {
  return {
    warnAfterHours: 26,
    last: { run: NIGHT, result: "succeeded", completedAt: NIGHT_DONE },
    lastSuccess: { run: NIGHT, completedAt: NIGHT_DONE },
    stagingLeft: false,
    ...extra,
  };
}

function failed(extra: Entry = {}): Entry {
  return {
    warnAfterHours: 26,
    last: { run: NIGHT, result: "failed", completedAt: NIGHT_DONE },
    lastSuccess: { run: EARLIER, completedAt: EARLIER_DONE },
    stagingLeft: false,
    ...extra,
  };
}

function read(runs: unknown): InstallationReportReading {
  return parseInstallationReport(report(runs));
}

function at(time: string, hours = 0): number {
  return Date.parse(time) + hours * HOUR;
}

describe("the report's backup runs", () => {
  it("reads the limit, the last run and the last success", () => {
    expect(read(failed())).toMatchObject({
      kind: "read",
      report: {
        backups: {
          runs: {
            warnAfterHours: 26,
            last: { run: NIGHT, result: "failed", completedAt: NIGHT_DONE },
            lastSuccess: { run: EARLIER, completedAt: EARLIER_DONE },
            stagingLeft: false,
          },
        },
      },
    });
    expect(read({ warnAfterHours: 168, stagingLeft: false })).toMatchObject({
      kind: "read",
      report: { backups: { runs: { warnAfterHours: 168, stagingLeft: false } } },
    });
    // Reports from before the schedule have no runs, and are still read.
    expect(read(undefined)).toMatchObject({ kind: "read" });
  });

  it("refuses runs that are not whole, or that contradict themselves", () => {
    const refused: unknown[] = [
      succeeded({ warnAfterHours: 24 }),
      succeeded({ warnAfterHours: 169 }),
      succeeded({ warnAfterHours: 26.5 }),
      succeeded({ warnAfterHours: "26" }),
      succeeded({ stagingLeft: "no" }),
      succeeded({ last: { run: "yesterday", result: "succeeded", completedAt: NIGHT_DONE } }),
      succeeded({ last: { run: NIGHT, result: "checked", completedAt: NIGHT_DONE } }),
      succeeded({ last: { run: NIGHT, result: "succeeded", completedAt: "2027-06-03" } }),
      failed({ lastSuccess: { run: EARLIER, completedAt: "2027-02-30T02:40:00Z" } }),
      // A run that succeeded is the last success.
      succeeded({ lastSuccess: { run: EARLIER, completedAt: EARLIER_DONE } }),
      succeeded({ lastSuccess: undefined }),
      // Only a run says it found an earlier run's staging.
      { warnAfterHours: 26, stagingLeft: true },
    ];
    for (const runs of refused) {
      const reading = read(runs);
      expect(reading.kind, JSON.stringify(runs)).toBe("unreadable");
    }
    // Nothing but what the reader knows: never a reason, which may name a path on the host.
    for (const runs of [
      succeeded({ reason: "the database could not be backed up" }),
      succeeded({ last: { run: NIGHT, result: "succeeded", completedAt: NIGHT_DONE, why: "x" } }),
    ]) {
      expect(read(runs)).toMatchObject({ kind: "unreadable", rule: "structure" });
    }
  });
});

describe("Doctor's backup.recent", () => {
  it("passes for a checked backup within BACKUP_WARN_HOURS", () => {
    const result = backupRecentCheck(read(succeeded()), at(NIGHT_DONE, 25.9));
    expect(result).toMatchObject({
      id: "backup.recent",
      status: "pass",
      summary: "Last backup 25 hours ago, read back and checked",
    });
    expect(result.details).toContain(
      `Last run: ${NIGHT}, completed ${NIGHT_DONE}: succeeded, read back and checked.`,
    );
    expect(result.details).toContain(
      "Doctor warns once the last successful, checked backup is more than 26 hours old (BACKUP_WARN_HOURS).",
    );
  });

  it("warns once the last success is older than the limit", () => {
    expect(backupRecentCheck(read(succeeded()), at(NIGHT_DONE, 27))).toMatchObject({
      status: "warning",
      summary: "Last successful backup is more than 26 hours old (27 hours)",
    });
    const week = succeeded({ warnAfterHours: 168 });
    expect(backupRecentCheck(read(week), at(NIGHT_DONE, 100)).status).toBe("pass");
  });

  it("compares the elapsed time with the limit, never the whole hours shown", () => {
    const at26h = at(NIGHT_DONE, 26);
    // Exactly at the limit: still within it.
    expect(backupRecentCheck(read(succeeded()), at26h).status).toBe("pass");
    // A millisecond past it, and 26 h 59 min after, which shows as 26 hours: past it (review of #141).
    for (const now of [at26h + 1, at26h + 59 * 60 * 1000]) {
      expect(backupRecentCheck(read(succeeded()), now)).toMatchObject({
        status: "warning",
        summary: "Last successful backup is more than 26 hours old (26 hours)",
      });
    }
  });

  it("warns at once when the last run failed, and says where the reason is, never what it is", () => {
    // The night before's run, within the limit, and tonight's, failed.
    const recent = failed({
      lastSuccess: { run: "20270602T023000Z-00000002", completedAt: "2027-06-02T02:40:00Z" },
    });
    const result = backupRecentCheck(read(recent), at(NIGHT_DONE, 1));
    expect(result).toMatchObject({ status: "warning", summary: "Last backup run failed" });
    expect(result.details).toContain(
      `Last run: ${NIGHT}, ended ${NIGHT_DONE}: FAILED. \`sudo deploy/ekklesia-install status\` on the host says why the last run failed.`,
    );
    expect(result.details).toContain(
      "Last successful backup: 20270602T023000Z-00000002, completed 2027-06-02T02:40:00Z, 25 hours ago.",
    );
    // Older than the limit as well: the age is what it says first, and the failed run below it.
    const old = backupRecentCheck(read(failed()), at(NIGHT_DONE, 1));
    expect(old.summary).toBe("Last successful backup is more than 26 hours old (49 hours)");
    expect(old.details.some((line) => line.includes("FAILED"))).toBe(true);
    expect(
      backupRecentCheck(read(failed({ lastSuccess: undefined })), at(NIGHT_DONE)).summary,
    ).toBe("No successful backup yet");
  });

  it("warns before the first run, and after a stopped run's staging was found", () => {
    expect(
      backupRecentCheck(read({ warnAfterHours: 26, stagingLeft: false }), at(NIGHT_DONE)),
    ).toMatchObject({ status: "warning", summary: "No backup yet" });
    const stopped = backupRecentCheck(read(succeeded({ stagingLeft: true })), at(NIGHT_DONE, 1));
    expect(stopped).toMatchObject({
      status: "warning",
      summary: "A backup run was stopped before it finished",
    });
    expect(stopped.details.at(-1)).toContain("removed it");
  });

  it("counts a success dated after now as just made, as a clock set back would give", () => {
    expect(backupRecentCheck(read(succeeded()), at(NIGHT_DONE, -3))).toMatchObject({
      status: "pass",
      summary: "Last backup 0 hours ago, read back and checked",
    });
  });

  it("skips without a report or a destination, and warns before the schedule or on an unusable report", () => {
    expect(backupRecentCheck({ kind: "not-configured" }, 0).status).toBe("skipped");
    const none = parseInstallationReport({
      format: "ekklesia-installation-report",
      version: 1,
      backups: { destination: "not-configured" },
    });
    expect(backupRecentCheck(none, 0)).toMatchObject({
      status: "skipped",
      summary: "Backups not configured",
    });
    expect(backupRecentCheck(read(undefined), 0)).toMatchObject({
      status: "warning",
      summary: "Nightly backup not scheduled",
    });
    expect(backupRecentCheck(read(succeeded({ warnAfterHours: 3 })), 0)).toMatchObject({
      status: "warning",
      summary: "Backup runs: no usable installation report",
    });
  });
});

describe("the weekly restore check, in backup.recent", () => {
  const CHECK = "20270606T043012Z-0c0ffee1";
  const CHECK_DONE = "2027-06-06T04:41:00Z";
  const passed = {
    lastCheck: { check: CHECK, result: "passed", completedAt: CHECK_DONE, run: NIGHT },
    lastCheckPass: { check: CHECK, completedAt: CHECK_DONE, run: NIGHT },
  };

  it("reads a check, and refuses one that contradicts itself", () => {
    expect(read(succeeded(passed))).toMatchObject({
      kind: "read",
      report: { backups: { runs: { lastCheck: { run: NIGHT }, lastCheckPass: { check: CHECK } } } },
    });
    for (const runs of [
      succeeded({ lastCheck: { ...passed.lastCheck, result: "ok" } }),
      succeeded({ lastCheck: passed.lastCheck }),
      succeeded({ ...passed, lastCheck: { ...passed.lastCheck, run: undefined } }),
      succeeded({ ...passed, lastCheckPass: { ...passed.lastCheckPass, run: EARLIER } }),
      succeeded({ ...passed, lastCheck: { ...passed.lastCheck, reason: "x" } }),
    ]) {
      expect(read(JSON.parse(JSON.stringify(runs))).kind, JSON.stringify(runs)).toBe("unreadable");
    }
    // A failed check before any run was found names none.
    const early = { check: CHECK, result: "failed", completedAt: CHECK_DONE };
    expect(read(succeeded({ lastCheck: early })).kind).toBe("read");
  });

  it("passes with a recent passing check, and says so", () => {
    const result = backupRecentCheck(read(succeeded(passed)), at(NIGHT_DONE, 2));
    expect(result.status).toBe("pass");
    expect(result.details).toContain(
      `Last restore check: ${CHECK}, completed ${CHECK_DONE}: passed, run ${NIGHT} restored and its migration plan empty.`,
    );
  });

  it("says when the first check runs, without warning before it", () => {
    const result = backupRecentCheck(read(succeeded()), at(NIGHT_DONE, 2));
    expect(result.status).toBe("pass");
    expect(result.details.some((line) => line.startsWith("Restore check: none yet."))).toBe(true);
  });

  it("warns when the last check failed, or none has passed for more than eight days", () => {
    const failedCheck = succeeded({
      ...passed,
      lastCheck: { check: "20270613T043000Z-0c0ffee2", result: "failed", completedAt: NIGHT_DONE },
    });
    expect(backupRecentCheck(read(failedCheck), at(NIGHT_DONE, 1))).toMatchObject({
      status: "warning",
      summary: "Last restore check failed",
    });
    // Backed up three hours ago; the last passing check eight days and an hour ago.
    const recent = { run: "20270614T023000Z-00000003", completedAt: "2027-06-14T02:41:00Z" };
    const late = succeeded({
      ...passed,
      last: { ...recent, result: "succeeded" },
      lastSuccess: recent,
    });
    expect(backupRecentCheck(read(late), at(CHECK_DONE, 193))).toMatchObject({
      status: "warning",
      summary: "No restore check has passed for more than 192 hours (193 hours)",
    });
    // The elapsed time against the limit, as for backups: at it, within; 59 minutes past, which shows
    // as 192 hours, past it.
    expect(backupRecentCheck(read(late), at(CHECK_DONE, 192)).status).toBe("pass");
    expect(backupRecentCheck(read(late), at(CHECK_DONE, 192) + 59 * 60 * 1000)).toMatchObject({
      status: "warning",
      summary: "No restore check has passed for more than 192 hours (192 hours)",
    });
  });
});

describe("the installer's own writer", () => {
  const installer = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../deploy/ekklesia-install",
  );
  const scratch: string[] = [];
  afterAll(async () => {
    await Promise.all(scratch.map((directory) => rm(directory, { force: true, recursive: true })));
  });

  async function written(
    files: Readonly<Record<string, string>>,
  ): Promise<InstallationReportReading> {
    const work = await mkdtemp(path.join(tmpdir(), "backup-runs-"));
    scratch.push(work);
    const lines = (await readFile(installer, "utf8")).trimEnd().split("\n");
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    await mkdir(path.join(work, "etc", "backup"), { recursive: true });
    await mkdir(path.join(work, "state"), { recursive: true });
    await writeFile(
      path.join(work, "etc/backup/destination"),
      "share=//nas.example.org/backups\nunit=x.mount\n",
    );
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(work, name), content);
    }
    const output = execFileSync(
      "bash",
      [
        "-c",
        [
          'source "$1/installer.sh"',
          'etc_directory="$1/etc"; state_directory="$1/state"; instance=main',
          'report_content "$EMPTY_REPORT"',
        ].join("\n"),
        "bash",
        work,
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return parseInstallationReport(JSON.parse(output));
  }

  it("writes nothing of runs before the schedule is set up", async () => {
    const reading = await written({});
    expect(reading.kind).toBe("read");
    expect(backupRecentCheck(reading, 0).summary).toBe("Nightly backup not scheduled");
  });

  it("writes a failed run after a success as Doctor reads it, and never its reason", async () => {
    const reading = await written({
      "etc/backup/schedule": "time=02:30\nwarn-hours=30\n",
      "state/backup-status": [
        `run=${NIGHT}`,
        "kind=online",
        "started=2027-06-03T02:30:12Z",
        `completed=${NIGHT_DONE}`,
        "result=failed",
        "reason=the database could not be backed up and read back (/var/lib/x).",
        "staging-left=20270602T023000Z-89abcdef",
        `last-success=${EARLIER} ${EARLIER_DONE}`,
        "",
      ].join("\n"),
    });
    expect(reading).toMatchObject({
      kind: "read",
      report: {
        backups: {
          runs: {
            warnAfterHours: 30,
            last: { run: NIGHT, result: "failed", completedAt: NIGHT_DONE },
            lastSuccess: { run: EARLIER, completedAt: EARLIER_DONE },
            stagingLeft: true,
          },
        },
      },
    });
    expect(JSON.stringify(reading)).not.toContain("/var/lib");
    expect(backupRecentCheck(reading, at(NIGHT_DONE, 1)).status).toBe("warning");
  });

  it("writes the last restore check and the last that passed, never a reason", async () => {
    const reading = await written({
      "etc/backup/schedule": "time=02:30\nwarn-hours=26\ncheck=sun 04:30\n",
      "state/backup-check-status": [
        "check=20270613T043000Z-0c0ffee2",
        "started=2027-06-13T04:30:00Z",
        "completed=2027-06-13T04:35:00Z",
        `run=${NIGHT}`,
        `manifest=${"d".repeat(64)}`,
        "result=failed",
        "reason=the migration plan against run x is not empty (/var/lib/x).",
        `last-pass=20270606T043012Z-0c0ffee1 2027-06-06T04:41:00Z ${EARLIER}`,
        "",
      ].join("\n"),
    });
    expect(reading).toMatchObject({
      kind: "read",
      report: {
        backups: {
          runs: {
            lastCheck: {
              check: "20270613T043000Z-0c0ffee2",
              result: "failed",
              completedAt: "2027-06-13T04:35:00Z",
              run: NIGHT,
            },
            lastCheckPass: {
              check: "20270606T043012Z-0c0ffee1",
              completedAt: "2027-06-06T04:41:00Z",
              run: EARLIER,
            },
          },
        },
      },
    });
    expect(JSON.stringify(reading)).not.toContain("/var/lib");
  });

  it("writes a successful run as its own last success", async () => {
    const reading = await written({
      "etc/backup/schedule": "time=02:30\nwarn-hours=26\n",
      "state/backup-status": [
        `run=${NIGHT}`,
        "kind=online",
        "started=2027-06-03T02:30:12Z",
        `completed=${NIGHT_DONE}`,
        "result=succeeded",
        "checked=yes",
        `manifest=${"a".repeat(64)}`,
        `database=${"b".repeat(64)}`,
        `files=${"c".repeat(64)}`,
        `last-success=${NIGHT} ${NIGHT_DONE}`,
        "",
      ].join("\n"),
    });
    expect(backupRecentCheck(reading, at(NIGHT_DONE, 2))).toMatchObject({
      status: "pass",
      summary: "Last backup 2 hours ago, read back and checked",
    });
  });
});
