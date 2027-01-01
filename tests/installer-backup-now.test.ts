import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { INSTALLATION, Installation, removeScratch } from "./backup-test-support.js";

/**
 * "Back up now", the server's side (ADR 0167 §13), with systemd, Docker and restic stubbed. The API's side,
 * which reads what is told here, is in core/tests/backup-requests.test.ts and backup-recent-check.test.ts:
 *
 * - whoever asks, however often, and whatever else goes on: one backup at a time, and never two for one;
 * - what was asked is told until it has begun, and gone from `asked` before anything can refuse;
 * - a refusal says why in a word, and is gone once nothing refuses;
 * - the night's own backup still comes;
 * - a run says that it is under way, and one that was stopped has failed.
 *
 * The real path unit, on real systemd, is in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const BASE = `ekklesia-main-${INSTALLATION.slice(0, 8)}-maintenance`;
const HEX = (character: string) => character.repeat(64);
const REQUESTS = "state/backup-requests";

/** The parts of a real run (backup_now), and of a tick around it, that need containers. */
const STUBS = [
  'systemd_directory="$WORK/systemd"',
  'runner_owner_uid="$(id -u)"',
  'source_revision="$(git -c safe.directory="$checkout" -C "$checkout" rev-parse HEAD)"',
  'lock_file="$WORK/.main.lock"',
  'backup_ready() { [[ -z "${UNREADY-}" ]] || die "not now"; }',
  "backup_run() {",
  '  printf "backup\\n" >>"$WORK/runs"',
  "  # What the Dashboard is told in the middle of it.",
  '  cp "$state_directory/report/installation-report.json" "$WORK/during"',
  '  ls -A "$(backup_told_directory)" >"$WORK/told-during"',
  '  eval "${DURING-}"',
  '  [[ -z "${FAILS-}" ]] || die "the share is away"',
  `  printf '%s %s %s\\n' ${HEX("a")} ${HEX("b")} ${HEX("c")} >"$4"`,
  "}",
  'backup_recovery_enrolled() { [[ -z "${PENDING-}" ]]; }',
  "maintenance_certificates() { certificate_problems=0; }",
  "maintenance_public_certificates_hourly() { :; }",
  'maintenance_check() { eval "${AFTER-}"; }',
].join("\n");
/** A tick is a process of its own: it finds out by itself which installation is here. */
const DUE = `install_id=""; installation_id() { printf ${INSTALLATION}; }; maintenance_due`;
const TICK = `${STUBS}\n${DUE}`;

/** Backups set up, in the middle of a day: nothing is due by itself. */
async function ready(): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  await mkdir(path.join(installation.work, "systemd"));
  const systemctl = path.join(installation.work, "bin", "systemctl");
  await writeFile(systemctl, '#!/bin/sh\necho "$*" >>"$WORK/systemctl-calls"\n');
  await chmod(systemctl, 0o755);
  await writeFile(path.join(installation.work, "etc", "backup", "repositories"), "data=x\n");
  const result = await installation.run(
    [
      STUBS,
      "resolve_backup_schedule",
      'write_if_changed "$(backup_schedule_file)" 600 root:root "$(backup_schedule_content)"',
      'maintenance_record backup-slot "$(backup_slot "$(date +%s)" "${answers[BACKUP_TIME]}")"',
      'maintenance_record certificates-day "$(backup_slot "$(date +%s)" "${answers[BACKUP_TIME]}")"',
      "ensure_backup_request_directories",
      'echo ready >"$(backup_told_directory)/ready"',
    ].join("\n"),
  );
  expect(result.code, result.output).toBe(0);
  return installation;
}

/** The API's side of it: an empty file is a request, and what became of it is told. */
function requests(installation: Installation) {
  const at = (...names: string[]) => path.join(installation.work, REQUESTS, ...names);
  const told = async (name: string) =>
    readFile(at("told", name), "utf8").catch((): undefined => undefined);
  return {
    ask: () => writeFile(at("asked", randomBytes(16).toString("hex")), "", { mode: 0o600 }),
    listens: async () => (await told("ready")) !== undefined,
    async state(): Promise<unknown> {
      const waiting = await readdir(at("asked")).catch((): string[] => []);
      if (waiting.length > 0) {
        return "waiting";
      }
      const {
        at: _,
        format,
        reason,
        state,
      } = JSON.parse((await told("request")) ?? '{"format":1}');
      expect(format).toBe(1);
      return state === undefined ? "none" : reason === null ? state : { [state]: reason };
    },
  };
}
const runs = (installation: Installation) => installation.lines("runs");
const asked = (installation: Installation) =>
  readdir(path.join(installation.work, REQUESTS, "asked"));

interface Told {
  readonly firstDueAt?: string;
  readonly last: { readonly result: string } | null;
  readonly lastSuccess: { readonly completedAt: string } | null;
  readonly startedAt?: string;
}
/** What the report says of the runs. */
async function reported(
  installation: Installation,
  file = "state/report/installation-report.json",
): Promise<Told> {
  return JSON.parse((await installation.read(file)) ?? "null").backups.runs;
}

async function tick(installation: Installation, settings = "", code = 0): Promise<string> {
  const result = await installation.run(`${settings}\n${TICK}`);
  expect(result.code, result.output).toBe(code);
  return result.output;
}

describe("a backup that was asked for in the Dashboard", () => {
  it("is made at once, and once, however many asked for it", async () => {
    const installation = await ready();
    const { ask, listens, state } = requests(installation);
    expect(await listens()).toBe(true);
    await tick(installation);
    expect(await runs(installation)).toEqual([]);

    await Promise.all([ask(), ask(), ask()]);
    expect(await state()).toBe("waiting");
    const output = await tick(installation);
    expect(output).toContain("The backup that was asked for in the Dashboard.");
    expect(output).toContain("complete and checked");
    expect(await runs(installation)).toEqual(["backup"]);
    expect(await asked(installation)).toEqual([]);
    expect(await state()).toBe("none");
    expect(await reported(installation)).toMatchObject({ last: { result: "succeeded" } });
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup"]);
  });

  it("is said to be under way before the request for it is gone, and until it has ended", async () => {
    const installation = await ready();
    await requests(installation).ask();
    await tick(installation);
    expect(await reported(installation, "during")).toMatchObject({
      startedAt: expect.stringMatching(/Z$/u),
    });
    expect(await installation.lines("told-during")).toEqual(["ready"]);
    expect(await reported(installation)).not.toHaveProperty("startedAt");
    // In this order: at every moment one of the two says it.
    const order = await installation.run(
      [
        STUBS,
        'write_backup_report() { echo "report $(marker_get "$(maintenance_state_file)" backup-under-way)"; }',
        'rm() { echo "removed ${*: -1}"; command rm "$@"; }',
        "backup_begins 20270603T090000Z-0000000b online 2027-06-03T09:00:00Z",
      ].join("\n"),
    );
    expect(order.output.trim().split("\n")).toEqual([
      "report 20270603T090000Z-0000000b online 2027-06-03T09:00:00Z",
      `removed ${installation.work}/${REQUESTS}/told/request`,
    ]);
  });

  it("is the one that is under way already, and another only after that one has ended", async () => {
    const installation = await ready();
    // Pressed by somebody else in the middle of it.
    const press = '; : >"$(backup_asked_directory)/another"';
    await requests(installation).ask();
    await tick(installation, `DURING='true${press}'`);
    expect(await asked(installation)).toEqual([]);
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup"]);
    // While the check that follows it goes on, a new one is really new.
    await requests(installation).ask();
    await tick(installation, `AFTER='true${press}'`);
    expect(await runs(installation)).toEqual(["backup", "backup"]);
    expect(await requests(installation).state()).toBe("waiting");
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup", "backup", "backup"]);
  });

  it("doesn't replace the night's, however often it is asked for", async () => {
    const installation = await ready();
    const slot = async () =>
      /^backup-slot=.*$/mu.exec((await installation.read("state/maintenance")) ?? "")?.[0];
    const before = await slot();
    for (let round = 0; round < 3; round += 1) {
      await requests(installation).ask();
      await tick(installation);
    }
    expect(await slot()).toBe(before);
    // A night later.
    const file = path.join(installation.work, "state", "maintenance");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace(/^backup-slot=.*$/mu, "backup-slot=2000-01-01"),
    );
    expect(await tick(installation)).toContain("The nightly backup of");
    expect(await runs(installation)).toHaveLength(4);
  });

  it("is also that of a night that is due", async () => {
    const installation = await ready();
    await installation.run("maintenance_record backup-slot 2000-01-01");
    await requests(installation).ask();
    await tick(installation);
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup"]);
  });

  it("counts as asked for whatever is there, and reads and follows none of it", async () => {
    const installation = await ready();
    const outside = path.join(installation.work, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, "kept"), "kept\n");
    const directory = path.join(installation.work, REQUESTS, "asked");
    await mkdir(path.join(directory, "a", "b"), { recursive: true });
    await writeFile(path.join(directory, "a", "b", "c"), "x");
    await symlink(outside, path.join(directory, "link"));
    await writeFile(path.join(directory, "-rf $(touch out) \n."), "x");
    await promisify(execFile)("mkfifo", [path.join(directory, "pipe")]);
    await tick(installation);
    expect(await asked(installation)).toEqual([]);
    expect(await installation.read("outside/kept")).toBe("kept\n");
    expect(await runs(installation)).toEqual(["backup"]);
  });

  it("is offered no longer when a request can't be removed, which would ask for ever", async () => {
    const installation = await ready();
    const { ask, listens, state } = requests(installation);
    await ask();
    const stuck = "drop_backup_requests() { return 1; }";
    const result = await installation.run(`${STUBS}\n${stuck}\n${DUE}`);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("can't ask for one until the installer has run again");
    expect(await runs(installation)).toEqual([]);
    expect(await installation.lines("systemctl-calls")).toEqual([`stop --no-block ${BASE}.path`]);
    expect(await listens()).toBe(false);
    // The ticks after that: no backup every quarter of an hour, and not the same words again. This server may
    // have started again meanwhile, which starts the path unit too.
    const next = await installation.run(`${STUBS}\n${stuck}\n${DUE}`);
    expect(next.output).not.toContain("until the installer has run again");
    expect(await runs(installation)).toEqual([]);
    expect(await installation.lines("systemctl-calls")).toHaveLength(2);
    await rm(path.join(installation.work, REQUESTS, "asked"), { recursive: true });
    expect(await state()).toBe("none");
  });

  it("doesn't start the service for ever on a disk that is full, or that can't be written", async () => {
    const installation = await ready();
    const { ask, state } = requests(installation);
    await ask();
    const full = await tick(installation, 'cat() { (($# > 0)) && command cat "$@"; }');
    expect(full).toContain("this server's disk may be full");
    expect(await asked(installation)).toEqual([]);
    expect(await state()).toBe("none");
    expect(await runs(installation)).toEqual([]);

    await ask();
    const readOnly =
      "drop_backup_requests() { return 1; }; rm() { return 1; }; cat() { return 1; }";
    await installation.run(`${STUBS}\n${readOnly}\n${DUE}`);
    expect(await runs(installation)).toEqual([]);
    expect(await installation.lines("systemctl-calls")).toEqual([`stop --no-block ${BASE}.path`]);
  });
});

describe("a backup that was asked for while something else goes on", () => {
  const held = (what: string, seconds: number) =>
    [
      `lock_file="$WORK/.main.lock"; exec {held}>>"$lock_file"; flock -n "$held"; echo ${JSON.stringify(what)} >"$lock_file"`,
      `sleep() { echo "$1" >>"$WORK/waits"; (($(wc -l <"$WORK/waits") < ${seconds})) || flock -u "$held"; }`,
      `(${TICK})`,
    ].join("\n");

  it("waits for a module change, and starts when it has ended", async () => {
    const installation = await ready();
    await requests(installation).ask();
    const result = await installation.run(held("maintenance modules", 90));
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("waits")).toHaveLength(90);
    expect(await runs(installation)).toEqual(["backup"]);
  });

  it("is still asked for when an operator's command takes longer, and shown as that", async () => {
    const installation = await ready();
    await requests(installation).ask();
    const result = await installation.run(held("install", 3600));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("is busy");
    expect(await runs(installation)).toEqual([]);
    // Out of the way of the path unit, and not forgotten.
    expect(await asked(installation)).toEqual([]);
    expect(await requests(installation).state()).toBe("waiting");
    expect((await installation.run(`${STUBS}\nbackup_runs_status`)).output).toContain(
      "asked for           a backup, in the Dashboard: it starts as soon as this server is free",
    );
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup"]);
    expect(await requests(installation).state()).toBe("none");
  });

  it.each([
    [
      "a module change",
      'module_change_open() { return 0; }; module_change_words() { printf "module x being installed"; }; module_change_next_command() { :; }',
    ],
    [
      "an update",
      'upgrade_under_way() { return 0; }; recorded_upgrade() { [[ "$1" != way ]] || printf trial; }; upgrade_status_words() { :; }',
    ],
  ])("waits for %s that was cut off, which this server finishes by itself", async (_what, cut) => {
    const installation = await ready();
    await requests(installation).ask();
    await tick(installation, cut, 1);
    expect(await requests(installation).state()).toBe("waiting");
    expect(await runs(installation)).toEqual([]);
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup"]);
  });

  it("is refused while an operator has to finish an upgrade or something else, and not once it is", async () => {
    const installation = await ready();
    const { ask, state } = requests(installation);
    for (const unfinished of [
      "upgrade_under_way() { return 0; }; rollback_begun() { return 1; }; rollback_possible() { return 1; }; upgrade_next_command() { :; }",
      'recorded_leaving() { [[ "$1" != state ]] || printf leaving; }',
    ]) {
      await ask();
      await tick(installation, unfinished, 1);
      expect(await state()).toEqual({ refused: "unfinished" });
      expect(await runs(installation)).toEqual([]);
      // Nobody asked: there is nothing to answer, and the words stay until it can go on.
      await tick(installation, unfinished, 1);
      expect(await state()).toEqual({ refused: "unfinished" });
      await tick(installation);
      expect(await state()).toBe("none");
      expect(await runs(installation)).toEqual([]);
    }
  });

  it("is refused where another server is in charge, as the fence or the claims say", async () => {
    const installation = await ready();
    const { ask, state } = requests(installation);
    await writeFile(path.join(installation.work, "state", "fenced"), "state=done\nat=x\n");
    await ask();
    await tick(installation, "", 1);
    expect(await state()).toEqual({ refused: "elsewhere" });
    expect(await runs(installation)).toEqual([]);
    await rm(path.join(installation.work, "state", "fenced"));

    await ask();
    const claimed =
      'UNREADY=1; claims_expected() { return 0; }; recorded_claims() { [[ "$1" != result ]] || printf elsewhere; }';
    await tick(installation, claimed, 1);
    expect(await state()).toEqual({ refused: "elsewhere" });
    // Any other failure is the run's own, which the report tells.
    await ask();
    await tick(installation, "FAILS=1", 1);
    expect(await state()).toBe("none");
    expect(await reported(installation)).toMatchObject({ last: { result: "failed" } });
  });

  it("is refused without a recovery kit, and made once there is one", async () => {
    const installation = await ready();
    const { ask, state } = requests(installation);
    await ask();
    await tick(installation, "PENDING=1");
    expect(await state()).toEqual({ refused: "no-kit" });
    expect(await runs(installation)).toEqual([]);
    await ask();
    expect(await state()).toBe("waiting");
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup"]);
    expect(await state()).toBe("none");
  });
});

describe("a run that is under way", () => {
  const cutOff = `DURING='kill -KILL "$$" "$BASHPID"'`;

  it("has failed when it was stopped, which the next tick finds, and is not tried again by itself", async () => {
    const installation = await ready();
    await requests(installation).ask();
    await tick(installation);
    const good = (await reported(installation)).lastSuccess;
    expect(good).not.toBeNull();
    await requests(installation).ask();
    expect((await installation.run(`${cutOff}\n${TICK}`)).code).not.toBe(0);
    expect(await reported(installation)).toHaveProperty("startedAt");
    expect((await installation.run(`${STUBS}\nbackup_runs_status`)).output).toMatch(
      /under way {11}\d{8}T\d{6}Z-[0-9a-f]{8}, since \d{4}-/u,
    );

    expect(await tick(installation)).toMatch(/backup run \S+ was stopped before it ended/u);
    const stopped = await reported(installation);
    expect(stopped).toMatchObject({ last: { result: "failed" }, lastSuccess: good });
    expect(stopped).not.toHaveProperty("startedAt");
    expect(await installation.read("state/backup-status")).toContain(
      "result=failed\nreason=the run was stopped before it ended: this server went off, or the run was killed\nlast-success=",
    );
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup", "backup"]);
    // Try again.
    await requests(installation).ask();
    await tick(installation);
    expect(await reported(installation)).toMatchObject({ last: { result: "succeeded" } });
  });

  it("keeps its own result when it was stopped after that was written", async () => {
    const installation = await ready();
    await requests(installation).ask();
    const stopped = `eval "original_$(declare -f backup_ends)"; backup_ends() { kill -KILL "$$"; }`;
    expect((await installation.run(`${STUBS}\n${stopped}\n${DUE}`)).code).not.toBe(0);
    expect(await tick(installation)).not.toContain("was stopped before it ended");
    expect(await reported(installation)).toMatchObject({ last: { result: "succeeded" } });
    expect(await reported(installation)).not.toHaveProperty("startedAt");
    expect(await installation.read("state/backup-status")).toContain("result=succeeded");
  });

  it("is told of an operator's own backup too", async () => {
    const installation = await ready();
    const result = await installation.run(`${STUBS}\nbackup_now; exit "$backup_failed"`);
    expect(result.code, result.output).toBe(0);
    expect(await reported(installation, "during")).toHaveProperty("startedAt");
  });
});

describe("the first backup", () => {
  it("is known to be late, since it is recorded when it was due", async () => {
    const installation = await ready();
    expect((await installation.run("first_backup_wanted; write_backup_report")).code).toBe(0);
    expect((await reported(installation)).firstDueAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:]{8}Z$/u);
    // Set up again, it was still due when it was first due.
    const due = async () =>
      /^first-backup-due=.*$/mu.exec((await installation.read("state/maintenance")) ?? "")?.[0];
    await installation.run("maintenance_record first-backup-due 2027-06-01T00:00:00Z");
    await installation.run("first_backup_wanted");
    expect(await due()).toBe("first-backup-due=2027-06-01T00:00:00Z");
    // Asking for it makes the first, and only that.
    await requests(installation).ask();
    await tick(installation);
    await tick(installation);
    expect(await runs(installation)).toEqual(["backup"]);
    const done = await reported(installation);
    expect(done).toMatchObject({ last: { result: "succeeded" } });
    expect(done).not.toHaveProperty("firstDueAt");
  });
});

describe("what starts it", () => {
  it("is the nightly's own service, for as long as something is asked, and never too often to start", async () => {
    const installation = await ready();
    const unit = await installation.run(`${STUBS}\nmaintenance_path_content`);
    expect(unit.output).toContain(
      `[Path]\nDirectoryNotEmpty=${installation.work}/${REQUESTS}/asked\nUnit=${BASE}.service\n`,
    );
    expect(unit.output).toContain("[Install]\nWantedBy=multi-user.target\n");
    const service = await installation.run(`${STUBS}\nmaintenance_service_content`);
    expect(service.output).toMatch(/\[Unit\]\n(?:.+\n)*StartLimitIntervalSec=0\n/u);
  });
});
