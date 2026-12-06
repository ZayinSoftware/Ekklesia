import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The installer's storage-encryption inspection and its transitions (ADR 0102 §16, slice S10c), with
 * Docker, the host's identity and storage-encryption.sh stubbed: which storage it judges as this
 * host's, how a void verification is kept for good, and that no interruption leaves an earlier result
 * in the report. The report builder's own rules are proved by tests/storage-encryption-report.test.ts,
 * the probe on a real kernel and a real Docker by scripts/test-storage-encryption-host.sh, and the
 * whole installer by scripts/test-installer.sh.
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
const OTHER_INSTALLATION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const HOST = `sha256:${"d".repeat(64)}`;
const OTHER_HOST = `sha256:${"e".repeat(64)}`;
const DISK = `sha256:${"a".repeat(64)}`;
const OTHER_DISK = `sha256:${"b".repeat(64)}`;
const SWAP = `sha256:${"c".repeat(64)}`;
// The report with nothing of storage encryption in it: since S6a, every report also has its backups
// section, which says nothing is configured here.
const EMPTY_REPORT =
  '{"format":"ekklesia-installation-report","version":1,"backups":{"destination":"not-configured"}}';
const PROJECT = "ekklesia-main";
const VOLUMES = [`${PROJECT}_postgres-data`, `${PROJECT}_object-storage-data`];
const POSTGRES_IMAGE = `postgres:18.4-alpine3.24@sha256:${"f".repeat(64)}`;

/** storage-encryption.sh's output, every location judged and on DISK unless given. */
function check(
  locations: Readonly<Record<string, readonly [string, string, string]>> = {},
  host = "virtualization=vm\tcontainer=no",
): string {
  const all: Record<string, readonly [string, string, string]> = {
    docker: ["cannot-be-confirmed", "virtual-machine", DISK],
    configuration: ["cannot-be-confirmed", "virtual-machine", DISK],
    data: ["cannot-be-confirmed", "virtual-machine", DISK],
    "audit-key": ["cannot-be-confirmed", "virtual-machine", DISK],
    swap: ["detected", "swap-off", SWAP],
    ...locations,
  };
  const lines = ["format\tekklesia-storage-encryption\t1", `host\t${host}`];
  for (const [id, [result, detail, identity]] of Object.entries(all)) {
    lines.push(`evidence\t${id}\tfound`, `location\t${id}\t${result}\t${detail}\t${identity}`);
  }
  lines.push("summary\tcannot-be-confirmed");
  return `${lines.join("\n")}\n`;
}

function recorded(
  id: string,
  identity = DISK,
  options: { state?: string; installation?: string; host?: string; at?: string } = {},
): string {
  return [
    id,
    options.state ?? "recorded",
    options.installation ?? INSTALLATION,
    options.host ?? HOST,
    identity,
    options.at ?? "2026-01-01T00:00:00Z",
    "A. Operator",
    "Encryption at rest is on in the hypervisor's console",
  ].join("\t");
}

/**
 * An installation's directories, an installer whose Docker, host identity and check are stubbed by
 * files under `fake/`, and its own copy of the report builder.
 */
class Installation {
  private constructor(readonly work: string) {}

  static async create(): Promise<Installation> {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-storage-encryption-"));
    scratch.push(work);
    const lines = (await readFile(installerFile, "utf8")).split("\n");
    while (lines.at(-1) === "") lines.pop();
    expect(lines.at(-1)).toBe('main "$@"');
    await writeFile(path.join(work, "installer.sh"), `${lines.slice(0, -1).join("\n")}\n`);
    for (const directory of [
      "etc/audit-key",
      "state/report",
      "scripts",
      "checkout/deploy",
      "fake",
      ...VOLUMES.map((volume) => `docker/volumes/${volume}/_data`),
      ...VOLUMES.map((volume) => `elsewhere/volumes/${volume}/_data`),
    ]) {
      await mkdir(path.join(work, directory), { recursive: true });
    }
    await copyFile(renderer, path.join(work, "scripts", "storage-encryption-report.sh"));
    await writeFile(
      path.join(work, "scripts", "storage-encryption.sh"),
      `printf '%s\\n' "$*" >>${JSON.stringify(path.join(work, "check-runs"))}\ncat ${JSON.stringify(path.join(work, "fake", "check"))}\n`,
    );
    await writeFile(
      path.join(work, "checkout", "deploy", "compose.yaml"),
      `services:\n  postgres:\n    image: ${POSTGRES_IMAGE}\n`,
    );
    await writeFile(
      path.join(work, "state", "installation.json"),
      '{\n  "format": 1,\n  "storageEncryption": null,\n  "steps": []\n}\n',
    );
    const installation = new Installation(work);
    await installation.fake("host", HOST);
    await installation.fake("check", check());
    await installation.fake("root", path.join(work, "docker"));
    await installation.fake("daemon-root", path.join(work, "docker"));
    await installation.fake("driver", "local");
    await installation.fake("options", "null");
    return installation;
  }

  /** Sets what a stub answers: `boot-id` (the daemon's kernel; this one's when absent), `daemon-etc`
   * (the directory a container sees at the configuration's path), `bind-fails` (a directory the daemon
   * cannot mount), `root`
   * (Docker's data root, as the daemon says), `daemon-root` (the directory a container sees there),
   * `driver`, `options`, `mountpoint` (when not where the data root says), `volume-missing` (a volume
   * Docker cannot find), `run-fails`, `stat-fails`,
   * `host` (host_identity), `check` (storage-encryption.sh's output). */
  async fake(name: string, value: string): Promise<void> {
    await writeFile(path.join(this.work, "fake", name), value);
  }

  async unfake(name: string): Promise<void> {
    await rm(path.join(this.work, "fake", name), { force: true });
  }

  /** Runs a script with the installer's functions loaded and the stubs in place. */
  async run(
    script: string,
    fault?: string,
  ): Promise<{ code: number | null; signal: string | null; output: string }> {
    const work = JSON.stringify(this.work);
    const preamble = [
      `source ${JSON.stringify(path.join(this.work, "installer.sh"))}`,
      `WORK=${work}`,
      'etc_root="$WORK"; etc_directory="$WORK/etc"; state_directory="$WORK/state"',
      `instance=main; project=${PROJECT}; install_id=${INSTALLATION}`,
      'checkout="$WORK/checkout"; scripts_directory="$WORK/scripts"',
      `EKKLESIA_INSTALL_FAULT=${JSON.stringify(fault ?? "")}`,
      // As main sets it: a descriptor every child has closed.
      "operator_input=0",
      "chown() { :; }",
      'ensure_directory() { mkdir -p -- "$3"; }',
      'host_identity() { cat "$WORK/fake/host"; }',
      "require_root() { :; }; take_lock() { :; }; owned_directory() { :; }",
      `installation_id() { printf '%s' "$install_id"; }`,
      'set_installation_id() { install_id="$1"; }',
      'fake() { cat "$WORK/fake/$1"; }',
      "docker() {",
      '  printf \'%s\\n\' "$*" >>"$WORK/docker-calls"',
      '  case "$1" in',
      "  run)",
      '    [[ ! -e "$WORK/fake/run-fails" ]] || return 125',
      '    case " $* " in',
      '    *" --entrypoint cat "*) if [[ -e "$WORK/fake/boot-id" ]]; then fake boot-id; else cat /proc/sys/kernel/random/boot_id; fi ;;',
      // The installation's own directories, as the daemon sees them: each bind mount's source, or
      // what `daemon-etc` names in place of the configuration's.
      '    *" --entrypoint sh "*)',
      '      [[ ! -e "$WORK/fake/bind-fails" ]] || return 125',
      "      local a source",
      '      for a in "$@"; do',
      '        [[ "$a" == type=bind,source=*,target=/directory-*,readonly ]] || continue',
      '        source="${a#type=bind,source=}"; source="${source%,target=*}"',
      '        [[ ! -e "$WORK/fake/daemon-etc" || "$source" != "$WORK/etc" ]] || source="$(fake daemon-etc)"',
      "        stat -L -c '%d:%i' \"$source\" || return 1",
      "      done ;;",
      '    *" --entrypoint stat "*)',
      '      [[ ! -e "$WORK/fake/stat-fails" ]] || return 1',
      `      stat -c '%d:%i' "$(fake daemon-root)" "$(fake daemon-root)/volumes/${VOLUMES[0]}/_data" "$(fake daemon-root)/volumes/${VOLUMES[1]}/_data" ;;`,
      "    *) return 125 ;;",
      "    esac ;;",
      "  info) fake root ;;",
      "  volume)",
      '    local name="${*: -1}" mountpoint',
      '    [[ ! -e "$WORK/fake/volume-missing" || "$name" != "$(fake volume-missing)" ]] || return 1',
      '    mountpoint="$(fake root)/volumes/${name}/_data"',
      '    [[ ! -e "$WORK/fake/mountpoint" ]] || mountpoint="$(fake mountpoint)"',
      '    printf \'%s\\t%s\\t%s\\n\' "$(fake driver)" "$(fake options)" "$mountpoint" ;;',
      "  *) return 1 ;;",
      "  esac",
      "}",
    ].join("\n");
    try {
      const { stdout, stderr } = await execFileAsync("bash", ["-c", `${preamble}\n${script}`], {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      });
      return { code: 0, signal: null, output: stdout + stderr };
    } catch (error) {
      const failure = error as {
        code?: number | null;
        signal?: string | null;
        stdout?: string;
        stderr?: string;
      };
      return {
        code: failure.code ?? null,
        signal: failure.signal ?? null,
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

  async report(): Promise<string> {
    return ((await this.read("state/report/installation-report.json")) ?? "").trim();
  }

  /** Each location's result in the report; empty when it says nothing of storage encryption. */
  async results(): Promise<Record<string, string>> {
    const report = JSON.parse(await this.report()) as {
      storageEncryption?: { locations: { id: string; result: string; detail: string }[] };
    };
    return Object.fromEntries(
      (report.storageEncryption?.locations ?? []).map((entry) => [entry.id, entry.result]),
    );
  }

  async recordSection(): Promise<unknown> {
    return (
      JSON.parse((await this.read("state/installation.json")) ?? "") as {
        storageEncryption: unknown;
      }
    ).storageEncryption;
  }

  async verifications(): Promise<string[]> {
    return ((await this.read("etc/storage-encryption.verifications")) ?? "")
      .split("\n")
      .filter((line) => line !== "");
  }

  async plant(...lines: string[]): Promise<void> {
    await writeFile(
      path.join(this.work, "etc", "storage-encryption.verifications"),
      `${lines.join("\n")}\n`,
    );
  }

  async inspectionHeader(): Promise<string[]> {
    return ((await this.read("state/storage-encryption.inspection")) ?? "")
      .split("\n")
      .filter((line) => !/^(?:format|host\t|evidence|location|summary)/u.test(line) && line !== "");
  }
}

const INSPECT = "inspect_and_report_storage_encryption";
const CONFIRM_DATA =
  'confirm_subject=storage-encryption; confirm_location=data; confirm_by="A. Operator"; confirm_how="Encryption at rest is on in the hypervisor\'s console"; confirm_replace=0; confirm_revoke=0';

describe("which storage the installer judges as this host's", () => {
  it("judges Docker's storage when a container sees this host's very directories", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      'probe_docker_storage; printf "%s|%s|%s\\n" "$docker_daemon" "$docker_exclusion" "${docker_paths[*]}"',
    );
    const root = path.join(installation.work, "docker");
    expect(result).toEqual({
      code: 0,
      signal: null,
      output: `this-host||${root} ${VOLUMES.map((volume) => `${root}/volumes/${volume}/_data`).join(" ")}\n`,
    });
    // The probes read only what they are given: no network, no capability, nothing writable, never
    // pulled, removed.
    const runs = ((await installation.read("docker-calls")) ?? "")
      .split("\n")
      .filter((line) => line.startsWith("run "));
    // The kernel, the installation's own directories (probe_docker_locality, shared with PROXY=other's
    // check), then Docker's storage.
    expect(runs).toHaveLength(3);
    for (const run of runs) {
      expect(run).toMatch(
        /^run --rm --pull never --network none --read-only --cap-drop ALL --security-opt no-new-privileges --label org\.ekklesia\.install\.instance=main /u,
      );
      expect(run).toContain(POSTGRES_IMAGE);
    }
    expect(runs[0]).toContain("--entrypoint cat");
    expect(runs[1]).toContain(
      `--mount type=bind,source=${installation.work}/etc,target=/directory-1,readonly --mount type=bind,source=${installation.work}/state,target=/directory-2,readonly --entrypoint sh`,
    );
    // Only directories are looked at: no file is written for this probe.
    expect(runs[1]).not.toContain("/probe");
    expect(runs[2]).toContain(`-v ${root}:/docker-root:ro`);
    for (const [index, volume] of VOLUMES.entries()) {
      expect(runs[2]).toContain(
        `--mount type=volume,source=${volume},target=/volume-${index + 1},readonly,volume-nocopy`,
      );
    }

    await installation.fake("check", check());
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect(await installation.read("check-runs")).toBe(
      `${[root, ...VOLUMES.map((volume) => `${root}/volumes/${volume}/_data`)]
        .map((p) => `--location docker ${p}`)
        .join(
          " ",
        )} --location configuration ${installation.work}/etc --location data ${installation.work}/state --location audit-key ${installation.work}/etc/audit-key\n`,
    );
    expect(await installation.inspectionHeader()).toEqual([
      expect.stringMatching(/^inspected \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u),
      `installation ${INSTALLATION}`,
      `host ${HOST}`,
    ]);
    expect((await installation.results()).docker).toBe("cannot-be-confirmed");
  });

  it("inspects nothing when Docker's daemon runs on another kernel, sees other directories at the installation's paths, or where it runs cannot be found out", async () => {
    for (const [setting, daemon, exclusion] of [
      ["boot-id", "elsewhere", "unsupported"],
      // This kernel, but other storage at the configuration's path: the installation's files are not
      // what this host has there.
      ["daemon-etc", "elsewhere", "unsupported"],
      ["run-fails", "unknown", "detection-failed"],
      ["bind-fails", "unknown", "detection-failed"],
    ] as const) {
      const installation = await Installation.create();
      await installation.fake(
        setting,
        setting === "daemon-etc"
          ? path.join(installation.work, "elsewhere")
          : "0b5e1c4a-3f2d-4e6b-9a8c-7d6e5f4a3b2c",
      );
      const probe = await installation.run(
        'probe_docker_storage; printf "%s|%s|%s\\n" "$docker_daemon" "$docker_exclusion" "${docker_paths[*]}"',
      );
      expect(probe.output, setting).toBe(`${daemon}|${exclusion}|\n`);
      expect((await installation.run(INSPECT)).code, setting).toBe(0);
      // This host's directories, however alike, are never reported as the daemon's storage.
      expect(await installation.exists("check-runs"), setting).toBe(false);
      expect((await installation.inspectionHeader()).slice(3), setting).toEqual(
        ["docker", "configuration", "data", "audit-key", "swap"].map(
          (id) => `excluded\t${id}\t${exclusion}`,
        ),
      );
      const report = JSON.parse(await installation.report()) as {
        storageEncryption: { locations: { id: string; result: string; detail: string }[] };
      };
      for (const entry of report.storageEncryption.locations.slice(0, 5)) {
        expect(entry, setting).toEqual({
          id: entry.id,
          result: "cannot-be-confirmed",
          detail: exclusion,
        });
      }
    }
  });

  it("excludes Docker's storage when a volume is kept elsewhere, or a container sees other directories", async () => {
    const cases: Record<string, [string, string, string | undefined]> = {
      "another driver": ["driver", "nfs-plugin", "unsupported"],
      "the local driver with options": [
        "options",
        '{"device":"server:/export","o":"addr=192.0.2.1","type":"nfs"}',
        "unsupported",
      ],
      "a mountpoint outside the data root": ["mountpoint", "/srv/elsewhere/_data", "unsupported"],
      // The daemon's data root has this host's path, but is other storage.
      "directories that only share their paths": ["daemon-root", "elsewhere", "unsupported"],
      "a data root that is not here": ["root", "/nonexistent/docker", "unsupported"],
      "a container that cannot look": ["stat-fails", "", "detection-failed"],
      "a volume Docker cannot find": ["volume-missing", VOLUMES[1] ?? "", "detection-failed"],
    };
    for (const [name, [setting, value, exclusion]] of Object.entries(cases)) {
      const installation = await Installation.create();
      await installation.fake(
        setting,
        setting === "daemon-root" ? path.join(installation.work, value) : value,
      );
      if (setting === "root") {
        await installation.fake("daemon-root", path.join(installation.work, "docker"));
      }
      const probe = await installation.run(
        'probe_docker_storage; printf "%s|%s|%s\\n" "$docker_daemon" "$docker_exclusion" "${docker_paths[*]}"',
      );
      expect(probe.output, name).toBe(`this-host|${exclusion}|\n`);
      expect((await installation.run(INSPECT)).code, name).toBe(0);
      // The rest of this host is still inspected; Docker's storage is not.
      expect(await installation.read("check-runs"), name).toBe(
        `--location configuration ${installation.work}/etc --location data ${installation.work}/state --location audit-key ${installation.work}/etc/audit-key\n`,
      );
      expect((await installation.inspectionHeader()).slice(3), name).toEqual([
        `excluded\tdocker\t${exclusion}`,
      ]);
      expect(await installation.results(), name).toMatchObject({
        docker: "cannot-be-confirmed",
        data: "cannot-be-confirmed",
      });
    }
  });

  it("never lets a verification stand over storage it excluded, nor records one", async () => {
    const installation = await Installation.create();
    await installation.plant(recorded("docker"));
    await installation.fake("driver", "nfs-plugin");
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect((await installation.results()).docker).toBe("cannot-be-confirmed");
    // Not judged, so neither applied nor voided.
    expect(await installation.verifications()).toEqual([recorded("docker")]);

    const refused = await installation.run(
      `${CONFIRM_DATA}; confirm_location=docker; confirm_replace=1; command_confirm`,
    );
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("could not be proved to be this host's");
    expect(refused.output).toContain("nothing was recorded.");
    expect(await installation.verifications()).toEqual([recorded("docker")]);
    expect(await installation.exists("state/storage-encryption.pending")).toBe(false);
  });
});

describe("an operator's verification, once void", () => {
  it("stays void when the storage it was recorded against returns, until it is replaced", async () => {
    const installation = await Installation.create();
    await installation.plant(recorded("data"));
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect((await installation.results()).data).toBe("independently-verified");

    await installation.fake(
      "check",
      check({ data: ["cannot-be-confirmed", "virtual-machine", OTHER_DISK] }),
    );
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect((await installation.results()).data).toBe("cannot-be-confirmed");
    expect(await installation.verifications()).toEqual([
      recorded("data", DISK, { state: "void-storage" }),
    ]);

    await installation.fake("check", check());
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect((await installation.results()).data).toBe("cannot-be-confirmed");
    expect(await installation.verifications()).toEqual([
      recorded("data", DISK, { state: "void-storage" }),
    ]);
    const status = await installation.run("storage_encryption_status");
    expect(status.output).toContain(
      "Verification of data by A. Operator, recorded 2026-01-01T00:00:00Z: void: the storage under it changed",
    );
    expect(status.output).toContain("only a new one replaces it");

    // Never replaced without asking; replaced in person, it applies again.
    const unasked = await installation.run(`${CONFIRM_DATA}; command_confirm`);
    expect(unasked.code).toBe(1);
    expect(unasked.output).toContain("already recorded, void or not");
    expect(await installation.verifications()).toEqual([
      recorded("data", DISK, { state: "void-storage" }),
    ]);
    const replaced = await installation.run(`${CONFIRM_DATA}; confirm_replace=1; command_confirm`);
    expect(replaced.code).toBe(0);
    expect(replaced.output).toContain("Recorded: data is independently verified by A. Operator");
    const lines = await installation.verifications();
    expect(lines).toHaveLength(1);
    expect(lines[0]?.split("\t").slice(0, 5)).toEqual([
      "data",
      "recorded",
      INSTALLATION,
      HOST,
      DISK,
    ]);
    expect((await installation.results()).data).toBe("independently-verified");
  });

  it("is bound to this host and this installation, and stays void when either returns", async () => {
    const installation = await Installation.create();
    await installation.plant(recorded("data"), recorded("configuration"));
    await installation.fake("host", OTHER_HOST);
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect(await installation.verifications()).toEqual([
      recorded("data", DISK, { state: "void-host" }),
      recorded("configuration", DISK, { state: "void-host" }),
    ]);
    await installation.fake("host", HOST);
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect(await installation.results()).toMatchObject({
      data: "cannot-be-confirmed",
      configuration: "cannot-be-confirmed",
    });

    const copied = await Installation.create();
    await copied.plant(recorded("data", DISK, { installation: OTHER_INSTALLATION }));
    expect((await copied.run(INSPECT)).code).toBe(0);
    expect(await copied.verifications()).toEqual([
      recorded("data", DISK, { installation: OTHER_INSTALLATION, state: "void-installation" }),
    ]);
    expect((await copied.results()).data).toBe("cannot-be-confirmed");
  });

  it("is never recorded on a host without a stable identity", async () => {
    const installation = await Installation.create();
    await installation.fake("host", "unstable");
    const refused = await installation.run(`${CONFIRM_DATA}; command_confirm`);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain("this host has no stable identity");
    expect(await installation.verifications()).toEqual([]);
    expect(await installation.exists("state/storage-encryption.pending")).toBe(false);
    expect((await installation.results()).data).toBe("cannot-be-confirmed");
  });

  it("is voided for good, every one, by a restore or a recovery", async () => {
    for (const reason of ["restore", "recovery"]) {
      const installation = await Installation.create();
      await installation.plant(recorded("data"), recorded("configuration"), "anything");
      expect((await installation.run(INSPECT)).code).toBe(0);
      expect((await installation.results()).data).toBe("independently-verified");
      expect((await installation.run(`void_storage_attestations ${reason}`)).code).toBe(0);
      expect(await installation.verifications()).toEqual([
        recorded("data", DISK, { state: `void-${reason}` }),
        recorded("configuration", DISK, { state: `void-${reason}` }),
        "anything",
      ]);
      expect(await installation.results()).toMatchObject({
        data: "cannot-be-confirmed",
        configuration: "cannot-be-confirmed",
      });
      expect((await installation.run(INSPECT)).code).toBe(0);
      expect((await installation.results()).data).toBe("cannot-be-confirmed");
    }
  });
});

describe("a transition, interrupted", () => {
  /** An installation whose report holds an applied verification of `data`. */
  async function confirmed(): Promise<Installation> {
    const installation = await Installation.create();
    await installation.plant(recorded("data"));
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect((await installation.results()).data).toBe("independently-verified");
    expect(await installation.recordSection()).toMatchObject({ summary: "cannot-be-confirmed" });
    return installation;
  }

  async function expectFailClosed(installation: Installation, name: string): Promise<void> {
    expect(await installation.report(), name).toBe(EMPTY_REPORT);
    expect(await installation.exists("state/storage-encryption.pending"), name).toBe(true);
    expect(await installation.recordSection(), name).toBeNull();
    const status = await installation.run("storage_encryption_status");
    expect(status.output, name).toContain("a change to what is reported was interrupted");
    expect(status.output, name).not.toContain("operator-confirmed");
  }

  it("leaves no earlier result in the report, at any point of an install run's inspection", async () => {
    for (const point of ["inspected", "verified"]) {
      const installation = await confirmed();
      const killed = await installation.run(INSPECT, `storage-encryption:${point}`);
      expect(killed.signal, point).toBe("SIGKILL");
      await expectFailClosed(installation, point);
      // The next run completes it.
      expect((await installation.run(INSPECT)).code, point).toBe(0);
      expect(await installation.exists("state/storage-encryption.pending"), point).toBe(false);
      expect((await installation.results()).data, point).toBe("independently-verified");
    }
    // Killed once the report is written, the report holds this inspection, never an earlier one.
    const installation = await confirmed();
    await installation.fake(
      "check",
      check({ data: ["cannot-be-confirmed", "virtual-machine", OTHER_DISK] }),
    );
    const killed = await installation.run(INSPECT, "storage-encryption:reported");
    expect(killed.signal).toBe("SIGKILL");
    expect((await installation.results()).data).toBe("cannot-be-confirmed");
    expect(await installation.recordSection()).toBeNull();
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect(await installation.recordSection()).toMatchObject({
      verifications: [expect.objectContaining({ location: "data", state: "void-storage" })],
    });
  });

  it("keeps the void an interrupted inspection found, even when the earlier storage is back", async () => {
    const installation = await confirmed();
    await installation.fake(
      "check",
      check({ data: ["cannot-be-confirmed", "virtual-machine", OTHER_DISK] }),
    );
    // Killed after the inspection that found other storage, before its void was kept.
    expect((await installation.run(INSPECT, "storage-encryption:inspected")).signal).toBe(
      "SIGKILL",
    );
    expect(await installation.verifications()).toEqual([recorded("data")]);
    await installation.fake("check", check());
    expect((await installation.run(INSPECT)).code).toBe(0);
    expect(await installation.verifications()).toEqual([
      recorded("data", DISK, { state: "void-storage" }),
    ]);
    expect((await installation.results()).data).toBe("cannot-be-confirmed");
  });

  it("never leaves a revoked verification in the report", async () => {
    for (const point of ["verified", "reported"]) {
      const installation = await confirmed();
      const killed = await installation.run(
        "confirm_subject=storage-encryption; confirm_location=data; confirm_by=; confirm_how=; confirm_replace=0; confirm_revoke=1; command_confirm",
        `storage-encryption:${point}`,
      );
      expect(killed.signal, point).toBe("SIGKILL");
      expect(await installation.verifications(), point).toEqual([]);
      expect((await installation.results()).data ?? "none", point).not.toBe(
        "independently-verified",
      );
      expect(await installation.exists("state/storage-encryption.pending"), point).toBe(true);
      expect(await installation.recordSection(), point).toBeNull();
      expect((await installation.run(INSPECT)).code, point).toBe(0);
      expect((await installation.results()).data, point).toBe("cannot-be-confirmed");
    }
  });

  it("never reports an attestation, or an earlier result, while confirm is under way", async () => {
    for (const point of ["inspected", "verified"]) {
      const installation = await confirmed();
      const killed = await installation.run(
        `${CONFIRM_DATA}; confirm_replace=1; command_confirm`,
        `storage-encryption:${point}`,
      );
      expect(killed.signal, point).toBe("SIGKILL");
      await expectFailClosed(installation, point);
      expect((await installation.run(INSPECT)).code, point).toBe(0);
      expect(await installation.exists("state/storage-encryption.pending"), point).toBe(false);
    }
  });

  it("is completed by confirm too, and never by Compose's step alone", async () => {
    const installation = await confirmed();
    expect((await installation.run(INSPECT, "storage-encryption:inspected")).signal).toBe(
      "SIGKILL",
    );
    // The compose step only makes sure there is a report to mount.
    expect((await installation.run("ensure_installation_report")).code).toBe(0);
    expect(await installation.report()).toBe(EMPTY_REPORT);
    const replaced = await installation.run(`${CONFIRM_DATA}; confirm_replace=1; command_confirm`);
    expect(replaced.code).toBe(0);
    expect(await installation.exists("state/storage-encryption.pending")).toBe(false);
    expect((await installation.results()).data).toBe("independently-verified");
  });
});
