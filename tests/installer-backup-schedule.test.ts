import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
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
 * - the first backup and its restore check, due once the recovery keys are enrolled, whatever the
 *   hour: each tried once, and started at once by the install run that made them due;
 * - what the report gives Doctor's backup.recent.
 *
 * The real timer, on real systemd, ticks in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const execFileAsync = promisify(execFile);

const BASE = `ekklesia-main-${INSTALLATION.slice(0, 8)}-maintenance`;
const ANCHORS = `ekklesia-main-${INSTALLATION.slice(0, 8)}-anchors`;
const CLAIMS = `ekklesia-main-${INSTALLATION.slice(0, 8)}-claims`;
/**
 * systemd's directory, and what an install run gives the step: the revision it installs (this
 * checkout's commit) and, since these tests are not root, the owner the maintenance runner must have.
 */
const SYSTEMD = [
  'systemd_directory="$WORK/systemd"',
  'runner_owner_uid="$(id -u)"',
  'source_revision="$(git -c safe.directory="$checkout" -C "$checkout" rev-parse HEAD)"',
].join("; ");
const RUNNER = "etc/backup/maintenance-runner";

/**
 * systemctl as these tests need it: calls logged, and `show` answering from the unit files (a unit
 * is loaded while its file is there, and its timer active while enabled).
 */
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
  '  --property=LoadState) [[ -f "$WORK/systemd/$unit" ]] && echo loaded || echo not-found ;;',
  '  --property=ActiveState) [[ -e "$WORK/timer-enabled" && -f "$WORK/systemd/$unit" ]] && echo active || echo inactive ;;',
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
    expect(await installation.read("etc/backup/schedule")).toBe(
      "time=02:30\nwarn-hours=26\ncheck=sun 04:30\nkeep-daily=14\nkeep-weekly=8\nkeep-monthly=12\nkeep-upgrade-days=365\n",
    );
    expect(await installation.mode("etc/backup/schedule")).toBe("600");
    const again = await installation.run(
      `${STEP}\nprintf '%s %s' "\${answers[BACKUP_TIME]}" "\${answers[BACKUP_WARN_HOURS]}"`,
    );
    expect(again.output).toContain("02:30 26");
  });

  it("starts from now when set up or given another time: the first night is the next BACKUP_TIME", async () => {
    const installation = await scheduled();
    const first = await installation.run(
      `${STEP}\nprintf 'NOW=%s\\n' "$(backup_slot "$(date +%s)" 02:30)"`,
    );
    expect(first.code, first.output).toBe(0);
    const now = /NOW=(\S+)/u.exec(first.output)?.[1];
    expect(await installation.read("state/maintenance")).toMatch(
      new RegExp(`^backup-slot=${now}\n`, "u"),
    );
    expect(await installation.mode("state/maintenance")).toBe("600");
    // A later run with the same time, or another limit, leaves what the ticks recorded (and the
    // weekly check's start, installer-backup-check.test.ts).
    const recorded = "backup-slot=2027-06-01\ncheck-since=2027-05-29T10:00:00Z\n";
    await writeFile(path.join(installation.work, "state", "maintenance"), recorded);
    const same = await installation.run(STEP, {
      answers: { BACKUP_SHARE: "//nas.example.org/backups", BACKUP_WARN_HOURS: "48" },
    });
    expect(same.code, same.output).toBe(0);
    expect(await installation.read("state/maintenance")).toBe(recorded);
    // Another time starts again from now.
    const changed = await installation.run(
      `${STEP}\nprintf 'NOW=%s\\n' "$(backup_slot "$(date +%s)" 23:15)"`,
      { answers: { BACKUP_SHARE: "//nas.example.org/backups", BACKUP_TIME: "23:15" } },
    );
    expect(changed.code, changed.output).toBe(0);
    const again = /NOW=(\S+)/u.exec(changed.output)?.[1];
    expect(await installation.read("state/maintenance")).toBe(
      `backup-slot=${again}\ncheck-since=2027-05-29T10:00:00Z\n`,
    );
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
    expect(await installation.read("etc/backup/schedule")).toBe(
      "time=23:15\nwarn-hours=50\ncheck=sun 04:30\nkeep-daily=14\nkeep-weekly=8\nkeep-monthly=12\nkeep-upgrade-days=365\n",
    );
  });

  it("records the retention the attended prune applies (B4: 14 days, 8 weeks, 12 months, upgrade points a year), changeable", async () => {
    const installation = await scheduled();
    const changed = await installation.run(STEP, {
      answers: {
        BACKUP_SHARE: "//nas.example.org/backups",
        BACKUP_KEEP_DAILY: "30",
        BACKUP_KEEP_WEEKLY: "0",
        BACKUP_KEEP_MONTHLY: "240",
        BACKUP_KEEP_UPGRADE_DAYS: "0",
      },
    });
    expect(changed.code, changed.output).toBe(0);
    expect(await installation.read("etc/backup/schedule")).toBe(
      "time=02:30\nwarn-hours=26\ncheck=sun 04:30\nkeep-daily=30\nkeep-weekly=0\nkeep-monthly=240\nkeep-upgrade-days=0\n",
    );
    // A later run without them keeps them.
    const again = await installation.run(
      `${STEP}\nprintf '%s %s' "\${answers[BACKUP_KEEP_DAILY]}" "\${answers[BACKUP_KEEP_MONTHLY]}"`,
    );
    expect(again.output).toContain("30 240");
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
      // The newest run is always kept: at least one day.
      ["BACKUP_KEEP_DAILY", "0", "BACKUP_KEEP_DAILY must be a whole number from 1 to 400"],
      ["BACKUP_KEEP_DAILY", "014", "BACKUP_KEEP_DAILY must be a whole number from 1 to 400"],
      ["BACKUP_KEEP_WEEKLY", "521", "BACKUP_KEEP_WEEKLY must be a whole number from 0 to 520"],
      ["BACKUP_KEEP_MONTHLY", "-1", "BACKUP_KEEP_MONTHLY must be a whole number from 0 to 240"],
      [
        "BACKUP_KEEP_UPGRADE_DAYS",
        "1 year",
        "BACKUP_KEEP_UPGRADE_DAYS must be a whole number of days from 0 to 3650",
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
    const keep = await later.run("resolve_backup_answers", {
      answers: { BACKUP_SHARE: "later", BACKUP_KEEP_DAILY: "7" },
    });
    expect(keep.code).not.toBe(0);
    expect(keep.output).toContain("BACKUP_KEEP_DAILY is only for a backup share.");
  });
});

describe("the timer and its service", () => {
  it("are joined by the claims' own pair, every minute, which an earlier release's runner never fails", async () => {
    const installation = await scheduled();
    const result = await installation.run(STEP);
    expect(result.code, result.output).toBe(0);
    expect(await installation.read("etc/backup/claims-units")).toBe(`${CLAIMS}\n`);
    const service = (await installation.read(`systemd/${CLAIMS}.service`)) ?? "";
    const timer = (await installation.read(`systemd/${CLAIMS}.timer`)) ?? "";
    const runner = `${installation.work}/${RUNNER}/deploy/ekklesia-install`;
    expect(service).toContain(
      `ExecStart=${runner} maintenance claims --answers ${installation.work}/etc/backup/maintenance.answers\n`,
    );
    // The pair stays when a rollback puts an earlier release back, whose installer knows no claims.
    expect(service).toContain(
      `ExecCondition=/bin/grep -qs ^command_maintenance_claims ${runner}\n`,
    );
    const knows = (file: string) =>
      execFileAsync("grep", ["-qs", "^command_maintenance_claims", file]).then(
        () => true,
        () => false,
      );
    expect(await knows(runner)).toBe(true);
    // A line in the journal every minute would hide what it does say.
    expect(service).toContain("SyslogLevel=notice\nLogLevelMax=notice\n");
    expect(timer).toContain("OnBootSec=5s\nOnCalendar=*:0/1\nAccuracySec=5s\n");
    expect(await installation.exists("etc/claims.key")).toBe(true);
    // Without its first claim, the step is not done.
    await rm(path.join(installation.work, "etc", "claims.key"));
    const verified = await installation.run(
      `${SYSTEMD}\nresolve_backup_schedule\nverify_backup_schedule && echo VERIFIED`,
    );
    expect(verified.output).not.toContain("VERIFIED");
  });

  it("are joined by the anchors' own pair, every 5 minutes, claimed apart (slice S7)", async () => {
    const installation = await scheduled();
    const result = await installation.run(STEP);
    expect(result.code, result.output).toBe(0);
    expect(await installation.read("etc/backup/anchors-units")).toBe(`${ANCHORS}\n`);
    const service = (await installation.read(`systemd/${ANCHORS}.service`)) ?? "";
    const timer = (await installation.read(`systemd/${ANCHORS}.timer`)) ?? "";
    for (const unit of [service, timer]) {
      expect(unit.split("\n")[0]).toBe(
        `# Written by ekklesia-install for instance main (installation ${INSTALLATION}). Do not edit.`,
      );
    }
    // The same root-only runner as the nightly service, never the checkout.
    expect(service).toContain(
      `ExecStart=${installation.work}/${RUNNER}/deploy/ekklesia-install maintenance anchors --answers ${installation.work}/etc/backup/maintenance.answers\n`,
    );
    expect(service).toContain("Type=oneshot\nUser=root\n");
    expect(timer).toContain("OnCalendar=*:0/5\nPersistent=true\n");
    expect(timer).toContain(`Unit=${ANCHORS}.service\n`);
    // A unit by the anchors' names this installation did not write stops the step too.
    const foreign = await scheduled();
    await writeFile(path.join(foreign.work, "systemd", `${ANCHORS}.timer`), "[Timer]\n");
    const refused = await foreign.run(STEP);
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(`a unit named ${ANCHORS}.timer or .service exists`);
    // Removed with the nightly pair, and only when they are this installation's.
    const removal = await installation.run(`${SYSTEMD}\nremove_maintenance_units && echo REMOVED`);
    expect(removal.output).toContain("REMOVED");
    expect(await installation.exists(`systemd/${ANCHORS}.timer`)).toBe(false);
    expect(await installation.exists(`systemd/${ANCHORS}.service`)).toBe(false);
    expect(await installation.exists("etc/backup/anchors-units")).toBe(false);
    expect(await installation.exists(RUNNER)).toBe(false);
  });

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
      `ExecStart=${installation.work}/${RUNNER}/deploy/ekklesia-install maintenance due --answers ${installation.work}/etc/backup/maintenance.answers\n`,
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
      `enable --now --quiet ${ANCHORS}.timer`,
      `enable --now --quiet ${CLAIMS}.timer`,
      `enable --now --quiet ${BASE}.path`,
      `is-enabled -- ${BASE}.timer`,
      `is-active -- ${BASE}.timer`,
      `is-enabled -- ${BASE}.path`,
      `is-active -- ${BASE}.path`,
      `is-enabled -- ${ANCHORS}.timer`,
      `is-active -- ${ANCHORS}.timer`,
      `is-enabled -- ${CLAIMS}.timer`,
      `is-active -- ${CLAIMS}.timer`,
    ]);
    // A re-run with nothing changed verifies them again.
    const again = await installation.run(
      `${SYSTEMD}\nresolve_backup_schedule\nverify_backup_schedule && echo VERIFIED`,
    );
    expect(again.output).toContain("VERIFIED");
  });

  it("runs a copy of the installed revision's deploy directory, never the checkout (review of #141)", async () => {
    const installation = await scheduled();
    expect((await installation.run(STEP)).code).toBe(0);
    const git = (args: string) =>
      execFileAsync("git", [
        "-c",
        `safe.directory=${repositoryRoot}`,
        "-C",
        repositoryRoot,
        ...args.split(" "),
      ]);
    const listing = (await git("ls-tree -r --full-tree HEAD -- deploy")).stdout;
    expect(await installation.read(`${RUNNER}/.tree`)).toBe(listing);
    for (const line of listing.trimEnd().split("\n")) {
      const [meta, file] = line.split("\t") as [string, string];
      const [mode, , id] = meta.split(" ");
      const copy = path.join(installation.work, RUNNER, file);
      expect(
        (await execFileAsync("git", ["hash-object", "--no-filters", copy])).stdout.trim(),
      ).toBe(id);
      expect(((await stat(copy)).mode & 0o777).toString(8)).toBe(mode === "100755" ? "755" : "644");
    }
    expect(await installation.mode(RUNNER)).toBe("755");
    // The step's inputs carry the revision's deploy tree: another revision is another runner.
    const tree = (await git("rev-parse HEAD:deploy")).stdout.trim();
    expect((await installation.run(`${SYSTEMD}\nmaintenance_runner_revision`)).output).toBe(
      `${tree}\n`,
    );
  });

  it("puts back a runner that differs from the revision in any way, and verifies only a whole one", async () => {
    const changes: Record<string, string> = {
      "a changed file": `printf '#\\n' >>"$WORK/${RUNNER}/deploy/ekklesia-install"`,
      "a file added": `: >"$WORK/${RUNNER}/deploy/scripts/extra.sh"`,
      "a file removed": `rm "$WORK/${RUNNER}/deploy/compose.yaml"`,
      "a file others can write": `chmod g+w "$WORK/${RUNNER}/deploy/compose.backup.yaml"`,
      "a directory others can write": `chmod o+w "$WORK/${RUNNER}/deploy/scripts"`,
      "a link": `ln -s /etc/passwd "$WORK/${RUNNER}/deploy/linked"`,
      "a mode changed": `chmod a-x "$WORK/${RUNNER}/deploy/ekklesia-install"`,
      "a damaged listing": `printf 'x\\n' >>"$WORK/${RUNNER}/.tree"`,
    };
    for (const [kind, change] of Object.entries(changes)) {
      const installation = await scheduled();
      expect((await installation.run(STEP)).code, kind).toBe(0);
      const changed = await installation.run(
        `${SYSTEMD}\n${change}\nresolve_backup_schedule\nverify_backup_schedule && echo VERIFIED || echo NOT-VERIFIED`,
      );
      expect(changed.output, kind).toContain("NOT-VERIFIED");
      const restored = await installation.run(STEP);
      expect(restored.output, kind).toContain("SCHEDULE-VERIFIED");
      expect(await installation.exists(`${RUNNER}.next`), kind).toBe(false);
      expect(await installation.exists(`${RUNNER}.previous`), kind).toBe(false);
    }
  });

  it("refuses to set the runner up where someone other than root could change it", async () => {
    const installation = await scheduled();
    // The configuration root writable by anyone, without the sticky bit.
    await chmod(path.join(installation.work, "etc"), 0o777);
    const refused = await installation.run(STEP);
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(
      "is reached through a link, or it or a directory above it belongs to someone other than root or can be written by someone else; the nightly maintenance, which runs as root, would run what they could change.",
    );
    expect(await installation.exists(RUNNER)).toBe(false);
    expect(await installation.exists(`systemd/${BASE}.service`)).toBe(false);
    await chmod(path.join(installation.work, "etc"), 0o755);
    // The configuration root reached through a link, whose target is root's alone: the unit would
    // follow the link afresh on every start, so it is refused (review of #141).
    const linked = await installation.run(
      `ln -s "$WORK/etc" "$WORK/etc-link"; etc_directory="$WORK/etc-link"\n${STEP}`,
    );
    expect(linked.code).not.toBe(0);
    expect(linked.output).toContain("is reached through a link");
    expect(await installation.exists(RUNNER)).toBe(false);
    expect(await installation.exists(`systemd/${BASE}.service`)).toBe(false);
    // Every directory of a canonical path, never one with a link or another spelling. The scratch
    // directory is under the sticky /tmp, which root owns: it passes. A directory of another owner than root (here the tests' own user, once
    // they stand for root no longer) never does, sticky or not.
    const root = process.getuid?.() === 0;
    const judged = await installation.run(
      [
        'runner_owner_uid="$(id -u)"',
        'root_only_path "$WORK/etc" && echo scratch',
        "root_only_path / && echo /",
        'mkdir -m 1777 "$WORK/sticky"',
        'runner_owner_uid=0; root_only_path "$WORK/sticky" && echo "sticky" || echo "sticky refused"',
        'ln -s "$WORK/etc" "$WORK/linked"; chmod 777 "$WORK/etc"',
        'runner_owner_uid="$(id -u)"; root_only_path "$WORK/linked" || echo "link refused"',
        'chmod 755 "$WORK/etc"; root_only_path "$WORK/linked" || echo "link to root-only refused"',
        'root_only_path "$WORK/etc/" || echo "not canonical refused"',
      ].join("\n"),
    );
    expect(judged.output).toBe(
      `scratch\n/\n${root ? "sticky" : "sticky refused"}\nlink refused\nlink to root-only refused\nnot canonical refused\n`,
    );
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
    expect(await installation.exists(`systemd/${BASE}.path`)).toBe(false);
    // The Dashboard no longer offers what nothing answers.
    expect(await installation.exists("state/backup-requests/told/ready")).toBe(false);
    expect(await installation.exists("etc/backup/maintenance-units")).toBe(false);
    // The runner with them: nothing is left that only they ran.
    expect(await installation.exists(RUNNER)).toBe(false);
    // The claims' pair last: until then, a stop another server's claim began is finished by its tick.
    expect((await calls(installation)).slice(-7)).toEqual(
      [ANCHORS, BASE, CLAIMS].flatMap((base) => [
        `disable --now --quiet ${base}.timer`,
        ...(base === BASE ? [`disable --now --quiet ${base}.path`] : []),
        "daemon-reload",
      ]),
    );
    // One set up by a release from before "Back up now" (ADR 0167 §13), which has no path unit.
    const earlier = await scheduled();
    expect((await earlier.run(STEP)).code).toBe(0);
    await rm(path.join(earlier.work, "systemd", `${BASE}.path`));
    const removed = await earlier.run(`${SYSTEMD}\nremove_maintenance_units && echo REMOVED`);
    expect(removed.output).toContain("REMOVED");
    expect(await calls(earlier)).not.toContain(`disable --now --quiet ${BASE}.path`);
    expect(await earlier.exists("etc/backup/maintenance-units")).toBe(false);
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

  it("refuses a configuration root a unit file cannot name plainly", async () => {
    // The units name the runner and the answers under it; the checkout, which they never name, may be
    // anywhere.
    const installation = await scheduled();
    const result = await installation.run(
      `mv "$WORK/etc" "$WORK/my etc"; etc_directory="$WORK/my etc"\n${STEP}`,
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("holds characters a systemd unit cannot name it with");
    expect(await installation.exists(`systemd/${BASE}.service`)).toBe(false);
    expect(await installation.exists(`my etc/backup/maintenance-runner`)).toBe(false);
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
      // A night since, and a weekly check not due (its own tests: installer-backup-check).
      "backup-slot=2000-01-01\ncheck-slot=9999-12-31\n",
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
    expect(state).toBe(
      `backup-slot=${slot}\ncheck-slot=9999-12-31\ncertificates-day=${slot}\ncertificates-result=${slot} ok\n`,
    );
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

  it("keeps what the certificates found for status after the next tick clears the unit's failure", async () => {
    // A oneshot unit's failure lasts only until its next tick succeeds (review of #141).
    const installation = await ready();
    expect((await installation.run(`NEEDED=1\n${TICK}`)).code).toBe(1);
    expect((await installation.run(TICK)).code).toBe(0);
    const slot = /^backup-slot=(.*)$/mu.exec(
      (await installation.read("state/maintenance")) ?? "",
    )?.[1];
    expect(await installation.read("state/maintenance")).toContain(
      `certificates-result=${slot} needed\n`,
    );
    const status = await installation.run(`${SYSTEMD}\nbackup_runs_status`);
    expect(status.output).toContain(
      `certificates        checked after the backup of ${slot}: NEED THE OPERATOR; run ekklesia-install maintenance certificates to see why`,
    );
  });

  it("shows a certificates task that never finished as stopped, and one that found nothing as such", async () => {
    const installation = await ready();
    // The task ends the run, as one of its refusals would.
    const stopped = await installation.run(
      TICK.replace(/^maintenance_certificates\(\).*$/mu, "maintenance_certificates() { exit 1; }"),
    );
    expect(stopped.code).toBe(1);
    const slot = /^backup-slot=(.*)$/mu.exec(
      (await installation.read("state/maintenance")) ?? "",
    )?.[1];
    expect((await installation.run(`${SYSTEMD}\nbackup_runs_status`)).output).toContain(
      `certificates        the task after the backup of ${slot} stopped before it finished; run ekklesia-install maintenance certificates`,
    );
    const fresh = await ready();
    expect((await fresh.run(TICK)).code).toBe(0);
    expect((await fresh.run(`${SYSTEMD}\nbackup_runs_status`)).output).toContain(
      `certificates        checked after the backup of ${slot}: nothing needed the operator`,
    );
    expect((await (await ready()).run(`${SYSTEMD}\nbackup_runs_status`)).output).toContain(
      "certificates        checked nightly, after the backup; not yet",
    );
  });

  it("runs the certificates' task in a slot whose backup an earlier release's tick already made", async () => {
    // An installation upgraded from the release whose tick only backed up: its slot is recorded,
    // and no certificates day yet.
    const installation = await ready();
    expect((await installation.run(TICK)).code).toBe(0);
    const state = (await installation.read("state/maintenance")) ?? "";
    await writeFile(
      path.join(installation.work, "state", "maintenance"),
      state.replace(/^certificates-.*\n/gmu, ""),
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
    expect(await installation.read("state/maintenance")).toBe(
      "backup-slot=2000-01-01\ncheck-slot=9999-12-31\n",
    );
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
    expect(await installation.read("state/maintenance")).toBe(
      "backup-slot=2000-01-01\ncheck-slot=9999-12-31\n",
    );
  });

  it("waits, recording the slot, while the recovery keys are not enrolled yet", async () => {
    const installation = await ready();
    const waiting = await installation.run(`PENDING=yes\n${TICK}`);
    expect(waiting.code, waiting.output).toBe(0);
    expect(waiting.output).toContain("waits for the installer to finish setting backups up");
    // Nothing backed up; the certificates' task still runs after the slot.
    expect(await installation.lines("runs")).toEqual(["certificates"]);
    expect(await installation.read("state/maintenance")).not.toContain("backup-slot=2000-01-01");
  });

  it("starts again what an interrupted quiesced backup stopped, before the night's backup, and fails when it cannot", async () => {
    const installation = await ready();
    const interrupted = "run=20261206T023000Z-0badc0de\nstopped=api audit\n";
    const quiesced = path.join(installation.work, "state", "quiesced");
    // As the directories step leaves it.
    await mkdir(path.join(installation.work, "state", "logs"), { recursive: true });
    const services = [
      "add_ingress_overlay() { :; }; add_backup_overlay() { :; }; require_data_volumes() { :; }; sleep() { :; }",
      // What compose_up asks between its two tries is no start.
      'compose() { [[ "$1" != ps ]] || return 0; printf "start %s\\n" "${*: -1}" >>"$WORK/runs"; [[ -z "${START_FAILS-}" ]]; }',
    ].join("\n");
    await writeFile(quiesced, interrupted);
    const started = await installation.run(`${services}\n${TICK}`);
    expect(started.code, started.output).toBe(0);
    expect(started.output).toContain(
      "the quiesced backup 20261206T023000Z-0badc0de was interrupted",
    );
    // The audit worker before the API, then the night's run, then the certificates' daily task.
    expect(await installation.lines("runs")).toEqual([
      "start audit",
      "start api",
      "run",
      "certificates",
    ]);
    expect(await installation.exists("state/quiesced")).toBe(false);

    // One that will not start fails the tick, keeps the record for the next, and the night still runs.
    await writeFile(quiesced, interrupted);
    await writeFile(
      path.join(installation.work, "state", "maintenance"),
      "backup-slot=2000-01-01\ncheck-slot=9999-12-31\n",
    );
    await writeFile(path.join(installation.work, "runs"), "");
    const failed = await installation.run(`START_FAILS=1\n${services}\n${TICK}`);
    expect(failed.code).toBe(1);
    expect(failed.output).toContain("the audit worker did not start again");
    expect(await installation.lines("runs")).toEqual([
      "start audit",
      "start audit",
      "run",
      "certificates",
    ]);
    expect(await installation.read("state/quiesced")).toBe(interrupted);
  });

  it("does nothing without a share or before the schedule is set up", async () => {
    const installation = await Installation.create();
    const result = await installation.run(TICK);
    expect(result.code, result.output).toBe(0);
    expect(await installation.exists("runs")).toBe(false);
  });
});

describe("the first backup", () => {
  /** A run and a check that record their end where the next reads it, as the real ones do. */
  const TICK = [
    SYSTEMD,
    'lock_file="$WORK/.main.lock"',
    'backup_now() { printf "backup\\n" >>"$WORK/runs"; backup_failed="${FAILS:-0}"; ((backup_failed)) || printf "run=r\\nresult=succeeded\\nlast-success=r 2027-06-01T10:00:00Z\\n" >"$state_directory/backup-status"; }',
    'backup_check_now() { printf "check\\n" >>"$WORK/runs"; check_failed="${CHECK_FAILS:-0}"; ((check_failed)) || printf "check=c\\nlast-pass=c 2027-06-01T10:05:00Z r\\n" >"$state_directory/backup-check-status"; }',
    'backup_recovery_enrolled() { [[ -z "${PENDING-}" ]]; }',
    "maintenance_certificates() { certificate_problems=0; }",
    "maintenance_due",
  ].join("\n");

  /** Set up in the working day, the recovery keys then enrolled: no night or day of a check is due. */
  async function enrolled(): Promise<Installation> {
    const installation = await scheduled();
    expect((await installation.run(STEP)).code).toBe(0);
    await writeFile(path.join(installation.work, "etc", "backup", "repositories"), "data=x\n");
    expect((await installation.run("first_backup_wanted")).code).toBe(0);
    return installation;
  }

  async function state(installation: Installation): Promise<string> {
    return (await installation.read("state/maintenance")) ?? "";
  }

  /** A night since: the next tick's backup is due by its slot. */
  async function nightLater(installation: Installation): Promise<void> {
    await writeFile(
      path.join(installation.work, "state", "maintenance"),
      (await state(installation)).replace(/^backup-slot=.*$/mu, "backup-slot=2000-01-01"),
    );
  }

  it("runs at the next tick, not the next night, and is then restored once to check it", async () => {
    const installation = await enrolled();
    const before = await state(installation);
    expect(before).toMatch(/^first-backup=due\nfirst-check=due$/mu);
    const first = await installation.run(TICK);
    expect(first.code, first.output).toBe(0);
    expect(first.output).toContain("The first backup, now that backups are set up");
    expect(first.output).toContain("The first restore check, of the first backup");
    expect(await installation.lines("runs")).toEqual(["backup", "check"]);
    // The nights and the weeks go on from where the schedule started.
    const slots = (text: string) => text.split("\n").filter((line) => /-slot=/u.test(line));
    expect(slots(await state(installation))).toEqual(slots(before));
    expect(await state(installation)).toMatch(/^first-backup=started\nfirst-check=started$/mu);
    expect((await installation.run(TICK)).code).toBe(0);
    expect(await installation.lines("runs")).toEqual(["backup", "check"]);
  });

  it("is reported as under way from its start until a run has ended", async () => {
    const installation = await enrolled();
    const runs = async (file = "state/report/installation-report.json") =>
      (JSON.parse((await installation.read(file)) ?? "{}") as { backups?: { runs?: object } })
        .backups?.runs;
    const started = {
      firstStartedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u),
    };
    // The report as it stands while the first backup is being made.
    const during = TICK.replace(
      "backup_now() {",
      'backup_now() { cp "$state_directory/report/installation-report.json" "$WORK/during";',
    );
    expect((await installation.run(during)).code).toBe(0);
    expect(await runs("during")).toMatchObject(started);
    // Its end, recorded as a run's: the report then gives the run instead.
    await writeFile(
      path.join(installation.work, "state", "backup-status"),
      "run=20270603T023012Z-0123abcd\nresult=failed\ncompleted=2027-06-03T02:41:00Z\n",
    );
    expect((await installation.run("write_backup_report")).code).toBe(0);
    expect(await runs()).toMatchObject({ last: { result: "failed" } });
    expect(await runs()).not.toHaveProperty("firstStartedAt");
  });

  it("is also the backup of a night that is due", async () => {
    const installation = await enrolled();
    await nightLater(installation);
    expect((await installation.run(TICK)).code).toBe(0);
    expect((await installation.run(TICK)).code).toBe(0);
    expect(await installation.lines("runs")).toEqual(["backup", "check"]);
    expect(await state(installation)).not.toContain("backup-slot=2000-01-01");
  });

  it("is tried once: one that fails leaves the next to its night, and the check to the first that succeeds", async () => {
    const installation = await enrolled();
    const failed = await installation.run(`FAILS=1\n${TICK}`);
    expect(failed.code).toBe(1);
    expect((await installation.run(TICK)).code).toBe(0);
    expect(await installation.lines("runs")).toEqual(["backup"]);
    expect(await state(installation)).toMatch(/^first-backup=started\nfirst-check=due$/mu);
    await nightLater(installation);
    const night = await installation.run(TICK);
    expect(night.code, night.output).toBe(0);
    expect(night.output).toContain("The nightly backup of");
    expect(await installation.lines("runs")).toEqual(["backup", "backup", "check"]);
  });

  it("fails the tick when its restore check fails, and leaves the next check to its day", async () => {
    const installation = await enrolled();
    expect((await installation.run(`CHECK_FAILS=1\n${TICK}`)).code).toBe(1);
    expect((await installation.run(TICK)).code).toBe(0);
    expect(await installation.lines("runs")).toEqual(["backup", "check"]);
  });

  it("takes a backup and a check the operator has already made as the first", async () => {
    const backedUp = await enrolled();
    await writeFile(
      path.join(backedUp.work, "state", "backup-status"),
      "run=mine\nresult=succeeded\nlast-success=mine 2027-06-01T10:00:00Z\n",
    );
    expect((await backedUp.run(TICK)).code).toBe(0);
    expect(await backedUp.lines("runs")).toEqual(["check"]);
    expect(await state(backedUp)).not.toContain("first-backup-started");
    const checked = await enrolled();
    for (const [file, content] of [
      ["backup-status", "run=mine\nresult=succeeded\nlast-success=mine 2027-06-01T10:00:00Z\n"],
      ["backup-check-status", "check=mine\nlast-pass=mine 2027-06-01T10:05:00Z mine\n"],
    ] as const) {
      await writeFile(path.join(checked.work, "state", file), content);
    }
    expect((await checked.run(TICK)).code).toBe(0);
    expect(await checked.exists("runs")).toBe(false);
  });

  it("is checked, on a host that took the installation over, only once that host copied an audit checkpoint of its own", async () => {
    const taken = `printf 'mode=takeover\\nresult=taken-over\\n' >"$(restore_record_file)"`;
    const copies = (through: string, code = 0) =>
      `anchors_upload() { printf "anchors\\n" >>"$WORK/runs"; printf 'result=x\\nthrough=${through}\\n' >"$(anchors_status_file)"; return ${code}; }`;
    const installation = await enrolled();
    // No checkpoint yet, then a copy that fails: the backup is made, its check waits, and nothing failed.
    for (const waiting of [copies("-"), copies("", 1)]) {
      const tick = await installation.run(`${taken}\n${waiting}\n${TICK}`);
      expect(tick.code, tick.output).toBe(0);
      expect(tick.output).toContain("The first restore check waits until this host");
      expect(await state(installation)).toMatch(/^first-backup=started\nfirst-check=due$/mu);
    }
    expect(await installation.lines("runs")).toEqual(["backup", "anchors", "anchors"]);
    const copied = await installation.run(`${copies("48")}\n${TICK}`);
    expect(copied.code, copied.output).toBe(0);
    expect(await installation.lines("runs")).toEqual([
      "backup",
      "anchors",
      "anchors",
      "anchors",
      "check",
    ]);
    // With a copy of its own, or on any other installation, nothing is copied for a check.
    await installation.run(`${copies("49")}\ntake_own_anchors`);
    const other = await enrolled();
    expect((await other.run(`${copies("-")}\n${TICK}`)).code).toBe(0);
    expect(await installation.lines("runs")).toHaveLength(5);
    expect(await other.lines("runs")).toEqual(["backup", "check"]);
  });

  it("keeps its check for itself when the week's check is due before it can run", async () => {
    const taken = `printf 'mode=takeover\\nresult=taken-over\\n' >"$(restore_record_file)"`;
    const copies = (through: string, code = 0) =>
      `anchors_upload() { printf 'result=x\\nthrough=${through}\\n' >"$(anchors_status_file)"; return ${code}; }`;
    const overdue = async (installation: Installation) =>
      writeFile(
        path.join(installation.work, "state", "maintenance"),
        (await state(installation)).replace(/^check-slot=.*$/mu, "check-slot=2000-01-01"),
      );
    // The first backup failed, or the host that took over could not copy a checkpoint of its own.
    for (const [waits, ready, runs] of [
      ["FAILS=1", "", ["backup", "backup", "check"]],
      [`${taken}\n${copies("", 1)}`, copies("48"), ["backup", "check"]],
    ] as const) {
      const installation = await enrolled();
      await overdue(installation);
      for (const tick of [waits, waits]) {
        await installation.run(`${tick}\n${TICK}`);
        expect(await installation.lines("runs"), waits).toEqual(["backup"]);
        expect(await state(installation), waits).toMatch(/^check-slot=2000-01-01$/mu);
        expect(await state(installation), waits).toMatch(/^first-check=due$/mu);
      }
      // Once it can, it runs once, and is that week's too.
      if (ready === "") {
        await nightLater(installation);
      }
      const recovered = await installation.run(`${ready}\n${TICK}`);
      expect(recovered.code, recovered.output).toBe(0);
      expect(recovered.output).toContain("The first restore check, of the first backup");
      expect((await installation.run(TICK)).code).toBe(0);
      expect(await installation.lines("runs"), waits).toEqual(runs);
      expect(await state(installation), waits).not.toContain("check-slot=2000-01-01");
    }
  });

  it("waits while another run holds the instance's lock, and for the recovery keys", async () => {
    const installation = await enrolled();
    const held = `exec {held}>>"$WORK/.main.lock"; flock -n "$held"\nsleep() { echo "$1" >>"$WORK/waits"; }`;
    const busy = await installation.run(`${held}\n(${TICK})`);
    expect(busy.code, busy.output).toBe(0);
    expect(busy.output).toContain("is busy");
    expect(await installation.lines("waits")).toHaveLength(60);
    expect((await installation.run(`PENDING=yes\n${TICK}`)).code).toBe(0);
    expect(await installation.exists("runs")).toBe(false);
    expect(await state(installation)).toMatch(/^first-backup=due\nfirst-check=due$/mu);
  });

  it("starts as soon as another tick lets the lock go, not a quarter of an hour later (#394)", async () => {
    const installation = await enrolled();
    // The anchors' tick, which writes the report just as the install run starts the first backup.
    const result = await installation.run(
      `(exec {held}>>"$WORK/.main.lock"; flock -n "$held"; : >"$WORK/held"; command sleep 2) &\n` +
        `until [[ -e "$WORK/held" ]]; do command sleep 0.1; done\n(${TICK})\nstatus=$?; wait; exit "$status"`,
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).not.toContain("is busy");
    expect(await installation.lines("runs")).toEqual(["backup", "check"]);
  });

  it("waits for the first look for modules, which takes longer", async () => {
    const installation = await enrolled();
    const result = await installation.run(
      [
        'lock_file="$WORK/.main.lock"; exec {held}>>"$lock_file"; flock -n "$held"; echo "maintenance modules" >"$lock_file"',
        // It ends after a minute and a half.
        'sleep() { echo "$1" >>"$WORK/waits"; (($(wc -l <"$WORK/waits") < 90)) || flock -u "$held"; }',
        `(${TICK})`,
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("waits")).toHaveLength(90);
    expect(await installation.lines("runs")).toEqual(["backup", "check"]);
  });

  it("is not made due again by a later enrollment, nor on an installation set up before it", async () => {
    const installation = await enrolled();
    expect((await installation.run(TICK)).code).toBe(0);
    const after = await state(installation);
    expect((await installation.run("first_backup_wanted")).code).toBe(0);
    expect(await state(installation)).toBe(after);
    // An earlier release's state: neither is recorded.
    const earlier = await enrolled();
    await writeFile(
      path.join(earlier.work, "state", "maintenance"),
      (await state(earlier)).replace(/^first-.*\n/gmu, ""),
    );
    expect((await earlier.run(TICK)).code).toBe(0);
    expect(await earlier.exists("runs")).toBe(false);
  });

  it("shows in status that it comes by itself, then that it began", async () => {
    const installation = await enrolled();
    const status = async () =>
      (await installation.run(`${SYSTEMD}\nbackup_runs_status\nbackup_check_lines`)).output;
    expect(await status()).toContain(
      "last run            none yet: the first starts within 15 minutes, by itself",
    );
    expect(await status()).toContain(
      "last check          none yet: the first follows the first successful backup, by itself",
    );
    await installation.run("maintenance_record first-backup started");
    expect(await status()).toContain(
      "last run            none yet: the first is running, or was stopped before it ended",
    );
    await writeFile(
      path.join(installation.work, "state", "maintenance"),
      (await state(installation)).replace(/^first-.*\n/gmu, ""),
    );
    expect(await status()).toContain(
      "last run            none yet (run one now: ekklesia-install backup)",
    );
    expect(await status()).toMatch(/last check {10}none yet\n/u);
  });

  describe("at the end of the install run that made it due", () => {
    /** install_finish as it is, with what it says and records of the installation stubbed. */
    const FINISH = [
      SYSTEMD,
      'exec {lock_fd}>>"$WORK/.main.lock"; flock -n "$lock_fd"',
      "restore_taken_over() { :; }; write_saved_answers() { :; }; write_record() { :; }",
      "composition_description() { printf 'a test'; }; managed_tunnel() { return 1; }",
      'report_readiness() { say "READINESS"; }',
      'backup_recovery_enrolled() { [[ -z "${PENDING-}" ]]; }',
      "backup_recovery_pending=${PENDING:+1}",
      "install_finish",
      'echo "FINISHED"',
    ].join("\n");
    const STARTED = `start --no-block ${BASE}.service`;

    /** systemctl with a `start` that notes whether the instance's lock was free when it came. */
    async function starting(): Promise<Installation> {
      const installation = await enrolled();
      await writeFile(
        path.join(installation.work, "bin", "systemctl"),
        SYSTEMCTL.replace(
          "daemon-reload) ;;",
          'daemon-reload) ;;\nstart) [[ ! -e "$WORK/fake/start-fails" ]] || exit 1; (exec {tick}>>"$WORK/.main.lock"; flock -n "$tick" && echo free || echo held) >"$WORK/lock-at-start" ;;',
        ),
      );
      await writeFile(path.join(installation.work, "systemctl-calls"), "");
      return installation;
    }

    it("starts at once, the instance's lock let go first, and says that it goes on by itself", async () => {
      const installation = await starting();
      const result = await installation.run(FINISH);
      expect(result.code, result.output).toBe(0);
      expect(result.output).toMatch(
        /READINESS\nThe first backup starts now, and is then restored once to check it\.[\s\S]*\nFINISHED\n$/u,
      );
      expect(await calls(installation)).toEqual([STARTED]);
      expect(await installation.read("lock-at-start")).toBe("free\n");
    });

    it("is left to the timer when it cannot be started, and the install run still succeeds", async () => {
      const installation = await starting();
      await mkdir(path.join(installation.work, "fake"), { recursive: true });
      await writeFile(path.join(installation.work, "fake", "start-fails"), "");
      const result = await installation.run(FINISH);
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("the timer starts it within 15 minutes");
      expect(result.output).toContain("FINISHED");
    });

    it("starts nothing in a later run, without recovery keys, or without a share", async () => {
      const later = await starting();
      await later.run("maintenance_record first-backup started");
      const pending = await starting();
      const without = await starting();
      await writeFile(path.join(without.work, "state", "maintenance"), "");
      for (const [installation, script, code] of [
        [later, FINISH, 0],
        [pending, `PENDING=1\n${FINISH}`, 3],
        [without, FINISH, 0],
      ] as const) {
        const result = await installation.run(script);
        expect(result.code, result.output).toBe(code);
        expect(result.output).not.toContain("The first backup starts now");
        expect(await calls(installation)).toEqual([]);
      }
    });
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
        // The weekly check's schedule and start (installer-backup-check.test.ts).
        checkSchedule: "sun 04:30",
        checkScheduledAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u),
      },
    });
    expect(result.output).not.toContain("database");
  });

  it("says nothing of runs before the schedule is set up", async () => {
    const installation = await scheduled();
    expect((await installation.run("backup_runs_json")).output).toBe("");
  });
});
