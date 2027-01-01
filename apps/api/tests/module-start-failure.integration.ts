import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { moduleLoginRoleName, sqlIdentifier } from "@ekklesia/core/database";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { ModuleRuntimeError } from "@ekklesia/core/modules";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { ModuleSignInError, type RunningApi, startApi, startFailureLines } from "../src/server.js";
import { installedPrefixes } from "./support/installed-modules.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  modulePrefixesOf,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * #292 with the real API: an installed module whose server entrypoint declares another version
 * than its manifest stops the API at start, and what the API prints names the module, its code,
 * and its phase, never the versions the runtime declared. The same for a module that the database does
 * not let in (ADR 0153 §7): no module's code runs, and no module is started on another role instead.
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

async function createModule(
  modulesDirectory: string,
  id: string,
  serverSource: string,
): Promise<void> {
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
    writeFile(path.join(moduleDirectory, "dist/server/index.js"), serverSource),
  ]);
}

/** Migrates a new database for the modules in a directory, each with its login. */
async function migratedDatabase(modules: string): Promise<RestrictedDatabase> {
  const name = `ekk_startfail_${process.pid}_${randomBytes(3).toString("hex")}`;
  databases.add(name);
  const restricted = await createRestrictedDatabase(name, await installedPrefixes(modules));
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
  return restricted;
}

function start(restricted: RestrictedDatabase, modules: string): Promise<RunningApi> {
  const origin = "http://127.0.0.1:9";
  return startApi(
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
        moduleDatabaseSecret: restricted.moduleDatabaseSecret,
        port: 0,
      },
      { environment: "development" },
    ),
    { modulesDirectoryOverride: modules },
  );
}

/** The error an API that must not start fails with; `undefined` if it starts after all. */
async function startFailure(restricted: RestrictedDatabase, modules: string): Promise<unknown> {
  return start(restricted, modules).then(
    async (running) => {
      await running.shutdown();
      return undefined;
    },
    (error: unknown) => error,
  );
}

async function asAdministrator(restricted: RestrictedDatabase, statement: string): Promise<void> {
  const client = new Client({ connectionString: restricted.adminUrl });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

let modules: string;
let quiet: MockInstance;

beforeEach(async () => {
  modules = await mkdtemp(path.join(tmpdir(), "ekklesia-start-failure-modules-"));
  quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  quiet.mockRestore();
  await rm(modules, { force: true, recursive: true });
});

describe("an installed module that cannot be loaded (#292)", () => {
  it("stops the API at start, and what the API prints names the module, its code and its phase", async () => {
    // Its manifest says 0.2.0 while its runtime declares 0.1.0: the issue's own case.
    await createModule(
      modules,
      "versioned",
      'export default { id: "versioned", version: "0.1.0", register() {} };',
    );
    const failure = await startFailure(await migratedDatabase(modules), modules);
    expect(failure).toBeInstanceOf(ModuleRuntimeError);
    const lines = startFailureLines(failure);
    expect(lines).toContain("Module versioned: MODULE_RUNTIME_VERSION_MISMATCH (load).");
    // The issue's own message names both versions; neither is printed.
    expect(lines.join("\n")).not.toMatch(/0\.1\.0|0\.2\.0/u);
  }, 120_000);
});

describe("a module whose database login is refused (ADR 0153 §7)", () => {
  const loaded = () => (globalThis as { startFailureLoaded?: string[] }).startFailureLoaded ?? [];
  const recording = (id: string) =>
    `(globalThis.startFailureLoaded ??= []).push(${JSON.stringify(id)});
     export default { id: ${JSON.stringify(id)}, version: "0.2.0" };`;

  it("stops the API before any module's code runs, and is named; turned off, it stops nothing", async () => {
    for (const id of ["accepted", "refused"]) {
      await createModule(modules, id, recording(id));
    }
    const restricted = await migratedDatabase(modules);
    const login = sqlIdentifier(moduleLoginRoleName(restricted.name, "refused"));
    await asAdministrator(restricted, `ALTER ROLE ${login} PASSWORD 'not-the-derived-password'`);

    const failure = await startFailure(restricted, modules);
    expect(failure).toBeInstanceOf(ModuleSignInError);
    expect((failure as ModuleSignInError).moduleIds).toEqual(["refused"]);
    expect(startFailureLines(failure)[0]).toBe(
      "Ekklesia API failed to start: the database refused the login of module refused.",
    );
    expect(loaded()).toEqual([]);

    // The API signs in only as the modules it will start.
    await asAdministrator(
      restricted,
      "INSERT INTO ekklesia_core_module_state (module_id, enabled) VALUES ('refused', false)",
    );
    const running = await start(restricted, modules);
    await running.shutdown();
    expect(loaded()).toEqual(["accepted"]);
  }, 120_000);

  it("stops the API when an installed module has no login at all", async () => {
    await createModule(modules, "accepted", recording("late"));
    const restricted = await migratedDatabase(modules);
    await createModule(modules, "unprovisioned", recording("unprovisioned"));
    const failure = await startFailure(restricted, modules);
    expect(failure).toBeInstanceOf(ModuleSignInError);
    expect((failure as ModuleSignInError).moduleIds).toEqual(["unprovisioned"]);
    expect(loaded()).not.toContain("unprovisioned");
  }, 120_000);
});
