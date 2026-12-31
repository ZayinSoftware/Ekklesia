import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { ModuleDiscoveryError } from "@ekklesia/core/modules";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  dropRestrictedDatabase,
  databaseUrl as harnessDatabaseUrl,
  migrationPrivileges,
  modulePrefixesOf,
  provisionDatabaseRoles,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";
import {
  type LoadedUpgradeFixture,
  loadUpgradeFixture,
  restoreUpgradeFixture,
  reviveFixtureSessions,
  rows,
  schemaSnapshot,
  tableDigests,
} from "./support/upgrade-fixture.js";

/**
 * The module compatibility gate on a real upgraded installation (Stage 2 implementation plan, task 2,
 * over task 1's frozen 0.2.8 fixture). An installed module that does not support the running
 * platform stops API startup, as ADR 0028 decides, enabled or disabled alike, and nothing of it runs:
 * its code is never imported, it registers no permission, and no row is written. Removing it from
 * module storage is the recovery, and every byte of its data is still there when it returns.
 *
 * This API reports the repository's own version as the platform version, so a module requiring
 * `>=0.3.0 <0.4.0` is incompatible here whatever release this checkout becomes.
 */

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const dashboardOrigin = "http://dashboard.localhost:5173";
const releasedSignage = path.join(
  repositoryRoot,
  "packages/contracts/tests/fixtures/released-v9-signage-0.2.0.module.json",
);

let loaded: LoadedUpgradeFixture;
const databases: string[] = [];
const directories: string[] = [];
const running: RunningApi[] = [];

// ADR 0084, phase P1b: the harness restores the frozen 0.2.8 installation as it was, one superuser
// for everything; the upgrade converts it, migrates as the owner role, and the API runs as the
// runtime role.
function baseDatabaseUrl(): string {
  return adminDatabaseUrl();
}

beforeAll(async () => {
  loaded = await loadUpgradeFixture("0.2.8");
});

afterEach(async () => {
  for (const api of running.splice(0)) await api.shutdown().catch(() => undefined);
});

afterAll(async () => {
  for (const directory of directories) await rm(directory, { force: true, recursive: true });
  for (const name of databases) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

/** The 0.2.8 installation, upgraded by this code with nothing installed in module storage. */
async function upgradedInstallation(): Promise<{ url: string; modules: string }> {
  const name = `ekk_gate_${randomBytes(4).toString("hex")}`;
  await rows(baseDatabaseUrl(), `create database "${name}"`);
  databases.push(name);
  // Harness authority: the historical installation exactly as 0.2.8 left it.
  await restoreUpgradeFixture(harnessDatabaseUrl(name), loaded);
  // The conversion an operator runs (deploy/README.md), then everything as the restricted roles.
  const restricted = await provisionDatabaseRoles(name);
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-gate-modules-"));
  directories.push(modules);
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory: path.join(repositoryRoot, "core", "drizzle"),
    moduleDiscovery: {
      moduleSdkVersion: "0.1.0",
      modulesDirectory: modules,
      platformVersion: "0.1.0",
    },
  });
  await applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(restricted.ownerUrl),
    privileges: migrationPrivileges(restricted, modulePrefixesOf(aggregate)),
  });
  await assertRestrictedRuntime(restricted.runtimeUrl);
  await reviveFixtureSessions(harnessDatabaseUrl(name), loaded.fixture);
  return { modules, url: restricted.runtimeUrl };
}

/** Signage, as a package that requires a platform this one is not; importing its code leaves a mark. */
async function installIncompatibleSignage(modules: string): Promise<string> {
  const manifest = {
    ...(JSON.parse(await readFile(releasedSignage, "utf8")) as Record<string, unknown>),
    compatibility: { moduleSdk: ">=0.3.0 <0.4.0", platform: ">=0.3.0 <0.4.0" },
  };
  const root = path.join(modules, "signage");
  const marker = path.join(modules, ".signage-imported");
  const files: Record<string, string> = {
    "dist/display/index.js": "export default {};\n",
    "dist/schema/index.js": "export default {};\n",
    "dist/server/index.js": `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "x");\nexport default { id: "signage", version: "0.2.0" };\n`,
    "dist/ui/index.js": "export default {};\n",
    "drizzle/meta/_journal.json": JSON.stringify({
      dialect: "postgresql",
      entries: [],
      version: "7",
    }),
    "ekklesia.module.json": JSON.stringify(manifest),
    "package.json": JSON.stringify({
      ekklesia: { layer: "module" },
      name: "@zayin/signage",
      type: "module",
      version: "0.2.0",
    }),
  };
  for (const [relative, contents] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), contents);
  }
  return marker;
}

async function start(url: string, modules: string): Promise<{ api: RunningApi; origin: string }> {
  const { createServer } = await import("node:net");
  const server = createServer();
  const port = await new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const origin = `http://127.0.0.1:${port}`;
  const api = await startApi(
    createApiRuntimeConfig(
      {
        databaseUrl: url,
        moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
        host: "127.0.0.1",
        identity: {
          baseUrl: origin,
          dashboardOrigin,
          publicSignupEnabled: false,
          secret: loaded.fixture.identitySecret,
          trustedOrigins: [dashboardOrigin],
        },
        port,
      },
      { environment: "development" },
    ),
    { modulesDirectoryOverride: modules, rateLimitOverride: { max: 1000, window: 1 } },
  );
  running.push(api);
  return { api, origin };
}

async function refusedStart(url: string, modules: string): Promise<ModuleDiscoveryError> {
  try {
    await start(url, modules);
  } catch (error) {
    expect(error).toBeInstanceOf(ModuleDiscoveryError);
    return error as ModuleDiscoveryError;
  }
  throw new Error("Expected API startup to be refused.");
}

describe("an installed module that does not support this platform", () => {
  it.each([
    ["enabled", true],
    ["disabled", false],
  ])("stops startup when it is %s, runs none of its code, and writes nothing", async (_state, enabled) => {
    const { url, modules } = await upgradedInstallation();
    await rows(
      url,
      "update ekklesia_core_module_state set enabled = $1 where module_id = 'signage'",
      [enabled],
    );
    const before = await schemaSnapshot(url);
    const digests = await tableDigests(url, before);
    const marker = await installIncompatibleSignage(modules);

    const error = await refusedStart(url, modules);
    expect(error.issues.map((issue) => [issue.code, issue.moduleId])).toEqual(
      expect.arrayContaining([
        ["MODULE_PLATFORM_INCOMPATIBLE", "signage"],
        ["MODULE_SDK_INCOMPATIBLE", "signage"],
      ]),
    );
    const platform = error.issues.find((issue) => issue.code === "MODULE_PLATFORM_INCOMPATIBLE");
    expect(platform?.message).toContain(
      "signage 0.2.0 (manifest version 9) requires platform >=0.3.0 <0.4.0",
    );
    expect(platform?.message).toContain("remove signage from module storage (its data is kept)");
    expect(platform?.message).not.toContain(modules);
    // Never imported, never registered, and not a row changed: refusal happens before all of it.
    await expect(readFile(marker)).rejects.toThrow();
    expect(await tableDigests(url, before)).toEqual(digests);
  });

  it("is recovered by removing it: the API starts, and the module's data and settings are all kept", async () => {
    const { url, modules } = await upgradedInstallation();
    const before = await schemaSnapshot(url);
    const signageTables = [...before.tables].filter((table) => table.startsWith("signage_"));
    const digests = await tableDigests(url, before);
    await installIncompatibleSignage(modules);
    await refusedStart(url, modules);

    await rm(path.join(modules, "signage"), { force: true, recursive: true });
    const { origin } = await start(url, modules);
    const owner = loaded.fixture.accounts.owner;
    const signIn = await fetch(`${origin}/api/auth/sign-in/email`, {
      body: JSON.stringify({ email: owner?.email, password: owner?.password }),
      headers: { "content-type": "application/json", origin: dashboardOrigin },
      method: "POST",
    });
    expect(signIn.status).toBe(200);
    expect(signageTables.length).toBeGreaterThan(0);
    const after = await tableDigests(url, before);
    for (const table of [
      ...signageTables,
      "ekklesia_core_module_state",
      "ekklesia_core_module_configuration",
      "ekklesia_core_grant",
      "ekklesia_core_dashboard_placement",
    ]) {
      expect(after.get(table), table).toBe(digests.get(table));
    }
  });
});

/** A module whose id this release reserves, as an earlier release could have installed it. */
async function installReservedEmailModule(modules: string): Promise<string> {
  const root = path.join(modules, "email");
  const marker = path.join(modules, ".email-imported");
  const files: Record<string, string> = {
    "dist/server/index.js": `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "x");\nexport default { id: "email", version: "0.1.0" };\n`,
    "ekklesia.module.json": JSON.stringify({
      capabilities: [{ id: "email.records", version: "1.0.0" }],
      compatibility: { moduleSdk: "^0.2.6", platform: "^0.2.6" },
      entrypoints: { server: "./dist/server/index.js" },
      id: "email",
      manifestVersion: 8,
      name: "Email module",
      permissions: [
        { baseline: "restricted", description: "Read records.", id: "email.records.read" },
      ],
      version: "0.1.0",
    }),
    "package.json": JSON.stringify({
      ekklesia: { layer: "module" },
      name: "@example/email",
      type: "module",
      version: "0.1.0",
    }),
  };
  for (const [relative, contents] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), contents);
  }
  return marker;
}

/** Every file in module storage and its contents, so a step that changed any of it is caught. */
async function moduleStorageDigest(modules: string): Promise<string> {
  const hash = createHash("sha256");
  for (const entry of (await readdir(modules, { recursive: true, withFileTypes: true })).sort(
    (left, right) =>
      path.join(left.parentPath, left.name).localeCompare(path.join(right.parentPath, right.name)),
  )) {
    const full = path.join(entry.parentPath, entry.name);
    hash.update(`${path.relative(modules, full)}\u0000`);
    if (entry.isFile()) hash.update(await readFile(full));
  }
  return hash.digest("hex");
}

/**
 * Upgrade step 3 (deploy/README.md, *Upgrading*; ADR 0102 §5's `upgrade` step 3): the new release's
 * `validate-modules.js`, run before anything is stopped or migrated. It is given no database: it
 * reads module storage and nothing else.
 */
function upgradePreflight(modules: string) {
  return spawnSync(
    "node",
    [path.join(repositoryRoot, "core", "dist", "cli", "validate-modules.js")],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: { EKKLESIA_MODULES_DIR: modules, PATH: process.env.PATH ?? "" },
    },
  );
}

describe("an installed module whose id this release reserves (ADR 0107 §1, `email`)", () => {
  it("is refused by the upgrade preflight before anything stops, runs none of its code, and changes nothing", async () => {
    // The installation an earlier release runs, with a module it allowed under the id `email`.
    const { url, modules } = await upgradedInstallation();
    const before = await schemaSnapshot(url);
    const digests = await tableDigests(url, before);
    const marker = await installReservedEmailModule(modules);
    const storage = await moduleStorageDigest(modules);

    const preflight = upgradePreflight(modules);
    expect(preflight.status).toBe(1);
    expect(preflight.stdout).not.toContain("passed");
    expect(preflight.stderr).toContain(
      "[MODULE_ID_RESERVED] email (id): Module ID email is reserved for the platform's own pages and routes.",
    );
    // Sanitized like every operator command: no stack, and no path of the operator's machine.
    expect(preflight.stderr).not.toMatch(/^\s+at /mu);
    expect(preflight.stderr).not.toContain(modules);

    // The preflight is read-only: the module's code never ran, module storage and every row are as
    // they were, so the earlier release keeps running on them while the operator decides.
    await expect(readFile(marker)).rejects.toThrow();
    expect(await moduleStorageDigest(modules)).toBe(storage);
    expect(await tableDigests(url, before)).toEqual(digests);

    // What the preflight predicts: this release's API refuses the same module, before importing its
    // code or writing a row. The preflight exists so an operator learns it before step 5, not at it.
    const error = await refusedStart(url, modules);
    expect(error.issues.map((issue) => [issue.code, issue.moduleId])).toEqual([
      ["MODULE_ID_RESERVED", "email"],
    ]);
    await expect(readFile(marker)).rejects.toThrow();
    expect(await tableDigests(url, before)).toEqual(digests);
  });
});
