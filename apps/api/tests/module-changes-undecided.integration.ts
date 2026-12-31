import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type EkklesiaUserId, type ModuleId, parsePermissionId } from "@ekklesia/contracts";
import {
  acceptPermissionExpansions,
  createModuleRelationshipGrants,
  createRelationshipGrantWriter,
} from "@ekklesia/core/authorization";
import { createValidatedPostgresPool, moduleLoginRoleName } from "@ekklesia/core/database";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import {
  composeObservedPermissions,
  createModuleDatabaseExecutor,
  discoverModules,
} from "@ekklesia/core/modules";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  moduleUrlFor,
  ownerUrlFor,
  privilegesFor,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/**
 * What a new version of a module does as it starts, while the change it came with is not decided
 * (ADR 0143 §6), with the real API as a process of its own on real PostgreSQL. The version writes its
 * own tables and another module's, replaces and deletes files that were there, gives one Account access
 * and takes another's away, and has work of its own that reaches an outside service.
 *
 * The API is cut off as by a power failure and starts again by itself; is stopped, as when the change is
 * undone; and starts once more, and this time the change is decided. Putting the tables back is
 * core/tests/module-tables.integration.ts's subject, and the installer's part scripts/test-installer.sh's.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const versions = { moduleSdkVersion: "0.2.12", platformVersion: "0.2.12" } as const;
const READ = parsePermissionId("trial.notes.read");
const ada = "u_ada" as EkklesiaUserId;
const sam = "u_sam" as EkklesiaUserId;

let name = "";
let scratch = "";
let modulesDirectory = "";
let runtimeUrl = "";
let admin: Client;
let owner: Client;
let outside: Server;
let api: ChildProcess | undefined;
/** Object storage, `<bucket>/<key>` each, and what the outside service was asked. */
const files = new Map<string, string>();
const heard: string[] = [];

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );
const closed = () => path.join(scratch, "requests", "told", "closed");
const started = () => path.join(scratch, "requests", "asked", "started");
const outsidePort = () => (outside.address() as AddressInfo).port;

/** An installed module of plain JavaScript, whose hooks are given. */
async function writeModule(
  id: string,
  hooks: string,
  declared: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const directory = path.join(modulesDirectory, id);
  await mkdir(path.join(directory, "dist/server"), { recursive: true });
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({
      ekklesia: { layer: "module" },
      name: `@test/module-${id}`,
      type: "module",
      version: "0.1.0",
    }),
  );
  await writeFile(
    path.join(directory, "ekklesia.module.json"),
    JSON.stringify({
      compatibility: { moduleSdk: ">=0.2.12 <0.3.0", platform: ">=0.2.12 <0.3.0" },
      database: { abi: 1 },
      entrypoints: { server: "./dist/server/index.js" },
      id,
      manifestVersion: 10,
      name: id,
      permissions: [],
      version: "0.1.0",
      ...declared,
    }),
  );
  await writeFile(
    path.join(directory, "dist/server/index.js"),
    `let database;
     export default { database: { abi: 1 }, id: "${id}", version: "0.1.0", ${hooks} };`,
  );
}

const TRIAL = {
  dependencies: {
    capabilities: { required: { "neighbour.log": "^1.0.0" } },
    modules: { required: { neighbour: "^0.1.0" } },
  },
  permissions: [
    {
      baseline: "restricted",
      description: "Read notes.",
      id: READ,
      protection: "internal",
      relationshipGrantable: true,
    },
  ],
  storage: { buckets: [{ id: "files", protection: "internal" }] },
};

/** The new version: none of what it begins here is awaited but its own tables' part. */
const candidate = () => `
  async start({ capabilities, services, storage, whenOpen }) {
    const { database, relationshipGrants } = services;
    await database.query({ text: "UPDATE trial_notes SET body = body || ', started'", values: [] });
    await capabilities.resolve("neighbour.log").implementation.write("trial started");
    const files = storage.bucket("files");
    const text = (value) => new TextEncoder().encode(value);
    void files.put("picture", text("new"), { contentType: "text/plain" });
    void files.delete("leaving");
    void database.transaction((tx) => relationshipGrants.revoke(tx, { sourceRef: "member:ada" }));
    void database.transaction((tx) => relationshipGrants.grant(tx, {
      account: "${sam}", permission: "${READ}", sourceRef: "member:sam" }));
    const remind = () => fetch("http://127.0.0.1:${outsidePort()}/outside/reminders", { method: "POST" });
    whenOpen(async () => {
      await remind();
      setInterval(remind, 200).unref();
    });
  }`;

/** The API as the image starts it, until every module has started or, with the door open, it answers. */
async function startTheApi(port: number): Promise<{ readonly said: () => string }> {
  let said = "";
  const child = spawn(process.execPath, [path.join(repositoryRoot, "apps/api/dist/server.js")], {
    env: {
      ...process.env,
      DATABASE_URL: runtimeUrl,
      EKKLESIA_API_HOST: "127.0.0.1",
      EKKLESIA_API_PORT: String(port),
      EKKLESIA_DASHBOARD_ORIGIN: `http://127.0.0.1:${port}`,
      EKKLESIA_IDENTITY_BASE_URL: `http://127.0.0.1:${port}`,
      EKKLESIA_IDENTITY_SECRET: "integration-test-secret-0123456789abcdefgh",
      EKKLESIA_IDENTITY_TRUSTED_ORIGINS: `http://127.0.0.1:${port}`,
      EKKLESIA_MODULE_DATABASE_SECRET: restrictedDatabaseFor(runtimeUrl).moduleDatabaseSecret,
      EKKLESIA_MODULES_DIR: modulesDirectory,
      EKKLESIA_MODULE_REQUESTS_DIR: path.join(scratch, "requests"),
      NODE_ENV: "development",
      S3_ACCESS_KEY: "test",
      S3_ENDPOINT: `http://127.0.0.1:${outsidePort()}`,
      S3_FORCE_PATH_STYLE: "true",
      S3_REGION: "us-east-1",
      S3_SECRET_KEY: "test-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk: Buffer) => {
    said += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    said += chunk.toString("utf8");
  });
  api = child;
  const waits = await exists(closed());
  for (const giveUp = Date.now() + 60_000; ; ) {
    if (child.exitCode !== null || Date.now() > giveUp) {
      throw new Error(`the API did not start: ${said}`);
    }
    if (waits ? await exists(started()) : await answers(port)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { said: () => said };
}

async function endTheApi(signal: "SIGKILL" | "SIGTERM"): Promise<void> {
  const child = api;
  if (child === undefined || child.exitCode !== null) return;
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.kill(signal);
  await ended;
  api = undefined;
}

const answers = (port: number) =>
  fetch(`http://127.0.0.1:${port}/api/v1/health/live`).then(
    (response) => response.status === 200,
    () => false,
  );

/** What the new version changes beyond tables that a change that is undone puts back. */
async function elsewhere() {
  const grants = await admin.query<{ user_id: string }>(
    "SELECT user_id FROM ekklesia_core_grant WHERE source_kind = 'relationship' AND revoked_at IS NULL ORDER BY user_id",
  );
  return {
    files: [...files].map(([key, body]) => `${key.slice(key.indexOf("/") + 1)}: ${body}`).sort(),
    grants: grants.rows.map((row) => row.user_id),
    heard: heard.length,
  };
}

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-undecided-"));
  modulesDirectory = path.join(scratch, "modules");
  for (const directory of ["modules", "none", "requests/asked", "requests/told"]) {
    await mkdir(path.join(scratch, directory), { recursive: true });
  }
  outside = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const key = decodeURIComponent((request.url ?? "").split("?")[0] ?? "").slice(1);
      if (key.startsWith("outside/")) {
        heard.push(`${request.method} /${key}`);
        response.writeHead(204).end();
      } else if (!/\/./u.test(key)) {
        // A bucket of its own, which is there.
        response.writeHead(200).end();
      } else if (request.method === "PUT") {
        files.set(key, Buffer.concat(chunks).toString("utf8"));
        response.writeHead(200, { etag: '"1"' }).end();
      } else if (request.method === "DELETE") {
        files.delete(key);
        response.writeHead(204).end();
      } else {
        response.writeHead(files.has(key) ? 200 : 404).end();
      }
    });
  });
  await new Promise<void>((resolve) => outside.listen(0, "127.0.0.1", resolve));

  name = `ekk_undecided_${process.pid}_${randomBytes(3).toString("hex")}`;
  runtimeUrl = (await createRestrictedDatabase(name, ["trial_", "neighbour_"])).runtimeUrl;
  await applyModuleMigrations({
    aggregate: await discoverAllMigrations({
      coreMigrationsDirectory: path.join(repositoryRoot, "core", "drizzle"),
      moduleDiscovery: { ...versions, modulesDirectory: path.join(scratch, "none") },
    }),
    database: createPostgresMigrationDatabase(ownerUrlFor(runtimeUrl)),
    privileges: privilegesFor(runtimeUrl, ["trial_", "neighbour_"]),
  });
  await assertRestrictedRuntime(runtimeUrl);
  admin = new Client({ connectionString: runtimeUrl });
  admin.on("error", () => undefined);
  await admin.connect();
  for (const id of [ada, sam]) {
    await admin.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Member', $2, true, now(), now())`,
      [id, `${id}@example.test`],
    );
  }
  // The modules' own tables, as their migrations would make them, with its login's rights.
  owner = new Client({ connectionString: ownerUrlFor(runtimeUrl) });
  owner.on("error", () => undefined);
  await owner.connect();
  await owner.query(
    `CREATE TABLE trial_notes (body text); CREATE TABLE neighbour_log (line text);
     GRANT SELECT, INSERT, UPDATE, DELETE ON trial_notes TO "${moduleLoginRoleName(name, "trial")}";
     GRANT SELECT, INSERT, UPDATE, DELETE ON neighbour_log TO "${moduleLoginRoleName(name, "neighbour")}"`,
  );
  await owner.query("INSERT INTO trial_notes VALUES ('kept')");

  // The version before, started once: it stores two files, which nothing holds on such a start; its
  // permission is known; a person accepts what it asks for; and Ada has access through it.
  await writeModule(
    "neighbour",
    `register({ capabilities }) {
       capabilities.provide("neighbour.log", {
         write: (line) => database.query({ text: "INSERT INTO neighbour_log VALUES ($1)", values: [line] }),
       });
     },
     start({ services }) { database = services.database; }`,
    { capabilities: [{ id: "neighbour.log", version: "1.0.0" }] },
  );
  await writeModule(
    "trial",
    `async start({ storage }) {
       for (const key of ["picture", "leaving"]) {
         await storage.bucket("files").put(key, new TextEncoder().encode("old"), { contentType: "text/plain" });
       }
     }`,
    TRIAL,
  );
  await startTheApi(await freePort());
  await endTheApi("SIGTERM");
  await acceptPermissionExpansions(owner, {
    observed: composeObservedPermissions(await discoverModules({ ...versions, modulesDirectory })),
    permissionIds: [READ],
  });
  const { pool, close } = createValidatedPostgresPool(moduleUrlFor(runtimeUrl, "trial"));
  const grants = createModuleRelationshipGrants({
    moduleId: "trial" as ModuleId,
    writer: createRelationshipGrantWriter({ access: "logins" }),
  });
  await createModuleDatabaseExecutor(pool, { moduleId: "trial" as ModuleId }).transaction((tx) =>
    grants.grant(tx, { account: ada, permission: READ, sourceRef: "member:ada" }),
  );
  await close();
}, 180_000);

afterAll(async () => {
  await endTheApi("SIGKILL");
  await admin?.end().catch(() => undefined);
  await owner?.end().catch(() => undefined);
  await new Promise((resolve) => outside.close(resolve));
  await dropRestrictedDatabase(name).catch(() => undefined);
  await rm(scratch, { force: true, recursive: true });
}, 120_000);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Long enough for whatever is not held to have happened. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 500));
const lines = async (table: string, column: string) =>
  (await owner.query<{ line: string }>(`SELECT ${column} AS line FROM ${table}`)).rows.map(
    (row) => row.line,
  );

describe("a module's new version, while its change is not decided (ADR 0143 §6)", () => {
  const BEFORE = { files: ["leaving: old", "picture: old"], grants: [ada], heard: 0 };
  let port = 0;

  it("starts and writes modules' own tables, and changes nothing else", async () => {
    expect(await elsewhere()).toEqual(BEFORE);
    await writeModule("trial", candidate(), TRIAL);
    await writeFile(closed(), "closed\n");
    port = await freePort();
    await startTheApi(port);
    await aWhile();
    expect(await lines("trial_notes", "body")).toEqual(["kept, started"]);
    expect(await lines("neighbour_log", "line")).toEqual(["trial started"]);
    expect(await elsewhere()).toEqual(BEFORE);
    expect(await answers(port)).toBe(false);
  }, 90_000);

  it("changes nothing else either when it is cut off and starts again by itself", async () => {
    await endTheApi("SIGKILL");
    await rm(started());
    await startTheApi(port);
    await aWhile();
    expect(await elsewhere()).toEqual(BEFORE);
    expect(await answers(port)).toBe(false);
  }, 90_000);

  it("never does it when the change is undone", async () => {
    await endTheApi("SIGTERM");
    await rm(started());
    await aWhile();
    expect(await elsewhere()).toEqual(BEFORE);
  }, 90_000);

  it("does all of it, once, when the change is decided, and goes on working", async () => {
    const { said } = await startTheApi(port);
    await rm(closed());
    await vi.waitFor(
      async () => {
        expect(await elsewhere(), said()).toMatchObject({ files: ["picture: new"], grants: [sam] });
        expect(heard.length, said()).toBeGreaterThan(2);
        expect(await answers(port), said()).toBe(true);
      },
      { interval: 100, timeout: 30_000 },
    );
    expect(new Set(heard)).toEqual(new Set(["POST /outside/reminders"]));
    await endTheApi("SIGTERM");
  }, 90_000);
});
