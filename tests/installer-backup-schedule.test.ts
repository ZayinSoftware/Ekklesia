import { chmod, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * The nightly backup's schedule (ADR 0102 §11, decision B4; slice S6b), with systemd stubbed:
 *
 * - when a run is due, in the host's local time, across the nights the clocks change, after a host
 *   was off, and once a slot whatever becomes of it;
 * - BACKUP_TIME and BACKUP_WARN_HOURS: defaults, a later run's change, and refusals;
 * - the timer and its service: written once the claim names them, enabled, verified again, and
 *   never a unit this installation did not write;
 * - the tick (`maintenance due`): nothing while the instance is busy or nothing is due; a due slot
 *   recorded before its run; a failed run's exit status; the certificates' daily task after the
 *   slot's backup, once a slot (#135's contract);
 * - what the report gives Doctor's backup.recent.
 *
 * The real timer, on real systemd, ticks in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const BASE = `ekklesia-main-${INSTALLATION.slice(0, 8)}-maintenance`;
const SYSTEMD = 'systemd_directory="$WORK/systemd"';

/** systemctl as these tests need it: calls logged, and `show` answering from the unit files. */
const SYSTEMCTL = [
  "#!/usr/bin/env bash",
  'printf "%s\\n" "$*" >>"$WORK/systemctl-calls"',
  'case "$1" in',
  "daemon-reload) ;;",
  'enable) : >"$WORK/timer-enabled" ;;',
  'disable) rm -f "$WORK/timer-enabled" ;;',
  'is-enabled) [[ -e "$WORK/timer-enabled" ]] && echo enabled || { echo disabled; exit 1; } ;;',
  'is-active) [[ -e "$WORK/timer-enabled" ]] && echo active || { echo inactive; exit 3; } ;;',
  "show)",
  "  for unit; do :; done",
  '  case "$2" in',
  '  --property=FragmentPath) if [[ -e "$WORK/fake/fragment" ]]; then cat "$WORK/fake/fragment"; elif [[ -f "$WORK/systemd/$unit" ]]; then printf "%s\\n" "$WORK/systemd/$unit"; else echo; fi ;;',
  '  --property=DropInPaths) cat "$WORK/fake/dropins" 2>/dev/null || echo ;;',
  "  *) echo ;;",
  "  esac",
  "  ;;",
  "*) exit 1 ;;",
  "esac",
  "",
].join("\n");

async function scheduled(): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  await mkdir(path.join(installation.work, "systemd"));
  await writeFile(path.join(installation.work, "bin", "systemctl"), SYSTEMCTL);
  await chmod(path.join(installation.work, "bin", "systemctl"), 0o755);
  return installation;
}

async function calls(installation: Installation): Promise<string[]> {
  return (await installation.lines("systemctl-calls")).filter((line) => !line.startsWith("show"));
}

const STEP = `${SYSTEMD}\nresolve_backup_schedule\nact_backup_schedule && verify_backup_schedule && echo SCHEDULE-VERIFIED`;

describe("when the nightly backup is due", () => {
  /**
   * Ticks every 15 minutes, in a time zone, from one moment to another, as the timer makes them, on
   * a schedule set up at the first; prints the local time of each tick that found its slot due,
   * recording the slot as the tick does.
   */
  async function ticks(zone: string, from: string, to: string, time: string): Promise<string[]> {
    const installation = await Installation.create();
    const result = await installation.run(
      [
        `export TZ=${JSON.stringify(zone)}`,
        `now=$(date -d ${JSON.stringify(from)} +%s); end=$(date -d ${JSON.stringify(to)} +%s)`,
        `recorded="$(backup_slot "$now" ${JSON.stringify(time)})"`,
        "while ((now <= end)); do",
        `  slot="$(backup_slot "$now" ${JSON.stringify(time)})"`,
        '  if backup_slot_due "$slot" "$recorded"; then recorded="$slot"; date -d "@$now" "+%F %H:%M %Z"; fi',
        "  now=$((now + 900))",
        "done",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    return result.output.split("\n").filter((line) => line !== "");
  }

  it("runs once a night, at the first tick at or after BACKUP_TIME", async () => {
    expect(await ticks("Europe/Berlin", "2027-06-01 00:00", "2027-06-03 23:59", "02:30")).toEqual([
      "2027-06-01 02:30 CEST",
      "2027-06-02 02:30 CEST",
      "2027-06-03 02:30 CEST",
    ]);
  });

  it("runs the night the clocks go forward, though BACKUP_TIME never shows on the clock", async () => {
    // 2027-03-14, America/New_York: 02:00 EST becomes 03:00 EDT; 02:30 does not exist.
    expect(
      await ticks("America/New_York", "2027-03-13 00:00", "2027-03-15 23:59", "02:30"),
    ).toEqual(["2027-03-13 02:30 EST", "2027-03-14 03:00 EDT", "2027-03-15 02:30 EDT"]);
  });

  it("runs once the night the clocks go back, though BACKUP_TIME shows twice", async () => {
    // 2027-11-07, America/New_York: 02:00 EDT becomes 01:00 EST; 01:30 shows twice.
    expect(
      await ticks("America/New_York", "2027-11-06 00:00", "2027-11-08 23:59", "01:30"),
    ).toEqual(["2027-11-06 01:30 EDT", "2027-11-07 01:30 EDT", "2027-11-08 01:30 EST"]);
  });

  it("runs once when a host that was off comes back, however many nights it missed", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      [
        "export TZ=Europe/London",
        // Last run on the night of 1 June; off until 10:00 on 4 June.
        'slot="$(backup_slot "$(date -d "2027-06-04 10:00" +%s)" 02:30)"',
        'backup_slot_due "$slot" 2027-06-01 && echo "due $slot"',
        'backup_slot_due "$slot" "$slot" || echo "then not due"',
        // Back at 01:00, before the night's time: last night's slot is the one due.
        'slot="$(backup_slot "$(date -d "2027-06-04 01:00" +%s)" 02:30)"',
        'backup_slot_due "$slot" 2027-06-01 && echo "due $slot"',
      ].join("\n"),
    );
    expect(result.output).toBe("due 2027-06-04\nthen not due\ndue 2027-06-03\n");
  });

  it("never runs again for a slot when the clock is set back", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      'backup_slot_due 2027-06-03 2027-06-04 && echo due || echo "not due"',
    );
    expect(result.output).toBe("not due\n");
  });
});

describe("the schedule's answers", () => {
  it("defaults to 02:30 and 26 hours, records them, and keeps them on a later run", async () => {
    const installation = await scheduled();
    const first = await installation.run(STEP);
    expect(first.code, first.output).toBe(0);
    expect(await installation.read("etc/backup/schedule")).toBe("time=02:30\nwarn-hours=26\n");
    expect(await installation.mode("etc/backup/schedule")).toBe("600");
    const again = await installation.run(
      `${STEP}\nprintf '%s %s' "\${answers[BACKUP_TIME]}" "\${answers[BACKUP_WARN_HOURS]}"`,
    );
    expect(again.output).toContain("02:30 26");
  });

  it("starts from now when set up or given another time: the first run is the next BACKUP_TIME", async () => {
    const installation = await scheduled();
    const first = await installation.run(
      `${STEP}\nprintf 'NOW=%s\\n' "$(backup_slot "$(date +%s)" 02:30)"`,
    );
    expect(first.code, first.output).toBe(0);
    const now = /NOW=(\S+)/u.exec(first.output)?.[1];
    expect(await installation.read("state/maintenance")).toBe(`backup-slot=${now}\n`);
    expect(await installation.mode("state/maintenance")).toBe("600");
    // A later run with the same time, or another limit, leaves what the ticks recorded.
    await writeFile(
      path.join(installation.work, "state", "maintenance"),
      "backup-slot=2027-06-01\n",
    );
    const same = await installation.run(STEP, {
      answers: { BACKUP_SHARE: "//nas.example.org/backups", BACKUP_WARN_HOURS: "48" },
    });
    expect(same.code, same.output).toBe(0);
    expect(await installation.read("state/maintenance")).toBe("backup-slot=2027-06-01\n");
    // Another time starts again from now.
    const changed = await installation.run(
      `${STEP}\nprintf 'NOW=%s\\n' "$(backup_slot "$(date +%s)" 23:15)"`,
      { answers: { BACKUP_SHARE: "//nas.example.org/backups", BACKUP_TIME: "23:15" } },
    );
    expect(changed.code, changed.output).toBe(0);
    const again = /NOW=(\S+)/u.exec(changed.output)?.[1];
    expect(await installation.read("state/maintenance")).toBe(`backup-slot=${again}\n`);
  });

  it("changes when a later run gives another value", async () => {
    const installation = await scheduled();
    expect((await installation.run(STEP)).code).toBe(0);
    const changed = await installation.run(STEP, {
      answers: {
        BACKUP_SHARE: "//nas.example.org/backups",
        BACKUP_TIME: "23:15",
        BACKUP_WARN_HOURS: "50",
      },
    });
    expect(changed.code, changed.output).toBe(0);
    expect(await installation.read("etc/backup/schedule")).toBe("time=23:15\nwarn-hours=50\n");
  });

  it("refuses a time or a limit that is not one, and either without a share", async () => {
    for (const [key, value, words] of [
      ["BACKUP_TIME", "2:30", "BACKUP_TIME must be a time of day"],
      ["BACKUP_TIME", "24:00", "BACKUP_TIME must be a time of day"],
      ["BACKUP_TIME", "02:30 --x", "BACKUP_TIME must be a time of day"],
      [
        "BACKUP_WARN_HOURS",
        "24",
        "BACKUP_WARN_HOURS must be a whole number of hours from 25 to 168",
      ],
      [
        "BACKUP_WARN_HOURS",
        "0026",
        "BACKUP_WARN_HOURS must be a whole number of hours from 25 to 168",
      ],
      [
        "BACKUP_WARN_HOURS",
        "200",
        "BACKUP_WARN_HOURS must be a whole number of hours from 25 to 168",
      ],
    ] as const) {
      const installation = await scheduled();
      const result = await installation.run(STEP, {
        answers: { BACKUP_SHARE: "//nas.example.org/backups", [key]: value },
      });
      expect(result.code, value).not.toBe(0);
      expect(result.output, value).toContain(words);
      expect(await installation.exists("etc/backup/schedule"), value).toBe(false);
    }
    const later = await Installation.create();
    const refused = await later.run("resolve_backup_answers", {
      answers: { BACKUP_SHARE: "later", BACKUP_TIME: "03:00" },
    });
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain("BACKUP_TIME is only for a backup share.");
  });
});

describe("the timer and its service", () => {
  it("are written with the claim first, run the tick every 15 minutes, and are enabled and verified", async () => {
    const installation = await scheduled();
    const result = await installation.run(STEP);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("SCHEDULE-VERIFIED");
    expect(await installation.read("etc/backup/maintenance-units")).toBe(`${BASE}\n`);
    const service = (await installation.read(`systemd/${BASE}.service`)) ?? "";
    const timer = (await installation.read(`systemd/${BASE}.timer`)) ?? "";
    for (const unit of [service, timer]) {
      expect(unit.split("\n")[0]).toBe(
        `# Written by ekklesia-install for instance main (installation ${INSTALLATION}). Do not edit.`,
      );
    }
    expect(service).toContain("Type=oneshot\nUser=root\n");
    expect(service).toContain(
      `ExecStart=${repositoryRoot}/deploy/ekklesia-install maintenance due --answers ${installation.work}/etc/backup/maintenance.answers\n`,
    );
    // After the share's mount, which it never requires: the run itself says when the share is gone.
    expect(service).toContain(
      "After=network-online.target docker.service state\\x2droot-.backup-main.mount\n",
    );
    expect(service).not.toMatch(/^Requires=/mu);
    expect(timer).toContain("OnCalendar=*:0/15\nPersistent=true\n");
    expect(timer).toContain(`Unit=${BASE}.service\n`);
    expect(timer).toContain("WantedBy=timers.target\n");
    expect(await installation.read("etc/backup/maintenance.answers")).toBe(
      `# Written by ekklesia-install for instance main. Regenerated on every run; do not edit.\nINSTANCE=main\nETC_ROOT=${installation.work}\nSTATE_ROOT=${installation.work}/state-root\n`,
    );
    expect(await calls(installation)).toEqual([
      "daemon-reload",
      `enable --now --quiet ${BASE}.timer`,
      `is-enabled -- ${BASE}.timer`,
      `is-active -- ${BASE}.timer`,
    ]);
    // A re-run with nothing changed verifies them again.
    const again = await installation.run(
      `${SYSTEMD}\nresolve_backup_schedule\nverify_backup_schedule && echo VERIFIED`,
    );
    expect(again.output).toContain("VERIFIED");
  });

  it("refuses a unit by their names that this installation did not write, and leaves it as it is", async () => {
    for (const kind of [
      "no header",
      "header without claim",
      "link",
      "loaded from elsewhere",
    ] as const) {
      const installation = await scheduled();
      const file = path.join(installation.work, "systemd", `${BASE}.timer`);
      if (kind === "no header") await writeFile(file, "[Timer]\nOnCalendar=daily\n");
      if (kind === "header without claim") {
        await writeFile(
          file,
          `# Written by ekklesia-install for instance main (installation ${INSTALLATION}). Do not edit.\n[Timer]\n`,
        );
      }
      if (kind === "link") {
        await writeFile(path.join(installation.work, "elsewhere.timer"), "[Timer]\n");
        await symlink(path.join(installation.work, "elsewhere.timer"), file);
      }
      if (kind === "loaded from elsewhere") {
        await writeFile(
          path.join(installation.work, "fake", "fragment"),
          "/run/systemd/generator/x.timer\n",
        );
      }
      const before = await readFile(file, "utf8").catch(() => undefined);
      const result = await installation.run(STEP);
      expect(result.code, kind).not.toBe(0);
      expect(result.output, kind).toContain("exists that this installation did not write");
      expect(await readFile(file, "utf8").catch(() => undefined), kind).toBe(before);
      expect(await calls(installation), kind).toEqual([]);
      // Neither later nor a discard's removal stops or removes it.
      const removal = await installation.run(`${SYSTEMD}\nremove_maintenance_units`);
      expect(removal.code, kind).not.toBe(0);
      expect(removal.output, kind).toContain("is not a unit this installation wrote");
      expect(await calls(installation), kind).toEqual([]);
    }
  });

  it("refuses drop-ins added to its units, and enables nothing", async () => {
    const installation = await scheduled();
    await writeFile(
      path.join(installation.work, "fake", "dropins"),
      `/etc/systemd/system/${BASE}.service.d/override.conf\n`,
    );
    const result = await installation.run(STEP);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("adds drop-ins to it; nothing was enabled");
    expect((await calls(installation)).some((call) => call.startsWith("enable"))).toBe(false);
  });

  it("are removed, timer first, by a discard, and by later only when they are its own", async () => {
    const installation = await scheduled();
    expect((await installation.run(STEP)).code).toBe(0);
    const removal = await installation.run(`${SYSTEMD}\nremove_maintenance_units && echo REMOVED`);
    expect(removal.output).toContain("REMOVED");
    expect(await installation.exists(`systemd/${BASE}.timer`)).toBe(false);
    expect(await installation.exists(`systemd/${BASE}.service`)).toBe(false);
    expect(await installation.exists("etc/backup/maintenance-units")).toBe(false);
    expect((await calls(installation)).slice(-2)).toEqual([
      `disable --now --quiet ${BASE}.timer`,
      "daemon-reload",
    ]);
    const later = await scheduled();
    const nothing = await later.run(`${STEP}`, { answers: { BACKUP_SHARE: "later" } });
    expect(nothing.code, nothing.output).toBe(0);
    expect(await calls(later)).toEqual([]);
  });

  it("names the units by installation, so two configuration roots' instances never share one", async () => {
    const installation = await scheduled();
    const result = await installation.run(
      "maintenance_unit_base; echo; install_id=11111111-2222-4333-8444-555555555555; maintenance_unit_base",
    );
    expect(result.output).toBe(`${BASE}\nekklesia-main-11111111-maintenance`);
  });

  it("refuses a checkout or configuration root a unit file cannot name plainly", async () => {
    const installation = await scheduled();
    const result = await installation.run(`checkout="/srv/my checkout"\n${STEP}`);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("holds characters a systemd unit cannot name it with");
    expect(await installation.exists(`systemd/${BASE}.service`)).toBe(false);
  });
});

describe("the tick", () => {
  const TICK = [
    SYSTEMD,
    'lock_file="$WORK/.main.lock"',
    'backup_now() { printf "run\\n" >>"$WORK/runs"; backup_failed="${FAILS:-0}"; }',
    'backup_recovery_enrolled() { [[ -z "${PENDING-}" ]]; }',
    // #135's daily task, as S6 calls it: plainly, reading certificate_problems afterwards.
    'maintenance_certificates() { printf "certificates\\n" >>"$WORK/runs"; certificate_problems="${NEEDED:-0}"; }',
    "maintenance_due",
  ].join("\n");

  /** Set up, with a night since: the slot the step recorded is an old one. */
  async function ready(): Promise<Installation> {
    const installation = await scheduled();
    expect((await installation.run(STEP)).code).toBe(0);
    await writeFile(path.join(installation.work, "etc", "backup", "repositories"), "data=x\n");
    await writeFile(
      path.join(installation.work, "state", "maintenance"),
      "backup-slot=2000-01-01\n",
    );
    return installation;
  }

  it("runs the backup when its slot is due, recording the slot first, and not again for it", async () => {
    const installation = await ready();
    const first = await installation.run(TICK);
    expect(first.code, first.output).toBe(0);
    const state = (await installation.read("state/maintenance")) ?? "";
    const slot = /^backup-slot=(\d{4}-\d{2}-\d{2})\n/u.exec(state)?.[1];
    expect(slot).toBeDefined();
    expect(state).toBe(`backup-slot=${slot}\ncertificates-day=${slot}\n`);
    expect(await installation.mode("state/maintenance")).toBe("600");
    // The certificates' daily task after the backup, once for the slot, like it.
    expect(await installation.lines("runs")).toEqual(["run", "certificates"]);
    const second = await installation.run(TICK);
    expect(second.code).toBe(0);
    expect(await installation.lines("runs")).toEqual(["run", "certificates"]);
  });

  it("exits 1 when the run it started failed, and does not try that slot again", async () => {
    const installation = await ready();
    const failed = await installation.run(`FAILS=1\n${TICK}`);
    expect(failed.code).toBe(1);
    expect((await installation.run(`FAILS=1\n${TICK}`)).code).toBe(0);
    // A failed backup still has the certificates' task run after it.
    expect(await installation.lines("runs")).toEqual(["run", "certificates"]);
  });

  it("exits 1 when the certificates need the operator, and does not run them again that slot", async () => {
    const installation = await ready();
    const needed = await installation.run(`NEEDED=1\n${TICK}`);
    expect(needed.code, needed.output).toBe(1);
    expect((await installation.run(`NEEDED=1\n${TICK}`)).code).toBe(0);
    expect(await installation.lines("runs")).toEqual(["run", "certificates"]);
  });

  it("runs the certificates' task in a slot whose backup an earlier release's tick already made", async () => {
    // An installation upgraded from the release whose tick only backed up: its slot is recorded,
    // and no certificates day yet.
    const installation = await ready();
    expect((await installation.run(TICK)).code).toBe(0);
    const state = (await installation.read("state/maintenance")) ?? "";
    await writeFile(
      path.join(installation.work, "state", "maintenance"),
      state.replace(/^certificates-day=.*\n/mu, ""),
    );
    const result = await installation.run(TICK);
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("runs")).toEqual(["run", "certificates", "certificates"]);
    expect(await installation.read("state/maintenance")).toBe(state);
  });

  it("runs the real certificates' task under errexit, exiting 1 when it needs someone", async () => {
    // Unstubbed: an installation with no TLS material yet needs the installer run, and says so.
    const installation = await ready();
    const result = await installation.run(TICK.replace(/^maintenance_certificates\(\).*\n/mu, ""));
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain("has no TLS material yet: run the installer first.");
    expect(await installation.lines("runs")).toEqual(["run"]);
  });

  it("does nothing while another run holds the instance's lock, and leaves the slot for the next tick", async () => {
    const installation = await ready();
    const busy = await installation.run(
      `exec {held}>>"$WORK/.main.lock"; flock -n "$held"\n(${TICK})`,
    );
    expect(busy.code, busy.output).toBe(0);
    expect(busy.output).toContain("is busy");
    expect(await installation.exists("runs")).toBe(false);
    expect(await installation.read("state/maintenance")).toBe("backup-slot=2000-01-01\n");
  });

  it("refuses a damaged schedule rather than guess the time, and runs nothing", async () => {
    const installation = await ready();
    await writeFile(
      path.join(installation.work, "etc", "backup", "schedule"),
      "time=2:3x\nwarn-hours=26\n",
    );
    const result = await installation.run(TICK);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("is damaged; run the installer again to rewrite it");
    expect(await installation.exists("runs")).toBe(false);
    expect(await installation.read("state/maintenance")).toBe("backup-slot=2000-01-01\n");
  });

  it("waits, recording the slot, while the recovery keys are not enrolled yet", async () => {
    const installation = await ready();
    const waiting = await installation.run(`PENDING=yes\n${TICK}`);
    expect(waiting.code, waiting.output).toBe(0);
    expect(waiting.output).toContain("waits for the installer to finish setting backups up");
    // Nothing backed up; the certificates' task still runs after the slot.
    expect(await installation.lines("runs")).toEqual(["certificates"]);
    expect(await installation.read("state/maintenance")).not.toBe("backup-slot=2000-01-01\n");
  });

  it("does nothing without a share or before the schedule is set up", async () => {
    const installation = await Installation.create();
    const result = await installation.run(TICK);
    expect(result.code, result.output).toBe(0);
    expect(await installation.exists("runs")).toBe(false);
  });
});

describe("what the report gives Doctor", () => {
  it("names the limit, the last run and the last success, and a crashed run's staging, never a reason", async () => {
    const installation = await scheduled();
    expect((await installation.run(STEP)).code).toBe(0);
    await writeFile(
      path.join(installation.work, "state", "backup-status"),
      [
        "run=20270603T023012Z-0123abcd",
        "kind=online",
        "started=2027-06-03T02:30:12Z",
        "completed=2027-06-03T02:41:00Z",
        "result=failed",
        "reason=the database could not be backed up and read back (run 20270603T023012Z-0123abcd).",
        "staging-left=20270602T023000Z-89abcdef",
        "last-success=20270601T023000Z-00000001 2027-06-01T02:40:00Z",
        "",
      ].join("\n"),
    );
    const result = await installation.run(`${SYSTEMD}\nbackup_runs_json`);
    expect(JSON.parse(`{${result.output.replace(/,$/u, "")}}`)).toEqual({
      runs: {
        warnAfterHours: 26,
        last: {
          run: "20270603T023012Z-0123abcd",
          result: "failed",
          completedAt: "2027-06-03T02:41:00Z",
        },
        lastSuccess: { run: "20270601T023000Z-00000001", completedAt: "2027-06-01T02:40:00Z" },
        stagingLeft: true,
      },
    });
    expect(result.output).not.toContain("database");
  });

  it("says nothing of runs before the schedule is set up", async () => {
    const installation = await scheduled();
    expect((await installation.run("backup_runs_json")).output).toBe("");
  });
});
