import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, removeScratch, repositoryRoot } from "./backup-test-support.js";

/**
 * `ekklesia-install fence` (ADR 0102 §15; slice S12-3): the old host's side of a migration or a
 * recovery. Each step stands in for itself and logs that it ran, so the order is what is tested:
 * the record first, then the tunnel, the timers, every container and the share, then the record
 * completed. Docker's containers are a file: `running` lists the running ones, by project.
 */

afterAll(removeScratch);

const SOURCE = path.join(repositoryRoot, "deploy", "ekklesia-install");

/** The steps fence calls, each logging its name (and what the record says when it runs). */
const STEPS = [
  'calls() { printf "%s\\n" "$*" >>"$WORK/calls"; }',
  "add_ingress_overlay() { :; }; add_backup_overlay() { :; }; add_isolation_overlay() { :; }",
  "refuse_foreign_resources() { :; }",
  "take_anchors_lock() { calls anchors-lock; }; release_anchors_lock() { calls anchors-unlock; }",
  'close_tunnel() { calls "tunnel $(recorded_fence state)"; }',
  'remove_maintenance_units() { calls "timers $(recorded_fence state)"; }',
  'remove_backup_mount() { calls "share $1 $(recorded_fence state)"; }',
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
].join("\n");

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
