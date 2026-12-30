import { mkdir, readdir, writeFile } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";
import { MigrationRunnerError } from "../core/src/migrations/runner.js";
import { removeScratch } from "./backup-test-support.js";
import {
  CALENDAR,
  digest,
  type FakeModule,
  ModuleHost,
  SIGNAGE,
} from "./module-host-test-support.js";

/**
 * An update of the platform that changes the modules with it (ADR 0176 §2): once its copy is good, every module is put
 * in its place, before the new release tries anything; and whatever happens until the decision, a power cut included,
 * the one undo there is has all of them back as they were, with their records. The copy's own functions run for real, on
 * the stand-ins of tests/installer-modules.test.ts; only the volumes of the database are files here. Which version of
 * each it is: tests/installer-modules-for-release.test.ts. What is approved: tests/installer-platform-update.test.ts.
 */

afterAll(removeScratch);

const NEXT = "ekklesia-main-upgrade";
const NEXT_REVISION = "9c0d1e2f3a4b9c0d1e2f3a4b9c0d1e2f3a4b9c0d";
const LIVE = "volume-ekklesia-main_postgres-data";

/** The volumes are files with the database's content in them; what else an update does around the copy isn't here. */
const SETUP = `
project=ekklesia-main instance=main
date() { command date "$@"; }
update_tell_step() { :; }
backup_now() { backup_failed=0; printf 'run=20261230T020000Z-0a1b2c3d\\n' >"$(backup_status_file)"; }
update_session_take() { : >"$1"; }
update_proxy_note() { : >"$1"; }
update_note_containers() { : >"$1"; }
update_volume_free() { :; }
update_ours() { :; }
volume_exists() { [[ -f "$WORK/volume-$1" ]]; }
writer_state() { echo stopped; }
docker() {
  case "$1 $2" in
  "volume create") : >"$WORK/volume-\${*: -1}" ;;
  "volume rm") rm -- "$WORK/volume-$3" ;;
  *) return 1 ;;
  esac
}
update_cluster() { echo "7724950627601735725 1 0/29E4800"; }
in_place_volume_digest() { sha256sum <"$WORK/volume-$1" | awk '{ print $1 }'; }
in_place_volume_empty() { : >"$WORK/volume-$1"; }
in_place_volume_copy() { cp -- "$WORK/volume-$1" "$WORK/volume-$2"; volume_copied="$(in_place_volume_digest "$2")"; }
update_modules_kept="$state_directory/update-offer/modules"
modules_for "$update_modules_kept" "$WORK/next" ${NEXT_REVISION} ${NEXT}
`;

const MORE = `calendar:0002_more@${digest("f")}`;

/** Calendar has a version for the new release, Signage doesn't work with it, and what an owner approved is kept. */
async function approved(installed?: readonly FakeModule[]): Promise<ModuleHost> {
  const host = await ModuleHost.create(
    installed ?? [
      { ...SIGNAGE, refusedBy: [NEXT] },
      { ...CALENDAR, refusedBy: [NEXT] },
    ],
  );
  for (const directory of ["next/deploy", "state/update-offer", "releases/signage"]) {
    await mkdir(host.path(directory), { recursive: true });
  }
  await host.write(
    "next/deploy/module-catalog",
    ["signage", "calendar"].map((id) => `${id} https://github.com/example-org/${id}\n`).join(""),
  );
  await host.release({
    ...CALENDAR,
    migrations: [...(CALENDAR.migrations ?? []), MORE],
    version: "0.2.0",
  });
  await host.write("permissions", "signage.read active\ncalendar.read active\n");
  await host.write(LIVE, "what the church entered\n");
  await host.write(
    "state/upgrade",
    "way=trial\nfrom=0.2.15\nto=0.2.16\nmodules=along\nstep=restore-point\n",
  );
  const { code, output } = await host.run(`${SETUP}modules_look; modules_fit; modules_ready`);
  expect(code, output).toBe(0);
  return host;
}

const settings = async (host: ModuleHost) =>
  (await host.run(`${SETUP}update_settings_digest "$etc_directory" "$state_directory"`)).output;
const identities = async (host: ModuleHost) => {
  const found: string[] = [];
  for (const id of (await host.installed()).sort()) {
    found.push(((await host.read(`state/modules/${id}/ekklesia.package.json`)) ?? "").trim());
  }
  return found;
};
/** As a run of the installed release's installer undoes it, whoever finds it. */
const undo = async (host: ModuleHost) => {
  const { code, output } = await host.run(
    `${SETUP}case "$(recorded_upgrade step)" in restore-point) ;; *) update_go_back ;; esac; update_copy_drop`,
  );
  expect(code, output).toBe(0);
};

describe("the modules that change with an update", () => {
  it("are in their places before the new release tries anything, and after there is a copy to go back to", async () => {
    const host = await approved();
    const { code, output } = await host.run(
      `${SETUP}modules_change_places() { cp -R -- "$(update_copy_directory)/state/modules" "$WORK/copied"; false; }; module_attempt update_ways_back; echo "$attempt_status $(recorded_upgrade step)"`,
    );
    expect(code, output).toBe(0);
    expect(output.trim().split("\n").at(-1)).toBe("1 trial");
    // At that moment the copy was whole, with every module as it was.
    expect((await readdir(host.path("copied"))).sort()).toEqual(["calendar", "signage"]);
    expect(await identities(host)).toEqual(["calendar 0.1.0 any", "signage 0.4.0 any"]);
    const done = await host.run(`${SETUP}upgrade_journal_set step restore-point; update_ways_back`);
    expect(done.code, done.output).toBe(0);
    expect(await identities(host)).toEqual(["calendar 0.2.0 any"]);
    expect(await host.pinned()).toEqual(["calendar 0.2.0"]);
    // Who could use Signage comes back with it.
    expect(await host.read("state/module-access/signage")).toBe("signage.read\n");
    expect(await readdir(host.path("state/modules-left"))).toEqual(["signage"]);
  });

  it("stay as they are where only the platform is updated", async () => {
    const host = await approved();
    await host.write("state/upgrade", "way=trial\nfrom=0.2.15\nto=0.2.16\nstep=restore-point\n");
    const { code, output } = await host.run(`${SETUP}update_ways_back`);
    expect(code, output).toBe(0);
    expect(await identities(host)).toEqual(["calendar 0.1.0 any", "signage 0.4.0 any"]);
  });

  it("are all back when the update is undone, with the database and their records", async () => {
    const host = await approved();
    const before = await settings(host);
    expect((await host.run(`${SETUP}update_ways_back`)).code).toBe(0);
    expect(await settings(host)).not.toBe(before);
    // What the trial did to all of it.
    await host.write(LIVE, "what the new release and its modules made of it\n");
    await writeFile(host.path("state/modules/calendar/of-the-trial"), "new\n");
    await undo(host);
    expect(await settings(host)).toBe(before);
    expect(await identities(host)).toEqual(["calendar 0.1.0 any", "signage 0.4.0 any"]);
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.1.0"]);
    expect(await host.read(LIVE)).toBe("what the church entered\n");
  });

  it.each([
    "update:backed-up",
    "update-copy:named",
    "update-copy:stopped",
    "update-copy:database",
    "update-copy:copied",
    "update-copy:good",
    "modules-places:update",
    "modules-places:out",
    "update:modules",
  ])("are all back when the power went at %s", async (point) => {
    const host = await approved();
    const before = await settings(host);
    const cut = await host.run(
      `export EKKLESIA_INSTALL_FAULT=${point}\n${SETUP}update_ways_back; echo REACHED-THE-END`,
    );
    expect(cut.output).not.toContain("REACHED-THE-END");
    expect(cut.code, cut.output).not.toBe(0);
    await undo(host);
    expect(await settings(host)).toBe(before);
    expect(await identities(host)).toEqual(["calendar 0.1.0 any", "signage 0.4.0 any"]);
    expect(await host.read(LIVE)).toBe("what the church entered\n");
    // And the same update can be made after all.
    await host.write(
      "state/upgrade",
      "way=trial\nfrom=0.2.15\nto=0.2.16\nmodules=along\nstep=restore-point\n",
    );
    const again = await host.run(`${SETUP}modules_fit; modules_ready; update_ways_back`);
    expect(again.code, again.output).toBe(0);
    expect(await identities(host)).toEqual(["calendar 0.2.0 any"]);
  });

  it("change nothing when who can use one that is left behind can't be read", async () => {
    const host = await approved();
    const before = await settings(host);
    await host.write("no-access", "");
    const { output } = await host.run(
      `${SETUP}module_attempt update_ways_back; echo "status=$attempt_status reason=$(recorded_upgrade reason) began=$(recorded_upgrade began)"`,
    );
    expect(output).toContain("which of module signage's permissions are active could not be read");
    expect(output).toContain("status=1 reason=COPY began=\n");
    await undo(host);
    expect(await settings(host)).toBe(before);
  });
});

describe("the modules that an update is undone over (ADR 0176 §4)", () => {
  /** What the journal has of them once the API said this, on each of its starts. */
  const unfit = async (host: ModuleHost, said: readonly string[]) => {
    await host.write("api-log", said.map((line) => `${line}\n`).join(""));
    const { output } = await host.run(
      `${SETUP}update_container() { echo the-api; }; docker() { cat "$WORK/api-log"; }; module_attempt update_unwell NOT_STARTED "service api did not become ready."; echo "$(recorded_upgrade reason): $(recorded_upgrade unfit)$(update_unfit_words)"`,
    );
    expect(output).toContain("service api did not become ready.");
    return output.split("\n").find((line) => line.startsWith("NOT_STARTED:"));
  };
  /** As the API says it (startFailureLines, apps/api/tests/start-failure.test.ts). */
  const failed = (
    ...modules: readonly (readonly [string, "start" | "register" | "rollback"])[]
  ) => [
    "Ekklesia API failed to start: an installed module could not be loaded, registered, or started.",
    ...modules.map(
      ([id, phase]) =>
        `Module ${id}: ${phase === "register" ? "MODULE_REGISTER_FAILED" : "MODULE_START_FAILED"} (${phase}).`,
    ),
    "Update or remove that module's package, then start the API again. pnpm doctor does not load module code, so it cannot show this.",
  ];

  it("are those that the API couldn't start, in the version it was tried with", async () => {
    const host = await approved();
    expect((await host.run(`${SETUP}update_ways_back`)).code).toBe(0);
    const once = failed(["calendar", "start"]);
    expect(await unfit(host, [...once, ...once])).toBe(
      "NOT_STARTED: calendar 0.2.0 (calendar 0.2.0)",
    );
  });

  it("are not those that it had to stop again, or that aren't installed, or that failed before", async () => {
    const host = await approved();
    expect(
      await unfit(host, [
        ...failed(["calendar", "start"]),
        "Ekklesia API listening.",
        ...failed(["signage", "register"], ["calendar", "rollback"], ["songs", "start"]),
      ]),
    ).toBe("NOT_STARTED: signage 0.4.0 (signage 0.4.0)");
  });

  it("are none when it was something else", async () => {
    const host = await approved();
    expect(
      await unfit(host, [...failed(["calendar", "start"]), "Ekklesia API failed to start."]),
    ).toBe("NOT_STARTED: ");
  });

  it("are the one whose migration couldn't be applied, never the platform", async () => {
    const host = await approved();
    const not = async (error: MigrationRunnerError) => {
      await host.write("migrations.log", `Applying.\n[${error.code}] ${error.message}\n`);
      const { output } = await host.run(
        `${SETUP}upgrade_journal_set unfit ""; update_modules_not_migrated "$WORK/migrations.log"; echo "over: $(recorded_upgrade unfit)"`,
      );
      return output.trim().split("\n").at(-1);
    };
    const why = "MIGRATION_EXECUTION_FAILED";
    expect(await not(new MigrationRunnerError(why, "calendar:0002_more"))).toBe(
      "over: calendar 0.1.0",
    );
    expect(await not(new MigrationRunnerError(why, { moduleId: "signage" }))).toBe(
      "over: signage 0.4.0",
    );
    expect(await not(new MigrationRunnerError(why, "core:0043_more"))).toBe("over:");
  });
});
