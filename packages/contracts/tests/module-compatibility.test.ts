import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  describeCompatibilityVersion,
  developmentCompatibilityTarget,
  developmentLine,
  isDevelopmentVersion,
  isVersionBelow,
  isVersionCompatible,
  isVersionPast,
  lowestAdmittedVersion,
  MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS,
  manifestPlatformRangePrecedesManifestVersion,
  moduleManifestIssueCode,
  nextMinorVersion,
  parseModuleManifest,
  SUPPORTED_MODULE_MANIFEST_VERSIONS,
  safeParseModuleManifest,
} from "../src/index.js";

/**
 * Module compatibility (Stage 2 implementation plan, task 2; #153): which platform a module's range
 * admits, which minor line comes next, and that no manifest version 10 module may claim a platform
 * that cannot read it.
 */

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const templateManifest = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "templates",
  "module",
  "ekklesia.module.json",
);

async function released(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(fixtures, name), "utf8")) as Record<string, unknown>;
}

describe("version helpers", () => {
  it("names the next minor release of a line", () => {
    expect(nextMinorVersion("0.2.9")).toBe("0.3.0");
    expect(nextMinorVersion("0.2.10")).toBe("0.3.0");
    expect(nextMinorVersion("1.4.2")).toBe("1.5.0");
    expect(nextMinorVersion("v0.2.9")).toBeUndefined();
    expect(nextMinorVersion("0.2")).toBeUndefined();
  });

  it("finds the lowest version a range admits, and none for a range that admits nothing", () => {
    expect(lowestAdmittedVersion("^0.2.6")).toBe("0.2.6");
    expect(lowestAdmittedVersion(">=0.2.10 <0.3.0")).toBe("0.2.10");
    expect(lowestAdmittedVersion("^0.2.6 || ^0.3.0")).toBe("0.2.6");
    expect(lowestAdmittedVersion("*")).toBe("0.0.0");
    expect(lowestAdmittedVersion(">=0.2.11 <0.2.10")).toBeUndefined();
    expect(lowestAdmittedVersion("not a range")).toBeUndefined();
  });

  it.each<[string, string, boolean]>([
    ["0.3.0", ">=0.2.13 <0.3.0", true],
    ["0.2.12", ">=0.2.13 <0.3.0", false],
    ["0.2.14", ">=0.2.13 <0.3.0", false],
    ["0.4.0", "^0.2.0 || ^0.3.0", true],
    ["0.4.0", "^0.2.0 || ^0.5.0", false],
    ["1.0.0", "*", false],
    // As the release it is checked as.
    ["0.2.0-development", "<0.2.0", true],
    ["0.2.0-development", ">=0.3.0", false],
    ["not-a-version", "<0.1.0", false],
    ["0.1.0", "not a range", false],
  ])("say whether %s is past everything %s admits: %s", (version, range, past) => {
    expect(isVersionPast(version, range)).toBe(past);
  });

  it("orders strict versions only", () => {
    expect(isVersionBelow("0.2.9", "0.2.10")).toBe(true);
    expect(isVersionBelow("0.2.10", "0.2.10")).toBe(false);
    expect(isVersionBelow("0.2.10-0", "0.2.10")).toBe(true);
    expect(isVersionBelow("garbage", "0.2.10")).toBe(false);
  });
});

describe("the released Signage manifests", () => {
  it.each([
    ["released-v8-signage-0.1.5.module.json", "^0.2.0"],
    ["released-v9-signage-0.2.0.module.json", "^0.2.6"],
  ])("%s loads on every 0.2.x it claims, and is reported against 0.3.0", async (file, range) => {
    const manifest = parseModuleManifest(await released(file));
    expect(manifest.compatibility.platform).toBe(range);
    for (const platform of ["0.2.8", "0.2.9", "0.2.10"]) {
      expect(isVersionCompatible(platform, manifest.compatibility.platform), platform).toBe(true);
    }
    // The next minor line: #153. Installations running it would not start on 0.3.0.
    expect(isVersionCompatible("0.3.0", manifest.compatibility.platform)).toBe(false);
    // Honest ranges: each manifest version was read from the start of its range.
    expect(manifestPlatformRangePrecedesManifestVersion(manifest)).toBeUndefined();
  });
});

describe("manifest version and platform range are checked independently", () => {
  it("records the first platform that reads every supported manifest version", () => {
    expect(Object.keys(MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS).map(Number)).toEqual([
      ...SUPPORTED_MODULE_MANIFEST_VERSIONS,
    ]);
    expect(MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS).toEqual({
      8: "0.2.0",
      9: "0.2.6",
      10: "0.2.10",
      11: "0.2.15",
    });
  });

  it("refuses an unsupported manifest version whatever its range says", async () => {
    const manifest = await released("released-v9-signage-0.2.0.module.json");
    for (const manifestVersion of [7, 12]) {
      const result = safeParseModuleManifest({ ...manifest, manifestVersion });
      expect(result.success, String(manifestVersion)).toBe(false);
    }
  });

  it("refuses a version 11 range that admits a platform too old to read version 11", async () => {
    const template = JSON.parse(await readFile(templateManifest, "utf8")) as Record<
      string,
      unknown
    >;
    for (const platform of [
      "^0.2.0",
      "^0.2.14",
      ">=0.2.14 <0.3.0",
      "*",
      "0.2.15 || 0.2.5",
      "^0.2.15-0",
      ">=0.2.16 <0.2.15",
    ]) {
      const result = safeParseModuleManifest({
        ...template,
        compatibility: { moduleSdk: ">=0.2.15 <0.3.0", platform },
      });
      expect(result.success, platform).toBe(false);
      const codes = result.success ? [] : result.error.issues.map(moduleManifestIssueCode);
      expect(codes, platform).toContain(
        "MANIFEST_COMPATIBILITY_PLATFORM_PRECEDES_MANIFEST_VERSION",
      );
      const message = result.success ? "" : (result.error.issues[0]?.message ?? "");
      expect(message, platform).toContain("0.2.15");
    }
    for (const platform of [">=0.2.15 <0.3.0", "^0.2.15", "0.2.15", ">=0.2.15", "~0.2.16"]) {
      expect(
        safeParseModuleManifest({ ...template, compatibility: { moduleSdk: "^0.2.15", platform } })
          .success,
        platform,
      ).toBe(true);
    }
  });

  it("still holds version 10 to the platforms that read version 10", async () => {
    const template = JSON.parse(await readFile(templateManifest, "utf8")) as Record<
      string,
      unknown
    >;
    const { dataReadableBy: _data, externalConnections: _connections, ...shared } = template;
    const version10 = (platform: string) =>
      safeParseModuleManifest({
        ...shared,
        manifestVersion: 10,
        permissions: (template.permissions as Record<string, unknown>[]).map(
          ({ access: _access, label: _label, ...permission }) => permission,
        ),
        compatibility: { moduleSdk: "^0.2.10", platform },
      });
    expect(version10(">=0.2.10 <0.3.0").success).toBe(true);
    const refused = version10(">=0.2.9 <0.3.0");
    expect(refused.error?.issues.map(moduleManifestIssueCode)).toEqual([
      "MANIFEST_COMPATIBILITY_PLATFORM_PRECEDES_MANIFEST_VERSION",
    ]);
    expect(refused.error?.issues[0]?.message).toContain(
      "manifest version 10 is read only from 0.2.10",
    );
  });

  it("does not refuse an older manifest version for a range wider than its version", async () => {
    // Modules made from the 0.2.6–0.2.9 template declared manifest 9 with `^0.2.0`. Refusing them now
    // would stop installations running them, so they are reported by diagnostics instead.
    const manifest = await released("released-v9-signage-0.2.0.module.json");
    const wide = { ...manifest, compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" } };
    expect(safeParseModuleManifest(wide).success).toBe(true);
    expect(manifestPlatformRangePrecedesManifestVersion(parseModuleManifest(wide))).toEqual({
      firstPlatform: "0.2.6",
      lowestAdmitted: "0.2.0",
    });
  });
});

describe("the module template", () => {
  it("declares exactly the platforms that provide what it uses: 0.2.15 up to the next minor", async () => {
    const manifest = parseModuleManifest(JSON.parse(await readFile(templateManifest, "utf8")));
    expect(manifest.manifestVersion).toBe(11);
    // The platform range decides where it loads. Everything its code uses is in 0.2.12, and 0.2.15 is
    // the first release that reads manifest 11.
    expect(manifest.compatibility).toEqual({
      moduleSdk: ">=0.2.15 <0.3.0",
      platform: ">=0.2.15 <0.3.0",
    });
    expect(manifestPlatformRangePrecedesManifestVersion(manifest)).toBeUndefined();
    expect(isVersionCompatible("0.2.14", manifest.compatibility.platform)).toBe(false);
    expect(isVersionCompatible("0.2.15", manifest.compatibility.platform)).toBe(true);
    expect(isVersionCompatible("0.3.0", manifest.compatibility.platform)).toBe(false);
  });
});

describe("development versions (ADR 0082)", () => {
  it("are only `<major>.<minor>.0-development`, which names a line and no release", () => {
    expect(developmentLine("0.2.0-development")).toBe("0.2");
    expect(developmentLine("1.4.0-development")).toBe("1.4");
    for (const other of [
      "0.2.10",
      "0.2.1-development",
      "0.2.0-dev",
      "0.2.0-development.1",
      "0.2.0-development+x",
    ]) {
      expect(isDevelopmentVersion(other), other).toBe(false);
    }
  });

  it("are checked as their explicit compatibility target, exactly as that release would be", () => {
    const development = "0.2.0-development";
    expect(developmentCompatibilityTarget(development)).toBe("0.2.15");
    // The template, modules built on earlier npm releases, Signage 0.3.0, Signage 0.2.0 (manifest
    // 9), and SDK ranges.
    for (const range of [
      ">=0.2.15 <0.3.0",
      ">=0.2.14 <0.3.0",
      "^0.2.14",
      ">=0.2.13 <0.3.0",
      ">=0.2.12 <0.3.0",
      ">=0.2.10 <0.3.0",
      ">=0.2.10",
      "^0.2.6",
      ">=0.2.6 <0.3.0",
      "0.2.x",
    ]) {
      expect(isVersionCompatible(development, range), range).toBe(true);
    }
    // A future release's capabilities are never assumed (fail closed), nor another line, nor an
    // exact other version.
    for (const range of [
      ">=0.2.99 <0.3.0",
      ">=0.2.16",
      ">0.2.15",
      "0.2.16",
      "^0.3.0",
      ">=0.3.0",
      "^0.1.0",
      "<0.2.0",
    ]) {
      expect(isVersionCompatible(development, range), range).toBe(false);
    }
    // A release is still held to its own exact version, whatever the target says.
    expect(isVersionCompatible("0.2.9", ">=0.2.10 <0.3.0")).toBe(false);
    expect(isVersionCompatible("0.2.99", ">=0.2.99 <0.3.0")).toBe(true);
  });

  it("fail closed when the target is not a release of their line: no range is met", () => {
    expect(developmentCompatibilityTarget("0.3.0-development")).toBeUndefined();
    for (const range of [">=0.2.10 <0.3.0", "^0.3.0", ">=0.0.0", "*"]) {
      expect(isVersionCompatible("0.3.0-development", range), range).toBe(false);
    }
    expect(developmentCompatibilityTarget("0.2.10")).toBeUndefined();
  });

  it("say what a development build is checked as", () => {
    expect(describeCompatibilityVersion("0.2.11")).toBe("0.2.11");
    expect(describeCompatibilityVersion("0.2.0-development")).toBe(
      "0.2.0-development (a development build, checked as 0.2.15)",
    );
    expect(describeCompatibilityVersion("0.3.0-development")).toBe(
      "0.3.0-development (a development build with no valid compatibility target)",
    );
  });

  it("declare a valid target: a release of the source's own development line, no lower than its newest manifest needs", async () => {
    const root = JSON.parse(
      await readFile(path.join(fixtures, "..", "..", "..", "..", "package.json"), "utf8"),
    ) as { version: string };
    const line = developmentLine(root.version);
    // A release commit states its release, and is checked as that; only a development tree has a target.
    if (line === undefined) return;
    const target = developmentCompatibilityTarget(root.version);
    expect(target, `the target is not a release of the ${line} line`).toBeDefined();
    const floor =
      MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS[
        Math.max(
          ...SUPPORTED_MODULE_MANIFEST_VERSIONS,
        ) as keyof typeof MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS
      ];
    if (
      floor !== undefined &&
      developmentLine(`${floor.split(".").slice(0, 2).join(".")}.0-development`) === line
    ) {
      expect(isVersionBelow(target as string, floor), `${target} is below ${floor}`).toBe(false);
    }
  });

  it("know the next minor of their line, for the upgrade check", () => {
    expect(nextMinorVersion("0.2.0-development")).toBe("0.3.0");
    expect(nextMinorVersion("1.0.0-development")).toBe("1.1.0");
  });
});
