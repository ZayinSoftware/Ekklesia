import { createHmac } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The guided setup's acceptance runs (scripts/test-setup-servers.sh) need virtual machines, which this
 * suite has none of. What it can keep true is what they are run with, and that they can do nothing but run.
 */
const read = (file: string): Promise<string> => readFile(path.join(repositoryRoot, file), "utf8");

interface Workflow {
  jobs: Record<
    string,
    {
      permissions: Record<string, string>;
      steps: { if?: string; name?: string; run?: string; uses?: string }[];
      strategy: { matrix: { run: string } };
    }
  >;
  on: Record<string, unknown> & {
    workflow_dispatch: { inputs: { run: { default: string; options: string[] } } };
  };
  permissions: Record<string, string>;
}
const workflow = async (): Promise<Workflow> =>
  parse(await read(".github/workflows/setup-servers.yml")) as Workflow;

describe("the guided setup's acceptance runs", () => {
  it("go through every run that the script knows", async () => {
    const script = await read("scripts/test-setup-servers.sh");
    const known = /^case "\$\{1:-\}" in\n([a-z |]+)\) scenario=/mu.exec(script)?.[1];
    const { jobs, on } = await workflow();
    // Every night and for a pull request all of them, and by hand one alone, if one is asked for.
    const [, all] =
      /\|\| '(\[[^']+\])'\) \}\}$/u.exec(jobs.servers?.strategy.matrix.run ?? "") ?? [];
    expect(JSON.parse(all ?? "null")).toEqual(known?.split(" | "));
    expect(on.workflow_dispatch.inputs.run).toMatchObject({
      default: "all",
      options: ["all", ...(known?.split(" | ") ?? [])],
    });
    const told = spawnSync("bash", ["scripts/test-setup-servers.sh", "something-else"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });
    expect(told).toMatchObject({
      status: 2,
      stderr: expect.stringContaining("replace | move | upgrade | back"),
    });
  });

  it("run every night, by hand, and when they change themselves, with read access alone", async () => {
    const { jobs, on, permissions } = await workflow();
    expect(Object.keys(on).sort()).toEqual(["pull_request", "schedule", "workflow_dispatch"]);
    // No other pull request waits for them.
    const { paths } = on.pull_request as { paths: string[] };
    expect(paths).toContain("surfaces/setup/scripts/person.mjs");
    for (const own of paths) {
      expect(own).toMatch(/setup-(?:servers|release|lab)|(?:paper|person)\.mjs$/u);
    }
    expect(permissions).toEqual({});
    expect(Object.keys(jobs)).toEqual(["release", "servers"]);
    for (const { permissions: granted } of Object.values(jobs)) {
      expect(granted).toEqual({ contents: "read" });
    }
    expect(await read(".github/workflows/setup-servers.yml")).not.toMatch(/secrets\.|id-token/u);
  });

  it("take every tool from Ubuntu's own archive, and leave nothing behind (#204)", async () => {
    const steps = (await workflow()).jobs.servers?.steps ?? [];
    const lines = steps.flatMap(({ run = "" }) => run.split("\n"));
    const installs = lines.filter((line) => /\bapt-get\b/u.test(line));
    expect(installs).toHaveLength(2);
    for (const line of installs) {
      expect(line).toMatch(/^sudo apt-get "\$\{apt_sources\[@\]\}" (update|install) /u);
    }
    expect(steps.at(-1)).toMatchObject({ if: "always()", run: "bash scripts/ci-sweep.sh --job" });
  });

  it("start servers and storage from what is pinned, and name everything as this run's", async () => {
    const lab = await read("scripts/lib/setup-lab.sh");
    expect(lab).toMatch(
      /^lab_server_image=https:\/\/cloud-images\.ubuntu\.com\/releases\/\S+\/release-\d{8}\/\S+\.img$/mu,
    );
    expect(lab).toMatch(/^lab_server_digest=[0-9a-f]{64}$/mu);
    // What the stand-in for GitHub changes in a release's installer, and what is changed on the server that
    // is upgraded: each is one line of the shipped code.
    const once = async (file: string, line: RegExp) =>
      expect((await read(file)).match(line), `${file}: ${line}`).toHaveLength(1);
    await once("deploy/scripts/release-authorization.mjs", /^ {4}"--format",$/gmu);
    await once(
      "deploy/ekklesia-install",
      /^ {4}"\$\{options\[@\]\}" --entrypoint node "\$node_image" \/run\/release\//gmu,
    );
    // What is looked for on a server is in none of this repository's files, which a server has too.
    const typed = [
      ...`${lab}${await read("scripts/test-setup-servers.sh")}`.matchAll(/^.*password=.*$/gmu),
    ]
      .map(([line]) => line)
      .filter((line) => /\b(?:lab|lab_owner|later)_password=/u.test(line));
    expect(typed).toHaveLength(3);
    for (const line of typed) expect(line).toMatch(/ \$\(openssl rand -hex 4\)"$/u);
    expect(await read("scripts/setup-lab-storage.Dockerfile")).toMatch(
      /^FROM ubuntu:24\.04@sha256:[0-9a-f]{64}$/mu,
    );
    const made = [...lab.matchAll(/docker (?:run|build|network create) (?:[^\n]*\\\n)*[^\n]*/gu)];
    expect(made).toHaveLength(9);
    for (const [command] of made) {
      expect(command).toContain('--label "${EKKLESIA_CI_LABEL}=${lab_project}"');
    }
  });
});

/**
 * What the runs take for proven (scripts/lib/setup-lab-proofs.sh, and setup-lab-server.sh, which is asked
 * on the server). The server is a directory here, and what it says of itself is what these programs say.
 */
describe("what the runs take for proven", () => {
  let server = "";
  const secret = "harbor-lantern-nine-orbit";
  const code = "AB2C-DE3F";
  const files: Record<string, string> = {
    "etc/ekklesia/main/backup/compose.env": "",
    "etc/ekklesia/main/backup/credentials/data/key": "the-backups-own-long-password\n",
    "etc/ekklesia/main/env/ekklesia.env": `POSTGRES_PASSWORD="the-databases-own-password"\nS3_ACCESS_KEY=a-name-everybody-sees\n`,
    "var/lib/ekklesia/main/logs/services.log": "Started a-name-everybody-sees.\n",
    "var/lib/ekklesia/main/report/installation.json": "{}\n",
    "var/lib/ekklesia-setup/logs/start.log": "ready.\n",
    "run/ekklesia-setup/connector.json": `{"code":"${code}"}\n`,
    "tmp/nothing": "",
  };
  const services = [
    "ekklesia-main-api-1 running Up 2 minutes (healthy)",
    "ekklesia-main-audit-1 running Up 2 minutes (healthy)",
    "ekklesia-main-object-storage-1 running Up 2 minutes (healthy)",
    "ekklesia-main-postgres-1 running Up 2 minutes (healthy)",
    "ekklesia-main-routing-1 running Up 2 minutes (healthy)",
    "ekklesia-main-announce-1 running Up 2 minutes (healthy)",
    "ekklesia-main_backup-rest-server-1 running Up 2 minutes",
    "ekklesia-main-provision-1 exited Exited (0) 2 minutes ago",
  ];
  /** What each program there says, and how it ends. */
  const said = {
    args: "sshd",
    containers: services.join("\n"),
    doctor: "Result: READY WITH WARNINGS\nRequired checks passed: database.roles",
    journal: "Started.",
    listens: "tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:*",
    log: "Listening.",
    units:
      "ekklesia-main-0a1b2c3d-maintenance.service loaded inactive dead Scheduled maintenance of Ekklesia instance main",
  };
  const put = (file: string, content: string): void => {
    const at = path.join(server, file);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, content);
  };
  const program = (name: string, script: string): void => {
    put(`bin/${name}`, `#!/usr/bin/env bash\n${script}\n`);
    chmodSync(path.join(server, "bin", name), 0o755);
  };
  /** The programs, as `said` with these changes; `fails` are those that can't be asked. */
  const says = (changes: Partial<typeof said> = {}, fails: readonly string[] = []): void => {
    for (const [name, words] of Object.entries({ ...said, ...changes })) put(`said/${name}`, words);
    const answer = (name: string): string =>
      fails.includes(name) ? "exit 1" : `cat "${server}/said/${name}"; exit`;
    program("sleep", ":");
    program("ss", answer("listens"));
    program("ps", answer("args"));
    program("journalctl", answer("journal"));
    program("systemctl", answer("units"));
    program(
      "docker",
      [
        'case "$*" in',
        `"ps --all --quiet --no-trunc") echo 1 ;;`,
        `"ps --all --format {{.Names}}") ${fails.includes("containers") ? "exit 1" : `sed "s/ .*//" "${server}/said/containers"`} ;;`,
        `"ps "*) ${answer("containers")} ;;`,
        `"inspect --format {{range"*) printf "com.docker.compose.project.%s\\n" "config_files /a.yaml,/b.yaml" "working_dir /" "environment_file /compose.env" ;;`,
        `"inspect "*) echo "json-file /ekklesia-main-api-1" ;;`,
        `"logs "*) ${answer("log")} ;;`,
        `"compose --project-name ekklesia-main --project-directory / --env-file /compose.env --file /a.yaml --file /b.yaml run --rm "*) ${answer("doctor")} ;;`,
        "*) exit 99 ;;",
        "esac",
      ].join("\n"),
    );
  };
  /** Runs `script` with the proofs, and the laboratory's own words for this one server. */
  const prove = (script: string, reached = true): { output: string; status: number | null } => {
    const { status, stderr, stdout } = spawnSync(
      "bash",
      [
        "-c",
        [
          "set -Eeuo pipefail",
          "source scripts/lib/setup-lab-proofs.sh",
          'lab_fail() { echo "FAIL: $*"; exit 1; }',
          'pass() { echo "PASS: $*"; }',
          'lab_wait() { local what="$2" lab_said=""; shift 2; for _ in {1..5}; do ! "$@" || return 0; done; lab_fail "this didn\'t happen: ${what} (${lab_said})"; }',
          `lab_known() { printf '%s\\n' ${secret} ${code} ${code.replace("-", "")}; }`,
          reached
            ? 'lab_run() { PATH="$LAB_ROOT/bin:$PATH" bash -c "${2//\\/run\\/lab-known/$LAB_ROOT/run/lab-known}"; }'
            : "lab_run() { return 255; }",
          script,
        ].join("\n"),
      ],
      { cwd: repositoryRoot, encoding: "utf8", env: { ...process.env, LAB_ROOT: server } },
    );
    return { output: `${stdout}${stderr}`, status };
  };
  const is = (question: string, reached = true): string =>
    prove(
      `if is_${question} first; then echo yes; else echo "no: \${lab_said:-no answer}"; fi`,
      reached,
    ).output.trim();

  beforeEach(() => {
    server = mkdtempSync(path.join(tmpdir(), "ekklesia-lab-"));
    for (const [file, content] of Object.entries(files)) put(file, content);
    for (const store of [
      "etc/ekklesia/main/env",
      "etc/ekklesia/main/backup",
      "run/ekklesia-setup",
    ]) {
      chmodSync(path.join(server, store), 0o700);
    }
    says();
  });
  afterEach(() => rmSync(server, { force: true, recursive: true }));

  it("has setup closed only when the server was asked, and nothing of it is there", () => {
    expect(is("closed")).toBe("yes");
    expect(is("closed", false)).toBe("no: no answer");
    says({}, ["listens"]);
    expect(is("closed")).toBe("no: it can't be seen what listens");
    says({ listens: "" });
    expect(is("closed")).toBe("no: it can't be seen what listens");
    says({}, ["containers"]);
    expect(is("closed")).toBe("no: Docker doesn't say what is there");
    says({ listens: `${said.listens}\nudp UNCONN 0 0 10.0.0.2:8443 0.0.0.0:*` });
    expect(is("closed")).toBe("no: something listens where setup did");
    says({ containers: `${said.containers}\nekklesia-setup exited Exited (0) 1 second ago` });
    expect(is("closed")).toBe("no: a container of setup is there");
  });

  it("has a server well only with every service it has, and when Doctor says so", async () => {
    expect(is("well")).toBe("yes");
    expect(is("well", false)).toBe("no: no answer");
    says({}, ["containers"]);
    expect(is("well")).toBe("no: Docker doesn't say what runs");
    says({ containers: "" });
    expect(is("well")).toBe("no: not one installation runs, but: none");
    const without = (service: string): string =>
      services.filter((line) => !line.includes(service)).join("\n");
    for (const [service, why] of [
      ["-api-", "api is not well"],
      ["-audit-", "audit is not well"],
      ["-object-storage-", "object-storage is not well"],
      ["-routing-", "routing is not well"],
      ["_backup-", "the backup service doesn't run"],
    ] as const) {
      says({ containers: without(service) });
      expect(is("well")).toBe(`no: ${why}`);
    }
    says({ containers: said.containers.replace("(healthy)", "(health: starting)") });
    expect(is("well")).toBe("no: api is not well");
    says({
      containers: `${said.containers}\nekklesia-main-tunnel-1 restarting Restarting (1) now`,
    });
    expect(is("well")).toMatch(/something of ekklesia-main is not well$/u);
    says({ doctor: "Result: NOT READY\nRequired checks passed: database.roles" });
    expect(is("well")).toMatch(/^no: Doctor doesn't find it ready/u);
    says({ doctor: "Result: READY" });
    expect(is("well")).toMatch(/^no: Doctor doesn't find it ready/u);
    says({}, ["doctor"]);
    expect(is("well")).toMatch(/^no: Doctor doesn't pass it/u);
    // The services are the ones that the installer starts, by the names it gives them.
    const made = `${await read("deploy/compose.yaml")}${await read("deploy/ekklesia-install")}`;
    for (const service of ["api", "audit", "object-storage", "postgres", "routing"]) {
      expect(made).toMatch(new RegExp(`^  ${service}:$`, "mu"));
    }
    expect(await read("deploy/compose.backup.yaml")).toMatch(/^ {2}rest-server:$/mu);
    // What Doctor has to pass is what the installer asks of it.
    const [, gate] =
      /^readonly DOCTOR_GATE="(.*)"$/mu.exec(await read("deploy/ekklesia-install")) ?? [];
    expect(await read("scripts/lib/setup-lab-server.sh")).toContain(`\ngate=${gate}\n`);
  });

  it("finds a secret wherever it is, and says where without saying it", () => {
    expect(prove("no_secrets first").output).toMatch(
      /^PASS: no password.*: \d+ looked through\n$/u,
    );
    const own = "the-databases-own-password";
    const backups = "the-backups-own-long-password";
    const everywhere: [string, () => void][] = [
      ["the journal", () => says({ journal: `typed ${secret}` })],
      ["the journal", () => says({ journal: `typed ${code.replace("-", "")}` })],
      ["the arguments of a program", () => says({ args: `psql ${own}` })],
      ["the log of /ekklesia-main-api-1", () => says({ log: `said ${backups}` })],
      ["main/logs/services.log", () => put("var/lib/ekklesia/main/logs/services.log", own)],
      [
        "main/report/installation.json",
        () => put("var/lib/ekklesia/main/report/installation.json", secret),
      ],
      ["ekklesia-setup/logs/start.log", () => put("var/lib/ekklesia-setup/logs/start.log", code)],
      ["the name of a file", () => put(`tmp/${secret}`, "")],
    ];
    for (const [where, plant] of everywhere) {
      says();
      for (const [file, content] of Object.entries(files)) put(file, content);
      plant();
      const { output, status } = prove("no_secrets first");
      expect(status, where).toBe(1);
      expect(output).toMatch(/^FAIL: what first keeps: a secret is where it doesn't belong: /u);
      expect(output).toContain(where);
      for (const one of [secret, code, code.replace("-", ""), own, backups]) {
        expect(output).not.toContain(one);
      }
      rmSync(path.join(server, "tmp", secret), { force: true });
    }
    // A place of its own can be named, where it belongs.
    says();
    put("var/lib/ekklesia-setup/logs/start.log", "ready.\n");
    put("root/share.credentials", secret);
    chmodSync(path.join(server, "root/share.credentials"), 0o600);
    expect(prove("no_secrets first").status).toBe(1);
    expect(prove("no_secrets first /root/share.credentials").status).toBe(0);
    chmodSync(path.join(server, "root/share.credentials"), 0o644);
    expect(prove("no_secrets first /root/share.credentials").output).toContain(
      "others than root can read",
    );
  });

  it("lets a backup that the server makes by itself end, and finds what one left behind", async () => {
    const copy = "var/lib/ekklesia/main/backup-staging/1/configuration/etc/env/ekklesia.env";
    /** Such a backup runs until it was asked for the `ends`th time; whether its copy goes with it. */
    const backup = (ends: number, removes: boolean): ReturnType<typeof prove> => {
      says();
      put(copy, files["etc/ekklesia/main/env/ekklesia.env"] ?? "");
      rmSync(path.join(server, "said/asks"), { force: true });
      program(
        "systemctl",
        [
          `echo >>"${server}/said/asks"`,
          `(($(wc -l <"${server}/said/asks") >= ${ends})) || { sed "s/inactive dead/activating start/" "${server}/said/units"; exit; }`,
          removes ? `rm -rf "${server}/var/lib/ekklesia/main/backup-staging"` : "",
          `cat "${server}/said/units"`,
        ].join("\n"),
      );
      return prove("no_secrets first");
    };
    expect(backup(3, true)).toMatchObject({ status: 0 });
    expect(readFileSync(path.join(server, "said/asks"), "utf8")).toHaveLength(3);
    const { output, status } = backup(3, false);
    expect(status).toBe(1);
    expect(output).toMatch(/a secret is where it doesn't belong: .*\/backup-staging\/1\//u);
    // One that never ends isn't waited for without end, and whether one runs has to be told.
    const never = "FAIL: this didn't happen: the backup that first makes by itself ends";
    expect(backup(99, true)).toEqual({
      output: `${never} (still at work: ekklesia-main-0a1b2c3d-maintenance.service)\n`,
      status: 1,
    });
    rmSync(path.join(server, "var/lib/ekklesia/main/backup-staging"), { recursive: true });
    says({}, ["units"]);
    expect(prove("no_secrets first").output).toBe(
      `${never} (it can't be told whether a backup runs)\n`,
    );
    // One that failed has ended too, and a server without any has none.
    for (const units of [said.units.replace("inactive dead", "failed failed"), ""]) {
      says({ units });
      expect(prove("no_secrets first").status).toBe(0);
    }
    // By the name that the installer gives it.
    expect(await read("deploy/ekklesia-install")).toContain(
      "maintenance_unit_base() { printf 'ekklesia-%s-%s-maintenance' ",
    );
  });

  it("never takes a look that ended early for a clean one", () => {
    expect(prove("no_secrets first", false).output).toBe("FAIL: first can't be asked.\n");
    // A code that nobody read is one that nobody looks for.
    expect(
      prove(`lab_known() { printf '%s\\n\\n%s\\n' ${secret} ${code}; }; no_secrets first`),
    ).toEqual({
      output: "FAIL: what first keeps: one of what to look for is empty\n",
      status: 1,
    });
    for (const [name, what] of [
      ["journal", "the journal"],
      ["args", "the arguments of a program"],
      ["log", "the log of /ekklesia-main-api-1"],
    ] as const) {
      says({}, [name]);
      const { output, status } = prove("no_secrets first");
      expect({ output, status }).toEqual({
        output: `FAIL: what first keeps: it can't be read: ${what}\n`,
        status: 1,
      });
    }
    says();
    rmSync(path.join(server, "etc/ekklesia/main/env/ekklesia.env"));
    expect(prove("no_secrets first").output).toContain("the installation's settings can't be read");
    expect(prove("lab_known() { return 1; }; no_secrets first").output).toBe(
      "FAIL: it can't be said what first must not keep.\n",
    );
  });

  it("leaves a container out only when Docker lists it no more, or says that it keeps no log", () => {
    /** Docker with these answers first, counting how often its list was asked for. */
    const docker = (
      ...first: string[]
    ): { output: string; status: number | null; lists: number } => {
      says();
      rmSync(path.join(server, "said/lists"), { force: true });
      const file = path.join(server, "bin/docker");
      const lists = `"${server}/said/lists"`;
      writeFileSync(
        file,
        `#!/usr/bin/env bash
[[ "$*" != "ps --all --quiet --no-trunc" ]] || echo >>${lists}
asked() { [[ ! -f ${lists} ]] && echo 0 || wc -l <${lists}; }
case "$*" in
${first.join("\n")}
esac
${readFileSync(file, "utf8")}`,
      );
      const { output, status } = prove("no_secrets first");
      return {
        lists: readFileSync(path.join(server, "said/lists"), "utf8").length,
        output,
        status,
      };
    };
    const inspect = '"inspect --format {{.HostConfig"*)';
    const list = '"ps --all --quiet --no-trunc")';
    const failed = (what: string) => ({
      output: `FAIL: what first keeps: it can't be read: the log of ${what}\n`,
      status: 1,
    });
    // One that Docker is removing says nothing any more, and is gone a moment later, with its log.
    const gone = `${list} (($(asked) >= 4)) || echo 1; exit ;;`;
    expect(docker('"logs "*) exit 1 ;;', gone)).toMatchObject({ lists: 4, status: 0 });
    expect(docker(`${inspect} exit 1 ;;`, gone)).toMatchObject({ lists: 4, status: 0 });
    // While it is listed, whatever can't be told of it isn't known.
    expect(docker(`${inspect} exit 1 ;;`)).toMatchObject(failed("container 1"));
    expect(docker(`${inspect} exit ;;`)).toMatchObject(failed("container 1"));
    expect(docker('"logs "*) exit 1 ;;')).toMatchObject(failed("/ekklesia-main-api-1"));
    // Nor when the list itself doesn't come the second time.
    expect(
      docker(`${inspect} exit 1 ;;`, `${list} (($(asked) >= 2)) && exit 1; echo 1; exit ;;`),
    ).toMatchObject({
      output: "FAIL: what first keeps: Docker doesn't say what is there\n",
      status: 1,
    });
    // One that keeps no log says so, and isn't asked for it.
    expect(
      docker(`${inspect} echo "none /somebody"; exit ;;`, '"logs "*) exit 1 ;;'),
    ).toMatchObject({ lists: 1, status: 0 });
  });

  it("leaves a place out only when nobody but root can reach what is in it", () => {
    const store = "etc/ekklesia/main/env";
    const kept = `${store}/ekklesia.env`;
    const mode = (file: string, bits: number): void => chmodSync(path.join(server, file), bits);
    const look = (): { output: string; status: number | null } => prove("no_secrets first");
    const open = (file: string) => ({
      output: `FAIL: what first keeps: others than root can read ${path.join(server, file)}\n`,
      status: 1,
    });
    mode(kept, 0o600);
    expect(look().status).toBe(0);
    // Whoever can't pass the directory finds nothing in it.
    mode(kept, 0o644);
    expect(look().status).toBe(0);
    // Whoever can pass it, finds what they know the name of.
    mode(store, 0o711);
    expect(look()).toEqual(open(kept));
    mode(kept, 0o600);
    expect(look().status).toBe(0);
    put(`${store}/more/deep/key`, "the-other-long-password");
    mode(`${store}/more/deep/key`, 0o604);
    mode(`${store}/more/deep`, 0o711);
    mode(`${store}/more`, 0o711);
    expect(look()).toEqual(open(`${store}/more/deep/key`));
    mode(`${store}/more`, 0o700);
    expect(look().status).toBe(0);
    for (const bits of [0o755, 0o704, 0o702]) {
      mode(store, bits);
      expect(look(), bits.toString(8)).toEqual(open(store));
    }
    mode(store, 0o700);
    // Root's group is root alone only while nobody else is in it.
    mode(store, 0o750);
    const group = `group) echo "root:x:$(id -g):" ;;`;
    const people = `passwd) echo "root:x:$(id -u):$(id -g):::"; echo "somebody:x:4711:4711:::" ;;`;
    const getent = (...answers: string[]): void =>
      program("getent", ['case "$1" in', ...answers, "*) exit 2 ;;", "esac"].join("\n"));
    getent(group, people);
    expect(look().status).toBe(0);
    getent(`group) echo "root:x:$(id -g):somebody" ;;`, people);
    expect(look()).toEqual(open(store));
    getent(group, people.replace("4711:4711", "4711:$(id -g)"));
    expect(look()).toEqual(open(store));
    // Neither answers for the other, and what isn't the answer is none.
    for (const answers of [
      [people],
      [group.replace(" ;;", "; exit 2 ;;"), people],
      ["group) ;;", people],
      [`group) echo "another:x:4711:" ;;`, people],
    ]) {
      getent(...answers);
      expect(look()).toEqual({
        output: "FAIL: what first keeps: it can't be told who is in root's group\n",
        status: 1,
      });
    }
    for (const answers of [
      [group],
      [group, people.replace(" ;;", "; exit 2 ;;")],
      [group, "passwd) ;;"],
      [group, `passwd) echo "somebody:x:4711:4711:::" ;;`],
    ]) {
      getent(...answers);
      expect(look()).toEqual({
        output: "FAIL: what first keeps: it can't be told whose first group is root's\n",
        status: 1,
      });
    }
    rmSync(path.join(server, "bin/getent"));
    mode(store, 0o700);
    expect(look().status).toBe(0);
    // A look that fails is no closed door, whatever it said before.
    program(
      "find",
      `[[ "$1" != */${store} ]] || exit 1\nexec "$(PATH="\${PATH#*:}" type -P find)" "$@"`,
    );
    expect(look()).toEqual({
      output: `FAIL: what first keeps: it can't be told who can read ${path.join(server, store)}\n`,
      status: 1,
    });
  });

  it("has data back only when it is the same, both ways", () => {
    const row = (table: string, id: string, name: string): string =>
      `${table} {"id":"${id}","name":"${name}"}`;
    const before = [row("a_role", "1", "Ushers"), row("a_role", "2", "Greeters")];
    const compare = (after: string[], more = ""): { output: string; status: number | null } => {
      put("before", `${before.join("\n")}\n`);
      put("after", `${[...after].sort().join("\n")}\n`);
      return prove(`same_data it "$LAB_ROOT/before" "$LAB_ROOT/after" ${more}`);
    };
    const audit = row("ekklesia_core_security_audit", "7", "audit.restore.detected");
    expect(compare(before).output).toBe("PASS: it: all 2 rows are there, and no others\n");
    expect(compare([...before, audit]).output).toBe(
      "PASS: it: all 2 rows are there, 1 that the audit wrote about it, and no others\n",
    );
    // One that came back although it was removed.
    const extra = compare([...before, row("a_role", "3", "secret words")]);
    expect(extra).toMatchObject({ status: 1 });
    expect(extra.output).toContain('new: a_role "3"');
    expect(extra.output).not.toContain("secret words");
    expect(compare([before[0] ?? ""]).status).toBe(1);
    const changed = compare([before[0] ?? "", row("a_role", "2", "secret words")]);
    expect(changed.status).toBe(1);
    expect(changed.output).toContain("missing: a_role 2, not alike in name");
    expect(changed.output).not.toContain("secret words");
    put("empty", "");
    expect(prove('same_data it "$LAB_ROOT/empty" "$LAB_ROOT/empty"').status).toBe(1);
    expect(prove('same_objects it "$LAB_ROOT/empty" "$LAB_ROOT/empty"').status).toBe(1);
    expect(prove('same_objects it "$LAB_ROOT/before" "$LAB_ROOT/before"').status).toBe(0);
    put("after", `${before.join("\n")}\nanother\n`);
    expect(prove('same_objects it "$LAB_ROOT/before" "$LAB_ROOT/after"').status).toBe(1);
  });

  it("takes nothing new after an upgrade but the audit's rows and the migrations of its plan", async () => {
    const row = (table: string, more: object): string => `${table} ${JSON.stringify(more)}`;
    const role = row("a_role", { id: "1", name: "Ushers" });
    const audit = row("ekklesia_core_security_audit_checkpoint", { number: 7 });
    const migration = (identity: string, checksum: string): string =>
      row("ekklesia_core_migrations", { applied_order: 25, identity, checksum });
    const next = migration("core:0024-next", "bb");
    const other = migration("calendar:0002-more", "cc");
    // As the installer says it (upgrade_checks).
    const says = (words: string): string =>
      `  ✓ Release 0.2.14's migration plan for the database: ${words}`;
    const one = `${says("1 migration(s) to apply, which you confirm with the upgrade:")}
      Migration plan (24 applied, 1 pending, 0 approval-blocked):
      - [pending] core:0024-next sha256=bb
`;
    const none = `${says("nothing to apply.")}\n`;
    const upgraded = (
      plan: string,
      ...added: string[]
    ): { output: string; status: number | null } => {
      put("before", `${role}\n`);
      put("after", `${[role, ...added].sort().join("\n")}\n`);
      put("plan", `Upgrade plan for instance main\n${plan}Ready to upgrade.\n`);
      return prove('same_data it "$LAB_ROOT/before" "$LAB_ROOT/after" "$LAB_ROOT/plan"');
    };
    expect(upgraded(none, audit)).toEqual({
      output:
        "PASS: it: all 1 rows are there, 1 that the audit wrote about it, 0 planned migrations, and no others\n",
      status: 0,
    });
    expect(upgraded(one, audit, next).output).toBe(
      "PASS: it: all 1 rows are there, 1 that the audit wrote about it, 1 planned migrations, and no others\n",
    );
    // Something new that nobody planned, wherever it is.
    for (const plan of [none, one]) {
      const planned = plan === one ? [next] : [];
      const extra = upgraded(plan, ...planned, row("a_role", { id: "3", name: "secret words" }));
      expect(extra).toMatchObject({ status: 1 });
      expect(extra.output).toContain('new: a_role "3"');
      expect(extra.output).toContain("0 rows are missing or not as they were, and 1 are there");
      expect(extra.output).not.toContain("secret words");
      expect(upgraded(plan, ...planned, other).status).toBe(1);
    }
    // A migration that wasn't planned, that is another one by then, or that isn't there.
    for (const [plan, ...added] of [
      [none, next],
      [one, migration("core:0024-next", "dd")],
      [one, audit],
      [one, next, migration("core:0024-next", "bb").replace("25", "26")],
    ] as const) {
      const { output, status } = upgraded(plan, ...added);
      expect(status).toBe(1);
      expect(output).toContain(
        "FAIL: it: the migrations it recorded are not the ones of its plan.",
      );
    }
    // A plan that doesn't say it, or not all of it.
    for (const plan of [
      "",
      `${says("2 migration(s) to apply, which you confirm with the upgrade:")}
      - [pending] core:0024-next sha256=bb
`,
      "  ✗ Release 0.2.14's migration plan for the database could not be made\n",
    ]) {
      expect(upgraded(plan, next)).toEqual({
        output: "FAIL: it: its plan doesn't say which migrations it has.\n",
        status: 1,
      });
    }
    // The words are the installer's own.
    const installer = await read("deploy/ekklesia-install");
    for (const words of [
      "'s migration plan for the database: ${pending} migration(s) to apply,",
      "'s migration plan for the database: nothing to apply.",
      "/^Migration plan \\(|^- \\[(pending|approval-blocked)\\] /",
    ]) {
      expect(installer).toContain(words);
    }
    expect(await read("core/src/cli/migration-report.ts")).toContain(
      "`- [${entry.status}] ${entry.identity} sha256=${entry.checksum}`",
    );
  });

  it("lets a planned migration add to what was there, or change it, and only what it does", async () => {
    const row = (table: string, more: object): string => `${table} ${JSON.stringify(more)}`;
    const church = { singleton: "singleton", display_name: "Hope", revision: 3 };
    const zone = { time_zone: null, time_zone_revision: 0 };
    const identity = (more: object): string =>
      row("ekklesia_core_installation_identity", { ...church, ...more });
    const sealed = (name: string, digest = "ab", recorded_at = "then"): string =>
      row("ekklesia_core_security_audit_function", {
        name,
        definition_sha256: digest,
        recorded_at,
      });
    // As the migration itself names them.
    const migration = await read("core/drizzle/0030_module_transaction_functions.sql");
    const names = [...migration.matchAll(/\('(ekklesia_core_module_\w+\([^']*\))'\)/gu)].map(
      ([, name = ""]) => name,
    );
    expect(names).toHaveLength(14);
    // As this release checks them.
    const integrity = await read("core/src/audit/integrity.ts");
    const checked = (name: string): string => {
      const [, digest = ""] =
        /^\s+"([0-9a-f]{64})"/u.exec(integrity.split(`"${name}",`)[1] ?? "") ?? [];
      expect(digest).not.toBe("");
      return digest;
    };
    const kind = "ekklesia_core_security_audit_client_kind(text)";
    const digest = checked(kind);
    const before = [
      identity({}),
      sealed("ekklesia_core_security_audit_append(text)"),
      sealed(kind),
    ];
    const compare = (
      planned: readonly string[],
      after: readonly string[],
      from: readonly string[] = before,
    ): { output: string; status: number | null } => {
      put("before", `${[...from].sort().join("\n")}\n`);
      const records = planned.map((name) =>
        row("ekklesia_core_migrations", { identity: `core:${name}`, checksum: "bb" }),
      );
      put("after", `${[...after, ...records].sort().join("\n")}\n`);
      put(
        "plan",
        `  ✓ Release 0.2.15's migration plan for the database: ${
          planned.length === 0
            ? "nothing to apply."
            : `${String(planned.length)} migration(s) to apply, which you confirm with the upgrade:`
        }\n${planned.map((name) => `      - [pending] core:${name} sha256=bb\n`).join("")}`,
      );
      return prove('same_data it "$LAB_ROOT/before" "$LAB_ROOT/after" "$LAB_ROOT/plan"');
    };
    const [, seal = "", was = ""] = before;
    const time = "0029_installation_time_zone";
    const functions = "0030_module_transaction_functions";
    const session = "0031_session_client_reduced";
    const added = names.map((name) => sealed(name));
    const upgraded = [identity(zone), seal, was, ...added];
    const changed = sealed(kind, digest, "now");
    expect(compare([time, functions], upgraded)).toEqual({
      output:
        "PASS: it: all 3 rows are there, 0 that the audit wrote about it, 2 planned migrations, and no others\n",
      status: 0,
    });
    expect(compare([session], [identity({}), seal, changed])).toMatchObject({ status: 0 });
    expect(
      compare([time, functions, session], [identity(zone), seal, changed, ...added]),
    ).toMatchObject({ status: 0 });
    for (const [planned, after] of [
      // Not in the plan, or without the other one's.
      [[], upgraded],
      [[time], upgraded],
      [[functions], upgraded],
      // A time zone that nobody chose, or a church's name that isn't what it was.
      [[time], [identity({ ...zone, time_zone: "Europe/Oslo" }), seal, was]],
      [[time], [identity({ ...zone, display_name: "Another" }), seal, was]],
      // One function too few, one too many, another of the platform's own, and one for another.
      [[time, functions], upgraded.slice(0, -1)],
      [
        [time, functions],
        [...upgraded, sealed("ekklesia_core_module_more()")],
      ],
      [
        [time, functions],
        [...upgraded, sealed("ekklesia_core_other()")],
      ],
      [
        [time, functions],
        [...upgraded.slice(0, -1), sealed("ekklesia_core_module_more()")],
      ],
      [
        [time, functions],
        [identity(zone), was, ...added],
      ],
      // A function that no migration changed, or to something else than this release expects, one that is gone,
      // one that is there twice, and another one with it.
      [[], [identity({}), seal, changed]],
      [[session], [identity({}), seal, sealed(kind, "ef", "now")]],
      [[session], [identity({}), seal]],
      [[session], [identity({}), seal, was, changed]],
      [
        [session],
        [identity({}), sealed("ekklesia_core_security_audit_append(text)", digest, "now"), changed],
      ],
    ] as const) {
      expect(compare(planned, after)).toMatchObject({ status: 1 });
    }
    // The other function that a migration replaces, beside that one.
    const capture = "ekklesia_core_security_audit_capture_platform()";
    const rooms = "0032_rooms_and_device_names";
    const replaced = sealed(capture, checked(capture), "now");
    // A screen, and the request that it was paired with, as that migration leaves them.
    const lobby = { id: "5b", name: "Lobby early", revoked_at: null };
    const keyed = { name_key: "lobby early", kind: "screen", room_id: null };
    const screen = (more: object): string => row("ekklesia_core_device", { ...lobby, ...more });
    const request = (more: object): string =>
      row("ekklesia_core_device_pairing_request", { id: "51", device_id: "5b", ...more });
    const paired = [screen(keyed), request({ room_id: null })];
    for (const [status, planned, after] of [
      [0, [rooms], [was, replaced, ...paired]],
      [0, [session, rooms], [changed, replaced, ...paired]],
      [1, [session], [changed, replaced, ...paired]],
      [1, [rooms], [changed, replaced, ...paired]],
      [1, [rooms], [was, sealed(capture, digest, "now"), ...paired]],
      // Not in the plan; under another name, key, kind or room; or gone.
      [1, [], [was, sealed(capture), ...paired]],
      [1, [rooms], [was, replaced, screen(keyed), request({ room_id: "7c" })]],
      ...[{ name: "Lobby" }, { name_key: "lobby" }, { kind: "computer" }, { room_id: "7c" }].map(
        (other) =>
          [
            1,
            [rooms],
            [was, replaced, screen({ ...keyed, ...other }), request({ room_id: null })],
          ] as const,
      ),
      [1, [rooms], [was, replaced, request({ room_id: null })]],
    ] as const) {
      const from = [was, sealed(capture), screen({}), request({})];
      expect(compare(planned, after, from)).toMatchObject({ status });
    }
  });

  it("takes modules' database roles for what the database says of them, and tries each login", () => {
    // The secret and Signage's password of core/tests/module-roles.test.ts, so that the login which the
    // proof tries is the one that Core made.
    const secret = "0123456789abcdef".repeat(4);
    const password = (id: string): string =>
      createHmac("sha256", Buffer.from(secret, "hex"))
        .update(`ekklesia module database login v1\0ekklesia\0${id}`)
        .digest("hex");
    expect(password("signage")).toBe(
      "497b688b70567ed95b9358b4354c24ba5b6205b5cbadb60eda82f21a63b11297",
    );
    put("etc/ekklesia/main/env/module-database.env", `EKKLESIA_MODULE_DATABASE_SECRET=${secret}\n`);
    const refusal = (database: string): string =>
      `FATAL:  permission denied for database "${database}"\nDETAIL:  No CONNECT privilege.`;
    const own =
      "signs in, connects to ekklesia, all of its own tables, none of the others, 0 objects, 0 memberships";
    const left =
      "signs in, connects to nothing, none of its own tables, none of the others, 0 objects, 0 memberships";
    const whose = (state: "left" | "own" | "shared", id: string): string =>
      ({
        shared: "of ekklesia_owner, no role of its own",
        own: `of ekklesia_tables_${id}; its role does not sign in, connects to nothing, all of its own tables, none of the others, owns something, 0 memberships, given to ekklesia_owner`,
        left: "of ekklesia_owner; its role does not sign in, connects to nothing, none of its own tables, none of the others, owns nothing, 0 memberships, given to nobody",
      })[state];
    /** `opens`: the databases that let every module in with the password that it has from Core. */
    const proven = (
      state: "left" | "own" | "shared",
      [other, signage, platform]: readonly [string, string, string],
      opens: readonly string[],
      refused = refusal,
      tables = whose(state, "signage"),
    ): string => {
      put(
        "told",
        [
          `platform: ${platform} of the modules' tables`,
          `signage: ${signage}`,
          `signage's tables: ${tables}`,
          ...["announcements", "calendar"].flatMap((id) => [
            `${id}: ${other}`,
            `${id}'s tables: ${whose(state, id)}`,
          ]),
          "",
        ].join("\n"),
      );
      const tries = ["announcements", "calendar", "signage"].flatMap((id) =>
        opens.map(
          (database) =>
            `"${password(id)} "*" dbname=${database} user=ekklesia_module_${id} "*) echo ekklesia_module_${id} ;;`,
        ),
      );
      program(
        "docker",
        [
          'case "${PGPASSWORD-} $*" in',
          '*" ps --format "*) echo ekklesia-main-postgres-1 ;;',
          ...tries,
          `*" dbname=ekklesia "*) printf '%s\\n' '${refused("ekklesia")}'; exit 2 ;;`,
          `*" dbname=postgres "*) printf '%s\\n' '${refused("postgres")}'; exit 2 ;;`,
          "*) exit 99 ;;",
          "esac",
        ].join("\n"),
      );
      return prove(
        [
          'lab_evidence="$LAB_ROOT"',
          'database() { grep -q "^with role" && cat "$LAB_ROOT/told"; }',
          `lab_run() { PATH="$LAB_ROOT/bin:$PATH" bash -c "\${2//\\/etc\\/ekklesia/$LAB_ROOT/etc/ekklesia}"; }`,
          `logins first ${state} now`,
        ].join("\n"),
      )
        .output.trim()
        .split("\n")
        .at(-1) as string;
    };
    const right =
      "PASS: now: every module's database roles, what they reach, and whose its tables are, is as it should be";
    const wrong = "FAIL: now: the modules' database roles are not as they should be.";
    expect(proven("shared", ["no login", "no login", "all"], [])).toBe(right);
    expect(proven("own", [own, own, "none"], ["ekklesia"])).toBe(right);
    expect(proven("left", [left, left, "all"], [])).toBe(right);

    expect(proven("shared", ["no login", left, "all"], [])).toBe(wrong);
    expect(proven("own", [own, own, "some"], ["ekklesia"])).toBe(wrong);
    expect(proven("own", [own, own.replace("none", "some"), "none"], ["ekklesia"])).toBe(wrong);
    expect(proven("left", [left, own, "all"], [])).toBe(wrong);

    // Tables that aren't their module's, a role for them that is left where none was, or one that somebody may use.
    for (const [state, told, opens] of [
      ["shared", ["no login", "no login", "all"], []],
      ["own", [own, own, "none"], ["ekklesia"]],
      ["left", [left, left, "all"], []],
    ] as const) {
      for (const other of ["shared", "own", "left"] as const) {
        if (other === state) continue;
        expect(
          proven(state, told, opens, refusal, whose(other, "signage")),
          `${state}, ${other}`,
        ).toBe(wrong);
      }
    }
    expect(proven("own", [own, own, "none"], ["ekklesia"], refusal, whose("own", "calendar"))).toBe(
      wrong,
    );

    // What the database says of a login is one thing, and what it does with it another.
    expect(proven("own", [own, own, "none"], [])).toBe(
      "FAIL: now: announcements's login was not signed in at the database ekklesia.",
    );
    expect(proven("own", [own, own, "none"], ["ekklesia", "postgres"])).toBe(
      "FAIL: now: announcements's login was not refused at the database postgres.",
    );
    expect(proven("left", [left, left, "all"], ["ekklesia"])).toBe(
      "FAIL: now: announcements's login was not refused at the database ekklesia.",
    );
    // A password that is not the login's shows nothing about what the login reaches.
    expect(
      proven("left", [left, left, "all"], [], () => "FATAL:  password authentication failed"),
    ).toBe("FAIL: now: announcements's login was not refused at the database ekklesia.");
  });

  it("knows which release the setup line has to choose, from GitHub's list alone", () => {
    const release = (version: string, kind: "draft" | "early" | "full"): object => ({
      draft: kind === "draft",
      prerelease: kind === "early",
      tag_name: `v${version}`,
    });
    const expected = (...releases: object[]): string => {
      put("releases", JSON.stringify(releases));
      return prove('expected_release "$LAB_ROOT/releases" || echo none').output.trim();
    };
    // By version, and not in the order they are listed.
    expect(expected(release("0.2.9", "early"), release("0.2.13", "early"))).toBe("0.2.13 early");
    expect(expected(release("1.0.0", "full"), release("1.1.0", "early"))).toBe("1.0.0 full");
    expect(expected(release("1.0.0", "full"), release("0.9.9", "full"))).toBe("1.0.0 full");
    expect(expected(release("1.0.0", "draft"), release("0.2.13", "early"))).toBe("0.2.13 early");
    expect(expected(release("1.0.0", "draft"))).toBe("none");
    expect(expected()).toBe("none");
  });
});

describe("a recovery kit on paper", () => {
  it("is all that somebody has who types it: no file is named, or read", async () => {
    const script = await read("scripts/test-setup-servers.sh");
    const calls = [
      ...script.matchAll(/lab_person (?:[^\n]*\\\n)*[^\n]*--paper(?:[^\n]*\\\n)*[^\n]*/gu),
    ];
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toContain("--paper /kits/kit-2.txt");
    expect(calls[0]?.[0]).not.toMatch(/--(?:old-)?kit |--storage|--folder|--login|\.pdf/u);
    const person = await read("surfaces/setup/scripts/person.mjs");
    const [, typing] = /"Type the code": async \(\) => \{([\s\S]*?)\n {4}\},/u.exec(person) ?? [];
    expect(typing).toContain("paper.groups");
    expect(typing).not.toMatch(/readKit|kitAtHand/u);
  });
});
