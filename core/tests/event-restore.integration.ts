import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type {
  AccountEventHandler,
  AccountEventType,
  AccountReconciler,
  ModuleDatabaseExecutor,
} from "@ekklesia/contracts";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { checkSecurityAuditIntegrity, isEventLogIntegrityProblem } from "../src/audit/index.js";
import {
  createDatabaseProvisioningSql,
  createPrivilegeReconciliationSql,
  createValidatedPostgresPool,
  databaseRoleNames,
  moduleDatabasePassword,
  moduleLoginRoleName,
} from "../src/database/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  type AccountEventSubscription,
  createAccountStatusLookup,
  createModuleDatabaseExecutor,
  startAccountEventDispatcher,
  startModuleRuntime,
} from "../src/modules/index.js";
import { ciDockerLabel } from "./support/ci-docker-label.js";
import { assertRestrictedRuntime } from "./support/restricted-database.js";

/**
 * ADR 0075 slice 3's restore tests, on **real** clusters (plan task 11): a `pg_dump` of a database
 * with active consumers, a deferred stream, and events not yet delivered, restored into a **new**
 * PostgreSQL container, and the two cases that must never be mistaken for one: a dump and restore on
 * the same cluster, and a physical copy of the data directory. The template module's worked example
 * is one of the consumers, so its "exactly once across a fresh-cluster restore" is proven here too.
 *
 * This suite starts its own disposable PostgreSQL containers, as `database-tls.integration.ts` does,
 * with their own bootstrap superusers, used only to provision, dump, and restore. Every delivery and
 * every probe runs as each database's restricted runtime role (`assertRestrictedRuntime`).
 */

const run = promisify(execFile);
const image = "postgres:18.4-alpine3.24";
const instance = randomBytes(4).toString("hex");
const network = `ekklesia-event-restore-net-${instance}`;
const jobContainer = (process.env.EKKLESIA_TEST_JOB_CONTAINER ?? "").trim();
const containerized = jobContainer !== "";
const adminUser = "ekk_restore_admin";
const adminPassword = `restore-${randomBytes(12).toString("hex")}`;
const databaseName = `ekk_restore_${instance}`;
const prefixes = ["example_", "probe_"];
const roles = databaseRoleNames(databaseName);
const ownerPassword = `owner-${randomBytes(12).toString("hex")}`;
const runtimePassword = `runtime-${randomBytes(12).toString("hex")}`;
const sealerPassword = `sealer-${randomBytes(12).toString("hex")}`;
const moduleDatabaseSecret = randomBytes(32).toString("hex");

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const templateModule = path.join(repositoryRoot, "templates", "module");
const versions = { moduleSdkVersion: "0.2.15", platformVersion: "0.2.15" } as const;

const containers: string[] = [];
const volumes: string[] = [];
let networkCreated = false;
let jobAttached = false;
let scratch: string | undefined;

async function docker(args: readonly string[]): Promise<string> {
  const { stdout } = await run("docker", [...args], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

interface Cluster {
  readonly container: string;
  readonly host: string;
  readonly port: number;
  url(user: string, password: string): string;
}

/** Starts a disposable cluster on its own volume, reachable from this process either way the
 * integration job runs (on the host, or inside a job container joined to the suite's network). */
async function startCluster(label: string, volume: string): Promise<Cluster> {
  const container = `ekklesia-event-restore-${label}-${instance}`;
  await docker([
    "run",
    "-d",
    ...ciDockerLabel(),
    "--name",
    container,
    ...(containerized ? ["--network", network] : ["-p", "127.0.0.1::5432"]),
    "-v",
    `${volume}:/var/lib/postgresql`,
    "-e",
    `POSTGRES_USER=${adminUser}`,
    "-e",
    `POSTGRES_PASSWORD=${adminPassword}`,
    "-e",
    "POSTGRES_DB=postgres",
    image,
  ]);
  containers.push(container);
  let host = container;
  let port = 5432;
  if (!containerized) {
    const published = await docker(["port", container, "5432"]);
    const match = /^127\.0\.0\.1:(\d+)$/u.exec(published.split("\n")[0]?.trim() ?? "");
    if (!match) {
      throw new Error("The disposable cluster's port is not bound to loopback.");
    }
    host = "127.0.0.1";
    port = Number(match[1]);
  }
  const cluster: Cluster = {
    container,
    host,
    port,
    url: (user, password) =>
      `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${databaseName}`,
  };
  const deadline = Date.now() + 90_000;
  for (;;) {
    const client = new Client({
      host,
      port,
      user: adminUser,
      password: adminPassword,
      database: "postgres",
      connectionTimeoutMillis: 3_000,
    });
    client.on("error", () => undefined);
    try {
      await client.connect();
      await client.query("SELECT 1");
      await client.end();
      // The entrypoint restarts the server once after initialization: confirm it stays up.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const again = new Client({
        host,
        port,
        user: adminUser,
        password: adminPassword,
        database: "postgres",
      });
      again.on("error", () => undefined);
      await again.connect();
      await again.end();
      return cluster;
    } catch {
      await client.end().catch(() => undefined);
      if (Date.now() > deadline) {
        throw new Error("The disposable cluster did not become ready.");
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

async function adminQuery(cluster: Cluster, database: string, text: string): Promise<void> {
  const client = new Client({
    host: cluster.host,
    port: cluster.port,
    user: adminUser,
    password: adminPassword,
    database,
  });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function query<Row>(url: string, text: string, values: unknown[] = []): Promise<Row[]> {
  const client = await connect(url);
  try {
    return (await client.query(text, values)).rows as Row[];
  } finally {
    await client.end();
  }
}

const ownerUrl = (cluster: Cluster) => cluster.url(roles.owner, ownerPassword);
const runtimeUrl = (cluster: Cluster) => cluster.url(roles.runtime, runtimePassword);
/** A module's own login (ADR 0153): the same password after a restore, for it is derived. */
const moduleUrl = (cluster: Cluster, moduleId: string) =>
  cluster.url(
    moduleLoginRoleName(databaseName, moduleId),
    moduleDatabasePassword(moduleDatabaseSecret, databaseName, moduleId),
  );

/** Provisions the owner and runtime roles for the database, as `pnpm database:provision` does. It is
 * idempotent: run after a restore, it also hands every restored object to the owner role. */
async function provision(cluster: Cluster): Promise<void> {
  await adminQuery(
    cluster,
    databaseName,
    createDatabaseProvisioningSql({
      databaseName,
      moduleDatabaseSecret,
      modulePrefixes: prefixes,
      ownerPassword,
      runtimePassword,
      sealerPassword,
    }),
  );
}

/** The runtime role's grants, exactly as the manifest and the module rule say (ADR 0084 §2). */
async function reconcilePrivileges(cluster: Cluster): Promise<void> {
  const owner = await connect(ownerUrl(cluster));
  try {
    await owner.query(
      createPrivilegeReconciliationSql({
        databaseName,
        modulePrefixes: prefixes,
        runtimeRole: roles.runtime,
        sealerRole: roles.sealer,
      }),
    );
  } finally {
    await owner.end();
  }
}

async function installTemplate(modulesDirectory: string): Promise<void> {
  await mkdir(path.join(modulesDirectory, "example"), { recursive: true });
  for (const entry of ["package.json", "ekklesia.module.json", "drizzle", "dist"]) {
    await cp(path.join(templateModule, entry), path.join(modulesDirectory, "example", entry), {
      recursive: true,
    });
  }
  await symlink(
    path.join(templateModule, "node_modules"),
    path.join(modulesDirectory, "example", "node_modules"),
  );
}

/** A consumer that records each event it handles, and fails for one Account: a deferred stream. */
function failingProbe(): AccountEventSubscription {
  const handler: AccountEventHandler<AccountEventType> = async (event, transaction) => {
    if (event.payload.accountId === "stuck") {
      throw new Error("This module cannot handle that Account.");
    }
    await transaction.query({
      text: "INSERT INTO probe_seen (event_id, stream, version) VALUES ($1, $2, $3)",
      values: [event.id, event.stream, event.streamVersion],
    });
  };
  const reconciler: AccountReconciler = async () => undefined;
  const types: AccountEventType[] = ["core.account.created", "core.account.deleted"];
  return Object.freeze({
    moduleId: "probe" as AccountEventSubscription["moduleId"],
    subscriptionId: "account-events",
    versions: new Map(types.map((type) => [type, 1] as const)),
    handlers: new Map(types.map((type) => [type, handler] as const)),
    reconciler,
  });
}

interface Process {
  drain(): Promise<{ restoreDetected: boolean }>;
  stop(): Promise<void>;
}

/** One API process: the template module's runtime, and the dispatcher for it and the probe. */
async function startProcess(cluster: Cluster, modulesDirectory: string): Promise<Process> {
  const url = runtimeUrl(cluster);
  const { pool, close } = createValidatedPostgresPool(url);
  const own = {
    example: createValidatedPostgresPool(moduleUrl(cluster, "example")),
    probe: createValidatedPostgresPool(moduleUrl(cluster, "probe")),
  };
  const runtime = await startModuleRuntime({
    ...versions,
    accountStatus: createAccountStatusLookup(pool),
    modulesDirectory,
    services: new Map([
      [
        "example",
        Object.freeze({
          database: createModuleDatabaseExecutor(own.example.pool, { moduleId: "example" }),
        }),
      ],
    ]),
  });
  const dispatcher = startAccountEventDispatcher({
    pool,
    connect: () => connect(url),
    subscriptions: [...runtime.accountEventSubscriptions, failingProbe()],
    executorFor: (moduleId) =>
      createModuleDatabaseExecutor(own[moduleId as keyof typeof own].pool, {
        moduleId: moduleId as "example",
      }) as ModuleDatabaseExecutor,
    moduleAccess: "logins",
    intervalMs: 3_600_000,
    maintenanceIntervalMs: 3_600_000,
    log: () => undefined,
  });
  return {
    async drain() {
      let restoreDetected = false;
      for (let index = 0; index < 20; index += 1) {
        const pass = await dispatcher.passNow();
        restoreDetected ||= pass.restoreDetected;
        if (
          pass.delivered === 0 &&
          pass.deferred === 0 &&
          pass.reconciled === 0 &&
          !pass.restoreDetected
        ) {
          break;
        }
      }
      return { restoreDetected };
    },
    async stop() {
      await dispatcher.stop();
      await runtime.stop();
      await Promise.all([own.example.close(), own.probe.close(), close()]);
    },
  };
}

async function marker(cluster: Cluster): Promise<boolean> {
  const [row] = await query<{ restored: boolean }>(
    runtimeUrl(cluster),
    "SELECT restore_detected_at IS NOT NULL AS restored FROM ekklesia_core_event_delivery",
  );
  return row?.restored === true;
}

async function insertAccount(cluster: Cluster, id: string): Promise<void> {
  await query(
    runtimeUrl(cluster),
    "INSERT INTO ekklesia_core_user (id, name, email) VALUES ($1, $1, $1 || '@example.org')",
    [id],
  );
}

/** How many times the template handled `created` for an Account, and the probe saw it. */
async function deliveries(cluster: Cluster, accountId: string) {
  // Core's tables and two modules' together, which only the superuser reads (ADR 0153).
  const url = cluster.url(adminUser, adminPassword);
  const [template] = await query<{ n: string }>(
    url,
    `SELECT count(*)::text AS n FROM example_handled_account_events AS h
       JOIN ekklesia_core_event AS e ON e.id = h.event_id
      WHERE e.stream = $1 AND e.type = 'core.account.created'`,
    [`account:${accountId}`],
  );
  const [probe] = await query<{ n: string }>(
    url,
    "SELECT count(*)::text AS n FROM probe_seen WHERE stream = $1 AND version = 1",
    [`account:${accountId}`],
  );
  return { template: Number(template?.n), probe: Number(probe?.n) };
}

async function dumpDatabase(cluster: Cluster, to: string): Promise<void> {
  await docker([
    "exec",
    cluster.container,
    "pg_dump",
    "-U",
    adminUser,
    "-Fc",
    "-d",
    databaseName,
    "-f",
    "/tmp/event-restore.dump",
  ]);
  await docker(["cp", `${cluster.container}:/tmp/event-restore.dump`, to]);
}

/** A logical restore as an operator makes one: an empty database, `pg_restore` without the source's
 * owners and grants, then provisioning and the privilege reconciliation, which hand every object to
 * the owner role and give the runtime role exactly its manifest. */
async function restoreDatabase(cluster: Cluster, from: string): Promise<void> {
  await adminQuery(cluster, "postgres", `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await adminQuery(cluster, "postgres", `CREATE DATABASE "${databaseName}" TEMPLATE template0`);
  await provision(cluster);
  await docker(["cp", from, `${cluster.container}:/tmp/event-restore.dump`]);
  await docker([
    "exec",
    cluster.container,
    "pg_restore",
    "-U",
    adminUser,
    "--no-owner",
    "--no-acl",
    "--exit-on-error",
    "-d",
    databaseName,
    "/tmp/event-restore.dump",
  ]);
  await provision(cluster);
  await reconcilePrivileges(cluster);
  await assertRestrictedRuntime(runtimeUrl(cluster));
}

afterAll(async () => {
  for (const container of containers) {
    await docker(["rm", "-f", "-v", container]).catch(() => undefined);
  }
  for (const volume of volumes) {
    await docker(["volume", "rm", "-f", volume]).catch(() => undefined);
  }
  if (jobAttached) {
    await docker(["network", "disconnect", network, jobContainer]).catch(() => undefined);
  }
  if (networkCreated) {
    await docker(["network", "rm", network]).catch(() => undefined);
  }
  if (scratch !== undefined) {
    await rm(scratch, { recursive: true, force: true });
  }
});

describe.sequential("restores onto real clusters (ADR 0075 slice 3, plan task 11)", () => {
  it("re-baselines a restore onto a fresh cluster, losing nothing, and never mistakes a same-cluster restore or a physical copy for one", async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-event-restore-"));
    const modulesDirectory = path.join(scratch, "modules");
    await installTemplate(modulesDirectory);
    const dump = path.join(scratch, "event-restore.dump");
    if (containerized) {
      await docker(["network", "create", ...ciDockerLabel(), network]);
      networkCreated = true;
      await docker(["network", "connect", network, jobContainer]);
      jobAttached = true;
    }
    const sourceVolume = `ekklesia-event-restore-source-${instance}`;
    const copyVolume = `ekklesia-event-restore-copy-${instance}`;
    const freshVolume = `ekklesia-event-restore-fresh-${instance}`;
    volumes.push(sourceVolume, copyVolume, freshVolume);
    for (const volume of [sourceVolume, copyVolume, freshVolume]) {
      await docker(["volume", "create", ...ciDockerLabel(), volume]);
    }

    // ---- The source installation: Core and the template, as the roles; its transaction ids far
    // ahead of what a fresh cluster will issue.
    const source = await startCluster("source", sourceVolume);
    await adminQuery(source, "postgres", `CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    await provision(source);
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: { ...versions, modulesDirectory, modulesDirectoryRequired: true },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrl(source)),
      privileges: {
        databaseName,
        modulePrefixes: prefixes,
        ownerRole: roles.owner,
        runtimeRole: roles.runtime,
        sealerRole: roles.sealer,
      },
    });
    await query(
      ownerUrl(source),
      "CREATE TABLE probe_seen (event_id uuid PRIMARY KEY, stream text NOT NULL, version bigint NOT NULL)",
    );
    await reconcilePrivileges(source);
    await assertRestrictedRuntime(runtimeUrl(source));
    const burner = await connect(ownerUrl(source));
    for (let index = 0; index < 3_000; index += 1) {
      await burner.query("SELECT pg_current_xact_id()");
    }
    await burner.end();

    let process = await startProcess(source, modulesDirectory);
    await process.drain();
    for (const id of ["ada", "stuck"]) {
      await insertAccount(source, id);
    }
    await process.drain();
    expect(await deliveries(source, "ada")).toEqual({ template: 1, probe: 1 });
    // The probe owes `stuck`: a deferred stream. And one event is committed but not yet delivered.
    expect(
      await query(runtimeUrl(source), "SELECT stream FROM ekklesia_core_event_deferred_stream"),
    ).toEqual([{ stream: "account:stuck" }]);
    await insertAccount(source, "undelivered");
    await process.stop();
    await dumpDatabase(source, dump);

    // ---- A restore onto a fresh cluster, whose transaction counter is far behind the source's.
    const fresh = await startCluster("fresh", freshVolume);
    await restoreDatabase(fresh, dump);
    // The restore kept every protection, definer, and recorded digest the protection check expects.
    const owner = await connect(ownerUrl(fresh));
    try {
      const integrity = await checkSecurityAuditIntegrity(owner);
      expect(integrity.problems.filter(isEventLogIntegrityProblem)).toEqual([]);
    } finally {
      await owner.end();
    }
    // Check B: a restored event's id is ahead of this cluster, so delivery fails closed before any
    // window, and so does retention, before anything has set the marker.
    expect(await marker(fresh)).toBe(false);
    await expect(
      query(runtimeUrl(fresh), "SELECT ekklesia_core_event_record_retention_snapshot()"),
    ).rejects.toMatchObject({ code: "E1R01" });
    // Check A: a new Account change here is visible in the restored latest snapshot. It still
    // commits, and sets the marker.
    await insertAccount(fresh, "after-restore");
    expect(await marker(fresh)).toBe(true);
    await expect(
      query(runtimeUrl(fresh), "SELECT ekklesia_core_event_prune(1000)"),
    ).rejects.toMatchObject({ code: "E1R01" });

    process = await startProcess(fresh, modulesDirectory);
    const rebaselined = await process.drain();
    expect(rebaselined.restoreDetected).toBe(true);
    expect(await marker(fresh)).toBe(false);
    const [record] = await query<{ actor_kind: string; metadata: Record<string, unknown> }>(
      runtimeUrl(fresh),
      "SELECT actor_kind, metadata FROM ekklesia_core_security_audit WHERE action = 'events.rebaseline'",
    );
    expect(record).toMatchObject({
      actor_kind: "system",
      metadata: { reason: "restore-detected" },
    });
    // Every consumer reconciled; the deferred stream was covered by it; no restored event, and no
    // event committed before the re-baseline, was delivered: created was handled exactly once.
    expect(await deliveries(fresh, "ada")).toEqual({ template: 1, probe: 1 });
    expect(await deliveries(fresh, "undelivered")).toEqual({ template: 0, probe: 0 });
    expect(
      await query(
        runtimeUrl(fresh),
        "SELECT state FROM ekklesia_core_event_consumer ORDER BY module_id",
      ),
    ).toEqual([{ state: "delivering" }, { state: "delivering" }]);
    expect(
      await query(runtimeUrl(fresh), "SELECT 1 FROM ekklesia_core_event_deferred_stream"),
    ).toEqual([]);
    // A change after the re-baseline is delivered, once, to both.
    await insertAccount(fresh, "after-rebaseline");
    await process.drain();
    expect(await deliveries(fresh, "after-rebaseline")).toEqual({ template: 1, probe: 1 });
    await process.stop();

    // ---- No false positive: the same dump restored onto the cluster that wrote it.
    await restoreDatabase(source, dump);
    process = await startProcess(source, modulesDirectory);
    expect((await process.drain()).restoreDetected).toBe(false);
    await insertAccount(source, "same-cluster");
    await process.drain();
    expect(await marker(source)).toBe(false);
    expect(await deliveries(source, "same-cluster")).toEqual({ template: 1, probe: 1 });
    expect(await deliveries(source, "undelivered")).toEqual({ template: 1, probe: 1 });
    await process.stop();

    // ---- No false positive: a physical copy of the source's data directory, on a new server.
    await docker(["stop", source.container]);
    await docker([
      "run",
      "--rm",
      ...ciDockerLabel(),
      "-v",
      `${sourceVolume}:/from`,
      "-v",
      `${copyVolume}:/to`,
      image,
      "sh",
      "-c",
      "cp -a /from/. /to/",
    ]);
    const copy = await startCluster("copy", copyVolume);
    process = await startProcess(copy, modulesDirectory);
    expect((await process.drain()).restoreDetected).toBe(false);
    await insertAccount(copy, "physical-copy");
    await process.drain();
    expect(await marker(copy)).toBe(false);
    expect(await deliveries(copy, "physical-copy")).toEqual({ template: 1, probe: 1 });
    await process.stop();
  }, 600_000);
});
