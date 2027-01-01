import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isClassifiedManifest, moduleManifestNavigation } from "@ekklesia/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  claimsCoreDatabaseNamespace,
  discoverModules,
  isReservedModuleId,
  ModuleDiscoveryError,
  type ModuleDiscoveryIssueCode,
  RESERVED_DISPLAY_HOST_NAMES,
  RESERVED_MODULE_IDS,
  RESERVED_SETTINGS_NAMES,
  RESERVED_TOP_LEVEL_NAMES,
} from "../src/modules/index.js";

interface ModuleFixtureOptions {
  directory?: string;
  manifest?: Record<string, unknown>;
  packageJson?: Record<string, unknown>;
  serverSource?: string;
  /** Extra package-relative files to write before discovery runs, so a fixture can publish a
   * compiled UI artifact (or a deliberately uncompiled one) alongside its server entrypoint. */
  extraFiles?: Record<string, string>;
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

async function createModulesDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-modules-"));
  temporaryDirectories.push(directory);
  return directory;
}

function manifestFor(id: string): Record<string, unknown> {
  return {
    manifestVersion: 8,
    id,
    name: `${id} module`,
    version: "0.1.0",
    compatibility: {
      platform: "^0.1.0",
      moduleSdk: "^0.1.0",
    },
    capabilities: [{ id: `${id}.records`, version: "1.0.0" }],
    permissions: [
      { id: `${id}.records.read`, baseline: "restricted", description: "Read records." },
    ],
    entrypoints: {
      server: "./dist/server/index.js",
    },
  };
}

async function createModule(
  modulesDirectory: string,
  id: string,
  options: ModuleFixtureOptions = {},
): Promise<void> {
  const directoryName = options.directory ?? id;
  const moduleDirectory = path.join(modulesDirectory, directoryName);
  const manifest = options.manifest ?? manifestFor(id);
  const packageJson = options.packageJson ?? {
    name: `@test/module-${id}`,
    version: "0.1.0",
    type: "module",
    ekklesia: { layer: "module" },
  };

  await mkdir(path.join(moduleDirectory, "dist/server"), { recursive: true });
  await Promise.all([
    writeFile(path.join(moduleDirectory, "package.json"), JSON.stringify(packageJson)),
    writeFile(path.join(moduleDirectory, "ekklesia.module.json"), JSON.stringify(manifest)),
    writeFile(
      path.join(moduleDirectory, "dist/server/index.js"),
      options.serverSource ?? `export default { id: ${JSON.stringify(id)}, version: "0.1.0" };`,
    ),
  ]);

  for (const [relativePath, contents] of Object.entries(options.extraFiles ?? {})) {
    const target = path.join(moduleDirectory, relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
}

async function discoveryError(
  modulesDirectory: string,
  versions: { moduleSdkVersion?: string; platformVersion?: string } = {},
): Promise<ModuleDiscoveryError> {
  try {
    await discoverModules({
      moduleSdkVersion: versions.moduleSdkVersion ?? "0.1.0",
      modulesDirectory,
      platformVersion: versions.platformVersion ?? "0.1.0",
    });
  } catch (error) {
    if (error instanceof ModuleDiscoveryError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected module discovery to fail.");
}

function issueCodes(error: ModuleDiscoveryError): ModuleDiscoveryIssueCode[] {
  return error.issues.map((issue) => issue.code);
}

describe("module discovery", () => {
  it("treats a missing or empty modules directory as zero installed modules", async () => {
    const parent = await createModulesDirectory();
    const missing = path.join(parent, "missing");

    await expect(
      discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory: missing,
        platformVersion: "0.1.0",
      }),
    ).resolves.toEqual([]);
    await expect(
      discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory: parent,
        platformVersion: "0.1.0",
      }),
    ).resolves.toEqual([]);
  });

  it("discovers static manifests and orders dependencies deterministically", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "calendar", {
      manifest: {
        ...manifestFor("calendar"),
        dependencies: {
          modules: { required: { people: "^0.1.0" } },
          capabilities: { required: { "people.records": "^2.0.0" } },
        },
        storage: { buckets: [{ id: "assets" }, { id: "exports" }] },
      },
      serverSource: 'throw new Error("discovery must never execute server code");',
    });
    await createModule(modulesDirectory, "people", {
      manifest: {
        ...manifestFor("people"),
        capabilities: [{ id: "people.records", version: "2.1.0" }],
      },
    });

    const modules = await discoverModules({
      moduleSdkVersion: "0.1.0",
      modulesDirectory,
      platformVersion: "0.1.0",
    });

    expect(modules.map((module) => module.manifest.id)).toEqual(["people", "calendar"]);
    expect(modules[1]?.manifest.storage.buckets.map((bucket) => bucket.id)).toEqual([
      "assets",
      "exports",
    ]);
    expect(Object.isFrozen(modules[1]?.manifest)).toBe(true);
    const mutableBuckets = modules[1]?.manifest.storage.buckets as unknown as Array<{ id: string }>;
    expect(() => mutableBuckets.push({ id: "tampered" })).toThrow(TypeError);

    expect(modules[1]?.manifest.permissions).toEqual([
      { id: "calendar.records.read", baseline: "restricted", description: "Read records." },
    ]);
    expect(Object.isFrozen(modules[1]?.manifest.permissions)).toBe(true);
    expect(Object.isFrozen(modules[1]?.manifest.permissions[0])).toBe(true);
    const mutablePermissions = modules[1]?.manifest.permissions as unknown as Array<{
      id: string;
    }>;
    expect(() => mutablePermissions.push({ id: "tampered" })).toThrow(TypeError);
  });

  it("aggregates malformed packages and manifests without partial discovery", async () => {
    const modulesDirectory = await createModulesDirectory();
    await mkdir(path.join(modulesDirectory, "missing"));
    await createModule(modulesDirectory, "invalid", {
      manifest: { ...manifestFor("invalid"), renderers: ["not-allowed"] },
      packageJson: {
        name: "@test/module-invalid",
        version: "not-semver",
        type: "commonjs",
      },
    });

    const error = await discoveryError(modulesDirectory);

    expect(issueCodes(error)).toEqual(
      expect.arrayContaining([
        "MODULE_MANIFEST_INVALID",
        "MODULE_MANIFEST_MISSING",
        "MODULE_PACKAGE_INVALID",
        "MODULE_PACKAGE_MISSING",
      ]),
    );
  });

  it("aggregates malformed JSON without exposing machine-specific paths", async () => {
    const modulesDirectory = await createModulesDirectory();
    const moduleDirectory = path.join(modulesDirectory, "broken-json");
    await mkdir(moduleDirectory);
    await Promise.all([
      writeFile(path.join(moduleDirectory, "package.json"), "{"),
      writeFile(path.join(moduleDirectory, "ekklesia.module.json"), "["),
    ]);

    const error = await discoveryError(modulesDirectory);
    expect(issueCodes(error)).toEqual(
      expect.arrayContaining(["MODULE_MANIFEST_INVALID", "MODULE_PACKAGE_INVALID"]),
    );
    expect(error.issues.every((issue) => !issue.message.includes(modulesDirectory))).toBe(true);
  });

  it("requires package and manifest versions to match", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "mismatch", {
      packageJson: {
        name: "@test/module-mismatch",
        version: "0.2.0",
        type: "module",
        ekklesia: { layer: "module" },
      },
    });

    const error = await discoveryError(modulesDirectory);
    expect(issueCodes(error)).toContain("MODULE_VERSION_MISMATCH");
  });

  it("rejects duplicate module IDs and package names", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "one", {
      manifest: {
        ...manifestFor("one"),
        id: "shared",
        capabilities: [{ id: "shared.records", version: "1.0.0" }],
        permissions: [
          { id: "shared.records.read", baseline: "restricted", description: "Read records." },
        ],
      },
      packageJson: {
        name: "@test/duplicate",
        version: "0.1.0",
        type: "module",
        ekklesia: { layer: "module" },
      },
    });
    await createModule(modulesDirectory, "two", {
      manifest: {
        ...manifestFor("two"),
        id: "shared",
        capabilities: [{ id: "shared.records", version: "1.0.0" }],
        permissions: [
          { id: "shared.records.read", baseline: "restricted", description: "Read records." },
        ],
      },
      packageJson: {
        name: "@test/duplicate",
        version: "0.1.0",
        type: "module",
        ekklesia: { layer: "module" },
      },
    });

    const error = await discoveryError(modulesDirectory);

    expect(issueCodes(error)).toEqual(
      expect.arrayContaining(["MODULE_ID_DUPLICATE", "MODULE_PACKAGE_NAME_DUPLICATE"]),
    );
  });

  it("rejects a module whose id is one of the platform's reserved top-level names (ADR 0057)", async () => {
    // Every module with a Dashboard UI is addressed at `/<module-id>`, so an id equal to a
    // platform-owned top-level namespace would collide with the API, the display host, a host
    // script, or a Dashboard page.
    expect(RESERVED_TOP_LEVEL_NAMES).toEqual(["account", "api", "assets", "display", "settings"]);
    // A module's settings live at `/settings/<module-id>` (ADR 0061), beside the platform's own
    // Settings sections, so their names are reserved too. `accounts` and `access` from task 19a
    // (ADR 0097 §1), before their pages ship; `email` with its page (ADR 0107 §1); `devices` with
    // its page, beside `displays`, whose address opens it (ADR 0138 §1).
    expect(RESERVED_SETTINGS_NAMES).toEqual([
      "access",
      "accounts",
      "branding",
      "devices",
      "discover",
      "displays",
      "email",
      "general",
      "navigation",
      "system",
    ]);
    expect(RESERVED_MODULE_IDS).toEqual([
      "access",
      "account",
      "accounts",
      "api",
      "assets",
      "branding",
      "devices",
      "discover",
      "display",
      "displays",
      "email",
      "general",
      "navigation",
      "settings",
      "setup",
      "system",
    ]);
    for (const list of [
      RESERVED_MODULE_IDS,
      RESERVED_TOP_LEVEL_NAMES,
      RESERVED_SETTINGS_NAMES,
      RESERVED_DISPLAY_HOST_NAMES,
    ]) {
      expect(Object.isFrozen(list)).toBe(true);
    }

    for (const id of RESERVED_MODULE_IDS) {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, id);

      const error = await discoveryError(modulesDirectory);

      expect(error.issues, id).toEqual([
        expect.objectContaining({
          code: "MODULE_ID_RESERVED",
          moduleDirectory: id,
          moduleId: id,
          path: "id",
        }),
      ]);
    }
  });

  it("refuses two modules whose tables' names could not be told apart (ADR 0153)", async () => {
    const modulesDirectory = await createModulesDirectory();
    for (const id of ["songs", "songs-import", "songster"]) {
      await createModule(modulesDirectory, id);
    }

    const error = await discoveryError(modulesDirectory);

    expect(error.issues).toEqual([
      {
        code: "MODULE_ID_OVERLAP",
        message:
          "Module ID songs-import begins with songs, which is installed too, so their tables' names could not be told apart. Install only one of them.",
        moduleDirectory: "songs-import",
        moduleId: "songs-import",
        path: "id",
      },
    ]);
  });

  it("refuses an id whose table prefix overlaps Core's database namespace", async () => {
    // `ekklesia` has the prefix `ekklesia_`, which contains every Core table; the others sit inside
    // `ekklesia_core_` itself (#213).
    for (const id of ["ekklesia", "ekklesia-core", "ekklesia-core-audit"]) {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, id);

      const error = await discoveryError(modulesDirectory);

      expect(error.issues, id).toEqual([
        expect.objectContaining({
          code: "MODULE_ID_RESERVED",
          message: expect.stringContaining("database namespace"),
          moduleDirectory: id,
          moduleId: id,
          path: "id",
        }),
      ]);
      expect(claimsCoreDatabaseNamespace(id)).toBe(true);
      // These are not URL names, so the platform's routing list is unchanged.
      expect(isReservedModuleId(id)).toBe(false);
    }

    // Sharing the first letters is not an overlap.
    const modulesDirectory = await createModulesDirectory();
    for (const id of ["ekklesia-calendar", "ekklesia-cores", "ekklesiacore", "core", "signage"]) {
      expect(claimsCoreDatabaseNamespace(id), id).toBe(false);
      await createModule(modulesDirectory, id);
    }
    const modules = await discoverModules({
      moduleSdkVersion: "0.1.0",
      modulesDirectory,
      platformVersion: "0.1.0",
    });
    expect(modules).toHaveLength(5);
  });

  it("accepts ids that merely resemble a reserved name", async () => {
    const modulesDirectory = await createModulesDirectory();
    // `modules` is an ordinary id again: module management is Settings → Discover.
    for (const id of [
      "navigation-tools",
      "settings-sync",
      "my-account",
      "display-board",
      "api-docs",
      "general-info",
      "modules",
      "discovery",
      "systems",
    ]) {
      await createModule(modulesDirectory, id);
    }

    const modules = await discoverModules({
      moduleSdkVersion: "0.1.0",
      modulesDirectory,
      platformVersion: "0.1.0",
    });

    expect(modules.map((module) => module.manifest.id).sort()).toEqual([
      "api-docs",
      "discovery",
      "display-board",
      "general-info",
      "modules",
      "my-account",
      "navigation-tools",
      "settings-sync",
      "systems",
    ]);
    expect(isReservedModuleId("settings")).toBe(true);
    expect(isReservedModuleId("settings-sync")).toBe(false);
    expect(isReservedModuleId("navigation")).toBe(true);
    expect(isReservedModuleId("navigation-tools")).toBe(false);
  });

  it("enforces platform and Module SDK compatibility", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "future", {
      manifest: {
        ...manifestFor("future"),
        compatibility: { platform: ">=1.0.0", moduleSdk: ">=2.0.0" },
      },
    });

    const error = await discoveryError(modulesDirectory);

    expect(issueCodes(error)).toEqual(
      expect.arrayContaining(["MODULE_PLATFORM_INCOMPATIBLE", "MODULE_SDK_INCOMPATIBLE"]),
    );
  });

  it("allows missing optional dependencies but rejects missing required dependencies", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "optional-consumer", {
      manifest: {
        ...manifestFor("optional-consumer"),
        dependencies: { modules: { optional: { absent: "^1.0.0" } } },
      },
    });

    await expect(
      discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      }),
    ).resolves.toHaveLength(1);

    await createModule(modulesDirectory, "required-consumer", {
      manifest: {
        ...manifestFor("required-consumer"),
        dependencies: { modules: { required: { absent: "^1.0.0" } } },
      },
    });
    const error = await discoveryError(modulesDirectory);
    expect(issueCodes(error)).toContain("MODULE_DEPENDENCY_MISSING");
  });

  it("rejects required installed dependencies with incompatible versions", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "people");
    await createModule(modulesDirectory, "calendar", {
      manifest: {
        ...manifestFor("calendar"),
        dependencies: { modules: { required: { people: "^2.0.0" } } },
      },
    });

    const error = await discoveryError(modulesDirectory);
    expect(issueCodes(error)).toEqual(["MODULE_DEPENDENCY_INCOMPATIBLE"]);
  });

  describe("what a module uses only if it is there, in a version it doesn't fit (ADR 0176 §5)", () => {
    const discover = (modulesDirectory: string) =>
      discoverModules({ moduleSdkVersion: "0.1.0", modulesDirectory, platformVersion: "0.1.0" });

    it("is off, with everything the other one provides, and refuses nothing", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "people");
      await createModule(modulesDirectory, "calendar", {
        manifest: {
          ...manifestFor("calendar"),
          dependencies: {
            capabilities: { optional: { "people.records": "^1.0.0" } },
            modules: { optional: { people: "^2.0.0" } },
          },
        },
      });
      const [first, second] = await discover(modulesDirectory);
      // Nothing orders them, so their ids do.
      expect([first?.manifest.id, second?.manifest.id]).toEqual(["calendar", "people"]);
      expect(first?.linksOff).toEqual([
        { id: "people", kind: "module", range: "^2.0.0", version: "0.1.0" },
        { id: "people.records", kind: "capability", range: "^1.0.0", version: "1.0.0" },
      ]);
      expect(second).not.toHaveProperty("linksOff");
    });

    it("is off alone when it is one capability", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "people");
      await createModule(modulesDirectory, "calendar", {
        manifest: {
          ...manifestFor("calendar"),
          dependencies: {
            capabilities: { optional: { "people.records": "^3.0.0" } },
            modules: { optional: { people: "^0.1.0" } },
          },
        },
      });
      const found = await discover(modulesDirectory);
      expect(found.map(({ manifest }) => manifest.id)).toEqual(["people", "calendar"]);
      expect(found[1]?.linksOff).toEqual([
        { id: "people.records", kind: "capability", range: "^3.0.0", version: "1.0.0" },
      ]);
    });

    it("closes no circle", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "one", {
        manifest: {
          ...manifestFor("one"),
          dependencies: { modules: { optional: { two: "^9.0.0" } } },
        },
      });
      await createModule(modulesDirectory, "two", {
        manifest: {
          ...manifestFor("two"),
          dependencies: { modules: { required: { one: "^0.1.0" } } },
        },
      });
      expect((await discover(modulesDirectory)).map(({ manifest }) => manifest.id)).toEqual([
        "one",
        "two",
      ]);
    });
  });

  it("allows absent optional capabilities but rejects missing required capabilities", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "optional-consumer", {
      manifest: {
        ...manifestFor("optional-consumer"),
        dependencies: { capabilities: { optional: { "people.records": "^1.0.0" } } },
      },
    });
    await expect(
      discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      }),
    ).resolves.toHaveLength(1);

    await createModule(modulesDirectory, "consumer", {
      manifest: {
        ...manifestFor("consumer"),
        dependencies: { capabilities: { required: { "people.records": "^1.0.0" } } },
      },
    });
    const error = await discoveryError(modulesDirectory);
    expect(issueCodes(error)).toContain("MODULE_CAPABILITY_MISSING");
  });

  it("rejects incompatible installed required capabilities", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "people");
    await createModule(modulesDirectory, "required-consumer", {
      manifest: {
        ...manifestFor("required-consumer"),
        dependencies: { capabilities: { required: { "people.records": "^2.0.0" } } },
      },
    });

    const error = await discoveryError(modulesDirectory);
    expect(error.issues).toEqual([
      expect.objectContaining({
        code: "MODULE_CAPABILITY_INCOMPATIBLE",
        message: "Capability people.records 1.0.0 does not satisfy ^2.0.0.",
        path: "dependencies.capabilities.required.people.records",
      }),
    ]);
  });

  it("detects dependency cycles", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "one", {
      manifest: {
        ...manifestFor("one"),
        dependencies: { modules: { required: { two: "^0.1.0" } } },
      },
    });
    await createModule(modulesDirectory, "two", {
      manifest: {
        ...manifestFor("two"),
        dependencies: { modules: { required: { one: "^0.1.0" } } },
      },
    });
    await createModule(modulesDirectory, "three", {
      manifest: {
        ...manifestFor("three"),
        dependencies: { modules: { required: { two: "^0.1.0" } } },
      },
    });

    const error = await discoveryError(modulesDirectory);
    expect(issueCodes(error)).toContain("MODULE_DEPENDENCY_CYCLE");
    expect(error.issues.find((issue) => issue.code === "MODULE_DEPENDENCY_CYCLE")?.message).toBe(
      "Module dependency cycle contains: one, two.",
    );
  });

  it("rejects missing entrypoint targets and invalid caller versions", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "missing-server", {
      manifest: {
        ...manifestFor("missing-server"),
        entrypoints: {
          server: "./dist/server/missing.js",
          schema: "./dist/schema/missing.js",
        },
      },
    });

    let error = await discoveryError(modulesDirectory);
    expect(error.issues.filter((issue) => issue.code === "MODULE_ENTRYPOINT_MISSING")).toHaveLength(
      2,
    );

    error = await discoveryError(modulesDirectory, { platformVersion: "invalid" });
    expect(issueCodes(error)).toContain("DISCOVERY_CONFIGURATION_INVALID");
  });

  it("rejects source TypeScript server entrypoints", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "source-server", {
      manifest: {
        ...manifestFor("source-server"),
        entrypoints: { server: "./src/server/index.ts" },
      },
    });

    const error = await discoveryError(modulesDirectory);
    expect(error.issues).toContainEqual(
      expect.objectContaining({
        code: "MODULE_ENTRYPOINT_INVALID",
        message: "server must reference compiled ESM JavaScript with a .js or .mjs extension.",
        path: "entrypoints.server",
      }),
    );
  });

  it.each([
    "./src/schema/index.ts",
    "./dist/schema/index.cjs",
  ])("rejects non-ESM schema entrypoint %s", async (schemaEntrypoint) => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "schema-source", {
      manifest: {
        ...manifestFor("schema-source"),
        entrypoints: {
          server: "./dist/server/index.js",
          schema: schemaEntrypoint,
        },
      },
    });

    const error = await discoveryError(modulesDirectory);
    expect(error.issues).toContainEqual(
      expect.objectContaining({
        code: "MODULE_ENTRYPOINT_INVALID",
        message: "schema must reference compiled ESM JavaScript with a .js or .mjs extension.",
        path: "entrypoints.schema",
      }),
    );
  });

  it("accepts an optional compiled ESM schema entrypoint", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "compiled-schema", {
      manifest: {
        ...manifestFor("compiled-schema"),
        database: { abi: 1 },
        entrypoints: {
          server: "./dist/server/index.js",
          schema: "./dist/schema/index.mjs",
        },
      },
    });
    const schemaDirectory = path.join(modulesDirectory, "compiled-schema", "dist/schema");
    await mkdir(schemaDirectory, { recursive: true });
    await writeFile(path.join(schemaDirectory, "index.mjs"), "export default {};\n");

    const modules = await discoverModules({
      moduleSdkVersion: "0.1.0",
      modulesDirectory,
      platformVersion: "0.1.0",
    });
    expect(modules[0]?.entrypoints.schema).toBe(path.join(schemaDirectory, "index.mjs"));
  });

  it("refuses a module that brings tables or migrations without declaring a database (ADR 0153 §7)", async () => {
    const modulesDirectory = await createModulesDirectory();
    for (const [id, entrypoint] of [
      ["with-schema", { schema: "./dist/schema/index.js" }],
      ["with-migrations", { migrations: "./drizzle" }],
      ["with-neither", {}],
    ] as const) {
      await createModule(modulesDirectory, id, {
        manifest: {
          ...manifestFor(id),
          entrypoints: { server: "./dist/server/index.js", ...entrypoint },
        },
      });
      const moduleDirectory = path.join(modulesDirectory, id);
      await mkdir(path.join(moduleDirectory, "drizzle"), { recursive: true });
      await mkdir(path.join(moduleDirectory, "dist/schema"), { recursive: true });
      await writeFile(path.join(moduleDirectory, "dist/schema/index.js"), "export default {};\n");
    }

    await expect(
      discoverModules({ moduleSdkVersion: "0.1.0", modulesDirectory, platformVersion: "0.1.0" }),
    ).rejects.toMatchObject({
      issues: ["with-migrations", "with-schema"].map((moduleId) => ({
        code: "MODULE_DATABASE_UNDECLARED",
        message: `Module ${moduleId} has database tables but does not declare "database": { "abi": 1 }. Update it to a version that does.`,
        moduleId,
        path: "database",
      })),
    });
  });

  it("requires executable entrypoints to be files and migrations to be a directory", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "wrong-entrypoint-kind", {
      manifest: {
        ...manifestFor("wrong-entrypoint-kind"),
        entrypoints: {
          server: "./dist/server.js",
          schema: "./dist/schema.js",
          migrations: "./dist/server/index.js",
        },
      },
    });
    await Promise.all([
      mkdir(path.join(modulesDirectory, "wrong-entrypoint-kind", "dist/server.js")),
      mkdir(path.join(modulesDirectory, "wrong-entrypoint-kind", "dist/schema.js")),
    ]);

    const error = await discoveryError(modulesDirectory);
    expect(error.issues.filter((issue) => issue.code === "MODULE_ENTRYPOINT_INVALID")).toHaveLength(
      3,
    );
  });

  it("rejects schema entrypoint links that escape the module directory", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "linked-schema", {
      manifest: {
        ...manifestFor("linked-schema"),
        entrypoints: {
          server: "./dist/server/index.js",
          schema: "./dist/schema/index.js",
        },
      },
    });
    const schemaDirectory = path.join(modulesDirectory, "linked-schema", "dist/schema");
    const externalSchema = path.join(modulesDirectory, "external-schema.js");
    await mkdir(schemaDirectory, { recursive: true });
    await writeFile(externalSchema, "export default {};\n");
    await symlink("../../../external-schema.js", path.join(schemaDirectory, "index.js"));

    const error = await discoveryError(modulesDirectory);
    expect(error.issues).toContainEqual(
      expect.objectContaining({
        code: "MODULE_ENTRYPOINT_INVALID",
        path: "entrypoints.schema",
      }),
    );
  });

  it("rejects package metadata links that escape the module directory", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "linked");
    const externalManifest = path.join(modulesDirectory, "external-manifest.json");
    const linkedManifest = path.join(modulesDirectory, "linked", "ekklesia.module.json");
    await writeFile(externalManifest, JSON.stringify(manifestFor("linked")));
    await rm(linkedManifest);
    await symlink("../external-manifest.json", linkedManifest);

    const error = await discoveryError(modulesDirectory);
    expect(issueCodes(error)).toContain("MODULE_MANIFEST_INVALID");
  });

  it("rejects symbolic links masquerading as installed module directories", async () => {
    const modulesDirectory = await createModulesDirectory();
    const externalModules = await createModulesDirectory();
    await createModule(externalModules, "outside");
    await symlink(
      path.join(externalModules, "outside"),
      path.join(modulesDirectory, "linked-module"),
      "dir",
    );

    const error = await discoveryError(modulesDirectory);
    expect(issueCodes(error)).toContain("MODULE_DIRECTORY_INVALID");
  });

  it("produces stable diagnostics independent of the absolute modules path", async () => {
    const firstModulesDirectory = await createModulesDirectory();
    const secondModulesDirectory = await createModulesDirectory();
    await mkdir(path.join(firstModulesDirectory, "broken"));
    await mkdir(path.join(secondModulesDirectory, "broken"));

    const [firstError, secondError] = await Promise.all([
      discoveryError(firstModulesDirectory),
      discoveryError(secondModulesDirectory),
    ]);

    expect(firstError.issues).toEqual(secondError.issues);
  });

  describe("compiled jobs entrypoint", () => {
    function manifestWithJobs(id: string, jobs: string): Record<string, unknown> {
      const manifest = manifestFor(id);
      manifest.entrypoints = { server: "./dist/server/index.js", jobs };
      return manifest;
    }

    it.each([
      ["./dist/jobs/index.js", "index.js"],
      ["./dist/jobs/index.mjs", "index.mjs"],
    ])("accepts the compiled jobs artifact %s", async (jobs, filename) => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "jobs-compiled", {
        manifest: manifestWithJobs("jobs-compiled", jobs),
        extraFiles: { [`dist/jobs/${filename}`]: "export default {};\n" },
      });

      const [discovered] = await discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      });

      expect(discovered?.entrypoints.jobs).toBe(
        path.join(discovered?.directory ?? "", "dist/jobs", filename),
      );
    });

    it.each([
      "./src/jobs/index.ts",
      "./src/jobs/index.tsx",
      "./dist/jobs/index.cjs",
    ])("rejects the uncompiled jobs entrypoint %s", async (jobs) => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "jobs-source", {
        manifest: manifestWithJobs("jobs-source", jobs),
        extraFiles: { [jobs.slice(2)]: "export default {};\n" },
      });

      const error = await discoveryError(modulesDirectory);
      expect(error.issues).toContainEqual(
        expect.objectContaining({
          code: "MODULE_ENTRYPOINT_INVALID",
          message: "jobs must reference compiled ESM JavaScript with a .js or .mjs extension.",
          path: "entrypoints.jobs",
        }),
      );
    });

    it("rejects a declared jobs artifact that does not exist", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "jobs-missing", {
        manifest: manifestWithJobs("jobs-missing", "./dist/jobs/index.js"),
      });

      const error = await discoveryError(modulesDirectory);
      expect(issueCodes(error)).toContain("MODULE_ENTRYPOINT_MISSING");
    });

    it("rejects a jobs entrypoint that resolves to a directory", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "jobs-directory", {
        manifest: manifestWithJobs("jobs-directory", "./dist/jobs.js"),
        extraFiles: { "dist/jobs.js/placeholder.txt": "not a file entrypoint" },
      });

      const error = await discoveryError(modulesDirectory);
      expect(error.issues).toContainEqual(
        expect.objectContaining({
          code: "MODULE_ENTRYPOINT_INVALID",
          message: "jobs must resolve to a file.",
          path: "entrypoints.jobs",
        }),
      );
    });

    it("rejects a jobs entrypoint linked outside its own module package", async () => {
      const modulesDirectory = await createModulesDirectory();
      const externalDirectory = await createModulesDirectory();
      const externalArtifact = path.join(externalDirectory, "foreign-jobs.js");
      await writeFile(externalArtifact, "export default {};\n");
      await createModule(modulesDirectory, "jobs-linked", {
        manifest: manifestWithJobs("jobs-linked", "./dist/jobs/index.js"),
      });
      await mkdir(path.join(modulesDirectory, "jobs-linked/dist/jobs"), { recursive: true });
      await symlink(
        externalArtifact,
        path.join(modulesDirectory, "jobs-linked/dist/jobs/index.js"),
      );

      const error = await discoveryError(modulesDirectory);
      expect(issueCodes(error)).toContain("MODULE_ENTRYPOINT_INVALID");
    });

    it("never imports a jobs artifact merely to discover it", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "jobs-inert", {
        manifest: manifestWithJobs("jobs-inert", "./dist/jobs/index.js"),
        // Discovery is inert. If it ever imported a jobs entrypoint this would reject rather than
        // discover successfully — `jobs` still has no runtime consumer.
        extraFiles: {
          "dist/jobs/index.js": "throw new Error('a jobs entrypoint must never be evaluated');",
        },
      });

      const discovered = await discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      });

      expect(discovered).toHaveLength(1);
      expect(discovered[0]?.entrypoints.jobs).toContain("dist/jobs/index.js");
    });
  });

  describe("module-owned UI entrypoint (ADR 0021)", () => {
    function manifestWithUi(id: string, ui: string): Record<string, unknown> {
      const manifest = manifestFor(id);
      manifest.entrypoints = { server: "./dist/server/index.js", ui };
      return manifest;
    }

    it("resolves a declared compiled UI entrypoint to a canonical path inside the package", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "announcements", {
        manifest: manifestWithUi("announcements", "./dist/ui/index.js"),
        extraFiles: { "dist/ui/index.js": "export default {};" },
      });

      const [discovered] = await discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      });

      expect(discovered?.entrypoints.ui).toBe(
        path.join(discovered?.directory ?? "", "dist/ui/index.js"),
      );
      expect(discovered?.entrypoints.server).toBeDefined();
    });

    it("omits the resolved UI entrypoint entirely for a backend-only module", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "roster");

      const [discovered] = await discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      });

      expect(discovered?.entrypoints.ui).toBeUndefined();
      expect(discovered?.entrypoints.display).toBeUndefined();
      expect(Object.hasOwn(discovered?.entrypoints ?? {}, "ui")).toBe(false);
      expect(Object.hasOwn(discovered?.entrypoints ?? {}, "display")).toBe(false);
    });

    it("rejects a source TypeScript UI entrypoint where compiled output is required", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "signage", {
        manifest: manifestWithUi("signage", "./src/ui/index.ts"),
        extraFiles: { "src/ui/index.ts": "export default {};" },
      });

      const error = await discoveryError(modulesDirectory);
      expect(issueCodes(error)).toContain("MODULE_ENTRYPOINT_INVALID");
      expect(error.issues.map((issue) => issue.path)).toContain("entrypoints.ui");
    });

    it("rejects a missing UI artifact rather than silently ignoring the declaration", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "video", {
        manifest: manifestWithUi("video", "./dist/ui/index.js"),
      });

      const error = await discoveryError(modulesDirectory);
      expect(issueCodes(error)).toContain("MODULE_ENTRYPOINT_MISSING");
    });

    it("rejects a UI entrypoint that resolves to a directory instead of a file", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "livestream", {
        manifest: manifestWithUi("livestream", "./dist/ui.js"),
        extraFiles: { "dist/ui.js/placeholder.txt": "not a file entrypoint" },
      });

      const error = await discoveryError(modulesDirectory);
      expect(issueCodes(error)).toContain("MODULE_ENTRYPOINT_INVALID");
    });

    it("rejects a UI entrypoint linked outside its own module package", async () => {
      const modulesDirectory = await createModulesDirectory();
      const externalDirectory = await createModulesDirectory();
      const externalArtifact = path.join(externalDirectory, "foreign-ui.js");
      await writeFile(externalArtifact, "export default {};");
      await createModule(modulesDirectory, "calendar", {
        manifest: manifestWithUi("calendar", "./dist/ui/index.js"),
      });
      await mkdir(path.join(modulesDirectory, "calendar/dist/ui"), { recursive: true });
      await symlink(externalArtifact, path.join(modulesDirectory, "calendar/dist/ui/index.js"));

      const error = await discoveryError(modulesDirectory);
      expect(issueCodes(error)).toContain("MODULE_ENTRYPOINT_INVALID");
    });

    it("never imports a UI artifact merely to discover it", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "announcements", {
        manifest: manifestWithUi("announcements", "./dist/ui/index.js"),
        // Discovery is inert: a throwing artifact must not be evaluated. If discovery ever
        // imported a UI entrypoint, this would surface as a rejected promise rather than a
        // successfully discovered module.
        extraFiles: {
          "dist/ui/index.js": "throw new Error('a UI entrypoint must never be evaluated');",
        },
      });

      const discovered = await discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      });

      expect(discovered).toHaveLength(1);
      expect(discovered[0]?.entrypoints.ui).toContain("dist/ui/index.js");
    });
  });

  describe("module-owned display UI entrypoint", () => {
    function manifestWithDisplay(
      id: string,
      artifact: string,
      ui?: string,
    ): Record<string, unknown> {
      const manifest = manifestFor(id);
      manifest.entrypoints = {
        server: "./dist/server/index.js",
        ...(ui === undefined ? {} : { ui }),
        display: { artifact, permission: `${id}.records.read` },
      };
      return manifest;
    }

    it("resolves a display-only artifact and preserves its module-owned permission", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "announcements", {
        manifest: manifestWithDisplay("announcements", "./dist/display/index.mjs"),
        extraFiles: {
          "dist/display/index.mjs": "throw new Error('discovery must stay inert');",
        },
      });

      const [discovered] = await discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      });

      expect(discovered?.entrypoints.ui).toBeUndefined();
      expect(discovered?.entrypoints.display).toEqual({
        artifactPath: path.join(discovered?.directory ?? "", "dist/display/index.mjs"),
        permission: "announcements.records.read",
      });
      expect(Object.isFrozen(discovered?.entrypoints.display)).toBe(true);
    });

    it("resolves independent primary and display artifacts without executing either", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "signage", {
        manifest: manifestWithDisplay("signage", "./dist/display/index.js", "./dist/ui/index.js"),
        extraFiles: {
          "dist/display/index.js": "throw new Error('display must stay inert');",
          "dist/ui/index.js": "throw new Error('primary UI must stay inert');",
        },
      });

      const [discovered] = await discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      });

      expect(discovered?.entrypoints.ui).toContain("dist/ui/index.js");
      expect(discovered?.entrypoints.display?.artifactPath).toContain("dist/display/index.js");
    });

    it("rejects source TypeScript and reports the nested display artifact path", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "signage", {
        manifest: manifestWithDisplay("signage", "./src/display/index.tsx"),
        extraFiles: { "src/display/index.tsx": "export default {};" },
      });

      const error = await discoveryError(modulesDirectory);

      expect(issueCodes(error)).toContain("MODULE_ENTRYPOINT_INVALID");
      expect(error.issues).toContainEqual(
        expect.objectContaining({ path: "entrypoints.display.artifact" }),
      );
    });

    it("rejects a declared display whose compiled artifact is missing", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "signage", {
        manifest: manifestWithDisplay("signage", "./dist/display/index.js"),
      });

      const error = await discoveryError(modulesDirectory);

      expect(issueCodes(error)).toContain("MODULE_ENTRYPOINT_MISSING");
      expect(error.issues).toContainEqual(
        expect.objectContaining({ path: "entrypoints.display.artifact" }),
      );
    });

    it("rejects distinct configured UI paths that resolve through links to one artifact", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "signage", {
        manifest: manifestWithDisplay("signage", "./dist/display/index.js", "./dist/ui/index.js"),
        extraFiles: { "dist/shared.js": "export default {};" },
      });
      const moduleDirectory = path.join(modulesDirectory, "signage");
      await Promise.all([
        mkdir(path.join(moduleDirectory, "dist/ui"), { recursive: true }),
        mkdir(path.join(moduleDirectory, "dist/display"), { recursive: true }),
      ]);
      await Promise.all([
        symlink("../shared.js", path.join(moduleDirectory, "dist/ui/index.js")),
        symlink("../shared.js", path.join(moduleDirectory, "dist/display/index.js")),
      ]);

      const error = await discoveryError(modulesDirectory);

      expect(error.issues).toContainEqual(
        expect.objectContaining({
          code: "MODULE_ENTRYPOINT_INVALID",
          path: "entrypoints.display.artifact",
        }),
      );
    });

    it("rejects a display artifact that resolves through a link to the server artifact", async () => {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "signage", {
        manifest: manifestWithDisplay("signage", "./dist/display/index.js"),
      });
      const moduleDirectory = path.join(modulesDirectory, "signage");
      await mkdir(path.join(moduleDirectory, "dist/display"), { recursive: true });
      await symlink("../server/index.js", path.join(moduleDirectory, "dist/display/index.js"));

      const error = await discoveryError(modulesDirectory);

      expect(error.issues).toContainEqual(
        expect.objectContaining({
          code: "MODULE_ENTRYPOINT_INVALID",
          path: "entrypoints.display.artifact",
        }),
      );
    });
  });
});

/**
 * A contribution artifact is resolved through the identical loop as every other compiled entrypoint
 * (ADR 0041), so it inherits every protection `entrypoints.ui` already had rather than receiving a
 * second, weaker implementation of them.
 */
describe("browser contribution artifact resolution", () => {
  function contributingManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      ...manifestFor("announcements"),
      contributions: [
        {
          id: "announcements.signage-slide",
          version: "1.0.0",
          capability: "signage.slide-renderer",
          capabilityRange: "^1.0.0",
          artifact: "./dist/contributions/signage-slide/index.js",
          ...overrides,
        },
      ],
    };
  }

  it("resolves a declared contribution to a canonical path inside the package", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "announcements", {
      extraFiles: { "dist/contributions/signage-slide/index.js": "export default {};" },
      manifest: contributingManifest(),
    });

    const modules = await discoverModules({
      moduleSdkVersion: "0.1.0",
      modulesDirectory,
      platformVersion: "0.1.0",
    });

    const contribution = modules[0]?.contributions[0];
    expect(contribution).toMatchObject({
      capability: "signage.slide-renderer",
      capabilityRange: "^1.0.0",
      id: "announcements.signage-slide",
      version: "1.0.0",
    });
    expect(contribution?.artifactPath.endsWith("dist/contributions/signage-slide/index.js")).toBe(
      true,
    );
    expect(path.isAbsolute(contribution?.artifactPath ?? "")).toBe(true);
  });

  it("reports an empty contribution list for a module that contributes nothing", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "calendar");

    const modules = await discoverModules({
      moduleSdkVersion: "0.1.0",
      modulesDirectory,
      platformVersion: "0.1.0",
    });

    expect(modules[0]?.contributions).toEqual([]);
  });

  it("rejects a missing contribution artifact", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "announcements", { manifest: contributingManifest() });

    await expect(
      discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      }),
    ).rejects.toMatchObject({
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "MODULE_ENTRYPOINT_MISSING" }),
      ]),
    });
  });

  it("rejects a contribution artifact that is not compiled JavaScript", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "announcements", {
      extraFiles: { "src/contributions/signage-slide/index.tsx": "export default {};" },
      manifest: contributingManifest({ artifact: "./src/contributions/signage-slide/index.tsx" }),
    });

    await expect(
      discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      }),
    ).rejects.toMatchObject({
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "MODULE_ENTRYPOINT_INVALID" }),
      ]),
    });
  });

  it("rejects a contribution artifact that escapes the package through a link", async () => {
    const modulesDirectory = await createModulesDirectory();
    const outside = await createModulesDirectory();
    await writeFile(path.join(outside, "elsewhere.js"), "export default {};");
    await createModule(modulesDirectory, "announcements", {
      manifest: contributingManifest(),
    });
    await mkdir(path.join(modulesDirectory, "announcements/dist/contributions/signage-slide"), {
      recursive: true,
    });
    await symlink(
      path.join(outside, "elsewhere.js"),
      path.join(modulesDirectory, "announcements/dist/contributions/signage-slide/index.js"),
    );

    await expect(
      discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      }),
    ).rejects.toMatchObject({
      issues: expect.arrayContaining([
        expect.objectContaining({
          code: "MODULE_ENTRYPOINT_INVALID",
          path: "contributions.0.artifact",
        }),
      ]),
    });
  });

  it("rejects two contributions that resolve through a link to the same file", async () => {
    const modulesDirectory = await createModulesDirectory();
    const manifest = {
      ...manifestFor("announcements"),
      contributions: [
        {
          id: "announcements.first",
          version: "1.0.0",
          capability: "signage.slide-renderer",
          capabilityRange: "^1.0.0",
          artifact: "./dist/contributions/first/index.js",
        },
        {
          id: "announcements.second",
          version: "1.0.0",
          capability: "signage.slide-renderer",
          capabilityRange: "^1.0.0",
          artifact: "./dist/contributions/second/index.js",
        },
      ],
    };
    await createModule(modulesDirectory, "announcements", {
      extraFiles: { "dist/contributions/first/index.js": "export default {};" },
      manifest,
    });
    await mkdir(path.join(modulesDirectory, "announcements/dist/contributions/second"), {
      recursive: true,
    });
    await symlink(
      path.join(modulesDirectory, "announcements/dist/contributions/first/index.js"),
      path.join(modulesDirectory, "announcements/dist/contributions/second/index.js"),
    );

    await expect(
      discoverModules({
        moduleSdkVersion: "0.1.0",
        modulesDirectory,
        platformVersion: "0.1.0",
      }),
    ).rejects.toMatchObject({
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "MODULE_ENTRYPOINT_INVALID", path: "contributions" }),
      ]),
    });
  });
});

describe("manifest v8 and v9 side by side (ADR 0063)", () => {
  const releasedSignageManifest = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "packages",
    "contracts",
    "tests",
    "fixtures",
    "released-v8-signage-0.1.5.module.json",
  );

  it("discovers the released Signage 0.1.5 module exactly as published, with no navigation", async () => {
    const modulesDirectory = await createModulesDirectory();
    const manifest = JSON.parse(await readFile(releasedSignageManifest, "utf8")) as Record<
      string,
      unknown
    >;
    await createModule(modulesDirectory, "signage", {
      extraFiles: {
        "dist/display/index.js": "export default {};\n",
        "dist/schema/index.js": "export {};\n",
        "dist/ui/index.js": "export default {};\n",
        "drizzle/meta/_journal.json": JSON.stringify({
          dialect: "postgresql",
          entries: [],
          version: "7",
        }),
      },
      manifest,
      packageJson: {
        ekklesia: { layer: "module" },
        name: "@zayin/signage",
        type: "module",
        version: manifest.version,
      },
      serverSource: 'export default { id: "signage", version: "0.1.5" };',
    });

    const [signage] = await discoverModules({
      moduleSdkVersion: "0.2.5",
      modulesDirectory,
      platformVersion: "0.2.5",
    });

    expect(signage?.manifest.manifestVersion).toBe(8);
    expect(signage?.entrypoints.ui).toBeDefined();
    expect(moduleManifestNavigation(signage?.manifest ?? { manifestVersion: 8 })).toEqual({
      pages: [],
    });
    // Its settings, which Settings → Modules lists (ADR 0061), are read exactly as before.
    expect(signage?.manifest.configuration.map((declaration) => declaration.key)).toEqual(
      (manifest.configuration as { key: string }[]).map((declaration) => declaration.key),
    );
  });

  it("discovers the released Signage 0.2.0 module (manifest v9) exactly as published", async () => {
    const modulesDirectory = await createModulesDirectory();
    const manifest = JSON.parse(
      await readFile(
        releasedSignageManifest.replace("v8-signage-0.1.5", "v9-signage-0.2.0"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    await createModule(modulesDirectory, "signage", {
      extraFiles: {
        "dist/display/index.js": "export default {};\n",
        "dist/schema/index.js": "export {};\n",
        "dist/ui/index.js": "export default {};\n",
        "drizzle/meta/_journal.json": JSON.stringify({
          dialect: "postgresql",
          entries: [],
          version: "7",
        }),
      },
      manifest,
      packageJson: {
        ekklesia: { layer: "module" },
        name: "@zayin/signage",
        type: "module",
        version: manifest.version,
      },
      serverSource: 'export default { id: "signage", version: "0.2.0" };',
    });

    const [signage] = await discoverModules({
      environment: "development",
      moduleSdkVersion: "0.2.9",
      modulesDirectory,
      platformVersion: "0.2.9",
    });

    expect(signage?.manifest.manifestVersion).toBe(9);
    // Every field the released document declares reads back unchanged, and its six permissions keep
    // exactly today's three fields: a manifest 9 module gains no classification by being loaded.
    expect(signage?.manifest).toMatchObject(manifest);
    expect(signage?.manifest.permissions).toHaveLength(6);
    for (const permission of signage?.manifest.permissions ?? []) {
      expect(Object.keys(permission).sort()).toEqual(["baseline", "description", "id"]);
    }
    expect(signage?.entrypoints.display?.permission).toBe("signage.display.view");
  });
  it("discovers a manifest v9 module with its declared icon and pages", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "media", {
      extraFiles: { "dist/ui/index.js": "export default {};\n" },
      manifest: {
        ...manifestFor("media"),
        entrypoints: { server: "./dist/server/index.js", ui: "./dist/ui/index.js" },
        manifestVersion: 9,
        navigation: {
          icon: "images",
          landingIcon: "images",
          landingLabel: "Gallery",
          pages: [
            { icon: "film", id: "sermons", label: "Sermons", path: "sermons" },
            { id: "library", label: "Library", path: "library" },
          ],
        },
      },
    });

    const [media] = await discoverModules({
      moduleSdkVersion: "0.1.0",
      modulesDirectory,
      platformVersion: "0.1.0",
    });

    expect(media?.manifest.manifestVersion).toBe(9);
    const navigation = moduleManifestNavigation(media?.manifest ?? { manifestVersion: 9 });
    expect(navigation.icon).toBe("images");
    expect(navigation.landingLabel).toBe("Gallery");
    expect(navigation.landingIcon).toBe("images");
    expect(navigation.pages.map((page) => page.icon)).toEqual(["film", undefined]);
    expect(navigation.pages.map((page) => page.path)).toEqual(["sermons", "library"]);
    // Deeply frozen like the rest of a discovered manifest.
    expect(Object.isFrozen(navigation.pages)).toBe(true);
  });

  it("refuses a manifest v9 module whose landing or page icon is not in the curated set", async () => {
    for (const navigation of [
      { landingIcon: "<svg onload=1>", pages: [] },
      { pages: [{ icon: "https://cdn.example.test/i.svg", id: "a", label: "A", path: "a" }] },
    ]) {
      const modulesDirectory = await createModulesDirectory();
      await createModule(modulesDirectory, "media", {
        extraFiles: { "dist/ui/index.js": "export default {};\n" },
        manifest: {
          ...manifestFor("media"),
          entrypoints: { server: "./dist/server/index.js", ui: "./dist/ui/index.js" },
          manifestVersion: 9,
          navigation,
        },
      });
      expect(issueCodes(await discoveryError(modulesDirectory))).toEqual([
        "MODULE_MANIFEST_INVALID",
      ]);
    }
  });

  it("refuses a manifest v9 module whose landing-page label is unsafe", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "media", {
      extraFiles: { "dist/ui/index.js": "export default {};\n" },
      manifest: {
        ...manifestFor("media"),
        entrypoints: { server: "./dist/server/index.js", ui: "./dist/ui/index.js" },
        manifestVersion: 9,
        navigation: { landingLabel: "Home\u0007", pages: [] },
      },
    });

    expect(issueCodes(await discoveryError(modulesDirectory))).toEqual(["MODULE_MANIFEST_INVALID"]);
  });

  it("refuses a manifest v9 module whose navigation escapes its own namespace", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "media", {
      extraFiles: { "dist/ui/index.js": "export default {};\n" },
      manifest: {
        ...manifestFor("media"),
        entrypoints: { server: "./dist/server/index.js", ui: "./dist/ui/index.js" },
        manifestVersion: 9,
        navigation: { pages: [{ id: "out", label: "Out", path: "../settings" }] },
      },
    });

    expect(issueCodes(await discoveryError(modulesDirectory))).toEqual(["MODULE_MANIFEST_INVALID"]);
  });
});

// Version 11 keeps every rule of version 10, so Core must treat both alike (ADR 0128 §2).
describe.each([
  { firstPlatform: "0.2.10", manifestVersion: 10 },
  { firstPlatform: "0.2.15", manifestVersion: 11 },
])("manifest v$manifestVersion (Stage 2 plan task 5)", ({ firstPlatform, manifestVersion }) => {
  // Each version is read from one platform on, and its range may not claim anything older.
  const platform = { moduleSdkVersion: firstPlatform, platformVersion: firstPlatform };
  /** What version 11 adds to a permission: its row, and its box in that row. */
  const placed = (access: "read" | "write") =>
    manifestVersion === 11 ? { access, label: "Records" } : {};
  function classifiedManifest(id: string): Record<string, unknown> {
    return {
      ...manifestFor(id),
      compatibility: {
        moduleSdk: `>=${firstPlatform} <0.3.0`,
        platform: `>=${firstPlatform} <0.3.0`,
      },
      ...(manifestVersion === 11
        ? {
            dataReadableBy: [],
            externalConnections: [{ id: "maps", name: "Maps", purpose: "Shows places." }],
          }
        : {}),
      account: {
        displayNames: true,
        postRegistrationSteps: [
          { description: "Claim your record.", id: `${id}.claim`, registrationIdentity: true },
        ],
      },
      audit: {
        actions: [
          {
            description: "Records were exported.",
            id: `${id}.records.export`,
            metadata: { count: { type: "count" } },
            protection: "internal",
          },
        ],
      },
      manifestVersion,
      permissions: [
        {
          ...placed("read"),
          baseline: "restricted",
          description: "Read records.",
          id: `${id}.records.read`,
          protection: "internal",
          scopes: [`${id}.team`],
        },
        {
          ...placed("write"),
          baseline: "restricted",
          description: "Edit records.",
          id: `${id}.records.edit`,
          implies: [`${id}.records.read`],
          protection: "internal",
          relationshipGrantable: true,
          scopes: [`${id}.team`],
        },
      ],
      roleTemplates: [
        {
          description: "Edits the records of one team.",
          id: `${id}.editor`,
          name: "Editor",
          permissions: [`${id}.records.edit`],
          scopeType: `${id}.team`,
        },
      ],
      scopeTypes: [{ description: "A team.", id: `${id}.team` }],
      storage: { buckets: [{ description: "Exports.", id: "exports", protection: "internal" }] },
    };
  }

  it("discovers the module and keeps every declaration it requests, deeply frozen", async () => {
    const modulesDirectory = await createModulesDirectory();
    await createModule(modulesDirectory, "people", { manifest: classifiedManifest("people") });

    const [people] = await discoverModules({
      ...platform,
      modulesDirectory,
    });

    const manifest = people?.manifest;
    if (manifest === undefined || !isClassifiedManifest(manifest)) {
      throw new Error("Expected a classified manifest.");
    }
    expect(manifest.manifestVersion).toBe(manifestVersion);
    if (manifest.manifestVersion === 11) {
      expect(manifest.permissions.map(({ access, label }) => [label, access])).toEqual([
        ["Records", "read"],
        ["Records", "write"],
      ]);
      expect(manifest.externalConnections.map((connection) => connection.id)).toEqual(["maps"]);
      expect(Object.isFrozen(manifest.externalConnections[0])).toBe(true);
    }
    expect(manifest.permissions.map((permission) => permission.protection)).toEqual([
      "internal",
      "internal",
    ]);
    expect(manifest.permissions[1]?.implies).toEqual(["people.records.read"]);
    expect(manifest.roleTemplates.map((template) => template.id)).toEqual(["people.editor"]);
    expect(manifest.scopeTypes.map((scopeType) => scopeType.id)).toEqual(["people.team"]);
    expect(manifest.storage.buckets[0]?.protection).toBe("internal");
    expect(manifest.account.displayNames).toBe(true);
    expect(manifest.account.postRegistrationSteps[0]?.registrationIdentity).toBe(true);
    expect(manifest.audit.actions.map((action) => action.id)).toEqual(["people.records.export"]);
    expect(Object.isFrozen(manifest.account.postRegistrationSteps[0])).toBe(true);
    expect(Object.isFrozen(manifest.roleTemplates[0]?.permissions)).toBe(true);
  });

  it.each([
    [
      "a permission",
      (manifest: Record<string, unknown>) => {
        const permissions = manifest.permissions as Record<string, unknown>[];
        (permissions[0] as Record<string, unknown>).protection = "sensitive";
        (permissions[1] as Record<string, unknown>).protection = "sensitive";
        // A template may never contain a protected permission (a manifest rule), so this case
        // declares none, leaving only the platform's refusal to test.
        manifest.roleTemplates = [];
      },
      ["permissions.0.protection", "permissions.1.protection"],
    ],
    [
      "a storage bucket",
      (manifest: Record<string, unknown>) => {
        const storage = manifest.storage as { buckets: Record<string, unknown>[] };
        (storage.buckets[0] as Record<string, unknown>).protection = "safeguarding";
      },
      ["storage.buckets.0.protection"],
    ],
    [
      "an audit action",
      (manifest: Record<string, unknown>) => {
        const audit = manifest.audit as { actions: Record<string, unknown>[] };
        (audit.actions[0] as Record<string, unknown>).protection = "sensitive";
      },
      ["audit.actions.0.protection"],
    ],
  ])("refuses a protected level on %s while the owner bypass exists, in every environment", async (_label, protect, paths) => {
    for (const environment of ["production", "development", undefined] as const) {
      const modulesDirectory = await createModulesDirectory();
      const manifest = classifiedManifest("people");
      protect(manifest);
      await createModule(modulesDirectory, "people", { manifest });

      let error: unknown;
      try {
        await discoverModules({
          ...(environment === undefined ? {} : { environment }),
          ...platform,
          modulesDirectory,
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ModuleDiscoveryError);
      const issues = (error as ModuleDiscoveryError).issues;
      expect(issues.map((issue) => issue.code)).toEqual(
        paths.map(() => "MODULE_PROTECTION_LEVEL_UNAVAILABLE"),
      );
      expect(issues.map((issue) => issue.path)).toEqual(paths);
      for (const issue of issues) {
        expect(issue.moduleId).toBe("people");
        expect(issue.message).toContain("while the platform owner role exists");
        // Sanitized: no machine path, and nothing from the manifest beyond its validated ids.
        expect(issue.message).not.toContain(modulesDirectory);
        expect(issue.message).not.toContain("Read records.");
      }
    }
  });

  it("refuses a protected permission even when the module also offers it in a role template", async () => {
    // The contract already refuses a template containing a protected permission; the platform's
    // own refusal also applies, so neither layer alone has to hold.
    const modulesDirectory = await createModulesDirectory();
    const manifest = classifiedManifest("people");
    const permissions = manifest.permissions as Record<string, unknown>[];
    (permissions[1] as Record<string, unknown>).protection = "sensitive";
    (permissions[0] as Record<string, unknown>).protection = "sensitive";
    await createModule(modulesDirectory, "people", { manifest });

    const error = await discoveryError(modulesDirectory, platform);
    expect(error.issues.map((issue) => issue.rule)).toContain(
      "MANIFEST_ROLE_TEMPLATE_PROTECTED_PERMISSION",
    );
  });

  it("names the manifest rule that refused an invalid declaration", async () => {
    const modulesDirectory = await createModulesDirectory();
    const manifest = classifiedManifest("people");
    (manifest.audit as { actions: Record<string, unknown>[] }).actions[0] = {
      description: "Pretends to be Core.",
      id: "core.audit.read",
      protection: "internal",
    };
    (manifest.permissions as Record<string, unknown>[])[1] = {
      ...placed("write"),
      baseline: "restricted",
      description: "Edit records.",
      id: "people.records.edit",
      implies: ["core.authorization.grants.manage"],
      protection: "internal",
    };
    await createModule(modulesDirectory, "people", { manifest });

    const error = await discoveryError(modulesDirectory, platform);
    expect(issueCodes(error).every((code) => code === "MODULE_MANIFEST_INVALID")).toBe(true);
    expect(error.issues.map((issue) => issue.rule)).toEqual(
      expect.arrayContaining([
        "MANIFEST_AUDIT_ACTION_FOREIGN_NAMESPACE",
        "MANIFEST_PERMISSION_IMPLIES_FOREIGN_NAMESPACE",
      ]),
    );
  });

  it("refuses an unclassified permission as a shape error, with no rule code", async () => {
    const modulesDirectory = await createModulesDirectory();
    const manifest = classifiedManifest("people");
    delete (manifest.permissions as Record<string, unknown>[])[0]?.protection;
    await createModule(modulesDirectory, "people", { manifest });

    const error = await discoveryError(modulesDirectory, platform);
    expect(error.issues).toEqual([
      expect.objectContaining({
        code: "MODULE_MANIFEST_INVALID",
        path: "permissions.0.protection",
      }),
    ]);
    expect(error.issues[0]?.rule).toBeUndefined();
  });
});
