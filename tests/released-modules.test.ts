import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  checkReleasedModules,
  declaredSurfaces,
  holds,
  type NavigationEntry,
  type PublishedManifest,
  packageUrl,
  parseReleasedModules,
  type ReleasedModule,
} from "../scripts/lib/released-modules.mjs";
import {
  firstPartyModulesFromFile,
  moduleReleaseRecordsFromFile,
} from "../scripts/release-module-ranges.ts";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * Until 0.3.0 every published module keeps working (ADR 0175). Core's checks prove it with the packages
 * themselves, so the list of them may not have a gap, and the run may not quietly stop.
 */

const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");
const LIST = ".github/released-modules.json";

const NOTES: ReleasedModule = {
  module: "notes",
  package: "notes-1.2.3-any.tar.gz",
  repository: "ZayinSoftware/Notes",
  sha256: "a".repeat(64),
  stores: {
    body: { text: "Kept" },
    finds: { pinned: false, text: "Kept" },
    path: "/notes",
    readFrom: "/notes",
  },
  version: "1.2.3",
};

interface Job {
  steps: { if?: string; run?: string; env?: Record<string, string> }[];
}

describe("the list of published modules", () => {
  it("has every first-party module, except one that has no release yet", async () => {
    const listed = parseReleasedModules(await read(LIST)).map((entry) => entry.repository);
    const { problems, unreleased } = moduleReleaseRecordsFromFile(
      await read(".github/first-party-module-releases.json"),
    );
    expect(problems).toEqual([]);
    const firstParty = firstPartyModulesFromFile(await read(".github/first-party-modules.txt"));
    const waiting = unreleased.map((entry) => entry.repository);
    expect([...listed, ...waiting].sort()).toEqual([...firstParty].sort());
  });

  it("names each package's own release page", async () => {
    const [signage] = parseReleasedModules(await read(LIST));
    expect(signage && packageUrl(signage)).toMatch(
      /^https:\/\/github\.com\/ZayinSoftware\/Signage\/releases\/download\/v([\d.]+)\/signage-\1-linux-x64-glibc\.tar\.gz$/u,
    );
  });

  it("is refused when an entry is wrong", () => {
    const list = (...modules: object[]) => JSON.stringify({ modules, releasedModules: 1 });
    expect(parseReleasedModules(list(NOTES))).toHaveLength(1);
    expect(() => parseReleasedModules(list())).toThrow("at least one module");
    expect(() => parseReleasedModules(list(NOTES, NOTES))).toThrow("notes is there twice");
    for (const [change, reason] of [
      [{ module: "../notes" }, "a module id"],
      [{ repository: "Someone/Notes" }, "repository"],
      [{ version: "1.2.3-rc.1" }, "version"],
      [{ package: "notes-1.2.4-any.tar.gz" }, "package file"],
      [{ package: "notes-1.2.3-linux-arm64-glibc.tar.gz" }, "package file"],
      [{ sha256: "abc" }, "sha256"],
      [{ stores: { ...NOTES.stores, path: "/../core" } }, "what is stored"],
      [{ stores: { ...NOTES.stores, readFrom: undefined } }, "what is stored"],
      [{ stores: { ...NOTES.stores, finds: {} } }, "what is stored"],
      [{ stores: undefined }, "what is stored"],
    ] as const) {
      expect(() => parseReleasedModules(list({ ...NOTES, ...change })), reason).toThrow(reason);
    }
  });
});

/**
 * The checks themselves, against a stand-in for Ekklesia that works, and then for each way a new Ekklesia
 * could let a published module down.
 */
describe("what the browser has to find of a published module", () => {
  const manifest: PublishedManifest = {
    entrypoints: { display: {}, ui: "./dist/ui/index.js" },
    id: "notes",
    navigation: { pages: [{ id: "archive", path: "archive" }] },
    version: "1.2.3",
  };
  const entry = (change: Partial<NavigationEntry> = {}): NavigationEntry => ({
    module: { display: { url: "/display/notes" }, id: "notes" },
    navigation: { pages: [{ id: "archive", path: "archive" }] },
    ...change,
  });

  /** Runs the checks, and returns what each opened and which of them failed. */
  async function run(
    change: {
      entries?: NavigationEntry[];
      stored?: unknown[];
      store?: boolean;
      persists?: (note: object) => unknown;
      status?: number;
      answers?: number;
      opens?: (path: string) => boolean;
      manifest?: PublishedManifest;
    } = {},
  ) {
    const stored = change.stored ?? [];
    const opened: string[] = [];
    const failed: string[] = [];
    await checkReleasedModules({
      ask: async (moduleId, method, _path, body) => {
        expect(moduleId).toBe("notes");
        if (method === "GET") return { body: { notes: stored }, status: change.answers ?? 200 };
        const kept = (change.persists ?? ((note) => ({ id: 1, pinned: false, ...note })))(
          body ?? {},
        );
        if (kept !== undefined) stored.push(kept);
        return { body: {}, status: change.status ?? 201 };
      },
      check: (condition, description) => {
        if (!condition) failed.push(description);
      },
      manifests: { notes: change.manifest ?? manifest },
      modules: [NOTES],
      navigation: {
        groups: [{ modules: change.entries ?? [entry()] }],
        ungrouped: [],
      },
      open: async (_moduleId, { path: address }) => {
        opened.push(address);
        return change.opens?.(address) ?? true;
      },
      store: change.store ?? true,
    });
    return { failed, opened };
  }

  it("passes when everything is there, and opens every page and the display", async () => {
    expect(await run()).toEqual({
      failed: [],
      opened: ["/notes", "/notes/archive", "/display/notes"],
    });
    const later = await run({ store: false, stored: [{ pinned: false, text: "Kept" }] });
    expect(later.failed).toEqual([]);
  });

  it("fails when Ekklesia drops a page the package declares, or moves it", async () => {
    const offers = "notes: the Dashboard offers archive, as the package declares it";
    const without = await run({ entries: [entry({ navigation: { pages: [] } })] });
    expect(without.failed).toEqual([offers]);
    // It is opened all the same: what Ekklesia says it has never decides what is tried.
    expect(without.opened).toContain("/notes/archive");
    const moved = { navigation: { pages: [{ id: "archive", path: "old" }] } };
    expect((await run({ entries: [entry(moved)] })).failed).toEqual([offers]);
  });

  it("fails when Ekklesia loses the display", async () => {
    const without = await run({ entries: [entry({ module: { display: null, id: "notes" } })] });
    expect(without.failed).toEqual(["notes: Ekklesia has its display, as the package declares it"]);
    expect(without.opened).toContain("/display/notes");
  });

  it("fails when Ekklesia doesn't have the module, or a page doesn't work", async () => {
    expect((await run({ entries: [] })).failed).toContain(
      "the Dashboard has the published notes 1.2.3",
    );
    expect((await run({ opens: (address) => address !== "/notes" })).failed).toEqual([
      "notes: its first page opens, nothing it asks for is refused, and nothing throws",
    ]);
  });

  it("fails when a good answer stored nothing, or something else", async () => {
    const back = "notes: it gives back what was stored, as it was stored";
    // A module can have rows of its own from the start, so a row alone proves nothing.
    const others = [{ pinned: false, text: "Welcome" }];
    expect((await run({ persists: () => undefined, stored: [...others] })).failed).toEqual([back]);
    expect((await run({ persists: (note) => ({ ...note, pinned: true }) })).failed).toEqual([back]);
    expect((await run({ store: false, stored: [...others] })).failed).toEqual([back]);
    // The right words in an answer that says it failed are no proof either.
    expect((await run({ answers: 500 })).failed).toEqual([back]);
    expect((await run({ status: 500 })).failed).toEqual(["notes: it says it stored it (500)"]);
    // Something that was there already would hide all of this.
    expect((await run({ stored: [{ pinned: false, text: "Kept" }] })).failed).toEqual([
      "notes: what is stored next isn't there yet",
    ]);
  });

  it("fails when the package is another module or version than the list says", async () => {
    expect((await run({ manifest: { ...manifest, version: "1.2.4" } })).failed).toEqual([
      "the package of notes 1.2.3 says it is that module",
    ]);
  });

  it("looks for nothing a package doesn't declare", () => {
    expect(declaredSurfaces({ entrypoints: {}, id: "notes", version: "1.2.3" })).toEqual({
      display: null,
      pages: [],
    });
    // Manifest version 8 has no navigation.
    expect(declaredSurfaces({ entrypoints: { ui: "x" }, id: "notes", version: "1.2.3" })).toEqual({
      display: null,
      pages: [{ id: null, path: "/notes" }],
    });
  });

  it("finds a stored thing at any depth, whole and exact", () => {
    const answer = { drafts: [{ changes: { name: "Kept", time: { minutes: 60, start: null } } }] };
    expect(holds(answer, { name: "Kept", time: { minutes: 60, start: null } })).toBe(true);
    expect(holds(answer, { name: "Kept", time: { minutes: 61 } })).toBe(false);
    expect(holds(answer, { name: "Kept", place: "" })).toBe(false);
    expect(holds(null, { name: "Kept" })).toBe(false);
  });
});

describe("the published modules in Core's checks", () => {
  it("run in a job every pull request needs, on the split topology", async () => {
    const { jobs } = parse(await read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> };
    const step = jobs["deploy-smoke"]?.steps.find(
      (candidate) => candidate.env?.EKKLESIA_SMOKE_SCENARIO === "released",
    );
    expect(step).toMatchObject({
      env: { EKKLESIA_SMOKE_TOPOLOGY: "split" },
      if: "matrix.topology == 'same-origin' && needs.queue-reuse.outputs.reuse != 'true'",
      run: "bash scripts/smoke-deploy.sh",
    });
  });

  it("are looked at with what their own packages declare, in the first pass and after the restart", async () => {
    const script = await read("scripts/smoke-deploy.sh");
    expect(script).toContain(
      'tar -xzOf "$work/package/${package_archive}" "${module_id}/ekklesia.module.json"',
    );
    const passes = [...script.matchAll(/run_browser_checks "\$\{released_browser\[@\]\}"(.*)$/gmu)];
    expect(passes.map(([, rest]) => rest?.includes("SMOKE_RELEASED_STORE=1"))).toEqual([
      true,
      false,
    ]);
    // Nothing of Core's answer says what has to be there.
    const browser = await read("scripts/lib/deploy-smoke-browser.mjs");
    expect(browser).toContain("released.checkReleasedModules({");
  });

  it("are the packages the list names, never a newer or a rebuilt one", async () => {
    const script = await read("scripts/smoke-deploy.sh");
    expect(script).toContain(`released_modules_file="${LIST}"`);
    const fetched = script.slice(
      script.indexOf('step "Fetching the published modules'),
      script.indexOf('if [[ "$scenario" == upgrade ]]; then\n  step "Fetching'),
    );
    expect(fetched).toContain('echo "${package_sha256}  ${package_archive}"');
    expect(fetched).toContain('sha256sum -c --quiet "${package_archive}.sha256"');
    expect(fetched).not.toContain("latest");
  });
});
