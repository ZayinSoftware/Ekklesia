import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The installer's backup service and repositories (ADR 0102 §11, §12; slice S6a), with Docker
 * stubbed: the service never starts unless the share is mounted with encryption required; its CA,
 * server certificate, REST passwords and unattended keys are made once, in root-only files, and never
 * become an argument; the server is started again exactly when what it reads only at start changes;
 * the data and anchors repositories are made once, recorded by their identifiers, and a repository
 * the installation's key does not open, or a recorded one that is gone, is never touched or replaced;
 * and BACKUP_COMPUTER, once recorded, is never changed. The real service (TLS, append-only, private
 * repositories, no published port) on a real encrypted share is proved by
 * scripts/test-backup-share-host.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const SHARE = "//nas.example.org/backups";
const SEALED = "rw,vers=3.1.1,username=backup,uid=0,forceuid,gid=0,forcegid,seal,soft";
const SECRET = /[0-9a-f]{64}/g;

/** Docker, stubbed: see the fixture's own comment. */
const dockerStub = path.join(repositoryRoot, "tests", "fixtures", "backup-service", "docker");
/** Docker's listings, for the installer's ownership checks: see the fixture's own comment. */
const dockerListings = path.join(
  repositoryRoot,
  "tests",
  "fixtures",
  "backup-service",
  "docker-listings.sh",
);

class Installation {
  private constructor(readonly work: string) {}

  static async create(): Promise<Installation> {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-backup-service-"));
    scratch.push(work);
    const lines = (await readFile(installerFile, "utf8")).trimEnd().split("\n");
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    for (const directory of ["etc", "state/report", "state-root", "share", "fake", "bin"]) {
      await mkdir(path.join(work, directory), { recursive: true });
    }
    await copyFile(dockerStub, path.join(work, "bin", "docker"));
    await chmod(path.join(work, "bin", "docker"), 0o755);
    // Needed only to be there: the share is not mounted by these tests.
    for (const program of ["systemctl", "mount.cifs"]) {
      await writeFile(path.join(work, "bin", program), "#!/bin/sh\nexit 1\n");
      await chmod(path.join(work, "bin", program), 0o755);
    }
    await writeFile(
      path.join(work, "state", "installation.json"),
      '{\n  "format": 1,\n  "storageEncryption": null,\n  "backups": null,\n  "steps": []\n}\n',
    );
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

  async run(
    script: string,
    answers: Record<string, string> = { BACKUP_SHARE: SHARE, BACKUP_COMPUTER: "church-server" },
  ): Promise<{ code: number | null; output: string }> {
    const preamble = [
      `source ${JSON.stringify(path.join(this.work, "installer.sh"))}`,
      `WORK=${JSON.stringify(this.work)}; export WORK`,
      'etc_root="$WORK"; etc_directory="$WORK/etc"; state_directory="$WORK/state"; state_root="$WORK/state-root"',
      `instance=main; project=ekklesia-main; install_id=${INSTALLATION}`,
      `checkout=${JSON.stringify(repositoryRoot)}; mountinfo_file="$WORK/mountinfo"`,
      // A descriptor of its own, as the installer's: its docker wrapper closes it, and stdin must stay.
      "exec {operator_input}</dev/null",
      ...Object.entries(answers).map(([key, value]) => `answers[${key}]=${JSON.stringify(value)}`),
      "chown() { :; }",
      'ensure_directory() { mkdir -p -- "$3"; }',
      "require_root() { :; }; take_lock() { :; }; owned_directory() { :; }",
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

const SERVICE = "act_backup_service && verify_backup_service && echo SERVICE-VERIFIED";
const REPOSITORIES =
  "act_backup_repositories && verify_backup_repositories && echo REPOSITORIES-VERIFIED";

describe("BACKUP_COMPUTER", () => {
  it("accepts a short lowercase name, and nothing that could collide with another repository's path", async () => {
    const installation = await Installation.create();
    for (const value of ["church-server", "office2", "a", "x".repeat(40)]) {
      expect(
        (await installation.run(`valid_answer BACKUP_COMPUTER ${JSON.stringify(value)}`)).code,
        value,
      ).toBe(0);
    }
    for (const value of [
      "",
      "Church-Server",
      "2server",
      "server-",
      "church--server",
      "church_server",
      "church.server",
      "church/server",
      "server-anchors",
      "server-keys",
      "x".repeat(41),
    ]) {
      expect(
        (await installation.run(`valid_answer BACKUP_COMPUTER ${JSON.stringify(value)}`)).code,
        value,
      ).toBe(1);
    }
  });

  it("is required with a share, refused without one, and never changed once the repositories are recorded", async () => {
    const installation = await Installation.create();
    await writeFile(
      path.join(installation.work, "share.credentials"),
      "username=backup\npassword=pw\n",
    );
    await chmod(path.join(installation.work, "share.credentials"), 0o600);
    const credentials = path.join(installation.work, "share.credentials");

    const missing = await installation.run("resolve_backup_answers", {
      BACKUP_SHARE: SHARE,
      BACKUP_SHARE_CREDENTIALS: credentials,
    });
    expect(missing.code).not.toBe(0);
    expect(missing.output).toContain("BACKUP_COMPUTER is required");

    const later = await installation.run("resolve_backup_answers", {
      BACKUP_SHARE: "later",
      BACKUP_COMPUTER: "church-server",
    });
    expect(later.code).not.toBe(0);
    expect(later.output).toContain("BACKUP_COMPUTER is only for a backup share.");

    await mkdir(path.join(installation.work, "etc", "backup"), { recursive: true });
    await writeFile(
      path.join(installation.work, "etc", "backup", "repositories"),
      `computer=church-server\ndata=${"a".repeat(64)}\nanchors=${"b".repeat(64)}\n`,
    );
    const changed = await installation.run("resolve_backup_answers", {
      BACKUP_SHARE: SHARE,
      BACKUP_SHARE_CREDENTIALS: credentials,
      BACKUP_COMPUTER: "office-server",
    });
    expect(changed.code).not.toBe(0);
    expect(changed.output).toContain("BACKUP_COMPUTER differs from the name");
    const kept = await installation.run(
      'resolve_backup_answers && declare -p answers | grep -o \'BACKUP_COMPUTER]="[^"]*"\'',
      { BACKUP_SHARE: SHARE, BACKUP_SHARE_CREDENTIALS: credentials },
    );
    expect(kept.output.trim().split("\n").at(-1)).toBe('BACKUP_COMPUTER]="church-server"');
  });
});

describe("the backup service", () => {
  it("starts on the encrypted share with its own CA, root-only credentials and no secret as an argument", async () => {
    const installation = await Installation.create();
    const result = await installation.run(SERVICE);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("SERVICE-VERIFIED");
    expect(await installation.lines("starts")).toEqual(["started"]);
    expect(await installation.lines("locality")).toEqual([
      `A backup share - ${installation.work}/state-root/.backup/main`,
    ]);
    expect(await installation.exists("state-root/.backup/main/ekklesia-backups")).toBe(true);

    // The CA, and the server's certificate for `backup` from it; the CA's key never reaches the server.
    const tls = await installation.run(
      [
        'b="$WORK/etc/backup"',
        'openssl verify -CAfile "$b/ca/ca.crt" "$b/service/tls/server.crt"',
        'openssl x509 -noout -ext subjectAltName,extendedKeyUsage -in "$b/service/tls/server.crt"',
        'openssl x509 -noout -ext basicConstraints -in "$b/ca/ca.crt"',
        'ls "$b/service" "$b/service/tls"',
      ].join("\n"),
    );
    expect(tls.code, tls.output).toBe(0);
    expect(tls.output).toContain("server.crt: OK");
    expect(tls.output).toContain("DNS:backup");
    expect(tls.output).toContain("TLS Web Server Authentication");
    expect(tls.output).toContain("CA:TRUE");
    expect(tls.output).not.toContain("ca.key");
    for (const file of [
      "etc/backup/ca/ca.key",
      "etc/backup/service/tls/server.key",
      "etc/backup/service/htpasswd",
      "etc/backup/credentials/data/repository",
      "etc/backup/credentials/data/key",
      "etc/backup/credentials/anchors/repository",
      "etc/backup/credentials/anchors/key",
      "etc/backup/compose.env",
    ]) {
      expect(await installation.mode(file), file).toBe("600");
    }

    // One REST user per repository, each at its own path, each with its own password and key.
    expect(await installation.read("etc/backup/credentials/data/repository")).toMatch(
      /^rest:https:\/\/church-server:[0-9a-f]{64}@backup:8000\/church-server\/ekklesia\/\n$/,
    );
    expect(await installation.read("etc/backup/credentials/anchors/repository")).toMatch(
      /^rest:https:\/\/church-server-anchors:[0-9a-f]{64}@backup:8000\/church-server-anchors\/ekklesia\/\n$/,
    );
    const secrets = await installation.secrets();
    expect(new Set(secrets).size).toBe(4);
    expect(
      (await installation.lines("etc/backup/service/htpasswd")).map((line) => line.split(":")[0]),
    ).toEqual(["church-server", "church-server-anchors"]);
    const calls = (await installation.read("docker-calls")) ?? "";
    for (const secret of secrets) {
      expect(calls).not.toContain(secret);
      expect(result.output).not.toContain(secret);
    }
    expect(await installation.read("etc/backup/compose/compose.backup.yaml")).toBe(
      await readFile(path.join(repositoryRoot, "deploy", "compose.backup.yaml"), "utf8"),
    );
  });

  it("is verified again on a re-run without new credentials or a restart", async () => {
    const installation = await Installation.create();
    // Its inputs hold no secret: what act makes leaves them as they were, so a re-run verifies.
    const inputs = await installation.run(
      "inputs_backup_service; act_backup_service >/dev/null; inputs_backup_service; inputs_backup_repositories",
    );
    expect(inputs.code, inputs.output).toBe(0);
    const [first, second, repositories] = inputs.output.split("\n").filter((line) => line !== "");
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(second).toBe(first);
    expect(repositories).toMatch(/^sha256:[0-9a-f]{64}$/u);
    const before = await installation.secrets();
    const htpasswd = await installation.read("etc/backup/service/htpasswd");
    const certificate = await installation.read("etc/backup/service/tls/server.crt");
    const rerun = await installation.run(SERVICE);
    expect(rerun.code, rerun.output).toBe(0);
    expect(await installation.secrets()).toEqual(before);
    expect(await installation.read("etc/backup/service/htpasswd")).toBe(htpasswd);
    expect(await installation.read("etc/backup/service/tls/server.crt")).toBe(certificate);
    expect(await installation.lines("starts")).toEqual(["started"]);
  });

  it("never starts unless the share is mounted with encryption required", async () => {
    for (const [fstype, source, options] of [
      ["cifs", SHARE, SEALED.replace(",seal", "")],
      ["cifs", "//other.example.org/backups", SEALED],
      ["ext4", "/dev/sdb1", "rw"],
    ] as const) {
      const installation = await Installation.create();
      await installation.mount(fstype, source, options);
      const result = await installation.run(SERVICE);
      expect(result.code, `${fstype} ${source} ${options}`).not.toBe(0);
      expect(result.output).toContain("the backup service never starts without it");
      expect(await installation.exists("docker-calls")).toBe(false);
      expect(await installation.exists("etc/backup/credentials")).toBe(false);
    }
  });

  it("is started again when what it reads only at start changes, and verified only once it has", async () => {
    const installation = await Installation.create();
    expect((await installation.run(SERVICE)).code).toBe(0);

    // A certificate near its end is issued again, from the same CA.
    const ca = await installation.read("etc/backup/ca/ca.crt");
    const near = await installation.run(
      [
        'b="$WORK/etc/backup"; t="$(mktemp -d)"',
        'openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$t/k" -out "$t/r" -subj /CN=backup 2>/dev/null',
        'openssl x509 -req -in "$t/r" -CA "$b/ca/ca.crt" -CAkey "$b/ca/ca.key" -days 5 -out "$b/service/tls/server.crt" 2>/dev/null',
        'cp "$t/k" "$b/service/tls/server.key"',
        "verify_backup_service || echo NOT-VERIFIED",
        SERVICE,
        'openssl x509 -checkend 2592000 -noout -in "$b/service/tls/server.crt"',
      ].join("\n"),
    );
    expect(near.code, near.output).toBe(0);
    expect(near.output).toContain("NOT-VERIFIED");
    expect(near.output).toContain("Certificate will not expire");
    expect(await installation.read("etc/backup/ca/ca.crt")).toBe(ca);
    expect(await installation.lines("starts")).toEqual(["started", "started"]);

    // A run that wrote the password file but stopped before starting the server: the next one starts it.
    const interrupted = await installation.run(
      [
        'sed -i "s/^church-server-anchors:.*/church-server-anchors:x/" "$WORK/etc/backup/service/htpasswd"',
        "verify_backup_service || echo NOT-VERIFIED",
      ].join("\n"),
    );
    expect(interrupted.output).toContain("NOT-VERIFIED");
  });

  it("tells the server which share its gate requires", async () => {
    const installation = await Installation.create();
    expect((await installation.run(SERVICE)).code).toBe(0);
    expect(await installation.lines("etc/backup/compose.env")).toContain(
      `EKKLESIA_BACKUP_SHARE=${SHARE}`,
    );
  });

  it("makes a key and certificate that are not one pair again whole, so an interrupted run converges", async () => {
    const installation = await Installation.create();
    expect((await installation.run(SERVICE)).code).toBe(0);
    const valid = "backup_ca_valid && backup_tls_valid && echo VALID || echo INVALID";
    const newKey =
      'openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$WORK/new.key" 2>/dev/null';
    for (const [damage, script] of [
      // Interrupted between the server's key and its certificate.
      ["server key", `${newKey}; cp "$WORK/new.key" "$WORK/etc/backup/service/tls/server.key"`],
      // A certificate from the CA, but for another name.
      [
        "server name",
        [
          'b="$WORK/etc/backup"; t="$(mktemp -d)"',
          'openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$t/k" -out "$t/r" -subj /CN=other 2>/dev/null',
          `printf 'subjectAltName=DNS:other\n' >"$t/x"`,
          'openssl x509 -req -in "$t/r" -CA "$b/ca/ca.crt" -CAkey "$b/ca/ca.key" -days 400 -extfile "$t/x" -out "$b/service/tls/server.crt" 2>/dev/null',
          'cp "$t/k" "$b/service/tls/server.key"',
        ].join("; "),
      ],
      // Interrupted between the CA's key and its certificate.
      ["CA key", `${newKey}; cp "$WORK/new.key" "$WORK/etc/backup/ca/ca.key"`],
    ] as const) {
      const damaged = await installation.run(
        `${script}\n${valid}\nverify_backup_service || echo NOT-VERIFIED`,
      );
      expect(damaged.output, damage).toContain("INVALID");
      expect(damaged.output, damage).toContain("NOT-VERIFIED");
      const again = await installation.run(`${SERVICE}\n${valid}`);
      expect(again.code, `${damage}: ${again.output}`).toBe(0);
      expect(again.output).toContain("SERVICE-VERIFIED");
      expect(again.output).toContain("VALID");
      expect(again.output).not.toContain("INVALID");
    }
    // Each repair changed what the server reads at start, so it was started again each time.
    expect(await installation.lines("starts")).toHaveLength(4);
  });

  it("makes new credentials only until the repositories are recorded, replacing a stale password entry", async () => {
    const installation = await Installation.create();
    expect((await installation.run(SERVICE)).code).toBe(0);
    const stale = await installation.read("etc/backup/service/htpasswd");

    // Lost before anything was recorded (an interrupted first run): made again, entry replaced.
    await rm(path.join(installation.work, "etc", "backup", "credentials", "data"), {
      recursive: true,
      force: true,
    });
    const again = await installation.run(SERVICE);
    expect(again.code, again.output).toBe(0);
    const entries = await installation.lines("etc/backup/service/htpasswd");
    expect(entries).toHaveLength(2);
    expect(entries.filter((line) => line.startsWith("church-server:"))).toHaveLength(1);
    expect(await installation.read("etc/backup/service/htpasswd")).not.toBe(stale);
    expect((await installation.run(REPOSITORIES)).code).toBe(0);

    // Lost once recorded: never made again; new ones would open nothing.
    await rm(path.join(installation.work, "etc", "backup", "credentials", "anchors"), {
      recursive: true,
      force: true,
    });
    const gone = await installation.run(SERVICE);
    expect(gone.code).not.toBe(0);
    expect(gone.output).toContain("the anchors repository's credentials");
    expect(gone.output).toContain("are gone; new ones would open nothing");
    expect(await installation.exists("etc/backup/credentials/anchors/key")).toBe(false);
  });
});

describe("the backup repositories", () => {
  it("are made once, recorded by their identifiers, and verified again on a re-run", async () => {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "etc", "backup"), { recursive: true });
    await writeFile(
      path.join(installation.work, "etc", "backup", "destination"),
      `share=${SHARE}\nmount-point=${installation.work}/state-root/.backup/main\nunit=state\\x2droot-.backup-main.mount\n`,
    );
    const first = await installation.run(`${SERVICE}\n${REPOSITORIES}`);
    expect(first.code, first.output).toBe(0);
    expect(await installation.lines("inits")).toEqual([
      "init /church-server/ekklesia",
      "init /church-server-anchors/ekklesia",
    ]);
    const recorded = await installation.read("etc/backup/repositories");
    expect(recorded).toMatch(/^computer=church-server\ndata=[0-9a-f]{64}\nanchors=[0-9a-f]{64}\n$/);
    expect(await installation.mode("etc/backup/repositories")).toBe("600");
    const backups = (await installation.record()).backups as {
      computer: string;
      repositories: { name: string; path: string; id: string }[];
    };
    expect(backups.computer).toBe("church-server");
    expect(backups.repositories.map(({ name, path: at }) => [name, at])).toEqual([
      ["data", "/church-server/ekklesia"],
      ["anchors", "/church-server-anchors/ekklesia"],
    ]);
    expect(`data=${backups.repositories[0]?.id}`).toBe(recorded?.split("\n")[1]);

    const rerun = await installation.run(`${SERVICE}\n${REPOSITORIES}`);
    expect(rerun.code, rerun.output).toBe(0);
    expect(await installation.lines("inits")).toHaveLength(2);
    expect(await installation.read("etc/backup/repositories")).toBe(recorded);

    const status = await installation.run("backup_service_status");
    expect(status.output).toContain(
      "running (ekklesia-main_backup), append-only, TLS from its own CA, no published port",
    );
    expect(status.output).toContain("/church-server/ekklesia: opens with its unattended key");
    expect(status.output).toContain(
      "/church-server-anchors/ekklesia: opens with its unattended key",
    );
  });

  it("never touch a repository this installation's key doesn't open", async () => {
    const installation = await Installation.create();
    const foreign = `${"f".repeat(64)}\n${"e".repeat(64)}\n`;
    await writeFile(path.join(installation.work, "share", "_church-server_ekklesia"), foreign);
    const result = await installation.run(`${SERVICE}\n${REPOSITORIES}`);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("SERVICE-VERIFIED");
    expect(result.output).toContain(
      "the share already holds a repository at /church-server/ekklesia that this installation's key doesn't open",
    );
    expect(result.output).toContain("choose another BACKUP_COMPUTER");
    expect(await installation.read("share/_church-server_ekklesia")).toBe(foreign);
    expect(await installation.exists("inits")).toBe(false);
    expect(await installation.exists("etc/backup/repositories")).toBe(false);
    const status = await installation.run("backup_service_status");
    expect(status.output).toContain(
      "/church-server/ekklesia: DOES NOT OPEN with this installation's key",
    );
  });

  it("never record a repository its credentials open in place of the recorded one, and keep the record", async () => {
    for (const replaced of ["_church-server_ekklesia", "_church-server-anchors_ekklesia"]) {
      const installation = await Installation.create();
      expect((await installation.run(`${SERVICE}\n${REPOSITORIES}`)).code).toBe(0);
      const recorded = await installation.read("etc/backup/repositories");
      // Another repository at the same path, made with the same key: it opens, but is not the one made.
      const state = path.join(installation.work, "share", replaced);
      const [key] = (await readFile(state, "utf8")).split("\n");
      await writeFile(state, `${key}\n${"a".repeat(64)}\n`);
      const verify = await installation.run("verify_backup_repositories || echo NOT-VERIFIED");
      expect(verify.output).toContain("NOT-VERIFIED");
      const result = await installation.run(REPOSITORIES);
      expect(result.code, replaced).not.toBe(0);
      expect(result.output).toContain("is not the one this installation made");
      expect(result.output).toContain("the record of the original was kept");
      expect(await installation.read("etc/backup/repositories")).toBe(recorded);
      expect(await installation.lines("inits")).toHaveLength(2);
    }
  });

  it("refuse a repository the key doesn't open before making any", async () => {
    const installation = await Installation.create();
    await writeFile(
      path.join(installation.work, "share", "_church-server-anchors_ekklesia"),
      `${"f".repeat(64)}\n${"e".repeat(64)}\n`,
    );
    const result = await installation.run(`${SERVICE}\n${REPOSITORIES}`);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "/church-server-anchors/ekklesia that this installation's key doesn't open",
    );
    // Not even the data repository, which could have been made, was.
    expect(await installation.exists("inits")).toBe(false);
    expect(await installation.exists("etc/backup/repositories")).toBe(false);
  });

  it("keep each repository made when a run is interrupted between them, or before recording one", async () => {
    const installation = await Installation.create();
    expect((await installation.run(SERVICE)).code).toBe(0);
    // Interrupted after the data repository is made and recorded, before the anchors repository.
    const between = await installation.run(
      [
        `eval "$(declare -f restic_run | sed '1s/restic_run/real_restic_run/')"`,
        'restic_run() { [[ "$1 $2" != "anchors init" ]] || exit 9; real_restic_run "$@"; }',
        "act_backup_repositories",
      ].join("\n"),
    );
    expect(between.code).toBe(9);
    const partial = await installation.read("etc/backup/repositories");
    expect(partial).toMatch(/^computer=church-server\ndata=[0-9a-f]{64}\n$/u);
    const resumed = await installation.run(REPOSITORIES);
    expect(resumed.code, resumed.output).toBe(0);
    expect(await installation.read("etc/backup/repositories")).toMatch(
      new RegExp(`^${partial}anchors=[0-9a-f]{64}\n$`, "u"),
    );
    expect(await installation.lines("inits")).toHaveLength(2);

    // Interrupted after a repository is made, before it is recorded: it opens with this
    // installation's own key, so the next run records it instead of making another.
    const second = await Installation.create();
    expect((await second.run(SERVICE)).code).toBe(0);
    const unrecorded = await second.run(
      "record_backup_repository() { exit 9; }\nact_backup_repositories",
    );
    expect(unrecorded.code).toBe(9);
    expect(await second.exists("etc/backup/repositories")).toBe(false);
    const recorded = await second.run(REPOSITORIES);
    expect(recorded.code, recorded.output).toBe(0);
    expect(await second.lines("inits")).toEqual([
      "init /church-server/ekklesia",
      "init /church-server-anchors/ekklesia",
    ]);
  });

  it("never replace a recorded repository that is gone from the share", async () => {
    const installation = await Installation.create();
    expect((await installation.run(`${SERVICE}\n${REPOSITORIES}`)).code).toBe(0);
    await rm(path.join(installation.work, "share", "_church-server-anchors_ekklesia"));
    const verify = await installation.run("verify_backup_repositories || echo NOT-VERIFIED");
    expect(verify.output).toContain("NOT-VERIFIED");
    const result = await installation.run(REPOSITORIES);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "the anchors repository this installation made (/church-server-anchors/ekklesia) is gone from the share. Nothing was made in its place",
    );
    expect(await installation.lines("inits")).toHaveLength(2);
    expect(await installation.exists("share/_church-server-anchors_ekklesia")).toBe(false);
  });

  it("are not made, and nothing is started, while backups are configured later", async () => {
    const installation = await Installation.create();
    const result = await installation.run(`${SERVICE}\n${REPOSITORIES}`, { BACKUP_SHARE: "later" });
    expect(result.code, result.output).toBe(0);
    expect(await installation.exists("docker-calls")).toBe(false);
    expect(await installation.exists("etc/backup")).toBe(false);
  });

  it("are left on the share when the service is removed", async () => {
    const installation = await Installation.create();
    expect((await installation.run(`${SERVICE}\n${REPOSITORIES}`)).code).toBe(0);
    const removed = await installation.run("remove_backup_service");
    expect(removed.code, removed.output).toBe(0);
    expect(await installation.lines("order")).toEqual(["down"]);
    expect(await installation.exists("share/_church-server_ekklesia")).toBe(true);
    expect(await installation.exists("share/_church-server-anchors_ekklesia")).toBe(true);
  });
});

describe("the backup service's own Compose project", () => {
  const OTHER = "7d1e9b2c-3a4f-4e5d-9c6b-0a1f2e3d4c5b";
  const CONTAINERS = "docker-ps-label=com.docker.compose.project=ekklesia-main_backup";
  const REFUSE = `source ${JSON.stringify(dockerListings)}\nrefuse_foreign_resources && echo NOTHING-REFUSED`;

  async function listing(installation: Installation, files: Record<string, string>) {
    await rm(path.join(installation.work, "fake"), { recursive: true, force: true });
    await mkdir(path.join(installation.work, "fake"));
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(installation.work, "fake", name), content);
    }
  }

  it("is refused when anything of it, or a network with its network's name, is not this installation's", async () => {
    const installation = await Installation.create();
    // Nothing there; this installation's own server and network; another instance's backup project.
    for (const files of [
      {},
      {
        [CONTAINERS]: "c1\n",
        "docker-owner-c1": INSTALLATION,
        "docker-networks": "n1\tekklesia-main_backup_backup\tekklesia-main_backup\n",
        "docker-owner-n1": INSTALLATION,
      },
      {
        "docker-networks": "n2\tekklesia-other_backup_backup\tekklesia-other_backup\n",
        "docker-owner-n2": OTHER,
      },
    ]) {
      await listing(installation, files);
      const result = await installation.run(REFUSE);
      expect(result.code, JSON.stringify(files)).toBe(0);
      expect(result.output).toContain("NOTHING-REFUSED");
    }
    for (const [files, kind] of [
      // A same-named project of another installation, or of none.
      [{ [CONTAINERS]: "c1\n", "docker-owner-c1": OTHER }, "container"],
      [{ [CONTAINERS]: "c1\n" }, "container"],
      [
        {
          "docker-networks": "n1\tekklesia-main_backup_backup\tekklesia-main_backup\n",
          "docker-owner-n1": OTHER,
        },
        "network",
      ],
      [{ "docker-networks": "n1\tanother-name\tekklesia-main_backup\n" }, "network"],
      // Made by hand, with the name Compose would give its network.
      [{ "docker-networks": "n1\tekklesia-main_backup_backup\t\n" }, "network"],
    ] as const) {
      await listing(installation, files);
      const result = await installation.run(REFUSE);
      expect(result.code, JSON.stringify(files)).not.toBe(0);
      expect(result.output).toContain(
        `a Docker ${kind} of project ekklesia-main_backup exists that this installation did not create (or Docker could not say who did); the installer never adopts one.`,
      );
    }
    // A listing that fails is never read as nothing there.
    await listing(installation, { [CONTAINERS.replace("docker-ps-", "docker-fail-")]: "" });
    const failed = await installation.run(REFUSE);
    expect(failed.code).not.toBe(0);
    expect(failed.output).toContain(
      "Docker could not list project ekklesia-main_backup's containers or networks; nothing was changed.",
    );
  });
});
