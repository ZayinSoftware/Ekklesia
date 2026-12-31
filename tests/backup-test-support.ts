import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect } from "vitest";

/**
 * The installer's own functions, for the backup tests (installer-backup-service, -recovery): sourced
 * from deploy/ekklesia-install without its final `main`, with Docker stubbed by
 * tests/fixtures/backup-service/docker (and its fake restic), and the kernel's mount table a file.
 */

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const fixtures = path.join(repositoryRoot, "tests", "fixtures", "backup-service");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

export async function removeScratch(): Promise<void> {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
}

export const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
export const SHARE = "//nas.example.org/backups";
export const SEALED = "rw,vers=3.1.1,username=backup,uid=0,forceuid,gid=0,forcegid,seal,soft";
export const SHARE_PASSWORD = "Share-Passw0rd-x9";
const SECRET = /[0-9a-f]{64}/g;

/** The audit signing key, as create-audit-key.sh makes one, and the fingerprint its line names. */
const signingKeys = generateKeyPairSync("ed25519");
export const SIGNING_KEY = signingKeys.privateKey.export({ type: "pkcs8", format: "pem" });
export const SIGNING_KEY_FINGERPRINT = createHash("sha256")
  .update(signingKeys.publicKey.export({ type: "spki", format: "der" }).subarray(-32))
  .digest("hex");

/** Where the share's backup directory is, under an installation's scratch directory. */
export const SHARE_DIRECTORY = "state-root/.backup/main/ekklesia-backups";

export const SERVICE = "act_backup_service && verify_backup_service && echo SERVICE-VERIFIED";
export const REPOSITORIES =
  "act_backup_repositories && verify_backup_repositories && echo REPOSITORIES-VERIFIED";

export interface RunOptions {
  answers?: Record<string, string>;
  /** An operator at a terminal: what is shown goes to $WORK/terminal, and these lines are typed. */
  typed?: string[];
  /** The values the installer generates for recovery, in order, instead of random ones. */
  values?: string[];
  /** The recovery kit's code the installer makes, instead of a random one. */
  kit?: string;
}

const RELEASE_COMMIT = "c0".repeat(20);
const RELEASE_MANIFEST = "9e".repeat(32);
/**
 * An installation of a release that was published as an early version, as its install run records it, and
 * its saved answers, which leave that consent out. GitHub answers with that release, and
 * `check_installed_release` is all that an install run asks about it.
 */
export const EARLY_RELEASE = [
  `source_revision=${RELEASE_COMMIT}`,
  'cat >"$(composition_file)" <<END',
  "kind=release",
  `revision=${RELEASE_COMMIT}`,
  "version=0.9.0",
  `manifest-sha256=${RELEASE_MANIFEST}`,
  "repository=https://github.com/ZayinSoftware/Ekklesia",
  "installed-as-prerelease=true",
  "END",
  'cat >"$(saved_answers_file)" <<END',
  "INSTANCE=$instance",
  "ETC_ROOT=$etc_root",
  "STATE_ROOT=$state_root",
  "HOSTNAME=hope.example",
  "STORAGE_HOSTNAME=storage.hope.example",
  "END",
  'release_refs() { echo "$source_revision $source_revision"; }; release_history() { :; }',
  'release_check() { checked="$(printf "%s\\n" authorization=verified "version=$2" "commit=$source_revision" prerelease=true',
  `  printf "%s\\n" manifest-sha256=${RELEASE_MANIFEST} base=ba5e repository=ZayinSoftware/Ekklesia run=42)"; }`,
  "check_installed_release() { resolve_composition; verify_release_on_github; refuse_unintended_upgrade; }",
].join("\n");

export class Installation {
  private constructor(readonly work: string) {}

  static async create(): Promise<Installation> {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-backup-"));
    scratch.push(work);
    const lines = (await readFile(installerFile, "utf8")).trimEnd().split("\n");
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    for (const directory of ["etc/audit-key", "state/report", "state-root", "fake", "bin"]) {
      await mkdir(path.join(work, directory), { recursive: true });
    }
    for (const program of ["docker", "restic"]) {
      await copyFile(path.join(fixtures, program), path.join(work, "bin", program));
      await chmod(path.join(work, "bin", program), 0o755);
    }
    // Needed only to be there: the share is not mounted by these tests.
    for (const program of ["systemctl", "mount.cifs"]) {
      await writeFile(path.join(work, "bin", program), "#!/bin/sh\nexit 1\n");
      await chmod(path.join(work, "bin", program), 0o755);
    }
    await writeFile(
      path.join(work, "state", "installation.json"),
      '{\n  "format": 1,\n  "storageEncryption": null,\n  "backups": null,\n  "steps": []\n}\n',
    );
    await writeFile(path.join(work, "etc", "audit-key", "signing-key.pem"), SIGNING_KEY);
    const installation = new Installation(work);
    await installation.mount("cifs", SHARE, SEALED);
    return installation;
  }

  /** The kernel's mount table, with the share at its mount point as given. */
  async mount(fstype: string, source: string, options: string): Promise<void> {
    await writeFile(
      path.join(this.work, "mountinfo"),
      `100 25 0:50 / ${this.work}/state-root/.backup/main rw,nosuid,nodev,noexec,relatime - ${fstype} ${source} ${options}\n`,
    );
  }

  /** The destination step's records: the share, as mounted and recorded, and its account's file. */
  async recordDestination(): Promise<void> {
    await mkdir(path.join(this.work, "state-root", ".backup", "main"), { recursive: true });
    await mkdir(path.join(this.work, "etc", "backup"), { recursive: true });
    await writeFile(
      path.join(this.work, "etc", "backup", "destination"),
      `share=${SHARE}\nmount-point=${this.work}/state-root/.backup/main\nunit=state\\x2droot-.backup-main.mount\n`,
    );
    await writeFile(
      path.join(this.work, "etc", "backup", "share.credentials"),
      `username=backup\npassword=${SHARE_PASSWORD}\n`,
    );
  }

  async run(
    script: string,
    options: RunOptions = {},
  ): Promise<{ code: number | null; output: string }> {
    const answers = options.answers ?? { BACKUP_SHARE: SHARE, BACKUP_COMPUTER: "church-server" };
    const attended = options.typed !== undefined;
    if (attended) {
      await writeFile(
        path.join(this.work, "typed"),
        (options.typed ?? []).map((line) => `${line}\n`).join(""),
      );
    }
    if (options.values !== undefined) {
      await writeFile(
        path.join(this.work, "values"),
        options.values.map((value) => `${value}\n`).join(""),
      );
    }
    const preamble = [
      `source ${JSON.stringify(path.join(this.work, "installer.sh"))}`,
      `WORK=${JSON.stringify(this.work)}; export WORK`,
      'etc_root="$WORK"; etc_directory="$WORK/etc"; state_directory="$WORK/state"; state_root="$WORK/state-root"',
      `instance=main; project=ekklesia-main; install_id=${INSTALLATION}`,
      `checkout=${JSON.stringify(repositoryRoot)}; mountinfo_file="$WORK/mountinfo"`,
      // A descriptor of its own, as the installer's: its docker wrapper closes it. Every child gets
      // /dev/null as its standard input, as main() gives it (the fake Compose empties what it is given).
      attended ? 'exec {operator_input}<"$WORK/typed"' : "exec {operator_input}</dev/null",
      "exec </dev/null",
      attended
        ? 'recovery_attended() { :; }; recovery_terminal_path="$WORK/terminal"'
        : "recovery_attended() { return 1; }",
      options.values === undefined
        ? ""
        : 'new_recovery_value() { local n; n="$(cat "$WORK/values-used" 2>/dev/null || echo 0)"; echo $((n + 1)) >"$WORK/values-used"; sed -n "$((n + 1))p" "$WORK/values" | tr -d "\\n"; }',
      options.kit === undefined
        ? ""
        : `new_kit_code() { echo made >>"$WORK/kits-made"; printf '%s' ${JSON.stringify(options.kit)}; }`,
      ...Object.entries(answers).map(([key, value]) => `answers[${key}]=${JSON.stringify(value)}`),
      // GitHub's runner runs these tests as nobody special, who can't give a file to root.
      "chown() { :; }",
      'install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
      'ensure_directory() { mkdir -p -- "$3"; }',
      'require_root() { :; }; take_lock() { lock_file="$WORK/lock"; }; owned_directory() { :; }',
      'require_local_docker() { printf "%s\\n" "$*" >>"$WORK/locality"; }',
      `installation_id() { printf '%s' "$install_id"; }`,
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

  async mode(file: string): Promise<string> {
    return ((await stat(path.join(this.work, file))).mode & 0o777).toString(8);
  }

  async lines(file: string): Promise<string[]> {
    return ((await this.read(file)) ?? "").split("\n").filter((line) => line !== "");
  }

  /** Every secret in the credential files: what must never reach an argument or the output. */
  async secrets(): Promise<string[]> {
    const found: string[] = [];
    for (const repository of ["data", "anchors"]) {
      for (const file of ["repository", "key"]) {
        const content = (await this.read(`etc/backup/credentials/${repository}/${file}`)) ?? "";
        found.push(...Array.from(content.matchAll(SECRET), (match) => match[0]));
      }
    }
    return found;
  }

  async record(): Promise<{ backups?: Record<string, unknown> }> {
    return JSON.parse((await this.read("state/installation.json")) ?? "{}");
  }
}
