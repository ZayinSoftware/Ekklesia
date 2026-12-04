import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { ModuleRuntimeError } from "@ekklesia/core/modules";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { startApi, startFailureLines } from "../src/server.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  modulePrefixesOf,
} from "./support/restricted-database.js";

/**
 * #292 with the real API: an installed module whose server entrypoint declares another version
 * than its manifest stops the API at start, and what the API prints names the module, its code,
 * and its phase, never the versions the runtime declared.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  "..",
  "..",
  "..",
  "core",
  "drizzle",
);
const databases = new Set<string>();

afterAll(async () => {
  for (const name of databases) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

/** A module whose manifest says 0.2.0 while its runtime declares 0.1.0: the issue's own case. */
async function createMismatchedModule(modulesDirectory: string, id: string): Promise<void> {
  const moduleDirectory = path.join(modulesDirectory, id);
  await mkdir(path.join(moduleDirectory, "dist/server"), { recursive: true });
  await Promise.all([
    writeFile(
      path.join(moduleDirectory, "package.json"),
      JSON.stringify({
        ekklesia: { layer: "module" },
        name: `@test/module-${id}`,
        type: "module",
        version: "0.2.0",
      }),
    ),
    writeFile(
      path.join(moduleDirectory, "ekklesia.module.json"),
      JSON.stringify({
        compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" },
        entrypoints: { server: "./dist/server/index.js" },
        id,
        manifestVersion: 8,
        name: `${id} module`,
        permissions: [],
        version: "0.2.0",
      }),
    ),
    writeFile(
      path.join(moduleDirectory, "dist/server/index.js"),
      `export default { id: ${JSON.stringify(id)}, version: "0.1.0", register() {} };`,
    ),
  ]);
}

describe("an installed module that cannot be loaded (#292)", () => {
  it("stops the API at start, and what the API prints names the module, its code and its phase", async () => {
    const name = `ekk_startfail_${process.pid}_${randomBytes(3).toString("hex")}`;
    databases.add(name);
    const restricted = await createRestrictedDatabase(name);
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-start-failure-modules-"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const aggregate = await discoverAllMigrations({
        coreMigrationsDirectory,
        moduleDiscovery: {
          moduleSdkVersion: "0.2.0",
          modulesDirectory: modules,
          platformVersion: "0.2.0",
        },
      });
      await applyModuleMigrations({
        aggregate,
        database: createPostgresMigrationDatabase(restricted.ownerUrl),
        privileges: migrationPrivileges(restricted, modulePrefixesOf(aggregate)),
      });
      await assertRestrictedRuntime(restricted.runtimeUrl);
      await createMismatchedModule(modules, "versioned");
      const origin = "http://127.0.0.1:9";
      const failure = await startApi(
        createApiRuntimeConfig(
          {
            databaseUrl: restricted.runtimeUrl,
            host: "127.0.0.1",
            identity: {
              baseUrl: origin,
              dashboardOrigin: origin,
              publicSignupEnabled: false,
              secret: "integration-test-secret-0123456789abcdefgh",
              trustedOrigins: [origin],
            },
            port: 0,
          },
          { environment: "development" },
        ),
        { modulesDirectoryOverride: modules },
      ).then(
        async (running) => {
          await running.shutdown();
          return undefined;
        },
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ModuleRuntimeError);
      const lines = startFailureLines(failure);
      expect(lines).toContain("Module versioned: MODULE_RUNTIME_VERSION_MISMATCH (load).");
      // The issue's own message names both versions; neither is printed.
      expect(lines.join("\n")).not.toMatch(/0\.1\.0|0\.2\.0/u);
    } finally {
      quiet.mockRestore();
      await rm(modules, { force: true, recursive: true });
    }
  }, 120_000);
});
