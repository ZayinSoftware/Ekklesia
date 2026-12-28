import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The installer's side of the guided setup (`deploy/ekklesia-setup`, ADR 0135 §3): what a request does,
 * what the page is told, and what is left when setup has closed. Docker and systemd are faked: the
 * request reader is the real program without its container, a unit is a line in a file, and the
 * installer is a script that says what a test tells it to.
 */
const checkout = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PASSWORD = "seven quiet 'lanterns' $(id) \\ ü";
let work: string;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "ekklesia-installer-setup-"));
  await mkdir(path.join(work, "run", "door"), { recursive: true });
  await mkdir(path.join(work, "home"));
  await mkdir(path.join(work, "units"));
  await writeFile(path.join(work, "run", "address"), "192.168.1.20\n");
  await writeFile(path.join(work, "run", "image"), "ekklesia-setup:test\n");
  await writeFile(path.join(work, "run", "release"), "0.2.12\n");
  await state("stage=start");
  await installer("exit 3");
});
afterEach(() => rm(work, { force: true, recursive: true }));

const state = (...lines: string[]) =>
  writeFile(path.join(work, "home", "state"), `${lines.join("\n")}\n`);

/** What the installer does this time. Its arguments and its standard input are kept. */
async function installer(...lines: string[]): Promise<void> {
  const file = path.join(work, "ekklesia-install");
  await writeFile(
    file,
    [
      "#!/bin/bash",
      `printf '%s\\n' "$*" >"${work}/installer-arguments"`,
      `cat >"${work}/installer-input"`,
      ...lines,
      "",
    ].join("\n"),
  );
  await chmod(file, 0o755);
}

const FAKES = `
setup_run="$WORK/run" setup_home="$WORK/home" setup_units="$WORK/units"
setup_installer="$WORK/ekklesia-install"
require_root() { :; }
chown() { :; }
sync() { :; }
docker() {
  case "$1" in
  run) node "$checkout/apps/setup/src/read-request.ts" ;;
  *) : ;;
  esac
}
systemctl() {
  case "$1" in
  show) cat "$WORK/work-unit" 2>/dev/null || echo inactive ;;
  *) printf 'systemctl %s\\n' "$*" >>"$WORK/did" ;;
  esac
}
systemd-run() { printf 'systemd-run %s\\n' "$*" >>"$WORK/did"; }
# The installation these tests have: what its records say, in one file.
resolve_setup_instance() { etc_directory="$WORK/etc"; }
recorded_network() { marker_get "$WORK/network" "$1"; }
# What the church's network answers when it is asked for names.
names_on_network() {
  printf '%s\\n' "$*" >"$WORK/names-asked"
  [[ ! -f "$WORK/no-network" ]] || return 1
  [[ ! -f "$WORK/names" ]] || cat "$WORK/names"
}
exec {operator_input}<&0 </dev/null
`;

/** Runs one of the program's own commands. */
function run(command: string, input = ""): Promise<{ code: number; err: string; out: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      "bash",
      [
        "-c",
        // The installer keeps nothing of its caller's environment but what it knows.
        `source "${checkout}/deploy/ekklesia-setup"\nWORK="${work}"\n${FAKES}\nresolve_setup_instance\n${command}`,
      ],
      { env: { HOME: work, PATH: process.env.PATH, TMPDIR: work } },
      (error, out, err) => resolve({ code: Number(error?.code ?? 0), err, out }),
    );
    child.stdin?.end(input);
  });
}

async function ask(request: unknown): Promise<unknown> {
  const line = typeof request === "string" ? request : JSON.stringify(request);
  const { err, out } = await run("command_request", `${line}\n`);
  expect(out.split("\n").length, err).toBe(2);
  return JSON.parse(out);
}
const read = (file: string) => readFile(path.join(work, file), "utf8").catch(() => "");
const shown = async () => JSON.parse(await read("run/door/state.json"));
const did = async () => (await read("did")).trim().split("\n").filter(Boolean);

/** Every file there is, with what it holds. */
async function everything(): Promise<string> {
  const names = await readdir(work, { recursive: true });
  const texts = await Promise.all(names.map((name) => read(name)));
  return names.map((name, index) => `${name}\n${texts[index]}`).join("\n");
}

const TRIAL = { ask: "install", reach: "trial" };
const START = "systemctl start --no-block ekklesia-setup-work.service";

describe("a request", () => {
  it("to install keeps the answers, starts the work, and shows it", async () => {
    expect(await ask(TRIAL)).toEqual({ ok: true });
    expect((await read("home/answers")).trim().split("\n").sort()).toEqual([
      "ADDRESS_ONLY=yes",
      "BACKUP_SHARE=later",
      "COMPOSITION=release",
      "CONFIRM_MIGRATIONS=yes",
      "INSTANCE=main",
      "LISTEN_ADDRESS=192.168.1.20",
      "OWNER_EMAIL=later",
      "PASSWORD_BREACH_CHECK=off",
      "RELEASE=0.2.12",
    ]);
    expect(await did()).toEqual(["systemctl reset-failed ekklesia-setup-work.service", START]);
    expect(await read("run/job")).toBe("install\n");
    expect(await shown()).toEqual({
      address: "https://192.168.1.20",
      job: "install",
      reach: "trial",
      stage: "working",
    });
  });

  it("to be opened only at church makes its two names, private and with no domain", async () => {
    const church = { ask: "install", name: "grace", reach: "church" };
    expect(await ask(church)).toEqual({ ok: true });
    expect((await read("home/answers")).trim().split("\n").sort()).toEqual([
      "ANNOUNCE=yes",
      "BACKUP_SHARE=later",
      "CERTIFICATES=private-ca",
      "COMPOSITION=release",
      "CONFIRM_MIGRATIONS=yes",
      "HOSTNAME=grace.local",
      "INSTANCE=main",
      "LISTEN_ADDRESS=192.168.1.20",
      "OWNER_EMAIL=later",
      "PASSWORD_BREACH_CHECK=off",
      "PRIVATE=yes",
      "PROXY=caddy",
      "RELEASE=0.2.12",
      "STORAGE_HOSTNAME=grace-files.local",
    ]);
    expect(await shown()).toMatchObject({
      address: "https://grace.local",
      reach: "church",
      stage: "working",
    });
    expect(await read("names-asked")).toBe(
      "ekklesia-setup:test 192.168.1.20 grace.local grace-files.local\n",
    );
  });

  it("with a name another device has asks for another, and has started nothing", async () => {
    const church = { ask: "install", name: "church", reach: "church" };
    await writeFile(path.join(work, "names"), "church-files.local 192.168.1.44\n");
    expect(await ask(church)).toEqual({ ok: false, problem: "name" });
    await writeFile(path.join(work, "no-network"), "");
    expect(await ask(church)).toEqual({ ok: false, problem: "server" });
    expect(await readdir(path.join(work, "home"))).toEqual(["state"]);
    expect(await did()).toEqual([]);
  });

  it("is refused when it is not the time for it, and changes nothing", async () => {
    const account = { ask: "account", email: "pat@example.org", password: PASSWORD };
    for (const [stage, requests] of [
      ["start", [account, { ask: "again" }, { ask: "certificate" }, { ask: "leave" }]],
      ["working", [TRIAL, account, { ask: "again" }, { ask: "certificate" }, { ask: "leave" }]],
      ["account", [TRIAL, { ask: "again" }, { ask: "certificate" }, { ask: "leave" }]],
      ["ready", [TRIAL, account, { ask: "again" }]],
    ] as const) {
      await state(`stage=${stage}`);
      for (const request of requests) {
        expect(await ask(request), `${stage} ${request.ask}`).toEqual({
          ok: false,
          problem: "stage",
        });
      }
    }
    expect(await did()).toEqual([]);
    expect(await readdir(path.join(work, "home"))).toEqual(["state"]);
  });

  it("waits for work that is still under way", async () => {
    await state("stage=stopped", "job=install");
    await writeFile(path.join(work, "work-unit"), "deactivating\n");
    expect(await ask({ ask: "again" })).toEqual({ ok: false, problem: "busy" });
    expect(await did()).toEqual([]);
  });

  it("that is not one is refused, and nothing it says is run or repeated", async () => {
    for (const line of [
      "",
      "{",
      "null",
      '{"ask":"run","command":"touch /tmp/x"}',
      '{"ask":"open"}',
      '{"ask":"install","reach":"trial","INSTANCE":"other"}',
      '{"ask":"install","reach":"$(id)"}',
      '{"ask":"install","reach":"church"}',
      '{"ask":"install","reach":"church","name":"$(id)"}',
      '{"ask":"install","reach":"church","name":"church.local"}',
      `{"ask":"account","email":"pat@example.org","password":"a\\nOWNER_EMAIL=other@example.org"}`,
    ]) {
      const { out } = await run("command_request", `${line}\n`);
      expect(out, line).toBe('{"ok":false,"problem":"request"}\n');
    }
    expect((await run("command_request")).out).toBe("");
    expect(await did()).toEqual([]);
  });

  it("for the first account keeps the password in memory alone", async () => {
    await ask(TRIAL);
    await state("stage=account");
    expect(await ask({ ask: "account", email: "pat@example", password: PASSWORD })).toEqual({
      ok: false,
      problem: "email",
    });
    expect(await ask({ ask: "account", email: "later", password: PASSWORD })).toEqual({
      ok: false,
      problem: "email",
    });
    expect(await ask({ ask: "account", email: "Pat@Example.org", password: PASSWORD })).toEqual({
      ok: true,
    });
    expect((await read("home/answers")).match(/^OWNER_EMAIL=.*$/gmu)).toEqual([
      "OWNER_EMAIL=pat@example.org",
    ]);
    expect(await read("run/password")).toBe(PASSWORD);
    expect((await stat(path.join(work, "run", "password"))).mode & 0o777).toBe(0o600);
    expect((await everything()).split(PASSWORD)).toHaveLength(2);
    expect(await read("run/job")).toBe("account\n");
  });

  it("for the certificate brings the public one, whole, and only where there is one", async () => {
    const PEM = await new Promise<string>((resolve) =>
      execFile(
        "openssl",
        [
          ..."req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=site -days 1".split(
            " ",
          ),
          "-keyout",
          path.join(work, "ca.key"),
        ],
        (_error, out) => resolve(out),
      ),
    );
    expect(PEM).toMatch(/^-----BEGIN CERTIFICATE-----/u);
    await writeFile(path.join(work, "ca.crt"), PEM);
    await state("stage=ready");
    const command = 'site_ca_to_trust() { printf "%s" "$WORK/ca.crt"; }; command_request';
    const certificate = async () => JSON.parse((await run(command, '{"ask":"certificate"}\n')).out);
    expect(await certificate()).toEqual({ ok: false, problem: "stage" });
    await writeFile(path.join(work, "network"), "certificates=private-ca\n");
    expect(await certificate()).toEqual({ certificate: PEM, ok: true });
    await writeFile(path.join(work, "ca.crt"), "damaged");
    expect(await certificate()).toEqual({ ok: false, problem: "server" });
  });

  it("to leave closes setup after its answer", async () => {
    await state("stage=ready");
    expect(await ask({ ask: "leave" })).toEqual({ ok: true });
    expect(await did()).toEqual([
      `systemd-run --quiet --collect --on-active=2 --timer-property=AccuracySec=100ms ${checkout}/deploy/ekklesia-setup close`,
    ]);
  });
});

describe("the work", () => {
  const start = async (job: string, ...lines: string[]) => {
    await ask(TRIAL);
    await writeFile(path.join(work, "run", "job"), `${job}\n`);
    await installer(...lines);
    const result = await run("command_work");
    expect(result.code, result.err).toBe(0);
    return shown();
  };

  it("follows the installer's steps, and asks for the account when only that is missing", async () => {
    const seen = `cp "${work}/run/door/state.json" "${work}/seen-$n"`;
    const after = await start(
      "install",
      `echo "==> [2/24] image: the release image"`,
      `sleep 0.3; n=1; ${seen}`,
      `echo "    ==> [3/24] modules: not a step, said by something else"`,
      `echo "==> [8/24] data-services: done, and verified again" >&2`,
      `sleep 0.3; n=2; ${seen}`,
      `mkdir -p "${work}/etc"; echo owner-email=later >"${work}/etc/first-use"`,
      "exit 3",
    );
    expect(JSON.parse(await read("seen-1")).step).toBe("image");
    expect(JSON.parse(await read("seen-2")).step).toBe("data-services");
    expect(after).toEqual({ address: "https://192.168.1.20", reach: "trial", stage: "account" });
    expect(await read("installer-arguments")).toBe(`install --answers ${work}/home/answers\n`);
  });

  it("hands the account's password on, on standard input, and forgets it", async () => {
    await writeFile(path.join(work, "run", "password"), PASSWORD);
    const after = await start(
      "account",
      `mkdir -p "${work}/etc"; echo owner-email=pat@example.org >"${work}/etc/first-use"`,
      "exit 0",
    );
    expect(await read("installer-input")).toBe(PASSWORD);
    expect(await readdir(path.join(work, "run"))).not.toContain("password");
    expect(after.stage).toBe("ready");
  });

  it("asks for the account again when its password was refused", async () => {
    await writeFile(path.join(work, "run", "password"), PASSWORD);
    const refused = [
      `echo "==> [22/24] owner: the initial owner"`,
      `echo "This password is commonly used. Choose another."`,
      `echo "ekklesia-install: the initial owner was not created (see above)." >&2`,
      "exit 1",
    ];
    expect(await start("account", ...refused)).toMatchObject({
      problem: "password",
      stage: "account",
    });
    expect(await readdir(path.join(work, "run"))).not.toContain("password");
  });

  it.each([
    ["", "checks"],
    ["image", "download"],
    ["migrations", "database"],
    ["services", "health"],
    ["ingress", "address"],
    ["backup-destination", "backups"],
    ["compose", "server"],
  ])("that stops at %s says so in a word the page knows (%s)", async (step, problem) => {
    const after = await start(
      "install",
      step === "" ? ":" : `echo "==> [2/24] ${step}: something"`,
      `echo "ekklesia-install: an earlier note"`,
      `echo 'ekklesia-install: //nas.church.example/backups at 192.168.1.40 said "no".' >&2`,
      "exit 1",
    );
    expect(after).toMatchObject({
      details: 'the backup place at this address said "no".',
      job: "install",
      problem,
      stage: "stopped",
    });
    // What the page is told is all of it: the rest is in root's own log.
    expect(await read("run/door/state.json")).not.toContain("nas.church");
  });

  it.each([
    [
      // What an install says of a name that is in use (resolve_announce).
      "another device on your network already answers for a name: hope.local at 192.168.1.44, hope-files.local at fd00:1:2::44. Choose another. Nothing was changed.",
      "another device on your network already answers for a name: this name at this address, this name at this address. Choose another. Nothing was changed.",
    ],
    [
      "https://www.hope.example.org/api at fe80::1c2d%eth0 is not files.hope.example.org.",
      "https://this name/api at this address is not this name.",
    ],
    ["Printer.LAN and my-nas.home.arpa: no answer.", "this name and this name: no answer."],
    [
      // What a helper needs stays.
      "https://registry-1.docker.io/v2/ gave no answer at 12:30:45, for 0.2.14 by answers.env.",
      "https://registry-1.docker.io/v2/ gave no answer at 12:30:45, for 0.2.14 by answers.env.",
    ],
  ])("leaves the network's and the church's names out of the details: %s", async (said, details) => {
    const after = await start(
      "install",
      `printf '%s\\n' HOSTNAME=hope.example.org STORAGE_HOSTNAME=files.hope.example.org >"${work}/home/answers"`,
      `echo 'ekklesia-install: ${said}' >&2`,
      "exit 1",
    );
    expect(after.details).toBe(details);
    expect(await read("home/state")).toContain(`details=${details}\n`);
    for (const file of ["home/state", "run/door/state.json"]) {
      expect(await read(file)).not.toMatch(/hope|nas|lan\b/iu);
    }
  });

  it("can go on after it was cut off", async () => {
    await ask(TRIAL);
    await run("command_stopped");
    expect(await shown()).toMatchObject({ problem: "interrupted", stage: "stopped" });
    expect(await ask({ ask: "again" })).toEqual({ ok: true });
    expect(await shown()).toEqual({
      address: "https://192.168.1.20",
      job: "install",
      reach: "trial",
      stage: "working",
    });
    // Once it has said how it went, its end changes nothing.
    await state("stage=account");
    await run("command_stopped");
    expect(await read("home/state")).toBe("stage=account\n");
  });

  it("shows only what can be shown", async () => {
    const text = 'a "quoted" \\ word\tand a bell\u0007';
    const result = await run(`setup_facts_set details '${text}'; setup_facts_set nonsense 1`);
    expect(result.code).toBe(1);
    expect((await shown()).details).toBe('a "quoted" \\ wordand a bell');
  });
});

describe("closing", () => {
  it("removes every unit and secret, and keeps an unfinished setup's answers", async () => {
    for (const unit of [
      "ekklesia-setup.socket",
      "ekklesia-setup@.service",
      "ekklesia-setup-connector.service",
      "ekklesia-setup-work.service",
      "ekklesia-setup-rest.timer",
      "ekklesia-setup-rest.service",
      "someone-elses.service",
    ]) {
      await writeFile(path.join(work, "units", unit), "");
    }
    await ask(TRIAL);
    const result = await run("command_close");
    expect(result.code, result.err).toBe(0);
    expect(await readdir(path.join(work, "units"))).toEqual(["someone-elses.service"]);
    expect((await did()).slice(2)).toEqual([
      "systemctl stop ekklesia-setup-connector.service ekklesia-setup.socket ekklesia-setup-rest.timer",
      "systemctl daemon-reload",
    ]);
    expect((await readdir(path.join(work, "home"))).sort()).toEqual(["answers", "state"]);
    expect(await readdir(work)).not.toContain("run");
  });

  it("leaves work under way alone, and what it needs", async () => {
    await writeFile(path.join(work, "units", "ekklesia-setup-work.service"), "");
    await writeFile(path.join(work, "work-unit"), "activating\n");
    expect((await run("command_close")).code).toBe(0);
    expect(await readdir(path.join(work, "units"))).toHaveLength(1);
    expect(await readdir(work)).toContain("run");
  });

  it("happens by itself after a day without use, never sooner and never during work", async () => {
    const closed = async () => {
      expect((await run("command_rest")).code).toBe(0);
      return !(await readdir(work)).includes("run");
    };
    const used = path.join(work, "run", "used");
    await writeFile(used, "");
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);
    await utimes(used, ago(23), ago(23));
    expect(await closed()).toBe(false);
    await utimes(used, ago(25), ago(25));
    await writeFile(path.join(work, "work-unit"), "active\n");
    expect(await closed()).toBe(false);
    await rm(path.join(work, "work-unit"));
    expect(await closed()).toBe(true);
  });

  it("starts over at a request, which is use", async () => {
    const used = path.join(work, "run", "used");
    const before = new Date(Date.now() - 90_000_000);
    await writeFile(used, "");
    await utimes(used, before, before);
    await ask(TRIAL);
    expect((await stat(used)).mtimeMs).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe("what the installer takes from the page", () => {
  /** Whose address the first account has, over the runs of one installation. */
  const OWNER = `
umask 077; mkdir -p "$etc_directory"; answers[PASSWORD_BREACH_CHECK]=off
PATH="$WORK/bin:$PATH"
database_state() { cat "$WORK/bootstrap" 2>/dev/null || echo none; }
breach_check_notice() { :; }
exec {lock_fd}</dev/null
write_file() { cat >"$1"; }
owner_step() { answers[OWNER_EMAIL]="$1"; resolve_first_use; write_first_use; act_owner; printf 'pending=%s\\n' "$owner_pending"; }
`;
  beforeEach(async () => {
    await mkdir(path.join(work, "bin"));
    const account = `printf 'account %s\\n' "\${*: -1}" >>"${work}/did"`;
    await writeFile(
      path.join(work, "bin", "docker"),
      `#!/bin/bash\n${account}\nexit "$(cat "${work}/refuses" 2>/dev/null || echo 0)"\n`,
      { mode: 0o755 },
    );
  });
  const recorded = async () => /^owner-email=(.*)$/mu.exec(await read("etc/first-use"))?.[1];

  it("is the first account's address last of all, and only one that has its account", async () => {
    const first = await run(`${OWNER}\nowner_step later`);
    expect(first.out, first.err).toContain("pending=1");
    expect(await did()).toEqual([]);
    expect(await recorded()).toBe("later");

    // The password was refused, so there is no account: the address is not kept, and may change.
    await writeFile(path.join(work, "refuses"), "4");
    expect((await run(`${OWNER}\nowner_step pat@example.og`)).code).not.toBe(0);
    expect(await recorded()).toBe("later");
    await rm(path.join(work, "refuses"));
    const made = await run(`${OWNER}\nowner_step pat@example.org`);
    expect(made.out, made.err).toContain("pending=0");
    expect(await did()).toEqual(["account pat@example.og", "account pat@example.org"]);
    expect(await recorded()).toBe("pat@example.org");

    // From then on it is the record it always was.
    await writeFile(path.join(work, "bootstrap"), "completed");
    expect((await run(`${OWNER}\nowner_step later`)).code).toBe(0);
    expect(await recorded()).toBe("pat@example.org");
    const other = await run(`${OWNER}\nowner_step chris@example.org`);
    expect(other.code).not.toBe(0);
    expect(other.err).toContain("OWNER_EMAIL differs from the address");
  });

  it("records the address of an account made just before a run was stopped", async () => {
    await run(`${OWNER}\nowner_step later`);
    await writeFile(path.join(work, "bootstrap"), "completed");
    await run(`${OWNER}\nowner_step pat@example.org`);
    expect(await did()).toEqual([]);
    expect(await recorded()).toBe("pat@example.org");
  });

  it("knows the same requests as the page and the connector", async () => {
    const source = await readFile(
      path.join(checkout, "packages", "setup-link", "src", "requests.ts"),
      "utf8",
    );
    const list = /^const REQUESTS[^=]*= \{\n(.*?)^\};/msu.exec(source)?.[1] ?? "";
    const names = Array.from(list.matchAll(/^ {2}"?([a-z-]+)"?: \{/gmu), (match) => match[1]);
    expect(names).toContain("install");
    expect((await run('printf "%s" "$REQUESTS"')).out.split(" ").sort()).toEqual(names.sort());
  });

  it("has a place in the page's progress for each of the installer's steps, in their order", async () => {
    const source = await readFile(
      path.join(checkout, "surfaces", "setup", "src", "progress.ts"),
      "utf8",
    );
    const list = /^const STEPS[^=]*= \[\n(.*?)^\];/msu.exec(source)?.[1] ?? "";
    const names = [...list.matchAll(/^ {2}\["([a-z-]+)", /gmu)].map(([, name]) => name);
    expect((await run('printf "%s" "${STEPS[*]}"')).out.split(" ")).toEqual(names);
  });

  it("is Docker Compose as Docker or Ubuntu packages it, from 2.24 on", async () => {
    const supported = async (version: string) =>
      (await run(`compose_version_supported "${version}"`)).code === 0;
    for (const version of ["2.24.0", "v2.40.3", "2.40.3+ds1-0ubuntu1~24.04.1", "5.0.0-rc.1"]) {
      expect(await supported(version), version).toBe(true);
    }
    for (const version of ["2.23.3", "1.29.2", "", "2.40.3; id", "~2.40.3"]) {
      expect(await supported(version), version).toBe(false);
    }
  });
});
