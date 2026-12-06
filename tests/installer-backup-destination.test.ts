import { execFile } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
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
 * client, read back from the live mount; a share found without it is refused and unmounted; the
 * destination, once verified, is never changed by a run; the share account's credential is checked,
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
        'restart) [[ ! -e "$WORK/fake/mount-fails" ]] || exit 1; cat "$WORK/fake/mountline" >"$WORK/mountinfo" ;;',
        'stop) [[ -e "$WORK/fake/stuck" ]] || : >"$WORK/mountinfo" ;;',
        'disable) rm -f "$WORK/enabled"; [[ -e "$WORK/fake/stuck" ]] || : >"$WORK/mountinfo" ;;',
        "*) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
    );
    await chmod(path.join(work, "bin", "systemctl"), 0o755);
    // cifs-utils need only be there: the stubbed systemctl does the mounting.
    await writeFile(path.join(work, "bin", "mount.cifs"), "#!/bin/sh\nexit 1\n");
    await chmod(path.join(work, "bin", "mount.cifs"), 0o755);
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

  async calls(): Promise<string[]> {
    return ((await this.read("systemctl-calls")) ?? "").split("\n").filter((line) => line !== "");
  }
}

const UNIT = "systemd/$(backup_mount_unit)";
const STEP =
  'act_backup_destination && verify_backup_destination && printf "verified %s\\n" "$(inputs_backup_destination)"';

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
