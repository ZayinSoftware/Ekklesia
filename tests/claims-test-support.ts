import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { INSTALLATION, Installation, removeScratch } from "./backup-test-support.js";

/**
 * Two servers of one installation, and the one backup share both write their claims on: here a
 * directory that each has at its mount point (ADR 0136 §1).
 */

const shares: string[] = [];

export async function removeServers(): Promise<void> {
  await removeScratch();
  await Promise.all(shares.map((share) => rm(share, { recursive: true, force: true })));
}

export const CLAIMS = `ekklesia-claims/${INSTALLATION}`;
export const BOOT = "5d0f1c6e-0000-4000-8000-000000000001";

/** Two servers, each with its own machine and state, and one share. */
export async function servers(): Promise<{ old: Server; new: Server; share: string }> {
  const share = await mkdtemp(path.join(tmpdir(), "ekklesia-share-"));
  shares.push(share);
  return { old: await Server.on(share, "old"), new: await Server.on(share, "new"), share };
}

export class Server {
  private constructor(
    readonly installation: Installation,
    readonly name: string,
    readonly share: string,
  ) {}

  static async on(share: string, name: string): Promise<Server> {
    const installation = await Installation.create();
    await installation.recordDestination();
    const point = path.join(installation.work, "state-root", ".backup", "main");
    await rm(point, { recursive: true });
    await symlink(share, point);
    await writeFile(path.join(installation.work, "boot-id"), `${BOOT}\n`);
    await writeFile(path.join(installation.work, "uptime"), "20.00 10.00\n");
    return new Server(installation, name, share);
  }

  run(script: string, answers?: Record<string, string>) {
    return this.installation.run(
      [
        `host_identity() { printf 'sha256:%s' ${this.name}; }; uname() { echo ${this.name}-server; }`,
        'boot_id_file="$WORK/boot-id"; uptime_file="$WORK/uptime"',
        "without_lock() { :; }",
        script,
      ].join("\n"),
      answers === undefined ? {} : { answers },
    );
  }

  /** The first claim, or the next one, whatever there is. */
  async claim(state = "in-charge", reason = "backups", at?: string): Promise<void> {
    const result = await this.run(
      `${at ? `now_moment() { echo ${at}; }; ` : ""}claims_root="$(backup_mount_point)"; claims_read; claims_make ${state} ${reason} && claims_alive`,
    );
    expect(result.code, result.output).toBe(0);
  }

  /** The other server's key, as a restore brings it. */
  async keyFrom(other: Server): Promise<void> {
    await writeFile(
      path.join(this.installation.work, "etc", "claims.key"),
      (await other.installation.read("etc/claims.key")) ?? "",
    );
  }

  async state(key: string): Promise<string | undefined> {
    return new RegExp(`^${key}=(.*)$`, "mu").exec(
      (await this.installation.read("state/claims")) ?? "",
    )?.[1];
  }

  async id(): Promise<string> {
    return (await this.run("claims_server")).output.trim();
  }
}

export async function claimFiles(share: string): Promise<string[]> {
  return (await readdir(path.join(share, CLAIMS)).catch(() => [])).filter((name) =>
    name.endsWith(".claim"),
  );
}

/** What became of each number that has an outcome: a file, it counts; a directory, it was given up. */
export async function outcomes(share: string): Promise<string[]> {
  const names = await readdir(path.join(share, CLAIMS), { withFileTypes: true });
  return names
    .filter((entry) => entry.name.endsWith(".outcome"))
    .sort((one, two) => one.name.localeCompare(two.name))
    .map((entry) => `${Number.parseInt(entry.name, 10)} ${entry.isFile() ? "counts" : "given up"}`);
}

export function field(content: string, key: string): string | undefined {
  return new RegExp(`^${key}=(.*)$`, "mu").exec(content)?.[1];
}

/** An old server in charge, and a new one with its key. */
export async function moved(): Promise<{ old: Server; new: Server; share: string }> {
  const both = await servers();
  const first = await both.old.run("claims_first");
  expect(first.code, first.output).toBe(0);
  await both.new.keyFrom(both.old);
  return both;
}

/** The tick, with what it stops standing in for itself: each logs its name. */
export const STOPS = [
  'calls() { printf "%s\\n" "$*" >>"$WORK/calls"; }',
  "add_ingress_overlay() { :; }; add_backup_overlay() { :; }; refuse_foreign_resources() { :; }",
  'fence_stop_project() { calls "stop $1 $(recorded_fence state)"; }',
  "take_anchors_lock() { calls anchors-lock; }; close_tunnel() { calls tunnel; }",
  'recorded_network() { [[ "$1" != proxy ]] || cat "$WORK/proxy" 2>/dev/null || true; }',
  'remove_backup_mount() { calls "unmount $(recorded_fence state)"; }',
  'remove_module_units() { calls "module units $(recorded_fence state)"; }',
  'remove_maintenance_units() { calls "timers $(recorded_fence state)"; }',
  'lock_file="$WORK/instance.lock"; state_present() { :; }',
].join("\n");
