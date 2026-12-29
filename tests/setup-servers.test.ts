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
      strategy: { matrix: { run: string[] } };
    }
  >;
  on: Record<string, unknown>;
  permissions: Record<string, string>;
}
const workflow = async (): Promise<Workflow> =>
  parse(await read(".github/workflows/setup-servers.yml")) as Workflow;

describe("the guided setup's acceptance runs", () => {
  it("go through every run that the script knows", async () => {
    const script = await read("scripts/test-setup-servers.sh");
    const known = /^case "\$\{1:-\}" in\n([a-z |]+)\) scenario=/mu.exec(script)?.[1];
    expect((await workflow()).jobs.servers?.strategy.matrix.run).toEqual(known?.split(" | "));
    const told = spawnSync("bash", ["scripts/test-setup-servers.sh", "something-else"], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });
    expect(told).toMatchObject({
      status: 2,
      stderr: expect.stringContaining("replace | move | upgrade"),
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
    expect(made).toHaveLength(8);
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
    program(
      "docker",
      [
        'case "$*" in',
        `"ps --all --quiet") echo 1 ;;`,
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
    // One that Docker is removing says nothing any more, and is gone a moment later, with its log.
    says();
    const docker = path.join(server, "bin", "docker");
    writeFileSync(
      docker,
      `#!/usr/bin/env bash
case "$*" in
"logs "*) echo >>"${server}/said/tried"; exit 1 ;;
"inspect 1") (($(wc -l <"${server}/said/tried") < 3)); exit ;;
esac
${readFileSync(docker, "utf8")}`,
    );
    expect(prove("no_secrets first").status).toBe(0);
    expect(readFileSync(path.join(server, "said/tried"), "utf8")).toBe("\n\n\n");
    says();
    rmSync(path.join(server, "etc/ekklesia/main/env/ekklesia.env"));
    expect(prove("no_secrets first").output).toContain("the installation's settings can't be read");
    expect(prove("lab_known() { return 1; }; no_secrets first").output).toBe(
      "FAIL: it can't be said what first must not keep.\n",
    );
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
    expect(compare([...before, row("a_role", "3", "Choir")], "more").status).toBe(0);
    expect(compare([before[0] ?? ""], "more").status).toBe(1);
    const changed = compare([before[0] ?? "", row("a_role", "2", "secret words")], "more");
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
