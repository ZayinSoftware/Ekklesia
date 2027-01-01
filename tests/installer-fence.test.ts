import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * `ekklesia-install fence` (ADR 0102 §15; slice S12-3): the old host's side of a migration or a
 * recovery. Each step stands in for itself and logs that it ran, so the order is what is tested:
 * the record first, then the tunnel, the timers, every container and the share, then the record
 * completed. Docker's containers are a file: `running` lists the running ones, by project.
 */

afterAll(removeScratch);

const SOURCE = path.join(repositoryRoot, "deploy", "ekklesia-install");

/** The steps fence calls, each logging its name (and what the record says when it runs). */
const STAND_INS = [
  'calls() { printf "%s\\n" "$*" >>"$WORK/calls"; }',
  "add_ingress_overlay() { :; }; add_backup_overlay() { :; }; add_isolation_overlay() { :; }",
  "refuse_foreign_resources() { :; }",
  "take_anchors_lock() { calls anchors-lock; }; release_anchors_lock() { calls anchors-unlock; }",
  'close_tunnel() { calls "tunnel $(recorded_fence state)"; }',
  'compose() { calls "compose $*"; }',
  'recorded_network() { [[ "$1" != proxy ]] || cat "$WORK/proxy" 2>/dev/null || true; }',
  // Docker's containers: `running` holds `<project> <id>` lines; stop removes a line, unless `stuck`.
  "docker() {",
  '  case "$1" in',
  '  ps) local a p=""; for a; do [[ "$a" != label=* ]] || p="${a#label=com.docker.compose.project=}"; done',
  '      sed -n "s/^${p} //p" "$WORK/running" 2>/dev/null || true ;;',
  '  stop) calls "stop $4"; [[ "$4" == stuck ]] || sed -i "/ $4$/d" "$WORK/running" ;;',
  "  *) return 1 ;;",
  "  esac",
  "}",
];
const TIMERS = [
  'remove_maintenance_units() { calls "timers $(recorded_fence state)"; }',
  'remove_module_units() { calls "module units $(recorded_fence state)"; }',
].join("\n");
const SHARE = 'remove_backup_mount() { calls "share $1 $(recorded_fence state)"; }';
const STEPS = [...STAND_INS, TIMERS, SHARE].join("\n");

/**
 * systemd, for the fence's own removal of the timers and the share's unit: unit files in
 * $WORK/systemd, loaded while there or until the next reload ($WORK/loaded), a timer running while
 * $WORK/active-<unit> is there, and a fault for each way systemd can fail it ($WORK/fault-<name>).
 */
const SYSTEMCTL = [
  "#!/usr/bin/env bash",
  'printf "%s\\n" "$*" >>"$WORK/systemctl-calls"',
  "for unit; do :; done",
  'fault() { [[ -e "$WORK/fault-$1" ]]; }',
  'loaded() { [[ -f "$WORK/systemd/$1" ]] || grep -qxF -- "$1" "$WORK/loaded" 2>/dev/null; }',
  'case "$1" in',
  'daemon-reload) ! fault reload || exit 1; fault stays-loaded || ls "$WORK/systemd" >"$WORK/loaded" ;;',
  'disable) ! fault disable || exit 1; fault keeps-running || rm -f "$WORK/active-$unit" ;;',
  "show)",
  "  ! fault show || exit 1",
  '  case "$2" in',
  '  --property=FragmentPath) if loaded "$unit"; then echo "$WORK/systemd/$unit"; else echo; fi ;;',
  '  --property=LoadState) if loaded "$unit"; then echo loaded; else echo not-found; fi ;;',
  '  --property=ActiveState) if [[ -e "$WORK/active-$unit" ]]; then echo active; else echo inactive; fi ;;',
  "  *) echo ;;",
  "  esac",
  "  ;;",
  "*) exit 1 ;;",
  "esac",
  "",
].join("\n");
const SYSTEMD = 'systemd_directory="$WORK/systemd"';
const ANCHORS = `ekklesia-main-${INSTALLATION.slice(0, 8)}-anchors`;
const NIGHTLY = `ekklesia-main-${INSTALLATION.slice(0, 8)}-maintenance`;
const MODULES = `ekklesia-main-${INSTALLATION.slice(0, 8)}-modules`;

/** A fenceable instance whose three timers run, and the path units of the modules (ADR 0143) and of "Back up
 * now" (ADR 0167 §13), written and claimed by it, and whose share is unmounted. */
async function timed(): Promise<Installation> {
  const installation = await fenceable();
  await writeFile(path.join(installation.work, "bin", "systemctl"), SYSTEMCTL);
  await chmod(path.join(installation.work, "bin", "systemctl"), 0o755);
  const setup = await installation.run(
    [
      SYSTEMD,
      'mkdir -p "$systemd_directory"',
      'for base in "$(anchors_unit_base)" "$(maintenance_unit_base)"; do',
      '  for suffix in service timer; do backup_unit_header >"$systemd_directory/$base.$suffix"; echo >>"$systemd_directory/$base.$suffix"; done',
      '  : >"$WORK/active-$base.timer"',
      "done",
      'backup_unit_header >"$systemd_directory/$base.path"; echo >>"$systemd_directory/$base.path"; : >"$WORK/active-$base.path"',
      'for suffix in service path timer; do backup_unit_header >"$systemd_directory/$(module_unit_base).$suffix"; echo >>"$systemd_directory/$(module_unit_base).$suffix"; done',
      ': >"$WORK/active-$(module_unit_base).timer"; : >"$WORK/active-$(module_unit_base).path"',
      'mkdir -p "$(module_units_directory)"; module_unit_base >"$(module_units_claim_file)"',
      'anchors_unit_base >"$(anchors_claim_file)"; maintenance_unit_base >"$(maintenance_claim_file)"',
      'ls "$systemd_directory" >"$WORK/loaded"; : >"$WORK/mountinfo"',
    ].join("\n"),
  );
  expect(setup.code, setup.output).toBe(0);
  return installation;
}

/** What is left of the units: their files, their claims and what systemd has loaded. */
async function timers(installation: Installation): Promise<string[]> {
  const left: string[] = [];
  for (const base of [ANCHORS, NIGHTLY, MODULES]) {
    for (const suffix of ["service", "timer", "path"]) {
      if (await installation.exists(`systemd/${base}.${suffix}`))
        left.push(`file ${base}.${suffix}`);
    }
  }
  for (const claim of ["anchors-units", "maintenance-units"]) {
    if (await installation.exists(`etc/backup/${claim}`)) left.push(`claim ${claim}`);
  }
  // What the modules' service ran goes with its claim.
  if (await installation.exists("etc/module-requests")) left.push("claim modules");
  for (const unit of await installation.lines("loaded")) left.push(`loaded ${unit}`);
  return left;
}

async function fenceable(): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  await installation.run(
    'printf "ekklesia-main c0ffee01\\nekklesia-main c0ffee02\\nekklesia-main_backup c0ffee03\\nother c0ffee04\\n" >"$WORK/running"',
  );
  return installation;
}

describe("fence: the old host stops for good", () => {
  it("records first, then closes the tunnel, removes the timers, stops every container and unmounts the share", async () => {
    const installation = await fenceable();
    await installation.run('echo tunnel >"$WORK/proxy"');
    const result = await installation.run(`${STEPS}\nconfirm_name=main\ncommand_fence`);
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      "anchors-lock",
      "tunnel fencing",
      "timers fencing",
      "module units fencing",
      "compose stop --timeout 60",
      "stop c0ffee01",
      "stop c0ffee02",
      "stop c0ffee03",
      "share state\\x2droot-.backup-main.mount fencing",
      "anchors-unlock",
    ]);
    // Another project's container is never stopped.
    expect(await installation.lines("running")).toEqual(["other c0ffee04"]);
    expect(await installation.read("state/fenced")).toMatch(
      /^state=fenced\nat=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\ncompleted=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/u,
    );
    expect(await installation.mode("state/fenced")).toBe("600");
    expect(result.output).toContain(
      "Fenced: nothing of instance main runs, ticks or holds the backup share on this host.",
    );
    expect(result.output).toContain("change the share account's password");
    expect(result.output).toContain("The tunnel's token stays stored on this host, unused.");
  });

  it("goes on only when the instance's name is typed, and changes nothing otherwise", async () => {
    const installation = await fenceable();
    for (const script of ["confirm_name=other\ncommand_fence", "command_fence"]) {
      const result = await installation.run(`${STEPS}\n${script}`);
      expect(result.code).not.toBe(0);
      expect(result.output).toMatch(/does not match|needs the instance's name typed/u);
      expect(await installation.exists("state/fenced")).toBe(false);
      expect(await installation.exists("calls")).toBe(false);
    }
    const confirmed = await installation.run(`${STEPS}\nconfirm_name=main\ncommand_fence`);
    expect(confirmed.code, confirmed.output).toBe(0);
    expect(await installation.read("state/fenced")).toContain("state=fenced\n");
  });

  it("skips the tunnel without one, and the share without one", async () => {
    const installation = await Installation.create();
    const result = await installation.run(`${STEPS}\nconfirm_name=main\ncommand_fence`);
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      "anchors-lock",
      "timers fencing",
      "module units fencing",
      "compose stop --timeout 60",
      "anchors-unlock",
    ]);
    expect(result.output).not.toContain("tunnel");
  });

  it("stays recorded as fencing when a container won't stop, and a second run finishes it without asking again", async () => {
    const installation = await fenceable();
    await installation.run('echo "ekklesia-main stuck" >>"$WORK/running"');
    const first = await installation.run(`${STEPS}\nconfirm_name=main\ncommand_fence`);
    expect(first.code).not.toBe(0);
    expect(first.output).toContain("still runs a container. The fence is recorded");
    expect(await installation.read("state/fenced")).toMatch(/^state=fencing\nat=/u);
    const at = (await installation.read("state/fenced"))?.split("\n")[1];
    await installation.run('sed -i "/stuck/d" "$WORK/running"; rm -f "$WORK/calls"');
    // No name this time: the operator confirmed it once, and the fence is already recorded.
    const second = await installation.run(`${STEPS}\ncommand_fence`);
    expect(second.code, second.output).toBe(0);
    expect(second.output).toContain("was interrupted. Finishing it:");
    expect(await installation.read("state/fenced")).toContain(`state=fenced\n${at}\ncompleted=`);
    const again = await installation.run(`${STEPS}\ncommand_fence`);
    expect(again.code, again.output).toBe(0);
    expect(again.output).toContain("Fencing it again, to confirm nothing of it runs:");
  });

  it("stops where an interruption leaves it, and every later step still runs on the next fence", async () => {
    for (const point of ["recorded", "tunnel", "timers", "services", "share"]) {
      const installation = await fenceable();
      const result = await installation.run(
        `${STEPS}\nconfirm_name=main\nEKKLESIA_INSTALL_FAULT=fence:${point} command_fence`,
      );
      expect(result.code).not.toBe(0);
      expect(await installation.read("state/fenced")).toMatch(/^state=fencing\n/u);
      const finished = await installation.run(`${STEPS}\ncommand_fence`);
      expect(finished.code, finished.output).toBe(0);
      expect(await installation.read("state/fenced")).toMatch(/^state=fenced\n/u);
      expect(await installation.lines("running")).toEqual(["other c0ffee04"]);
    }
  });
});

describe("fence: what it reports gone, systemd and the kernel answer is gone (review of #172)", () => {
  const REAL = [...STAND_INS, SYSTEMD].join("\n");

  it("stops each timer, removes its files, and lets go of its claim only once systemd no longer has it", async () => {
    const installation = await timed();
    const result = await installation.run(`${REAL}\nconfirm_name=main\ncommand_fence`);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "The nightly maintenance's, the anchors' and the modules' timers are stopped and removed; systemd no longer has them.",
    );
    expect(await timers(installation)).toEqual([]);
    const calls = (await installation.lines("systemctl-calls")).filter(
      (call) => !call.startsWith("show"),
    );
    expect(calls).toEqual([
      `disable --now --quiet ${ANCHORS}.timer`,
      "daemon-reload",
      `disable --now --quiet ${NIGHTLY}.timer`,
      `disable --now --quiet ${NIGHTLY}.path`,
      "daemon-reload",
      `disable --quiet ${MODULES}.service`,
      `disable --now --quiet ${MODULES}.timer`,
      `disable --now --quiet ${MODULES}.path`,
      "daemon-reload",
    ]);
    expect(await installation.read("state/fenced")).toMatch(/^state=fenced\n/u);
  });

  it("stays fencing, with the timer's claim kept, when the timer won't stop or systemd won't answer for it, and a second run finishes it", async () => {
    const cases: Array<[string, string, boolean]> = [
      // A failed stop: the timer, its files and its claim stay as they were.
      ["disable", `${ANCHORS}.timer could not be stopped and disabled`, true],
      // Stopped, says systemctl, but systemd still runs it.
      ["keeps-running", `systemd does not answer that ${ANCHORS}.timer is stopped`, true],
      // systemd gives no answer at all: unknown is never stopped.
      ["show", `systemd does not answer that ${ANCHORS}.timer is stopped`, true],
      // The files are gone, but systemd still has the timer until it reloads.
      [
        "reload",
        `systemd could not reload its units once ${ANCHORS}.timer and .service were removed`,
        false,
      ],
      // Reloaded, yet systemd still has the timer: the claim stays until it is gone.
      ["stays-loaded", `systemd does not answer that ${ANCHORS}.timer is gone`, false],
    ];
    for (const [fault, message, filesStay] of cases) {
      const installation = await timed();
      await installation.run(`: >"$WORK/fault-${fault}"`);
      const first = await installation.run(`${REAL}\nconfirm_name=main\ncommand_fence`);
      expect(first.code, fault).not.toBe(0);
      expect(first.output, fault).toContain(message);
      expect(first.output, fault).not.toContain("timers are stopped and removed");
      expect(await installation.read("state/fenced"), fault).toMatch(/^state=fencing\n/u);
      const left = await timers(installation);
      expect(left, fault).toContain("claim anchors-units");
      expect(left, fault).toContain(`loaded ${ANCHORS}.timer`);
      expect(left.includes(`file ${ANCHORS}.timer`), fault).toBe(filesStay);
      // Nothing after the timers ran: the services and the share wait for the next run.
      expect(await installation.lines("calls"), fault).toEqual(["anchors-lock"]);
      await installation.run(`rm -f "$WORK/fault-${fault}" "$WORK/calls"`);
      const second = await installation.run(`${REAL}\ncommand_fence`);
      expect(second.code, `${fault}: ${second.output}`).toBe(0);
      expect(second.output, fault).toContain("was interrupted. Finishing it:");
      expect(await timers(installation), fault).toEqual([]);
      expect(await installation.read("state/fenced"), fault).toMatch(/^state=fenced\n/u);
    }
  });

  it("stays fencing while the kernel's mount table can't be read, or shows the share still mounted", async () => {
    const installation = await fenceable();
    const steps = [...STAND_INS, TIMERS, SYSTEMD].join("\n");
    const unreadable = await installation.run(
      `${steps}\nconfirm_name=main\nmountinfo_file="$WORK/no-mount-table"\ncommand_fence`,
    );
    expect(unreadable.code).not.toBe(0);
    expect(unreadable.output).toContain(
      `the kernel's mount table could not be read, so whether something is still mounted at ${installation.work}/state-root/.backup/main is not known; nothing more was removed.`,
    );
    expect(unreadable.output).not.toContain("The backup share is unmounted");
    expect(await installation.read("state/fenced")).toMatch(/^state=fencing\n/u);
    // Readable, and the share is still there (the harness's table mounts it).
    const mounted = await installation.run(`${steps}\ncommand_fence`);
    expect(mounted.code).not.toBe(0);
    expect(mounted.output).toContain(
      `something is still mounted at ${installation.work}/state-root/.backup/main; nothing more was removed.`,
    );
    expect(await installation.read("state/fenced")).toMatch(/^state=fencing\n/u);
    await installation.run(': >"$WORK/mountinfo"');
    const finished = await installation.run(`${steps}\ncommand_fence`);
    expect(finished.code, finished.output).toBe(0);
    expect(finished.output).toContain("The backup share is unmounted, and its unit removed.");
    expect(await installation.read("state/fenced")).toMatch(/^state=fenced\n/u);
  });
});

describe("a fenced instance", () => {
  it("is refused by every command that would start, change or back it up", async () => {
    const installation = await Installation.create();
    const unfenced = await installation.run("refuse_fenced_instance && echo GOES-ON");
    expect(unfenced.output).toContain("GOES-ON");
    for (const state of ["fencing", "fenced"]) {
      await installation.run(
        `printf 'state=${state}\\nat=2026-12-08T05:00:00Z\\n' >"$WORK/state/fenced"`,
      );
      const result = await installation.run("refuse_fenced_instance && echo GOES-ON");
      expect(result.code).not.toBe(0);
      expect(result.output).toContain(
        "instance main is fenced (since 2026-12-08T05:00:00Z): another host is, or is becoming, the live installation",
      );
      expect(result.output).not.toContain("GOES-ON");
    }
  });

  it("is refused by install, configure, backup, maintenance, tunnel-provision, ca-rotate and proxy-client, with the lock held, before they act", async () => {
    const source = await readFile(SOURCE, "utf8");
    const body = (name: string) => {
      const start = source.indexOf(`\n${name}() {`);
      expect(start, name).toBeGreaterThan(0);
      return source.slice(start, source.indexOf("\n}\n", start));
    };
    const checks: Array<[string, string]> = [
      ["command_install", "take_lock"],
      ["command_configure", "take_lock"],
      ["command_backup", "take_lock"],
      ["maintenance_due", 'flock -n "$lock_fd"'],
      ["command_maintenance_prune", "take_lock"],
      ["command_maintenance_anchors", 'flock -n "$anchors_lock_fd"'],
      ["command_tunnel_provision", "tunnel_command_setup"],
      // Commands main gained after fence was written: each restarts services, or the listener for
      // proxies on other machines, that the fence stopped.
      ["command_ca_rotate", "take_lock"],
      ["command_maintenance_certificates", "take_lock"],
      ["remote_command_setup", "take_lock"],
    ];
    for (const [name, lock] of checks) {
      const text = body(name);
      const refusal = text.indexOf("refuse_fenced_instance");
      expect(refusal, name).toBeGreaterThan(text.indexOf(lock));
      // Before the first thing the command does with the instance.
      for (const act of [
        "resume_interrupted",
        "backup_configured",
        "preflight",
        "with_credential_file",
        "resume_certificate_replacements",
        'maintenance_certificates "$maintenance_reissue"',
        "remote_cleanup",
      ]) {
        const acted = text.indexOf(act);
        if (acted > 0) {
          expect(refusal, `${name} before ${act}`).toBeLessThan(acted);
        }
      }
    }
    // proxy-client list only reads: it is the one proxy-client action a fenced instance still answers.
    expect(body("remote_command_setup")).toContain(
      '[[ "$proxy_client_action" == list ]] || refuse_fenced_instance',
    );
    // Discard, status, restore and confirm are not refused: discard keeps ADR 0102 §5's own rules.
    for (const name of [
      "command_discard",
      "command_status",
      "command_restore",
      "command_confirm",
    ]) {
      expect(body(name), name).not.toContain("refuse_fenced_instance");
    }
  });

  it("shows in status as fenced, or as a fence to finish", async () => {
    const source = await readFile(SOURCE, "utf8");
    const status = source.slice(source.indexOf("\ncommand_status() {"));
    expect(status).toContain('fenced) say "Fenced:        since $(recorded_fence at)');
    expect(status).toContain('fencing) say "Fenced:        INTERRUPTED at $(recorded_fence at)');
  });

  it("takes fence as a command, with --confirm, and lists it in the usage", async () => {
    const installation = await Installation.create();
    const usage = await installation.run("main fence --bogus");
    expect(usage.code).toBe(64);
    expect(usage.output).toContain(
      "ekklesia-install fence   [--answers FILE] [--instance NAME] [--confirm NAME]",
    );
    const source = await readFile(SOURCE, "utf8");
    expect(source).toContain("  fence) command_fence ;;");
    expect(source).not.toMatch(/upgrade \| rollback \| fence/u);
  });
});
