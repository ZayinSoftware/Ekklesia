import { describe, expect, it } from "vitest";
import {
  buildIdentity,
  describeBuildIdentity,
  diagnoseEkklesia,
} from "../src/diagnostics/index.js";

/**
 * What a running platform says it is (ADR 0082): a release names its exact version; a development
 * build names its line's development version and its revision, and is never presented as a release.
 */

const revision = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";

describe("build identity", () => {
  it("names a release by its exact version", () => {
    const identity = buildIdentity("0.2.11", revision);
    expect(identity).toEqual({ channel: "release", revision, version: "0.2.11" });
    expect(describeBuildIdentity(identity)).toBe("0.2.11");
  });

  it("names a development build by its line and revision, as SemVer build metadata", () => {
    const identity = buildIdentity("0.2.0-development", revision);
    expect(identity).toEqual({
      channel: "development",
      compatibleAs: "0.2.10",
      line: "0.2",
      revision,
      version: "0.2.0-development",
    });
    // A development version of a line its target is not in has no target: it meets no module range.
    expect(buildIdentity("0.3.0-development").compatibleAs).toBeUndefined();
    expect(describeBuildIdentity(identity)).toBe("0.2.0-development+1a2b3c4d5e6f");
    expect(describeBuildIdentity(buildIdentity("0.2.0-development"))).toBe(
      "0.2.0-development+unknown-revision",
    );
  });

  it("keeps only a full commit id as a revision", () => {
    for (const value of ["", "HEAD", "1a2b3c", `${revision}0`, "secret token"]) {
      expect(buildIdentity("0.2.11", value).revision, value).toBeUndefined();
    }
  });
});

describe("Doctor's platform.build check", () => {
  async function check(
    build: ReturnType<typeof buildIdentity>,
    environment: "development" | "production",
  ) {
    const report = await diagnoseEkklesia(
      {
        build,
        coreMigrationsDirectory: "/not-rendered/core/drizzle",
        databaseEnvironment: environment,
        moduleDiscovery: {
          moduleSdkVersion: build.version,
          modulesDirectory: "/not-rendered/modules",
          platformVersion: build.version,
        },
        runtimeRange: ">=24.11.0 <25",
        runtimeVersion: "24.15.0",
      },
      {
        composePermissions: () => ({ permissions: [] }) as never,
        createMigrationDatabase: () => {
          throw new Error("not used");
        },
        discoverMigrations: async () => ({ migrations: [] }) as never,
        discoverModules: async () => [],
        discoverSchemas: async () => ({ schemas: [] }) as never,
        readModuleLifecycle: async () => {
          throw new Error("not used");
        },
        runtimeSatisfies: () => true,
      } as never,
    );
    return report.checks.find((entry) => entry.id === "platform.build");
  }

  it("passes a release with its version and revision", async () => {
    const result = await check(buildIdentity("0.2.11", revision), "production");
    expect(result).toMatchObject({ status: "pass", summary: "Release 0.2.11" });
    expect(result?.details.join(" ")).toContain("revision 1a2b3c4d5e6f");
  });

  it("says a development build is not a release, and warns when production runs one", async () => {
    const development = await check(buildIdentity("0.2.0-development", revision), "development");
    expect(development).toMatchObject({
      status: "pass",
      summary: "Development build, not a release",
    });
    expect(development?.details.join(" ")).toContain(
      "0.2.0-development+1a2b3c4d5e6f: a development build of the 0.2 line",
    );
    expect(development?.details.join(" ")).toContain("Module ranges are checked as 0.2.10");
    const production = await check(buildIdentity("0.2.0-development", revision), "production");
    expect(production?.status).toBe("warning");
    const untargeted = await check(buildIdentity("0.3.0-development", revision), "development");
    expect(untargeted?.details.join(" ")).toContain(
      "no valid compatibility target, so no module range is met",
    );
  });
});
