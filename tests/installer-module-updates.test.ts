import { rm, writeFile } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";
import { removeScratch } from "./backup-test-support.js";
import {
  CALENDAR,
  DONE,
  digest,
  type FakeModule,
  failed,
  JOURNAL,
  ModuleHost,
  REVISION,
  SIGNAGE,
} from "./module-host-test-support.js";

/**
 * Modules from the Dashboard (ADR 0143 §6–§8), the server's part: updating a module, going back to the
 * version before, and who can use a module that was away. Beside tests/installer-modules.test.ts, on the
 * same stand-ins; the copy of a module's tables has its own tests on a real database
 * (core/tests/module-tables.integration.ts).
 */

afterAll(removeScratch);

/** Changes nothing the calendar has stored. */
const NEWER: FakeModule = { ...CALENDAR, version: "0.2.0" };
/** Changes what it has stored. */
const LARGER: FakeModule = {
  ...CALENDAR,
  version: "0.3.0",
  migrations: [...(CALENDAR.migrations ?? []), `calendar:0002_colours@${digest("f")}`],
};
const STORED = "what people entered\n";

/** The steps of a change that touch the installation, in the order they were made. */
async function steps(host: ModuleHost): Promise<string[]> {
  return (await host.calls()).flatMap((call) => {
    const step =
      /^tables (keep|put-back)|^compose (stop|up)|^compose run .*(doctor|apply|permission-records)/u.exec(
        call,
      );
    return step?.slice(1).filter((part) => part !== undefined) ?? [];
  });
}

async function withCalendar(...releases: readonly FakeModule[]): Promise<ModuleHost> {
  const host = await ModuleHost.create([SIGNAGE, CALENDAR]);
  for (const module of releases) {
    await host.release(module);
  }
  return host;
}

describe("updating a module", () => {
  it("puts the newer version in its place, and keeps the one before to go back to", async () => {
    const host = await withCalendar(NEWER);
    expect(await host.install("calendar", "update")).toMatchObject({
      verb: "update",
      module: "calendar",
      ...DONE,
    });
    await host.settled();
    expect(await host.installed()).toEqual(["calendar", "signage"]);
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.2.0"]);
    expect(await host.read("state/modules/calendar/ekklesia.package.json")).toBe(
      "calendar 0.2.0 any\n",
    );
    expect((await host.run('modules_record_problem; printf "%s" "end"')).output).toBe("end");
    expect(await host.found()).toEqual([]);
    expect(await host.earlier()).toEqual(["calendar 0.1.0"]);
    // Nothing it has stored is copied, for nothing changes it.
    expect(await steps(host)).toEqual(["doctor", "stop", "apply", "up", "doctor"]);
  });

  it("copies what it has stored before its migrations, and asks Doctor before anyone can use it", async () => {
    const host = await withCalendar(LARGER);
    expect(await host.install("calendar", "update")).toMatchObject(DONE);
    await host.settled();
    expect(await steps(host)).toEqual(["doctor", "stop", "keep", "apply", "doctor", "up"]);
    expect(await host.read("applied")).toContain(`calendar:0002_colours@${digest("f")}`);
    expect(await host.read("tables/calendar")).toBe(
      `${STORED}changed by calendar:0002_colours\nused calendar 0.3.0 any\n`,
    );
    // The version before doesn't know what is stored now.
    expect(await host.earlier()).toEqual([]);
    expect(await host.change("back", "calendar")).toMatchObject(failed("NO_EARLIER"));
  });

  it("updates only what is installed, and only to what was approved", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    expect(await host.install("calendar", "update")).toMatchObject(failed("NOT_INSTALLED"));
    expect(await host.install("calendar")).toMatchObject(DONE);
    await host.release(NEWER);
    const early = await host.askForOffered("update", "calendar");
    await host.release(LARGER);
    await host.ask("look");
    await host.serve();
    // Taken in the order they were asked: the first is done, and the offer it approved was made then.
    expect(await host.told(early)).toMatchObject(DONE);
    const other = await host.ask("update", "calendar", digest("0"));
    const install = await host.ask("install", "calendar", await host.offer("calendar"));
    await host.serve();
    expect(await host.told(other)).toMatchObject(failed("OFFER_CHANGED"));
    expect(await host.told(install)).toMatchObject(failed("ALREADY_INSTALLED"));
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.2.0"]);
  });

  it("changes nothing when what it has stored can't be copied, or there is no room for it", async () => {
    const host = await withCalendar(LARGER);
    await host.write("tables-size", `${2 ** 50}\n`);
    expect(await host.install("calendar", "update")).toMatchObject(failed("NO_SPACE"));
    expect(await steps(host)).toEqual([]);
    await host.write("tables-size", "4096\n");
    await host.write("tables-keep-fails", "");
    expect(await host.install("calendar", "update")).toMatchObject(failed("FAILED"));
    await host.settled();
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.1.0"]);
    expect(await steps(host)).not.toContain("put-back");
    expect(await host.read("tables/calendar")).toBe(`${STORED}used calendar 0.1.0 any\n`);
  });

  it.each<[string, FakeModule, string]>([
    ["the API doesn't start with it", { ...LARGER, flags: ["does-not-start"] }, "NOT_STARTED"],
    ["Doctor finds something new", { ...LARGER, flags: ["makes-doctor-fail"] }, "NOT_STARTED"],
    ["its migrations fail", { ...LARGER, flags: ["migration-fails"] }, "FAILED"],
    ["it has none and doesn't start", { ...NEWER, flags: ["does-not-start"] }, "NOT_STARTED"],
  ])("puts back the version before and what it had stored when %s", async (_label, module, reason) => {
    const host = await withCalendar(module);
    const [record, applied] = [await host.read("etc/modules"), await host.read("applied")];
    expect(await host.install("calendar", "update")).toMatchObject(failed(reason));
    await host.settled();
    expect(await host.read("etc/modules")).toBe(record);
    expect(await host.read("applied")).toBe(applied);
    expect(await host.read("state/modules/calendar/ekklesia.package.json")).toBe(
      "calendar 0.1.0 any\n",
    );
    // What the failed version did with it is gone too; the version before has been used since.
    expect(
      (await host.read("tables/calendar"))?.replaceAll(/used calendar 0\.1\.0 any\n/gu, ""),
    ).toBe(module.version === LARGER.version ? STORED : `${STORED}used calendar 0.2.0 any\n`);
    // Still offered, as it was.
    expect(await host.found()).toEqual([`calendar ${module.version} ready`]);
    expect(await host.earlier()).toEqual([]);
  });

  // Before the API was started with it, it is put back; from there on it is finished, and nothing that
  // people have entered since is lost.
  it.each<[string, "undone" | "finished"]>([
    ["opened", "undone"],
    ["stopped", "undone"],
    ["kept", "undone"],
    ["changed", "undone"],
    ["migrated", "undone"],
    ["started", "finished"],
    ["recording", "finished"],
  ])("an update cut off once %s is %s by the next run", async (point, end) => {
    const host = await withCalendar(LARGER);
    const request = await host.askForOffered("update", "calendar");
    await host.serve(point);
    const between = await host.read("tables/calendar");
    await host.serve();
    expect(await host.told(request)).toMatchObject(end === "finished" ? DONE : failed("FAILED"));
    await host.settled();
    expect(await host.pinned()).toEqual([
      "signage 0.4.0",
      `calendar ${end === "finished" ? "0.3.0" : "0.1.0"}`,
    ]);
    expect(await host.read("state/modules/calendar/ekklesia.package.json")).toBe(
      `calendar ${end === "finished" ? "0.3.0" : "0.1.0"} any\n`,
    );
    const stored = (await host.read("tables/calendar")) ?? "";
    expect(
      stored.startsWith(end === "finished" ? (between ?? "-") : `${STORED}used calendar 0.1`),
    ).toBe(true);
    expect((await host.read("applied"))?.includes("0002_colours")).toBe(end === "finished");
  });

  it("keeps the journal and the copy while the database can't be put back, and tries again", async () => {
    const host = await withCalendar(LARGER);
    const request = await host.askForOffered("update", "calendar");
    await host.serve("migrated");
    await host.write("tables-put-back-fails", "");
    const stuck = await host.run("command_maintenance_modules");
    expect(stuck.code, stuck.output).toBe(1);
    expect(await host.read(JOURNAL)).toContain("step=undoing\n");
    expect(await host.read("state/module-change/tables/copy")).toBe(STORED);
    expect(await host.read("api")).toBe("stopped\n");
    await rm(host.path("tables-put-back-fails"));
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("FAILED"));
    await host.settled();
    expect(await host.read("tables/calendar")).toBe(`${STORED}used calendar 0.1.0 any\n`);
  });

  it("names the update to whatever it keeps from starting", async () => {
    const host = await withCalendar(NEWER);
    await host.askForOffered("update", "calendar");
    await host.serve("changed");
    expect((await host.run("refuse_upgrading_instance")).output).toContain(
      "module calendar being updated",
    );
  });
});

describe("going back to the version before", () => {
  async function updated(...others: readonly FakeModule[]): Promise<ModuleHost> {
    const host = await withCalendar(NEWER, ...others);
    expect(await host.install("calendar", "update")).toMatchObject(DONE);
    return host;
  }

  it("puts it back as it was, and offers the update again", async () => {
    const host = await updated();
    const before = (await steps(host)).length;
    expect(await host.change("back", "calendar")).toMatchObject({
      verb: "back",
      module: "calendar",
      ...DONE,
    });
    await host.settled();
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.1.0"]);
    expect(await host.read("state/modules/calendar/ekklesia.package.json")).toBe(
      "calendar 0.1.0 any\n",
    );
    expect((await host.run('modules_record_problem; printf "%s" "end"')).output).toBe("end");
    // Who could use something only the earlier version has can again (ADR 0143 §8).
    expect((await steps(host)).slice(before)).toEqual([
      "doctor",
      "stop",
      "apply",
      "up",
      "doctor",
      "permission-records",
    ]);
    expect(await host.found()).toEqual(["calendar 0.2.0 ready"]);
    expect(await host.earlier()).toEqual([]);
    expect(await host.change("back", "calendar")).toMatchObject(failed("NO_EARLIER"));
    expect(await host.install("calendar", "update")).toMatchObject(DONE);
    expect(await host.earlier()).toEqual(["calendar 0.1.0"]);
  });

  it("goes back one version, never two", async () => {
    const host = await updated({ ...NEWER, version: "0.2.1" });
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.2.1"]);
    await host.release({ ...NEWER, version: "0.2.2" });
    expect(await host.install("calendar", "update")).toMatchObject(DONE);
    expect(await host.earlier()).toEqual(["calendar 0.2.1"]);
    expect(await host.change("back", "calendar")).toMatchObject(DONE);
    expect(await host.earlier()).toEqual([]);
  });

  it("is still there after an update that failed", async () => {
    const host = await updated();
    await host.release({ ...LARGER, flags: ["does-not-start"] });
    expect(await host.install("calendar", "update")).toMatchObject(failed("NOT_STARTED"));
    expect(await host.earlier()).toEqual(["calendar 0.1.0"]);
    expect(await host.change("back", "calendar")).toMatchObject(DONE);
  });

  it.each<[string, (host: ModuleHost) => Promise<unknown>]>([
    [
      "the module was updated again, changing what it has stored",
      async (host) => {
        await host.release(LARGER);
        await host.install("calendar", "update");
      },
    ],
    ["the module was removed", (host) => host.change("remove", "calendar")],
    [
      "the platform changed",
      async (host) => {
        const other = REVISION.replaceAll("5", "6");
        await host.write("etc/composition", `kind=release\nrevision=${other}\n`);
        await host.write("etc/module-requests/revision", `revision=${other}\n`);
      },
    ],
    [
      "another version was installed at the server",
      async (host) =>
        host.write(
          "etc/modules",
          ((await host.read("etc/modules")) ?? "").replace("calendar 0.2.0", "calendar 0.2.9"),
        ),
    ],
  ])("ends when %s", async (_label, change) => {
    const host = await updated();
    expect(await host.installation.exists("state/module-previous/calendar")).toBe(true);
    await change(host);
    await host.ask("look");
    await host.serve();
    expect(await host.earlier()).toEqual([]);
    expect(await host.installation.exists("state/module-previous/calendar")).toBe(false);
  });

  it("is refused while another module needs the newer version, and says which", async () => {
    const host = await updated();
    await host.release({ id: "signage", version: "0.5.0", requires: ["calendar 0.2.0"] });
    expect(await host.install("signage", "update")).toMatchObject(DONE);
    expect(await host.change("back", "calendar")).toMatchObject(failed("REQUIRED", "signage"));
    expect(await host.pinned()).toEqual(["calendar 0.2.0", "signage 0.5.0"]);
  });

  it("puts back nothing that was changed since it was kept", async () => {
    const host = await updated();
    await writeFile(
      host.path("state/module-previous/calendar/module/ekklesia.package.json"),
      "calendar 0.0.9 any\n",
    );
    expect(await host.change("back", "calendar")).toMatchObject(failed("CHECK_FAILED"));
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.2.0"]);
    await host.settled();
  });

  it.each<[string, "undone" | "finished"]>([
    ["stopped", "undone"],
    ["changed", "undone"],
    ["started", "finished"],
    ["recording", "finished"],
  ])("when cut off once %s, is %s by the next run", async (point, end) => {
    const host = await updated();
    const request = await host.ask("back", "calendar");
    await host.serve(point);
    await host.serve();
    expect(await host.told(request)).toMatchObject(end === "finished" ? DONE : failed("FAILED"));
    await host.settled();
    expect(await host.pinned()).toEqual([
      "signage 0.4.0",
      `calendar ${end === "finished" ? "0.1.0" : "0.2.0"}`,
    ]);
    // Undone, it can be asked for again.
    expect(await host.earlier()).toEqual(end === "finished" ? [] : ["calendar 0.1.0"]);
  });
});

describe("who can use a module that was away", () => {
  it("can again once it is installed again, and an update alone gives nobody anything", async () => {
    const host = await withCalendar(CALENDAR);
    expect(await host.change("remove", "calendar")).toMatchObject(DONE);
    expect(await steps(host)).not.toContain("permission-records");
    expect(await host.install("calendar")).toMatchObject(DONE);
    // After it runs: what it declares has been recorded by then.
    expect((await steps(host)).slice(-2)).toEqual(["doctor", "permission-records"]);
    expect((await host.calls()).filter((call) => call.includes("permission-records"))).toEqual([
      "compose run --rm --no-deps -T migrations node core/dist/cli/permission-records.js --reactivate --module calendar",
    ]);
  });

  it("is told apart from a change that failed", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(CALENDAR);
    await host.write("no-access", "");
    const request = await host.askForOffered("install", "calendar");
    expect(await host.serve()).toContain("could not be given access again");
    expect(await host.told(request)).toMatchObject(DONE);
    await host.settled();
  });
});
