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
 * The installation's services, stubbed: `running` lists what runs, `one-shots` the one-shot services
 * with a container; every stop, start and part is logged to `order`. `FAIL` names a part that fails,
 * `FAIL_STOP` and `FAIL_START` a service that will not stop or start, and `ONE_SHOT_LATE` a one-shot
 * service that starts while the writers are being stopped.
 */
const STUBS = [
  "add_ingress_overlay() { :; }; verify_backup_job() { :; }; check_backup_transport() { printf encrypted; }",
  "step_recorded_inputs() { printf 'sha256:x'; }; backup_recovery_enrolled() { :; }; sleep() { :; }",
  // The anchors uploader (slice S7), its own tests in installer-backup-anchors.test.ts.
  'take_anchors_lock() { :; }; anchors_upload() { echo anchors >>"$WORK/order"; anchors_uploaded="7 $(printf 5%.0s {1..64})"; }',
  "backup_compose() { :; }",
  "docker() {",
  '  case "$1 $2" in',
  '  "volume ls") printf "ekklesia-main_postgres-data\\nekklesia-main_object-storage-data\\n" ;;',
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
  '    [[ -z "${ONE_SHOT_LATE-}" ]] || echo "$ONE_SHOT_LATE" >>"$WORK/one-shots"',
  "    return 0 ;;",
  "  up)",
  '    echo "start $last $*" >>"$WORK/order"',
  '    [[ "${FAIL_START-}" != "$last" ]] || return 1',
  '    grep -qx -- "$last" "$WORK/running" || echo "$last" >>"$WORK/running"',
  "    return 0 ;;",
  "  esac",
  '  while (($#)); do [[ "$1" != --volume ]] || volume="${2%%:*}"; shift; done',
  '  printf "export\\n" >>"$WORK/order"',
  '  mkdir -p "$volume/objects" && printf one >"$volume/objects/00000001"',
  "  printf '{}\\n' >\"$volume/objects.jsonl\"; printf '[]\\n' >\"$volume/buckets.json\"",
  "}",
  "backup_job() {",
  "  local script",
  "  shift",
  '  while [[ "$1" == --volume || "$1" == --env ]]; do [[ "$1" != --env ]] || echo "$2" >>"$WORK/environment"; shift 2; done',
  '  script="$1"',
  '  case "$script" in',
  '  "$BACKUP_DATABASE_SCRIPT") echo "database $(cat "$WORK/running" | xargs)" >>"$WORK/order"; [[ "${FAIL-}" != database ]] || return 1; echo "database $(printf d%.0s {1..64}) 42" ;;',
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
      "anchors",
      "database ",
      "export",
      "files ",
      "manifest",
      "check",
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
      // The anchors' copy of that checkpoint file, made once the audit worker stopped (slice S7).
      anchors: { through: "7", snapshot: "5".repeat(64) },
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
      "anchors",
      "database ",
      "export",
      "files ",
      "manifest",
      "check",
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
      "anchors",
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
      "manifest",
      "check",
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
      expect(result.output).toContain("Usage: ekklesia-install install");
    }
  });
});
