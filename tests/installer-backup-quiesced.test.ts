import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, removeScratch, repositoryRoot } from "./backup-test-support.js";

/**
 * The quiesced backup, `backup --quiesced` (ADR 0102 §5 step 4, §11 "Consistency"; slice S6c), with
 * Docker stubbed: once the run is ready, the API and then the audit worker are stopped, only if they
 * run; no one-shot service may run, before or after; the run's parts are taken with every writer
 * stopped and say so; and the audit worker, then the API, are started again whatever becomes of the
 * run, from a record written before anything was stopped, which the next backup or tick reads if the
 * run itself was killed. The real services stop and start in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const HEX = (character: string) => character.repeat(64);
const CHECKPOINTS = '{"format":1,"checkpoints":[{"sequence":7}]}\n';

/** An installation as the install run leaves it with a share, its API and audit worker running. */
async function configured(running = ["api", "audit"]): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  const etc = path.join(installation.work, "etc");
  await writeFile(
    path.join(etc, "backup", "repositories"),
    `computer=church-server\ndata=${HEX("d")}\nanchors=${HEX("a")}\n`,
  );
  await writeFile(path.join(etc, "backup-storage.yaml"), "services: {}\n");
  await writeFile(path.join(etc, "composition"), "kind=development\nrevision=0123abcd\n");
  await mkdir(path.join(installation.work, "state", "modules"), { recursive: true });
  await mkdir(path.join(installation.work, "state", "logs"), { recursive: true });
  await mkdir(path.join(installation.work, "state", "audit"), { recursive: true });
  await writeFile(path.join(installation.work, "state", "audit", "checkpoints.json"), CHECKPOINTS);
  await writeFile(
    path.join(installation.work, "running"),
    running.map((service) => `${service}\n`).join(""),
  );
  await writeFile(path.join(installation.work, "one-shots"), "");
  return installation;
}

/**
 * The installation's services, stubbed: `running` lists what runs, `restarting` and `paused` what is
 * in restart backoff or paused, `one-shots` the one-shot services with a container; every stop, start
 * and part is logged to `order`. `FAIL` names a part that fails, `FAIL_STOP` and `FAIL_START` a
 * service that will not stop or start, `RESTARTS` one that its restart policy starts again as soon as
 * it is stopped, and `ONE_SHOT_LATE` a one-shot service that starts while the writers are being
 * stopped.
 *
 * Docker's events (the fence, `project_starts`): `events` is Docker's own record of the window, and
 * `events-live` what the watch has been handed, which it writes out when it is stopped. `DURING_COPY`
 * and `DURING_COPY_LIVE` are a start that the database part adds to one or the other; `WATCH_DIES`
 * makes the watch end at once. The run's own export adds its start to both.
 */
const STUBS = [
  "add_ingress_overlay() { :; }; verify_backup_job() { :; }; check_backup_transport() { printf encrypted; }",
  "step_recorded_inputs() { printf 'sha256:x'; }; backup_recovery_enrolled() { :; }; sleep() { :; }",
  "backup_compose() { :; }",
  "project_starts() {",
  "  if ((${2%.*} > $(date +%s) + 3600)); then",
  '    echo "$1" >"$WORK/watched-since"',
  '    [[ -z "${WATCH_DIES-}" ]] || return 0',
  "    trap 'cat \"$WORK/events-live\" 2>/dev/null; exit 0' TERM",
  "    while :; do command sleep 0.05; done",
  "  fi",
  '  echo "$1 $2" >"$WORK/record-asked"',
  '  cat "$WORK/events" 2>/dev/null || true',
  "}",
  "docker() {",
  '  case "$1 $2" in',
  '  "volume ls") printf "ekklesia-main_postgres-data\\nekklesia-main_object-storage-data\\n" ;;',
  // A writer's state (writer_state), over every container of its service.
  '  "ps --all")',
  // The backup project's ownership check before its `up` (refuse_foreign_backup_resources): nothing there.
  '    [[ "${*: -1}" == "{{.State}}" ]] || return 0',
  '    [[ "$4" == label=com.docker.compose.project=ekklesia-main ]] || return 1',
  '    local writer="${6#label=com.docker.compose.service=}" file',
  '    for file in running restarting paused; do ! grep -qx -- "$writer" "$WORK/$file" 2>/dev/null || echo "$file"; done',
  "    echo exited ;;",
  '  "network ls") return 0 ;;',
  '  "ps --quiet")',
  '    local service="${6#label=com.docker.compose.service=}"',
  '    [[ "$4" == label=com.docker.compose.project=ekklesia-main ]] || return 1',
  '    ! grep -qx -- "$service" "$WORK/one-shots" || echo 0123456789ab ;;',
  "  *) return 1 ;;",
  "  esac",
  "}",
  "compose() {",
  '  local volume="" last="${*: -1}"',
  '  case "$1" in',
  '  ps) grep -qx -- "$last" "$WORK/running" && echo 0123456789ab; return 0 ;;',
  "  stop)",
  '    echo "stop $last" >>"$WORK/order"',
  '    [[ "${FAIL_STOP-}" != "$last" ]] || return 1',
  '    sed -i "/^${last}\\$/d" "$WORK/running"',
  '    [[ ! -f "$WORK/restarting" ]] || sed -i "/^${last}\\$/d" "$WORK/restarting"',
  '    [[ "${RESTARTS-}" != "$last" ]] || echo "$last" >>"$WORK/running"',
  '    [[ -z "${ONE_SHOT_LATE-}" ]] || echo "$ONE_SHOT_LATE" >>"$WORK/one-shots"',
  "    return 0 ;;",
  "  up)",
  '    echo "start $last $*" >>"$WORK/order"',
  '    [[ "${FAIL_START-}" != "$last" ]] || return 1',
  '    grep -qx -- "$last" "$WORK/running" || echo "$last" >>"$WORK/running"',
  "    return 0 ;;",
  // A writer that was in restart backoff, started as it was: its restart policy takes it from there.
  "  start)",
  '    echo "start $last $*" >>"$WORK/order"',
  '    [[ "${FAIL_START-}" != "$last" ]] || return 1',
  '    echo "$last" >>"$WORK/restarting"',
  "    return 0 ;;",
  "  esac",
  '  while (($#)); do [[ "$1" != --volume ]] || volume="${2%%:*}"; shift; done',
  '  printf "export\\n" >>"$WORK/order"',
  '  printf "start|backup-export|0e0e0e\\n" | tee -a "$WORK/events" >>"$WORK/events-live"',
  '  mkdir -p "$volume/objects" && printf one >"$volume/objects/00000001"',
  "  printf '{}\\n' >\"$volume/objects.jsonl\"; printf '[]\\n' >\"$volume/buckets.json\"",
  "}",
  "backup_job() {",
  "  local script",
  "  shift",
  '  while [[ "$1" == --volume || "$1" == --env ]]; do [[ "$1" != --env ]] || echo "$2" >>"$WORK/environment"; shift 2; done',
  '  script="$1"',
  '  case "$script" in',
  '  "$BACKUP_DATABASE_SCRIPT")',
  '    echo "database $(cat "$WORK/running" | xargs)" >>"$WORK/order"',
  '    [[ -z "${DURING_COPY-}" ]] || echo "$DURING_COPY" >>"$WORK/events"',
  '    [[ -z "${DURING_COPY_LIVE-}" ]] || echo "$DURING_COPY_LIVE" >>"$WORK/events-live"',
  '    [[ "${FAIL-}" != database ]] || return 1',
  '    echo "database $(printf d%.0s {1..64}) 42" ;;',
  '  "$BACKUP_FILES_SCRIPT") echo "files $(cat "$WORK/running" | xargs)" >>"$WORK/order"; echo "files $(printf f%.0s {1..64}) 9" ;;',
  '  "$BACKUP_MANIFEST_SCRIPT") echo manifest >>"$WORK/order"; cat >"$WORK/manifest.json"; echo "manifest $(printf e%.0s {1..64})" ;;',
  '  *check*) echo check >>"$WORK/order" ;;',
  "  esac",
  "}",
].join("\n");

async function backup(
  installation: Installation,
  options: Record<string, string> = {},
  command = "backup_quiesced=1; command_backup",
): Promise<{ code: number | null; output: string }> {
  const settings = Object.entries(options)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join("\n");
  return installation.run(`${STUBS}\n${settings}\n${command}`);
}

async function status(installation: Installation): Promise<Record<string, string>> {
  return Object.fromEntries(
    (await installation.lines("state/backup-status")).map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    }),
  );
}

/** What the run did, in order, with the services each part ran beside. */
async function order(installation: Installation): Promise<string[]> {
  return (await installation.lines("order")).map((line) =>
    line.startsWith("start ") ? line.split(" ").slice(0, 2).join(" ") : line,
  );
}

describe("a quiesced backup", () => {
  it("stops the API, then the audit worker, takes every part with both stopped, then starts the audit worker before the API", async () => {
    const installation = await configured();
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(
      /Backed up: run \d{8}T\d{6}Z-[0-9a-f]{8}, quiesced \(every writer stopped\), complete and checked/u,
    );
    expect(result.output).toContain("stopping the API (and every module with it)");
    expect(result.output).toContain("stopping the audit worker");
    // Nothing else of the installation runs beside the parts (PostgreSQL and object storage are not
    // in the stub's list: they stay up).
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "database ",
      "export",
      "files ",
      // The repository is checked before the manifest is written (review of #137).
      "check",
      "manifest",
      "start audit",
      "start api",
    ]);
    // The very containers that were stopped, started again as they were, and waited for.
    for (const line of (await installation.lines("order")).filter((entry) =>
      entry.startsWith("start "),
    )) {
      expect(line).toMatch(/ up --detach --wait --wait-timeout 300 --no-deps --no-recreate \w+$/u);
    }
    expect(await installation.lines("running")).toEqual(["audit", "api"]);
    expect(await installation.exists("state/quiesced")).toBe(false);

    const recorded = await status(installation);
    expect(recorded).toMatchObject({ kind: "quiesced", result: "succeeded", checked: "yes" });
    const manifest = JSON.parse((await installation.read("manifest.json")) ?? "{}");
    expect(manifest).toMatchObject({
      run: recorded.run,
      kind: "quiesced",
      auditCheckpoints: `sha256:${createHash("sha256").update(CHECKPOINTS).digest("hex")}`,
    });
    // Every part is tagged with the run's kind.
    expect(await installation.lines("environment")).toContain("EKKLESIA_BACKUP_KIND=quiesced");
  });

  it("stops and starts again only what was running", async () => {
    const installation = await configured(["api"]);
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    expect(await order(installation)).toEqual([
      "stop api",
      "database ",
      "export",
      "files ",
      "check",
      "manifest",
      "start api",
    ]);
    // The audit worker, which was not running, is left as it was.
    expect(await installation.lines("running")).toEqual(["api"]);

    const idle = await configured([]);
    await writeFile(path.join(idle.work, "running"), "");
    const quiet = await backup(idle);
    expect(quiet.code, quiet.output).toBe(0);
    expect((await order(idle)).filter((line) => /^(stop|start) /u.test(line))).toEqual([]);
    expect(await idle.exists("state/quiesced")).toBe(false);
  });

  it("names no checkpoint when the audit worker has written none", async () => {
    const installation = await configured();
    await rm(path.join(installation.work, "state", "audit", "checkpoints.json"));
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    const manifest = JSON.parse((await installation.read("manifest.json")) ?? "{}");
    expect(manifest.kind).toBe("quiesced");
    expect(manifest.auditCheckpoints).toBeNull();
  });

  it("stops nothing while a one-shot service runs, and records why", async () => {
    for (const service of ["migrate", "migrations", "provision"]) {
      const installation = await configured();
      await writeFile(path.join(installation.work, "one-shots"), `${service}\n`);
      const result = await backup(installation);
      expect(result.code, service).toBe(1);
      expect(result.output).toContain(
        `the one-shot service ${service} is running; a quiesced backup waits until it has ended. Nothing was stopped or backed up.`,
      );
      expect(await installation.lines("order").catch(() => [])).toEqual([]);
      expect(await status(installation)).toMatchObject({ kind: "quiesced", result: "failed" });
      expect((await status(installation)).reason).toContain(`the one-shot service ${service}`);
      expect(await installation.exists("state/quiesced")).toBe(false);
    }
  });

  it("backs nothing up when a one-shot service starts while the writers stop, and starts them again", async () => {
    const installation = await configured();
    const result = await backup(installation, { ONE_SHOT_LATE: "migrate" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the one-shot service migrate started while the writers were stopped; nothing was backed up.",
    );
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "start audit",
      "start api",
    ]);
  });

  it("starts what it stopped again whatever becomes of the run, and records the failed run", async () => {
    const installation = await configured();
    const result = await backup(installation, { FAIL: "database" });
    expect(result.code).toBe(1);
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "database ",
      "start audit",
      "start api",
    ]);
    expect(await status(installation)).toMatchObject({ kind: "quiesced", result: "failed" });
    expect(await installation.exists("state/quiesced")).toBe(false);
    expect(await installation.lines("running")).toEqual(["audit", "api"]);
  });

  it("backs nothing up when a writer will not stop, and starts again what it stopped", async () => {
    const installation = await configured();
    const result = await backup(installation, { FAIL_STOP: "audit" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("the audit worker could not be stopped; nothing was backed up");
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "start audit",
      "start api",
    ]);
    expect((await status(installation)).reason).toContain("the audit worker could not be stopped");
    expect(await installation.lines("running")).toEqual(["audit", "api"]);
  });

  it("fails, keeping the record, when a writer does not start again; the next backup starts it first", async () => {
    const installation = await configured();
    const result = await backup(installation, { FAIL_START: "api" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the API (and every module with it) did not start again after the quiesced backup",
    );
    // The run itself completed, and is recorded so.
    const recorded = await status(installation);
    expect(recorded).toMatchObject({ kind: "quiesced", result: "succeeded" });
    expect(await installation.lines("state/quiesced")).toEqual([
      `run=${recorded.run}`,
      "stopped=api audit",
      "restarting=",
    ]);
    expect(await installation.mode("state/quiesced")).toBe("600");

    // A status run says so.
    const shown = await installation.run(`${STUBS}\nbackup_runs_status`);
    expect(shown.output).toContain(
      `writers stopped     api audit, by the quiesced backup ${recorded.run}`,
    );

    // The next backup, an online one, starts them first, and only then runs.
    await writeFile(path.join(installation.work, "order"), "");
    const next = await backup(installation, {}, "command_backup");
    expect(next.code, next.output).toBe(0);
    expect(next.output).toContain(
      `the quiesced backup ${recorded.run} was interrupted while it had the installation's writers stopped; starting them again.`,
    );
    expect(await order(installation)).toEqual([
      "start audit",
      "start api",
      "database audit api",
      "export",
      "files audit api",
      "check",
      "manifest",
    ]);
    expect(await installation.exists("state/quiesced")).toBe(false);
    expect((await status(installation)).kind).toBe("online");
  });

  it("starts nothing and backs nothing up when what an interrupted run stopped will not start", async () => {
    const installation = await configured(["audit"]);
    await writeFile(
      path.join(installation.work, "state", "quiesced"),
      "run=20261206T023000Z-0badc0de\nstopped=api\n",
    );
    const result = await backup(installation, { FAIL_START: "api" }, "command_backup");
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "what the interrupted quiesced backup stopped did not start again; nothing else was done.",
    );
    // Tried twice, as every start is (compose_up), and nothing after.
    expect(await order(installation)).toEqual(["start api", "start api"]);
    expect(await installation.exists("state/backup-status")).toBe(false);
    expect(await installation.exists("state/quiesced")).toBe(true);
  });

  it("stops a writer in restart backoff, and starts it again as it was, not waited for", async () => {
    const installation = await configured(["audit"]);
    await writeFile(path.join(installation.work, "restarting"), "api\n");
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("stopping the API (and every module with it)");
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "database ",
      "export",
      "files ",
      "check",
      "manifest",
      "start audit",
      "start api",
    ]);
    const starts = (await installation.lines("order")).filter((line) => line.startsWith("start "));
    // The audit worker, which ran, is waited for; the API, which was restarting, is started as it was.
    expect(starts[0]).toMatch(
      / up --detach --wait --wait-timeout 300 --no-deps --no-recreate audit$/u,
    );
    expect(starts[1]).toBe("start api start api");
    expect(await installation.lines("restarting")).toEqual(["api"]);
    expect(await installation.exists("state/quiesced")).toBe(false);
  });

  it("records a writer in restart backoff, so an interrupted run's writers start as they were", async () => {
    const installation = await configured(["audit"]);
    await writeFile(path.join(installation.work, "restarting"), "api\n");
    // The record as the run's copy found it.
    const result = await backup(
      installation,
      {},
      'backup_quiesced=1; backup_run() { cp "$(quiesced_file)" "$WORK/record"; return 1; }; command_backup',
    );
    expect(result.code).toBe(1);
    expect(await installation.lines("record")).toEqual([
      expect.stringMatching(/^run=\d{8}T\d{6}Z-[0-9a-f]{8}$/u),
      "stopped=api audit",
      "restarting=api",
    ]);
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "start audit",
      "start api",
    ]);
    expect((await installation.lines("order")).at(-1)).toBe("start api start api");
  });

  it("stops nothing while a writer is paused", async () => {
    const installation = await configured(["audit"]);
    await writeFile(path.join(installation.work, "paused"), "api\n");
    const result = await backup(installation);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the API (and every module with it) is paused, which is not stopped: a quiesced backup never takes it for stopped, nor unpauses it. Unpause or stop it first. Nothing was stopped or backed up.",
    );
    expect(await installation.lines("order").catch(() => [])).toEqual([]);
    expect(await installation.exists("state/quiesced")).toBe(false);
  });

  it("backs nothing up when a stopped writer is started again before the copy", async () => {
    const installation = await configured();
    const result = await backup(installation, { RESTARTS: "audit" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the audit worker could not be stopped, or started again (it is running); nothing was backed up",
    );
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "start audit",
      "start api",
    ]);
  });

  it("follows Docker's events from once the writers are stopped, and lets the run's own export start", async () => {
    const installation = await configured();
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    // The watch began after the writers stopped, and Docker's record was asked for the same window.
    const since = (await installation.read("watched-since"))?.trim() ?? "";
    expect(since).toMatch(/^\d+\.\d+$/u);
    const [askedSince, askedUntil] = ((await installation.read("record-asked")) ?? "")
      .trim()
      .split(" ");
    expect(askedSince).toBe(since);
    expect(Number(askedUntil)).toBeGreaterThanOrEqual(Number(since));
    // The export's start is in both, and allowed.
    expect(await installation.lines("events")).toEqual(["start|backup-export|0e0e0e"]);
  });

  for (const [title, options, named] of [
    ["a writer started during the copy", { DURING_COPY: "start|api|0a0a0a" }, "api"],
    [
      "a one-shot service that started and ended during the copy",
      { DURING_COPY: "start|migrate|0b0b0b" },
      "migrate",
    ],
    [
      "a writer that its restart policy restarted",
      { DURING_COPY: "restart|audit|0c0c0c" },
      "audit",
    ],
    ["a writer unpaused", { DURING_COPY: "unpause|api|0a0a0a" }, "api"],
    // Docker's record keeps only the latest events: the watch saw it, the record had lost it.
    ["a start only the watch saw", { DURING_COPY_LIVE: "start|provision|0d0d0d" }, "provision"],
  ] as const) {
    it(`writes no manifest after ${title}, and starts the writers again`, async () => {
      const installation = await configured();
      const result = await backup(installation, options);
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        `a container of the installation (${named}) started while the quiesced backup copied it, so the copy may not be from one state; no manifest was written, so the run is incomplete`,
      );
      expect(await order(installation)).toEqual([
        "stop api",
        "stop audit",
        "database ",
        "export",
        "files ",
        "check",
        "start audit",
        "start api",
      ]);
      expect(await installation.exists("manifest.json")).toBe(false);
      const recorded = await status(installation);
      expect(recorded).toMatchObject({ kind: "quiesced", result: "failed" });
      expect(recorded.reason).toContain(`a container of the installation (${named}) started`);
      expect(recorded.manifest).toBeUndefined();
      expect(await installation.exists("state/quiesced")).toBe(false);
      expect(await installation.lines("running")).toEqual(["audit", "api"]);
    });
  }

  it("writes no manifest when Docker's events could not be followed for the whole run", async () => {
    const installation = await configured();
    const result = await backup(installation, { WATCH_DIES: "1" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "Docker's events could not be followed for the whole quiesced backup, so nothing shows that no writer started during the copy; no manifest was written, so the run is incomplete",
    );
    expect(await order(installation)).not.toContain("manifest");
    expect(await installation.exists("manifest.json")).toBe(false);
    expect((await status(installation)).result).toBe("failed");
    expect(await installation.lines("running")).toEqual(["audit", "api"]);
  });

  it("follows no events for an online run", async () => {
    const installation = await configured();
    const result = await backup(
      installation,
      { DURING_COPY: "start|api|0a0a0a" },
      "command_backup",
    );
    expect(result.code, result.output).toBe(0);
    expect(await installation.exists("watched-since")).toBe(false);
    expect(await installation.exists("record-asked")).toBe(false);
  });

  it("is an option of backup alone, and never with --check", async () => {
    const script = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    expect(script).toContain(
      "ekklesia-install backup [--answers FILE] [--instance NAME] [--check | --quiesced]",
    );
    for (const argv of [
      ["install", "--quiesced"],
      ["backup", "--check", "--quiesced"],
      ["backup", "--quiesced", "--check"],
    ]) {
      const installation = await Installation.create();
      const result = await installation.run(`main ${argv.join(" ")}`);
      expect(result.code, argv.join(" ")).toBe(64);
      expect(result.output).toContain("Usage: ekklesia-install ");
    }
  });
});
