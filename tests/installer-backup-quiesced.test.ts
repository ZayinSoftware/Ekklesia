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
const LINK = HEX("7");
const INSTALLATION_ID = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
/** A checkpoint file as Core writes it (canonical JSON, checkpoints ascending), newest at link 7. */
const checkpointFile = (...checkpoints: Array<[number, string]>) =>
  `${JSON.stringify({
    checkpoints: checkpoints.map(([seq, linkHash]) => ({
      at: "2026-12-10T12:00:00.000000Z",
      keyId: null,
      linkHash,
      seq: String(seq),
      signature: null,
    })),
    format: "ekklesia.security-audit.anchors.v1",
    installationId: INSTALLATION_ID,
    signingKeys: [],
  })}\n`;
const CHECKPOINTS = checkpointFile([5, HEX("5")], [7, LINK]);
/**
 * Damaged, the way a torn or truncated write leaves a file: the newest checkpoint's fields all still
 * read, and match the database, but the file ends early. Core's reader refuses it, and a restore
 * with it (review of #143; core/tests/audit-checkpoint-file-cli.test.ts holds Core to that).
 */
const TRUNCATED = CHECKPOINTS.slice(0, CHECKPOINTS.indexOf(',"format"'));
const OTHER_INSTALLATION = CHECKPOINTS.replace(
  INSTALLATION_ID,
  "1f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
);
/**
 * What Core's check in the image (core/dist/cli/audit-checkpoint-file.js) prints for each file the
 * tests copy, by the file's SHA-256: the stub answers for the mounted copy from this list.
 */
const CHECKPOINT_LINES = [
  [CHECKPOINTS, `ok ${INSTALLATION_ID} 7 ${LINK}`],
  [TRUNCATED, "refused anchor-file-invalid"],
  [OTHER_INSTALLATION, `ok 1f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b 7 ${LINK}`],
]
  .map(
    ([content, line]) =>
      `${createHash("sha256")
        .update(content ?? "")
        .digest("hex")} ${line}\n`,
  )
  .join("");
/**
 * The audit as a quiesced run's database part reads it: `<unsealed>|<head seq>|<head link hash>|
 * <newest checkpoint's seq>|<its link hash>|<installation id>` (deploy/scripts/audit-state.sh). This
 * one is the state the worker's orderly shutdown leaves: everything sealed, and checkpointed at the
 * head.
 */
const COVERED = `0|7|${LINK}|7|${LINK}|${INSTALLATION_ID}`;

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
  await writeFile(path.join(installation.work, "audit-state"), `${COVERED}\n`);
  await writeFile(path.join(installation.work, "checkpoint-lines"), CHECKPOINT_LINES);
  return installation;
}

/**
 * The installation's services, stubbed: `running` lists what runs, `restarting` and `paused` what is
 * in restart backoff or paused, `one-shots` the one-shot services with a container; every stop, start
 * and part is logged to `order`. `FAIL` names a part that fails, `FAIL_STOP` and `FAIL_START` a
 * service that will not stop or start, `FAIL_STOP_ONCE` one whose first stop fails, `RESTARTS` one
 * that its restart policy starts again as soon as it is stopped, `RESTARTS_ONCE` one it starts again
 * once, right after its first stop (#231), `RESTARTS_LATE` one it starts again once, a moment after
 * its stop (while the run waits for Docker), `PAUSES_LATE` one paused then, `STARTS_WITH_STOP` a
 * writer something starts when another is stopped, and `ONE_SHOT_LATE` a one-shot service that
 * starts while the writers are being stopped. `containers` lists, for Docker's inspection of a live writer, `<service> <id> <inspected>`.
 *
 * Docker's events (the fence, `project_starts`): `events` is Docker's own record of the window, and
 * `events-live` what the watch has been handed, which it writes out when it is stopped. `DURING_COPY`
 * and `DURING_COPY_LIVE` are a start that the database part adds to one or the other; `WATCH_DIES`
 * makes the watch end at once. The run's own export adds its start to both.
 */
const STUBS = [
  "add_ingress_overlay() { :; }; verify_backup_job() { :; }; check_backup_transport() { printf encrypted; }",
  "step_recorded_inputs() { printf 'sha256:x'; }; backup_recovery_enrolled() { :; }",
  // Every wait is logged, none taken; the run's wait for Docker after a writer's stop is when a late
  // restart, or pause, of that writer lands.
  "sleep() {",
  '  local last; last="$(tail -n 1 "$WORK/order" 2>/dev/null)" || last=""',
  '  echo "$*" >>"$WORK/sleeps"',
  '  [[ "$last" != "stop ${RESTARTS_LATE-}" ]] || { echo "$RESTARTS_LATE" >>"$WORK/running"; RESTARTS_LATE=""; }',
  '  [[ "$last" != "stop ${PAUSES_LATE-}" ]] || { echo "$PAUSES_LATE" >>"$WORK/paused"; PAUSES_LATE=""; }',
  "}",
  // The anchors uploader (slice S7), its own tests in installer-backup-anchors.test.ts.
  'take_anchors_lock() { :; }; anchors_upload() { echo anchors >>"$WORK/order"; anchors_digest="$(file_digest "$1")"; anchors_uploaded="7 $(printf 5%.0s {1..64})"; }',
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
  // A live writer's containers, by ID, for Docker's inspection (live_writer_containers).
  '    if [[ "$3 $5" == "--quiet label=com.docker.compose.project=ekklesia-main" ]]; then',
  '      sed -n "s/^${7#label=com.docker.compose.service=} \\([0-9a-f]*\\) .*/\\1/p" "$WORK/containers" 2>/dev/null',
  "      return 0",
  "    fi",
  // The backup project's ownership check before its `up` (refuse_foreign_backup_resources): nothing there.
  '    [[ "${*: -1}" == "{{.State}}" ]] || return 0',
  '    [[ "$4" == label=com.docker.compose.project=ekklesia-main ]] || return 1',
  '    local writer="${6#label=com.docker.compose.service=}" file',
  '    for file in running restarting paused; do ! grep -qx -- "$writer" "$WORK/$file" 2>/dev/null || echo "$file"; done',
  "    echo exited ;;",
  '  "network ls") return 0 ;;',
  '  "inspect --format") sed -n "s/^[a-z]* ${*: -1} //p" "$WORK/containers" ;;',
  // The checkpoint file's check (checkpoint_file_check): Core's line for the mounted copy, from
  // `checkpoint-lines`; a copy not listed there makes Docker fail.
  '  "run --rm")',
  '    local source="" digest line',
  '    for line in "$@"; do [[ "$line" != *:/check/checkpoints.json:ro ]] || source="${line%%:*}"; done',
  '    digest="$(sha256sum "$source" | cut -d" " -f1)"',
  '    echo "$digest $source $*" >>"$WORK/checkpoint-checks"',
  '    line="$(sed -n "s/^${digest} //p" "$WORK/checkpoint-lines" 2>/dev/null | head -n 1)"',
  '    [[ -n "$line" ]] || return 125',
  '    echo "$line"; [[ "$line" != refused* ]] ;;',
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
  '    [[ "${FAIL_STOP_ONCE-}" != "$last" ]] || { FAIL_STOP_ONCE=""; return 1; }',
  '    [[ -z "${STARTS_WITH_STOP-}" ]] || grep -qx -- "$STARTS_WITH_STOP" "$WORK/running" || echo "$STARTS_WITH_STOP" >>"$WORK/running"',
  '    sed -i "/^${last}\\$/d" "$WORK/running"',
  '    [[ ! -f "$WORK/restarting" ]] || sed -i "/^${last}\\$/d" "$WORK/restarting"',
  '    [[ "${RESTARTS-}" != "$last" ]] || echo "$last" >>"$WORK/running"',
  '    [[ "${RESTARTS_ONCE-}" != "$last" ]] || { echo "$last" >>"$WORK/running"; RESTARTS_ONCE=""; }',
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
  "  local script kind= part= unsealed",
  "  shift",
  '  while [[ "$1" == --volume || "$1" == --env ]]; do',
  '    [[ "$1" != --env ]] || echo "$2" >>"$WORK/environment"',
  '    [[ "$1" != --volume || "$2" != *audit-state.sh* ]] || echo "${part:-database} $2" >>"$WORK/audit-mounts"',
  '    [[ "$2" != EKKLESIA_BACKUP_KIND=* ]] || kind="${2#*=}"',
  '    [[ "$2" != EKKLESIA_BACKUP_PART=* ]] || part="${2#*=}"',
  "    shift 2",
  "  done",
  // The audit alone, while the writers stop: each read takes the next of `unsealed-reads`, then 0.
  '  if [[ "$part" == audit ]]; then',
  '    unsealed="$(sed -n 1p "$WORK/unsealed-reads" 2>/dev/null)"',
  '    [[ ! -s "$WORK/unsealed-reads" ]] || sed -i 1d "$WORK/unsealed-reads"',
  '    echo "${unsealed:-0}" >>"$WORK/audit-reads"',
  '    echo "audit ${unsealed:-0}|7|7|7|7"',
  "    return 0",
  "  fi",
  '  script="$1"',
  '  case "$script" in',
  '  "$BACKUP_DATABASE_SCRIPT")',
  '    echo "database $(cat "$WORK/running" | xargs)" >>"$WORK/order"',
  '    [[ -z "${DURING_COPY-}" ]] || echo "$DURING_COPY" >>"$WORK/events"',
  '    [[ -z "${DURING_COPY_LIVE-}" ]] || echo "$DURING_COPY_LIVE" >>"$WORK/events-live"',
  '    [[ "${FAIL-}" != database ]] || return 1',
  // A quiesced run's part (an upgrade's restore point is one) reads the audit too, in the same snapshot.
  '    [[ "$kind" == online ]] || echo "audit $(cat "$WORK/audit-state")"',
  '    echo "database $(printf d%.0s {1..64}) 42" ;;',
  '  "$BACKUP_FILES_SCRIPT")',
  '    echo "files $(cat "$WORK/running" | xargs)" >>"$WORK/order"',
  '    [[ -z "${DURING_COPY_FILE-}" ]] || printf "%s" "$DURING_COPY_FILE" >"$WORK/state/audit/checkpoints.json"',
  '    echo "files $(printf f%.0s {1..64}) 9" ;;',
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

  it("names no checkpoint when the audit has nothing to checkpoint", async () => {
    const installation = await configured();
    await rm(path.join(installation.work, "state", "audit", "checkpoints.json"));
    await writeFile(path.join(installation.work, "audit-state"), `0|||||${INSTALLATION_ID}\n`);
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    const manifest = JSON.parse((await installation.read("manifest.json")) ?? "{}");
    expect(manifest.kind).toBe("quiesced");
    expect(manifest.auditCheckpoints).toBeNull();
    expect(manifest.anchors).toBeNull();
  });

  it("waits, before it stops the audit worker, until the worker has sealed what the API wrote last", async () => {
    const installation = await configured();
    await writeFile(path.join(installation.work, "unsealed-reads"), "2\n1\n0\n");
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    expect(await installation.lines("audit-reads")).toEqual(["2", "1", "0"]);
    expect((await order(installation)).slice(0, 2)).toEqual(["stop api", "stop audit"]);
  });

  it("stops no audit worker that does not seal in time, and backs nothing up", async () => {
    const installation = await configured();
    await writeFile(path.join(installation.work, "unsealed-reads"), "4\n".repeat(40));
    const result = await backup(installation);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the audit worker had not sealed 4 audit record(s) 60 s after the API stopped, so its final checkpoint could not cover them; nothing was backed up",
    );
    // Read at once, then every 2 s for 60 s.
    expect(await installation.lines("audit-reads")).toHaveLength(31);
    // The audit worker was never stopped; what the record names is brought up (and waited for) all the same.
    expect(await order(installation)).toEqual(["stop api", "start audit", "start api"]);
    expect(await installation.lines("running")).toEqual(["audit", "api"]);
  });

  it("reads the audit through the read-only audit-state script, while the writers stop and with the dump", async () => {
    const installation = await configured();
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    const mounts = await installation.lines("audit-mounts");
    expect(mounts).toHaveLength(2);
    for (const mount of mounts) {
      expect(mount).toMatch(/\/scripts\/audit-state\.sh:\/run\/backup\/audit-state\.sh:ro$/u);
    }
    const script = await readFile(
      path.join(repositoryRoot, "deploy", "scripts", "audit-state.sh"),
      "utf8",
    );
    expect(script).toContain("BEGIN READ ONLY;");
    expect(script).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|ALTER|GRANT|REVOKE|DROP|CREATE)\s/u);
  });

  it("does not wait for a worker that was not running", async () => {
    const installation = await configured(["api"]);
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    expect(await installation.exists("audit-reads")).toBe(false);
  });

  // Review of #143: a stop that succeeded is no evidence of the final checkpoint. Compose kills a
  // worker that outlasts its timeout, and one that was down or in restart backoff made none.
  for (const [title, audit, file, reason] of [
    [
      "the worker exited before its final checkpoint, an older one on disk",
      `0|9|${HEX("9")}|7|${LINK}|${INSTALLATION_ID}`,
      CHECKPOINTS,
      "the audit worker's final checkpoint does not cover the audit as copied: its chain ends at link 9, the newest checkpoint in the database is at 7 and in the checkpoint file at 7",
    ],
    [
      "records are unsealed as copied",
      `3|7|${LINK}|7|${LINK}|${INSTALLATION_ID}`,
      CHECKPOINTS,
      "3 audit record(s) were not sealed when the audit worker stopped, so no checkpoint covers them",
    ],
    [
      "the database checkpointed the head but the file was not replaced",
      `0|9|${HEX("9")}|9|${HEX("9")}|${INSTALLATION_ID}`,
      CHECKPOINTS,
      "its chain ends at link 9, the newest checkpoint in the database is at 9 and in the checkpoint file at 7",
    ],
    [
      "the checkpoint names another link at the head's number",
      `0|7|${HEX("8")}|7|${HEX("8")}|${INSTALLATION_ID}`,
      CHECKPOINTS,
      "its chain ends at link 7, the newest checkpoint in the database is at 7 and in the checkpoint file at 7",
    ],
    [
      "the worker never wrote a checkpoint file",
      COVERED,
      null,
      "the newest checkpoint in the database is at 7 and in the checkpoint file at none",
    ],
    [
      "a checkpoint is named with no chain",
      `0|||||${INSTALLATION_ID}`,
      CHECKPOINTS,
      "the audit's chain holds no link, yet a checkpoint is recorded",
    ],
    [
      "the audit could not be read",
      "unreadable",
      CHECKPOINTS,
      "the audit's state could not be read with the database, so nothing shows that its final checkpoint covers what was copied",
    ],
    // Review of #143: the file counts only as a restore reads it, not by the newest fields alone.
    [
      "the checkpoint file is damaged though its newest checkpoint still reads and matches",
      COVERED,
      TRUNCATED,
      "the checkpoint file the audit worker left could not be read as a restore reads it (anchor-file-invalid), so it is no evidence of the final checkpoint",
    ],
    [
      "the checkpoint file names another installation",
      COVERED,
      OTHER_INSTALLATION,
      "the checkpoint file the audit worker left names another installation than the database, so it is no evidence of the final checkpoint",
    ],
  ] as const) {
    it(`writes no quiesced manifest when ${title}, and starts the writers again`, async () => {
      const installation = await configured();
      await writeFile(path.join(installation.work, "audit-state"), `${audit}\n`);
      const checkpoints = path.join(installation.work, "state", "audit", "checkpoints.json");
      if (file === null) {
        await rm(checkpoints);
      } else {
        await writeFile(checkpoints, file);
      }
      const result = await backup(installation);
      expect(result.code).toBe(1);
      expect(result.output).toContain(reason);
      expect(result.output).toContain("no manifest was written, so the run is incomplete");
      // With no file, the anchors uploader has nothing of the run's to copy (slice S7).
      expect(await order(installation)).toEqual([
        "stop api",
        "stop audit",
        ...(file === null ? [] : ["anchors"]),
        "database ",
        "start audit",
        "start api",
      ]);
      expect(await installation.exists("manifest.json")).toBe(false);
      expect((await status(installation)).result).toBe("failed");
      expect(await installation.lines("running")).toEqual(["audit", "api"]);
      expect(await installation.exists("state/quiesced")).toBe(false);
    });
  }

  it("reads the copy it staged, with Core's reader in the installation's image, isolated", async () => {
    const installation = await configured();
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    const checks = await installation.lines("checkpoint-checks");
    expect(checks).toHaveLength(1);
    const [digest, source, ...docker] = (checks[0] ?? "").split(" ");
    expect(digest).toBe(createHash("sha256").update(CHECKPOINTS).digest("hex"));
    expect(source).toMatch(
      /\/state\/backup-staging\/\d{8}T\d{6}Z-[0-9a-f]{8}\/\.checkpoints\.json$/u,
    );
    const command = docker.join(" ");
    expect(command).toMatch(
      /^run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true /u,
    );
    // Nothing mounted but the copy, read-only.
    expect(command.match(/ -v /gu)).toHaveLength(1);
    expect(command).toContain(` -v ${source}:/check/checkpoints.json:ro `);
    expect(command).toMatch(
      / --entrypoint node ekklesia-main:development-[0-9a-f]{8} core\/dist\/cli\/audit-checkpoint-file\.js \/check\/checkpoints\.json$/u,
    );
    // It belongs to no Compose project, so the fence's watch never counts it.
    expect(command).not.toContain("com.docker.compose");
  });

  it("writes no quiesced manifest when the checkpoint file could not be checked", async () => {
    const installation = await configured();
    await writeFile(path.join(installation.work, "checkpoint-lines"), `${HEX("0")} ok\n`);
    const result = await backup(installation);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the checkpoint file the audit worker left could not be checked with the installation's image; no manifest was written, so the run is incomplete",
    );
    expect(await installation.exists("manifest.json")).toBe(false);
    expect(await installation.lines("running")).toEqual(["audit", "api"]);
  });

  it("covers the audit with a worker in restart backoff only when its checkpoint does, and restores it as it was", async () => {
    const installation = await configured(["api"]);
    await writeFile(path.join(installation.work, "restarting"), "audit\n");
    await writeFile(
      path.join(installation.work, "audit-state"),
      `2|9|${HEX("9")}|7|${LINK}|${INSTALLATION_ID}\n`,
    );
    const result = await backup(installation);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "2 audit record(s) were not sealed when the audit worker stopped",
    );
    expect(await installation.exists("manifest.json")).toBe(false);
    // As before the run: the API running, the audit worker restarting.
    expect(await installation.lines("running")).toEqual(["api"]);
    expect(await installation.lines("restarting")).toEqual(["audit"]);
  });

  it("writes no manifest when the checkpoint file changes during the copy", async () => {
    const installation = await configured();
    const result = await backup(installation, {
      DURING_COPY_FILE: checkpointFile([5, HEX("5")], [7, LINK], [7, LINK]),
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the audit checkpoint file changed while the quiesced backup copied the installation; no manifest was written",
    );
    expect(await installation.exists("manifest.json")).toBe(false);
  });

  it("reads the audit only for a quiesced run", async () => {
    const installation = await configured();
    await writeFile(path.join(installation.work, "audit-state"), "unreadable\n");
    const result = await backup(installation, {}, "command_backup");
    expect(result.code, result.output).toBe(0);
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

  it("takes an upgrade's restore point as a quiesced run, and leaves the writers stopped for the upgrade", async () => {
    const installation = await configured();
    const result = await backup(
      installation,
      {},
      'set_installation_id "$install_id"; backup_now upgrade; echo "failed=$backup_failed resumed=$resume_failed"',
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(
      /Restore point: run \d{8}T\d{6}Z-[0-9a-f]{8}, taken with every writer stopped, complete and checked/u,
    );
    expect(result.output).toContain("failed=0 resumed=0");
    // Every part with both writers stopped, as a quiesced run; and nothing started again after it.
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "anchors",
      "database ",
      "export",
      "files ",
      "check",
      "manifest",
    ]);
    expect(await installation.lines("running")).toEqual([]);
    // The record of what it stopped stays, for the upgrade (and for whatever starts them again).
    expect(await installation.lines("state/quiesced")).toEqual([
      expect.stringMatching(/^run=\d{8}T\d{6}Z-[0-9a-f]{8}$/u),
      "stopped=api audit",
      "restarting=",
    ]);
    const recorded = await status(installation);
    expect(recorded).toMatchObject({ kind: "upgrade", result: "succeeded", checked: "yes" });
    const manifest = JSON.parse((await installation.read("manifest.json")) ?? "{}");
    expect(manifest).toMatchObject({
      run: recorded.run,
      kind: "upgrade",
      auditCheckpoints: `sha256:${createHash("sha256").update(CHECKPOINTS).digest("hex")}`,
      anchors: { through: "7", snapshot: "5".repeat(64) },
    });
    expect(await installation.lines("environment")).toContain("EKKLESIA_BACKUP_KIND=upgrade");
    // The watch on Docker's events covered it, as any quiesced run.
    expect(await installation.exists("watched-since")).toBe(true);
  });

  it("starts the writers again when an upgrade's restore point fails, as any quiesced run", async () => {
    const installation = await configured();
    const result = await backup(
      installation,
      { FAIL: "database" },
      'set_installation_id "$install_id"; backup_now upgrade; echo "failed=$backup_failed resumed=$resume_failed"',
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("failed=1 resumed=0");
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "anchors",
      "database ",
      "start audit",
      "start api",
    ]);
    expect(await status(installation)).toMatchObject({ kind: "upgrade", result: "failed" });
    expect(await installation.exists("state/quiesced")).toBe(false);
    expect(await installation.lines("running")).toEqual(["audit", "api"]);
  });

  it("backs nothing up when a writer will not stop, and starts again what it stopped", async () => {
    const installation = await configured();
    const result = await backup(installation, { FAIL_STOP: "audit" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("the audit worker could not be stopped; nothing was backed up");
    // Tried three times in all (#231), and nothing after.
    expect(result.output.split("the audit worker did not stop; stopping it again.")).toHaveLength(
      3,
    );
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "stop audit",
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
      "anchors",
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
      "anchors",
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

  it("backs nothing up when a stopped writer is started again before the copy, however often it is stopped", async () => {
    const installation = await configured();
    const result = await backup(installation, { RESTARTS: "audit" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the audit worker could not be stopped, or started again (it is running); nothing was backed up",
    );
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "stop audit",
      "stop audit",
      "start audit",
      "start api",
    ]);
    expect((await status(installation)).reason).toContain(
      "the audit worker could not be stopped, or started again (it is running)",
    );
  });

  // #231: on CI, Docker twice reported a container running right after a stop that succeeded (the
  // audit worker after `compose stop`, the backup service after `docker stop`). The run looked once,
  // found it running, and refused the backup; an upgrade's restore point would have refused the same.
  it("stops again a writer found running right after a stop that succeeded, names its container, and takes the run", async () => {
    const installation = await configured();
    await writeFile(
      path.join(installation.work, "containers"),
      [
        "audit 3f3f3f3f3f3f3f3f3f3f 3f3f3f3f3f3f running False 1 2026-12-14T18:46:51.94Z",
        // An ended `docker compose run` of the same service is not live, and is not named.
        "audit 4e4e4e4e4e4e4e4e4e4e 4e4e4e4e4e4e exited True 0 2026-12-14T17:00:00Z",
        "",
      ].join("\n"),
    );
    const result = await backup(installation, { RESTARTS_ONCE: "audit" });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "the audit worker is running again after it was stopped (container 3f3f3f3f3f3f, the service's own, running since 2026-12-14T18:46:51.94Z, restarted 1 time(s) by its restart policy); stopping it again.",
    );
    expect(result.output).not.toContain("4e4e4e4e4e4e");
    expect(result.output).toMatch(/quiesced \(every writer stopped\), complete and checked/u);
    // Sealed again before its second stop, and every part taken with both stopped.
    expect(await installation.lines("audit-reads")).toEqual(["0", "0"]);
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "stop audit",
      "anchors",
      "database ",
      "export",
      "files ",
      "check",
      "manifest",
      "start audit",
      "start api",
    ]);
    // Docker was given its moment after each stop: the API's, and both of the audit worker's.
    expect(await installation.lines("sleeps")).toEqual(["2", "2", "2"]);
    expect(await installation.lines("running")).toEqual(["audit", "api"]);
    expect(await status(installation)).toMatchObject({ kind: "quiesced", result: "succeeded" });
  });

  it("gives Docker a moment after a stop, and stops again a writer it starts in it", async () => {
    const installation = await configured();
    const result = await backup(installation, { RESTARTS_LATE: "audit" });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "the audit worker is running again after it was stopped (Docker named no container); stopping it again.",
    );
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "stop audit",
      "anchors",
      "database ",
      "export",
      "files ",
      "check",
      "manifest",
      "start audit",
      "start api",
    ]);
  });

  it("stops again a writer whose stop failed, before any after it, and takes the run", async () => {
    const installation = await configured();
    const result = await backup(installation, { FAIL_STOP_ONCE: "api" });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "the API (and every module with it) did not stop; stopping it again.",
    );
    // The audit worker is stopped only once the API is.
    expect(await order(installation)).toEqual([
      "stop api",
      "stop api",
      "stop audit",
      "anchors",
      "database ",
      "export",
      "files ",
      "check",
      "manifest",
      "start audit",
      "start api",
    ]);
  });

  // Review of #278: the API is confirmed stopped before the audit worker seals its last and stops, so
  // what an API that ran again wrote is sealed, and covered by the worker's final checkpoint.
  it("stops the API again, found running after its stop, before the audit worker seals what it wrote and stops", async () => {
    const installation = await configured();
    // The record the API wrote when it ran again, unsealed until the worker's sealer passes.
    await writeFile(path.join(installation.work, "unsealed-reads"), "1\n");
    const result = await backup(installation, { RESTARTS_ONCE: "api" });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "the API (and every module with it) is running again after it was stopped (Docker named no container); stopping it again.",
    );
    expect(await installation.lines("audit-reads")).toEqual(["1", "0"]);
    expect(await order(installation)).toEqual([
      "stop api",
      "stop api",
      "stop audit",
      "anchors",
      "database ",
      "export",
      "files ",
      "check",
      "manifest",
      "start audit",
      "start api",
    ]);
    // A moment after each of the API's stops, the wait for the sealer, and a moment after the worker's.
    expect(await installation.lines("sleeps")).toEqual(["2", "2", "2", "2"]);
  });

  it("backs nothing up when the API runs again once the audit worker has stopped, and stops nothing again", async () => {
    const installation = await configured();
    const result = await backup(installation, { STARTS_WITH_STOP: "api" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the API (and every module with it) could not be stopped, or started again (it is running); nothing was backed up, and what was stopped is started again.",
    );
    // What it wrote after the worker's last seal could not be sealed: the API is not stopped again.
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "start audit",
      "start api",
    ]);
    expect(await installation.exists("state/quiesced")).toBe(false);
  });

  it("backs nothing up when a writer it stopped is paused a moment later, and stops it no more", async () => {
    const installation = await configured();
    const result = await backup(installation, { PAUSES_LATE: "audit" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the audit worker is paused, which is not stopped: a quiesced backup never takes it for stopped, nor unpauses it. Nothing was backed up, and what was stopped is started again.",
    );
    expect(await order(installation)).toEqual([
      "stop api",
      "stop audit",
      "start audit",
      "start api",
    ]);
  });

  it("never stops a writer it did not stop, found running: it backs nothing up at once", async () => {
    const installation = await configured(["api"]);
    const result = await backup(installation, { STARTS_WITH_STOP: "audit" });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "the audit worker could not be stopped, or started again (it is running); nothing was backed up",
    );
    expect(await order(installation)).toEqual(["stop api", "start api"]);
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
        "anchors",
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
