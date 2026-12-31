import { randomBytes } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { CORE_PERMISSION_DECLARATIONS } from "@ekklesia/core/authorization";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Pool } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import { provisionInstalledModules } from "./support/installed-modules.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  modulePrefixesOf,
  type RestrictedDatabase,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/**
 * ADR 0087 §3 with the real API: an image started ahead of migration 0018 still starts and is ready,
 * logs one sanitized line, and records the permission records once the migration is applied, without
 * a restart. And ADR 0143 §6: a start whose modules don't all start, or whose change of modules isn't decided to
 * stay, takes nobody's access away.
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

async function reservePort(): Promise<number> {
  const { createServer } = await import("node:net");
  const server = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function migrate(
  restricted: RestrictedDatabase,
  modulesDirectory: string,
  upTo = Number.MAX_SAFE_INTEGER,
): Promise<void> {
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: { moduleSdkVersion: "0.1.0", modulesDirectory, platformVersion: "0.1.0" },
  });
  await applyModuleMigrations({
    aggregate: { ...aggregate, migrations: aggregate.migrations.slice(0, upTo) },
    database: createPostgresMigrationDatabase(restricted.ownerUrl),
    privileges: migrationPrivileges(restricted, modulePrefixesOf(aggregate)),
  });
}

describe("an API started ahead of migration 0018 (ADR 0087 §3)", () => {
  it("starts and is ready, then records the permission records once 0018 is applied", async () => {
    const name = `ekk_early18_${process.pid}_${randomBytes(3).toString("hex")}`;
    databases.add(name);
    const restricted = await createRestrictedDatabase(name);
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-early-18-modules-"));
    const lines: string[] = [];
    const logged = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    let api: RunningApi | undefined;
    const pool = new Pool({ connectionString: restricted.runtimeUrl });
    try {
      // Every migration but 0018.
      await migrate(restricted, modules, 18);
      const port = await reservePort();
      const origin = `http://127.0.0.1:${port}`;
      api = await startApi(
        createApiRuntimeConfig(
          {
            databaseUrl: restricted.runtimeUrl,
            moduleDatabaseSecret: restrictedDatabaseFor(restricted.runtimeUrl).moduleDatabaseSecret,
            host: "127.0.0.1",
            identity: {
              baseUrl: origin,
              dashboardOrigin: origin,
              publicSignupEnabled: false,
              secret: "integration-test-secret-0123456789abcdefgh",
              trustedOrigins: [origin],
            },
            port,
          },
          { environment: "development" },
        ),
        { modulesDirectoryOverride: modules },
      );
      expect((await fetch(`${origin}/api/v1/health/ready`)).status).toBe(200);
      // Nothing else speaks of what the comparison writes, the installed scope types included.
      expect(lines.filter((line) => /scope type/iu.test(line))).toEqual([]);
      const comparison = lines.filter((line) => line.includes("permission records"));
      expect(comparison).toHaveLength(1);
      // Sanitized: no SQL, no driver message, no relation name.
      expect(comparison[0]).not.toMatch(/relation|does not exist|select|lock table/iu);

      // Applied while the API runs: its retry records them, with no restart.
      await migrate(restricted, modules);
      await assertRestrictedRuntime(restricted.runtimeUrl);
      let count = 0;
      for (let tries = 0; tries < 80 && count === 0; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const result = await pool.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM ekklesia_core_permission_record",
        );
        count = Number(result.rows[0]?.count);
      }
      expect(count).toBe(CORE_PERMISSION_DECLARATIONS.length);
      expect((await fetch(`${origin}/api/v1/health/ready`)).status).toBe(200);
    } finally {
      await api?.shutdown().catch(() => undefined);
      logged.mockRestore();
      await pool.end();
      await rm(modules, { force: true, recursive: true });
    }
  }, 120_000);
});

/**
 * A modules directory of its own, since this process imports a server's file once, with a module that
 * declares `permissions`, and `scopeType`, whose server throws at registration unless `starts`.
 */
async function modulesWith(
  root: string,
  permissions: readonly string[],
  {
    scopeType,
    starts,
    version,
  }: { readonly scopeType: string; readonly starts: boolean; readonly version: string },
): Promise<string> {
  const modulesDirectory = path.join(root, version);
  const moduleDirectory = path.join(modulesDirectory, "people");
  await mkdir(path.join(moduleDirectory, "dist/server"), { recursive: true });
  await Promise.all([
    writeFile(
      path.join(moduleDirectory, "package.json"),
      JSON.stringify({
        ekklesia: { layer: "module" },
        name: "@test/module-people",
        type: "module",
        version,
      }),
    ),
    writeFile(
      path.join(moduleDirectory, "ekklesia.module.json"),
      JSON.stringify({
        compatibility: { moduleSdk: ">=0.2.9 <0.3.0", platform: ">=0.2.10 <0.3.0" },
        entrypoints: { server: "./dist/server/index.js" },
        id: "people",
        manifestVersion: 10,
        name: "People",
        permissions: permissions.map((id) => ({
          baseline: "restricted",
          description: `Allows ${id}.`,
          id,
          protection: "internal",
        })),
        scopeTypes: [{ description: "Some people.", id: scopeType }],
        version,
      }),
    ),
    writeFile(
      path.join(moduleDirectory, "dist/server/index.js"),
      `export default { id: "people", version: ${JSON.stringify(version)}, register({ scopes }) {${
        starts ? "" : ' throw new Error("not today");'
      }
         scopes.directory(${JSON.stringify(scopeType)}, {
           labels: ({ scopes }) => scopes.map(() => ({ label: "Some" })),
         });
       } };`,
    ),
  ]);
  return modulesDirectory;
}

describe("a start whose module doesn't start, or may not stay (ADR 0143 §6)", () => {
  it("records a new permission, and what a module no longer declares only once the change stays", async () => {
    const name = `ekk_failstart_${process.pid}_${randomBytes(3).toString("hex")}`;
    databases.add(name);
    const restricted = await createRestrictedDatabase(name);
    const root = await mkdtemp(path.join(tmpdir(), "ekklesia-failed-start-modules-"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const pool = new Pool({ connectionString: restricted.runtimeUrl });
    const start = async (modules: string, moduleRequestsDirectory?: string) => {
      const port = await reservePort();
      const origin = `http://127.0.0.1:${port}`;
      await provisionInstalledModules(restricted.runtimeUrl, modules);
      return startApi(
        createApiRuntimeConfig(
          {
            databaseUrl: restricted.runtimeUrl,
            moduleDatabaseSecret: restrictedDatabaseFor(restricted.runtimeUrl).moduleDatabaseSecret,
            host: "127.0.0.1",
            identity: {
              baseUrl: origin,
              dashboardOrigin: origin,
              publicSignupEnabled: false,
              secret: "integration-test-secret-0123456789abcdefgh",
              trustedOrigins: [origin],
            },
            port,
          },
          { environment: "development" },
        ),
        { moduleRequestsDirectory, modulesDirectoryOverride: modules },
      );
    };
    const states = async () =>
      Object.fromEntries(
        (
          await pool.query<{ permission_id: string; state: string }>(
            `SELECT permission_id, state FROM ekklesia_core_permission_record
              WHERE module_id = 'people' ORDER BY permission_id`,
          )
        ).rows.map((row) => [row.permission_id, row.state]),
      );
    // What a module's relationship grant is checked against in the database (ADR 0153 §4).
    const scopeTypes = async () =>
      (
        await pool.query<{ scope_type: string }>(
          "SELECT scope_type FROM ekklesia_core_installed_scope_type ORDER BY scope_type",
        )
      ).rows.map((row) => row.scope_type);
    try {
      await mkdir(path.join(root, "none"));
      await migrate(restricted, path.join(root, "none"));
      const first = await modulesWith(root, ["people.notes", "people.read"], {
        scopeType: "people.team",
        starts: true,
        version: "1.0.0",
      });
      await (await start(first)).shutdown();
      expect(await states()).toEqual({ "people.notes": "active", "people.read": "active" });
      expect(await scopeTypes()).toEqual(["people.team"]);

      // An update that no longer declares people.notes, and never comes up.
      const next = ["people.read", "people.write"];
      const broken = await modulesWith(root, next, {
        scopeType: "people.group",
        starts: false,
        version: "2.0.0",
      });
      await expect(start(broken)).rejects.toThrow();
      // The scope types are of what this start found, and were there before its module started. The
      // start that undoes it writes its own again.
      expect(await scopeTypes()).toEqual(["people.group"]);
      expect(await states()).toEqual({
        "people.notes": "active",
        "people.read": "active",
        "people.write": "active",
      });

      // One that comes up and isn't decided to stay yet (ADR 0143 §5): the same.
      const requests = path.join(root, "module-requests");
      await Promise.all(
        ["asked", "told"].map((part) => mkdir(path.join(requests, part), { recursive: true })),
      );
      await writeFile(path.join(requests, "told", "closed"), "closed\n");
      const undecided = start(
        await modulesWith(root, next, {
          scopeType: "people.team",
          starts: true,
          version: "2.0.1",
        }),
        requests,
      );
      await vi.waitFor(() => access(path.join(requests, "asked", "started")), 30_000);
      expect(await states()).toMatchObject({ "people.notes": "active" });
      expect(await scopeTypes()).toEqual(["people.team"]);

      // Once it does: recorded before the API answers.
      await rm(path.join(requests, "told", "closed"));
      const running = await undecided;
      expect(await states()).toEqual({
        "people.notes": "dormant",
        "people.read": "active",
        "people.write": "active",
      });
      await running.shutdown();

      // Removed: no installed module owns its type any more.
      await (await start(path.join(root, "none"))).shutdown();
      expect(await scopeTypes()).toEqual([]);
    } finally {
      logged.mockRestore();
      await pool.end();
      await rm(root, { force: true, recursive: true });
    }
  }, 120_000);
});
