import { mkdir, readdir, readFile } from "node:fs/promises";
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
  SIGNAGE,
} from "./module-host-test-support.js";

/**
 * What an update of the platform does with the modules (ADR 0176), the installer's functions for it:
 * which version of each suits the new release, which module is left behind, and all of it put in its
 * place at once. On the same stand-ins as tests/installer-modules.test.ts. The update itself, with its
 * copy and its undo, has tests of its own.
 */

afterAll(removeScratch);

const NEXT = "ekklesia-main-upgrade";
const NEXT_REVISION = "9c0d1e2f3a4b9c0d1e2f3a4b9c0d1e2f3a4b9c0d";
const KEPT = "state/update-offer/modules";
/** The release in hand, as the update names it. */
const FOR = `release_work="$WORK/release-work"; mkdir -p -- "$release_work"; modules_for "$state_directory/update-offer/modules" "$WORK/next" ${NEXT_REVISION} ${NEXT}`;

const newer = (
  module: FakeModule,
  version: string,
  more: Partial<FakeModule> = {},
): FakeModule => ({
  ...module,
  version,
  ...more,
});
/** A version that the new release doesn't run. */
const old = (module: FakeModule): FakeModule => ({ ...module, refusedBy: [NEXT] });
const PEOPLE: FakeModule = { id: "people" };

/** These modules installed, a new release of the platform with this catalog, and these releases of modules. */
async function installedWith(
  installed: readonly FakeModule[],
  releases: readonly FakeModule[] = [],
  catalog: readonly string[] = ["signage", "calendar", "people"],
): Promise<ModuleHost> {
  const host = await ModuleHost.create(installed, ["signage", "calendar", "people"]);
  await mkdir(host.path("next/deploy"), { recursive: true });
  await mkdir(host.path("state/update-offer"));
  await host.write(
    "next/deploy/module-catalog",
    catalog.map((id) => `${id} https://github.com/example-org/${id}\n`).join(""),
  );
  // Each has a repository, and not always a release.
  for (const id of ["signage", "calendar", "people"]) {
    await mkdir(host.path(`releases/${id}`));
  }
  for (const module of releases) {
    await host.release(module);
  }
  return host;
}

async function run(host: ModuleHost, ...commands: readonly string[]): Promise<string> {
  const { code, output } = await host.run([FOR, ...commands].join("\n"));
  expect(code, output).toBe(0);
  return output;
}

async function fit(host: ModuleHost): Promise<string[]> {
  return ((await host.read(`${KEPT}/fit`)) ?? "").split("\n").filter((line) => line !== "");
}

describe("which version of each module goes with another release", () => {
  it.each<[string, readonly FakeModule[], readonly FakeModule[], readonly string[]]>([
    [
      "takes the newest that suits along, and keeps what has none",
      [SIGNAGE, CALENDAR],
      [
        newer(CALENDAR, "0.2.0"),
        newer(CALENDAR, "0.3.0"),
        newer(CALENDAR, "0.4.0", { needs: "newer" }),
      ],
      ["signage keep", "calendar update 0.3.0"],
    ],
    [
      "takes along what only the new release runs, for one that it doesn't run any more",
      [old(SIGNAGE)],
      [newer(SIGNAGE, "0.5.0")],
      ["signage update 0.5.0"],
    ],
    [
      "leaves behind what has no version that it runs, and who requires that",
      [old(SIGNAGE), { ...CALENDAR, requires: ["signage"] }, PEOPLE],
      [newer(old(SIGNAGE), "0.5.0")],
      ["signage out platform", "calendar out needs signage", "people keep"],
    ],
    [
      "keeps the installed version when the newer one requires a module that isn't there",
      [CALENDAR],
      [newer(CALENDAR, "0.2.0", { requires: ["people"] })],
      ["calendar keep"],
    ],
    [
      "names what is missing when the installed one isn't run either",
      [old(CALENDAR)],
      [newer(CALENDAR, "0.2.0", { requires: ["people"] })],
      ["calendar out needs people"],
    ],
    [
      "never pushes a module out for another's update",
      [SIGNAGE, { ...CALENDAR, requires: ["signage 0.4.0"] }],
      [newer(SIGNAGE, "0.5.0")],
      ["signage keep", "calendar keep"],
    ],
    [
      "leaves behind who requires the version that the release doesn't run",
      [old(SIGNAGE), { ...CALENDAR, requires: ["signage 0.4.0"] }],
      [newer(SIGNAGE, "0.5.0")],
      ["signage update 0.5.0", "calendar out needs signage"],
    ],
    [
      "takes two along that fit only each other",
      [old({ ...SIGNAGE, requires: ["calendar 0.1.0"] }), old(CALENDAR)],
      [
        newer(SIGNAGE, "0.5.0", { requires: ["calendar 0.2.0"] }),
        newer(CALENDAR, "0.2.0", { requires: ["signage 0.5.0"] }),
      ],
      ["signage update 0.5.0", "calendar update 0.2.0"],
    ],
    [
      "keeps both when only one of two that go together has its version",
      [SIGNAGE, { ...CALENDAR, requires: ["signage 0.4.0"] }],
      [newer(CALENDAR, "0.2.0", { requires: ["signage 0.5.0"] })],
      ["signage keep", "calendar keep"],
    ],
    [
      "takes nothing new along that isn't accepted beside the others, and can't say why",
      [SIGNAGE, CALENDAR],
      [newer(CALENDAR, "0.2.0", { flags: ["clashes-with-signage"] })],
      ["signage keep", "calendar keep"],
    ],
  ])("%s", async (_label, installed, releases, expected) => {
    const host = await installedWith(installed, releases);
    await run(host, "modules_look", "modules_fit");
    expect(await fit(host)).toEqual(expected);
    // What the update's own checks and its migration plan run on.
    const set = (await readdir(host.path(`${KEPT}/set`))).sort();
    expect(set).toEqual(
      expected.flatMap((line) => (line.includes(" out ") ? [] : (line.split(" ")[0] ?? []))).sort(),
    );
    for (const line of expected) {
      const [id, what, version] = line.split(" ");
      if (what === "update") {
        expect(await host.read(`${KEPT}/set/${id}/ekklesia.package.json`)).toBe(
          `${id} ${version} any\n`,
        );
      }
    }
    // Nothing of the installation is different.
    expect((await host.installed()).sort()).toEqual(installed.map(({ id }) => id).sort());
  });

  it.each<[string, readonly FakeModule[], readonly FakeModule[]]>([
    [
      "an installed module is refused for more than not fitting",
      [old(SIGNAGE), { ...CALENDAR, flags: ["broken"] }],
      [newer(SIGNAGE, "0.5.0"), newer(CALENDAR, "0.2.0")],
    ],
    [
      "an installed module isn't what was installed",
      [old(SIGNAGE), { ...CALENDAR, flags: ["changed"] }],
      [newer(SIGNAGE, "0.5.0")],
    ],
    [
      "the one version that fits is refused for something else",
      [old(SIGNAGE), CALENDAR],
      [newer(SIGNAGE, "0.5.0", { flags: ["broken"] })],
    ],
    [
      "the installed modules clash with that release, though each fits",
      [old(SIGNAGE), { ...CALENDAR, flags: ["clashes"] }],
      [],
    ],
  ])("leaves nobody behind, and says nothing, when %s", async (_label, installed, releases) => {
    const host = await installedWith(installed, releases);
    await run(host, "modules_look");
    const { code } = await host.run([FOR, "modules_fit"].join("\n"));
    expect(code).not.toBe(0);
    expect(await fit(host)).toEqual([]);
    expect((await host.installed()).sort()).toEqual(installed.map(({ id }) => id).sort());
  });

  it("goes on without a new version that is refused for something else, where the installed one fits", async () => {
    const host = await installedWith(
      [old(SIGNAGE), CALENDAR, PEOPLE],
      [
        newer(SIGNAGE, "0.5.0"),
        newer(CALENDAR, "0.2.0", { flags: ["broken"] }),
        newer(PEOPLE, "0.2.0"),
      ],
    );
    await run(host, "modules_look", "modules_fit");
    expect(await fit(host)).toEqual(["signage update 0.5.0", "calendar keep", "people keep"]);
  });

  it("goes without a module that it is told to, and without who requires it", async () => {
    const host = await installedWith(
      [SIGNAGE, { ...CALENDAR, requires: ["signage"] }],
      [newer(SIGNAGE, "0.5.0"), newer(CALENDAR, "0.2.0", { requires: ["signage"] })],
    );
    await run(host, "modules_look", "modules_fit signage");
    expect(await fit(host)).toEqual(["signage out asked", "calendar out needs signage"]);
    await run(host, "modules_fit");
    expect(await fit(host)).toEqual(["signage update 0.5.0", "calendar update 0.2.0"]);
  });

  it.each<[string, readonly FakeModule[], readonly string[]]>([
    ["signage 0.5.0", [newer(SIGNAGE, "0.5.0")], ["signage keep"]],
    ["signage 0.4.0", [newer(SIGNAGE, "0.5.0")], ["signage update 0.5.0"]],
    ["signage 0.4.0", [], ["signage out platform"]],
  ])("takes nothing that is known not to work with it: %s", async (unfit, releases, expected) => {
    const host = await installedWith([SIGNAGE], releases);
    await run(host, `modules_unfit[${JSON.stringify(unfit)}]=1`, "modules_look", "modules_fit");
    expect(await fit(host)).toEqual(expected);
    // That is about one release alone.
    await run(
      host,
      `modules_unfit[${JSON.stringify(unfit)}]=1`,
      FOR,
      "modules_look",
      "modules_fit",
    );
    expect(await fit(host)).toEqual([
      releases.length === 0 ? "signage keep" : "signage update 0.5.0",
    ]);
  });

  it("looks further back than the versions that are known not to work with it, however many there are", async () => {
    // One more than are read, and all but the oldest known not to work.
    const versions = Array.from({ length: 21 }, (_, index) => `0.5.${index}`);
    const known = versions.slice(1).map((version) => `modules_unfit["signage ${version}"]=1`);
    for (const installed of [SIGNAGE, old(SIGNAGE)]) {
      const host = await installedWith(
        [installed],
        versions.map((version) => newer(SIGNAGE, version)),
      );
      const output = await run(host, ...known, "modules_look", "modules_fit");
      expect(await fit(host)).toEqual(["signage update 0.5.0"]);
      // Nothing of the others is asked for.
      expect(output).toContain("Module signage 0.5.0 was verified");
      expect(output).not.toMatch(/signage 0\.5\.(?!0 )/u);
    }
  });

  it("takes the kept version for one that is known not to work, once it is", async () => {
    const host = await installedWith(
      [old(SIGNAGE)],
      [newer(SIGNAGE, "0.5.0"), newer(SIGNAGE, "0.6.0")],
    );
    await run(host, "modules_look", "modules_fit");
    expect(await fit(host)).toEqual(["signage update 0.6.0"]);
    await run(host, 'modules_unfit["signage 0.6.0"]=1', "modules_look", "modules_fit");
    expect(await fit(host)).toEqual(["signage update 0.5.0"]);
  });

  describe("what a version asks for", () => {
    const asking = (version: string, ...access: readonly object[]) =>
      newer(SIGNAGE, version, { says: { access } });
    const FILES = { kind: "files" };

    it("is something the Dashboard has words for, or the one before it comes along", async () => {
      for (const unknown of [
        { kind: "telephone", numbers: 2 },
        // More of a kind than is known.
        { kind: "names", of: "everyone" },
        { kind: "module", module: "calendar", required: "sometimes" },
      ]) {
        const releases = [asking("0.5.0", FILES), asking("0.6.0", FILES, unknown)];
        const host = await installedWith([SIGNAGE], releases);
        const output = await run(host, "modules_look", "modules_fit");
        expect(await fit(host), JSON.stringify(unknown)).toEqual(["signage update 0.5.0"]);
        expect(output).toContain(
          "module signage 0.6.0 asks for something that this release can't put into words",
        );
      }
    });

    it("never stops the platform: the module stays as it is, or waits for its own update", async () => {
      for (const [installed, expected] of [
        [SIGNAGE, "signage keep"],
        [old(SIGNAGE), "signage out platform"],
      ] as const) {
        const host = await installedWith([installed], [asking("0.5.0", { kind: "telephone" })]);
        await run(host, "modules_look", "modules_fit");
        expect(await fit(host)).toEqual([expected]);
      }
    });

    it("may be every kind that Core reads, in its own form", async () => {
      // The other side of core/tests/module-offer.test.ts.
      const known = new URL("../core/tests/fixtures/platform-update/access.jsonl", import.meta.url);
      const every: readonly object[] = (await readFile(known, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(every.length).toBeGreaterThan(5);
      for (const access of [[], every, ...every.map((one) => [one])]) {
        const host = await installedWith([SIGNAGE], [asking("0.5.0", ...access)]);
        await run(host, "modules_look", "modules_fit");
        expect(await fit(host), JSON.stringify(access)).toEqual(["signage update 0.5.0"]);
      }
      // What it calls itself is no access.
      const host = await installedWith(
        [SIGNAGE],
        [newer(SIGNAGE, "0.5.0", { says: { access: [{ kind: "x" }], name: ',"access":[],' } })],
      );
      await run(host, "modules_look", "modules_fit");
      expect(await fit(host)).toEqual(["signage keep"]);
    });
  });

  it("goes by the new release's own catalog", async () => {
    const host = await installedWith([SIGNAGE, CALENDAR], [newer(SIGNAGE, "0.5.0")], ["calendar"]);
    await run(host, "modules_look", "modules_fit");
    expect(await fit(host)).toEqual(["signage out platform", "calendar keep"]);
  });

  it("says nothing when the installed modules are refused for a reason it can't read", async () => {
    const host = await installedWith([{ ...SIGNAGE, flags: ["clashes"] }]);
    const { code } = await host.run([FOR, "modules_look", "modules_fit"].join("\n"));
    expect(code).not.toBe(0);
    expect(await host.read(`${KEPT}/fit`)).toBeUndefined();
  });

  it("asks for the releases of what is installed alone, and dies when it can't", async () => {
    const host = await installedWith(
      [SIGNAGE],
      [newer(SIGNAGE, "0.5.0"), newer(CALENDAR, "0.2.0")],
    );
    await run(host, "modules_look");
    expect((await host.calls()).filter((call) => call.startsWith("listed "))).toEqual([
      "listed https://github.com/example-org/signage",
    ]);
    await host.write("offline", "");
    expect((await host.run([FOR, "modules_look"].join("\n"))).code).not.toBe(0);
    // What was found before is still there.
    await run(host, "modules_fit");
    expect(await fit(host)).toEqual(["signage update 0.5.0"]);
  });

  it("offers the same later, to the byte, without asking again", async () => {
    const colours = `calendar:0002_colours@${digest("f")}`;
    const offer = [
      "modules_fit",
      `module_offer_content calendar core:0040_new@${digest("1")} ${colours} signage:0001_more@${digest("2")}`,
    ];
    const host = await installedWith(
      [SIGNAGE, CALENDAR],
      [newer(CALENDAR, "0.2.0", { migrations: [...(CALENDAR.migrations ?? []), colours] })],
    );
    const first = await run(host, "modules_look >/dev/null", ...offer);
    expect(JSON.parse(first)).toMatchObject({
      module: { id: "calendar", version: "0.2.0" },
      replaces: "0.1.0",
      migrations: [{ id: "calendar:0002_colours", sha256: digest("f") }],
      returns: [],
    });
    await host.release(newer(CALENDAR, "0.3.0"));
    await host.write("offline", "");
    expect(await run(host, ...offer)).toBe(first);
    expect(await fit(host)).toEqual(["signage keep", "calendar update 0.2.0"]);
  });

  it("leaves the installed release's own offers alone", async () => {
    const host = await installedWith(
      [SIGNAGE],
      [newer(CALENDAR, "0.2.0"), { ...PEOPLE, needs: "newer" }],
    );
    await host.ask("look");
    await host.serve();
    const offers = async () =>
      (
        await host.run(
          'cd "$state_directory/module-offers" && find . -type f -exec sha256sum {} + | sort -k 2',
        )
      ).output;
    const kept = await offers();
    expect(kept).toContain("calendar/offer.json");
    expect(kept).toContain("people/later.json");
    await host.release(newer(SIGNAGE, "0.5.0"));
    await run(host, "modules_look", "modules_fit", "modules_ready");
    expect(await offers()).toBe(kept);
    expect(await host.found()).toEqual(["calendar 0.2.0 ready", "people 0.1.0 needs-platform"]);
  });
});

/** Everything that an update does with the modules, in its order. */
const ALL = [
  "modules_look",
  "modules_fit",
  "modules_ready",
  "modules_access",
  "modules_change_places",
];

describe("putting them in their places", () => {
  it("has every module as it was said, with the record of it", async () => {
    const host = await installedWith(
      [old(SIGNAGE), CALENDAR, PEOPLE],
      [newer(CALENDAR, "0.2.0", { release: ["prerelease"] })],
    );
    await host.write(
      "etc/composition",
      `kind=release\nrevision=${REVISION}\ninstalled-as-prerelease=true\n`,
    );
    await host.write("permissions", "signage.read active\nsignage.write waiting\n");
    await run(host, ...ALL);
    expect((await host.installed()).sort()).toEqual(["calendar", "people"]);
    expect(await host.read("state/modules/calendar/ekklesia.package.json")).toBe(
      "calendar 0.2.0 any\n",
    );
    expect(await host.pinned()).toEqual(["people 0.1.0", "calendar 0.2.0"]);
    expect(await host.read("etc/modules")).toMatch(/^pin=calendar 0\.2\.0 .* prerelease$/mu);
    // The record is whole, and is what module storage holds.
    expect(
      (
        await host.run(
          'modules_record_problem; [[ "$(module_package_digest "$state_directory/modules/calendar")" == "$(read_recorded_packages; recorded_digest_of calendar)" ]] && echo same',
        )
      ).output,
    ).toBe("same\n");
    expect(await host.read("state/modules-left/signage")).toBe(
      `${JSON.stringify({ id: "signage", name: "signage", description: 'What "signage" is for, isn\'t it?', version: "0.4.0" })}\n`,
    );
    expect(await host.read("state/module-access/signage")).toBe("signage.read\n");
  });

  it("puts them there again after a run that was cut off, and undone from the update's copy", async () => {
    const host = await installedWith([old(SIGNAGE), CALENDAR], [newer(CALENDAR, "0.2.0")]);
    await host.write("permissions", "signage.read active\n");
    const kept = "state/{modules,modules-left,module-access} etc/modules";
    const copy = `mkdir -p "$WORK/kept"; cd "$WORK"; tar -cf "$WORK/kept/all" $(ls -d ${kept} 2>/dev/null)`;
    const back = `cd "$WORK"; rm -rf ${kept}; tar -xf "$WORK/kept/all"`;
    await run(host, ...ALL.slice(0, -1), copy);
    const cut = await host.run(
      ["export EKKLESIA_INSTALL_FAULT=modules-places:out", FOR, "modules_change_places"].join("\n"),
    );
    expect(cut.code).not.toBe(0);
    await run(host, back, ...ALL.slice(1));
    expect(await host.installed()).toEqual(["calendar"]);
    expect(await host.pinned()).toEqual(["calendar 0.2.0"]);
  });

  it("changes nothing where every module stays as it is", async () => {
    const host = await installedWith([SIGNAGE, CALENDAR]);
    const record = await host.read("etc/modules");
    await run(host, ...ALL);
    expect(await host.read("etc/modules")).toBe(record);
    expect(await host.installation.exists("state/modules-left")).toBe(false);
  });

  it("dies before anything is changed when the new release's verifier refuses one", async () => {
    const host = await installedWith(
      [CALENDAR],
      [newer(CALENDAR, "0.2.0", { flags: ["refused"] })],
    );
    const { code, output } = await host.run([FOR, ...ALL].join("\n"));
    expect(code).not.toBe(0);
    expect(output).toContain("module calendar 0.2.0 was refused by the image's verifier");
    expect(await host.pinned()).toEqual(["calendar 0.1.0"]);
  });

  it("dies when who could use one that is left behind can't be read", async () => {
    const host = await installedWith([old(CALENDAR)]);
    await host.write("no-access", "");
    const { code, output } = await host.run([FOR, ...ALL].join("\n"));
    expect(code).not.toBe(0);
    expect(output).toContain("which of module calendar's permissions are active could not be read");
    expect(await host.pinned()).toEqual(["calendar 0.1.0"]);
  });
});

describe("a module that an update left behind", () => {
  /** The new release is the installed one from now on, and Signage waits. */
  async function left(looked = true): Promise<ModuleHost> {
    const host = await installedWith([old(SIGNAGE), CALENDAR]);
    if (looked) {
      await host.ask("look");
      await host.serve();
    }
    await host.write("permissions", "signage.read active\n");
    await run(host, ...ALL);
    await host.write("etc/composition", `kind=release\nrevision=${NEXT_REVISION}\n`);
    await host.write("etc/module-requests/revision", `revision=${NEXT_REVISION}\n`);
    return host;
  }
  async function leftAndLooked(): Promise<ModuleHost> {
    const host = await left();
    await host.serve();
    return host;
  }
  const waiting = async (host: ModuleHost) =>
    (await host.findings()).left.map(({ id, version }) => `${id} ${version}`);

  it("is told as waiting until it is installed again, and then has its data and its access back", async () => {
    const host = await leftAndLooked();
    expect(await waiting(host)).toEqual(["signage 0.4.0"]);
    expect(await host.found()).toEqual([]);
    const stored = (await host.stored()).filter((line) => line.startsWith("signage: "));
    await host.release(newer(SIGNAGE, "0.5.0"));
    const request = await host.askForOffered("install", "signage");
    // Found, and still waiting.
    expect(await waiting(host)).toEqual(["signage 0.4.0"]);
    expect((await host.findings()).modules[0]?.offer?.returns).toEqual(["signage.read"]);
    await host.serve();
    expect(await host.told(request)).toMatchObject(DONE);
    expect(await waiting(host)).toEqual([]);
    expect(await host.installation.exists("state/modules-left/signage")).toBe(false);
    expect(await host.stored()).toEqual(expect.arrayContaining(stored));
    expect(await host.read("permissions")).toBe("signage.read active\n");
  });

  it.each([
    ["one that had looked before", true],
    ["one that never had", false],
  ])("is told before the new release's first look is over, on %s, and offline", async (_, looked) => {
    const host = await left(looked);
    // As it is while that look goes on.
    await host.run("module_look() { :; }\ncommand_maintenance_modules");
    expect(await waiting(host)).toEqual(["signage 0.4.0"]);
    expect(await host.findings()).toMatchObject({ completeAt: null, lookedAt: null, modules: [] });
    await host.write("offline", "");
    await host.serve();
    expect(await waiting(host)).toEqual(["signage 0.4.0"]);
    expect(await host.findings()).toMatchObject({ completeAt: null, modules: [] });
  });

  it("isn't waited for any more once an owner removes it, which stops nothing", async () => {
    const host = await leftAndLooked();
    const stops = (await host.calls()).filter((call) => call.startsWith("compose stop")).length;
    expect(await host.change("remove", "signage")).toMatchObject(DONE);
    expect(await waiting(host)).toEqual([]);
    expect((await host.calls()).filter((call) => call.startsWith("compose stop"))).toHaveLength(
      stops,
    );
    expect(await host.pinned()).toEqual(["calendar 0.1.0"]);
    // Its data and its access are as after any removal.
    expect(await host.read("state/module-access/signage")).toBe("signage.read\n");
    expect(await host.change("remove", "signage")).toMatchObject(failed("NOT_INSTALLED"));
  });
});
