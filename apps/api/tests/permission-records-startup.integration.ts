import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  migrationPrivileges,
  modulePrefixesOf,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * ADR 0087 §3 with the real API: an image started ahead of migration 0018 still starts and is ready,
 * logs one sanitized line, and records the permission records once the migration is applied, without
 * a restart.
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
