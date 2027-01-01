import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseModuleManifest } from "@ekklesia/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  describeInspection,
  describeInstalledModule,
  installedModuleDirectory,
} from "../src/cli/describe-module-package.js";
import {
  describeModule,
  inspectModulePackage,
  MODULE_REQUEST_REASONS,
  MODULE_REQUEST_STEPS,
  type ModuleAccess,
  moduleAccess,
  type ModuleOffer,
  ModulePackageVerificationError,
  parseModuleFindings,
  parseModuleOffer,
  parseModuleRequestStatus,
} from "../src/modules/index.js";
import {
  modulePackageFixture,
  type PackageFixtureOptions,
} from "./support/module-package-fixture.js";

const platform = {
  moduleSdkVersion: "0.2.0",
  platformVersion: "0.2.0",
} as const;

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

async function scratch(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-offer-"));
  directories.push(directory);
  return directory;
}

async function inspected(options: PackageFixtureOptions = {}) {
  const fixture = await modulePackageFixture(options);
  const directory = await scratch();
  const archivePath = path.join(directory, "package.tar.gz");
  await writeFile(archivePath, fixture.archive);
  const extractTo = path.join(directory, "extracted");
  return {
    extractTo,
    fixture,
    inspection: await inspectModulePackage({
      archivePath,
      expectedSha256: fixture.sha256,
      extractTo,
      platform,
    }),
  };
}

const manifest = {
  manifestVersion: 10,
  id: "announcements",
  name: "Announcements",
  description: "Write one, choose when it shows, and publish it.",
  version: "0.1.0",
  compatibility: { platform: ">=0.2.12 <0.3.0", moduleSdk: ">=0.2.12 <0.3.0" },
  entrypoints: { server: "./dist/server/index.js" },
};

const VIDEO = { id: "video", name: "Example Video", purpose: "Shows your videos." };

/** The same module as each manifest version states it. */
const versions = [
  { manifest, permission: {}, version: 10 },
  {
    manifest: {
      ...manifest,
      manifestVersion: 11,
      compatibility: { platform: ">=0.2.15 <0.3.0", moduleSdk: ">=0.2.15 <0.3.0" },
      dataReadableBy: [],
      externalConnections: [],
    },
    permission: { access: "read", label: "Screens" },
    version: 11,
  },
] as const;

describe.each(versions)("what a module can do, manifest version $version (ADR 0143 §9)", ({
  manifest,
  permission,
}) => {
  it("says nothing of a module that asks for nothing", () => {
    expect(moduleAccess(parseModuleManifest(manifest))).toEqual([]);
  });

  it("is one of the kinds that the installer knows, too, each in its own form", async () => {
    // Another kind doesn't compile without its form here. The installer has to know it as well, or it takes no module
    // along that asks for it (`module_access_known`, tests/installer-modules-for-release.test.ts).
    const every: { readonly [Kind in ModuleAccess["kind"]]: ModuleAccess & { kind: Kind } } = {
      accounts: { kind: "accounts" },
      files: { kind: "files" },
      module: { kind: "module", module: "check-in", required: true },
      names: { kind: "names" },
      screens: { kind: "screens" },
      service: {
        kind: "service",
        service: "video",
        name: 'Example "Video" [beta]',
        purpose: "Shows the videos you choose.",
      },
      "sign-up": { kind: "sign-up" },
    };
    const known = new URL("fixtures/platform-update/access.jsonl", import.meta.url);
    expect((await readFile(known, "utf8")).trim().split("\n")).toEqual(
      Object.values(every).map((access) => JSON.stringify(access)),
    );
  });

  it("comes from the manifest alone, each other module once, and never the module itself", () => {
    const access = moduleAccess(
      parseModuleManifest({
        ...manifest,
        account: {
          displayNames: true,
          events: [],
          postRegistrationSteps: [
            {
              id: "announcements.welcome",
              description: "Choose what to hear about.",
            },
          ],
        },
        capabilities: [{ id: "announcements.items", version: "1.0.0" }],
        contributions: [
          {
            id: "announcements.signage-slide",
            version: "1.0.0",
            capability: "signage.slide-renderer",
            capabilityRange: "^1.0.0",
            artifact: "./dist/contributions/signage-slide/index.js",
          },
        ],
        database: { abi: 1 },
        dependencies: {
          capabilities: {
            optional: { "signage.content-providers": "^1.0.0", "signage.slide-renderer": "^1.0.0" },
            required: { "people.directory": "^1.0.0" },
          },
        },
        entrypoints: {
          ...manifest.entrypoints,
          display: { artifact: "./dist/display/index.js", permission: "announcements.show" },
        },
        permissions: [
          {
            id: "announcements.show",
            baseline: "restricted",
            description: "Show announcements on a screen.",
            protection: "internal",
            ...permission,
          },
        ],
        storage: { buckets: [{ id: "pictures", protection: "internal" }] },
      }),
    );
    expect(access).toEqual([
      { kind: "files" },
      { kind: "names" },
      { kind: "sign-up" },
      { kind: "screens" },
      { kind: "module", module: "people", required: true },
      { kind: "module", module: "signage", required: false },
    ]);
  });
});

describe("the services outside a module says it talks to", () => {
  const { manifest: later } = versions[1];
  const mail = { id: "mail", name: "Example Mail", purpose: "Sends what you write." };
  const access = [
    { kind: "service", service: "video", name: VIDEO.name, purpose: VIDEO.purpose },
    { kind: "service", service: "mail", name: mail.name, purpose: mail.purpose },
  ];
  const connected = describeModule(
    parseModuleManifest({ ...later, externalConnections: [VIDEO, mail] }),
    "any",
  );

  it("are each one it declares, in its own words and order", () => {
    expect(connected.access).toEqual(access);
    expect(describeModule(parseModuleManifest(manifest), "any").access).toEqual([]);
  });

  it("are in its offer, and read only as the manifest could have said them", () => {
    const offered = (services: readonly unknown[]) =>
      parseModuleOffer(JSON.stringify({ ...offer, module: { ...offer.module, access: services } }))
        ?.module.access;
    expect(offered(access)).toEqual(access);
    const [video] = access;
    for (const change of [
      { service: "Video" },
      { service: undefined },
      { name: "" },
      { name: " Example Video" },
      { name: "x".repeat(41) },
      { name: "Example\nVideo" },
      { purpose: "x".repeat(81) },
      { purpose: undefined },
      { address: "https://video.example.org" },
    ]) {
      expect(offered([{ ...video, ...change }]), JSON.stringify(change)).toBeUndefined();
    }
  });
});

describe("what a module declares of its permissions", () => {
  it("is every one, with what decides who has it, and none of an older manifest's is wider", () => {
    const read = {
      id: "announcements.read",
      baseline: "restricted",
      description: "Read them.",
      protection: "internal",
      scopes: ["announcements.board"],
      relationshipGrantable: true,
    };
    const edit = {
      id: "announcements.edit",
      baseline: "restricted",
      description: "Write them.",
      protection: "internal",
      implies: ["announcements.read"],
    };
    const declared = parseModuleManifest({
      ...manifest,
      permissions: [read, edit],
      scopeTypes: [{ id: "announcements.board", description: "One board." }],
    });
    const { protection: _read, ...readable } = read;
    const { protection: _edit, ...editable } = edit;
    expect(describeModule(declared, "any").permissions).toEqual([
      { ...readable, implies: [] },
      { ...editable, relationshipGrantable: false, scopes: [] },
    ]);
    const older = parseModuleManifest({
      ...manifest,
      capabilities: [],
      manifestVersion: 8,
      permissions: [{ baseline: "authenticated", description: "Read.", id: "announcements.read" }],
    });
    expect(describeModule(older, "any").permissions).toEqual([
      {
        id: "announcements.read",
        baseline: "authenticated",
        description: "Read.",
        scopes: [],
        implies: [],
        relationshipGrantable: false,
      },
    ]);
  });
});

describe("inspecting a module package without running it (ADR 0143 §4)", () => {
  it("never runs the package's code, and extracts one that suits", async () => {
    const { extractTo, fixture, inspection } = await inspected({
      serverSource: 'throw new Error("run");\n',
    });
    expect(inspection).toMatchObject({
      archiveSha256: fixture.sha256,
      moduleId: "example",
      suits: true,
      target: "any",
      version: "0.1.0",
    });
    expect(await readdir(extractTo)).toContain("ekklesia.module.json");
    const [identity, suits, readableBy, module] = describeInspection(inspection);
    expect(identity).toBe("identity=example 0.1.0 any");
    expect(suits).toBe("suits=yes");
    // The first version has none before it, and neither has any whose manifest is from before version 11.
    expect(readableBy).toBe("readable-by=");
    expect(JSON.parse(module?.slice("module=".length) ?? "")).toMatchObject({
      access: [],
      id: "example",
      target: "any",
      version: "0.1.0",
    });
  });

  it("says which earlier versions can work with whatever a module stores (ADR 0143 §7)", async () => {
    const { inspection } = await inspected();
    expect(inspection.suits).toBe(true);
    const later = parseModuleManifest({
      ...versions[1].manifest,
      dataReadableBy: ["0.0.8", "0.0.9"],
    });
    expect(describeInspection({ ...inspection, manifest: later, suits: true })).toContain(
      "readable-by=0.0.8 0.0.9",
    );
  });

  it("says what a version that was installed declares, from its directory alone (ADR 0143 §8)", async () => {
    const { extractTo, inspection } = await inspected({
      manifest: (made) => ({
        ...made,
        permissions: [{ baseline: "restricted", description: "See them.", id: "example.see" }],
      }),
      serverSource: 'throw new Error("run");\n',
    });
    const stated = JSON.parse(describeInspection(inspection).at(-1)?.slice("module=".length) ?? "");
    expect(stated.permissions).toMatchObject([{ id: "example.see" }]);
    expect(await describeInstalledModule(extractTo)).toBe(
      `permissions=${JSON.stringify(stated.permissions)}`,
    );
    await writeFile(path.join(extractTo, "ekklesia.module.json"), "{}");
    await expect(describeInstalledModule(extractTo)).rejects.toThrow();
  });

  it("takes a directory only when that is all it is given", () => {
    expect(installedModuleDirectory(["--installed", "/module"])).toBe("/module");
    for (const other of [
      ["--installed"],
      ["/module"],
      ["--installed", "/module", "--sha256"],
      ["/package/example.tar.gz", "--sha256", "a"],
    ]) {
      expect(installedModuleDirectory(other)).toBeUndefined();
    }
  });

  it("introduces a module that needs another platform, and extracts nothing", async () => {
    const { extractTo, inspection } = await inspected({
      manifest: (made) => ({
        ...made,
        compatibility: { platform: ">=0.4.0", moduleSdk: ">=0.2.0" },
        name: "Example",
      }),
    });
    expect(inspection).toMatchObject({
      introduction: { id: "example", name: "Example", version: "0.1.0" },
      needs: "newer",
      suits: false,
    });
    await expect(readdir(extractTo)).rejects.toMatchObject({ code: "ENOENT" });
    expect(describeInspection(inspection).slice(0, 3)).toEqual([
      "identity=example 0.1.0 any",
      "suits=no",
      "needs=newer",
    ]);
  });

  it.each([
    ["the platform", { platform: ">=0.1.0 <0.2.0", moduleSdk: ">=0.2.0" }],
    ["the module SDK", { platform: ">=0.2.0", moduleSdk: "^0.1.4" }],
  ])("says of one that was made for older versions of %s", async (_label, compatibility) => {
    const { inspection } = await inspected({ manifest: (made) => ({ ...made, compatibility }) });
    expect(inspection).toMatchObject({ needs: "older", suits: false });
    expect(describeInspection(inspection)).toContain("needs=older");
  });

  it("introduces a module whose manifest version this platform doesn't read yet", async () => {
    const { inspection } = await inspected({
      manifest: () => ({
        manifestVersion: 99,
        id: "example",
        name: "Example",
        description: "From later.",
        version: "0.1.0",
        somethingNew: { yes: true },
      }),
    });
    expect(inspection).toMatchObject({
      introduction: {
        id: "example",
        name: "Example",
        description: "From later.",
        version: "0.1.0",
      },
      needs: "newer",
      suits: false,
    });
  });

  it("says a module that requires another one suits, for the plan to judge", async () => {
    const { extractTo, inspection } = await inspected({
      manifest: (made) => ({
        ...made,
        dependencies: {
          capabilities: { optional: {}, required: { "signage.content-providers": "^1.0.0" } },
          modules: { optional: {}, required: { calendar: "^1.0.0" } },
        },
      }),
    });
    expect(inspection.suits).toBe(true);
    expect(await readdir(extractTo)).toContain("ekklesia.module.json");
    expect(
      JSON.parse(describeInspection(inspection).at(-1)?.slice("module=".length) ?? ""),
    ).toEqual(
      expect.objectContaining({
        access: [
          { kind: "module", module: "calendar", required: true },
          { kind: "module", module: "signage", required: true },
        ],
      }),
    );
  });

  it.each<[string, PackageFixtureOptions, string]>([
    [
      "a later manifest that names another module",
      { manifest: () => ({ manifestVersion: 99, id: "other", name: "Other", version: "0.1.0" }) },
      "MODULE_PACKAGE_IDENTITY_MISMATCH",
    ],
    [
      "a later manifest that introduces nothing",
      { manifest: () => ({ manifestVersion: 99, id: "example" }) },
      "MODULE_PACKAGE_MANIFEST_INVALID",
    ],
    [
      "a file changed after its digest was taken",
      { tamper: (files) => files.set("LICENSE", Buffer.from("Another license, just as long.")) },
      "MODULE_PACKAGE_FILE_MISMATCH",
    ],
    [
      "a package that needs another Node.js",
      { metadata: (made) => ({ ...made, runtime: { node: ">=99" } }) },
      "MODULE_PACKAGE_RUNTIME_INCOMPATIBLE",
    ],
    [
      "a module with a missing file, whatever else it needs",
      {
        manifest: (made) => ({
          ...made,
          dependencies: { modules: { optional: {}, required: { calendar: "^1.0.0" } } },
          entrypoints: { ...(made.entrypoints as object), schema: "./dist/schema/none.js" },
        }),
      },
      "MODULE_PACKAGE_MODULE_INVALID",
    ],
  ])("refuses %s", async (_label, options, code) => {
    const error = await inspected(options).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ModulePackageVerificationError);
    expect((error as ModulePackageVerificationError).code).toBe(code);
  });
});

const digest = "ab".repeat(32);
const READ = {
  id: "announcements.read",
  baseline: "restricted",
  description: "Read them.",
  scopes: ["announcements.board"],
  implies: ["announcements.see"],
  relationshipGrantable: false,
} as const;
const offer: ModuleOffer = {
  format: 1,
  module: { ...describeModule(parseModuleManifest(manifest), "any"), permissions: [READ] },
  repository: "https://github.com/ZayinSoftware/Announcements",
  sha256: digest,
  prerelease: true,
  replaces: null,
  migrations: [{ id: "announcements:0000_first", sha256: digest }],
  returns: ["announcements.read"],
};
const update: ModuleOffer = {
  ...offer,
  replaces: "0.0.9",
  migrations: [],
  returns: [],
  back: true,
};
const back = {
  digest,
  offer: {
    format: 1,
    module: "songs",
    version: "0.1.0",
    replaces: "0.2.0",
    until: "2026-12-26T18:30:00Z",
    repository: "https://github.com/ZayinSoftware/Songs",
    sha256: digest,
    permissions: [READ],
    returns: ["songs.read"],
  },
};
const findings = {
  format: 1,
  lookedAt: "2026-12-27T00:10:00Z",
  completeAt: null,
  modules: [
    { state: "ready", digest, offer },
    { state: "needs-platform", module: { id: "calendar", name: "Calendar", version: "0.3.0" } },
    { state: "needs-release", module: { id: "rota", name: "Rota", version: "0.4.0" } },
  ],
  back: [back],
  left: [
    { id: "rota", name: "Rota", version: "0.3.0" },
    { id: "songs", name: "Songs", description: "What to sing.", version: "0.1.0", icon: "music" },
  ],
};
const status = {
  format: 1,
  verb: "remove",
  module: "signage",
  state: "failed",
  step: null,
  reason: "REQUIRED",
  blockedBy: "countdown",
  at: "2026-12-27T00:10:00Z",
};

describe("reading what the installer wrote", () => {
  it("reads an offer, what a look found, and a request's status, as they are", () => {
    expect(parseModuleOffer(JSON.stringify(offer))).toEqual(offer);
    expect(parseModuleOffer(JSON.stringify(update))).toEqual(update);
    expect(parseModuleFindings(JSON.stringify(findings))).toEqual(findings);
    expect(parseModuleRequestStatus(JSON.stringify(status))).toEqual(status);
  });

  /** Written by the installer itself, whose own tests check that they still are
   * (tests/installer-modules.test.ts). */
  it("reads every kind of finding and status exactly as the installer writes them", async () => {
    const written = (file: string) =>
      readFile(path.join(import.meta.dirname, "fixtures", "module-requests", file), "utf8");
    const text = await written("findings.jsonl");
    const read = parseModuleFindings(text);
    expect(read).toEqual(JSON.parse(text));
    expect(read?.modules.map((finding) => finding.state)).toEqual([
      "ready",
      "ready",
      "needs-module",
      "needs-platform",
      "needs-release",
    ]);
    expect(read?.back.map(({ offer }) => offer.module)).toEqual(["songs"]);
    expect(read?.left.map(({ id }) => id)).toEqual(["rota"]);
    const statuses = (await written("statuses.jsonl")).trimEnd().split("\n");
    const reasons = new Set<string | null | undefined>();
    const steps = new Set<string | null | undefined>();
    for (const line of statuses) {
      const status = parseModuleRequestStatus(line);
      expect(status, line).toEqual(JSON.parse(line));
      reasons.add(status?.reason);
      steps.add(status?.step);
    }
    expect(reasons).toEqual(new Set([null, ...MODULE_REQUEST_REASONS]));
    expect(steps).toEqual(new Set([null, ...MODULE_REQUEST_STEPS]));
  });

  it.each<[string, unknown]>([
    ["another format", { ...offer, format: 2 }],
    ["an unknown key", { ...offer, path: "/var/lib" }],
    ["a missing key", { ...offer, sha256: undefined }],
    ["a repository elsewhere", { ...offer, repository: "https://example.org/a/b" }],
    ["a digest that isn't one", { ...offer, sha256: "AB" }],
    ["access that isn't a permission", { ...offer, returns: ["Everything"] }],
    ["a way back that is said not to be there", { ...offer, back: false }],
    [
      "a permission that isn't declared whole",
      { ...offer, module: { ...offer.module, permissions: [{ ...READ, scopes: undefined }] } },
    ],
    [
      "a permission everybody would have by another word",
      { ...offer, module: { ...offer.module, permissions: [{ ...READ, baseline: "open" }] } },
    ],
    ["an icon the Dashboard can't draw", { ...offer, module: { ...offer.module, icon: "skull" } }],
    [
      "a kind of access without words",
      { ...offer, module: { ...offer.module, access: [{ kind: "everything" }] } },
    ],
    ["a list", [offer]],
    ["nothing", null],
  ])("refuses an offer with %s", (_label, given) => {
    expect(parseModuleOffer(JSON.stringify(given))).toBeUndefined();
  });

  it("reads what is told before the first look, and by an installer that knows neither back nor left", () => {
    const before = { ...findings, lookedAt: null, completeAt: null, modules: [] };
    expect(parseModuleFindings(JSON.stringify(before))).toEqual(before);
    expect(
      parseModuleFindings(JSON.stringify({ ...findings, back: undefined, left: undefined })),
    ).toEqual({ ...findings, back: [], left: [] });
  });

  it("lists a module that was left behind with an icon this platform can't draw, without it", () => {
    const [rota] = findings.left;
    const told = { ...findings, left: [{ ...rota, icon: "from-before" }] };
    expect(parseModuleFindings(JSON.stringify(told))?.left).toEqual([rota]);
  });

  it("refuses a version to go back to that isn't said whole", () => {
    for (const wrong of [
      { ...back, digest: "ab" },
      { ...back, offer: { ...back.offer, format: 2 } },
      { ...back, offer: { ...back.offer, until: "yesterday" } },
      { ...back, offer: { ...back.offer, version: "the last one" } },
      { ...back, offer: { ...back.offer, path: "/var/lib" } },
      { ...back, offer: { ...back.offer, returns: undefined } },
    ]) {
      expect(parseModuleFindings(JSON.stringify({ ...findings, back: [wrong] }))).toBeUndefined();
    }
  });

  it("refuses findings that name a module twice, or that are not whole", () => {
    expect(
      parseModuleFindings(JSON.stringify({ ...findings, back: [back, back] })),
    ).toBeUndefined();
    expect(
      parseModuleFindings(
        JSON.stringify({ ...findings, left: [findings.left[0], findings.left[0]] }),
      ),
    ).toBeUndefined();
    expect(
      parseModuleFindings(
        JSON.stringify({ ...findings, modules: [findings.modules[0], findings.modules[0]] }),
      ),
    ).toBeUndefined();
    expect(parseModuleFindings(JSON.stringify(findings).slice(0, -1))).toBeUndefined();
    expect(parseModuleFindings("")).toBeUndefined();
  });

  it("refuses a status with a word it doesn't know", () => {
    expect(
      parseModuleRequestStatus(JSON.stringify({ ...status, reason: "/var/log" })),
    ).toBeUndefined();
  });
});
