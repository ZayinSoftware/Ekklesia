import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { formatSecurityAuditAssurance } from "../src/audit/assurance-report.js";
import { SECURITY_AUDIT_CHECKPOINT_FILE } from "../src/audit/checkpoint-file.js";
import { readSecurityAuditHostEvidence } from "../src/audit/host-evidence.js";
import {
  appendSecurityAuditRecordWith,
  classifySecurityAuditRestore,
  startSecurityAuditCheckpointer,
  verifySecurityAudit,
} from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import {
  createSecurityAuditSigningKey,
  loadSecurityAuditSigningKey,
} from "../src/audit/signing-key.js";
import { loadSuppliedEvidence } from "../src/audit/supplied-evidence.js";
import { main as auditVerify } from "../src/cli/audit-verify.js";
import {
  createDatabaseProvisioningSql,
  createPrivilegeReconciliationSql,
  createValidatedPostgresPool,
  databaseRoleNames,
} from "../src/database/index.js";
import { claimSnapshotReader } from "../src/events/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import { ciDockerLabel } from "./support/ci-docker-label.js";
import { assertRestrictedRuntime } from "./support/restricted-database.js";

/**
 * ADR 0080 slice 3's restore cases on **real** clusters (plan task 12):
 *
 * - a `pg_dump` with sealed **and** unsealed records, restored onto a **new** PostgreSQL cluster whose
 *   transaction counter is far behind: detected, the restored unsealed records swept, the sealer
 *   re-baselined, and a record committed during the re-baseline sealed exactly once afterwards;
 * - an older dump restored onto the **same** cluster, which no transaction-id check can see (#197):
 *   found only by a newer anchor surviving on the host, as a lower bound; and without one, reported
 *   as *completeness cannot be established*, never *verified*.
 *
 * Like `event-restore.integration.ts`, it starts its own disposable containers, whose bootstrap
 * superusers only provision, dump, and restore. Everything under test runs as the restricted runtime
 * role (`assertRestrictedRuntime`).
 */

const run = promisify(execFile);
const image = "postgres:18.4-alpine3.24";
const instance = randomBytes(4).toString("hex");
const network = `ekklesia-audit-restore-net-${instance}`;
const jobContainer = (process.env.EKKLESIA_TEST_JOB_CONTAINER ?? "").trim();
const containerized = jobContainer !== "";
const adminUser = "ekk_restore_admin";
const adminPassword = `restore-${randomBytes(12).toString("hex")}`;
const databaseName = `ekk_audit_restore_${instance}`;
const roles = databaseRoleNames(databaseName);
const ownerPassword = `owner-${randomBytes(12).toString("hex")}`;
const runtimePassword = `runtime-${randomBytes(12).toString("hex")}`;
const sealerPassword = `sealer-${randomBytes(12).toString("hex")}`;
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");

const containers: string[] = [];
const volumes: string[] = [];
const scratch: string[] = [];
let networkCreated = false;
let jobAttached = false;

async function docker(args: readonly string[]): Promise<string> {
  const { stdout } = await run("docker", [...args], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

interface Cluster {
  readonly container: string;
  url(user: string, password: string): string;
  admin(database: string): Client;
}

async function startCluster(label: string): Promise<Cluster> {
  const container = `ekklesia-audit-restore-${label}-${instance}`;
  const volume = `${container}-data`;
  volumes.push(volume);
  await docker(["volume", "create", ...ciDockerLabel(), volume]);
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
  const admin = (database: string) => {
    const client = new Client({ host, port, user: adminUser, password: adminPassword, database });
    client.on("error", () => undefined);
    return client;
  };
  const deadline = Date.now() + 90_000;
  for (;;) {
    const client = admin("postgres");
    try {
      await client.connect();
      await client.query("SELECT 1");
      await client.end();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const again = admin("postgres");
      await again.connect();
      await again.end();
      break;
    } catch {
      await client.end().catch(() => undefined);
      if (Date.now() > deadline) {
        throw new Error("The disposable cluster did not become ready.");
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  return {
    container,
    admin,
    url: (user, password) =>
      `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${databaseName}`,
  };
}

async function adminQuery(cluster: Cluster, database: string, text: string): Promise<void> {
  const client = cluster.admin(database);
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}

async function query<Row>(url: string, text: string, values: unknown[] = []): Promise<Row[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as Row[];
  } finally {
    await client.end();
  }
}

const ownerUrl = (cluster: Cluster) => cluster.url(roles.owner, ownerPassword);
const runtimeUrl = (cluster: Cluster) => cluster.url(roles.runtime, runtimePassword);
/** The audit worker's role (ADR 0084 P4): sealing and checkpoints run as it, as in the worker. */
const sealerUrl = (cluster: Cluster) => cluster.url(roles.sealer, sealerPassword);

async function provision(cluster: Cluster): Promise<void> {
  await adminQuery(
    cluster,
    databaseName,
    createDatabaseProvisioningSql({
      databaseName,
      moduleDatabaseSecret: "0123456789abcdef".repeat(4),
      modulePrefixes: [],
      ownerPassword,
      runtimePassword,
      sealerPassword,
    }),
  );
}

async function reconcile(cluster: Cluster): Promise<void> {
  await query(
    ownerUrl(cluster),
    createPrivilegeReconciliationSql({
      databaseName,
      modulePrefixes: [],
      runtimeRole: roles.runtime,
      sealerRole: roles.sealer,
    }),
  );
}

async function createInstallation(cluster: Cluster): Promise<void> {
  await adminQuery(cluster, "postgres", `CREATE DATABASE "${databaseName}" TEMPLATE template0`);
  await provision(cluster);
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-audit-restore-modules-"));
  scratch.push(modules);
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: {
      moduleSdkVersion: "0.1.0",
      modulesDirectory: modules,
      platformVersion: "0.1.0",
    },
  });
  await applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(ownerUrl(cluster)),
    privileges: {
      databaseName,
      modulePrefixes: [],
      ownerRole: roles.owner,
      runtimeRole: roles.runtime,
      sealerRole: roles.sealer,
    },
  });
  await reconcile(cluster);
  await assertRestrictedRuntime(runtimeUrl(cluster));
}

async function dump(cluster: Cluster, to: string): Promise<void> {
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
    "/tmp/audit-restore.dump",
  ]);
  await docker(["cp", `${cluster.container}:/tmp/audit-restore.dump`, to]);
}

/** A logical restore as an operator makes one (ADR 0084 §7): roles, `pg_restore` without owners or
 * grants, provisioning again, and the manifest's grants. */
async function restore(cluster: Cluster, from: string): Promise<void> {
  await adminQuery(cluster, "postgres", `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await adminQuery(cluster, "postgres", `CREATE DATABASE "${databaseName}" TEMPLATE template0`);
  await provision(cluster);
  await docker(["cp", from, `${cluster.container}:/tmp/audit-restore.dump`]);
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
    "/tmp/audit-restore.dump",
  ]);
  await provision(cluster);
  await reconcile(cluster);
  await assertRestrictedRuntime(runtimeUrl(cluster));
}

let appended = 0;
async function append(url: string, count: number, client?: Client): Promise<void> {
  const own = client ?? new Client({ connectionString: url });
  if (client === undefined) {
    own.on("error", () => undefined);
    await own.connect();
  }
  try {
    for (let index = 0; index < count; index += 1) {
      appended += 1;
      await appendSecurityAuditRecordWith(own, {
        action: "grant.create",
        actor: { kind: "account", id: `user-actor-${appended}` },
        permissionId: "calendar.events.read",
        subjectAccountId: `user-subject-${appended}`,
        targetId: `00000000-0000-4000-8000-${String(appended).padStart(12, "0")}`,
      });
    }
  } finally {
    if (client === undefined) {
      await own.end();
    }
  }
}

async function withSealer<T>(
  cluster: Cluster,
  work: (pass: (rebaseline?: boolean) => ReturnType<typeof sealSecurityAudit>) => Promise<T>,
): Promise<T> {
  const url = sealerUrl(cluster);
  const { pool, close } = createValidatedPostgresPool(url);
  try {
    const store = await resolveSecurityAuditStore(pool);
    if (store === undefined) {
      throw new Error("No audit store.");
    }
    const claim = await claimSnapshotReader({
      connect: async () => {
        const client = new Client({ connectionString: url });
        client.on("error", () => undefined);
        await client.connect();
        return client;
      },
      cursor: store.cursor,
      identity: SECURITY_AUDIT_SEALER_IDENTITY,
      key: SECURITY_AUDIT_SEALER_LOCK_KEY,
      kind: "audit-sealer",
    });
    if (claim === undefined) {
      throw new Error("The sealer could not be claimed.");
    }
    try {
      return await work((rebaseline) =>
        sealSecurityAudit({ pool, claim, store, ...(rebaseline === false ? { rebaseline } : {}) }),
      );
    } finally {
      await claim.release();
    }
  } finally {
    await close();
  }
}

async function sealAll(cluster: Cluster): Promise<void> {
  await withSealer(cluster, async (pass) => {
    for (;;) {
      const result = await pass();
      if (result.status === "idle") {
        return;
      }
      if (result.status !== "sealed") {
        throw new Error(`Sealing stopped: ${result.status}`);
      }
    }
  });
}

async function verify(cluster: Cluster, directory?: string, publicKeyFile?: string) {
  const { pool, close } = createValidatedPostgresPool(runtimeUrl(cluster));
  try {
    const evidence = await readSecurityAuditHostEvidence({ directory, publicKeyFile });
    return await verifySecurityAudit(pool, evidence);
  } finally {
    await close();
  }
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
  for (const directory of scratch) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe.sequential("audit restores onto real clusters (ADR 0080 slice 3, plan task 12)", () => {
  it("re-baselines a restore onto a fresh cluster without losing or repeating a restored unsealed record, and seals one committed meanwhile exactly once", async () => {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-audit-restore-"));
    scratch.push(work);
    if (containerized) {
      await docker(["network", "create", ...ciDockerLabel(), network]);
      networkCreated = true;
      await docker(["network", "connect", network, jobContainer]);
      jobAttached = true;
    }
    const source = await startCluster("source");
    await createInstallation(source);
    // The source's transaction ids run far ahead of what a fresh cluster will issue.
    const burner = new Client({ connectionString: ownerUrl(source) });
    await burner.connect();
    for (let index = 0; index < 3_000; index += 1) {
      await burner.query("SELECT pg_current_xact_id()");
    }
    await burner.end();
    await append(runtimeUrl(source), 4);
    await sealAll(source);
    await append(runtimeUrl(source), 3);
    const restoredUnsealed = await query<{ id: string }>(
      runtimeUrl(source),
      `SELECT a.id::text FROM ekklesia_core_security_audit AS a
        WHERE NOT EXISTS (SELECT 1 FROM ekklesia_core_security_audit_link AS l WHERE l.record_id = a.id)`,
    );
    expect(restoredUnsealed).toHaveLength(3);
    const file = path.join(work, "source.dump");
    await dump(source, file);

    const fresh = await startCluster("fresh");
    await adminQuery(fresh, "postgres", `CREATE DATABASE "${databaseName}" TEMPLATE template0`);
    await restore(fresh, file);
    const url = runtimeUrl(fresh);
    // Sealing as task 8 left it: the restore is found, and nothing is sealed.
    await withSealer(fresh, async (pass) => {
      expect((await pass(false)).status).toBe("restore-detected");
    });
    // A record committed after the restore, and one still being written while the sealer
    // re-baselines.
    await append(url, 1);
    const inFlight = new Client({ connectionString: url });
    inFlight.on("error", () => undefined);
    await inFlight.connect();
    await inFlight.query("BEGIN");
    await append(url, 1, inFlight);

    const rebaselined = await withSealer(fresh, (pass) => pass());
    expect(rebaselined).toMatchObject({ status: "rebaselined", swept: 4 });
    await inFlight.query("COMMIT");
    await inFlight.end();
    await sealAll(fresh);

    // Every record linked exactly once, the chain intact, and the restore recorded.
    const [counts] = await query<{ records: string; links: string; distinct: string }>(
      url,
      `SELECT (SELECT count(*) FROM ekklesia_core_security_audit)::text AS records,
              (SELECT count(*) FROM ekklesia_core_security_audit_link)::text AS links,
              (SELECT count(DISTINCT record_id) FROM ekklesia_core_security_audit_link)::text AS distinct`,
    );
    expect(counts?.links).toBe(counts?.records);
    expect(counts?.distinct).toBe(counts?.records);
    for (const { id } of restoredUnsealed) {
      expect(
        await query(url, "SELECT 1 FROM ekklesia_core_security_audit_link WHERE record_id = $1", [
          id,
        ]),
      ).toHaveLength(1);
    }
    const report = await verify(fresh);
    expect(report.counts).toMatchObject({
      altered: 0,
      missing: 0,
      "removed-or-reordered": 0,
      rewritten: 0,
      truncated: 0,
    });
    expect(report.restoreDetected).toBe(false);
    expect(report.restoreGaps).toContainEqual(expect.objectContaining({ evidence: "cluster" }));
    const [restoreRecord] = await query<{ metadata: Record<string, unknown> }>(
      url,
      "SELECT metadata FROM ekklesia_core_security_audit WHERE action = 'audit.restore.detected'",
    );
    expect(restoreRecord?.metadata).toMatchObject({ evidence: "cluster", rebaselined: true });
    // Restore check B never fires again: no restored id is ahead of this cluster any more.
    await append(url, 1);
    await sealAll(fresh);
  });

  it("finds an older dump restored onto the same cluster only by a newer surviving anchor, as a lower bound, and never reports it verified without one", async () => {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-audit-same-"));
    scratch.push(work);
    const cluster = await startCluster("same");
    await createInstallation(cluster);
    const url = runtimeUrl(cluster);
    const sealer = sealerUrl(cluster);
    const keyPath = path.join(work, "signing-key.pem");
    await createSecurityAuditSigningKey(keyPath);
    const key = await loadSecurityAuditSigningKey(keyPath);
    const directory = path.join(work, "audit");
    await mkdir(directory);
    const { pool, close } = createValidatedPostgresPool(sealer);
    const checkpoint = async () => {
      const worker = startSecurityAuditCheckpointer({
        pool,
        connect: async () => {
          const client = new Client({ connectionString: sealer });
          client.on("error", () => undefined);
          await client.connect();
          return client;
        },
        signingKey: key,
        directory,
        firstPassDelayMs: 3_600_000,
        passIntervalMs: 3_600_000,
        log: () => undefined,
      });
      try {
        return await worker.passNow();
      } finally {
        await worker.stop();
      }
    };
    try {
      await append(url, 5);
      await sealAll(cluster);
      expect(await checkpoint()).toMatchObject({ status: "checkpointed" });
      const restoredWithTheDatabase = path.join(work, "copied-with-backup.json");
      await copyFile(path.join(directory, SECURITY_AUDIT_CHECKPOINT_FILE), restoredWithTheDatabase);
      const older = path.join(work, "older.dump");
      await dump(cluster, older);
      const [{ head: oldHead = "0" } = {}] = await query<{ head: string }>(
        url,
        "SELECT max(seq)::text AS head FROM ekklesia_core_security_audit_link",
      );
      await append(url, 3);
      await sealAll(cluster);
      const newer = await checkpoint();
      const newerSeq = newer.status === "checkpointed" ? newer.checkpoint.seq : "";
      // What the anchors repository holds by then: a copy made with the backup, and a newer one.
      const newerCopy = path.join(work, "newer-copy.json");
      await copyFile(path.join(directory, SECURITY_AUDIT_CHECKPOINT_FILE), newerCopy);
      await close();

      await restore(cluster, older);
      const { pool: restoredPool, close: closeRestored } = createValidatedPostgresPool(sealer);
      try {
        // The same cluster: no transaction-id check can see it, and sealing simply continues.
        const plain = await verify(cluster);
        expect(plain.restoreDetected).toBe(false);
        expect(plain.counts).toMatchObject({
          altered: 0,
          missing: 0,
          "removed-or-reordered": 0,
          rewritten: 0,
          truncated: 0,
        });
        expect(plain.assurance.state).toBe("completeness-cannot-be-established");
        expect(plain.assurance.verifiedThrough).toBeNull();

        // The host's newer file survived: links up to at least its checkpoint are missing.
        const anchored = await verify(cluster, directory, `${keyPath}.pub`);
        expect(anchored.assurance.state).toBe("problem-found");
        expect(anchored.findings).toContainEqual(
          expect.objectContaining({
            kind: "truncated",
            fromSeq: String(Number(oldHead) + 1),
            throughSeq: newerSeq,
            evidence: "anchor",
          }),
        );
        // The worker records it once, as a lower bound, and stops until it is acknowledged.
        const worker = startSecurityAuditCheckpointer({
          pool: restoredPool,
          connect: async () => {
            const client = new Client({ connectionString: sealer });
            client.on("error", () => undefined);
            await client.connect();
            return client;
          },
          signingKey: key,
          directory,
          firstPassDelayMs: 3_600_000,
          passIntervalMs: 3_600_000,
          log: () => undefined,
        });
        const gap = await worker.passNow();
        await worker.stop();
        expect(gap).toMatchObject({
          status: "restore-gap",
          anchorSeq: newerSeq,
          databaseHead: oldHead,
        });

        // With only the copy restored from the same backup, it matches, and the report says it
        // is independent of the database only if it was not restored with it, and never of the host.
        const sameBackup = path.join(work, "same-backup");
        await mkdir(sameBackup);
        await copyFile(
          restoredWithTheDatabase,
          path.join(sameBackup, SECURITY_AUDIT_CHECKPOINT_FILE),
        );
        const restoredTogether = await verify(cluster, sameBackup, `${keyPath}.pub`);
        const words = formatSecurityAuditAssurance(restoredTogether).join("\n");
        expect(words).toContain("unless it was restored from the same backup");
        expect(words).toContain("never independent of this server");
        expect(words).not.toContain("independent of the host");

        // `audit:verify --restore-check` (ADR 0102 §15, slice S7): only the copies given count. The
        // copy made with the backup verifies the restore; with the newer one, the links after the
        // restored head are the expected truncation, and nothing the database has disagrees.
        const offHost = async (files: readonly string[]) => {
          const supplied = await loadSuppliedEvidence({
            anchorPaths: files,
            publicKeyPaths: [`${keyPath}.pub`],
          });
          // As the command runs: with the runtime role, as `verify` above.
          const runtime = createValidatedPostgresPool(runtimeUrl(cluster));
          const result = await verifySecurityAudit(runtime.pool, {
            anchors: supplied.anchors,
            trustedKeys: supplied.trustedKeys,
          }).finally(() => runtime.close());
          return classifySecurityAuditRestore(result, {
            integrityOk: result.integrity.ok,
            legacyNotImported: result.legacyNotImported,
            unusableEvidence: supplied.problems.length,
          });
        };
        expect(await offHost([restoredWithTheDatabase])).toMatchObject({
          result: "verified",
          head: oldHead,
          verifiedThrough: oldHead,
        });
        expect(await offHost([restoredWithTheDatabase, newerCopy])).toMatchObject({
          result: "expected-truncation",
          head: oldHead,
          truncatedThrough: newerSeq,
          reasons: [],
        });

        // The command itself names the gap by its record, for a restore to acknowledge (slice S8-3):
        // the newer copy's checkpoint is the one the worker recorded above, so it is the same record.
        const printed: string[] = [];
        const log = vi.spyOn(console, "log").mockImplementation((line?: unknown) => {
          printed.push(String(line));
        });
        const saved = {
          url: process.env.DATABASE_URL,
          directory: process.env.EKKLESIA_AUDIT_DIR,
          publicKey: process.env.EKKLESIA_AUDIT_PUBLIC_KEY_FILE,
          environment: process.env.NODE_ENV,
          exitCode: process.exitCode,
        };
        process.env.DATABASE_URL = url;
        // This harness's disposable cluster has no TLS: the development transport, as every other
        // command the integration suite runs against it.
        process.env.NODE_ENV = "development";
        delete process.env.EKKLESIA_AUDIT_DIR;
        delete process.env.EKKLESIA_AUDIT_PUBLIC_KEY_FILE;
        let exitCode: typeof process.exitCode;
        try {
          await auditVerify([
            "--restore-check",
            "--anchors",
            restoredWithTheDatabase,
            newerCopy,
            "--public-key",
            `${keyPath}.pub`,
          ]);
          exitCode = process.exitCode;
        } finally {
          log.mockRestore();
          for (const [name, value] of [
            ["DATABASE_URL", saved.url],
            ["EKKLESIA_AUDIT_DIR", saved.directory],
            ["EKKLESIA_AUDIT_PUBLIC_KEY_FILE", saved.publicKey],
            ["NODE_ENV", saved.environment],
          ] as const) {
            if (value === undefined) {
              delete process.env[name];
            } else {
              process.env[name] = value;
            }
          }
          process.exitCode = saved.exitCode;
        }
        expect(exitCode).toBe(0);
        const recordId = gap.status === "restore-gap" ? gap.recordId : "";
        expect(printed).toContain(
          `  Restore gap recorded: audit.restore.detected ${recordId}, for newer-copy.json.`,
        );
        expect(printed.filter((line) => line.includes("Restore gap recorded"))).toHaveLength(1);
        expect(printed.at(-1)).toBe("Restore check: expected-truncation");
      } finally {
        await closeRestored();
      }
    } finally {
      await close().catch(() => undefined);
    }
  });
});
