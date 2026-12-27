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
  SIGNAGE,
} from "./module-host-test-support.js";

/**
 * Modules from the Dashboard (ADR 0143 §5–§8), the server's part: updating a module, and who can use a
 * module that was away. Beside tests/installer-modules.test.ts, on the same stand-ins; the copy of a
 * module's tables has its own tests on a real database (core/tests/module-tables.integration.ts).
 */

afterAll(removeScratch);

/** Without a migration. */
const NEWER: FakeModule = { ...CALENDAR, version: "0.2.0" };
/** With one. */
const LARGER: FakeModule = {
  ...CALENDAR,
  version: "0.3.0",
  migrations: [...(CALENDAR.migrations ?? []), `calendar:0002_colours@${digest("f")}`],
};
const COLOURS = "changed by calendar:0002_colours\n";
const started = (version: string) => `started calendar ${version} any\n`;
const entered = (version: string) => `entered through calendar ${version} any\n`;
/** What the calendar has stored before an update. */
const STORED = `what people entered\n${started("0.1.0")}${entered("0.1.0")}`;

/** The steps of a change that touch the installation, in the order they were made. */
async function steps(host: ModuleHost): Promise<string[]> {
  return (await host.calls()).flatMap((call) => {
    const step =
      /^tables (keep|put-back)|^compose (stop|up)|^compose run .*(doctor|apply|--active|--reactivate)/u.exec(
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
  it("puts the newer version in its place", async () => {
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
  });

  it.each([
    ["with", LARGER, COLOURS],
    ["without", NEWER, ""],
  ])("copies what it has stored first, %s migrations, and asks Doctor before anyone is answered", async (_label, module, changed) => {
    const host = await withCalendar(module);
    const version = module.version ?? "";
    expect(await host.install("calendar", "update")).toMatchObject(DONE);
    await host.settled();
    expect(await steps(host)).toEqual(["doctor", "stop", "keep", "apply", "up", "doctor"]);
    expect((await host.read("applied"))?.includes("0002_colours")).toBe(changed !== "");
    expect(await host.read("tables/calendar")).toBe(
      `${STORED}${changed}${started(version)}${entered(version)}`,
    );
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
    const host = await withCalendar(NEWER);
    await host.write("tables-size", `${2 ** 50}\n`);
    expect(await host.install("calendar", "update")).toMatchObject(failed("NO_SPACE"));
    expect(await steps(host)).toEqual([]);
    await host.write("tables-size", "4096\n");
    await host.write("tables-keep-fails", "");
    expect(await host.install("calendar", "update")).toMatchObject(failed("FAILED"));
    await host.settled();
    expect(await host.pinned()).toEqual(["signage 0.4.0", "calendar 0.1.0"]);
    expect(await steps(host)).not.toContain("put-back");
    expect(await host.read("tables/calendar")).toBe(STORED);
  });

  it.each<[string, FakeModule, string]>([
    ["the API doesn't start with it", { ...LARGER, flags: ["does-not-start"] }, "NOT_STARTED"],
    ["Doctor finds something new", { ...LARGER, flags: ["makes-doctor-fail"] }, "NOT_STARTED"],
    ["its migrations fail", { ...LARGER, flags: ["migration-fails"] }, "FAILED"],
    // It may have written something as it started, without changing a table.
    ["it has none and doesn't start", { ...NEWER, flags: ["does-not-start"] }, "NOT_STARTED"],
    ["it has none and Doctor objects", { ...NEWER, flags: ["makes-doctor-fail"] }, "NOT_STARTED"],
  ])("puts back the version before and exactly what it had stored when %s", async (_label, module, reason) => {
    const host = await withCalendar(module);
    const [record, applied] = [await host.read("etc/modules"), await host.read("applied")];
    expect(await host.install("calendar", "update")).toMatchObject(failed(reason));
    await host.settled();
    expect(await host.read("etc/modules")).toBe(record);
    expect(await host.read("applied")).toBe(applied);
    expect(await host.read("state/modules/calendar/ekklesia.package.json")).toBe(
      "calendar 0.1.0 any\n",
    );
    expect(await host.read("tables/calendar")).toBe(STORED);
    // Nobody could use the version that failed.
    expect(await host.read("tables/signage")).not.toContain("0.3.0");
    // Still offered, as it was.
    expect(await host.found()).toEqual([`calendar ${module.version} ready`]);
  });

  // Before the API was started with it, it is put back; from there on it is finished. Nobody enters
  // anything while something could still put the copy back, so nothing anybody entered is ever lost.
  describe.each([
    ["with", LARGER],
    ["without", NEWER],
  ])("%s migrations", (_label, module) => {
    const version = module.version ?? "";
    it.each<[string, "undone" | "finished", "answers" | "silent"]>([
      ["opened", "undone", "answers"],
      ["stopped", "undone", "silent"],
      ["kept", "undone", "silent"],
      ["changed", "undone", "silent"],
      ["migrated", "undone", "silent"],
      ["started", "finished", "silent"],
      ["checked", "finished", "silent"],
      ["decided", "finished", "silent"],
      ["final", "finished", "silent"],
      ["answering", "finished", "answers"],
      ["recorded", "finished", "answers"],
    ])("cut off once %s, it is %s by the next run, and the API %s", async (point, end, api) => {
      const host = await withCalendar(module);
      const request = await host.askForOffered("update", "calendar");
      await host.serve(point);
      expect(await host.answers()).toBe(api === "answers");
      if (api === "answers") {
        // Somebody is quicker than the next run.
        await host.run("host_api");
      }
      const between = (await host.read("tables/calendar")) ?? "";
      expect(between.includes(entered(version))).toBe(end === "finished" && api === "answers");
      // Whatever could put something back is gone before anyone is answered.
      if (point !== "opened" && api === "answers") {
        expect(await host.installation.exists("state/module-change")).toBe(false);
      }
      await host.serve();
      expect(await host.told(request)).toMatchObject(end === "finished" ? DONE : failed("FAILED"));
      await host.settled();
      const now = end === "finished" ? version : "0.1.0";
      expect(await host.pinned()).toEqual(["signage 0.4.0", `calendar ${now}`]);
      expect(await host.read("state/modules/calendar/ekklesia.package.json")).toBe(
        `calendar ${now} any\n`,
      );
      const stored = (await host.read("tables/calendar")) ?? "";
      if (end === "undone") {
        expect(stored).toBe(STORED);
      } else {
        expect(stored.startsWith(between)).toBe(true);
        expect(stored.endsWith(entered(version))).toBe(true);
      }
      expect((await host.read("applied"))?.includes("0002_colours")).toBe(
        end === "finished" && module === LARGER,
      );
    });
  });

  it.each([
    "undoing",
    "put-back",
    "undone",
  ])("never puts the copy back over what was entered once it is undone: cut off once %s", async (point) => {
    const host = await withCalendar({ ...NEWER, flags: ["does-not-start"] });
    const request = await host.askForOffered("update", "calendar");
    await host.serve(point);
    if (await host.answers()) {
      await host.write(
        "tables/calendar",
        `${await host.read("tables/calendar")}what somebody was quick to enter\n`,
      );
    }
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("NOT_STARTED"));
    await host.settled();
    expect(await host.read("tables/calendar")).toBe(
      point === "undone" ? `${STORED}what somebody was quick to enter\n` : STORED,
    );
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
    expect(await host.read("tables/calendar")).toBe(STORED);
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

describe("who can use a module that was away", () => {
  const KEPT = "state/module-access/calendar";
  const NAMED = "calendar.read active\ncalendar.events.write active\ncalendar.publish waiting\n";

  async function withPermissions(
    permissions: string,
    installed: readonly FakeModule[] = [SIGNAGE, CALENDAR],
  ): Promise<ModuleHost> {
    const host = await ModuleHost.create(installed);
    await host.write("permissions", `signage.view active\n${permissions}`);
    await host.release(CALENDAR);
    return host;
  }
  const waiting = async (host: ModuleHost) =>
    ((await host.read("permissions")) ?? "")
      .split("\n")
      .flatMap((line) => (line.endsWith(" waiting") ? line.slice(0, -" waiting".length) : []));
  const returns = async (host: ModuleHost) =>
    (await host.findings()).modules.find((finding) => finding.offer?.module.id === "calendar")
      ?.offer?.returns;

  it("is everyone who could before, and what waited for review before waits on", async () => {
    const host = await withPermissions(NAMED);
    expect(await host.change("remove", "calendar")).toMatchObject(DONE);
    expect(await waiting(host)).toEqual([
      "calendar.read",
      "calendar.events.write",
      "calendar.publish",
    ]);
    // The owner approves it by name.
    expect(await returns(host)).toEqual(["calendar.read", "calendar.events.write"]);
    expect(await host.install("calendar")).toMatchObject(DONE);
    expect(await waiting(host)).toEqual(["calendar.publish"]);
    expect((await host.calls()).filter((call) => call.includes("--reactivate"))).toEqual([
      "compose run --rm --no-deps -T migrations node core/dist/cli/permission-records.js --reactivate --permission calendar.read --permission calendar.events.write",
    ]);
    // It says something of a module that is away, and of no other.
    await host.settled();
    expect(await host.installation.exists(KEPT)).toBe(false);
  });

  it("can the moment anyone is answered", async () => {
    const host = await withPermissions(NAMED);
    await host.change("remove", "calendar");
    await host.askForOffered("install", "calendar");
    await host.serve("final");
    expect(await host.answers()).toBe(false);
    expect(await waiting(host)).toEqual(["calendar.publish"]);
  });

  it("is nobody when nothing of it was active", async () => {
    const host = await withPermissions("calendar.read waiting\n");
    await host.change("remove", "calendar");
    expect(await returns(host)).toEqual([]);
    expect(await host.install("calendar")).toMatchObject(DONE);
    expect(await waiting(host)).toEqual(["calendar.read"]);
    expect(await steps(host)).not.toContain("--reactivate");
  });

  it("is nobody when no removal here says who it was", async () => {
    const host = await withPermissions("calendar.read waiting\n", [SIGNAGE]);
    expect(await host.install("calendar")).toMatchObject(DONE);
    expect(await waiting(host)).toEqual(["calendar.read"]);
    expect(await steps(host)).not.toContain("--reactivate");
  });

  it("is asked about again when it isn't what was approved", async () => {
    const host = await withPermissions(NAMED);
    await host.change("remove", "calendar");
    const request = await host.askForOffered("install", "calendar");
    await host.write(KEPT, "calendar.read\n");
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("OFFER_CHANGED"));
    expect(await host.installed()).toEqual(["signage"]);
    expect(await returns(host)).toEqual(["calendar.read"]);
    expect(await waiting(host)).toHaveLength(3);
  });

  it("is only ever what the last removal found", async () => {
    const host = await withPermissions(NAMED);
    // Left from a time before it was put there by hand.
    await host.run('install -d "$(module_access_directory)"');
    await host.write(KEPT, "calendar.publish\n");
    await host.ask("look");
    await host.serve();
    expect(await host.installation.exists(KEPT)).toBe(false);
    await host.write(KEPT, "calendar.publish\n");
    await host.change("remove", "calendar");
    expect(await returns(host)).toEqual(["calendar.read", "calendar.events.write"]);
  });

  it.each<[string, boolean]>([
    ["opened", false],
    ["migrated", false],
    ["started", true],
    ["decided", true],
    ["final", true],
    ["recorded", true],
  ])("is known after a removal cut off once %s, if it was made: %s", async (point, made) => {
    const host = await withPermissions(NAMED);
    await host.ask("remove", "calendar");
    await host.serve(point);
    await host.serve();
    await host.settled();
    expect(await host.installed()).toEqual(made ? ["signage"] : ["calendar", "signage"]);
    expect(await host.read(KEPT)).toBe(made ? "calendar.read\ncalendar.events.write\n" : undefined);
    expect(await waiting(host)).toHaveLength(made ? 3 : 1);
  });

  it.each([
    "decided",
    "final",
    "answering",
  ])("is given back once the installation is, also when it was cut off once %s", async (point) => {
    const host = await withPermissions(NAMED);
    await host.change("remove", "calendar");
    await host.askForOffered("install", "calendar");
    await host.serve(point);
    await host.serve();
    await host.settled();
    expect(await waiting(host)).toEqual(["calendar.publish"]);
  });

  it("stays known when the installation fails", async () => {
    const host = await withPermissions(NAMED);
    await host.change("remove", "calendar");
    await host.release({ ...CALENDAR, version: "0.1.1", flags: ["does-not-start"] });
    expect(await host.install("calendar")).toMatchObject(failed("NOT_STARTED"));
    expect(await returns(host)).toEqual(["calendar.read", "calendar.events.write"]);
    expect(await waiting(host)).toHaveLength(3);
  });

  it("is asked before anything is removed, and an update alone gives nobody anything", async () => {
    const host = await withPermissions(NAMED);
    await host.write("no-access", "");
    expect(await host.change("remove", "calendar")).toMatchObject(failed("BUSY"));
    await host.settled();
    expect(await host.installed()).toEqual(["calendar", "signage"]);
    expect(await steps(host)).toEqual(["--active"]);
    await host.release(NEWER);
    expect(await host.install("calendar", "update")).toMatchObject(DONE);
    expect(await steps(host)).not.toContain("--reactivate");
    expect(await waiting(host)).toEqual(["calendar.publish"]);
  });

  it("is told apart from a change that failed", async () => {
    const host = await withPermissions(NAMED);
    await host.change("remove", "calendar");
    const request = await host.askForOffered("install", "calendar");
    await writeFile(host.path("no-access"), "");
    expect(await host.serve()).toContain("could not be given access again");
    expect(await host.told(request)).toMatchObject(DONE);
    // Tried again, and then nobody is kept waiting for it.
    expect((await steps(host)).filter((step) => step === "--reactivate")).toHaveLength(3);
    await host.settled();
  });
});
