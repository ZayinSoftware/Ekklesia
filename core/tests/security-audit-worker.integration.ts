import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client, Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { startSecurityAuditCheckpointer } from "../src/audit/checkpointer.js";
import { readSecurityAuditDiagnosis } from "../src/audit/diagnosis.js";
import {
  appendSecurityAuditRecordWith,
  startSecurityAuditSealer,
  verifySecurityAudit,
} from "../src/audit/index.js";
import { createSecurityAuditSigningKey } from "../src/audit/signing-key.js";
import {
  type SealerConnection,
  SealerConnectionError,
  verifySealerSession,
} from "../src/cli/sealer-connection.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { securityAuditChecks } from "../src/diagnostics/security-audit-checks.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  databaseUrl,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * The audit worker as a process (ADR 0084 §6, P4; #197): `core/dist/cli/audit-worker.js`, connected
 * as the sealer role, sealing and signing on real PostgreSQL while the runtime role appends.
 *
 * - one worker seals every record exactly once and signs a checkpoint of the head at shutdown;
 * - two at once take turns through the claims: nothing is sealed twice or out of order;
 * - one killed outright (SIGKILL, mid-run) loses its claims with its connections, and the next one
 *   continues without skipping or repeating a record;
 * - an orderly stop finishes the pass, checkpoints, releases both claims, and exits 0;
 * - a stopped worker is named by Doctor's `audit.worker`; a changed protection stops both jobs;
 * - it refuses the runtime role's or the owner's credential, and runs in single-role mode with an
 *   unconverted installation's own role, the compatibility path P4 keeps (ADR 0084 §7).
 */

const run = promisify(execFile);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const worker = path.join(repositoryRoot, "core", "dist", "cli", "audit-worker.js");

const tracked = new Set<string>();
const directories: string[] = [];
const children = new Set<ChildProcessWithoutNullStreams>();
let counter = 0;

afterAll(async () => {
  for (const child of children) {
    child.kill("SIGKILL");
  }
  for (const name of [...tracked]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
  for (const directory of directories) {
    await rm(directory, { force: true, recursive: true });
  }
}, 120_000);

async function temporaryDirectory(label: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), `ekklesia-worker-${label}-`));
  directories.push(directory);
  return directory;
}

async function rows<Row extends QueryResultRow>(
  url: string,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query<Row>(text, values)).rows;
  } finally {
    await client.end();
  }
}

async function migrate(runtimeUrl: string, ownerUrl: string, privileges = true): Promise<void> {
  const modules = await temporaryDirectory("no-modules");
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
    database: createPostgresMigrationDatabase(ownerUrl),
    ...(privileges ? { privileges: privilegesFor(runtimeUrl) } : {}),
  });
}

async function installation(label: string): Promise<RestrictedDatabase> {
  counter += 1;
  const name = `ekk_worker_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const database = await createRestrictedDatabase(name);
  await migrate(database.runtimeUrl, ownerUrlFor(database.runtimeUrl));
  await assertRestrictedRuntime(database.runtimeUrl);
  return database;
}

let appended = 0;
async function append(url: string, count: number): Promise<void> {
  const pool = new Pool({ connectionString: url, max: 4 });
  pool.on("error", () => undefined);
  try {
    await Promise.all(
      Array.from({ length: count }, async () => {
        appended += 1;
        const index = appended;
        await appendSecurityAuditRecordWith(pool, {
          action: "grant.create",
          actor: { kind: "account", id: `user-actor-${index}` },
          permissionId: "calendar.events.read",
          subjectAccountId: `user-subject-${index}`,
          targetId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        });
      }),
    );
  } finally {
    await pool.end();
  }
}

interface Worker {
  readonly child: ChildProcessWithoutNullStreams;
  output(): string;
  exited: Promise<number | null>;
}

function startWorker(environment: Record<string, string>): Worker {
  const child = spawn(process.execPath, [worker], {
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "development", ...environment },
    stdio: ["pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams;
  children.add(child);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => {
      children.delete(child);
      resolve(code);
    }),
  );
  return { child, exited, output: () => output };
}

async function workerFor(database: RestrictedDatabase, label: string): Promise<Worker> {
  const keyDirectory = await temporaryDirectory(`key-${label}`);
  const keyPath = path.join(keyDirectory, "signing-key.pem");
  await createSecurityAuditSigningKey(keyPath);
  return startWorker({
    EKKLESIA_SEALER_DATABASE_URL: database.sealerUrl,
    EKKLESIA_AUDIT_SIGNING_KEY_FILE: keyPath,
    EKKLESIA_AUDIT_DIR: await temporaryDirectory(`dir-${label}`),
  });
}

async function until(
  description: string,
  condition: () => Promise<boolean>,
  workers: readonly Worker[] = [],
  timeoutMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting until ${description}. ${workers.map((entry) => entry.output()).join(" | ")}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function unsealed(url: string): Promise<number> {
  const [row] = await rows<{ n: number }>(
    url,
    `SELECT count(*)::int AS n FROM ekklesia_core_security_audit a
      WHERE NOT EXISTS (SELECT 1 FROM ekklesia_core_security_audit_link l WHERE l.record_id = a.id)`,
  );
  return row?.n ?? -1;
}

/** Every record linked exactly once, the chain recomputing, in one order: nothing doubled or skipped. */
async function expectSealedOnce(url: string, records: number): Promise<void> {
  const [counts] = await rows<{ records: number; links: number; distinct: number; max: number }>(
    url,
    `SELECT (SELECT count(*)::int FROM ekklesia_core_security_audit) AS records,
            count(*)::int AS links, count(DISTINCT record_id)::int AS distinct,
            coalesce(max(seq), 0)::int AS max
       FROM ekklesia_core_security_audit_link`,
  );
  expect(counts).toEqual({ records, links: records, distinct: records, max: records });
  const pool = new Pool({ connectionString: url, max: 2 });
  pool.on("error", () => undefined);
  try {
    const verification = await verifySecurityAudit(pool);
    expect(verification.counts).toMatchObject({
      altered: 0,
      missing: 0,
      "removed-or-reordered": 0,
      rewritten: 0,
      truncated: 0,
    });
  } finally {
    await pool.end();
  }
}

async function checkpointerGeneration(url: string): Promise<number> {
  const [row] = await rows<{ generation: number }>(
    url,
    "SELECT generation::int FROM ekklesia_core_security_audit_checkpointer",
  );
  return row?.generation ?? -1;
}

/**
 * What a PostgreSQL restart does to an installation's clients (#154): every session ends, and its
 * advisory locks with it, as the server's shutdown ends it (SQLSTATE 57P01, the code
 * `pg_terminate_backend` gives too), and connecting fails until the database is back. The integration
 * cluster is shared by every test, so this database refuses connections for `downMs` instead of the
 * whole server restarting.
 */
async function restartDatabase(name: string, downMs: number): Promise<void> {
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  admin.on("error", () => undefined);
  await admin.connect();
  const database = `"${name.replaceAll('"', '""')}"`;
  try {
    await admin.query(`ALTER DATABASE ${database} ALLOW_CONNECTIONS false`);
    const deadline = Date.now() + 10_000;
    for (;;) {
      const sessions = await admin.query<{ n: number }>(
        `SELECT count(pg_terminate_backend(pid))::int AS n FROM pg_stat_activity
          WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [name],
      );
      if (sessions.rows[0]?.n === 0) {
        break;
      }
      if (Date.now() > deadline) {
        throw new Error("The database's sessions did not end.");
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await new Promise((resolve) => setTimeout(resolve, downMs));
  } finally {
    await admin.query(`ALTER DATABASE ${database} ALLOW_CONNECTIONS true`);
    await admin.end();
  }
}

async function heldClaims(url: string): Promise<{ namespace: string; role: string }[]> {
  return rows(
    url,
    `SELECT l.classid::text AS namespace, a.usename::text AS role
       FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2 AND l.objid = 1
        AND l.classid IN (1500000012, 1500000013)
      ORDER BY 1`,
  );
}

describe("the audit worker process, as the sealer role (ADR 0084 P4)", () => {
  it("seals every record exactly once, signs the head at an orderly stop, and releases both claims", async () => {
    const database = await installation("one");
    const one = await workerFor(database, "one");
    await until(
      "the worker holds both claims as the sealer role",
      async () => (await heldClaims(database.runtimeUrl)).length === 2,
      [one],
    );
    expect(await heldClaims(database.runtimeUrl)).toEqual([
      { namespace: "1500000012", role: database.roles.sealer },
      { namespace: "1500000013", role: database.roles.sealer },
    ]);
    await append(database.runtimeUrl, 30);
    await until("everything is sealed", async () => (await unsealed(database.runtimeUrl)) === 0, [
      one,
    ]);
    one.child.kill("SIGTERM");
    expect(await one.exited).toBe(0);
    expect(one.output()).toContain("The audit worker connects as the sealer role (ADR 0084 P4).");
    await expectSealedOnce(database.runtimeUrl, 30);
    // The stop's final checkpoint covers the head, signed.
    const [checkpoint] = await rows<{ seq: number; signed: boolean }>(
      database.runtimeUrl,
      `SELECT seq::int, signature IS NOT NULL AS signed FROM ekklesia_core_security_audit_checkpoint
        ORDER BY number DESC LIMIT 1`,
    );
    expect(checkpoint).toEqual({ seq: 30, signed: true });
    expect(await heldClaims(database.runtimeUrl)).toEqual([]);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 120_000);

  it("lets two workers run at once without sealing anything twice or out of order", async () => {
    const database = await installation("two");
    const first = await workerFor(database, "first");
    const second = await workerFor(database, "second");
    await until(
      "both claims are held",
      async () => (await heldClaims(database.runtimeUrl)).length === 2,
      [first, second],
    );
    for (let round = 0; round < 5; round += 1) {
      await append(database.runtimeUrl, 40);
    }
    await until("everything is sealed", async () => (await unsealed(database.runtimeUrl)) === 0, [
      first,
      second,
    ]);
    await expectSealedOnce(database.runtimeUrl, 200);
    // One process holds each claim at any moment; the other waits.
    expect(await heldClaims(database.runtimeUrl)).toHaveLength(2);
    first.child.kill("SIGTERM");
    second.child.kill("SIGTERM");
    expect([await first.exited, await second.exited]).toEqual([0, 0]);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 180_000);

  it("survives a worker killed outright: the next claims and continues, skipping and repeating nothing", async () => {
    const database = await installation("killed");
    const doomed = await workerFor(database, "doomed");
    await append(database.runtimeUrl, 50);
    await until("the first worker seals", async () => (await unsealed(database.runtimeUrl)) < 50, [
      doomed,
    ]);
    const [{ generation: before = 0 } = {}] = await rows<{ generation: number }>(
      database.runtimeUrl,
      "SELECT generation::int FROM ekklesia_core_security_audit_sealer",
    );
    // Mid-run: more records arrive while it dies, with no chance to stop cleanly.
    const writing = append(database.runtimeUrl, 50);
    doomed.child.kill("SIGKILL");
    await doomed.exited;
    await writing;
    // Its claims went with its connections.
    await until(
      "the claims are free",
      async () => (await heldClaims(database.runtimeUrl)).length === 0,
    );
    const pool = createValidatedPostgresPool(database.runtimeUrl);
    try {
      const stopped = securityAuditChecks(await readSecurityAuditDiagnosis(pool.pool)).find(
        (check) => check.id === "audit.worker",
      );
      expect(stopped).toMatchObject({
        status: "warning",
        summary: "The audit worker is not running",
      });
    } finally {
      await pool.close();
    }
    const next = await workerFor(database, "next");
    await until("everything is sealed", async () => (await unsealed(database.runtimeUrl)) === 0, [
      next,
    ]);
    await expectSealedOnce(database.runtimeUrl, 100);
    const [{ generation: after = 0 } = {}] = await rows<{ generation: number }>(
      database.runtimeUrl,
      "SELECT generation::int FROM ekklesia_core_security_audit_sealer",
    );
    expect(after).toBeGreaterThan(before);
    next.child.kill("SIGTERM");
    expect(await next.exited).toBe(0);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 180_000);

  it("behind the installer's closed door, checks that it could begin and changes nothing, in the database or on the host (ADR 0152 §6)", async () => {
    const database = await installation("door");
    const requests = await temporaryDirectory("requests");
    const audit = await temporaryDirectory("dir-door");
    const keyPath = path.join(await temporaryDirectory("key-door"), "signing-key.pem");
    await createSecurityAuditSigningKey(keyPath);
    const door = path.join(requests, "told", "closed");
    await mkdir(path.dirname(door));
    const start = () =>
      startWorker({
        EKKLESIA_SEALER_DATABASE_URL: database.sealerUrl,
        EKKLESIA_AUDIT_SIGNING_KEY_FILE: keyPath,
        EKKLESIA_AUDIT_DIR: audit,
        EKKLESIA_MODULE_REQUESTS_DIR: requests,
      });
    /** Everything a seal, a claim or a checkpoint would change. */
    const everything = async () => ({
      files: await Promise.all(
        (await readdir(audit))
          .sort()
          .map(async (name) => [name, await readFile(path.join(audit, name), "utf8")]),
      ),
      stored: await rows(
        database.adminUrl,
        `SELECT (SELECT count(*)::int FROM ekklesia_core_security_audit) AS records,
                (SELECT count(*)::int FROM ekklesia_core_security_audit_link) AS links,
                (SELECT count(*)::int FROM ekklesia_core_security_audit_checkpoint) AS checkpoints,
                (SELECT row_to_json(s)::text FROM ekklesia_core_security_audit_sealer s) AS sealer,
                (SELECT row_to_json(c)::text FROM ekklesia_core_security_audit_checkpointer c) AS checkpointer`,
      ),
    });
    const inOrder = "The audit's protections and chain are in order";

    // The version before: it seals and signs, and ends with a checkpoint of all it sealed.
    const before = start();
    await append(database.runtimeUrl, 20);
    await until("everything is sealed", async () => (await unsealed(database.runtimeUrl)) === 0, [
      before,
    ]);
    before.child.kill("SIGTERM");
    expect(await before.exited).toBe(0);

    // The trial: what starts writes records, and the new worker leaves them as they are.
    await writeFile(door, "closed\n");
    await append(database.runtimeUrl, 5);
    const untouched = await everything();
    expect(untouched.files.map(([name]) => name)).toContain("checkpoints.json");
    const waiting = start();
    await until("it says that it could begin", async () => waiting.output().includes(inOrder), [
      waiting,
    ]);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await heldClaims(database.runtimeUrl)).toEqual([]);
    expect(await everything()).toEqual(untouched);

    // Stopped there, as an undone update stops it: no last seal, and no last checkpoint.
    waiting.child.kill("SIGTERM");
    expect(await waiting.exited).toBe(0);
    expect(await everything()).toEqual(untouched);

    // Decided: the same worker goes on by itself once the door is open.
    const decided = start();
    await until("it waits again", async () => decided.output().includes(inOrder), [decided]);
    await rm(door);
    await until("it seals", async () => (await unsealed(database.runtimeUrl)) === 0, [decided]);
    decided.child.kill("SIGTERM");
    expect(await decided.exited).toBe(0);
    await expectSealedOnce(database.runtimeUrl, 25);

    // A chain that doesn't verify is found while undoing is still possible.
    await append(database.runtimeUrl, 3);
    const sealing = start();
    await until("everything is sealed", async () => (await unsealed(database.runtimeUrl)) === 0, [
      sealing,
    ]);
    // Killed, not stopped: no checkpoint covers these three yet.
    sealing.child.kill("SIGKILL");
    await sealing.exited;
    await writeFile(door, "closed\n");
    const admin = new Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await admin.query(
        "ALTER TABLE ekklesia_core_security_audit DISABLE TRIGGER ekklesia_core_security_audit_refuse_update",
      );
      await admin.query(
        `UPDATE ekklesia_core_security_audit SET permission_id = 'calendar.events.write'
          WHERE id = (SELECT record_id FROM ekklesia_core_security_audit_link WHERE seq = 27)`,
      );
      await admin.query(
        "ALTER TABLE ekklesia_core_security_audit ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_refuse_update",
      );
    } finally {
      await admin.end();
    }
    const broken = start();
    await until(
      "it says that it could not begin",
      async () => broken.output().includes("could not begin as things are (chain-problem)"),
      [broken],
    );
    expect(broken.output()).not.toContain(inOrder);
    broken.child.kill("SIGTERM");
    expect(await broken.exited).toBe(0);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 180_000);

  it("refuses the runtime role's and the owner's credentials, and the owner's beside its own", async () => {
    const database = await installation("refused");
    for (const environment of [
      { DATABASE_URL: database.runtimeUrl },
      { DATABASE_URL: database.ownerUrl },
      { EKKLESIA_SEALER_DATABASE_URL: database.runtimeUrl },
      {
        EKKLESIA_SEALER_DATABASE_URL: database.sealerUrl,
        EKKLESIA_MIGRATION_DATABASE_URL: database.ownerUrl,
      },
    ]) {
      const refused = await run(process.execPath, [worker], {
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "development", ...environment },
      }).catch((error: { code?: number; stderr?: string }) => error);
      expect((refused as { code?: number }).code, JSON.stringify(Object.keys(environment))).toBe(1);
      const stderr = String((refused as { stderr?: string }).stderr);
      expect(stderr).toContain("The audit worker will not start:");
      for (const url of Object.values(environment)) {
        expect(stderr).not.toContain(url);
      }
    }
    expect(await heldClaims(database.runtimeUrl)).toEqual([]);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 60_000);

  it("refuses a superuser's DATABASE_URL on a converted installation: the session decides, not the URL", async () => {
    const database = await installation("superuser");
    // The URL names the cluster's bootstrap superuser, which no URL rule can tell from an unconverted
    // installation's one role. The connected session shows the database was converted.
    const refused = await run(process.execPath, [worker], {
      env: {
        PATH: process.env.PATH ?? "",
        NODE_ENV: "development",
        DATABASE_URL: database.adminUrl,
      },
    }).catch((error: { code?: number; stderr?: string }) => error);
    expect((refused as { code?: number }).code).toBe(1);
    const stderr = String((refused as { stderr?: string }).stderr);
    expect(stderr).toContain("connects to a database converted to the database roles");
    expect(stderr).not.toContain(database.adminUrl);
    expect(await heldClaims(database.runtimeUrl)).toEqual([]);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 60_000);

  it("refuses to acknowledge a gap with a superuser's DATABASE_URL on a converted installation", async () => {
    const database = await installation("ack");
    const acknowledge = path.join(
      repositoryRoot,
      "core",
      "dist",
      "cli",
      "audit-acknowledge-gap.js",
    );
    const refused = await run(
      process.execPath,
      [
        acknowledge,
        "--record",
        "00000000-0000-4000-8000-000000000001",
        "--reason",
        "restored-from-backup",
        "--operator",
        "review",
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          NODE_ENV: "development",
          DATABASE_URL: database.adminUrl,
        },
      },
    ).catch((error: { code?: number; stderr?: string }) => error);
    expect((refused as { code?: number }).code).toBe(1);
    expect(String((refused as { stderr?: string }).stderr)).toContain(
      "connects to a database converted to the database roles",
    );
    const [written] = await rows<{ count: string }>(
      database.runtimeUrl,
      "SELECT count(*)::text AS count FROM ekklesia_core_security_audit WHERE action = 'audit.gap.acknowledge'",
    );
    expect(written?.count).toBe("0");
    // Control: the sealer's own URL passes the session check and reaches the command's own work,
    // which refuses only because no such restore record exists.
    const passed = await run(
      process.execPath,
      [
        acknowledge,
        "--record",
        "00000000-0000-4000-8000-000000000001",
        "--reason",
        "restored-from-backup",
        "--operator",
        "review",
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          NODE_ENV: "development",
          EKKLESIA_SEALER_DATABASE_URL: database.sealerUrl,
        },
      },
    ).catch((error: { code?: number; stderr?: string }) => error);
    const passedErr = String((passed as { stderr?: string }).stderr);
    expect(passedErr).toContain("No audit.restore.detected record with that identifier exists");
    expect(passedErr).not.toContain("converted");
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 60_000);

  it("checks the connected session against each role, whatever the URL said (P4 review)", async () => {
    const database = await installation("session");
    const sealerMode: SealerConnection = { databaseUrl: "unused", mode: "sealer" };
    const singleRole: SealerConnection = { databaseUrl: "unused", mode: "single-role" };
    const verdict = async (url: string, connection: SealerConnection, setRole?: string) => {
      const client = new Client({ connectionString: url });
      client.on("error", () => undefined);
      await client.connect();
      try {
        if (setRole !== undefined) {
          await client.query(`SET ROLE "${setRole}"`);
        }
        await verifySealerSession(client, connection);
        return "accepted";
      } catch (error) {
        expect(error).toBeInstanceOf(SealerConnectionError);
        return "refused";
      } finally {
        await client.end();
      }
    };
    expect(await verdict(database.sealerUrl, sealerMode)).toBe("accepted");
    expect(await verdict(database.ownerUrl, sealerMode)).toBe("refused");
    expect(await verdict(database.runtimeUrl, sealerMode)).toBe("refused");
    expect(await verdict(database.adminUrl, sealerMode)).toBe("refused");
    // A superuser that switched to the sealer role is still not the sealer logging in as itself.
    expect(await verdict(database.adminUrl, sealerMode, database.roles.sealer)).toBe("refused");
    for (const url of [
      database.adminUrl,
      database.ownerUrl,
      database.runtimeUrl,
      database.sealerUrl,
    ]) {
      expect(await verdict(url, singleRole)).toBe("refused");
    }
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 60_000);

  it("waits for a database it cannot reach yet, starting nothing, and stops cleanly", async () => {
    // A port nothing listens on: the session cannot be checked, so neither job may start.
    const waiting = startWorker({
      EKKLESIA_SEALER_DATABASE_URL:
        "postgresql://ekklesia_sealer:unused-password@127.0.0.1:9/ekklesia",
    });
    await until(
      "the worker says it is waiting",
      async () => waiting.output().includes("cannot connect to the database yet"),
      [waiting],
      30_000,
    );
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(waiting.child.exitCode).toBeNull();
    expect(waiting.output()).not.toContain("session is the sealer role");
    waiting.child.kill("SIGTERM");
    expect(await waiting.exited).toBe(0);
    expect(waiting.output()).not.toContain("unused-password");
  }, 60_000);

  it("waits, saying so truthfully, when the sealer role's password is wrong", async () => {
    const database = await installation("password");
    const wrong = new URL(database.sealerUrl);
    wrong.password = "not-the-sealer-password";
    const waiting = startWorker({ EKKLESIA_SEALER_DATABASE_URL: wrong.toString() });
    await until(
      "the worker says it cannot connect",
      async () => waiting.output().includes("or it refused this credential"),
      [waiting],
      30_000,
    );
    expect(waiting.child.exitCode).toBeNull();
    expect(await heldClaims(database.runtimeUrl)).toEqual([]);
    waiting.child.kill("SIGTERM");
    expect(await waiting.exited).toBe(0);
    expect(waiting.output()).not.toContain("not-the-sealer-password");
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 60_000);

  it("takes both claims back within seconds of a database restart, so Doctor's audit.worker passes again (#154)", async () => {
    const database = await installation("restart");
    const running = await workerFor(database, "restart");
    await until(
      "the worker holds both claims",
      async () => (await heldClaims(database.runtimeUrl)).length === 2,
      [running],
    );
    const before = await checkpointerGeneration(database.runtimeUrl);
    await restartDatabase(database.name, 3_000);
    // The worker checkpoints once a minute, its default. Only taking the claim back as soon as its
    // connection ended can hold both claims again this soon after the database is back.
    await until(
      "both claims are held again, within 15 s of the database's return",
      async () => (await heldClaims(database.runtimeUrl)).length === 2,
      [running],
      15_000,
    );
    // Still one holder of each, the sealer role, under a new claim.
    expect(await heldClaims(database.runtimeUrl)).toEqual([
      { namespace: "1500000012", role: database.roles.sealer },
      { namespace: "1500000013", role: database.roles.sealer },
    ]);
    expect(await checkpointerGeneration(database.runtimeUrl)).toBeGreaterThan(before);
    const pool = createValidatedPostgresPool(database.runtimeUrl);
    try {
      const check = securityAuditChecks(await readSecurityAuditDiagnosis(pool.pool)).find(
        (entry) => entry.id === "audit.worker",
      );
      expect(check?.status).toBe("pass");
    } finally {
      await pool.close();
    }
    // The same process throughout: it recovered, it was not restarted.
    expect(running.child.exitCode).toBeNull();
    running.child.kill("SIGTERM");
    expect(await running.exited).toBe(0);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 120_000);

  it("keeps the checkpointer's claim exclusive through a restart: its holder takes it back, a waiting worker still waits (#154)", async () => {
    const database = await installation("restart-two");
    const sealerPool = createValidatedPostgresPool(database.sealerUrl);
    const connect = async () => {
      const client = createValidatedPostgresClient(database.sealerUrl);
      await client.connect();
      return client;
    };
    const outcomes: string[] = [];
    const checkpointer = (name: string, firstPassDelayMs: number) =>
      startSecurityAuditCheckpointer({
        pool: sealerPool.pool,
        connect,
        signingKey: null,
        directory: null,
        firstPassDelayMs,
        passIntervalMs: 3_600_000,
        reclaimMs: 200,
        reclaimMaxMs: 1_000,
        log: () => undefined,
        onPass: (outcome) => outcomes.push(`${name}:${outcome}`),
      });
    const holders = async () =>
      (await heldClaims(database.runtimeUrl)).filter((claim) => claim.namespace === "1500000013");
    const holding = checkpointer("holding", 0);
    const waiting = checkpointer("waiting", 3_600_000);
    try {
      await until("one checkpointer holds the claim", async () => (await holders()).length === 1);
      expect(await waiting.passNow()).toEqual({ status: "not-held" });
      const before = await checkpointerGeneration(database.runtimeUrl);
      await restartDatabase(database.name, 2_000);
      await until(
        "the claim is held again, within 5 s of the database's return",
        async () => (await holders()).length === 1,
        [],
        5_000,
      );
      // While the database was away, the holder tried again and backed off; it did not wait an hour.
      expect(outcomes).toContain("holding:error:SECURITY_AUDIT_STORE_UNAVAILABLE");
      // The lock still decides: one holder, under a new claim, and the waiting one still waits.
      expect(await holders()).toEqual([{ namespace: "1500000013", role: database.roles.sealer }]);
      expect(await checkpointerGeneration(database.runtimeUrl)).toBeGreaterThan(before);
      expect(await waiting.passNow()).toEqual({ status: "not-held" });
      expect(outcomes.filter((outcome) => outcome.startsWith("waiting:"))).toEqual([
        "waiting:not-held",
        "waiting:not-held",
      ]);
      expect(await holding.passNow()).not.toEqual({ status: "not-held" });
    } finally {
      await waiting.stop();
      await holding.stop();
      await sealerPool.close();
    }
    // Both stopped: the claim was let go, and letting it go asked for no retry.
    expect(await holders()).toEqual([]);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 60_000);

  it("takes the claim back soon when it is lost during a pass that still succeeds (#154)", async () => {
    const database = await installation("lost-mid-pass");
    const sealerPool = createValidatedPostgresPool(database.sealerUrl);
    // The loss comes where no check follows it: just after the pass has checked its claim, before
    // the rest of the pass, which still succeeds (nothing it writes depends on that connection).
    // The pass goes on only once the worker has seen the claim's connection end, so the order is
    // fixed, not raced.
    let armed = true;
    let checked = false;
    const claims: Client[] = [];
    const backend = (client: Client) => (client as unknown as { processID: number }).processID;
    const connect = async () => {
      const client = createValidatedPostgresClient(database.sealerUrl);
      await client.connect();
      claims.push(client);
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      Object.assign(client, {
        query: async (...args: unknown[]) => {
          const result = await query(...args);
          if (armed && typeof args[0] === "string" && args[0].includes("pg_locks")) {
            checked = true;
          }
          return result;
        },
      });
      return client;
    };
    const loseClaim = async () => {
      const claim = claims.at(-1);
      if (claim === undefined) {
        throw new Error("No claim was taken.");
      }
      const ended = new Promise<void>((resolve) => claim.once("end", () => resolve()));
      // What a database restart does to the claim's session, and to no other.
      await rows(adminDatabaseUrl(), "SELECT pg_terminate_backend($1::int)", [backend(claim)]);
      await ended;
    };
    const patched = new WeakSet<object>();
    const pool = {
      connect: async () => {
        const client = await sealerPool.pool.connect();
        if (!patched.has(client)) {
          patched.add(client);
          const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
          Object.assign(client, {
            query: async (...args: unknown[]) => {
              if (checked) {
                checked = false;
                armed = false;
                await loseClaim();
              }
              return query(...args);
            },
          });
        }
        return client;
      },
    } as unknown as Pool;
    const outcomes: string[] = [];
    const checkpointer = startSecurityAuditCheckpointer({
      pool,
      connect,
      signingKey: null,
      directory: null,
      firstPassDelayMs: 0,
      passIntervalMs: 3_600_000,
      reclaimMs: 200,
      reclaimMaxMs: 1_000,
      log: () => undefined,
      onPass: (outcome) => outcomes.push(outcome),
    });
    const holders = async () =>
      (await heldClaims(database.runtimeUrl)).filter((claim) => claim.namespace === "1500000013");
    try {
      await until("the first pass ends", async () => outcomes.length >= 1);
      // The pass that lost its claim still succeeded, so nothing failed to back off from...
      expect(armed).toBe(false);
      expect(outcomes[0]).not.toMatch(/^error:|^not-held$/u);
      // ...and still the claim is taken back within seconds, not at the next pass an hour away.
      await until(
        "the claim is held again, on a new connection, within 5 s",
        async () => claims.length === 2 && (await holders()).length === 1,
        [],
        5_000,
      );
      await until("the second pass ends", async () => outcomes.length >= 2);
      expect(outcomes[1]).not.toMatch(/^error:|^not-held$/u);
      expect(claims.map(backend)[0]).not.toBe(claims.map(backend)[1]);
    } finally {
      await checkpointer.stop();
      await sealerPool.close();
    }
    // Taken back once: after that the usual interval, an hour here, so no third pass but stop's own.
    expect(outcomes).toHaveLength(3);
    expect(await holders()).toEqual([]);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 60_000);

  it("stops both jobs on a changed protection, and resumes once it is restored", async () => {
    const database = await installation("tamper");
    const sealerPool = createValidatedPostgresPool(database.sealerUrl);
    const connect = async () => {
      const client = createValidatedPostgresClient(database.sealerUrl);
      await client.connect();
      return client;
    };
    const outcomes: string[] = [];
    const sealer = startSecurityAuditSealer({
      pool: sealerPool.pool,
      connect,
      intervalMs: 3_600_000,
      log: () => undefined,
      onPass: (outcome) => outcomes.push(`sealer:${outcome}`),
    });
    const checkpointer = startSecurityAuditCheckpointer({
      pool: sealerPool.pool,
      connect,
      signingKey: null,
      directory: null,
      firstPassDelayMs: 3_600_000,
      passIntervalMs: 3_600_000,
      log: () => undefined,
      onPass: (outcome) => outcomes.push(`checkpointer:${outcome}`),
    });
    const owner = new Client({ connectionString: database.ownerUrl });
    await owner.connect();
    try {
      await append(database.runtimeUrl, 3);
      expect(await sealer.passNow()).toMatchObject({ status: "sealed", sealed: 3 });
      await owner.query(
        "ALTER TABLE ekklesia_core_security_audit_link DISABLE TRIGGER ekklesia_core_security_audit_link_refuse_change",
      );
      await append(database.runtimeUrl, 2);
      expect(await sealer.passNow()).toMatchObject({ status: "integrity-failed" });
      expect(await checkpointer.passNow()).toMatchObject({ status: "integrity-failed" });
      expect(await unsealed(database.runtimeUrl)).toBe(2);
      expect(outcomes).toEqual([
        "sealer:sealed",
        "sealer:integrity-failed",
        "checkpointer:integrity-failed",
      ]);
      await owner.query(
        "ALTER TABLE ekklesia_core_security_audit_link ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_link_refuse_change",
      );
      expect(await sealer.passNow()).toMatchObject({ status: "sealed", sealed: 2 });
      expect(await checkpointer.passNow()).toMatchObject({ status: "checkpointed" });
    } finally {
      await sealer.stop();
      await checkpointer.stop();
      await owner.end();
      await sealerPool.close();
    }
    await expectSealedOnce(database.runtimeUrl, 5);
    await dropRestrictedDatabase(database.name);
    tracked.delete(database.name);
  }, 60_000);
});

describe("single-role mode: an installation not yet converted (ADR 0084 §7)", () => {
  it("runs with DATABASE_URL as the one role, which owns the audit, and the API's role may seal there too", async () => {
    counter += 1;
    const name = `ekk_worker_legacy_${process.pid}_${counter}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const admin = new Client({ connectionString: adminDatabaseUrl() });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    } finally {
      await admin.end();
    }
    // Every migration as the bootstrap superuser, no roles, no reconciliation: today's unconverted
    // installation (the reference deployment before conversion).
    const single = databaseUrl(name);
    const modules = await temporaryDirectory("legacy-modules");
    await applyModuleMigrations({
      aggregate: await discoverAllMigrations({
        coreMigrationsDirectory,
        moduleDiscovery: {
          moduleSdkVersion: "0.1.0",
          modulesDirectory: modules,
          platformVersion: "0.1.0",
        },
      }),
      database: createPostgresMigrationDatabase(single),
    });
    const legacy = startWorker({ DATABASE_URL: single });
    try {
      await append(single, 12);
      await until("everything is sealed", async () => (await unsealed(single)) === 0, [legacy]);
      expect(legacy.output()).toContain("single-role mode");
      await expectSealedOnce(single, 12);
      const pool = createValidatedPostgresPool(single);
      try {
        const checks = securityAuditChecks(await readSecurityAuditDiagnosis(pool.pool));
        expect(checks.find((check) => check.id === "audit.worker")?.status).toBe("pass");
        // Single-role mode: reduced, and said so, never a pass (D6).
        expect(checks.find((check) => check.id === "audit.privileges")?.status).toBe("warning");
      } finally {
        await pool.close();
      }
    } finally {
      legacy.child.kill("SIGTERM");
      expect(await legacy.exited).toBe(0);
    }
    await dropRestrictedDatabase(name);
    tracked.delete(name);
  }, 120_000);
});
