import { rm, writeFile } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";
import { removeScratch } from "./backup-test-support.js";
import {
  CALENDAR,
  DONE,
  digest,
  type FakeModule,
  failed,
  ModuleHost,
  REVISION,
  readPermission,
  SIGNAGE,
} from "./module-host-test-support.js";

/**
 * Modules from the Dashboard (ADR 0143 §7), the server's part: going back to the version before an update.
 * Beside tests/installer-module-updates.test.ts, on the same stand-ins.
 */

afterAll(removeScratch);

const KEPT = "state/module-back/calendar";
/** What the version before can go on with. */
const NEWER: FakeModule = { ...CALENDAR, version: "0.2.0", readableBy: ["0.0.9", "0.1.0"] };
const LARGER: FakeModule = {
  ...CALENDAR,
  version: "0.3.0",
  migrations: [...(CALENDAR.migrations ?? []), `calendar:0002_colours@${digest("f")}`],
  readableBy: ["0.1.0", "0.2.0"],
};
const NAMED = "calendar.read active\ncalendar.events.write active\ncalendar.publish waiting\n";

/** Signage and Calendar 0.1.0, updated to each of these in turn. */
async function updated(...versions: readonly FakeModule[]): Promise<ModuleHost> {
  const host = await ModuleHost.create([SIGNAGE, CALENDAR], ["signage", "calendar", "countdown"]);
  await host.write("permissions", NAMED);
  for (const module of versions) {
    await host.release(module);
    expect(await host.install("calendar", "update")).toMatchObject(DONE);
  }
  return host;
}

/** What can be gone back to: `<id> <version> from <version>`. */
const back = async (host: ModuleHost): Promise<string[]> =>
  (await host.findings()).back.map(
    ({ offer }) => `${offer.module} ${offer.version} from ${offer.replaces}`,
  );
const looked = async (host: ModuleHost) => {
  await host.ask("look");
  await host.serve();
  return host.findings();
};
const goBack = async (host: ModuleHost) => {
  const request = await host.askToGoBack("calendar");
  await host.serve();
  return host.told(request);
};
const permissions = async (host: ModuleHost) => (await host.read("permissions"))?.trimEnd();
const suspend = (host: ModuleHost, permission: string) =>
  host.run(`sed -i "s/^${permission} active$/${permission} waiting/" "$WORK/permissions"`);
const installs = async (host: ModuleHost, version: string) => {
  expect(await host.pinned()).toEqual(["signage 0.4.0", `calendar ${version}`]);
  expect(await host.read("state/modules/calendar/ekklesia.package.json")).toBe(
    `calendar ${version} any\n`,
  );
  expect((await host.run('modules_record_problem; printf "%s" "end"')).output).toBe("end");
};

describe("what an update leaves to go back to", () => {
  it("is the version before, when it can go on with everything the newer one stores", async () => {
    const host = await updated();
    await host.release({ ...NEWER, says: { permissions: [] } });
    expect((await looked(host)).modules).toMatchObject([{ offer: { back: true } }]);
    expect(await back(host)).toEqual([]);
    const request = await host.ask("update", "calendar", await host.offer("calendar"));
    await host.serve();
    expect(await host.told(request)).toMatchObject(DONE);
    await host.settled();
    expect((await host.findings()).back).toEqual([
      {
        digest: expect.stringMatching(/^[0-9a-f]{64}$/u),
        offer: {
          format: 1,
          module: "calendar",
          version: "0.1.0",
          replaces: "0.2.0",
          until: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u),
          repository: "https://github.com/example-org/calendar",
          sha256: digest("e"),
          // What that version declares, not the one that is there.
          permissions: [readPermission("calendar")],
          returns: ["calendar.read", "calendar.events.write"],
        },
      },
    ]);
    // Looking again changes nothing of it.
    const before = await host.findings();
    expect((await looked(host)).back).toEqual(before.back);
  });

  it.each<[string, FakeModule]>([
    ["it applies a migration", LARGER],
    ["it doesn't say that the version before can", { ...NEWER, readableBy: ["0.0.9"] }],
    ["it says of none that it can", { ...NEWER, readableBy: [] }],
    ["its manifest is from before there was a word for it", { ...CALENDAR, version: "0.2.0" }],
  ])("is nothing when %s, and its offer says so first", async (_label, module) => {
    const host = await updated();
    await host.release(module);
    expect((await looked(host)).modules[0]?.offer).not.toHaveProperty("back");
    expect(await host.install("calendar", "update")).toMatchObject(DONE);
    expect(await back(host)).toEqual([]);
    expect(await host.installation.exists(KEPT)).toBe(false);
  });

  it("isn't offered while what the version before declares can't be read, and is again once it can", async () => {
    const host = await updated(NEWER);
    await host.release({ ...SIGNAGE, version: "0.5.0" });
    await writeFile(host.path("no-declaration"), "");
    const findings = await looked(host);
    expect(findings.back).toEqual([]);
    // What is told of the other modules doesn't wait for it.
    expect(findings.modules).toMatchObject([{ offer: { module: { id: "signage" } } }]);
    await rm(host.path("no-declaration"));
    await looked(host);
    expect(await back(host)).toEqual(["calendar 0.1.0 from 0.2.0"]);
  });

  it("is never said of a module that isn't installed", async () => {
    const host = await ModuleHost.create([SIGNAGE]);
    await host.release(NEWER);
    expect((await looked(host)).modules[0]?.offer).not.toHaveProperty("back");
    expect(await host.install("calendar")).toMatchObject(DONE);
    expect(await back(host)).toEqual([]);
  });

  it("is asked for access first, and nothing is updated when that can't be read", async () => {
    const host = await updated();
    await host.release(NEWER);
    await writeFile(host.path("no-access"), "");
    expect(await host.install("calendar", "update")).toMatchObject(failed("BUSY"));
    await host.settled();
    await installs(host, "0.1.0");
  });

  it.each<[string, string[]]>([
    ["provisioned", []],
    ["migrated", []],
    ["started", ["calendar 0.1.0 from 0.2.0"]],
    ["decided", ["calendar 0.1.0 from 0.2.0"]],
    ["aside", ["calendar 0.1.0 from 0.2.0"]],
    ["final", ["calendar 0.1.0 from 0.2.0"]],
    ["answering", ["calendar 0.1.0 from 0.2.0"]],
    ["recorded", ["calendar 0.1.0 from 0.2.0"]],
  ])("is whole after an update cut off once %s", async (point, expected) => {
    const host = await updated();
    await host.release(NEWER);
    await host.askForOffered("update", "calendar");
    await host.serve(point);
    await host.serve();
    await host.settled();
    expect(await back(host)).toEqual(expected);
    if (expected.length > 0) {
      expect(await goBack(host)).toMatchObject(DONE);
      await installs(host, "0.1.0");
      expect(await permissions(host)).toBe(NAMED.trimEnd());
    }
    expect((await host.run('ls -A "$(module_back_directory)" 2>/dev/null')).output).toBe("");
  });

  it("is still there after a later update that was undone", async () => {
    const host = await updated(NEWER);
    await host.release({ ...LARGER, flags: ["does-not-start"] });
    expect(await host.install("calendar", "update")).toMatchObject(failed("NOT_STARTED"));
    expect(await back(host)).toEqual(["calendar 0.1.0 from 0.2.0"]);
    expect(await goBack(host)).toMatchObject(DONE);
    await installs(host, "0.1.0");
  });

  it("is only ever the version right before", async () => {
    const latest: FakeModule = { ...NEWER, version: "0.2.1", readableBy: ["0.1.0", "0.2.0"] };
    const host = await updated(NEWER, latest);
    expect(await back(host)).toEqual(["calendar 0.2.0 from 0.2.1"]);
    expect(await goBack(host)).toMatchObject(DONE);
    await installs(host, "0.2.0");
    expect(await back(host)).toEqual([]);
  });

  it("goes with the module's next update, its removal, and the platform's next update", async () => {
    const next = await updated(NEWER, LARGER);
    expect(await back(next)).toEqual([]);
    expect(await next.installation.exists(KEPT)).toBe(false);

    const removed = await updated(NEWER);
    expect(await removed.change("remove", "calendar")).toMatchObject(DONE);
    expect(await removed.installation.exists(KEPT)).toBe(false);
    // The same version again is another start.
    expect(await removed.install("calendar")).toMatchObject(DONE);
    expect(await back(removed)).toEqual([]);

    const platform = await updated(NEWER);
    const request = await platform.askToGoBack("calendar");
    const revision = REVISION.replaceAll("5", "6");
    await platform.write("etc/composition", `kind=release\nrevision=${revision}\n`);
    await platform.write("etc/module-requests/revision", `revision=${revision}\n`);
    await platform.serve();
    expect(await platform.told(request)).toMatchObject(failed("OFFER_CHANGED"));
    expect((await looked(platform)).back).toEqual([]);
    expect(await platform.installation.exists(KEPT)).toBe(false);
    await installs(platform, "0.2.0");
  });

  it("is for what is installed alone, whoever changed that", async () => {
    const host = await updated(NEWER);
    await host.run('sed -i "s/^pin=calendar 0.2.0/pin=calendar 0.2.1/" "$(modules_file)"');
    expect((await looked(host)).back).toEqual([]);
    expect(await host.installation.exists(KEPT)).toBe(false);
  });

  it("stays while the API starts again, or another module changes", async () => {
    const host = await updated(NEWER);
    expect(await host.change("restart", "calendar")).toMatchObject(DONE);
    expect(await host.change("remove", "signage")).toMatchObject(DONE);
    expect(await back(host)).toEqual(["calendar 0.1.0 from 0.2.0"]);
  });
});

describe("going back to the version before", () => {
  it("changes the version alone, and everything people entered since stays", async () => {
    const host = await updated(NEWER);
    const [applied, stored] = [await host.read("applied"), await host.stored()];
    expect(stored).toContain("calendar: entered with calendar@0.2.0 signage@0.4.0");
    const calls = (await host.calls()).length;
    expect(await goBack(host)).toMatchObject({ verb: "back", module: "calendar", ...DONE });
    await host.settled();
    await installs(host, "0.1.0");
    expect(await host.read("applied")).toBe(applied);
    expect(await host.stored()).toEqual(expect.arrayContaining(stored));
    // As any change: copied first, behind the closed door, and asked about before anyone is answered.
    const steps = (await host.calls()).slice(calls).flatMap(
      (call) =>
        /^tables (keep|put-back)|^compose (stop|up)|^compose run .*(doctor|apply|--reactivate)/u
          .exec(call)
          ?.slice(1)
          .filter((part) => part !== undefined) ?? [],
    );
    expect(steps).toEqual(["doctor", "stop", "keep", "apply", "up", "doctor", "--reactivate"]);
    // The newer version is offered again, and nothing before this one.
    const found = await looked(host);
    expect(found.back).toEqual([]);
    expect(found.modules).toMatchObject([
      { state: "ready", offer: { module: { version: "0.2.0" }, back: true } },
    ]);
    expect(await host.installation.exists(KEPT)).toBe(false);
  });

  it("gives back what was active before the update, by name, and nothing that waited then", async () => {
    const host = await updated(NEWER);
    // The newer version asks for more with it, so it waits for review.
    await suspend(host, "calendar.events.write");
    expect(await goBack(host)).toMatchObject(DONE);
    expect(await permissions(host)).toBe(NAMED.trimEnd());
  });

  it.each<[string, "undone" | "finished"]>([
    ["opened", "undone"],
    ["stopped", "undone"],
    ["kept", "undone"],
    ["changed", "undone"],
    ["provisioned", "undone"],
    ["migrated", "undone"],
    ["started", "finished"],
    ["checked", "finished"],
    ["decided", "finished"],
    ["final", "finished"],
    ["answering", "finished"],
    ["recorded", "finished"],
  ])("cut off once %s, it is %s by the next run", async (point, end) => {
    const host = await updated(NEWER);
    await suspend(host, "calendar.events.write");
    const stored = await host.stored();
    const request = await host.askToGoBack("calendar");
    await host.serve(point);
    await host.serve();
    expect(await host.told(request)).toMatchObject(end === "finished" ? DONE : failed("FAILED"));
    await host.settled();
    await installs(host, end === "finished" ? "0.1.0" : "0.2.0");
    expect(await host.stored()).toEqual(
      end === "finished" ? expect.arrayContaining(stored) : stored,
    );
    // Undone, it can be asked for again.
    expect(await back(host)).toEqual(end === "finished" ? [] : ["calendar 0.1.0 from 0.2.0"]);
    if (end === "undone") {
      expect(await goBack(host)).toMatchObject(DONE);
      await installs(host, "0.1.0");
    }
    expect(await permissions(host)).toBe(NAMED.trimEnd());
  });

  it("stays on the newer version when the one before doesn't start any more", async () => {
    const host = await updated(NEWER);
    const [record, stored] = [await host.read("etc/modules"), await host.stored()];
    await host.write(`${KEPT}/module/does-not-start`, "");
    expect(await goBack(host)).toMatchObject(failed("NOT_STARTED"));
    await host.settled();
    expect(await host.read("etc/modules")).toBe(record);
    await installs(host, "0.2.0");
    expect(await host.stored()).toEqual(stored);
    expect(await back(host)).toEqual(["calendar 0.1.0 from 0.2.0"]);
  });

  it("is refused when what was kept isn't what was installed, or the platform's checks refuse it", async () => {
    const host = await updated(NEWER);
    for (const flag of ["changed", "clashes"]) {
      await host.write(`${KEPT}/module/${flag}`, "");
      expect(await goBack(host), flag).toMatchObject(failed("CHECK_FAILED"));
      await rm(host.path(`${KEPT}/module/${flag}`));
    }
    await host.settled();
    await installs(host, "0.2.0");
    expect(await goBack(host)).toMatchObject(DONE);
  });

  it("is only what was approved, of a module that is there", async () => {
    const host = await updated(NEWER);
    const other = await host.ask("back", "calendar", digest("0"));
    const none = await host.ask("back", "signage", digest("0"));
    const absent = await host.ask("back", "countdown", digest("0"));
    await host.serve();
    expect(await host.told(other)).toMatchObject(failed("OFFER_CHANGED"));
    expect(await host.told(none)).toMatchObject(failed("OFFER_CHANGED"));
    expect(await host.told(absent)).toMatchObject(failed("NOT_INSTALLED"));
    // What comes back with it was approved, too.
    const request = await host.askToGoBack("calendar");
    await host.write(`${KEPT}/access`, "calendar.publish\n");
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("OFFER_CHANGED"));
    await host.settled();
    await installs(host, "0.2.0");
  });

  it("isn't offered while another module needs the newer version, and is refused by its name", async () => {
    const host = await updated(NEWER);
    const request = await host.askToGoBack("calendar");
    await host.write("state/modules/countdown/ekklesia.package.json", "countdown 0.1.0 any\n");
    await host.write("state/modules/countdown/requires", "calendar 0.2.0\n");
    await host.serve();
    expect(await host.told(request)).toMatchObject(failed("REQUIRED", "countdown"));
    expect((await looked(host)).back).toEqual([]);
    // Once it doesn't any more, it is again.
    await rm(host.path("state/modules/countdown"), { recursive: true });
    expect(await looked(host)).toMatchObject({ back: [{ offer: { version: "0.1.0" } }] });
  });

  it("names itself to whatever it keeps from starting", async () => {
    const host = await updated(NEWER);
    await host.askToGoBack("calendar");
    await host.serve("changed");
    expect((await host.run("refuse_upgrading_instance")).output).toContain(
      "module calendar going back to the version before",
    );
  });
});
