import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The installer's backup destination (ADR 0102 §11, ADR 0103; slice S6a), with systemd and the
 * kernel's mount table stubbed: the share is mounted only over SMB 3 with encryption required by the
 * client, read back from the live mount; a share found without it is refused and unmounted, and so is
 * one that can't be written to or has too little room (ADR 0135 §9); the destination, once verified, is never changed by a run; the share account's credential is checked,
 * copied once and never shown; the operator's records of the storage's protections are kept,
 * replaced and revoked only as `confirm backup-storage` says; and discard unmounts the share before
 * anything is removed. Doctor's reading of the section is proved by core/tests/backup-storage-check.test.ts.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const renderer = path.join(repositoryRoot, "deploy", "scripts", "storage-encryption-report.sh");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const SHARE = "//nas.example.org/backups/ekklesia";
const SECRET = "s3cret-Share-Passw0rd";
const SEALED =
  "rw,vers=3.1.1,cache=strict,username=backup,uid=0,forceuid,gid=0,forcegid,addr=192.0.2.10,file_mode=0600,dir_mode=0700,soft,nounix,serverino,mapposix,seal,rsize=4194304,wsize=4194304";

class Installation {
  private constructor(readonly work: string) {}

  static async create(): Promise<Installation> {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-backup-destination-"));
    scratch.push(work);
    const lines = (await readFile(installerFile, "utf8")).trimEnd().split("\n");
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    for (const directory of ["etc", "state/report", "state-root", "systemd", "scripts", "fake"]) {
      await mkdir(path.join(work, directory), { recursive: true });
    }
    await copyFile(renderer, path.join(work, "scripts", "storage-encryption-report.sh"));
    await writeFile(path.join(work, "mountinfo"), "");
    // systemd, stubbed as a program (the installer runs it under `timeout`): what it is asked, and
    // the mount table a mount leaves.
    await mkdir(path.join(work, "bin"));
    await writeFile(
      path.join(work, "bin", "systemctl"),
      [
        "#!/usr/bin/env bash",
        `WORK=${JSON.stringify(work)}`,
        'printf \'%s\\n\' "$*" >>"$WORK/systemctl-calls"',
        'case "$1" in',
        "daemon-reload) ;;",
        'enable) : >"$WORK/enabled" ;;',
        'is-enabled) [[ -e "$WORK/enabled" ]] ;;',
        'restart) : >"$WORK/mountinfo"; [[ ! -e "$WORK/fake/mount-fails" ]] || exit 1; cat "$WORK/fake/mountline" >"$WORK/mountinfo" ;;',
        'stop) [[ -e "$WORK/fake/stuck" ]] || : >"$WORK/mountinfo" ;;',
        // The report as it stood when the unit was stopped.
        'disable) cp "$WORK/state/report/installation-report.json" "$WORK/report-at-disable" 2>/dev/null || true; [[ ! -e "$WORK/fake/disable-fails" ]] || exit 1; rm -f "$WORK/enabled"; [[ -e "$WORK/fake/stuck" ]] || : >"$WORK/mountinfo" ;;',
        // What systemd loads for a unit: the file in its directory, unless the test says another
        // file (an fstab line's generated unit) or drop-ins.
        "show)",
        "  for unit; do :; done",
        '  case "$2" in',
        '  --property=FragmentPath) if [[ -e "$WORK/fake/fragment" ]]; then cat "$WORK/fake/fragment"; elif [[ -f "$WORK/systemd/$unit" ]]; then printf "%s\\n" "$WORK/systemd/$unit"; else echo; fi ;;',
        '  --property=DropInPaths) cat "$WORK/fake/dropins" 2>/dev/null || echo ;;',
        // A file system mounted with no unit of its own gets a name from the kernel's mount table:
        // a mount unit only, never the maintenance timer or its service.
        '  --property=SourcePath) if [[ -e "$WORK/fake/source" ]]; then cat "$WORK/fake/source"; elif [[ "$unit" == *.mount && ! -e "$WORK/systemd/$unit" && -s "$WORK/mountinfo" ]]; then echo /proc/self/mountinfo; else echo; fi ;;',
        // A unit is loaded while its file is there; no timer is ever started here.
        '  --property=LoadState) [[ -f "$WORK/systemd/$unit" ]] && echo loaded || echo not-found ;;',
        "  --property=ActiveState) echo inactive ;;",
        "  *) echo ;;",
        "  esac",
        "  ;;",
        "*) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
    );
    await chmod(path.join(work, "bin", "systemctl"), 0o755);
    // cifs-utils need only be there: the stubbed systemctl does the mounting.
    await writeFile(path.join(work, "bin", "mount.cifs"), "#!/bin/sh\nexit 1\n");
    await chmod(path.join(work, "bin", "mount.cifs"), 0o755);
    // The share's room as `df -Pk` gives it (`fake/room`, "<total> <free>" in KiB; none: 2 TiB free of 4),
    // and Docker: no volume of the installation yet, unless `fake/objects` or `fake/database` says how
    // many KiB it holds (`unreadable`: it can't be measured). With `fake/no-docker` there is no daemon.
    await writeFile(
      path.join(work, "bin", "df"),
      [
        "#!/usr/bin/env bash",
        `WORK=${JSON.stringify(work)}`,
        'read -r total free <<<"$(cat "$WORK/fake/room" 2>/dev/null || echo "4294967296 2147483648")"',
        'printf "Filesystem 1024-blocks Used Available Capacity Mounted on\\n//s/b %s 0 %s 0%% %s\\n" "$total" "$free" "${*: -1}"',
        "",
      ].join("\n"),
    );
    await chmod(path.join(work, "bin", "df"), 0o755);
    await writeFile(
      path.join(work, "bin", "docker"),
      [
        "#!/usr/bin/env bash",
        `WORK=${JSON.stringify(work)}`,
        '[[ ! -e "$WORK/fake/no-docker" ]] || exit 1',
        'case "$1 $2" in',
        '"volume ls") [[ ! -e "$WORK/fake/objects" ]] || echo ekklesia-main_object-storage-data; [[ ! -e "$WORK/fake/database" ]] || echo ekklesia-main_postgres-data ;;',
        '"run --rm")',
        '  case "$*" in',
        '  *source=ekklesia-main_object-storage-data,target=/volume,readonly*" -sk /volume") held=objects ;;',
        '  *source=ekklesia-main_postgres-data,target=/volume,readonly*" -c du -sk /volume/*/docker/base") held=database ;;',
        "  *) exit 1 ;;",
        "  esac",
        '  size="$(cat "$WORK/fake/$held")"; [[ "$size" != unreadable ]] || exit 1',
        '  printf "%s\\t/volume\\n" "$size" ;;',
        "*) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
    );
    await chmod(path.join(work, "bin", "docker"), 0o755);
    await writeFile(
      path.join(work, "state", "installation.json"),
      '{\n  "format": 1,\n  "storageEncryption": null,\n  "backups": null,\n  "steps": []\n}\n',
    );
    const installation = new Installation(work);
    await installation.credentials(`username=backup\npassword=${SECRET}\n`);
    await installation.serve(SHARE, SEALED);
    return installation;
  }

  /** The operator's credentials file, root's (here: this user's) alone. */
  async credentials(content: string, mode = 0o600): Promise<void> {
    const file = path.join(this.work, "share.credentials");
    // Replaced, not written through: a 0400 file refuses its owner's writes (CI runs unprivileged).
    await rm(file, { force: true });
    await writeFile(file, content);
    await chmod(file, mode);
  }

  /** What the stubbed `systemctl restart` mounts: the mount table's line for the mount point. */
  async serve(source: string, options: string, fstype = "cifs"): Promise<void> {
    await writeFile(
      path.join(this.work, "fake", "mountline"),
      `100 25 0:50 / ${this.work}/state-root/.backup/main rw,nosuid,nodev,noexec,relatime - ${fstype} ${source} ${options}`,
    );
  }

  async fake(name: string, value = ""): Promise<void> {
    await writeFile(path.join(this.work, "fake", name), value);
  }

  async unfake(name: string): Promise<void> {
    await rm(path.join(this.work, "fake", name), { force: true });
  }

  async run(script: string, share = SHARE): Promise<{ code: number | null; output: string }> {
    const preamble = [
      `source ${JSON.stringify(path.join(this.work, "installer.sh"))}`,
      `WORK=${JSON.stringify(this.work)}`,
      'etc_root="$WORK"; etc_directory="$WORK/etc"; state_directory="$WORK/state"; state_root="$WORK/state-root"',
      `instance=main; project=ekklesia-main; install_id=${INSTALLATION}`,
      'scripts_directory="$WORK/scripts"; systemd_directory="$WORK/systemd"; mountinfo_file="$WORK/mountinfo"',
      // A descriptor of its own, as the installer's: its docker wrapper closes it, and stdin must stay.
      "exec {operator_input}</dev/null",
      `answers[BACKUP_SHARE]=${JSON.stringify(share)}`,
      share === "later" ? "" : "answers[BACKUP_COMPUTER]=church-server",
      'answers[BACKUP_SHARE_CREDENTIALS]="$WORK/share.credentials"',
      "chown() { :; }",
      'ensure_directory() { mkdir -p -- "$3"; }',
      "require_root() { :; }; take_lock() { :; }; owned_directory() { :; }",
      `installation_id() { printf '%s' "$install_id"; }`,
      'set_installation_id() { install_id="$1"; }',
      'PATH="$WORK/bin:$PATH"',
    ].join("\n");
    try {
      const { stdout, stderr } = await execFileAsync("bash", ["-c", `${preamble}\n${script}`], {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      });
      return { code: 0, output: stdout + stderr };
    } catch (error) {
      const failure = error as { code?: number | null; stdout?: string; stderr?: string };
      return {
        code: failure.code ?? null,
        output: (failure.stdout ?? "") + (failure.stderr ?? ""),
      };
    }
  }

  async read(file: string): Promise<string | undefined> {
    try {
      return await readFile(path.join(this.work, file), "utf8");
    } catch {
      return undefined;
    }
  }

  async exists(file: string): Promise<boolean> {
    return (await stat(path.join(this.work, file)).catch(() => undefined)) !== undefined;
  }

  async report(): Promise<{ backups?: Record<string, unknown>; storageEncryption?: unknown }> {
    return JSON.parse((await this.read("state/report/installation-report.json")) ?? "{}");
  }

  /** Each protection's state, as the report holds it. */
  async protections(): Promise<Record<string, string>> {
    const entries = ((await this.report()).backups?.protections ?? []) as {
      id: string;
      state: string;
    }[];
    return Object.fromEntries(entries.map((entry) => [entry.id, entry.state]));
  }

  async record(): Promise<Record<string, unknown>> {
    return JSON.parse((await this.read("state/installation.json")) ?? "{}");
  }

  /** Mounts `source` at the mount point, as something other than a run of the installer would. */
  async mounted(source: string, options = SEALED): Promise<void> {
    await writeFile(
      path.join(this.work, "mountinfo"),
      `100 25 0:50 / ${this.work}/state-root/.backup/main rw,nosuid,nodev,noexec,relatime - cifs ${source} ${options}`,
    );
  }

  /** The name of the instance's mount unit, and its file. */
  async unit(): Promise<{ name: string; file: string }> {
    const name = (await this.run("backup_mount_unit")).output.trim();
    return { name, file: path.join(this.work, "systemd", name) };
  }

  async calls(): Promise<string[]> {
    return ((await this.read("systemctl-calls")) ?? "").split("\n").filter((line) => line !== "");
  }

  /** What it asked systemd to do, rather than to show. */
  async changes(): Promise<string[]> {
    return (await this.calls()).filter((call) => !call.startsWith("show "));
  }
}

const UNIT = "systemd/$(backup_mount_unit)";
/**
 * `discard` itself, with all it does but the backup mount stubbed: the account fence finds no
 * Account, and each step that closes or removes anything of the installation (the remote listener,
 * the tunnel, the database's container, every other Docker resource, the backup service) only notes
 * itself in `removed`.
 */
const DISCARD = [
  "refuse_foreign_directories() { :; }; refuse_foreign_resources() { :; }; add_ingress_overlay() { :; }",
  "recorded_network() { :; }; list_project_resources() { :; }; compose_up() { :; }",
  'volume_exists() { [[ "$1" == "${project}_postgres-data" ]]; }',
  'start_account_fence() { fence_verdict=accounts=none; fence_pid=$$; }; release_account_fence() { fence_pid=""; }',
  'for step in close_remote close_tunnel discard_remove_postgres discard_remove_resources remove_backup_service; do eval "${step}() { echo ${step} >>"$WORK/removed"; }"; done',
  'mkdir -p "$etc_directory/env"; : >"$etc_directory/compose.env"; : >"$etc_directory/resources.yaml"',
  'image_tag=ekklesia:test; confirm_name=main; lock_file="$WORK/lock"',
  "command_discard",
].join("\n");
const STEP =
  'act_backup_destination && verify_backup_destination && printf "verified %s\\n" "$(inputs_backup_destination)"';
/** The installation came from a takeover restore. */
const TAKEOVER = `printf 'mode=takeover\\n' >"$(restore_record_file)"`;

describe("the backup share's answers and credentials", () => {
  it("accepts later or an SMB share's address, and nothing that could carry an option or a credential", async () => {
    const installation = await Installation.create();
    for (const value of ["later", "//nas.example.org/backups", "//192.0.2.10/b/ekklesia/main"]) {
      expect(
        (await installation.run(`valid_answer BACKUP_SHARE ${JSON.stringify(value)}`)).code,
        value,
      ).toBe(0);
    }
    for (const value of [
      "",
      "nas.example.org/backups",
      "//nas.example.org",
      "//NAS.example.org/backups",
      "//user:pass@nas.example.org/backups",
      "//nas.example.org/backups,vers=1.0",
      "//nas.example.org/back ups",
      "//nas.example.org/backups/../other",
      "smb://nas.example.org/backups",
    ]) {
      const result = await installation.run(`valid_answer BACKUP_SHARE ${JSON.stringify(value)}`);
      expect(result.code, value).toBe(1);
      expect(result.output).toContain("BACKUP_SHARE must be later, or an SMB share");
    }
  });

  it("checks the credentials file and never shows what it holds", async () => {
    const installation = await Installation.create();
    expect((await installation.run('check_share_credentials "$WORK/share.credentials"')).code).toBe(
      0,
    );
    await installation.credentials(
      `username=backup\npassword=${SECRET}\ndomain=WORKGROUP\n`,
      0o400,
    );
    expect((await installation.run('check_share_credentials "$WORK/share.credentials"')).code).toBe(
      0,
    );
    for (const [content, mode, reason] of [
      [`username=backup\npassword=${SECRET}\n`, 0o640, "readable by root alone"],
      [`username=backup\npassword=${SECRET}\n`, 0o644, "readable by root alone"],
      [`username=backup\n${SECRET}\n`, 0o600, "only username=, password= and domain= lines"],
      [`username=backup\npassword=${SECRET}\npassword=${SECRET}\n`, 0o600, "once each"],
      [`password=${SECRET}\n`, 0o600, "once each"],
      [`username=backup\npassword=${SECRET}\nsec=ntlm\n`, 0o600, "only username="],
    ] as const) {
      await installation.credentials(content, mode);
      const result = await installation.run('check_share_credentials "$WORK/share.credentials"');
      expect(result.code, content).not.toBe(0);
      expect(result.output).toContain(reason);
      expect(result.output).not.toContain(SECRET);
    }
    await installation.credentials(`username=backup\npassword=${SECRET}\n`);
    await symlink(
      path.join(installation.work, "share.credentials"),
      path.join(installation.work, "link"),
    );
    const linked = await installation.run('check_share_credentials "$WORK/link"');
    expect(linked.output).toContain("not a link");
  });

  it("writes a mount that requires SMB 3 encryption, waits for the network, and names the credential by path only", async () => {
    const installation = await Installation.create();
    const { output } = await installation.run("backup_unit_content");
    expect(output).toContain(`What=${SHARE}\n`);
    expect(output).toContain(`Where=${installation.work}/state-root/.backup/main\n`);
    expect(output).toContain("Type=cifs\n");
    expect(output).toMatch(
      /^Options=credentials=[^,\n]+\/etc\/backup\/share\.credentials,vers=3,seal,uid=0,gid=0,forceuid,forcegid,file_mode=0600,dir_mode=0700,nosuid,nodev,noexec,_netdev$/mu,
    );
    expect(output).toContain("Wants=network-online.target\nAfter=network-online.target\n");
    expect(output).toContain("[Install]\nWantedBy=remote-fs.target\n");
    expect(output).not.toContain(SECRET);
  });
});

describe("mounting the backup share", () => {
  it("mounts it, reads the encryption back from the live mount, then records the destination and reports it", async () => {
    const installation = await Installation.create();
    const result = await installation.run(STEP);
    expect(result.code, result.output).toBe(0);
    expect(result.output).not.toContain(SECRET);
    expect(await installation.read("etc/backup/share.credentials")).toBe(
      `username=backup\npassword=${SECRET}\n`,
    );
    expect(await installation.read("etc/backup/destination")).toMatch(
      new RegExp(
        `^share=${SHARE}\nmount-point=.*/state-root/\\.backup/main\nunit=.+\\.mount\n$`,
        "u",
      ),
    );
    expect(await installation.calls()).toEqual(
      expect.arrayContaining([
        "daemon-reload",
        expect.stringMatching(/^enable --quiet /u),
        expect.stringMatching(/^restart /u),
      ]),
    );
    const backups = (await installation.report()).backups;
    expect(backups).toMatchObject({
      destination: "share",
      transport: { state: "encrypted" },
    });
    expect(Object.values(await installation.protections())).toEqual(Array(6).fill("unverified"));
    // The record names the share and its unit; the report, which Doctor reads, does not.
    expect(JSON.stringify(backups)).not.toContain("nas.example.org");
    expect((await installation.record()).backups).toMatchObject({
      share: SHARE,
      destination: "share",
    });
    expect(await installation.read("state/report/installation-report.json")).not.toContain(SECRET);
    expect(await installation.read("state/installation.json")).not.toContain(SECRET);
  });

  it("is done and verified again on a re-run, without remounting", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    await rm(path.join(installation.work, "systemctl-calls"));
    // The operator's own file may go once the copy is made; it is never read again.
    await rm(path.join(installation.work, "share.credentials"));
    const again = await installation.run(
      "resolve_backup_answers && verify_backup_destination && echo verified",
    );
    expect(again.code, again.output).toBe(0);
    expect(again.output).toContain("verified");
    expect((await installation.calls()).some((call) => call.startsWith("restart"))).toBe(false);
  });

  it("refuses and unmounts a share mounted without encryption required, and records nothing", async () => {
    for (const [options, fstype] of [
      [SEALED.replace(",seal", ""), "cifs"],
      [SEALED.replace("vers=3.1.1", "vers=2.1"), "cifs"],
      [SEALED, "nfs4"],
    ] as const) {
      const installation = await Installation.create();
      await installation.serve(SHARE, options, fstype);
      const result = await installation.run(STEP);
      expect(result.code, options).not.toBe(0);
      expect(result.output).toContain(
        "the backup share is mounted without SMB 3 encryption required by the client (not encrypted), so it was refused and unmounted.",
      );
      expect(await installation.read("mountinfo")).toBe("");
      expect(await installation.exists("etc/backup/destination")).toBe(false);
      expect((await installation.calls()).at(-1)).toMatch(/^stop /u);
    }
  });

  it("writes a file of its own to a new share, reads it back and removes it, and says how much room there is", async () => {
    const installation = await Installation.create();
    const seen = await installation.run(
      `dd() { command dd "$@" && cp -- "\${1#of=}" "$WORK/seen" && printf '%s' "\${1#of=}" >"$WORK/seen-name"; }\n${STEP}`,
    );
    expect(seen.code, seen.output).toBe(0);
    expect(seen.output).toContain("the backup share can be written to, and has 2048.0 GiB free.");
    expect(await installation.read("seen-name")).toMatch(
      /\/state-root\/\.backup\/main\/\.ekklesia-check-[0-9a-f]{32}$/u,
    );
    expect(await installation.read("seen")).toMatch(/^[0-9a-f]{32}\n$/u);
    expect(await readdir(path.join(installation.work, "state-root/.backup/main"))).toEqual([]);
    // A recorded destination is never written to by a later run's check.
    await rm(path.join(installation.work, "seen"));
    const again = await installation.run(
      `dd() { : >"$WORK/seen"; }\nresolve_backup_answers && act_backup_destination`,
    );
    expect(again.code, again.output).toBe(0);
    expect(await installation.exists("seen")).toBe(false);
  });

  it("refuses and unmounts a share that can't be written to, a takeover's too, and records nothing, so another can be named", async () => {
    // It can't be made, can't be flushed to the share, or isn't read back as it was written.
    for (const broken of [
      "openssl() { printf 'no/such'; }",
      `dd() { echo "dd: failed to open '\${1#of=}': Permission denied" >&2; return 1; }`,
      `dd() { command dd "$@"; echo "dd: fsync failed for '\${1#of=}': Input/output error" >&2; return 1; }`,
      'cat() { [[ "$*" != *ekklesia-check-* ]] || { echo other; return; }; command cat "$@"; }',
    ]) {
      for (const restored of ["", TAKEOVER]) {
        const installation = await Installation.create();
        const result = await installation.run(`${restored}\n${broken}\n${STEP}`);
        expect(result.code, broken).not.toBe(0);
        expect(result.output).toContain(
          "a file could not be written to the backup share and read back, so it was refused and unmounted. Give the share's account permission to change files there",
        );
        expect(await installation.read("mountinfo")).toBe("");
        expect(await installation.exists("etc/backup/destination")).toBe(false);
        expect(await readdir(path.join(installation.work, "state-root/.backup/main"))).toEqual([]);
        const fixed = await installation.run(STEP);
        expect(fixed.code, fixed.output).toBe(0);
      }
    }
  });

  it("refuses a share whose files can't be removed, and names the one it left", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      `rm() { [[ "$*" != *ekklesia-check-* ]] || return 1; command rm "$@"; }\n${STEP}`,
    );
    expect(result.code).not.toBe(0);
    const [left] = await readdir(path.join(installation.work, "state-root/.backup/main"));
    expect(left).toMatch(/^\.ekklesia-check-/u);
    expect(result.output).toContain(
      `the file the installer made on the backup share to check it (${left}) could not be removed again, so it was refused and unmounted.`,
    );
    expect(await installation.exists("etc/backup/destination")).toBe(false);
  });

  it("refuses a share without room for the installation as it is now, with 1 GiB to spare", async () => {
    const installation = await Installation.create();
    const step = `checkout=${JSON.stringify(repositoryRoot)}\nmkdir -p "$state_directory/modules"\n${STEP}`;
    await installation.fake("room", "4294967296 1048575");
    const empty = await installation.run(step);
    expect(empty.code).not.toBe(0);
    expect(empty.output).toContain(
      "the backup share has 1024 MiB free, and this installation's backups need at least 1.0 GiB, so it was refused and unmounted. Free some room there, name another share, or set backups up later.",
    );
    expect(await installation.read("mountinfo")).toBe("");
    expect(await installation.exists("etc/backup/destination")).toBe(false);
    // 20 GiB of objects are already there: 12 GiB is too little, and 22 GiB is enough but said.
    await installation.fake("objects", String(20 * 1048576));
    await installation.fake("room", `4294967296 ${12 * 1048576}`);
    const objects = await installation.run(step);
    expect(objects.code).not.toBe(0);
    expect(objects.output).toMatch(
      /has 12\.0 GiB free, and this installation's backups need at least 21\.0 GiB/u,
    );
    await installation.fake("room", `4294967296 ${22 * 1048576}`);
    const enough = await installation.run(step);
    expect(enough.code, enough.output).toBe(0);
    expect(enough.output).toContain(
      "the backup share can be written to, and has only 22.0 GiB free. Backups grow",
    );
  });

  it("allows for the database in what the backups need", async () => {
    const installation = await Installation.create();
    const step = `checkout=${JSON.stringify(repositoryRoot)}\nmkdir -p "$state_directory/modules"\n${STEP}`;
    // Hardly any files, and 30 GiB of databases.
    await installation.fake("objects", "1024");
    await installation.fake("database", String(30 * 1048576));
    await installation.fake("room", `4294967296 ${20 * 1048576}`);
    const small = await installation.run(step);
    expect(small.code).not.toBe(0);
    expect(small.output).toMatch(
      /has 20\.0 GiB free, and this installation's backups need at least 31\.0 GiB/u,
    );
    expect(await installation.exists("etc/backup/destination")).toBe(false);
    await installation.fake("room", `4294967296 ${50 * 1048576}`);
    const enough = await installation.run(step);
    expect(enough.code, enough.output).toBe(0);
    expect(enough.output).toContain("the backup share can be written to, and has 50.0 GiB free.\n");
  });

  it("says that what the backups need is not known when it can't be measured, and never calls the room enough", async () => {
    const step = `checkout=${JSON.stringify(repositoryRoot)}\nmkdir -p "$state_directory/modules"\n${STEP}`;
    for (const [name, value] of [
      ["database", "unreadable"],
      ["objects", "unreadable"],
      ["no-docker", ""],
    ] as const) {
      const installation = await Installation.create();
      await installation.fake(name, value);
      await installation.fake("room", `4294967296 ${50 * 1048576}`);
      const result = await installation.run(step);
      expect(result.code, result.output).toBe(0);
      expect(result.output, name).toContain(
        "has 50.0 GiB free. How much this installation's backups need could not be measured, so whether they fit is not known.",
      );
      // Less than any backup needs is still too little.
      const little = await Installation.create();
      await little.fake(name, value);
      await little.fake("room", "4294967296 1048575");
      const refused = await little.run(step);
      expect(refused.code, name).not.toBe(0);
      expect(refused.output).toContain("this installation's backups need at least 1.0 GiB");
    }
  });

  it("refuses a share with no room for the check's own file, and goes on in a takeover", async () => {
    // Found while it is written, or only when it is flushed; the share's room, or the account's quota.
    for (const full of [
      `dd() { echo "dd: failed to open '\${1#of=}': No space left on device" >&2; return 1; }`,
      `dd() { command dd "$@"; echo "dd: fsync failed for '\${1#of=}': No space left on device" >&2; return 1; }`,
      `dd() { command dd "$@"; echo "dd: error writing '\${1#of=}': Disk quota exceeded" >&2; return 1; }`,
    ]) {
      const installation = await Installation.create();
      const refused = await installation.run(`${full}\n${STEP}`);
      expect(refused.code, full).not.toBe(0);
      expect(refused.output).toContain(
        "the backup share is full: a file could not be written there, so it was refused and unmounted. Free some room there, name another share, or set backups up later.",
      );
      expect(await installation.read("mountinfo")).toBe("");
      expect(await installation.exists("etc/backup/destination")).toBe(false);
      const takeover = await installation.run(`${TAKEOVER}\n${full}\n${STEP}`);
      expect(takeover.code, takeover.output).toBe(0);
      expect(takeover.output).toContain(
        "the backup share is full: not even a small file fits there. Free some room there now",
      );
      expect(await installation.read("etc/backup/destination")).toContain(`share=${SHARE}\n`);
      expect(await readdir(path.join(installation.work, "state-root/.backup/main"))).toEqual([]);
    }
  });

  it("refuses a full share whose check's file can't be removed again, a takeover's too", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      `${TAKEOVER}\ndd() { command dd "$@"; echo "dd: fsync failed: No space left on device" >&2; return 1; }\n` +
        `rm() { [[ "$*" != *ekklesia-check-* ]] || return 1; command rm "$@"; }\n${STEP}`,
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/\(\.ekklesia-check-[0-9a-f]{32}\) could not be removed again/u);
    expect(await installation.exists("etc/backup/destination")).toBe(false);
  });

  it("never refuses a takeover's share for too little room: it says so, and goes on", async () => {
    const installation = await Installation.create();
    await installation.fake("room", "4294967296 1000");
    const result = await installation.run(`${TAKEOVER}\n${STEP}`);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "The recovery goes on: free some room there soon, or the next backup fails.",
    );
    expect(await installation.read("etc/backup/destination")).toContain(`share=${SHARE}\n`);
  });

  it("takes a share that gives no sizes as one whose room is not known, never as a full one", async () => {
    for (const room of ["0 0", "- -"]) {
      const installation = await Installation.create();
      await installation.fake("room", room);
      const result = await installation.run(STEP);
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("It does not say how much room it has, so that is not known");
    }
  });

  it("refuses another share mounted where this one belongs", async () => {
    const installation = await Installation.create();
    await installation.serve("//other.example.org/backups", SEALED);
    const result = await installation.run(STEP);
    expect(result.code).not.toBe(0);
    expect(await installation.exists("etc/backup/destination")).toBe(false);
  });

  it("says why a mount failed without recording anything, and a corrected answer then succeeds", async () => {
    const installation = await Installation.create();
    await installation.fake("mount-fails");
    const failed = await installation.run(STEP, "//nas.example.org/typo");
    expect(failed.code).not.toBe(0);
    expect(failed.output).toContain("the backup share could not be mounted");
    expect(failed.output).toContain("journalctl -u ");
    expect(await installation.exists("etc/backup/destination")).toBe(false);
    await installation.unfake("mount-fails");
    // Nothing recorded, so the next run may name another share.
    expect((await installation.run("resolve_backup_answers", SHARE)).code).toBe(0);
    const fixed = await installation.run(STEP);
    expect(fixed.code, fixed.output).toBe(0);
    expect(await installation.read("etc/backup/destination")).toContain(`share=${SHARE}\n`);
  });

  it("says a refused share could not be unmounted when it could not, and reports it as it is", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    // The share is found mounted without seal, and stopping it fails.
    const unsealed = SEALED.replace(",seal", "");
    await installation.serve(SHARE, unsealed);
    await installation.mounted(SHARE, unsealed);
    await installation.fake("stuck");
    const result = await installation.run(STEP);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("so it was refused, but it could not be unmounted");
    expect(result.output).not.toContain("refused and unmounted");
    expect((await installation.report()).backups).toMatchObject({
      transport: { state: "not-encrypted" },
    });
    expect((await installation.record()).backups).toMatchObject({
      transport: { state: "not-encrypted" },
    });
  });

  it("reports a share that can no longer be mounted as it is now, never as the encrypted mount it was", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    expect((await installation.report()).backups).toMatchObject({
      transport: { state: "encrypted" },
    });
    // The share is gone from the mount table, and mounting it again fails.
    await writeFile(path.join(installation.work, "mountinfo"), "");
    await installation.fake("mount-fails");
    const result = await installation.run(STEP);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("the backup share could not be mounted");
    expect((await installation.report()).backups).toMatchObject({
      transport: { state: "not-mounted" },
    });
    // A verification alone reports what it read, too.
    await installation.unfake("mount-fails");
    await writeFile(path.join(installation.work, "mountinfo"), "");
    expect((await installation.run("verify_backup_destination")).code).not.toBe(0);
    expect((await installation.report()).backups).toMatchObject({
      transport: { state: "not-mounted" },
    });
  });

  it("voids the report's reading before it changes the mount, so an interrupted change is never reported as encrypted", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    await writeFile(path.join(installation.work, "mountinfo"), "");
    // Interrupted while the mount changes: systemctl restart never returns.
    const interrupted = await installation.run(
      'timeout() { [[ "$2 $3" != "systemctl restart" ]] || exit 9; shift; "$@"; }; act_backup_destination',
    );
    expect(interrupted.code).toBe(9);
    const backups = (await installation.report()).backups;
    expect(backups).toMatchObject({ destination: "share" });
    expect(backups?.transport).toBeUndefined();
  });

  it("never changes a recorded destination, whatever a later run's answers say", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    const changed = await installation.run("resolve_backup_answers", "//other.example.org/backups");
    expect(changed.code).not.toBe(0);
    expect(changed.output).toContain(
      "BACKUP_SHARE differs from the backup destination this installation recorded",
    );
    // Left out of a later answers file, it stays configured.
    const omitted = await installation.run(
      'unset "answers[BACKUP_SHARE]"; resolve_backup_answers && backup_unit_content | sed -n "s/^What=//p"',
    );
    expect(omitted.code, omitted.output).toBe(0);
    expect(omitted.output.trim()).toBe(SHARE);
  });

  it("with later, leaves nothing behind from a share an earlier run began but never verified", async () => {
    const installation = await Installation.create();
    await installation.serve(SHARE, SEALED.replace(",seal", ""));
    expect((await installation.run(STEP)).code).not.toBe(0);
    expect(await installation.exists("etc/backup/share.credentials")).toBe(true);
    const later = await installation.run(STEP, "later");
    expect(later.code, later.output).toBe(0);
    expect(later.output).toContain("verified later");
    expect(await installation.exists("etc/backup/share.credentials")).toBe(false);
    expect((await installation.run(`[[ ! -e "$WORK/${UNIT}" ]]`)).code).toBe(0);
    expect((await installation.report()).backups).toEqual({ destination: "not-configured" });
  });

  it("reports the configured share to storage encryption as not local, never as unconfigured", async () => {
    const installation = await Installation.create();
    await writeFile(
      path.join(installation.work, "state", "storage-encryption.inspection"),
      `inspected 2026-12-06T01:00:00Z\ninstallation ${INSTALLATION}\nhost unstable\n`,
    );
    const detail = 'rendered_value report "$(storage_rendered)"';
    expect((await installation.run(detail)).output).toContain(
      '{"id":"backup-share","result":"cannot-be-confirmed","detail":"not-configured"}',
    );
    expect((await installation.run(STEP)).code).toBe(0);
    expect((await installation.run(detail)).output).toContain(
      '{"id":"backup-share","result":"cannot-be-confirmed","detail":"not-local"}',
    );
  });
});

describe("what this installation did not make", () => {
  it("refuses a unit by its unit's name that it did not write, and leaves it as it is", async () => {
    for (const kind of ["another unit", "its own header without its claim", "a link"] as const) {
      const installation = await Installation.create();
      const { file } = await installation.unit();
      if (kind === "another unit") {
        await writeFile(file, "[Mount]\nWhat=//elsewhere.example.org/other\nWhere=/srv/other\n");
      } else if (kind === "a link") {
        await writeFile(path.join(installation.work, "elsewhere.mount"), "[Mount]\n");
        await symlink(path.join(installation.work, "elsewhere.mount"), file);
      } else {
        await writeFile(file, `${(await installation.run("backup_unit_content")).output}`);
      }
      const before = await readFile(file, "utf8");
      const result = await installation.run(STEP);
      expect(result.code, kind).not.toBe(0);
      expect(result.output).toContain("exists that this installation did not write");
      expect(await readFile(file, "utf8")).toBe(before);
      expect(await installation.changes(), kind).toEqual([]);
      expect(await installation.exists("etc/backup/mount-unit")).toBe(false);
      // Neither later nor a discard's removal stops or removes it.
      expect((await installation.run(STEP, "later")).code).toBe(0);
      const removal = await installation.run('remove_backup_mount "$(backup_mount_unit)"');
      expect(removal.code).not.toBe(0);
      expect(removal.output).toContain(
        "is not a unit this installation wrote; it was left as it is",
      );
      expect(await readFile(file, "utf8")).toBe(before);
      expect(await installation.changes(), kind).toEqual([]);
    }
  });

  it("refuses a unit systemd loads from elsewhere, or adds drop-ins to", async () => {
    const installation = await Installation.create();
    await installation.fake("fragment", "/run/systemd/generator/backup.mount\n");
    const generated = await installation.run(STEP);
    expect(generated.code).not.toBe(0);
    expect(generated.output).toContain("exists that this installation did not write");
    expect((await installation.run(`[[ ! -e "$WORK/${UNIT}" ]]`)).code).toBe(0);
    await installation.unfake("fragment");
    await installation.fake("source", "/etc/fstab\n");
    const listed = await installation.run(STEP);
    expect(listed.code).not.toBe(0);
    expect(listed.output).toContain("exists that this installation did not write");
    await installation.unfake("source");
    await installation.fake("dropins", "/etc/systemd/system/backup.mount.d/override.conf\n");
    const dropins = await installation.run(STEP);
    expect(dropins.code).not.toBe(0);
    expect(dropins.output).toContain("adds drop-ins to it; nothing was mounted");
    expect((await installation.changes()).some((call) => /^(enable|restart)/u.test(call))).toBe(
      false,
    );
    expect(await installation.exists("etc/backup/destination")).toBe(false);
  });

  it("refuses a mount it did not make, and leaves it mounted", async () => {
    const installation = await Installation.create();
    await installation.mounted(SHARE);
    // systemd names it after what it read from the kernel's mount table; that is no unit.
    expect((await installation.run('backup_unit_state "$(backup_mount_unit)"')).output).toBe(
      "absent",
    );
    const before = await installation.read("mountinfo");
    const result = await installation.run(STEP);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("something this installation did not mount is mounted at");
    expect(await installation.read("mountinfo")).toBe(before);
    expect(await installation.changes()).toEqual([]);

    // Once the unit is its own, another file system mounted over the share is still not its own.
    const configured = await Installation.create();
    expect((await configured.run(STEP)).code).toBe(0);
    await rm(path.join(configured.work, "systemctl-calls"));
    await configured.mounted("//elsewhere.example.org/other");
    const replaced = await configured.run(STEP);
    expect(replaced.code).not.toBe(0);
    expect(replaced.output).toContain("something this installation did not mount is mounted at");
    expect(await configured.read("mountinfo")).toContain("//elsewhere.example.org/other");
    expect((await configured.changes()).some((call) => /^(stop|restart|disable)/u.test(call))).toBe(
      false,
    );
  });

  it("refuses a mount point reached through a link, or one that holds files while nothing is mounted", async () => {
    const linked = await Installation.create();
    await mkdir(path.join(linked.work, "elsewhere"));
    await symlink(
      path.join(linked.work, "elsewhere"),
      path.join(linked.work, "state-root", ".backup"),
    );
    const throughLink = await linked.run(STEP);
    expect(throughLink.code).not.toBe(0);
    expect(throughLink.output).toContain("its path goes through a symbolic link");
    expect(await linked.changes()).toEqual([]);

    const local = await Installation.create();
    await mkdir(path.join(local.work, "state-root", ".backup", "main"), { recursive: true });
    await writeFile(path.join(local.work, "state-root", ".backup", "main", "data"), "local\n");
    const holding = await local.run(STEP);
    expect(holding.code).not.toBe(0);
    expect(holding.output).toContain("holds files while nothing is mounted there");
    expect(await local.changes()).toEqual([]);
  });

  it("voids the report's encrypted reading when a configured destination is found not as it made it", async () => {
    for (const kind of [
      "another share mounted there",
      "drop-ins added",
      "its unit replaced",
    ] as const) {
      const installation = await Installation.create();
      expect((await installation.run(STEP)).code, kind).toBe(0);
      expect((await installation.report()).backups?.transport, kind).toMatchObject({
        state: "encrypted",
      });
      await rm(path.join(installation.work, "systemctl-calls"));
      if (kind === "another share mounted there") {
        await installation.mounted("//elsewhere.example.org/other");
      } else if (kind === "drop-ins added") {
        await installation.fake("dropins", "/etc/systemd/system/backup.mount.d/override.conf\n");
      } else {
        await writeFile(
          (await installation.unit()).file,
          "[Mount]\nWhat=//elsewhere.example.org/other\n",
        );
      }
      const mounted = await installation.read("mountinfo");
      const result = await installation.run(STEP);
      expect(result.code, kind).not.toBe(0);
      // The report no longer says what an earlier run read; the record's line follows it.
      expect((await installation.report()).backups?.transport, kind).toBeUndefined();
      expect(
        ((await installation.record()).backups as Record<string, unknown>).transport,
        kind,
      ).toBeUndefined();
      // What it found is left exactly as it is.
      expect(await installation.read("mountinfo"), kind).toBe(mounted);
      expect(
        (await installation.changes()).some((call) => /^(stop|restart|disable|enable)/u.test(call)),
        kind,
      ).toBe(false);
    }
  });

  it("picks up a run interrupted after its claim, and after its unit, as its own", async () => {
    for (const stage of ["claim", "unit"] as const) {
      const installation = await Installation.create();
      const { name } = await installation.unit();
      const partial = [
        'mkdir -p "$WORK/etc/backup"',
        `printf '%s\n' ${JSON.stringify(name)} >"$WORK/etc/backup/mount-unit"`,
        stage === "unit" ? 'backup_unit_content >"$WORK/systemd/$(backup_mount_unit)"' : ":",
      ].join("; ");
      expect((await installation.run(partial)).code).toBe(0);
      const resumed = await installation.run(STEP);
      expect(resumed.code, `${stage}: ${resumed.output}`).toBe(0);
      expect(await installation.read("etc/backup/destination")).toContain(`share=${SHARE}\n`);
    }
  });
});

describe("confirm backup-storage", () => {
  const confirm = (options: string) =>
    [
      'confirm_subject=backup-storage; confirm_location=""; confirm_how=""',
      'confirm_protection=""; confirm_state=""; confirm_by=""; confirm_note=""; confirm_replace=0; confirm_revoke=0',
      options,
      "command_confirm",
    ].join("; ");

  it("needs a configured share: a record names only the storage behind it", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      confirm(
        'confirm_protection=redundancy; confirm_state=confirmed; confirm_by="A. Operator"; confirm_note="Mirrored"',
      ),
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("has no backup destination yet");
    expect(await installation.exists("etc/backup/protections")).toBe(false);
  });

  it("records, refuses to overwrite, replaces and revokes, and the report follows each", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    const state = async (id: string) => (await installation.protections())[id];

    const recorded = await installation.run(
      confirm(
        'confirm_protection=capacity; confirm_state=absent; confirm_by="A. Operator"; confirm_note="No quota on the shared drive"',
      ),
    );
    expect(recorded.code, recorded.output).toBe(0);
    expect(recorded.output).toContain("capacity is known absent, recorded by A. Operator");
    expect(await state("capacity")).toBe("known-absent");
    expect((await installation.record()).backups).toMatchObject({ destination: "share" });
    expect(JSON.stringify((await installation.record()).backups)).toContain(
      "No quota on the shared drive",
    );

    const again = await installation.run(
      confirm(
        'confirm_protection=capacity; confirm_state=confirmed; confirm_by="A. Operator"; confirm_note="Quota set"',
      ),
    );
    expect(again.code).not.toBe(0);
    expect(again.output).toContain("a record of capacity exists. Replace it with --replace");
    expect(await state("capacity")).toBe("known-absent");

    const replaced = await installation.run(
      confirm(
        'confirm_protection=capacity; confirm_state=confirmed; confirm_by="A. Operator"; confirm_note="Quota set"; confirm_replace=1',
      ),
    );
    expect(replaced.code, replaced.output).toBe(0);
    expect(replaced.output).toContain("Ekklesia has not checked it");
    expect(await state("capacity")).toBe("operator-confirmed");
    expect(
      (await installation.read("etc/backup/protections"))?.split("\n").filter(Boolean),
    ).toHaveLength(1);

    const revoked = await installation.run(
      confirm("confirm_protection=capacity; confirm_revoke=1"),
    );
    expect(revoked.code, revoked.output).toBe(0);
    expect(await state("capacity")).toBe("unverified");
    expect(await installation.exists("etc/backup/protections")).toBe(false);
    const nothing = await installation.run(
      confirm("confirm_protection=capacity; confirm_revoke=1"),
    );
    expect(nothing.output).toContain("no record of capacity exists");
  });

  it("refuses an unknown protection or state, and words that are not one printable line", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    for (const [options, reason] of [
      [
        "confirm_protection=backups; confirm_state=confirmed; confirm_by=A; confirm_note=N",
        "--protection is one of",
      ],
      [
        "confirm_protection=redundancy; confirm_state=verified; confirm_by=A; confirm_note=N",
        "--state is confirmed",
      ],
      [
        `confirm_protection=redundancy; confirm_state=confirmed; confirm_by=A; confirm_note=$'a\\tb'`,
        "--note is one line",
      ],
      [
        `confirm_protection=redundancy; confirm_state=confirmed; confirm_by=" A"; confirm_note=N`,
        "--by is one line",
      ],
      [
        `confirm_protection=redundancy; confirm_state=confirmed; confirm_by=A; confirm_note="${"n".repeat(501)}"`,
        "--note is one line",
      ],
    ] as const) {
      const result = await installation.run(confirm(options));
      expect(result.code, options).not.toBe(0);
      expect(result.output).toContain(reason);
    }
    expect(await installation.exists("etc/backup/protections")).toBe(false);
  });
});

describe("discarding an installation with a backup share", () => {
  it("unmounts the share and removes its unit and empty mount point, never anything on it", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    const removed = await installation.run('remove_backup_mount "$(recorded_backup unit)"');
    expect(removed.code, removed.output).toBe(0);
    expect(await installation.read("mountinfo")).toBe("");
    expect(await installation.exists("state-root/.backup/main")).toBe(false);
    expect((await installation.run(`[[ ! -e "$WORK/${UNIT}" ]]`)).code).toBe(0);
    expect((await installation.calls()).at(-2)).toMatch(/^disable --now --quiet /u);
  });

  it("removes the unit of a run that never recorded a destination, and nothing that is not its own", async () => {
    const installation = await Installation.create();
    await installation.serve(SHARE, SEALED.replace(",seal", ""));
    expect((await installation.run(STEP)).code).not.toBe(0);
    const discard =
      'state="$(backup_unit_state "$(backup_mount_unit)")"; echo "$state"; [[ "$state" != ours ]] || remove_backup_mount "$(backup_mount_unit)"';
    const removed = await installation.run(discard);
    expect(removed.code, removed.output).toBe(0);
    expect(removed.output).toContain("ours");
    expect((await installation.run(`[[ ! -e "$WORK/${UNIT}" ]]`)).code).toBe(0);
    expect(await installation.exists("etc/backup/mount-unit")).toBe(false);
  });

  it("never stops its own unit while systemd adds to it, or while something else is mounted on top of the share", async () => {
    for (const kind of [
      "drop-ins",
      "another share on top",
      "another kind of file system",
    ] as const) {
      const installation = await Installation.create();
      expect((await installation.run(STEP)).code, kind).toBe(0);
      await rm(path.join(installation.work, "systemctl-calls"));
      const line = (source: string, fstype = "cifs") =>
        `100 25 0:50 / ${installation.work}/state-root/.backup/main rw,nosuid,nodev,noexec,relatime - ${fstype} ${source} ${SEALED}`;
      if (kind === "drop-ins") {
        await installation.fake("dropins", "/etc/systemd/system/backup.mount.d/override.conf\n");
      } else if (kind === "another share on top") {
        // Mounted over the share: `systemctl stop` would unmount it, not the share.
        await writeFile(
          path.join(installation.work, "mountinfo"),
          `${line(SHARE)}\n${line("//elsewhere.example.org/other")}\n`,
        );
      } else {
        await writeFile(path.join(installation.work, "mountinfo"), `${line(SHARE, "nfs4")}\n`);
      }
      const mounted = await installation.read("mountinfo");
      const removal = await installation.run('remove_backup_mount "$(recorded_backup unit)"');
      expect(removal.code, kind).not.toBe(0);
      expect(removal.output, kind).toContain(
        kind === "drop-ins"
          ? "adds drop-ins to it; it was not stopped, and nothing more was removed"
          : "something this installation did not mount is mounted at",
      );
      expect(await installation.read("mountinfo"), kind).toBe(mounted);
      expect(await installation.changes(), kind).toEqual([]);
      expect((await installation.run(`[[ -f "$WORK/${UNIT}" ]]`)).code, kind).toBe(0);
      expect((await installation.report()).backups?.transport, kind).toBeUndefined();
    }
  });

  it("publishes the voided reading before its unit stops, so an interruption never leaves the earlier one", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    expect((await installation.report()).backups?.transport).toMatchObject({ state: "encrypted" });
    const removed = await installation.run('remove_backup_mount "$(recorded_backup unit)"');
    expect(removed.code, removed.output).toBe(0);
    const atStop = JSON.parse((await installation.read("report-at-disable")) ?? "{}");
    expect(atStop.backups).toMatchObject({ destination: "share" });
    expect(atStop.backups.transport).toBeUndefined();
  });

  it("refuses the discard before anything is closed or removed when it would refuse to remove the mount", async () => {
    for (const kind of ["drop-ins", "another share on top", "files in the mount point"] as const) {
      const installation = await Installation.create();
      expect((await installation.run(STEP)).code, kind).toBe(0);
      await rm(path.join(installation.work, "systemctl-calls"));
      const line = (source: string) =>
        `100 25 0:50 / ${installation.work}/state-root/.backup/main rw,nosuid,nodev,noexec,relatime - cifs ${source} ${SEALED}`;
      if (kind === "drop-ins") {
        await installation.fake("dropins", "/etc/systemd/system/backup.mount.d/override.conf\n");
      } else if (kind === "another share on top") {
        await writeFile(
          path.join(installation.work, "mountinfo"),
          `${line(SHARE)}\n${line("//elsewhere.example.org/other")}\n`,
        );
      } else {
        // The share not mounted, and the empty mount point no longer empty.
        await writeFile(path.join(installation.work, "mountinfo"), "");
        await writeFile(path.join(installation.work, "state-root", ".backup", "main", "left"), "");
      }
      const mounted = await installation.read("mountinfo");
      const discard = await installation.run(DISCARD);
      expect(discard.code, kind).not.toBe(0);
      expect(discard.output, kind).toContain(
        kind === "drop-ins"
          ? "adds drop-ins to it; it was not stopped"
          : kind === "another share on top"
            ? "something this installation did not mount is mounted at"
            : "holds files while nothing is mounted there",
      );
      expect(discard.output, kind).not.toContain("Discarding instance");
      // The database, every Docker resource, the tunnel and the listener are as they were.
      expect(await installation.read("removed"), kind).toBeUndefined();
      expect(await installation.read("mountinfo"), kind).toBe(mounted);
      expect(await installation.changes(), kind).toEqual([]);
      expect((await installation.run(`[[ -f "$WORK/${UNIT}" ]]`)).code, kind).toBe(0);
      expect(await installation.exists("etc/backup/mount-unit"), kind).toBe(true);
      expect((await installation.report()).backups?.transport, kind).toBeUndefined();
    }
  });

  it("refuses the discard before anything is closed or removed beside a same-named backup project that is not its own", async () => {
    const listings = path.join(
      repositoryRoot,
      "tests",
      "fixtures",
      "backup-service",
      "docker-listings.sh",
    );
    // Its own ownership checks, with Docker's listings stubbed, in place of the harness's stub.
    const discard = `source ${JSON.stringify(listings)}\n${DISCARD.replace("refuse_foreign_resources() { :; }; ", "")}`;
    expect(discard).not.toContain("refuse_foreign_resources() {");
    for (const [kind, files] of [
      [
        "container",
        {
          "docker-ps-label=com.docker.compose.project=ekklesia-main_backup": "c1\n",
          "docker-owner-c1": "7d1e9b2c-3a4f-4e5d-9c6b-0a1f2e3d4c5b",
        },
      ],
      ["network", { "docker-networks": "n1\tekklesia-main_backup_backup\tekklesia-main_backup\n" }],
    ] as const) {
      const installation = await Installation.create();
      expect((await installation.run(STEP)).code, kind).toBe(0);
      await rm(path.join(installation.work, "systemctl-calls"));
      for (const [name, content] of Object.entries(files)) {
        await installation.fake(name, content);
      }
      const mounted = await installation.read("mountinfo");
      const result = await installation.run(discard);
      expect(result.code, kind).not.toBe(0);
      expect(result.output, kind).toContain(
        `a Docker ${kind} of project ekklesia-main_backup exists that this installation did not create`,
      );
      expect(result.output, kind).not.toContain("Discarding instance");
      // The database, every Docker resource, the backup service, the tunnel and the listener are as
      // they were, and so is the share's mount.
      expect(await installation.read("removed"), kind).toBeUndefined();
      expect(await installation.read("mountinfo"), kind).toBe(mounted);
      expect(await installation.changes(), kind).toEqual([]);
    }
  });

  it("removes the database and every Docker resource first, then the backup service and the share's mount, then the directories", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    const discard = await installation.run(DISCARD);
    expect(discard.code, discard.output).toBe(0);
    expect(discard.output).toContain("Discarded.");
    expect(await installation.read("removed")).toBe(
      "discard_remove_postgres\ndiscard_remove_resources\nremove_backup_service\n",
    );
    expect(await installation.read("mountinfo")).toBe("");
    expect(await installation.exists("state-root/.backup/main")).toBe(false);
    expect(await installation.exists("etc")).toBe(false);
    expect(
      (await installation.changes()).filter((call) => call.startsWith("disable ")),
    ).toHaveLength(1);
  });

  it("voids the report's reading when its own unit cannot be stopped, and removes nothing more", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    await installation.fake("disable-fails");
    const removal = await installation.run('remove_backup_mount "$(recorded_backup unit)"');
    expect(removal.code).not.toBe(0);
    expect(removal.output).toContain("could not be stopped; nothing more was removed");
    expect((await installation.report()).backups?.transport).toBeUndefined();
    expect((await installation.run(`[[ -f "$WORK/${UNIT}" ]]`)).code).toBe(0);
    expect(await installation.exists("etc/backup/mount-unit")).toBe(true);
  });

  it("stops before removing anything while the share is still mounted", async () => {
    const installation = await Installation.create();
    expect((await installation.run(STEP)).code).toBe(0);
    await installation.fake("stuck");
    const stuck = await installation.run('remove_backup_mount "$(recorded_backup unit)"');
    expect(stuck.code).not.toBe(0);
    expect(stuck.output).toContain("is still mounted at");
    expect(await installation.exists("state-root/.backup/main")).toBe(true);
  });
});

describe("what is mounted, and what the mount point holds, are never taken for nothing (#205, #210)", () => {
  /** The kernel's mount table, unreadable: a file that is not there. */
  const UNREADABLE = 'mountinfo_file="$WORK/no-mountinfo"';
  /** The mount point that cannot be listed, as an LSM policy or an I/O error would leave it. */
  const UNLISTABLE = 'find() { [[ "$1" == */.backup/main ]] && return 1; command find "$@"; }';
  /** Names a captured `ls` listing loses or mangles: line breaks alone, blanks, an option's look. */
  const UNUSUAL = ["\n", "\n\n", " ", "\t", "-n", "*", "\\"];

  it("never mounts the share while the mount table cannot be read, or the mount point cannot be listed", async () => {
    for (const [before, text] of [
      [UNREADABLE, "the kernel's mount table could not be read, so what is mounted at "],
      [
        `mkdir -p "$WORK/state-root/.backup/main"; ${UNLISTABLE}`,
        "/state-root/.backup/main could not be listed, so whether it holds files is not known; nothing was mounted over it. Nothing was changed.",
      ],
    ] as const) {
      const installation = await Installation.create();
      const result = await installation.run(`${before}\n${STEP}`);
      expect(result.code, before).not.toBe(0);
      expect(result.output, before).toContain(text);
      expect(result.output, before).not.toContain("verified");
      expect(await installation.changes(), before).toEqual([]);
      expect(await installation.exists("etc/backup/mount-unit"), before).toBe(false);
      expect((await installation.run(`[[ ! -e "$WORK/${UNIT}" ]]`)).code, before).toBe(0);
    }
  });

  it("refuses a discard before anything is closed or removed while either cannot be read", async () => {
    for (const [before, text] of [
      [UNREADABLE, "the kernel's mount table could not be read, so what is mounted at "],
      // Nothing mounted, so the mount point itself is what would be judged.
      [
        `: >"$WORK/mountinfo"; ${UNLISTABLE}`,
        "/state-root/.backup/main could not be listed, so whether it holds files is not known; nothing was mounted over it.",
      ],
    ] as const) {
      const installation = await Installation.create();
      expect((await installation.run(STEP)).code, before).toBe(0);
      await rm(path.join(installation.work, "systemctl-calls"));
      const discard = await installation.run(`${before}\n${DISCARD}`);
      expect(discard.code, before).not.toBe(0);
      expect(discard.output, before).toContain(text);
      expect(discard.output, before).not.toContain("Discarding instance");
      expect(await installation.read("removed"), before).toBeUndefined();
      expect(await installation.changes(), before).toEqual([]);
      expect((await installation.run(`[[ -f "$WORK/${UNIT}" ]]`)).code, before).toBe(0);
      expect(await installation.exists("etc/backup/mount-unit"), before).toBe(true);
      expect((await installation.report()).backups?.transport, before).toBeUndefined();
    }
  });

  it("refuses a discard with no unit of its own while either cannot be read", async () => {
    for (const [before, text] of [
      [UNREADABLE, "the kernel's mount table could not be read, so what is mounted at "],
      [
        `mkdir -p "$WORK/state-root/.backup/main"; ${UNLISTABLE}`,
        "/state-root/.backup/main could not be listed, so whether it holds files is not known; it was left as it is, and nothing was removed.",
      ],
    ] as const) {
      const installation = await Installation.create();
      const result = await installation.run(
        `${before}\ncheck_backup_mount_removable "$(backup_mount_unit)" "nothing was removed."`,
      );
      expect(result.code, before).not.toBe(0);
      expect(result.output, before).toContain(text);
      expect(await installation.changes(), before).toEqual([]);
    }
  });

  it("takes a mount point holding anything, whatever its name, for one that holds files", async () => {
    for (const name of UNUSUAL) {
      const installation = await Installation.create();
      const point = path.join(installation.work, "state-root", ".backup", "main");
      await mkdir(point, { recursive: true });
      await writeFile(path.join(point, name), "");
      const mount = await installation.run(STEP);
      expect(mount.code, JSON.stringify(name)).not.toBe(0);
      expect(mount.output, JSON.stringify(name)).toContain(
        "holds files while nothing is mounted there; they are not the backup share's, so nothing was mounted over them. Nothing was changed.",
      );
      expect(await installation.changes(), JSON.stringify(name)).toEqual([]);
      const removable = await installation.run(
        'check_backup_mount_removable "$(backup_mount_unit)" "nothing was removed."',
      );
      expect(removable.code, JSON.stringify(name)).not.toBe(0);
      expect(removable.output, JSON.stringify(name)).toContain(
        "holds files while nothing is mounted there; it was left as it is, and nothing was removed.",
      );
      expect(await readdir(point), JSON.stringify(name)).toEqual([name]);
    }
    // Read whole: one `/` for each entry, whatever its name; nothing for an empty one.
    const installation = await Installation.create();
    const point = path.join(installation.work, "listed");
    await mkdir(point);
    expect((await installation.run('directory_entries "$WORK/listed"')).output).toBe("");
    for (const name of UNUSUAL) await writeFile(path.join(point, name), "");
    const listed = await installation.run('directory_entries "$WORK/listed"');
    expect(listed.code).toBe(0);
    expect(listed.output.split("/").slice(0, -1).sort()).toEqual([...UNUSUAL].sort());
  });

  it("reads the mount table only through the checks that refuse an unreadable one", async () => {
    const source = await readFile(installerFile, "utf8");
    // backup_transport alone reads it leniently, and says not-mounted, which its callers refuse.
    const lenient = source
      .split("\n")
      .filter((line) => line.includes("$(backup_mount_line)"))
      .map((line) => line.trim());
    expect(lenient).toEqual(['found="$(backup_mount_line)"']);
    expect(
      source.slice(source.indexOf("backup_transport() {")).indexOf("$(backup_mount_line)"),
    ).toBeLessThan(source.slice(source.indexOf("backup_transport() {")).indexOf("\n}\n"));
    // No directory is judged empty from a captured `ls`, which loses names and hides a failure.
    expect(source).not.toMatch(/\bls -A/u);
  });
});
