import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  coreEncryptionDomain,
  createEncryptionService,
  createLocalKeyProvider,
  ledgerFileFor,
  moduleEncryptionDomain,
  Protected,
} from "@ekklesia/core/encryption";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { startApi } from "../src/server.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * The API and platform encryption's root key (ADR 0081 §4 and §13; plan task 50), with the real API,
 * PostgreSQL, and the host's own root key command: an API whose root key is missing or wrong still
 * starts and serves everything that needs no encryption, says so once in its log and in the audit log,
 * and never makes a key. And nothing the API's process writes to its log carries an encrypted value.
 */

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const dashboardOrigin = "http://dashboard.localhost:5173";
const databaseName = `ekk_encryption_${randomBytes(6).toString("hex")}`;
const directories: string[] = [];

async function privateDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-encryption-api-"));
  await chmod(directory, 0o700);
  directories.push(directory);
  return directory;
}

async function query<T>(url: string, text: string): Promise<T[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Runs a Node program with the given environment alone, and returns everything it wrote. */
function run(args: readonly string[], env: Readonly<Record<string, string>>) {
  return new Promise<{ code: number | null; output: string }>((resolve) => {
    const spawned = spawn(process.execPath, args, {
      env: { PATH: process.env.PATH ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [spawned.stdout, spawned.stderr]) {
      stream.on("data", (chunk) => {
        output += chunk;
      });
    }
    spawned.on("close", (code) => resolve({ code, output }));
  });
}

async function reservePort(): Promise<number> {
  const { createServer } = await import("node:net");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

afterAll(async () => {
  await dropRestrictedDatabase(databaseName).catch(() => undefined);
  for (const directory of directories) await rm(directory, { force: true, recursive: true });
}, 120_000);

describe.sequential("starting the API without a usable root key", () => {
  let url: string;
  let keys: string;

  beforeAll(async () => {
    url = (await createRestrictedDatabase(databaseName)).runtimeUrl;
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory: path.join(repositoryRoot, "core", "drizzle"),
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: await privateDirectory(),
        platformVersion: "0.1.0",
      },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
    await assertRestrictedRuntime(url);
    keys = await privateDirectory();
  }, 180_000);

  /** Where the root key's file was put aside. */
  let aside: string;

  /** Starts the API, checks that what needs no encryption works, and returns its log. */
  const startAndUse = async (encryptionKeyDirectory: string | undefined): Promise<string> => {
    const port = await reservePort();
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...line: unknown[]) => {
      lines.push(line.join(" "));
    });
    const origin = `http://127.0.0.1:${port}`;
    const api = await startApi(
      createApiRuntimeConfig(
        {
          databaseUrl: url,
          host: "127.0.0.1",
          identity: {
            baseUrl: origin,
            dashboardOrigin,
            publicSignupEnabled: false,
            secret: randomBytes(32).toString("base64url"),
            trustedOrigins: [dashboardOrigin],
          },
          port,
        },
        { environment: "development" },
      ),
      { encryptionKeyDirectory },
    );
    try {
      expect((await fetch(`${origin}/api/v1/health/live`)).status).toBe(200);
      expect((await fetch(`${origin}/api/v1/health/ready`)).status).toBe(200);
      const presentation = await fetch(`${origin}/api/v1/installation/presentation`);
      expect(presentation.status).toBe(200);
      expect(await presentation.json()).toMatchObject({ name: null });
    } finally {
      await api.shutdown();
      spy.mockRestore();
    }
    return lines.join("\n");
  };

  const unavailableRecords = () =>
    query<{ outcome: string; reason_code: string }>(
      url,
      `SELECT outcome, reason_code FROM ekklesia_core_security_audit
        WHERE action = 'encryption.key.unavailable' ORDER BY position`,
    );

  it("starts with none configured and none created, as every installation does today", async () => {
    const log = await startAndUse(undefined);
    expect(log).toContain("Encryption has no root key, and nothing is encrypted (ADR 0081).");
    expect(log).not.toContain("ENCRYPTION_UNAVAILABLE");
    expect(await unavailableRecords()).toEqual([]);
  });

  it("starts with the key in place, once its host command made it", async () => {
    const created = await run(
      [
        path.join(repositoryRoot, "core", "dist", "cli", "encryption-root-key.js"),
        "create",
        "--operator",
        "ops",
      ],
      { DATABASE_URL: url, EKKLESIA_ENCRYPTION_KEY_DIR: keys, NODE_ENV: "development" },
    );
    expect(created.code, created.output).toBe(0);
    expect(await startAndUse(keys)).toContain(
      "Encryption is available: the root key and the destroyed-key ledger are in place, and every domain's key verifies (ADR 0081).",
    );
  });

  it("starts with one domain's key damaged, says so, and leaves the others usable", async () => {
    const place = { field: "note", recordId: "1" };
    const [notes, contact] = [
      coreEncryptionDomain("audit.notes", "sensitive"),
      moduleEncryptionDomain("people", "person.contact", "personal"),
    ];
    const service = createEncryptionService({
      connect: async () => {
        const client = new Client({ connectionString: url });
        await client.connect();
        return client;
      },
      environment: "development",
      ledger: ledgerFileFor(keys),
      provider: createLocalKeyProvider(keys),
    });
    const kept = await service.seal({ ...place, domain: notes, value: "kept" });
    await service.seal({ ...place, domain: contact, value: "lost" });
    const damagedLines = (log: string) =>
      log.split("\n").filter((line) => line.includes("ENCRYPTION_KEY_DAMAGED"));
    expect(damagedLines(await startAndUse(keys))).toEqual([]);

    // One byte of the check value changed: the key itself still unwraps.
    const change = (from: string, to: string) =>
      query(
        ownerUrlFor(url),
        `UPDATE ekklesia_core_key SET check_value = overlay(check_value placing
           CASE WHEN substr(check_value, 30, 1) = '${from}' THEN '${to}' ELSE '${from}' END from 30 for 1)
          WHERE purpose = 'domain' AND domain = 'person.contact'`,
      );
    await change("A", "B");
    const log = await startAndUse(keys);
    expect(damagedLines(log)).toEqual([
      "[ENCRYPTION_KEY_DAMAGED] The root key is in place, but the keys of 1 encryption domain are damaged, and that data cannot be read or written. Everything else works. Run Doctor.",
    ]);
    expect(log).not.toContain("ENCRYPTION_UNAVAILABLE");
    expect(log).not.toContain("person.contact");
    expect(await unavailableRecords()).toEqual([{ outcome: "failed", reason_code: "key-corrupt" }]);
    const opened = await service.open({ ...place, domain: notes, envelope: kept });
    expect(opened instanceof Protected && opened.reveal()).toBe("kept");
  });

  it("starts with the key missing, unreadable, or another's, and makes none", async () => {
    const file = path.join(keys, "root-1.key");
    aside = path.join(await privateDirectory(), "kept");
    await rename(file, aside);
    expect(await startAndUse(keys)).toContain(
      "[ENCRYPTION_UNAVAILABLE] Encrypted data cannot be read or written (root-missing). Everything else works. Run Doctor.",
    );
    expect(await readdir(keys)).toEqual(["destroyed-keys.ledger"]);

    expect(await startAndUse(undefined)).toContain("(not-configured)");

    const bad = await startAndUse("relative/keys");
    expect(bad).toContain("(provider-unavailable)");
    expect(bad).not.toContain("relative/keys");

    // The key of another installation, whole and well formed.
    const other = await privateDirectory();
    const { formatRootKeyFile } = await import(
      pathToFileURL(path.join(repositoryRoot, "core", "dist", "encryption", "root-key-file.js"))
        .href
    );
    await writeFile(path.join(other, "root-1.key"), formatRootKeyFile(1, randomBytes(32)), {
      mode: 0o600,
    });
    expect(await startAndUse(other)).toContain("(root-mismatch)");

    expect((await unavailableRecords()).slice(1)).toEqual(
      ["root-missing", "not-configured", "provider-unavailable", "root-mismatch"].map((reason) => ({
        outcome: "failed",
        reason_code: reason,
      })),
    );
    expect(
      await query(
        url,
        "SELECT purpose, count(*)::int AS n FROM ekklesia_core_key GROUP BY 1 ORDER BY 1",
      ),
    ).toEqual([
      { n: 2, purpose: "data" },
      { n: 3, purpose: "domain" },
      { n: 1, purpose: "lookup" },
      { n: 1, purpose: "root" },
    ]);
  }, 60_000);

  it("starts with the ledger of destroyed keys lost, and makes none", async () => {
    const whole = await privateDirectory();
    await rename(aside, path.join(whole, "root-1.key"));
    expect(await startAndUse(whole)).toContain(
      "[ENCRYPTION_UNAVAILABLE] Encrypted data cannot be read or written (ledger-missing). Everything else works. Run Doctor.",
    );
    expect(await readdir(whole)).toEqual(["root-1.key"]);
    expect(
      await query(
        url,
        "SELECT reason_code FROM ekklesia_core_security_audit WHERE action = 'encryption.ledger.rollback'",
      ),
    ).toEqual([{ reason_code: "ledger-missing" }]);
  });

  it("keeps an encrypted value out of everything the API's process logs", async () => {
    const envelope = `ekx1.3f8e8f4e-6f0b-4b0e-9a55-0a4f6f1f2d11.${"A".repeat(16)}.${"B".repeat(40)}`;
    const program = `
      import { main } from ${JSON.stringify(
        pathToFileURL(path.join(repositoryRoot, "apps", "api", "dist", "server.js")).href,
      )};
      // Refused for want of any configuration, after it guarded the log.
      await main().then(() => process.exit(3), () => undefined);
      console.log("out ${envelope}");
      console.error(new Error("err ${envelope}"));
      process.stderr.write(Buffer.from("raw ${envelope}\\n"));
      for (const piece of ["cut ek", "x1.3f8e8f4e-6f0b", ...${JSON.stringify([...envelope.slice(21)])}, " whole\\n"]) {
        process.stdout.write(piece);
      }
    `;
    const { code, output } = await run(["--input-type=module", "--eval", program], {});
    expect(code, output).toBe(0);
    expect(output).toContain("out [protected]");
    expect(output).toContain("err [protected]");
    expect(output).toContain("raw [protected]");
    expect(output).toContain("cut ek[protected] whole");
    expect(output).not.toContain("ekx1.");
  });
});
