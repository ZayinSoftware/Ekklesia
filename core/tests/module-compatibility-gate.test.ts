import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  discoverModules,
  ModuleDiscoveryError,
  type ModuleDiscoveryIssue,
  startModuleRuntime,
} from "../src/modules/index.js";

/**
 * The module compatibility gate (Stage 2 implementation plan, task 2; #153). Every installed module is
 * checked against the platform that is actually running before anything else happens to it: its
 * manifest version must be one this platform reads, its platform and Module SDK ranges must admit
 * the running versions, and a version 10 module may not claim a platform too old to read version 10.
 * An incompatible module is never imported, registered, or given permissions, whether it is enabled
 * or not, and the refusal names the module, what it requires, what is running, and how to recover.
 */

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixtures = path.join(repositoryRoot, "packages", "contracts", "tests", "fixtures");
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

async function modulesDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-compatibility-"));
  temporaryDirectories.push(directory);
  return directory;
}

/**
 * Installs a module directory from a manifest: every entrypoint it names exists, and the server
 * entrypoint, if it is ever imported, leaves a marker file behind.
 */
async function install(
  directory: string,
  manifest: Record<string, unknown>,
): Promise<{ readonly importedMarker: string }> {
  const id = String(manifest.id);
  const root = path.join(directory, id);
  const importedMarker = path.join(directory, `.${id}-imported`);
  const entrypoints = manifest.entrypoints as Record<string, unknown>;
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      ekklesia: { layer: "module" },
      name: `@test/${id}`,
      type: "module",
      version: manifest.version,
    }),
    "ekklesia.module.json": JSON.stringify(manifest),
  };
  for (const [name, value] of Object.entries(entrypoints)) {
    const target = typeof value === "string" ? value : (value as { artifact: string }).artifact;
    if (name === "migrations") {
      files[path.join(target, "meta/_journal.json")] = JSON.stringify({
        dialect: "postgresql",
        entries: [],
        version: "7",
      });
    } else if (name === "server") {
      files[target] =
        `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(importedMarker)}, "imported");\n` +
        `export default { id: ${JSON.stringify(id)}, version: ${JSON.stringify(manifest.version)} };\n`;
    } else {
      files[target] = "export default {};\n";
    }
  }
  for (const contribution of (manifest.contributions as { artifact: string }[] | undefined) ?? []) {
    files[contribution.artifact] = "export default {};\n";
  }
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
  return { importedMarker };
}

async function released(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(fixtures, file), "utf8")) as Record<string, unknown>;
}

async function template(): Promise<Record<string, unknown>> {
  return JSON.parse(
    await readFile(
      path.join(repositoryRoot, "templates", "module", "ekklesia.module.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;
}

async function discover(directory: string, platformVersion: string) {
  return await discoverModules({
    moduleSdkVersion: platformVersion,
    modulesDirectory: directory,
    platformVersion,
  });
}

async function refusal(
  directory: string,
  platformVersion: string,
): Promise<ModuleDiscoveryIssue[]> {
  try {
    await discover(directory, platformVersion);
  } catch (error) {
    expect(error).toBeInstanceOf(ModuleDiscoveryError);
    return [...(error as ModuleDiscoveryError).issues];
  }
  throw new Error("Expected discovery to refuse the module.");
}

describe("the released Signage manifests", () => {
  it.each([
    ["released-v8-signage-0.1.5.module.json", "0.1.5", 8, "^0.2.0"],
    ["released-v9-signage-0.2.0.module.json", "0.2.0", 9, "^0.2.6"],
  ])("%s runs on 0.2.9 and 0.2.10, and is refused on 0.3.0 with its requirement and the recovery", async (file, version, manifestVersion, range) => {
    for (const platform of ["0.2.9", "0.2.10"]) {
      const directory = await modulesDirectory();
      await install(directory, await released(file));
      const [signage] = await discover(directory, platform);
      expect(signage?.manifest.manifestVersion, platform).toBe(manifestVersion);
    }
    const directory = await modulesDirectory();
    const { importedMarker } = await install(directory, await released(file));
    const issues = await refusal(directory, "0.3.0");
    expect(issues.map((issue) => [issue.code, issue.moduleId, issue.path])).toEqual(
      expect.arrayContaining([
        ["MODULE_PLATFORM_INCOMPATIBLE", "signage", "compatibility.platform"],
        ["MODULE_SDK_INCOMPATIBLE", "signage", "compatibility.moduleSdk"],
      ]),
    );
    const platform = issues.find((issue) => issue.code === "MODULE_PLATFORM_INCOMPATIBLE");
    expect(platform?.message).toBe(
      `signage ${version} (manifest version ${manifestVersion}) requires platform ${range}; this platform is 0.3.0. Install a release of signage that supports it, or remove signage from module storage (its data is kept). Disabling it does not help: compatibility is checked before enablement.`,
    );
    expect(platform?.message).not.toContain(directory);
    await expect(readFile(importedMarker)).rejects.toThrow();
  });
});

describe("the manifest 10 template", () => {
  it("runs on 0.2.12 and is refused on 0.2.10, which reads manifest 10 but lacks what it uses", async () => {
    const accepted = await modulesDirectory();
    await install(accepted, await template());
    const [example] = await discover(accepted, "0.2.12");
    expect(example?.manifest.manifestVersion).toBe(10);

    const refusedDirectory = await modulesDirectory();
    await install(refusedDirectory, await template());
    const issues = await refusal(refusedDirectory, "0.2.10");
    expect(
      issues.find((issue) => issue.code === "MODULE_PLATFORM_INCOMPATIBLE")?.message,
    ).toContain(
      "example 0.1.0 (manifest version 10) requires platform >=0.2.12 <0.3.0; this platform is 0.2.10.",
    );
  });

  it("refuses a version 10 module whose range claims a platform too old to read it, even on 0.2.10", async () => {
    const directory = await modulesDirectory();
    await install(directory, {
      ...(await template()),
      compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" },
    });
    const issues = await refusal(directory, "0.2.10");
    expect(issues).toEqual([
      expect.objectContaining({
        code: "MODULE_MANIFEST_INVALID",
        path: "compatibility.platform",
        rule: "MANIFEST_COMPATIBILITY_PLATFORM_PRECEDES_MANIFEST_VERSION",
      }),
    ]);
  });
});

describe("manifest version and ranges are each checked", () => {
  it("refuses an unsupported manifest version whatever its range admits", async () => {
    for (const manifestVersion of [7, 11]) {
      const directory = await modulesDirectory();
      await install(directory, {
        ...(await released("released-v9-signage-0.2.0.module.json")),
        manifestVersion,
      });
      const issues = await refusal(directory, "0.2.10");
      expect(
        issues.map((issue) => issue.code),
        String(manifestVersion),
      ).toContain("MODULE_MANIFEST_INVALID");
    }
  });

  it("refuses a range that is not a range, or that admits nothing", async () => {
    for (const platform of ["", "banana", "latest", ">=0.3.0 <0.2.0"]) {
      const directory = await modulesDirectory();
      await install(directory, {
        ...(await released("released-v9-signage-0.2.0.module.json")),
        compatibility: { moduleSdk: "^0.2.6", platform },
      });
      const issues = await refusal(directory, "0.2.10");
      expect(
        issues.some(
          (issue) =>
            (issue.code === "MODULE_MANIFEST_INVALID" ||
              issue.code === "MODULE_PLATFORM_INCOMPATIBLE") &&
            issue.path === "compatibility.platform",
        ),
        platform,
      ).toBe(true);
    }
  });

  it("checks the Module SDK range on its own, even when the platform range admits the platform", async () => {
    const directory = await modulesDirectory();
    await install(directory, {
      ...(await released("released-v9-signage-0.2.0.module.json")),
      compatibility: { moduleSdk: ">=0.3.0 <0.4.0", platform: "^0.2.6" },
    });
    const issues = await refusal(directory, "0.2.10");
    expect(issues.map((issue) => issue.code)).toEqual(["MODULE_SDK_INCOMPATIBLE"]);
  });
});

describe("an incompatible module never runs", () => {
  it("is refused before any server entrypoint is imported, and so registers nothing", async () => {
    const directory = await modulesDirectory();
    const { importedMarker } = await install(directory, {
      ...(await released("released-v9-signage-0.2.0.module.json")),
      compatibility: { moduleSdk: "^0.2.6", platform: ">=0.3.0 <0.4.0" },
    });
    await expect(
      startModuleRuntime({
        moduleSdkVersion: "0.2.10",
        modulesDirectory: directory,
        platformVersion: "0.2.10",
        services: new Map(),
      }),
    ).rejects.toBeInstanceOf(ModuleDiscoveryError);
    await expect(readFile(importedMarker)).rejects.toThrow();
  });

  it("is refused the same way on every start: a restart cannot get past it", async () => {
    const directory = await modulesDirectory();
    await install(directory, {
      ...(await released("released-v9-signage-0.2.0.module.json")),
      compatibility: { moduleSdk: "^0.2.6", platform: ">=0.3.0 <0.4.0" },
    });
    const first = await refusal(directory, "0.2.10");
    const second = await refusal(directory, "0.2.10");
    expect(second).toEqual(first);
  });
});

describe("a development build (ADR 0082)", () => {
  it("of the 0.2 line, checked as its target 0.2.13, runs every module that admits 0.2.13", async () => {
    for (const manifest of [
      await released("released-v8-signage-0.1.5.module.json"),
      await released("released-v9-signage-0.2.0.module.json"),
      await template(),
      // What a module declares that starts at the newest release (#397).
      {
        ...(await template()),
        compatibility: { moduleSdk: ">=0.2.13 <0.3.0", platform: ">=0.2.13 <0.3.0" },
      },
    ]) {
      const directory = await modulesDirectory();
      await install(directory, manifest);
      const [module] = await discover(directory, "0.2.0-development");
      expect(module?.manifest.id).toBe(manifest.id);
    }
  });

  it("refuses a module that needs a future release's capabilities (>=0.2.99 <0.3.0), naming its target", async () => {
    for (const platform of [">=0.2.99 <0.3.0", ">=0.2.14"]) {
      const manifest = await template();
      const directory = await modulesDirectory();
      const { importedMarker } = await install(directory, {
        ...manifest,
        compatibility: { ...(manifest.compatibility as Record<string, string>), platform },
      });
      const issues = await refusal(directory, "0.2.0-development");
      const refusedPlatform = issues.find((issue) => issue.code === "MODULE_PLATFORM_INCOMPATIBLE");
      expect(refusedPlatform?.message, platform).toContain(
        `requires platform ${platform}; this platform is 0.2.0-development (a development build, checked as 0.2.13).`,
      );
      // Refused before any of its code runs.
      await expect(readFile(importedMarker)).rejects.toThrow();
    }
  });

  it("refuses the same module that a release of that future version would run", async () => {
    const manifest = await template();
    const directory = await modulesDirectory();
    await install(directory, {
      ...manifest,
      compatibility: {
        ...(manifest.compatibility as Record<string, string>),
        platform: ">=0.2.99 <0.3.0",
      },
    });
    // The released 0.2.99 would run it: only the development build, which does not have those
    // capabilities, refuses it.
    const [accepted] = await discover(directory, "0.2.99");
    expect(accepted?.manifest.id).toBe(manifest.id);
  });

  it("with no valid target (another line's development version) refuses every module: fail closed", async () => {
    const directory = await modulesDirectory();
    await install(directory, await template());
    const issues = await refusal(directory, "0.3.0-development");
    expect(
      issues.find((issue) => issue.code === "MODULE_PLATFORM_INCOMPATIBLE")?.message,
    ).toContain(
      "this platform is 0.3.0-development (a development build with no valid compatibility target).",
    );
  });
});
