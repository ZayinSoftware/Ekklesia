import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, removeScratch } from "./backup-test-support.js";

/**
 * The weekly restore check (ADR 0102 §11, "each week, the newest dump is restored into a disposable
 * PostgreSQL in §10.3's order, and the migration plan against it must show nothing pending";
 * decision B4; slice S6c), with Docker stubbed:
 *
 * - when it is due, in local time, across the Sundays the clocks change;
 * - BACKUP_CHECK: its default, a change, and refusals;
 * - the tick: the backup first, then the check, one attempt a week, a failed check's exit status;
 * - the check's own record: passed, failed with why, a crashed check's leftovers, the last pass
 *   carried forward, and nothing left behind;
 * - the disposable PostgreSQL's Compose overlay, and the owner role read without its password;
 * - the restored audit history, against copies read from the anchors repository (slice S7).
 *
 * The check itself, against a real repository and PostgreSQL, runs in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const SYSTEMD = 'systemd_directory="$WORK/systemd"';
const STEP = `${SYSTEMD}\nresolve_backup_schedule\nact_backup_schedule && verify_backup_schedule && echo SCHEDULE-VERIFIED`;
const SYSTEMCTL = [
  "#!/usr/bin/env bash",
  'case "$1" in',
  'enable) : >"$WORK/timer-enabled" ;;',
  'is-enabled) [[ -e "$WORK/timer-enabled" ]] && echo enabled ;;',
  'is-active) [[ -e "$WORK/timer-enabled" ]] && echo active ;;',
  'show) for unit; do :; done; [[ "$2" == --property=FragmentPath && -f "$WORK/systemd/$unit" ]] && echo "$WORK/systemd/$unit" || echo ;;',
  "esac",
  "exit 0",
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

describe("when the weekly check is due", () => {
  async function ticks(zone: string, from: string, to: string, check: string): Promise<string[]> {
    const installation = await Installation.create();
    const result = await installation.run(
      [
        `export TZ=${JSON.stringify(zone)}`,
        `now=$(date -d ${JSON.stringify(from)} +%s); end=$(date -d ${JSON.stringify(to)} +%s)`,
        `recorded="$(backup_check_slot "$now" ${JSON.stringify(check)})"`,
        "while ((now <= end)); do",
        `  slot="$(backup_check_slot "$now" ${JSON.stringify(check)})"`,
        '  if backup_slot_due "$slot" "$recorded"; then recorded="$slot"; date -d "@$now" "+%a %F %H:%M %Z"; fi',
        "  now=$((now + 900))",
        "done",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    return result.output.split("\n").filter((line) => line !== "");
  }

  it("runs once a week, at the first tick at or after its day and time", async () => {
    expect(
      await ticks("Europe/London", "2027-06-01 00:00", "2027-06-21 23:59", "sun 04:30"),
    ).toEqual(["Sun 2027-06-06 04:30 BST", "Sun 2027-06-13 04:30 BST", "Sun 2027-06-20 04:30 BST"]);
    expect(
      await ticks("Europe/London", "2027-06-01 00:00", "2027-06-09 23:59", "wed 23:45"),
    ).toEqual(["Wed 2027-06-02 23:45 BST", "Wed 2027-06-09 23:45 BST"]);
  });

  it("runs the Sunday the clocks go forward, and once the Sunday they go back", async () => {
    // 2027-03-28, Europe/London: 01:00 GMT becomes 02:00 BST; 01:30 does not exist.
    expect(
      await ticks("Europe/London", "2027-03-27 00:00", "2027-03-29 00:00", "sun 01:30"),
    ).toEqual(["Sun 2027-03-28 02:00 BST"]);
    // 2027-10-31: 02:00 BST becomes 01:00 GMT; 01:30 shows twice.
    expect(
      await ticks("Europe/London", "2027-10-30 00:00", "2027-11-01 00:00", "sun 01:30"),
    ).toEqual(["Sun 2027-10-31 01:30 BST"]);
  });

  it("runs once when a host that was off for weeks comes back", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      [
        "export TZ=Europe/London",
        'slot="$(backup_check_slot "$(date -d "2027-06-24 10:00" +%s)" "sun 04:30")"',
        'backup_slot_due "$slot" 2027-06-06 && echo "due $slot"',
        'backup_slot_due "$slot" "$slot" || echo "then not due"',
      ].join("\n"),
    );
    expect(result.output).toBe("due 2027-06-20\nthen not due\n");
  });
});

describe("BACKUP_CHECK", () => {
  it("defaults to sun 04:30, starts from now, and a change starts again from now", async () => {
    const installation = await scheduled();
    const first = await installation.run(
      `${STEP}\nprintf 'NOW=%s\\n' "$(backup_check_slot "$(date +%s)" "sun 04:30")"`,
    );
    expect(first.code, first.output).toBe(0);
    expect(await installation.read("etc/backup/schedule")).toBe(
      "time=02:30\nwarn-hours=26\ncheck=sun 04:30\nkeep-daily=14\nkeep-weekly=8\nkeep-monthly=12\nkeep-upgrade-days=365\n",
    );
    const now = /NOW=(\S+)/u.exec(first.output)?.[1];
    expect(await installation.read("state/maintenance")).toContain(`check-slot=${now}\n`);
    await writeFile(
      path.join(installation.work, "state", "maintenance"),
      "backup-slot=2027-06-01\ncheck-slot=2027-05-30\n",
    );
    const changed = await installation.run(
      `${STEP}\nprintf 'NOW=%s\\n' "$(backup_check_slot "$(date +%s)" "wed 23:45")"`,
      { answers: { BACKUP_SHARE: "//nas.example.org/backups", BACKUP_CHECK: "wed 23:45" } },
    );
    expect(changed.code, changed.output).toBe(0);
    const again = /NOW=(\S+)/u.exec(changed.output)?.[1];
    // The nightly slot is left as the ticks recorded it.
    expect(await installation.read("state/maintenance")).toBe(
      `backup-slot=2027-06-01\ncheck-slot=${again}\n`,
    );
  });

  it("refuses a day or a time that is not one, and BACKUP_CHECK without a share", async () => {
    for (const value of [
      "sunday 04:30",
      "sun 4:30",
      "sun 24:00",
      "SUN 04:30",
      "sun  04:30",
      "04:30",
    ]) {
      const installation = await scheduled();
      const result = await installation.run(STEP, {
        answers: { BACKUP_SHARE: "//nas.example.org/backups", BACKUP_CHECK: value },
      });
      expect(result.code, value).not.toBe(0);
      expect(result.output, value).toContain("BACKUP_CHECK must be a day and a time of day");
    }
    const later = await Installation.create();
    const refused = await later.run("resolve_backup_answers", {
      answers: { BACKUP_SHARE: "later", BACKUP_CHECK: "sun 04:30" },
    });
    expect(refused.output).toContain("BACKUP_CHECK is only for a backup share.");
  });
});

describe("the tick, with the weekly check", () => {
  const TICK = [
    SYSTEMD,
    'lock_file="$WORK/.main.lock"',
    'backup_now() { printf "backup\\n" >>"$WORK/order"; backup_failed="${FAILS:-0}"; }',
    'backup_check_now() { printf "check\\n" >>"$WORK/order"; check_failed="${CHECK_FAILS:-0}"; }',
    "backup_recovery_enrolled() { :; }",
    "maintenance_due",
  ].join("\n");

  async function ready(slots: string): Promise<Installation> {
    const installation = await scheduled();
    expect((await installation.run(STEP)).code).toBe(0);
    await writeFile(path.join(installation.work, "etc", "backup", "repositories"), "data=x\n");
    await writeFile(path.join(installation.work, "state", "maintenance"), slots);
    return installation;
  }

  it("backs up first, then checks, when both are due, recording each, and neither again", async () => {
    const installation = await ready("backup-slot=2000-01-01\ncheck-slot=2000-01-02\n");
    const first = await installation.run(TICK);
    expect(first.code, first.output).toBe(0);
    expect(await installation.lines("order")).toEqual(["backup", "check"]);
    expect(await installation.read("state/maintenance")).not.toContain("2000-01-0");
    expect((await installation.run(TICK)).code).toBe(0);
    expect(await installation.lines("order")).toEqual(["backup", "check"]);
  });

  it("checks after a failed backup, and exits 1 when either failed", async () => {
    const both = await ready("backup-slot=2000-01-01\ncheck-slot=2000-01-02\n");
    expect((await both.run(`FAILS=1\n${TICK}`)).code).toBe(1);
    expect(await both.lines("order")).toEqual(["backup", "check"]);
    const check = await ready("backup-slot=9999-12-31\ncheck-slot=2000-01-02\n");
    expect((await check.run(`CHECK_FAILS=1\n${TICK}`)).code).toBe(1);
    expect(await check.lines("order")).toEqual(["check"]);
  });

  it("does nothing for the week on a schedule written before the check, until a run records one", async () => {
    const installation = await ready("backup-slot=9999-12-31\n");
    await writeFile(
      path.join(installation.work, "etc", "backup", "schedule"),
      "time=02:30\nwarn-hours=26\n",
    );
    const result = await installation.run(TICK);
    expect(result.code, result.output).toBe(0);
    expect(await installation.exists("order")).toBe(false);
  });

  it("refuses a damaged check schedule, after the night's backup", async () => {
    const installation = await ready("backup-slot=2000-01-01\ncheck-slot=2000-01-02\n");
    await writeFile(
      path.join(installation.work, "etc", "backup", "schedule"),
      "time=02:30\nwarn-hours=26\ncheck=someday\n",
    );
    const result = await installation.run(TICK);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("the weekly check's schedule");
    expect(await installation.lines("order")).toEqual(["backup"]);
  });
});

describe("a check's own record", () => {
  const RUN = "20270606T023000Z-0123abcd";
  const MANIFEST = "a".repeat(64);
  const CHECK = [
    'backup_ready() { printf "ready\\n" >>"$WORK/calls"; }',
    'remove_check_project() { printf "remove-project\\n" >>"$WORK/calls"; }',
    'write_backup_report() { printf "report\\n" >>"$WORK/calls"; }',
    // What the run does, with Docker away: says what it checked, then passes or dies.
    `backup_check_run() { printf '%s %s\\n' ${RUN} ${MANIFEST} >"$3"; [[ -d "$2" ]] && printf "data %s\\n" "$2" >>"$WORK/calls"; [[ -z "\${WHY-}" ]] || die "$WHY"; }`,
    "backup_check_now",
    'printf "FAILED=%s\\n" "$check_failed"',
  ].join("\n");

  async function configured(): Promise<Installation> {
    const installation = await Installation.create();
    await installation.recordDestination();
    await writeFile(path.join(installation.work, "etc", "backup", "repositories"), "data=x\n");
    return installation;
  }

  async function status(installation: Installation): Promise<Record<string, string>> {
    return Object.fromEntries(
      (await installation.lines("state/backup-check-status")).map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)];
      }),
    );
  }

  it("records a pass, with the run it checked, and leaves nothing behind", async () => {
    const installation = await configured();
    const result = await installation.run(CHECK);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("FAILED=0");
    expect(result.output).toContain(
      `Restore check passed: run ${RUN}'s dump restores as the owner role`,
    );
    const recorded = await status(installation);
    expect(recorded).toMatchObject({ run: RUN, manifest: MANIFEST, result: "passed" });
    expect(recorded.check).toMatch(/^\d{8}T\d{6}Z-[0-9a-f]{8}$/u);
    expect(recorded["last-pass"]).toBe(`${recorded.check} ${recorded.completed} ${RUN}`);
    expect(await installation.mode("state/backup-check-status")).toBe("600");
    // Its data directory existed for the run, PostgreSQL's alone, and is gone; so is the project.
    const calls = await installation.lines("calls");
    expect(calls[0]).toBe("ready");
    expect(calls.filter((call) => call === "remove-project")).toHaveLength(2);
    expect(
      calls.some((call) => call.startsWith(`data ${installation.work}/state/backup-check/`)),
    ).toBe(true);
    expect(calls.at(-1)).toBe("report");
    expect((await installation.run('ls -A "$WORK/state/backup-check"')).output).toBe("");
    expect(
      (await installation.run('ls -A "$WORK/state" | grep "^\\.backup-check" || true')).output,
    ).toBe("");
  });

  it("records a failure with why, keeps the last pass, and says nothing passed", async () => {
    const installation = await configured();
    expect((await installation.run(CHECK)).code).toBe(0);
    const pass = (await status(installation))["last-pass"];
    const failed = await installation.run(
      `WHY="the migration plan against run ${RUN} is not empty"\n${CHECK}`,
    );
    expect(failed.output).toContain("FAILED=1");
    expect(failed.output).not.toContain("Restore check passed");
    const recorded = await status(installation);
    expect(recorded).toMatchObject({
      result: "failed",
      reason: `the migration plan against run ${RUN} is not empty`,
      run: RUN,
      "last-pass": pass,
    });
  });

  it("records a check that could not start, before it found a run", async () => {
    const installation = await configured();
    const result = await installation.run(
      `${CHECK.replace('backup_ready() { printf "ready\\n" >>"$WORK/calls"; }', 'backup_ready() { die "the backup service did not start; nothing was backed up."; }')}`,
    );
    expect(result.output).toContain("FAILED=1");
    const recorded = await status(installation);
    expect(recorded).toMatchObject({ result: "failed" });
    expect(recorded.run).toBeUndefined();
    expect(recorded.reason).toContain("the backup service did not start");
  });

  it("removes and reports what a crashed check left behind", async () => {
    const installation = await configured();
    await mkdir(
      path.join(installation.work, "state", "backup-check", "20270530T043000Z-0badc0de"),
      {
        recursive: true,
      },
    );
    // Its anchors copies go with it, and are not named on their own.
    await mkdir(
      path.join(installation.work, "state", "backup-check", "20270530T043000Z-0badc0de.anchors"),
    );
    const result = await installation.run(CHECK);
    expect(result.output).toContain(
      "removed what a crashed restore check left behind: 20270530T043000Z-0badc0de.",
    );
    expect((await status(installation)).left).toBe("20270530T043000Z-0badc0de");
    expect(await installation.exists("state/backup-check/20270530T043000Z-0badc0de")).toBe(false);
    expect(await installation.exists("state/backup-check/20270530T043000Z-0badc0de.anchors")).toBe(
      false,
    );
  });

  it("records what the anchors showed, says it, and removes their copies", async () => {
    const installation = await configured();
    const result = await installation.run(
      CHECK.replace(
        "backup_check_run() { ",
        'backup_check_run() { mkdir -p "$2.anchors"; printf expected-truncation >"$3.anchors"; ',
      ),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `Restore check passed: run ${RUN}'s dump restores as the owner role, the migration plan against it is empty, and its audit history agrees with the anchors repository, which also holds what was written after it.`,
    );
    expect(await status(installation)).toMatchObject({
      result: "passed",
      anchors: "expected-truncation",
    });
    expect((await installation.run('ls -A "$WORK/state/backup-check"')).output).toBe("");
  });

  it("refuses without backups configured, and records nothing", async () => {
    const installation = await Installation.create();
    const result = await installation.run(CHECK);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("backups are not configured");
    expect(await installation.exists("state/backup-check-status")).toBe(false);
  });
});

describe("the disposable PostgreSQL", () => {
  it("is a project of its own whose data is the check's directory, its superuser without a password", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      'backup_check_project; echo; backup_check_overlay_content "$WORK/state/backup-check/x"',
    );
    expect(result.output).toBe(
      [
        "ekklesia-main_check",
        "# Written by ekklesia-install for instance main's weekly restore check. Removed with it.",
        "services:",
        "  postgres:",
        "    environment:",
        "      POSTGRES_HOST_AUTH_METHOD: trust",
        '      POSTGRES_PASSWORD: ""',
        "volumes:",
        "  postgres-data:",
        "    driver: local",
        "    driver_opts:",
        "      type: none",
        "      o: bind",
        `      device: ${installation.work}/state/backup-check/x`,
        "",
      ].join("\n"),
    );
  });

  it("restores as the owner role, read from its URL without the password reaching the output", async () => {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "etc", "env"), { recursive: true });
    await writeFile(
      path.join(installation.work, "etc", "env", "migrations.env"),
      "EKKLESIA_MIGRATION_DATABASE_URL=postgresql://ekklesia_owner:Owner-Secret-1@postgres:5432/ekklesia?sslmode=verify-full\n",
    );
    const result = await installation.run("owner_role_and_database");
    expect(result.output).toBe("ekklesia_owner ekklesia");
    await writeFile(
      path.join(installation.work, "etc", "env", "migrations.env"),
      "EKKLESIA_MIGRATION_DATABASE_URL=postgresql://owner;drop:pw@postgres:5432/ekklesia\n",
    );
    const refused = await installation.run("owner_role_and_database");
    expect(refused.code).not.toBe(0);
    expect(refused.output).not.toContain("pw");
  });
});

describe("the restored audit history, against the anchors repository (ADR 0102 §14, §15; slice S7)", () => {
  const RUN = "20270606T023000Z-0123abcd";
  const NEWEST = "b".repeat(64);
  const OLDER = "c".repeat(64);
  const QUIESCED = "d".repeat(64);
  // The anchors repository, with U′: snapshots listed oldest last, so the newest is chosen by time.
  const listing = (...snapshots: readonly [string, string][]) =>
    JSON.stringify(
      snapshots.map(([time, id]) => ({
        time,
        tree: "e".repeat(64),
        paths: ["/audit/checkpoints.json"],
        hostname: "church-server",
        tags: ["ekklesia-anchor"],
        id,
        short_id: id.slice(0, 8),
      })),
    );
  const STUBS = [
    'restic_run() { printf "restic %s\\n" "$*" >>"$WORK/calls"; case "$2" in snapshots) [[ -z "${LIST_FAILS-}" ]] && cat "$WORK/listing" ;; dump) [[ -f "$WORK/copy-$3" ]] && cat "$WORK/copy-$3" ;; esac; }',
    // The check's migrate container: what it was given, and what it could read there.
    'check_compose() { local mount; printf "compose %s\\n" "$*" >>"$WORK/calls"; mount="$(sed -n "s/.*--volume \\([^ ]*\\):\\/var\\/lib\\/ekklesia\\/restore-check:ro.*/\\1/p" <<<"$*")"; for file in "$mount"/*; do printf "given %s %s %s\\n" "${file##*/}" "$(stat -c %a "$file")" "$(cat "$file")" >>"$WORK/calls"; done; cat "$WORK/verify-output"; return "${VERIFY_STATUS:-0}"; }',
  ].join("\n");
  // As the check runs it: in a subshell under errexit and pipefail, its status tested only after it
  // ends (a `||` would turn errexit off inside it), where a die ends only it.
  const CALL = `${STUBS}\nset +e\n( set -eo pipefail; backup_check_anchors 20270606T043000Z-00c0ffee ${RUN} "\${QUIESCED_COPY:--}" "$WORK/state/backup-check/x.anchors" "$WORK/result" )\nstatus=$?; ((status == 0)) || exit "$status"\nprintf "RESULT=%s\\n" "$(cat "$WORK/result")"`;

  async function anchored(
    snapshots: readonly [string, string][],
    output: readonly string[],
  ): Promise<Installation> {
    const installation = await Installation.create();
    await writeFile(path.join(installation.work, "listing"), listing(...snapshots));
    for (const [, id] of snapshots) {
      await writeFile(path.join(installation.work, `copy-${id}`), `{"copy":"${id.slice(0, 4)}"}`);
    }
    await writeFile(path.join(installation.work, "verify-output"), `${output.join("\n")}\n`);
    await mkdir(path.join(installation.work, "state", "backup-check"), { recursive: true });
    return installation;
  }

  const truncation = [
    "Security audit verification",
    "  Restore classification: EXPECTED TRUNCATION. An anchor holds links 7 to 10, which the restored database lacks.",
    "Restore check: expected-truncation",
  ];

  it("reads the newest copy with the anchors credential alone, and compares the restored history with it", async () => {
    const installation = await anchored(
      [
        ["2027-06-06T02:25:00.5Z", OLDER],
        ["2027-06-06T04:25:00.123456789Z", NEWEST],
      ],
      truncation,
    );
    const result = await installation.run(CALL);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RESULT=expected-truncation");
    expect(result.output).toContain(
      `run ${RUN}'s audit history, against the newest copy from the anchors repository.`,
    );
    expect(result.output).toContain("    EXPECTED TRUNCATION. An anchor holds links 7 to 10");
    const calls = await installation.lines("calls");
    expect(calls).toEqual([
      "restic anchors snapshots --json --host church-server --tag ekklesia-anchor",
      `restic anchors dump ${NEWEST} /audit/checkpoints.json`,
      `compose run --rm --no-deps -T --volume ${installation.work}/state/backup-check/x.anchors:/var/lib/ekklesia/restore-check:ro migrate node core/dist/cli/audit-verify.js --restore-check --anchors /var/lib/ekklesia/restore-check/${NEWEST.slice(0, 12)}.json`,
      `given ${NEWEST.slice(0, 12)}.json 644 {"copy":"bbbb"}`,
    ]);
  });

  it("adds the copy a quiesced run took with it, once", async () => {
    const installation = await anchored(
      [
        ["2027-06-06T02:30:10Z", QUIESCED],
        ["2027-06-06T04:25:00Z", NEWEST],
      ],
      ["  Restore classification: VERIFIED. The anchors given agree.", "Restore check: verified"],
    );
    const result = await installation.run(`QUIESCED_COPY=${QUIESCED}\n${CALL}`);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RESULT=verified");
    expect(result.output).toContain("against 2 copies from the anchors repository");
    const calls = await installation.lines("calls");
    expect(calls.filter((call) => call.startsWith("restic anchors dump"))).toEqual([
      `restic anchors dump ${NEWEST} /audit/checkpoints.json`,
      `restic anchors dump ${QUIESCED} /audit/checkpoints.json`,
    ]);
    expect(calls.find((call) => call.startsWith("compose"))).toContain(
      `--anchors /var/lib/ekklesia/restore-check/${NEWEST.slice(0, 12)}.json /var/lib/ekklesia/restore-check/${QUIESCED.slice(0, 12)}.json`,
    );
    // The quiesced run's copy is the newest: read once.
    const same = await anchored([["2027-06-06T02:30:10Z", QUIESCED]], truncation);
    expect((await same.run(`QUIESCED_COPY=${QUIESCED}\n${CALL}`)).code).toBe(0);
    expect(
      (await same.lines("calls")).filter((call) => call.startsWith("restic anchors dump")),
    ).toHaveLength(1);
  });

  it("compares nothing before the repository holds a copy, and says so", async () => {
    const installation = await anchored([], truncation);
    const result = await installation.run(CALL);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("RESULT=none");
    expect(result.output).toContain("the anchors repository holds no copy yet");
    expect(await installation.lines("calls")).toEqual([
      "restic anchors snapshots --json --host church-server --tag ekklesia-anchor",
    ]);
  });

  it("fails the check on a stop, with the reasons the comparison gave", async () => {
    const installation = await anchored(
      [["2027-06-06T04:25:00Z", NEWEST]],
      [
        "Security audit verification",
        "  Restore classification: STOP. The restore must not proceed, and stays isolated:",
        "    1 checkpoint(s) in bbbbbbbbbbbb.json disagree with the restored database at or before sequence 6, its head: the restored history is not the history the anchor saw.",
        "Restore check: stop",
      ],
    );
    const result = await installation.run(`VERIFY_STATUS=1\n${CALL}`);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      `run ${RUN}'s audit history does not agree with the anchors repository: 1 checkpoint(s) in bbbbbbbbbbbb.json disagree with the restored database at or before sequence 6, its head: the restored history is not the history the anchor saw. (check 20270606T043000Z-00c0ffee).`,
    );
    expect(await installation.exists("result")).toBe(false);
  });

  it("fails the check when the comparison could not run, or the repository could not be read", async () => {
    // A status and a result that do not go together: never read as a pass.
    for (const [status, output] of [
      ["0", ["Restore check: stop"]],
      ["1", ["Restore check: verified"]],
      ["2", ["The security audit could not be verified."]],
      ["0", ["Security audit verification"]],
    ] as const) {
      const installation = await anchored([["2027-06-06T04:25:00Z", NEWEST]], output);
      const result = await installation.run(`VERIFY_STATUS=${status}\n${CALL}`);
      expect(result.code, `${status} ${output.join(" ")}`).not.toBe(0);
      expect(result.output).toContain(
        `run ${RUN}'s audit history could not be compared with the anchors repository`,
      );
    }
    const unread = await anchored([["2027-06-06T04:25:00Z", NEWEST]], truncation);
    const listed = await unread.run(`LIST_FAILS=1\n${CALL}`);
    expect(listed.code).not.toBe(0);
    expect(listed.output).toContain("the anchors repository could not be read");
    const missing = await anchored([["2027-06-06T04:25:00Z", NEWEST]], truncation);
    const dumped = await missing.run(`QUIESCED_COPY=${QUIESCED}\n${CALL}`);
    expect(dumped.code).not.toBe(0);
    expect(dumped.output).toContain(
      `copy ${QUIESCED.slice(0, 12)} could not be read from the anchors repository`,
    );
  });
});
