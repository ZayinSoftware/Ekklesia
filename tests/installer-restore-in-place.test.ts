import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  EARLY_RELEASE,
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * An in-place restore (ADR 0102 §15; slice S8-5), each of the installer's own functions run with
 * Docker, Compose and the database script stubbed: whatever would start, change or back up an instance
 * refused while its in-place restore is neither restored nor put back, naming the one command that goes
 * on; a restore under way continued only from the run it began with, a stopped one never; every service
 * stopped, then each part of the installation's data set aside once, with its progress recorded, so an
 * interrupted run never sets aside what the restore has put in its place and a volume emptied in part is
 * never taken for one left as it was; the host's own checkpoint file, as the services stopped, given to
 * the check beside the anchors copies; leaving isolation by an install run, recorded `returning` before
 * it starts and `restored` only once it ends; `--put-back` until then, from wherever an earlier run of
 * it stopped, and never after; `--remove-replaced` only once restored. The real cluster, volumes, share,
 * anchors and audit worker are in scripts/test-backup-share-host.sh, section 18.
 */

afterAll(removeScratch);

const execFileAsync = promisify(execFile);

const RUN = "20261207T023005Z-3c3c3c3c";
const REPLACED = "ab12cd34";
const KEPT_DATABASE = `ekklesia_replaced_${REPLACED}`;
const KEPT_VOLUME = `ekklesia-main_object-storage-data-replaced-${REPLACED}`;
const LIVE_VOLUME = "ekklesia-main_object-storage-data";

/**
 * What every test here runs with: the owner role's URL (the database's name), the installer the last
 * install run was made by, every Docker, Compose and database action recorded in $WORK/calls instead of
 * run, and install(1) without the owners an unprivileged test cannot give.
 */
const SETUP = [
  'mkdir -p "$etc_directory/env" "$state_directory/logs" "$state_directory/steps"',
  "compose_args=(--project-name ekklesia-main --file compose.yaml)",
  `printf 'EKKLESIA_MIGRATION_DATABASE_URL=postgresql://ekklesia_owner:owner-secret@postgres:5432/ekklesia\\n' >"$etc_directory/env/migrations.env"`,
  `printf 'installer=/opt/ekklesia/0.9.30/deploy/ekklesia-install\\n' >"$etc_directory/installed-with"`,
  'install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
  'call() { printf "%s\\n" "$*" >>"$WORK/calls"; }',
  'compose() { call "COMPOSE $*"; }',
  'compose_up() { shift; call "UP $*"; }',
  'set_aside_database() { call "DATABASE $1 $(in_place_kept_database)"; }',
  'in_place_databases() { echo "database=1 kept=1"; }',
  "act_provision() { call PROVISION; }",
  'in_place_room() { call ROOM; echo "2048 104857600"; }',
  'in_place_volume_copy() { call "COPY $1 $2"; }',
  'in_place_volume_empty() { call "EMPTY $1"; }',
  'volume_exists() { [[ -f "$WORK/volume-$1" ]]; }',
  'docker() { call "DOCKER $*"; }',
  "install_run() { call INSTALL-RUN; }",
  "write_record() { :; }",
].join("\n");

/** The in-place restore's own record, with the given result and anything more. */
async function record(
  installation: Installation,
  result: string,
  more: readonly string[] = [],
): Promise<void> {
  await mkdir(path.join(installation.work, "state/in-place"), { recursive: true });
  await writeFile(
    path.join(installation.work, "state/in-place/record"),
    [
      "mode=in-place",
      `run=${RUN}`,
      `installation=${INSTALLATION}`,
      "computer=church-server",
      `result=${result}`,
      "at=2026-12-14T20:00:00Z",
      `replaced=${REPLACED}`,
      "started=2026-12-14T19:00:00Z",
      ...more,
      "",
    ].join("\n"),
  );
}

/** How far setting aside (or putting back) came, as the progress file records it. */
async function progress(installation: Installation, lines: readonly string[]): Promise<void> {
  await mkdir(path.join(installation.work, "state/in-place"), { recursive: true });
  await writeFile(
    path.join(installation.work, "state/in-place/set-aside"),
    lines.map((line) => `${line}\n`).join(""),
  );
}

describe("restore in place: what holds the instance until it ends", () => {
  it("refuses whatever would start, change or back it up, wherever a fenced instance is refused, and names the one command that goes on", async () => {
    const installation = await Installation.create();
    const saved = `--answers ${installation.work}/etc/answers`;
    const command = `sudo /opt/ekklesia/0.9.30/deploy/ekklesia-install restore --mode in-place --instance main ${saved}`;
    const expected: Record<string, string[]> = {
      "in-progress": [
        `of run ${RUN}, begun 2026-12-14T19:00:00Z and not finished`,
        `To go on: ${command}; to put back what it replaced instead: ${command} --put-back`,
      ],
      stopped: [
        `of run ${RUN} STOPPED: its audit history does not agree with the anchors (checkpoint 7 differs)`,
        `Put back what it replaced: ${command} --put-back`,
      ],
      verified: [`of run ${RUN}, verified isolated, leaving isolation`, `To go on: ${command}.`],
      returning: [`of run ${RUN}, verified isolated, leaving isolation`, `To go on: ${command}.`],
      "putting-back": [`of run ${RUN}, being put back`, `To go on: ${command} --put-back`],
    };
    for (const [result, words] of Object.entries(expected)) {
      await record(installation, result, ["reason=checkpoint 7 differs"]);
      const outcome = await installation.run(
        [SETUP, "refuse_fenced_instance && echo NOT-REFUSED"].join("\n"),
      );
      expect(outcome.code, `${result}: ${outcome.output}`).toBe(1);
      expect(outcome.output).toContain("instance main is being restored in place, ");
      for (const word of words) expect(outcome.output, result).toContain(word);
      expect(outcome.output).toContain("this command was refused, and nothing was changed.");
      expect(outcome.output).not.toContain("NOT-REFUSED");
      // The restore itself, its --put-back and its --remove-replaced are never refused by it.
      const own = await installation.run(
        [SETUP, "in_place_command=1; refuse_fenced_instance && echo NOT-REFUSED"].join("\n"),
      );
      expect(own.output, result).toContain("NOT-REFUSED");
    }
    for (const result of ["restored", "put-back"]) {
      await record(installation, result);
      const outcome = await installation.run(
        [SETUP, "refuse_fenced_instance && echo NOT-REFUSED"].join("\n"),
      );
      expect(outcome.output, result).toContain("NOT-REFUSED");
    }
  });

  it("names the default roots' command without --answers, the installer the installation was made by", async () => {
    const installation = await Installation.create();
    await record(installation, "in-progress");
    const outcome = await installation.run(
      [
        SETUP,
        "etc_root=/etc/ekklesia; state_root=/var/lib/ekklesia; in_place_next_command; echo; in_place_next_command --put-back; echo",
        'etc_root="$WORK"; state_root="$WORK/state-root"; rm "$etc_directory/installed-with"; in_place_next_command; echo',
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(outcome.output.split("\n").slice(0, 3)).toEqual([
      "sudo /opt/ekklesia/0.9.30/deploy/ekklesia-install restore --mode in-place --instance main",
      "sudo /opt/ekklesia/0.9.30/deploy/ekklesia-install restore --mode in-place --instance main --put-back",
      `sudo ekklesia-install restore --mode in-place --instance main --answers ${installation.work}/etc/answers`,
    ]);
  });

  it("continues one under way only from the run it began with, goes on leaving isolation once verified, and never continues a stopped one", async () => {
    const installation = await Installation.create();
    const check = (run: string, extra = ""): string =>
      [
        SETUP,
        `restore_run=${JSON.stringify(run)}; ${extra}`,
        "in_place_target_check",
        'echo "RUN=$restore_run RESUMING=$restore_resuming RETURNING=$in_place_returning COMMAND=$in_place_command"',
      ].join("\n");

    // None yet: a new one.
    let outcome = await installation.run(check(""));
    expect(outcome.output).toContain("RUN= RESUMING=0 RETURNING=0 COMMAND=1");

    await record(installation, "in-progress");
    outcome = await installation.run(check(""));
    expect(outcome.output).toContain(`RUN=${RUN} RESUMING=1 RETURNING=0`);
    outcome = await installation.run(check(RUN));
    expect(outcome.output).toContain(`RUN=${RUN} RESUMING=1 RETURNING=0`);
    outcome = await installation.run(check("20261208T023005Z-4d4d4d4d"));
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      `is being restored in place from run ${RUN}; it continues from the run it began with (give --run ${RUN}, or no --run). Nothing was changed.`,
    );

    for (const result of ["verified", "returning"]) {
      await record(installation, result);
      outcome = await installation.run(check(""));
      expect(outcome.output, result).toContain("RESUMING=0 RETURNING=1");
    }

    await record(installation, "stopped", ["reason=checkpoint 7 differs"]);
    outcome = await installation.run(check(""));
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      `in-place restore of run ${RUN} STOPPED: its audit history does not agree with the anchors (checkpoint 7 differs). A stopped restore is never continued`,
    );
    // A plan reads, and --put-back says itself what it takes.
    outcome = await installation.run(check("", "restore_plan=1"));
    expect(outcome.code, outcome.output).toBe(0);
    outcome = await installation.run(check("", "in_place_action=put-back"));
    expect(outcome.code, outcome.output).toBe(0);

    await record(installation, "putting-back");
    outcome = await installation.run(check(""));
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain("is being put back, and that did not finish");

    await record(installation, "restored", ["restored=2026-12-14T21:00:00Z"]);
    outcome = await installation.run(check(""));
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      `what that restore replaced is still kept aside. Remove it first (sudo /opt/ekklesia/0.9.30/deploy/ekklesia-install restore --mode in-place --instance main --answers ${installation.work}/etc/answers --remove-replaced)`,
    );
    await record(installation, "restored", ["replaced-removed=2026-12-15T09:00:00Z"]);
    outcome = await installation.run(check(""));
    expect(outcome.output).toContain("RUN= RESUMING=0 RETURNING=0");
    await record(installation, "put-back");
    outcome = await installation.run(check(""));
    expect(outcome.output).toContain("RUN= RESUMING=0 RETURNING=0");

    await record(installation, "whatever");
    outcome = await installation.run(check(""));
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain("in-place restore record");
    expect(outcome.output).toContain("is damaged; nothing was changed.");
  });

  it("is refused itself where a fence, an upgrade or a rotation under way holds the instance", async () => {
    const installation = await Installation.create();
    await writeFile(path.join(installation.work, "state/fenced"), "at=2026-12-14T18:00:00Z\n");
    let outcome = await installation.run(
      [SETUP, 'fenced_file() { echo "$state_directory/fenced"; }', "in_place_target_check"].join(
        "\n",
      ),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain("instance main is fenced");
    await rm(path.join(installation.work, "state/fenced"));
    outcome = await installation.run(
      [
        SETUP,
        // An upgrade under way, its rollback not begun.
        'upgrade_under_way() { :; }; recorded_upgrade() { [[ "$1" == rollback* ]] || echo 0.9.30; }; upgrade_next_command() { echo upgrade; }',
        "in_place_target_check",
      ].join("\n"),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain("instance main is being upgraded");
    // A rotation under way: the credentials in place may be part old, part new.
    await writeFile(path.join(installation.work, "state/rotate"), "started=2026-12-14T19:00:00Z\n");
    outcome = await installation.run([SETUP, "in_place_target_check"].join("\n"));
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain("instance main's credentials are being replaced");
    expect(await installation.read("calls")).toBeUndefined();
  });
});

describe("restore in place: the installation's own answers", () => {
  it("take the installed release as it is, an early version too, without being told so again", async () => {
    const installation = await Installation.create();
    const { code, output } = await installation.run(
      [
        SETUP,
        EARLY_RELEASE,
        "in_place_answers; check_installed_release",
        'echo "RESTORES $release_version prerelease=$release_prerelease at ${answers[HOSTNAME]}"',
      ].join("\n"),
      { answers: {} },
    );
    expect(code, output).toBe(0);
    expect(output).toContain("RESTORES 0.9.0 prerelease=true at hope.example");
  });
});

describe("restore in place: setting the installation's data aside", () => {
  const SET_ASIDE = [
    SETUP,
    `restore_mode=in-place; restore_chosen[run]=${RUN}`,
    'mkdir -p "$state_directory/modules/signage" "$state_directory/audit"',
    'echo package >"$state_directory/modules/signage/package"',
    'echo "{\\"checkpoints\\":[9]}" >"$state_directory/audit/checkpoints.json"',
  ].join("\n");

  it("stops every service first, then sets each part aside once: the audit worker's state, the database, the objects copied and compared before they are emptied, and module storage", async () => {
    const installation = await Installation.create();
    await record(installation, "in-progress");
    const outcome = await installation.run(
      [SET_ASIDE, "act_in_place_set_aside && verify_in_place_set_aside() { :; }"].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      "COMPOSE down --remove-orphans",
      "ROOM",
      "UP postgres",
      `DATABASE set-aside ${KEPT_DATABASE}`,
      "PROVISION",
      `DOCKER volume create --label com.docker.compose.project=ekklesia-main --label org.ekklesia.install.id=${INSTALLATION} --label org.ekklesia.install.instance=main ${KEPT_VOLUME}`,
      `COPY ${LIVE_VOLUME} ${KEPT_VOLUME}`,
      `EMPTY ${LIVE_VOLUME}`,
    ]);
    expect(await installation.lines("state/in-place/set-aside")).toEqual([
      "audit=kept",
      "database=kept",
      "objects=emptied",
      "modules=kept",
    ]);
    expect(await installation.read("state/in-place/audit.before/checkpoints.json")).toBe(
      '{"checkpoints":[9]}\n',
    );
    expect(await installation.read(`state/modules.replaced-${REPLACED}/signage/package`)).toBe(
      "package\n",
    );
    expect(await installation.exists("state/modules/signage")).toBe(false);
    expect(await installation.mode("state/modules")).toBe("755");
    expect(outcome.output).toContain(
      `The database: kept as ${KEPT_DATABASE}, which nothing may connect to; a new, empty one made, its roles provisioned.`,
    );
    expect(outcome.output).toContain(
      `The objects: copied whole into the volume ${KEPT_VOLUME}, compared, then emptied where they were.`,
    );
  });

  it("is verified only with every part set aside, the copy there and the cluster holding both databases", async () => {
    const installation = await Installation.create();
    await record(installation, "in-progress");
    await installation.run([SET_ASIDE, "act_in_place_set_aside"].join("\n"));
    const verify = (stubs: string): Promise<{ code: number | null; output: string }> =>
      installation.run(
        [SET_ASIDE, stubs, "verify_in_place_set_aside && echo VERIFIED || echo NOT-VERIFIED"].join(
          "\n",
        ),
      );
    expect((await verify(`touch "$WORK/volume-${KEPT_VOLUME}"`)).output).toContain("VERIFIED\n");
    expect((await verify(`rm -f "$WORK/volume-${KEPT_VOLUME}"`)).output).toContain("NOT-VERIFIED");
    expect(
      (
        await verify(
          `touch "$WORK/volume-${KEPT_VOLUME}"; in_place_databases() { echo "database=1 kept=0"; }`,
        )
      ).output,
    ).toContain("NOT-VERIFIED");
    await progress(installation, [
      "audit=kept",
      "database=kept",
      "objects=emptying",
      "modules=kept",
    ]);
    expect((await verify(`touch "$WORK/volume-${KEPT_VOLUME}"`)).output).toContain("NOT-VERIFIED");
  });

  it("goes on from where an interrupted run stopped, never setting aside again what the restore put in its place", async () => {
    const installation = await Installation.create();
    await record(installation, "in-progress");
    // Copied, then stopped while the live volume was being emptied; module storage moved before its
    // progress was recorded, and the restore's new module storage begun.
    await progress(installation, ["audit=kept", "database=kept", "objects=emptying"]);
    await mkdir(path.join(installation.work, "state/in-place/audit.before"), { recursive: true });
    await mkdir(path.join(installation.work, `state/modules.replaced-${REPLACED}/signage`), {
      recursive: true,
    });
    await writeFile(
      path.join(installation.work, `state/modules.replaced-${REPLACED}/signage/package`),
      "package\n",
    );
    const outcome = await installation.run(
      [
        SETUP,
        `restore_mode=in-place; restore_chosen[run]=${RUN}`,
        'mkdir -p "$state_directory/modules/half-made"',
        "act_in_place_set_aside",
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      "COMPOSE down --remove-orphans",
      "UP postgres",
      `EMPTY ${LIVE_VOLUME}`,
    ]);
    expect(await installation.lines("state/in-place/set-aside")).toEqual([
      "audit=kept",
      "database=kept",
      "objects=emptied",
      "modules=kept",
    ]);
    expect(await installation.read(`state/modules.replaced-${REPLACED}/signage/package`)).toBe(
      "package\n",
    );
    expect(await installation.exists("state/modules/half-made")).toBe(false);
  });

  it("records a volume as being emptied before it begins, so a run stopped there empties it again and never copies it", async () => {
    const installation = await Installation.create();
    await record(installation, "in-progress");
    await progress(installation, ["audit=kept", "database=kept", "objects=copied"]);
    await mkdir(path.join(installation.work, "state/in-place/audit.before"), { recursive: true });
    const outcome = await installation.run(
      [
        SETUP,
        `restore_mode=in-place; restore_chosen[run]=${RUN}; mkdir -p "$state_directory/modules"`,
        'in_place_volume_empty() { call "EMPTY $1"; cp "$(in_place_progress_file)" "$WORK/while-emptying"; return 1; }',
        "act_in_place_set_aside",
      ].join("\n"),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      `object storage's volume could not be emptied (its copy is ${KEPT_VOLUME}). Run the restore again to go on, or put it back:`,
    );
    expect(await installation.lines("while-emptying")).toContain("objects=emptying");
    expect(await installation.lines("state/in-place/set-aside")).toContain("objects=emptying");
    expect(await installation.lines("calls")).not.toContain(`COPY ${LIVE_VOLUME} ${KEPT_VOLUME}`);
  });

  it("sets nothing aside without room for the copy of the objects, with 1 GiB to spare", async () => {
    const installation = await Installation.create();
    await record(installation, "in-progress");
    const outcome = await installation.run(
      [
        SET_ASIDE,
        'in_place_room() { call ROOM; echo "2097152 2097152"; }',
        "act_in_place_set_aside",
      ].join("\n"),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      "object storage's volume holds 2.0 GiB, which an in-place restore keeps aside as a copy, and the filesystem Docker keeps its volumes on has 2.0 GiB free: free 1.0 GiB there (1 GiB is kept to spare), then run the restore again. Nothing of the data was set aside.",
    );
    expect(await installation.lines("calls")).toEqual(["COMPOSE down --remove-orphans", "ROOM"]);
    expect(await installation.exists(`state/modules.replaced-${REPLACED}`)).toBe(false);
  });

  it("makes again, whole, a copy an interrupted run began, and empties nothing when the copy does not compare", async () => {
    const installation = await Installation.create();
    await record(installation, "in-progress");
    await progress(installation, ["audit=kept", "database=kept"]);
    await writeFile(path.join(installation.work, `volume-${KEPT_VOLUME}`), "");
    const outcome = await installation.run(
      [
        SET_ASIDE,
        'in_place_volume_copy() { call "COPY $1 $2"; return 1; }',
        "act_in_place_set_aside",
      ].join("\n"),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      `object storage's volume could not be copied whole into ${KEPT_VOLUME}; nothing of it was emptied.`,
    );
    const calls = await installation.lines("calls");
    expect(calls).toContain(`DOCKER volume rm ${KEPT_VOLUME}`);
    expect(calls.indexOf(`DOCKER volume rm ${KEPT_VOLUME}`)).toBeLessThan(
      calls.indexOf(`COPY ${LIVE_VOLUME} ${KEPT_VOLUME}`),
    );
    expect(calls.some((call) => call.startsWith("EMPTY"))).toBe(false);
    expect(calls.some((call) => call.startsWith("DATABASE"))).toBe(false);
  });

  it("works on a volume only through a container with no network, a read-only root and only the capabilities a copy needs", async () => {
    const installation = await Installation.create();
    const outcome = await installation.run(
      [
        SETUP,
        "pinned_postgres_image() { echo postgres:pinned; }",
        `in_place_volume_shell 'true' "${LIVE_VOLUME}:/from:ro" "${KEPT_VOLUME}:/to"`,
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      `DOCKER run --rm --network none --read-only --user 0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add FSETID --security-opt no-new-privileges --label org.ekklesia.install.id=0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b --label org.ekklesia.install.instance=main --mount type=volume,source=${LIVE_VOLUME},target=/from,volume-nocopy,readonly --mount type=volume,source=${KEPT_VOLUME},target=/to,volume-nocopy --entrypoint sh postgres:pinned -ec true`,
    ]);
  });

  it("calls a volume copied only once the copy is on the disk and both hold the same, and never one that could not be read", async () => {
    // Emptying the original is the next step: a copy that a power cut could still take would be the last one.
    const copy = async (digests: string) => {
      const installation = await Installation.create();
      const outcome = await installation.run(
        [
          `in_place_volume_shell() { printf '%s\\n' "\${1%%$'\\n'*} \${*:2}" >>"$WORK/calls"; [[ "$1" == cp* ]] || printf '%s\\n' ${digests}; }`,
          `in_place_volume_copy "${LIVE_VOLUME}" "${KEPT_VOLUME}" && echo "copied $volume_copied" || echo refused`,
        ].join("\n"),
      );
      return { calls: await installation.lines("calls"), output: outcome.output.trim() };
    };
    const [one, other] = ["a".repeat(64), "b".repeat(64)];
    const copied = await copy(`${one} ${one}`);
    expect(copied.output).toBe(`copied ${one}`);
    expect(copied.calls[0]).toBe(
      `cp -a /from/. /to/; sync -f /to ${LIVE_VOLUME}:/from:ro ${KEPT_VOLUME}:/to`,
    );
    expect(copied.calls[1]).toContain(`${LIVE_VOLUME}:/from:ro ${KEPT_VOLUME}:/to:ro`);
    expect((await copy(`${one} ${other}`)).output).toBe("refused");
    expect((await copy(one)).output).toBe("refused");
  });
});

describe("restore in place: the run's module storage", () => {
  it("is there when the roles are provisioned once more, for each module's login and what its tables need", async () => {
    // Found on a real server: the roles were provisioned while module storage was empty and never again, so
    // the restored modules reached none of their tables, and the API didn't start.
    const installation = await Installation.create();
    await record(installation, "in-progress");
    const outcome = await installation.run(
      [
        SETUP,
        'act_provision() { call "PROVISION $(ls "$state_directory/modules")"; }',
        "modules_record_problem() { :; }; module_storage_problem() { :; }",
        'mkdir -p "$(restore_staged modules)/signage" "$state_directory/modules/half"',
        'act_in_place_modules && verify_in_place_modules && call "VERIFIED"',
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual(["PROVISION signage", "VERIFIED"]);
  });
});

describe("restore in place: the check reads the host's own checkpoint file", () => {
  it("gives the copy kept as the services stopped to the check, beside the anchors copies, only in place", async () => {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "state/in-place/audit.before"), { recursive: true });
    await mkdir(path.join(installation.work, "state/in-place/anchors"), { recursive: true });
    await writeFile(
      path.join(installation.work, "state/in-place/audit.before/checkpoints.json"),
      '{"host":true}\n',
    );
    let outcome = await installation.run(
      [SETUP, "restore_mode=in-place; in_place_host_copy; restore_anchor_file host"].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(outcome.output.trim()).toBe(`${installation.work}/state/in-place/anchors/host.json`);
    expect(await installation.read("state/in-place/anchors/host.json")).toBe('{"host":true}\n');
    expect(await installation.mode("state/in-place/anchors/host.json")).toBe("644");
    outcome = await installation.run(
      [
        SETUP,
        'mkdir -p "$state_directory/restore-anchors"',
        "restore_mode=takeover; in_place_host_copy; restore_anchor_file host",
      ].join("\n"),
    );
    expect(outcome.output.trim()).toBe(`${installation.work}/state/restore-anchors/host.json`);
    expect(await installation.exists("state/restore-anchors/host.json")).toBe(false);
  });
});

describe("restore in place: leaving isolation, then restored", () => {
  it("is recorded returning before anything stops, stops the isolated services without the proxy's overlay, and removes the isolation", async () => {
    const installation = await Installation.create();
    await record(installation, "verified", ["checked=2026-12-14T20:00:00Z", "anchors=3"]);
    await mkdir(path.join(installation.work, "etc"), { recursive: true });
    await writeFile(path.join(installation.work, "etc/isolation.yaml"), "isolation\n");
    const outcome = await installation.run(
      [
        SETUP,
        'compose() { call "COMPOSE $* RESULT=$(recorded_in_place result)"; }',
        'compose_args=(--project-name ekklesia-main --file compose.yaml --file "$(overlay_file existing)" --file "$(isolation_file)")',
        "in_place_leave_isolation",
        'printf "ARG %s\\n" "${compose_args[@]}"; echo "ISOLATING=$restore_isolating"',
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      "COMPOSE down --remove-orphans RESULT=returning",
    ]);
    expect(outcome.output).toContain(
      `ARG --project-name\nARG ekklesia-main\nARG --file\nARG compose.yaml\nARG --file\nARG ${installation.work}/etc/ingress.yaml\nISOLATING=0`,
    );
    expect(await installation.exists("etc/isolation.yaml")).toBe(false);
    const lines = await installation.lines("state/in-place/record");
    expect(lines).toContain("result=returning");
    expect(lines).toContain("checked=2026-12-14T20:00:00Z");
    expect(lines).toContain("anchors=3");
    expect(lines).toContain(`replaced=${REPLACED}`);
  });

  it("is restored only once the install run ends, its history and the command that removes what it replaced said", async () => {
    const installation = await Installation.create();
    await record(installation, "returning", ["checked=2026-12-14T20:00:00Z", "anchors=3"]);
    await writeFile(
      path.join(installation.work, "state/history"),
      "install 2026-12-01T10:00:00Z\n",
    );
    const outcome = await installation.run(
      [SETUP, "composition_description() { echo 'release 0.9.30'; }", "in_place_return"].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual(["INSTALL-RUN"]);
    const lines = await installation.lines("state/in-place/record");
    expect(lines).toContain("result=restored");
    expect(lines).toContain("anchors=3");
    const restored = lines.find((line) => line.startsWith("restored="));
    expect(restored).toMatch(/^restored=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u);
    expect(await installation.lines("state/history")).toEqual([
      "install 2026-12-01T10:00:00Z",
      `restore-in-place ${restored?.slice("restored=".length)} ${RUN}`,
    ]);
    expect(outcome.output).toContain(
      `What it replaced is kept aside: the database ${KEPT_DATABASE}, the volume ${KEPT_VOLUME} and ${installation.work}/state/modules.replaced-${REPLACED}.`,
    );
    expect(outcome.output).toContain(
      `Once you are satisfied with the restored installation, remove it: sudo /opt/ekklesia/0.9.30/deploy/ekklesia-install restore --mode in-place --instance main --answers ${installation.work}/etc/answers --remove-replaced`,
    );
    expect(outcome.output).toContain(`Restored: run ${RUN}`);
    // Status then names it, and what is kept aside.
    const status = await installation.run([SETUP, "in_place_status_words"].join("\n"));
    expect(status.output).toContain(
      `of run ${RUN}, restored ${restored?.slice("restored=".length)}, checked against 3 anchors copies; the live installation. What it replaced is kept aside (database ${KEPT_DATABASE}, volume ${KEPT_VOLUME}, ${installation.work}/state/modules.replaced-${REPLACED})`,
    );
  });

  it("is not restored while the install run leaves a step that needs a terminal", async () => {
    const installation = await Installation.create();
    await record(installation, "returning");
    const outcome = await installation.run(
      [SETUP, "install_run() { call INSTALL-RUN; owner_pending=1; }", "in_place_return"].join("\n"),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      "left a step that needs a terminal pending, so the restore has not ended",
    );
    expect(await installation.lines("state/in-place/record")).toContain("result=returning");
  });
});

describe("restore in place: --put-back", () => {
  const SET_ASIDE_WHOLE = ["audit=kept", "database=kept", "objects=emptied", "modules=kept"];

  async function setAside(installation: Installation, result: string): Promise<void> {
    await record(installation, result);
    await progress(installation, SET_ASIDE_WHOLE);
    for (const directory of [
      "state/in-place/audit.before",
      "state/audit",
      `state/modules.replaced-${REPLACED}/signage`,
      "state/modules/restored-run",
      "etc",
    ]) {
      await mkdir(path.join(installation.work, directory), { recursive: true });
    }
    await writeFile(
      path.join(installation.work, "state/in-place/audit.before/checkpoints.json"),
      "before\n",
    );
    await writeFile(path.join(installation.work, "state/audit/checkpoints.json"), "restored\n");
    await writeFile(
      path.join(installation.work, `state/modules.replaced-${REPLACED}/signage/package`),
      "package\n",
    );
    await writeFile(path.join(installation.work, "etc/isolation.yaml"), "isolation\n");
    await writeFile(path.join(installation.work, `volume-${KEPT_VOLUME}`), "");
  }

  it("puts back every part, then starts the installation as it was by an install run", async () => {
    const installation = await Installation.create();
    await setAside(installation, "verified");
    // What an interrupted run of the restore left staged: the run's files.
    await mkdir(path.join(installation.work, "state-root/.restore/main.files/objects"), {
      recursive: true,
    });
    const outcome = await installation.run(
      [
        SETUP,
        "confirm_name=main; composition_description() { echo 'release 0.9.30'; }",
        "in_place_put_back",
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      "COMPOSE down --remove-orphans",
      "UP postgres",
      `DATABASE put-back ${KEPT_DATABASE}`,
      `EMPTY ${LIVE_VOLUME}`,
      `COPY ${KEPT_VOLUME} ${LIVE_VOLUME}`,
      `DOCKER volume rm ${KEPT_VOLUME}`,
      "INSTALL-RUN",
    ]);
    expect(await installation.lines("state/in-place/set-aside")).toEqual([
      "database=back",
      "objects=back",
      "modules=back",
      "audit=back",
    ]);
    expect(await installation.read("state/modules/signage/package")).toBe("package\n");
    expect(await installation.exists("state/modules/restored-run")).toBe(false);
    expect(await installation.exists(`state/modules.replaced-${REPLACED}`)).toBe(false);
    expect(await installation.read("state/audit/checkpoints.json")).toBe("before\n");
    expect(await installation.read("state/in-place/audit.after/checkpoints.json")).toBe(
      "restored\n",
    );
    expect(await installation.exists("etc/isolation.yaml")).toBe(false);
    expect(await installation.exists("state-root/.restore/main.files")).toBe(false);
    expect(await installation.lines("state/in-place/record")).toContain("result=put-back");
    expect(outcome.output).toContain(`Put back: run ${RUN}`);
  });

  it("has the install run provision the roles again, with the modules that are back", async () => {
    // The restore closed their logins: it provisions while no module is there.
    const installation = await Installation.create();
    await setAside(installation, "verified");
    const outcome = await installation.run(
      [
        SETUP,
        'printf "inputs=made\\n" >"$state_directory/steps/provision"',
        'install_run() { call "INSTALL-RUN provisioned=$(step_recorded_inputs provision 2>/dev/null) $(ls "$state_directory/modules")"; }',
        "confirm_name=main; composition_description() { echo 'release 0.9.30'; }",
        "in_place_put_back",
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect((await installation.lines("calls")).at(-1)).toBe("INSTALL-RUN provisioned= signage");
  });

  it("starts the installation with the Compose files it is set up with: its proxy's overlay again, never the isolation it removed", async () => {
    // Found by the backup host test: the install run named the removed isolation, and Compose refused it.
    const installation = await Installation.create();
    await setAside(installation, "verified");
    const outcome = await installation.run(
      [
        SETUP,
        'compose_args+=(--file "$(overlay_file existing)" --file "$(isolation_file)")',
        'files() { local i; for ((i = 0; i < ${#compose_args[@]}; i++)); do [[ "${compose_args[i]}" != --file ]] || printf " %s" "${compose_args[i + 1]##*/}"; done; }',
        'compose() { call "COMPOSE$(files) -- $*"; }',
        'install_run() { call "INSTALL-RUN$(files)"; }',
        "confirm_name=main; composition_description() { echo 'release 0.9.30'; }",
        "in_place_put_back",
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    const calls = await installation.lines("calls");
    expect(calls[0]).toBe("COMPOSE compose.yaml isolation.yaml -- down --remove-orphans");
    expect(calls.at(-1)).toBe("INSTALL-RUN compose.yaml ingress.yaml");
    expect(await installation.exists("etc/isolation.yaml")).toBe(false);
  });

  it("needs the instance's name typed, and changes nothing without it", async () => {
    const installation = await Installation.create();
    await setAside(installation, "stopped");
    const outcome = await installation.run([SETUP, "in_place_put_back"].join("\n"));
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      "needs the instance's name typed: --confirm main, or a terminal.",
    );
    expect(await installation.read("calls")).toBeUndefined();
    expect(await installation.lines("state/in-place/record")).toContain("result=stopped");
  });

  it("goes on from where an earlier run of it stopped, without asking again", async () => {
    const installation = await Installation.create();
    await setAside(installation, "putting-back");
    await progress(installation, [
      "audit=kept",
      "database=back",
      "objects=copied-back",
      "modules=kept",
    ]);
    const outcome = await installation.run([SETUP, "in_place_put_back"].join("\n"));
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      "COMPOSE down --remove-orphans",
      `DOCKER volume rm ${KEPT_VOLUME}`,
      "INSTALL-RUN",
    ]);
  });

  it("copies the objects back when a restore stopped while it was emptying them, and only removes a copy when it never began to", async () => {
    let installation = await Installation.create();
    await setAside(installation, "in-progress");
    await progress(installation, ["audit=kept", "database=kept", "objects=emptying"]);
    let outcome = await installation.run(
      ["confirm_name=main", SETUP, "in_place_put_back"].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toContain(`COPY ${KEPT_VOLUME} ${LIVE_VOLUME}`);

    // Copied, never emptied: the live volume was not changed; the copy goes.
    installation = await Installation.create();
    await setAside(installation, "in-progress");
    await progress(installation, ["audit=kept", "database=kept", "objects=copied"]);
    outcome = await installation.run(["confirm_name=main", SETUP, "in_place_put_back"].join("\n"));
    expect(outcome.code, outcome.output).toBe(0);
    let calls = await installation.lines("calls");
    expect(calls.some((call) => call.startsWith("EMPTY") || call.startsWith("COPY"))).toBe(false);
    expect(calls).toContain(`DOCKER volume rm ${KEPT_VOLUME}`);

    // Stopped before it recorded anything of the objects: a copy it began is removed, nothing emptied.
    installation = await Installation.create();
    await setAside(installation, "in-progress");
    await progress(installation, ["audit=kept"]);
    outcome = await installation.run(["confirm_name=main", SETUP, "in_place_put_back"].join("\n"));
    expect(outcome.code, outcome.output).toBe(0);
    calls = await installation.lines("calls");
    expect(calls).toEqual([
      "COMPOSE down --remove-orphans",
      "UP postgres",
      `DATABASE put-back ${KEPT_DATABASE}`,
      `DOCKER volume rm ${KEPT_VOLUME}`,
      "INSTALL-RUN",
    ]);
    // Module storage it moved before recording it is moved back all the same.
    expect(await installation.read("state/modules/signage/package")).toBe("package\n");
  });

  it("is refused once the restore has finished, and where there is nothing to put back", async () => {
    let installation = await Installation.create();
    await record(installation, "restored", ["restored=2026-12-14T21:00:00Z"]);
    let outcome = await installation.run(
      ["confirm_name=main", SETUP, "in_place_put_back"].join("\n"),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      `in-place restore of run ${RUN} has finished: the installation has written to the restored data since, and its audit history has gone on from it, so what it replaced is not put back.`,
    );
    expect(await installation.read("calls")).toBeUndefined();
    installation = await Installation.create();
    outcome = await installation.run(["confirm_name=main", SETUP, "in_place_put_back"].join("\n"));
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      "instance main has no in-place restore whose replaced data could be put back; nothing was changed.",
    );
  });
});

describe("restore in place: --remove-replaced", () => {
  it("removes what was kept aside only once restored, and records it", async () => {
    const installation = await Installation.create();
    await record(installation, "verified");
    let outcome = await installation.run(
      ["confirm_name=main", SETUP, "in_place_remove_replaced"].join("\n"),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      "What it replaced is removed only once it is restored; nothing was changed.",
    );

    await record(installation, "restored", ["restored=2026-12-14T21:00:00Z", "anchors=3"]);
    await mkdir(path.join(installation.work, `state/modules.replaced-${REPLACED}`), {
      recursive: true,
    });
    await writeFile(path.join(installation.work, `volume-${KEPT_VOLUME}`), "");
    outcome = await installation.run(
      ["confirm_name=main", SETUP, "in_place_remove_replaced"].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(await installation.lines("calls")).toEqual([
      `DATABASE remove ${KEPT_DATABASE}`,
      `DOCKER volume rm ${KEPT_VOLUME}`,
    ]);
    expect(await installation.exists(`state/modules.replaced-${REPLACED}`)).toBe(false);
    const lines = await installation.lines("state/in-place/record");
    expect(lines).toContain("result=restored");
    expect(lines).toContain("restored=2026-12-14T21:00:00Z");
    expect(lines.some((line) => /^replaced-removed=\d{4}-/u.test(line))).toBe(true);

    outcome = await installation.run(
      ["confirm_name=main", SETUP, "in_place_remove_replaced"].join("\n"),
    );
    expect(outcome.code).toBe(1);
    expect(outcome.output).toContain(
      "holds no data an in-place restore replaced; nothing was changed.",
    );
    const status = await installation.run([SETUP, "in_place_status_words"].join("\n"));
    expect(status.output).toMatch(/\. What it replaced was removed \d{4}-/u);
  });
});

describe("restore in place: set-aside-database.sh", () => {
  async function script(
    args: readonly string[],
    state = "database=1 kept=1",
  ): Promise<{ code: number | null; output: string; calls: string }> {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-set-aside-"));
    await mkdir(path.join(work, "bin"));
    await writeFile(
      path.join(work, "bin", "docker"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>"${work}/calls"\ncat >>"${work}/calls"\necho "${state}"\n`,
    );
    await chmod(path.join(work, "bin", "docker"), 0o755);
    try {
      const { stdout, stderr } = await execFileAsync(
        "bash",
        [path.join(repositoryRoot, "deploy/scripts/set-aside-database.sh"), ...args],
        { env: { PATH: `${work}/bin:${process.env.PATH ?? "/usr/bin:/bin"}` } },
      );
      return {
        code: 0,
        output: stdout + stderr,
        calls: (await readFile(path.join(work, "calls"), "utf8").catch(() => "")) || "",
      };
    } catch (error) {
      const failure = error as { code?: number | null; stdout?: string; stderr?: string };
      return {
        code: failure.code ?? null,
        output: (failure.stdout ?? "") + (failure.stderr ?? ""),
        calls: (await readFile(path.join(work, "calls"), "utf8").catch(() => "")) || "",
      };
    }
  }

  it("takes only a plain PostgreSQL name and a known action, and runs nothing otherwise", async () => {
    for (const args of [
      ["set-aside", "ekklesia;drop"],
      ["set-aside", "Ekklesia_replaced"],
      ["set-aside", `x${"a".repeat(63)}`],
      ["rename", KEPT_DATABASE],
      ["set-aside"],
    ]) {
      const result = await script(args);
      expect(result.code, args.join(" ")).toBe(64);
      expect(result.calls).toBe("");
    }
  });

  it("runs in postgres as the bootstrap superuser, connected to the cluster's own database, the names as psql variables", async () => {
    const result = await script(["set-aside", KEPT_DATABASE, "--file", "compose.yaml"]);
    expect(result.code, result.output).toBe(0);
    const first = result.calls.split("\n")[0];
    expect(first).toBe(
      `compose --file compose.yaml exec -T --env SET_ASIDE_KEPT=${KEPT_DATABASE} postgres sh -c exec psql --no-psqlrc -Atq --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never --username "$POSTGRES_USER" --dbname postgres --set db="$POSTGRES_DB" --set kept="$SET_ASIDE_KEPT"`,
    );
    // No name is ever put into the SQL itself: every identifier is format()ed from a psql variable.
    expect(result.calls).not.toContain(KEPT_DATABASE.concat("'"));
    expect(result.calls).toContain("ALTER DATABASE %I RENAME TO %I', :'db', :'kept'");
    expect(result.calls).toContain("ALTER DATABASE %I WITH ALLOW_CONNECTIONS false', :'kept'");
    expect(result.calls).toContain("CREATE DATABASE %I', :'db'");
  });

  it("fails unless the cluster is left as the action leaves it", async () => {
    let result = await script(["set-aside", KEPT_DATABASE], "database=1 kept=0");
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "set-aside-database: set-aside left the cluster with database=1 kept=0, not database=1 kept=1.",
    );
    result = await script(["put-back", KEPT_DATABASE], "database=1 kept=0");
    expect(result.code, result.output).toBe(0);
    expect(result.calls).toContain("DROP DATABASE %I WITH (FORCE)', :'db'");
    result = await script(["remove", KEPT_DATABASE], "database=1 kept=1");
    expect(result.code).toBe(1);
    result = await script(["state", KEPT_DATABASE], "database=1 kept=1");
    expect(result.code).toBe(0);
    expect(result.output.trim()).toBe("database=1 kept=1");
  });
});

describe("restore in place for an upgrade's rollback (slice S9-3)", () => {
  /** An upgrade from 0.9.30 to 0.9.31 under way, its rollback begun the way given. */
  async function rollingBack(installation: Installation, way = "in-place"): Promise<void> {
    await writeFile(
      path.join(installation.work, "state/upgrade"),
      [
        "from=0.9.30",
        `from-revision=${"1".repeat(40)}`,
        "to=0.9.31",
        `to-revision=${"2".repeat(40)}`,
        "started=2026-12-14T18:00:00Z",
        "step=database",
        `run=${RUN}`,
        "rollback=2026-12-14T18:30:00Z",
        `rollback-way=${way}`,
        "",
      ].join("\n"),
    );
  }
  const rollbackOf = (installation: Installation) =>
    `sudo /opt/ekklesia/0.9.30/deploy/ekklesia-install rollback --instance main --answers ${installation.work}/etc/answers`;
  const restoreOf = (installation: Installation) =>
    `sudo /opt/ekklesia/0.9.30/deploy/ekklesia-install restore --mode in-place --instance main --answers ${installation.work}/etc/answers`;

  it("names the rollback as what goes on, and the restore's own command only for removing what it replaced", async () => {
    const installation = await Installation.create();
    await rollingBack(installation);
    await record(installation, "in-progress", ["upgrade-rollback=2026-12-14T18:00:00Z"]);
    const outcome = await installation.run(
      [
        SETUP,
        "in_place_next_command; echo; in_place_next_command --put-back; echo; in_place_next_command --remove-replaced; echo",
        "in_place_go_on_words; echo; restore_mode=in-place; restore_start_over; echo; in_place_status_words; echo",
      ].join("\n"),
    );
    expect(outcome.code, outcome.output).toBe(0);
    expect(outcome.output.trim().split("\n")).toEqual([
      rollbackOf(installation),
      rollbackOf(installation),
      `${restoreOf(installation)} --remove-replaced`,
      `Run the rollback again to go on: ${rollbackOf(installation)}.`,
      "The rollback cannot go on with it: investigate. What the upgrade left is kept aside, and ekklesia-install status says where the rollback stands.",
      `of run ${RUN}, the restore point of the upgrade being rolled back (in-progress): to finish the rollback: ${rollbackOf(installation)}`,
    ]);
    // An in-place restore of another upgrade's, or none, is described as any.
    await record(installation, "in-progress", ["upgrade-rollback=2026-12-01T00:00:00Z"]);
    const other = await installation.run([SETUP, "in_place_status_words"].join("\n"));
    expect(other.output).toContain(`of run ${RUN}, begun 2026-12-14T19:00:00Z and not finished`);
  });

  it("never continues a stopped one, nor offers to put back what the upgrade left", async () => {
    const installation = await Installation.create();
    await rollingBack(installation);
    await record(installation, "stopped", [
      "upgrade-rollback=2026-12-14T18:00:00Z",
      "reason=checkpoint 7 differs",
    ]);
    const words = await installation.run([SETUP, "in_place_status_words"].join("\n"));
    expect(words.output).toBe(
      `of run ${RUN}, the restore point of the upgrade being rolled back, STOPPED: its audit history does not agree with the anchors (checkpoint 7 differs). It stays isolated and never starts outside isolation (ADR 0102 §15): investigate. What the upgrade left is kept aside, and is not put back by the installer`,
    );
    const check = await installation.run(
      [SETUP, "rolling_back=1; restore_mode=in-place; in_place_target_check"].join("\n"),
    );
    expect(check.code).toBe(1);
    expect(check.output).toContain(
      `instance main's rollback restored its restore point, run ${RUN}, in place, and that restore STOPPED: its audit history does not agree with the anchors (checkpoint 7 differs). A stopped restore is never continued, and stays isolated (ADR 0102 §15): investigate. What the upgrade left is kept aside, and the installer does not put it back. Nothing was changed.`,
    );
    // The restore's own command is refused while the rollback is under way.
    const own = await installation.run(
      [SETUP, "restore_mode=in-place; in_place_action=put-back; in_place_target_check"].join("\n"),
    );
    expect(own.code).toBe(1);
    expect(own.output).toContain(
      `is being rolled back, and nothing else starts or changes it until the rollback ends: this command was refused, and nothing was changed. Run the rollback again to finish it: ${rollbackOf(installation)}.`,
    );
  });

  it("is begun without asking again, its record naming the upgrade it rolls back", async () => {
    for (const rolling of [0, 1]) {
      const installation = await Installation.create();
      await rollingBack(installation);
      const outcome = await installation.run(
        [
          SETUP,
          "restore_stage_files() { :; }; in_place_prepare() { :; }; in_place_room_check() { call ROOM-CHECK; }",
          'in_place_confirm() { call CONFIRM; }; run_step() { call "STEP $1"; }',
          `restore_chosen=([run]=${RUN}); restore_mode=in-place; rolling_back=${rolling}; in_place_now`,
        ].join("\n"),
      );
      expect(outcome.code, outcome.output).toBe(0);
      const calls = await installation.lines("calls");
      expect(calls.slice(0, 2), String(rolling)).toEqual(
        rolling ? ["ROOM-CHECK", "STEP compose"] : ["ROOM-CHECK", "CONFIRM"],
      );
      const kept = await installation.lines("state/in-place/record");
      expect(kept.includes("upgrade-rollback=2026-12-14T18:00:00Z"), String(rolling)).toBe(
        rolling === 1,
      );
    }
  });

  it("puts the restore point's modules record back for a rollback, and otherwise restores only a run made with the installation's", async () => {
    for (const rolling of [0, 1]) {
      const installation = await Installation.create();
      await mkdir(path.join(installation.work, "staged"), { recursive: true });
      await writeFile(path.join(installation.work, "staged/modules"), "signage 0.3.0\n");
      await writeFile(path.join(installation.work, "etc/modules"), "signage 0.4.0\n");
      const outcome = await installation.run(
        [
          SETUP,
          `restore_chosen=([run]=${RUN}); rolling_back=${rolling}; in_place_modules_check "$WORK/staged"`,
        ].join("\n"),
      );
      expect(outcome.code, outcome.output).toBe(rolling ? 0 : 1);
      expect(await installation.read("etc/modules")).toBe(
        rolling ? "signage 0.3.0\n" : "signage 0.4.0\n",
      );
      if (!rolling) {
        expect(outcome.output).toContain(
          `run ${RUN}'s modules record is not instance main's now (${installation.work}/etc/modules).`,
        );
      }
    }
  });
});
