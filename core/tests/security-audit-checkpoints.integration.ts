import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SECURITY_AUDIT_FINDINGS_LISTED } from "../src/audit/assurance.js";
import {
  STORED_SECURITY_AUDIT_RECORD_COLUMNS,
  type StoredSecurityAuditRecord,
  securityAuditGenesisHash,
  securityAuditLinkHash,
  securityAuditRecordHash,
} from "../src/audit/canonical.js";
import {
  readSecurityAuditAnchorFile,
  readSecurityAuditGapAcknowledgements,
  readSecurityAuditGapClassifications,
  SECURITY_AUDIT_CHECKPOINT_FILE,
  writeSecurityAuditGapAcknowledgement,
  writeSecurityAuditGapClassification,
} from "../src/audit/checkpoint-file.js";
import {
  parseSecurityAuditAnchorFile,
  serializeSecurityAuditAnchorFile,
  verifySecurityAuditCheckpointSignature,
} from "../src/audit/checkpoint-format.js";
import { readSecurityAuditDiagnosis } from "../src/audit/diagnosis.js";
import { exportSecurityAudit } from "../src/audit/export.js";
import { readSecurityAuditHostEvidence } from "../src/audit/host-evidence.js";
import {
  acknowledgeSecurityAuditGap,
  appendSecurityAuditRecordWith,
  classifySecurityAuditRestore,
  readSecurityAuditRecordedRestores,
  registerSecurityAuditSigningKey,
  type SecurityAuditCheckpointer,
  securityAuditAbandonedBranches,
  startSecurityAuditCheckpointer,
  verifySecurityAudit,
} from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  type SecurityAuditStoreDefinitions,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import {
  createSecurityAuditSigningKey,
  loadSecurityAuditSigningKey,
  type SecurityAuditSigningKey,
} from "../src/audit/signing-key.js";
import { main as auditVerify } from "../src/cli/audit-verify.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { securityAuditChecks } from "../src/diagnostics/security-audit-checks.js";
import { claimSnapshotReader } from "../src/events/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * Checkpoints, the host's checkpoint file, anchors, gap acknowledgement, the export, and the audit
 * worker against real PostgreSQL (ADR 0080 slice 3; Stage 2 implementation plan, task 12). Everything
 * under test runs as the restricted runtime role; every attack runs as the owner role, the strongest
 * identity an installation's own services hold, which can disable a trigger and rewrite a row. Time is
 * a clock the test moves, never a timer it waits on.
 */

const run = promisify(execFile);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const coreDist = path.join(repositoryRoot, "core", "dist");
const tracked = new Set<string>();
const scratch: string[] = [];
let counter = 0;

afterAll(async () => {
  for (const name of [...tracked]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
  for (const directory of scratch) {
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

async function temporaryDirectory(label: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), `ekklesia-${label}-`));
  scratch.push(directory);
  return directory;
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function rows<Row extends QueryResultRow>(
  client: Client | Pool,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

async function errorOf(work: () => Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await work();
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("Expected the operation to fail.");
}

interface Installation {
  readonly url: string;
  readonly pool: Pool;
  /** The audit worker's sealer role (ADR 0084 P4): sealing and checkpoints run as it. */
  readonly sealerUrl: string;
  readonly sealerPool: Pool;
  readonly admin: Client;
  readonly store: SecurityAuditStoreDefinitions;
  readonly directory: string;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  counter += 1;
  const name = `ekk_ckpt_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const database = await createRestrictedDatabase(name);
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
    database: createPostgresMigrationDatabase(ownerUrlFor(database.runtimeUrl)),
    privileges: privilegesFor(database.runtimeUrl),
  });
  await assertRestrictedRuntime(database.runtimeUrl);
  const { pool, close } = createValidatedPostgresPool(database.runtimeUrl);
  const sealer = createValidatedPostgresPool(database.sealerUrl);
  const admin = await connect(ownerUrlFor(database.runtimeUrl));
  const store = await resolveSecurityAuditStore(pool);
  if (store === undefined) {
    throw new Error("The audit store was not created.");
  }
  return {
    url: database.runtimeUrl,
    pool,
    sealerUrl: database.sealerUrl,
    sealerPool: sealer.pool,
    admin,
    store,
    directory: await temporaryDirectory("audit-dir"),
    close: async () => {
      await admin.end().catch(() => undefined);
      await sealer.close();
      await close();
      await dropRestrictedDatabase(name).catch(() => undefined);
      tracked.delete(name);
    },
  };
}

const dedicated = (url: string) => async () => {
  const client = createValidatedPostgresClient(url);
  await client.connect();
  return client;
};

async function appendRecords(audit: Installation, count: number, from: number): Promise<void> {
  for (let index = from; index < from + count; index += 1) {
    await appendSecurityAuditRecordWith(audit.pool, {
      action: "grant.create",
      actor: { kind: "account", id: `user-actor-${index}` },
      permissionId: "calendar.events.read",
      subjectAccountId: `user-subject-${index}`,
      targetId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    });
  }
}

/** Seals everything committed, as the audit worker's sealer does, as the sealer role (P4). */
async function sealAll(audit: Installation): Promise<void> {
  const claim = await claimSnapshotReader({
    connect: dedicated(audit.sealerUrl),
    cursor: audit.store.cursor,
    identity: SECURITY_AUDIT_SEALER_IDENTITY,
    key: SECURITY_AUDIT_SEALER_LOCK_KEY,
    kind: "audit-sealer",
  });
  if (claim === undefined) {
    throw new Error("The sealer could not be claimed.");
  }
  try {
    for (;;) {
      const pass = await sealSecurityAudit({ pool: audit.sealerPool, claim, store: audit.store });
      if (pass.status === "idle") {
        return;
      }
      if (pass.status !== "sealed") {
        throw new Error(`Sealing stopped: ${pass.status}`);
      }
    }
  } finally {
    await claim.release();
  }
}

async function head(audit: Installation): Promise<number> {
  return Number(
    (
      await rows<{ head: string | null }>(
        audit.admin,
        "SELECT max(seq)::text AS head FROM ekklesia_core_security_audit_link",
      )
    )[0]?.head ?? 0,
  );
}

async function checkpointRows(audit: Installation) {
  return rows<{ seq: string; key_id: string | null; at: string }>(
    audit.admin,
    `SELECT seq::text, key_id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
       FROM ekklesia_core_security_audit_checkpoint ORDER BY number`,
  );
}

async function newKey(): Promise<{ key: SecurityAuditSigningKey; path: string }> {
  const directory = await temporaryDirectory("key");
  const keyPath = path.join(directory, "signing-key.pem");
  await createSecurityAuditSigningKey(keyPath);
  return { key: await loadSecurityAuditSigningKey(keyPath), path: keyPath };
}

/** A clock the test moves. It starts three days in the past, so moving it a day and more forward
 * never passes the database's own clock (the checkpoint function refuses a time more than ten
 * minutes ahead of it). */
class Clock {
  #now: number;
  constructor(start = Date.now() - 3 * 24 * 60 * 60_000) {
    this.#now = start;
  }
  now = () => new Date(this.#now);
  advance(minutes: number): void {
    this.#now += minutes * 60_000;
  }
}

function checkpointer(
  audit: Installation,
  options: {
    key: SecurityAuditSigningKey | null;
    clock?: Clock;
    directory?: string | null;
  },
): SecurityAuditCheckpointer {
  return startSecurityAuditCheckpointer({
    pool: audit.sealerPool,
    connect: dedicated(audit.sealerUrl),
    signingKey: options.key,
    directory: options.directory === undefined ? audit.directory : options.directory,
    now: options.clock?.now ?? (() => new Date()),
    // Passes run only when a test asks for one.
    firstPassDelayMs: 3_600_000,
    passIntervalMs: 3_600_000,
    log: () => undefined,
  });
}

async function hostFile(audit: Installation) {
  const read = await readSecurityAuditAnchorFile(
    path.join(audit.directory, SECURITY_AUDIT_CHECKPOINT_FILE),
  );
  if (read.status !== "ok") {
    throw new Error(`The checkpoint file is ${read.status}.`);
  }
  return read.file;
}

async function hostEvidence(audit: Installation, publicKeyFile?: string) {
  return readSecurityAuditHostEvidence({ directory: audit.directory, publicKeyFile });
}

/** As the owner: lifts the refusal triggers on records, links, and checkpoints for `work`. */
async function tamper(audit: Installation, work: () => Promise<void>): Promise<void> {
  const triggers = [
    ["ekklesia_core_security_audit", "ekklesia_core_security_audit_refuse_delete"],
    ["ekklesia_core_security_audit", "ekklesia_core_security_audit_refuse_update"],
    ["ekklesia_core_security_audit_link", "ekklesia_core_security_audit_link_refuse_change"],
    [
      "ekklesia_core_security_audit_checkpoint",
      "ekklesia_core_security_audit_checkpoint_refuse_change",
    ],
  ] as const;
  for (const [table, trigger] of triggers) {
    await audit.admin.query(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
  }
  try {
    await work();
  } finally {
    for (const [table, trigger] of triggers) {
      await audit.admin.query(`ALTER TABLE "${table}" ENABLE ALWAYS TRIGGER "${trigger}"`);
    }
  }
}

/** Rewrites links from `from` to the head with every hash recomputed, as an attacker would. */
async function recomputeLinks(audit: Installation, from: number): Promise<void> {
  const installation = await rows<{ id: string }>(
    audit.admin,
    "SELECT installation_id::text AS id FROM ekklesia_core_installation",
  );
  const links = await rows<{ seq: string; record_id: string; prev: Buffer }>(
    audit.admin,
    "SELECT seq::text, record_id::text, prev_link_hash AS prev FROM ekklesia_core_security_audit_link ORDER BY seq",
  );
  let previous = securityAuditGenesisHash(installation[0]?.id as string);
  for (const link of links) {
    const seq = BigInt(link.seq);
    if (seq >= BigInt(from)) {
      const [record] = await rows<StoredSecurityAuditRecord>(
        audit.admin,
        `SELECT ${STORED_SECURITY_AUDIT_RECORD_COLUMNS} FROM ekklesia_core_security_audit AS a WHERE a.id = $1`,
        [link.record_id],
      );
      const recordHash = securityAuditRecordHash(record as StoredSecurityAuditRecord);
      const linkHash = securityAuditLinkHash(previous, seq, recordHash);
      await audit.admin.query(
        `UPDATE ekklesia_core_security_audit_link
            SET record_hash = $2, prev_link_hash = $3, link_hash = $4 WHERE seq = $1`,
        [link.seq, recordHash, previous, linkHash],
      );
      previous = linkHash;
    } else {
      const [stored] = await rows<{ link_hash: Buffer }>(
        audit.admin,
        "SELECT link_hash FROM ekklesia_core_security_audit_link WHERE seq = $1",
        [link.seq],
      );
      previous = stored?.link_hash as Buffer;
    }
  }
}

describe("checkpoints, signed by the audit worker (ADR 0080 §6, plan task 12)", () => {
  it("checkpoints at start, after 15 minutes of new links, daily without them, and at shutdown, writing no record of its own", async () => {
    const audit = await installation("timing");
    const clock = new Clock();
    const { key } = await newKey();
    try {
      await appendRecords(audit, 3, 1);
      await sealAll(audit);
      const records = async () =>
        Number(
          (
            await rows<{ n: string }>(
              audit.admin,
              "SELECT count(*)::text AS n FROM ekklesia_core_security_audit",
            )
          )[0]?.n,
        );
      const before = await records();
      const worker = checkpointer(audit, { key, clock });

      const first = await worker.passNow();
      expect(first).toMatchObject({ status: "checkpointed", fileWritten: true });
      expect(first.status === "checkpointed" && first.checkpoint.seq).toBe("3");
      const installationId = (
        await rows<{ id: string }>(
          audit.admin,
          "SELECT installation_id::text AS id FROM ekklesia_core_installation",
        )
      )[0]?.id as string;
      const file = await hostFile(audit);
      expect(file.signingKeys).toEqual([{ keyId: key.keyId, publicKey: key.publicKey }]);
      expect(
        verifySecurityAuditCheckpointSignature(
          installationId,
          file.checkpoints[0] as never,
          key.rawPublicKey,
        ),
      ).toBe(true);
      // No audit.checkpoint record: a record per checkpoint would always leave a new link to sign.
      expect(await records()).toBe(before);

      clock.advance(5);
      expect(await worker.passNow()).toMatchObject({ status: "idle", reason: "not-due" });
      await appendRecords(audit, 2, 4);
      await sealAll(audit);
      clock.advance(5);
      expect(await worker.passNow()).toMatchObject({ status: "idle", reason: "not-due" });
      clock.advance(6);
      const fifteen = await worker.passNow();
      expect(fifteen.status === "checkpointed" && fifteen.checkpoint.seq).toBe("5");

      clock.advance(23 * 60);
      expect(await worker.passNow()).toMatchObject({ status: "idle", reason: "not-due" });
      clock.advance(60);
      const daily = await worker.passNow();
      expect(daily.status === "checkpointed" && daily.checkpoint.seq).toBe("5");

      await appendRecords(audit, 1, 6);
      await sealAll(audit);
      clock.advance(1);
      await worker.stop();
      const stored = await checkpointRows(audit);
      expect(stored.map((row) => row.seq)).toEqual(["3", "5", "5", "6"]);
      expect(stored.every((row) => row.key_id === key.keyId)).toBe(true);
      expect((await hostFile(audit)).checkpoints.map((entry) => entry.seq)).toEqual([
        "3",
        "5",
        "5",
        "6",
      ]);
      expect(await records()).toBe(before + 3);
    } finally {
      await audit.close();
    }
  });

  it("commits to the database first, and repairs a file a crash left behind on the next start", async () => {
    const audit = await installation("crash");
    const { key } = await newKey();
    try {
      await appendRecords(audit, 3, 1);
      await sealAll(audit);
      const first = checkpointer(audit, { key });
      await first.passNow();
      await first.stop();
      expect((await hostFile(audit)).checkpoints.map((entry) => entry.seq)).toEqual(["3"]);

      // A worker that died after its checkpoint committed and before it replaced the file.
      await appendRecords(audit, 2, 4);
      await sealAll(audit);
      const crashed = checkpointer(audit, { key, directory: null });
      expect(await crashed.passNow()).toMatchObject({ status: "checkpointed", fileWritten: false });
      await crashed.stop();
      expect((await hostFile(audit)).checkpoints.map((entry) => entry.seq)).toEqual(["3"]);

      const restarted = checkpointer(audit, { key });
      expect(await restarted.passNow()).toMatchObject({
        status: "idle",
        reason: "not-due",
        fileWritten: true,
      });
      await restarted.stop();
      const repaired = await hostFile(audit);
      expect(repaired.checkpoints.map((entry) => entry.seq)).toEqual(["3", "5"]);
      expect(repaired.checkpoints.at(-1)?.at).toBe((await checkpointRows(audit)).at(-1)?.at);
    } finally {
      await audit.close();
    }
  });

  it("keeps an unreadable checkpoint file, removes a partial one, and starts anew", async () => {
    const audit = await installation("corrupt");
    const { key } = await newKey();
    try {
      await appendRecords(audit, 2, 1);
      await sealAll(audit);
      await writeFile(
        path.join(audit.directory, SECURITY_AUDIT_CHECKPOINT_FILE),
        '{"format":"ekkl',
      );
      await writeFile(path.join(audit.directory, ".checkpoints.json.77.0123456789abcdef.tmp"), "{");
      const worker = checkpointer(audit, { key });
      expect(await worker.passNow()).toMatchObject({ status: "checkpointed", fileWritten: true });
      await worker.stop();
      expect((await readdir(audit.directory)).sort()).toEqual([
        SECURITY_AUDIT_CHECKPOINT_FILE,
        "retained",
      ]);
      const retained = await readdir(path.join(audit.directory, "retained"));
      expect(retained).toHaveLength(1);
      expect(retained[0]).toMatch(/^checkpoints-unreadable-\d{8}T\d{6}Z\.json$/u);
      expect(
        await readFile(path.join(audit.directory, "retained", retained[0] as string), "utf8"),
      ).toBe('{"format":"ekkl');
    } finally {
      await audit.close();
    }
  });

  it("lets one worker checkpoint at a time, and refuses a checkpoint from a superseded claim", async () => {
    const audit = await installation("fencing");
    const { key } = await newKey();
    try {
      await appendRecords(audit, 2, 1);
      await sealAll(audit);
      const holder = checkpointer(audit, { key });
      const waiting = checkpointer(audit, { key, directory: await temporaryDirectory("second") });
      expect(await holder.passNow()).toMatchObject({ status: "checkpointed" });
      expect(await waiting.passNow()).toEqual({ status: "not-held" });

      // The sealer role may call the claim and checkpoint functions (P4), and they still check the
      // lock and the generation. The runtime role may call neither (42501), and neither role may
      // write a checkpoint or the claim directly.
      const sealer = await connect(audit.sealerUrl);
      const runtime = await connect(audit.url);
      try {
        const [{ generation } = { generation: "" }] = await rows<{ generation: string }>(
          sealer,
          "SELECT generation::text FROM ekklesia_core_security_audit_checkpointer",
        );
        const link = (
          await rows<{ link_hash: Buffer }>(
            sealer,
            "SELECT link_hash FROM ekklesia_core_security_audit_link WHERE seq = 2",
          )
        )[0]?.link_hash;
        const record = (client: Client, generationToUse: string) =>
          client.query(
            "SELECT ekklesia_core_security_audit_record_checkpoint($1, 2, $2, now() + interval '1 hour', NULL, NULL)",
            [generationToUse, link],
          );
        // Without the advisory lock, the claim function refuses; an old generation is refused.
        expect(
          (
            await errorOf(() =>
              sealer.query("SELECT ekklesia_core_security_audit_checkpointer_claim()"),
            )
          ).code,
        ).toBe("E2C01");
        expect((await errorOf(() => record(sealer, String(Number(generation) - 1)))).code).toBe(
          "E2F01",
        );
        // The runtime role: refused before either function's checks run, even with the generation.
        expect(
          (
            await errorOf(() =>
              runtime.query("SELECT ekklesia_core_security_audit_checkpointer_claim()"),
            )
          ).code,
        ).toBe("42501");
        expect((await errorOf(() => record(runtime, generation))).code).toBe("42501");
        for (const client of [sealer, runtime]) {
          expect(
            (
              await errorOf(() =>
                client.query(
                  "INSERT INTO ekklesia_core_security_audit_checkpoint (seq, link_hash, at, recorded_at) VALUES (2, $1, now(), now())",
                  [link],
                ),
              )
            ).code,
          ).toBe("42501");
          expect(
            (
              await errorOf(() =>
                client.query("UPDATE ekklesia_core_security_audit_checkpointer SET generation = 0"),
              )
            ).code,
          ).toBe("42501");
        }
      } finally {
        await sealer.end();
        await runtime.end();
      }
      // Not even the owner may change or remove a checkpoint, or the claim row.
      for (const statement of [
        "UPDATE ekklesia_core_security_audit_checkpoint SET seq = 1",
        "DELETE FROM ekklesia_core_security_audit_checkpoint",
        "TRUNCATE ekklesia_core_security_audit_checkpoint",
        "DELETE FROM ekklesia_core_security_audit_checkpointer",
      ]) {
        expect((await errorOf(() => audit.admin.query(statement))).message).toMatch(/is refused/u);
      }
      await holder.stop();
      // Once the holder is gone, the other takes over with a new generation.
      expect(await waiting.passNow()).toMatchObject({ status: "idle" });
      await waiting.stop();
    } finally {
      await audit.close();
    }
  });
});

describe("what a database attacker cannot hide (ADR 0080 slice 3)", () => {
  it("stops signing when a checkpoint its own key signed no longer matches its link", async () => {
    const audit = await installation("stale");
    const { key } = await newKey();
    try {
      await appendRecords(audit, 3, 1);
      await sealAll(audit);
      const first = checkpointer(audit, { key });
      await first.passNow();
      await first.stop();
      // A checkpoint that reached the database but never the file (a crash between the two).
      await appendRecords(audit, 2, 4);
      await sealAll(audit);
      const crashed = checkpointer(audit, { key, directory: null });
      await crashed.passNow();
      await crashed.stop();
      // Then the links it covers are rewritten, every hash recomputed: the chain from the file's
      // anchor still recomputes, so only that stale checkpoint shows it.
      await tamper(audit, async () => {
        await audit.admin.query(
          "UPDATE ekklesia_core_security_audit SET actor_id = 'user-rewritten' WHERE actor_id = 'user-actor-5'",
        );
        await recomputeLinks(audit, 5);
      });
      const before = (await checkpointRows(audit)).length;
      const restarted = checkpointer(audit, { key });
      expect(await restarted.passNow()).toEqual({ status: "chain-problem", firstSeq: "5" });
      await restarted.stop();
      expect((await checkpointRows(audit)).length).toBe(before);
      expect((await hostFile(audit)).checkpoints.map((entry) => entry.seq)).toEqual(["3"]);
    } finally {
      await audit.close();
    }
  });

  it("fails a chain rewritten with every hash recomputed against the signed host file, and never signs it", async () => {
    const audit = await installation("rewrite");
    const { key, path: keyPath } = await newKey();
    try {
      await appendRecords(audit, 5, 1);
      await sealAll(audit);
      const worker = checkpointer(audit, { key });
      await worker.passNow();
      await tamper(audit, async () => {
        await audit.admin.query(
          "UPDATE ekklesia_core_security_audit SET actor_id = 'user-someone-else' WHERE actor_id = 'user-actor-3'",
        );
        await recomputeLinks(audit, 3);
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_checkpoint");
      });
      // Internally perfect: the database alone shows nothing.
      const alone = await verifySecurityAudit(audit.pool);
      expect(alone.counts).toMatchObject({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
      expect(alone.assurance.state).toBe("completeness-cannot-be-established");

      const evidence = await hostEvidence(audit, `${keyPath}.pub`);
      const anchored = await verifySecurityAudit(audit.pool, evidence);
      expect(anchored.assurance.state).toBe("problem-found");
      expect(anchored.findings).toContainEqual(
        expect.objectContaining({ kind: "rewritten", fromSeq: "5", evidence: "anchor" }),
      );
      // The worker sees the file disagree, records the gap once, and signs nothing.
      const pass = await worker.passNow();
      expect(pass.status).toBe("restore-gap");
      expect(await checkpointRows(audit)).toEqual([]);
      expect(await worker.passNow()).toMatchObject({
        status: "restore-gap",
        recordId: pass.status === "restore-gap" ? pass.recordId : "",
      });
      await worker.stop();
    } finally {
      await audit.close();
    }
  });

  it("never trusts a signing key registered by a database write", async () => {
    const audit = await installation("forged-key");
    const { key, path: keyPath } = await newKey();
    const { key: attacker } = await newKey();
    try {
      await appendRecords(audit, 3, 1);
      await sealAll(audit);
      const worker = checkpointer(audit, { key });
      await worker.passNow();
      await worker.stop();
      // Anyone holding the database role can register a key: the record is only informational.
      await registerSecurityAuditSigningKey(audit.pool, {
        keyId: attacker.keyId,
        rawPublicKey: attacker.rawPublicKey,
        operator: { label: "attacker" },
      });
      await tamper(audit, async () => {
        await audit.admin.query(
          "UPDATE ekklesia_core_security_audit SET outcome = 'succeeded', actor_id = 'user-forged' WHERE actor_id = 'user-actor-1'",
        );
        await recomputeLinks(audit, 1);
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_checkpoint");
      });
      const [{ id = "", link_hash: linkHash = Buffer.alloc(0) } = {}] = await rows<{
        id: string;
        link_hash: Buffer;
      }>(
        audit.admin,
        `SELECT (SELECT installation_id::text FROM ekklesia_core_installation) AS id, link_hash
           FROM ekklesia_core_security_audit_link ORDER BY seq DESC LIMIT 1`,
      );
      const { signSecurityAuditCheckpoint } = await import("../src/audit/checkpoint-format.js");
      const forged = signSecurityAuditCheckpoint(
        id,
        {
          seq: String(await head(audit)),
          linkHash: linkHash.toString("hex"),
          at: "2026-11-16T12:00:00.000000Z",
        },
        attacker,
      );
      await audit.admin.query(
        "INSERT INTO ekklesia_core_security_audit_checkpoint (seq, link_hash, at, key_id, signature, recorded_at) VALUES ($1, $2, $3, $4, decode($5, 'base64'), now())",
        [forged.seq, linkHash, forged.at, forged.keyId, forged.signature],
      );
      const report = await verifySecurityAudit(
        audit.pool,
        await hostEvidence(audit, `${keyPath}.pub`),
      );
      expect(report.checkpoints).toMatchObject({ untrustedKey: 1, valid: 0 });
      expect(report.trustedKeys.map((entry) => entry.keyId)).toEqual([key.keyId]);
      expect(report.assurance.state).toBe("problem-found");
    } finally {
      await audit.close();
    }
  });

  it("reports deleted newest records as incomplete without an anchor and truncated with one; the worker stops until an acknowledgement that erases nothing", async () => {
    const audit = await installation("truncate");
    const { key, path: keyPath } = await newKey();
    const clock = new Clock();
    try {
      await appendRecords(audit, 8, 1);
      await sealAll(audit);
      const worker = checkpointer(audit, { key, clock });
      await worker.passNow();
      await tamper(audit, async () => {
        await audit.admin.query(
          `DELETE FROM ekklesia_core_security_audit WHERE id IN
             (SELECT record_id FROM ekklesia_core_security_audit_link WHERE seq > 5)`,
        );
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_link WHERE seq > 5");
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_checkpoint");
      });
      const without = await verifySecurityAudit(audit.pool);
      expect(without.counts).toMatchObject({ truncated: 0, rewritten: 0, missing: 0 });
      expect(without.assurance.state).toBe("completeness-cannot-be-established");

      const evidence = await hostEvidence(audit, `${keyPath}.pub`);
      const anchored = await verifySecurityAudit(audit.pool, evidence);
      expect(anchored.findings).toContainEqual(
        expect.objectContaining({ kind: "truncated", fromSeq: "6", throughSeq: "8" }),
      );

      const gap = await worker.passNow();
      expect(gap).toMatchObject({ status: "restore-gap", anchorSeq: "8", databaseHead: "5" });
      const recordId = gap.status === "restore-gap" ? gap.recordId : "";
      const [detected] = await rows<{ metadata: Record<string, unknown> }>(
        audit.admin,
        "SELECT metadata FROM ekklesia_core_security_audit WHERE id = $1",
        [recordId],
      );
      expect(detected?.metadata).toMatchObject({
        evidence: "anchor",
        databaseHead: 5,
        anchorSeq: 8,
        anchorKind: "host-checkpoint-file",
        missingAtLeast: 3,
      });
      const doctor = async () =>
        securityAuditChecks(
          await readSecurityAuditDiagnosis(audit.pool, {
            hostEvidence: await hostEvidence(audit, `${keyPath}.pub`),
          }),
        ).find((check) => check.id === "audit.checkpoints")?.status;
      expect(await doctor()).toBe("failure");

      await expect(
        acknowledgeSecurityAuditGap(audit.pool, {
          recordId: "00000000-0000-4000-8000-0000000000aa",
          reason: "investigated",
          operator: { label: "ops" },
        }),
      ).rejects.toMatchObject({ code: "SECURITY_AUDIT_GAP_NOT_FOUND" });
      // A forged acknowledgement: a row anyone holding the runtime role can append. It resumes
      // nothing, and Doctor still fails.
      await appendSecurityAuditRecordWith(audit.pool, {
        action: "audit.gap.acknowledge",
        actor: { kind: "operator" },
        authority: "operator",
        operatorLabel: { label: "forged" },
        causedBy: recordId,
        idempotencyKey: `audit.gap.acknowledge:${recordId}`,
        metadata: { reason: "investigated" },
      });
      expect(await worker.passNow()).toMatchObject({
        status: "restore-gap",
        acknowledgedInDatabaseOnly: true,
        recordId,
      });
      expect(await doctor()).toBe("failure");
      expect(await readdir(audit.directory)).not.toContain("retained");

      // The operator's acknowledgement, made where the audit directory is writable: a record of its
      // own, and the marker on this host naming exactly that record. As the audit service's role,
      // with the host's evidence, which restored-from-backup is checked against (ADR 0102 §15).
      const acknowledgement = await acknowledgeSecurityAuditGap(audit.sealerPool, {
        recordId,
        reason: "restored-from-backup",
        operator: { label: "ops", systemUser: "root" },
        evidence: await hostEvidence(audit, `${keyPath}.pub`),
      });
      await writeSecurityAuditGapAcknowledgement(audit.directory, recordId, {
        reason: "restored-from-backup",
        acknowledgementId: acknowledgement.acknowledgementId,
      });
      await sealAll(audit);
      clock.advance(1);
      const resumed = await worker.passNow();
      expect(resumed).toMatchObject({ status: "checkpointed" });
      await worker.stop();
      // The evidence stays: retained, still read, still reported.
      const retained = await readdir(path.join(audit.directory, "retained"));
      expect(retained).toEqual([expect.stringMatching(/^checkpoints-restore-gap-/u)]);
      const after = await verifySecurityAudit(
        audit.pool,
        await hostEvidence(audit, `${keyPath}.pub`),
      );
      expect(after.assurance.state).toBe("problem-found");
      // Sealing resumed, so sequence numbers after the restored head are used again: the retained
      // anchor still contradicts the database at the link it names (truncated, and once the head
      // passes it, rewritten). The restore record keeps the range as it was found.
      expect(after.findings).toContainEqual(
        expect.objectContaining({ evidence: "anchor", throughSeq: "8" }),
      );
      expect(after.restoreGaps.find((entry) => entry.recordId === recordId)).toMatchObject({
        databaseHead: 5,
        anchorSeq: 8,
      });
      // Both rows are kept; only the one the host's marker names counts.
      const recorded = after.restoreGaps.find((entry) => entry.recordId === recordId);
      expect(recorded?.acknowledgements.map((entry) => entry.reason)).toEqual([
        "investigated",
        "restored-from-backup",
      ]);
      expect(await doctor()).toBe("warning");

      // The chain grows past the lost range. The retained anchor's findings now read as rewritten,
      // not truncated: a rule by kind would fail them. By position (after head 5) they are still the
      // expected truncation the acknowledgement covers, so Doctor still warns (ADR 0102 §15).
      await appendRecords(audit, 3, 100);
      await sealAll(audit);
      expect(await head(audit)).toBeGreaterThan(8);
      const grown = await verifySecurityAudit(
        audit.pool,
        await hostEvidence(audit, `${keyPath}.pub`),
      );
      const lost = grown.findings.filter((finding) => finding.anchor?.startsWith("retained/"));
      expect(lost.length).toBeGreaterThan(0);
      expect(lost.every((finding) => finding.kind === "rewritten")).toBe(true);
      expect(lost.every((finding) => BigInt(finding.fromSeq) > 5n)).toBe(true);
      const grownDoctor = securityAuditChecks(
        await readSecurityAuditDiagnosis(audit.pool, {
          hostEvidence: await hostEvidence(audit, `${keyPath}.pub`),
        }),
      ).find((check) => check.id === "audit.checkpoints");
      expect(grownDoctor?.status).toBe("warning");
      expect(grownDoctor?.details.join(" ")).toContain("the expected truncation");

      // A later restore check over the same anchors (ADR 0122): the database's own records name the
      // acknowledged gap (the forged "investigated" row is not one), and the retained anchor's lost
      // checkpoints are compared only through its head. Without them, the check stops.
      const restores = await readSecurityAuditRecordedRestores(audit.pool);
      const seqOf = async (id: string) => {
        const [link] = await rows<{ seq: string }>(
          audit.admin,
          "SELECT seq::text AS seq FROM ekklesia_core_security_audit_link WHERE record_id = $1",
          [id],
        );
        return Number(link?.seq);
      };
      expect(restores).toEqual([
        {
          detectedSeq: await seqOf(recordId),
          databaseHead: 5,
          anchorSeq: 8,
          anchorAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u),
          anchorLink: expect.stringMatching(/^[0-9a-f]{16}$/u),
          acknowledgedSeq: expect.any(Number),
        },
      ]);
      // The forged acknowledgement came first, with another reason: the operator's is the one read.
      expect(restores[0]?.acknowledgedSeq).toBe(await seqOf(acknowledgement.acknowledgementId));
      const laterEvidence = await hostEvidence(audit, `${keyPath}.pub`);
      const laterReport = await verifySecurityAudit(audit.pool, laterEvidence);
      const restoreCheck = (abandonedBranches?: ReadonlyMap<number, bigint>) =>
        classifySecurityAuditRestore(laterReport, {
          integrityOk: laterReport.integrity.ok,
          legacyNotImported: laterReport.legacyNotImported,
          unusableEvidence: 0,
          ...(abandonedBranches === undefined ? {} : { abandonedBranches }),
        });
      expect(restoreCheck().result).toBe("stop");
      const branches = securityAuditAbandonedBranches(
        laterEvidence.anchors,
        laterReport,
        restores,
        {
          publicKeys: laterEvidence.trustedKeys,
        },
      );
      expect(
        [...branches].map(([index, through]) => [laterEvidence.anchors[index]?.label, through]),
      ).toEqual([[expect.stringMatching(/^retained\//u), 5n]]);
      const later = restoreCheck(branches);
      expect(later.reasons).toEqual([]);
      expect(later.result).not.toBe("stop");

      // Unavailable verification never downgrades it on its own: this acknowledgement recorded no
      // checked classification on the host (only the marker), so with the chain not verified here,
      // Doctor cannot classify it, and it fails as unresolved. Recorded checked, it warns again.
      const unverified = async () =>
        securityAuditChecks(
          await readSecurityAuditDiagnosis(audit.pool, {
            verifyLinkLimit: 1,
            hostEvidence: await hostEvidence(audit, `${keyPath}.pub`),
          }),
        ).find((check) => check.id === "audit.checkpoints");
      const skipped = await unverified();
      expect(skipped?.status).toBe("failure");
      expect(skipped?.details.join(" ")).toContain("the chain was not verified here");
      const checked = acknowledgement.classification;
      expect(checked).toMatchObject({ result: "no-overlap", databaseHead: 5 });
      if (checked === null || !("compared" in checked)) {
        throw new Error("The acknowledgement was not classified.");
      }
      await writeSecurityAuditGapClassification(audit.directory, {
        recordId,
        acknowledgementId: acknowledgement.acknowledgementId,
        reason: "restored-from-backup",
        result: checked.result,
        anchor: checked.anchor,
        databaseHead: checked.databaseHead,
        compared: checked.compared,
        comparedThrough: checked.comparedThrough,
      });
      const recheck = await unverified();
      expect(recheck?.status).toBe("warning");
      expect(recheck?.details.join(" ")).toContain("no matching history was verified");
    } finally {
      await audit.close();
    }
  });

  it("records no gap for an earlier, acknowledged restore's lost history still ahead of a later restore, and still records this restore's own (ADR 0122)", async () => {
    const audit = await installation("later-restore");
    const { key, path: keyPath } = await newKey();
    const clock = new Clock();
    const copies = await temporaryDirectory("anchors-copies");
    const copy = async (name: string) => {
      const target = path.join(copies, name);
      await copyFile(path.join(audit.directory, SECURITY_AUDIT_CHECKPOINT_FILE), target);
      return target;
    };
    const restoreTo = async (seq: number) =>
      tamper(audit, async () => {
        await audit.admin.query(
          `DELETE FROM ekklesia_core_security_audit WHERE id IN
             (SELECT record_id FROM ekklesia_core_security_audit_link WHERE seq > $1)`,
          [seq],
        );
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_link WHERE seq > $1", [
          seq,
        ]);
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_checkpoint");
      });
    try {
      // The old host: 12 links, a checkpoint at 12, copied off the host. Then a takeover restores
      // a backup at head 5.
      await appendRecords(audit, 12, 1);
      await sealAll(audit);
      const worker = checkpointer(audit, { key, clock });
      expect(await worker.passNow()).toMatchObject({ status: "checkpointed" });
      const oldHost = await copy("old-host.json");
      await restoreTo(5);
      const gap = await worker.passNow();
      expect(gap).toMatchObject({ status: "restore-gap", anchorSeq: "12", databaseHead: "5" });
      const recordId = gap.status === "restore-gap" ? gap.recordId : "";
      const acknowledgement = await acknowledgeSecurityAuditGap(audit.sealerPool, {
        recordId,
        reason: "restored-from-backup",
        operator: { label: "ops", systemUser: "root" },
        evidence: await hostEvidence(audit, `${keyPath}.pub`),
      });
      await writeSecurityAuditGapAcknowledgement(audit.directory, recordId, {
        reason: "restored-from-backup",
        acknowledgementId: acknowledgement.acknowledgementId,
      });
      // The new host goes on at the same sequence numbers, its copies taken at 8 and at 10.
      await sealAll(audit);
      clock.advance(1);
      expect(await worker.passNow()).toMatchObject({ status: "checkpointed" });
      await appendRecords(audit, 1, 100);
      await sealAll(audit);
      clock.advance(16);
      expect(await worker.passNow()).toMatchObject({ status: "checkpointed" });
      expect(await head(audit)).toBe(8);
      const newHost = await copy("new-host.json");
      await appendRecords(audit, 2, 200);
      await sealAll(audit);
      clock.advance(16);
      expect(await worker.passNow()).toMatchObject({ status: "checkpointed" });
      const newerHost = await copy("newer-host.json");
      await worker.stop();

      // A later restore of the new host's backup at head 8: the old host's copy is still ahead of it.
      await restoreTo(8);
      const restoreCheck = async (files: readonly string[]) => {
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
        process.env.DATABASE_URL = audit.url;
        process.env.NODE_ENV = "development";
        delete process.env.EKKLESIA_AUDIT_DIR;
        delete process.env.EKKLESIA_AUDIT_PUBLIC_KEY_FILE;
        let exitCode: typeof process.exitCode;
        try {
          await auditVerify([
            "--restore-check",
            "--anchors",
            ...files,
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
        return { exitCode, printed };
      };
      const lost =
        "  old-host.json holds history an earlier restore lost and acknowledged: it is compared through sequence 5, that restore's head (ADR 0122).";
      // With the copy taken at its head: verified, and no gap, though the old host's copy is ahead.
      const verified = await restoreCheck([oldHost, newHost]);
      expect(verified.exitCode).toBe(0);
      expect(verified.printed).toContain(lost);
      expect(verified.printed.filter((line) => line.includes("Restore gap recorded"))).toEqual([]);
      expect(verified.printed.at(-1)).toBe("Restore check: verified");
      // With the newer copy too: this restore's own gap, and only it, recorded and named.
      const truncated = await restoreCheck([oldHost, newHost, newerHost]);
      expect(truncated.exitCode).toBe(0);
      expect(truncated.printed).toContain(lost);
      expect(truncated.printed.filter((line) => line.includes("Restore gap recorded"))).toEqual([
        expect.stringMatching(
          /^ {2}Restore gap recorded: audit\.restore\.detected [0-9a-f-]{36}, for newer-host\.json\.$/u,
        ),
      ]);
      expect(truncated.printed.at(-1)).toBe("Restore check: expected-truncation");
    } finally {
      await audit.close();
    }
  });

  it("classifies a restore that lost more checkpoints than the report lists as the expected truncation (#59)", async () => {
    const audit = await installation("many-lost");
    const { key, path: keyPath } = await newKey();
    const clock = new Clock();
    try {
      await appendRecords(audit, 5, 1);
      await sealAll(audit);
      const worker = checkpointer(audit, { key, clock });
      expect(await worker.passNow()).toMatchObject({ status: "checkpointed" });
      // A day and more of use: one checkpoint over each new link, 110 of them, more than the
      // verification lists (SECURITY_AUDIT_FINDINGS_LISTED).
      const lost = SECURITY_AUDIT_FINDINGS_LISTED + 10;
      for (let index = 0; index < lost; index += 1) {
        await appendRecords(audit, 1, 6 + index);
        await sealAll(audit);
        clock.advance(16);
        expect(await worker.passNow()).toMatchObject({ status: "checkpointed" });
      }
      // Restored from a backup taken at head 5: every link after it, and the store's checkpoints, gone.
      await tamper(audit, async () => {
        await audit.admin.query(
          `DELETE FROM ekklesia_core_security_audit WHERE id IN
             (SELECT record_id FROM ekklesia_core_security_audit_link WHERE seq > 5)`,
        );
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_link WHERE seq > 5");
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_checkpoint");
      });
      const gap = await worker.passNow();
      expect(gap).toMatchObject({ status: "restore-gap", databaseHead: "5" });
      const recordId = gap.status === "restore-gap" ? gap.recordId : "";
      const found = await verifySecurityAudit(
        audit.pool,
        await hostEvidence(audit, `${keyPath}.pub`),
      );
      expect(found.counts.truncated).toBe(lost);
      expect(found.findings.length).toBeLessThanOrEqual(SECURITY_AUDIT_FINDINGS_LISTED);
      const file = found.anchors.find((anchor) => anchor.kind === "host-checkpoint-file");
      expect(file?.findings).toMatchObject({ rewritten: 0, truncated: lost });
      expect(file?.findings.starts).toEqual(Array.from({ length: lost }, () => "6"));

      const acknowledgement = await acknowledgeSecurityAuditGap(audit.sealerPool, {
        recordId,
        reason: "restored-from-backup",
        operator: { label: "ops", systemUser: "root" },
        evidence: await hostEvidence(audit, `${keyPath}.pub`),
      });
      const checked = acknowledgement.classification;
      expect(checked).toMatchObject({ result: "matches", databaseHead: 5, comparedThrough: "5" });
      if (checked === null || !("compared" in checked)) {
        throw new Error("The acknowledgement was not classified.");
      }
      await writeSecurityAuditGapAcknowledgement(audit.directory, recordId, {
        reason: "restored-from-backup",
        acknowledgementId: acknowledgement.acknowledgementId,
      });
      await writeSecurityAuditGapClassification(audit.directory, {
        recordId,
        acknowledgementId: acknowledgement.acknowledgementId,
        reason: "restored-from-backup",
        result: checked.result,
        anchor: checked.anchor,
        databaseHead: checked.databaseHead,
        compared: checked.compared,
        comparedThrough: checked.comparedThrough,
      });
      const doctor = async () =>
        securityAuditChecks(
          await readSecurityAuditDiagnosis(audit.pool, {
            hostEvidence: await hostEvidence(audit, `${keyPath}.pub`),
          }),
        ).find((check) => check.id === "audit.checkpoints");
      // Every lost checkpoint is after head 5: the expected truncation, a warning, never the
      // permanent failure the listing's limit made of it.
      const acknowledged = await doctor();
      expect(acknowledged?.status).toBe("warning");
      expect(acknowledged?.details.join(" ")).toContain(
        `${lost} findings from anchors remain after an acknowledged restore gap`,
      );
      expect(acknowledged?.details.join(" ")).not.toContain("no acknowledgement covers");

      // The worker resumes and new links reuse the lost numbers: those checkpoints now disagree
      // (rewritten), the rest are still ahead, and all of them are after head 5.
      await sealAll(audit);
      clock.advance(1);
      expect(await worker.passNow()).toMatchObject({ status: "checkpointed" });
      await worker.stop();
      await appendRecords(audit, 60, 1_000);
      await sealAll(audit);
      const grown = await verifySecurityAudit(
        audit.pool,
        await hostEvidence(audit, `${keyPath}.pub`),
      );
      const retained = grown.anchors.find((anchor) => anchor.label.startsWith("retained/"));
      expect(retained?.findings.rewritten).toBeGreaterThan(0);
      expect(retained?.findings.truncated).toBeGreaterThan(0);
      expect(retained?.findings.starts.every((seq) => BigInt(seq) > 5n)).toBe(true);
      expect(retained?.findings.starts).toHaveLength(lost);
      expect((await doctor())?.status).toBe("warning");
    } finally {
      await audit.close();
    }
  });

  it("refuses restored-from-backup for a restore whose history differs at or before its head; investigated resumes the worker, and Doctor fails it as unresolved (ADR 0102 §15)", async () => {
    const audit = await installation("disagree");
    const { key, path: keyPath } = await newKey();
    const clock = new Clock();
    const first = checkpointer(audit, { key, clock });
    try {
      // The host's file holds checkpoints at 4 and 8.
      await appendRecords(audit, 4, 1);
      await sealAll(audit);
      await first.passNow();
      await appendRecords(audit, 4, 5);
      await sealAll(audit);
      clock.advance(16);
      await first.passNow();
      await first.stop();
      expect((await hostFile(audit)).checkpoints.map((checkpoint) => checkpoint.seq)).toEqual([
        "4",
        "8",
      ]);
      // "Restored" to 5, but from a history that differs at 3: not the history the file saw.
      await tamper(audit, async () => {
        await audit.admin.query(
          `DELETE FROM ekklesia_core_security_audit WHERE id IN
             (SELECT record_id FROM ekklesia_core_security_audit_link WHERE seq > 5)`,
        );
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_link WHERE seq > 5");
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_checkpoint");
        await audit.admin.query(
          `UPDATE ekklesia_core_security_audit SET metadata = '{"note":"other"}'::jsonb
            WHERE id = (SELECT record_id FROM ekklesia_core_security_audit_link WHERE seq = 3)`,
        );
        await recomputeLinks(audit, 3);
      });
      const worker = checkpointer(audit, { key, clock });
      const gap = await worker.passNow();
      expect(gap).toMatchObject({ status: "restore-gap", anchorSeq: "8", databaseHead: "5" });
      const recordId = gap.status === "restore-gap" ? gap.recordId : "";

      // The command itself, in the audit service: its role, its directory, its public key.
      const acknowledge = (reason: string) =>
        run(
          process.execPath,
          [
            path.join(repositoryRoot, "core", "dist", "cli", "audit-acknowledge-gap.js"),
            "--record",
            recordId,
            "--reason",
            reason,
            "--operator",
            "ops",
          ],
          {
            env: {
              PATH: process.env.PATH ?? "",
              NODE_ENV: "development",
              EKKLESIA_SEALER_DATABASE_URL: audit.sealerUrl,
              EKKLESIA_AUDIT_DIR: audit.directory,
              EKKLESIA_AUDIT_PUBLIC_KEY_FILE: `${keyPath}.pub`,
            },
          },
        ).catch((error: { code?: number; stdout?: string; stderr?: string }) => error);
      const acknowledgements = async () =>
        (
          await rows<{ count: string }>(
            audit.admin,
            "SELECT count(*)::text AS count FROM ekklesia_core_security_audit WHERE action = 'audit.gap.acknowledge'",
          )
        )[0]?.count;

      const refused = (await acknowledge("restored-from-backup")) as {
        code?: number;
        stderr?: string;
      };
      expect(refused.code).toBe(1);
      expect(String(refused.stderr)).toContain("is not an expected truncation");
      expect(String(refused.stderr)).toContain(
        "1 checkpoint(s) in this server's checkpoints.json disagree with the database at or before sequence 5",
      );
      expect(await acknowledgements()).toBe("0");
      expect(await readdir(audit.directory)).not.toContain("acknowledged");
      expect(await worker.passNow()).toMatchObject({ status: "restore-gap", recordId });
      // The same refusal through the operation, as the audit service's role.
      await expect(
        acknowledgeSecurityAuditGap(audit.sealerPool, {
          recordId,
          reason: "restored-from-backup",
          operator: { label: "ops" },
          evidence: await hostEvidence(audit, `${keyPath}.pub`),
        }),
      ).rejects.toMatchObject({ code: "SECURITY_AUDIT_GAP_DISAGREES" });
      expect(await acknowledgements()).toBe("0");

      // A classification that cannot be recorded records nothing, not even the acknowledgement: a
      // plain file stands where the acknowledgement directory belongs, refused whoever runs it.
      await writeFile(path.join(audit.directory, "acknowledged"), "not a directory");
      const unrecorded = (await acknowledge("investigated")) as { code?: number; stderr?: string };
      expect(unrecorded.code).toBe(1);
      expect(String(unrecorded.stderr)).toContain(
        "could not be recorded in the audit directory, so nothing was recorded",
      );
      expect(await acknowledgements()).toBe("0");
      await rm(path.join(audit.directory, "acknowledged"));

      // Investigated is accepted: the worker resumes, and the evidence stays.
      const accepted = (await acknowledge("investigated")) as { code?: number; stdout?: string };
      expect(accepted.code ?? 0).toBe(0);
      expect(await acknowledgements()).toBe("1");
      await sealAll(audit);
      clock.advance(1);
      expect(await worker.passNow()).toMatchObject({ status: "checkpointed" });
      await worker.stop();
      expect(await readdir(path.join(audit.directory, "retained"))).toEqual([
        expect.stringMatching(/^checkpoints-restore-gap-/u),
      ]);

      // Doctor fails it: acknowledged, but unresolved.
      const check = securityAuditChecks(
        await readSecurityAuditDiagnosis(audit.pool, {
          hostEvidence: await hostEvidence(audit, `${keyPath}.pub`),
        }),
      ).find((entry) => entry.id === "audit.checkpoints");
      expect(check?.status).toBe("failure");
      expect(check?.details.join(" ")).toContain("acknowledged but unresolved");
      // The lost link after the head is still the expected truncation beside it.
      expect(check?.details.join(" ")).toContain("the expected truncation");
      // The command recorded what it found, beside the marker: a disagreement, which no unavailable
      // verification can turn into a warning.
      const recorded = (await readSecurityAuditGapClassifications(audit.directory)).byRecord.get(
        recordId,
      );
      expect(recorded?.map((entry) => entry.result)).toEqual(["disagrees"]);
      const unverified = securityAuditChecks(
        await readSecurityAuditDiagnosis(audit.pool, {
          verifyLinkLimit: 1,
          hostEvidence: await hostEvidence(audit, `${keyPath}.pub`),
        }),
      ).find((entry) => entry.id === "audit.checkpoints");
      expect(unverified?.status).toBe("failure");
      expect(unverified?.details.join(" ")).toContain("its anchor disagreed with the database");
    } finally {
      await first.stop().catch(() => undefined);
      await audit.close();
    }
  });

  it("checks restored-from-backup against the files given, on a host rebuilt without its audit directory (ADR 0102 §15)", async () => {
    const audit = await installation("rebuilt");
    const { key, path: keyPath } = await newKey();
    const clock = new Clock();
    const worker = checkpointer(audit, { key, clock });
    try {
      await appendRecords(audit, 4, 1);
      await sealAll(audit);
      await worker.passNow();
      await appendRecords(audit, 4, 5);
      await sealAll(audit);
      clock.advance(16);
      await worker.passNow();
      await worker.stop();
      // A copy kept off this server, as the anchors repository keeps one.
      const kept = path.join(await temporaryDirectory("kept"), "kept.json");
      await writeFile(
        kept,
        await readFile(path.join(audit.directory, SECURITY_AUDIT_CHECKPOINT_FILE)),
      );
      // Restored to 5, onto a host whose audit directory was not restored: an empty one.
      await tamper(audit, async () => {
        await audit.admin.query(
          `DELETE FROM ekklesia_core_security_audit WHERE id IN
             (SELECT record_id FROM ekklesia_core_security_audit_link WHERE seq > 5)`,
        );
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_link WHERE seq > 5");
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_checkpoint");
      });
      const rebuilt = await temporaryDirectory("rebuilt");
      const cli = (name: string, args: readonly string[], env: Record<string, string>) =>
        run(process.execPath, [path.join(repositoryRoot, "core", "dist", "cli", name), ...args], {
          env: {
            PATH: process.env.PATH ?? "",
            NODE_ENV: "development",
            EKKLESIA_AUDIT_DIR: rebuilt,
            EKKLESIA_AUDIT_PUBLIC_KEY_FILE: `${keyPath}.pub`,
            ...env,
          },
        }).catch((error: { code?: number; stdout?: string; stderr?: string }) => error) as Promise<{
          code?: number;
          stdout?: string;
          stderr?: string;
        }>;

      // pnpm audit:verify with the kept file records the restore from it.
      const verified = await cli("audit-verify.js", ["--anchors", kept], {
        DATABASE_URL: audit.url,
      });
      expect(verified.code).toBe(1);
      const detected = await rows<{ id: string; metadata: Record<string, unknown> }>(
        audit.admin,
        "SELECT id::text, metadata FROM ekklesia_core_security_audit WHERE action = 'audit.restore.detected'",
      );
      expect(detected).toHaveLength(1);
      expect(detected[0]?.metadata).toMatchObject({
        evidence: "anchor",
        anchorKind: "checkpoint-file-copy",
        anchorSeq: 8,
        databaseHead: 5,
      });
      const recordId = detected[0]?.id ?? "";
      const acknowledge = (extra: readonly string[]) =>
        cli(
          "audit-acknowledge-gap.js",
          ["--record", recordId, "--reason", "restored-from-backup", "--operator", "ops", ...extra],
          { EKKLESIA_SEALER_DATABASE_URL: audit.sealerUrl },
        );
      const acknowledgements = async () =>
        (
          await rows<{ count: string }>(
            audit.admin,
            "SELECT count(*)::text AS count FROM ekklesia_core_security_audit WHERE action = 'audit.gap.acknowledge'",
          )
        )[0]?.count;

      const doctor = async () =>
        securityAuditChecks(
          await readSecurityAuditDiagnosis(audit.pool, {
            hostEvidence: await readSecurityAuditHostEvidence({
              directory: rebuilt,
              publicKeyFile: `${keyPath}.pub`,
            }),
          }),
        ).find((entry) => entry.id === "audit.checkpoints");

      // An acknowledgement as an earlier release made it: the record, as the audit service's role,
      // and the marker, with no checked classification. Its anchor is on no file here, so Doctor
      // cannot classify it, and its reason alone counts for nothing.
      const legacyId = await appendSecurityAuditRecordWith(audit.sealerPool, {
        action: "audit.gap.acknowledge",
        actor: { kind: "operator" },
        authority: "operator",
        operatorLabel: { label: "ops", systemUser: "root" },
        correlationId: "cli-legacy",
        causedBy: recordId,
        metadata: { reason: "restored-from-backup", anchorSeq: 8 },
      });
      await writeSecurityAuditGapAcknowledgement(rebuilt, recordId, {
        reason: "restored-from-backup",
        acknowledgementId: legacyId,
      });
      const legacy = await doctor();
      expect(legacy?.status).toBe("failure");
      expect(legacy?.details.join(" ")).toContain(
        "acknowledged (restored-from-backup) but unresolved",
      );
      expect(legacy?.details.join(" ")).toContain("no acknowledgement of it was checked");

      // Reclassified without the file, nothing here is the gap's anchor: refused, nothing recorded.
      const without = await acknowledge([]);
      expect(without.code).toBe(1);
      expect(String(without.stderr)).toContain("give that file again with --anchors");
      expect(await acknowledgements()).toBe("1");
      // §15's signature row: a copy whose checkpoint 4 carries a signature that fails against this
      // server's key (its newest, the anchor, untouched): forged or damaged evidence, refused.
      const copy = parseSecurityAuditAnchorFile(await readFile(kept, "utf8"));
      const forged = path.join(path.dirname(kept), "forged.json");
      await writeFile(
        forged,
        serializeSecurityAuditAnchorFile({
          ...copy,
          checkpoints: copy.checkpoints.map((checkpoint) =>
            checkpoint.seq === "4" && checkpoint.signature !== null
              ? {
                  ...checkpoint,
                  signature: `${checkpoint.signature.startsWith("A") ? "B" : "A"}${checkpoint.signature.slice(1)}`,
                }
              : checkpoint,
          ),
        }),
      );
      const refused = await acknowledge(["--anchors", forged]);
      expect(refused.code).toBe(1);
      expect(String(refused.stderr)).toContain(
        "1 checkpoint(s) in forged.json have a signature that fails against a trusted key",
      );
      expect(await acknowledgements()).toBe("1");
      // Nine more acknowledgements, none checked, so the one checked next is the eleventh. Doctor used
      // to read only a gap's earliest ten, so its match never counted (#59); it reads every one now.
      for (let index = 0; index < 9; index += 1) {
        await appendSecurityAuditRecordWith(audit.sealerPool, {
          action: "audit.gap.acknowledge",
          actor: { kind: "operator" },
          authority: "operator",
          operatorLabel: { label: "ops", systemUser: "root" },
          correlationId: `cli-more-${index}`,
          causedBy: recordId,
          metadata: { reason: "other", anchorSeq: 8 },
        });
      }
      expect(await acknowledgements()).toBe("10");
      // With the true copy, the restored history agrees with it at and before 5: the expected truncation.
      const given = await acknowledge(["--anchors", kept]);
      expect(given.code ?? 0).toBe(0);
      expect(String(given.stdout)).toContain("Marked on this host as well");
      expect(String(given.stdout)).toContain(
        "Checked: the anchor matches the database at 1 checkpoint(s) through sequence 4",
      );
      expect(await acknowledgements()).toBe("11");
      // Recorded on the host for the new acknowledgement; the marker still names the first.
      const recorded =
        (await readSecurityAuditGapClassifications(rebuilt)).byRecord.get(recordId) ?? [];
      expect(
        recorded.map((entry) => [entry.result, entry.compared, entry.comparedThrough]),
      ).toEqual([["matches", 1, "4"]]);
      expect(recorded[0]?.acknowledgementId).not.toBe(legacyId);

      const check = await doctor();
      expect(check?.status).toBe("warning");
      expect(check?.details.join(" ")).toContain(
        `audit.restore.detected ${recordId}, restored-from-backup`,
      );
      expect(check?.details.join(" ")).toContain(
        "checked when acknowledged: its anchor matched the database at 1 checkpoint through sequence 4",
      );

      // Then a twelfth acknowledgement records a disagreement (investigated, with the forged copy):
      // the earlier match must not stand.
      const disagreed = await cli(
        "audit-acknowledge-gap.js",
        [
          "--record",
          recordId,
          "--reason",
          "investigated",
          "--operator",
          "ops",
          "--anchors",
          forged,
        ],
        { EKKLESIA_SEALER_DATABASE_URL: audit.sealerUrl },
      );
      expect(disagreed.code ?? 0).toBe(0);
      expect(String(disagreed.stdout)).toContain("Checked: the anchor disagrees");
      expect(await acknowledgements()).toBe("12");
      const later = await doctor();
      expect(later?.status).toBe("failure");
      expect(later?.details.join(" ")).toContain("its anchor disagreed with the database");
      // The diagnosis counts every restore record, so one beyond those read would fail too.
      expect(
        (
          await readSecurityAuditDiagnosis(audit.pool, {
            hostEvidence: await readSecurityAuditHostEvidence({ directory: rebuilt }),
          })
        ).restoreRecordCount,
      ).toBe(1);
    } finally {
      await worker.stop().catch(() => undefined);
      await audit.close();
    }
  });

  it("acknowledges again on another host, each checked, the gaps an earlier restore acknowledged, and nothing on the host that made them (#240)", async () => {
    const audit = await installation("elsewhere");
    const { key, path: keyPath } = await newKey();
    const clock = new Clock();
    const worker = checkpointer(audit, { key, clock });
    try {
      await appendRecords(audit, 4, 1);
      await sealAll(audit);
      await worker.passNow();
      await appendRecords(audit, 4, 5);
      await sealAll(audit);
      clock.advance(16);
      await worker.passNow();
      await worker.stop();
      // A copy kept off this server, as the anchors repository keeps one.
      const kept = path.join(await temporaryDirectory("elsewhere-kept"), "kept.json");
      await writeFile(
        kept,
        await readFile(path.join(audit.directory, SECURITY_AUDIT_CHECKPOINT_FILE)),
      );
      // An earlier restore, to 5, onto a host whose audit directory is its own: `first`.
      await tamper(audit, async () => {
        await audit.admin.query(
          `DELETE FROM ekklesia_core_security_audit WHERE id IN
             (SELECT record_id FROM ekklesia_core_security_audit_link WHERE seq > 5)`,
        );
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_link WHERE seq > 5");
        await audit.admin.query("DELETE FROM ekklesia_core_security_audit_checkpoint");
      });
      const first = await temporaryDirectory("elsewhere-first");
      const second = await temporaryDirectory("elsewhere-second");
      const cli = (directory: string, name: string, args: readonly string[]) =>
        run(process.execPath, [path.join(repositoryRoot, "core", "dist", "cli", name), ...args], {
          env: {
            PATH: process.env.PATH ?? "",
            NODE_ENV: "development",
            EKKLESIA_AUDIT_DIR: directory,
            EKKLESIA_AUDIT_PUBLIC_KEY_FILE: `${keyPath}.pub`,
            DATABASE_URL: audit.url,
            EKKLESIA_SEALER_DATABASE_URL: audit.sealerUrl,
          },
        }).catch((error: { code?: number; stdout?: string; stderr?: string }) => error) as Promise<{
          code?: number;
          stdout?: string;
          stderr?: string;
        }>;
      const elsewhere = (directory: string, extra: readonly string[] = []) =>
        cli(directory, "audit-acknowledge-gap.js", [
          "--acknowledged-elsewhere",
          "--reason",
          "restored-from-backup",
          "--operator",
          "restore",
          ...extra,
        ]);
      const acknowledgements = async () =>
        (
          await rows<{ count: string }>(
            audit.admin,
            "SELECT count(*)::text AS count FROM ekklesia_core_security_audit WHERE action = 'audit.gap.acknowledge'",
          )
        )[0]?.count;
      const doctor = async (directory: string) =>
        securityAuditChecks(
          await readSecurityAuditDiagnosis(audit.pool, {
            hostEvidence: await readSecurityAuditHostEvidence({
              directory,
              publicKeyFile: `${keyPath}.pub`,
            }),
          }),
        ).find((entry) => entry.id === "audit.checkpoints");

      const verified = await cli(first, "audit-verify.js", ["--anchors", kept]);
      expect(verified.code).toBe(1);
      const detected = await rows<{ id: string }>(
        audit.admin,
        "SELECT id::text FROM ekklesia_core_security_audit WHERE action = 'audit.restore.detected'",
      );
      expect(detected).toHaveLength(1);
      const recordId = detected[0]?.id ?? "";
      const made = await cli(first, "audit-acknowledge-gap.js", [
        "--record",
        recordId,
        "--reason",
        "restored-from-backup",
        "--operator",
        "ops",
        "--anchors",
        kept,
      ]);
      expect(made.code ?? 0, String(made.stderr)).toBe(0);
      expect(await acknowledgements()).toBe("1");
      expect((await doctor(first))?.details.join(" ")).not.toContain("in the database only");

      // On the host that made it, there is nothing to make again: nothing recorded.
      const same = await elsewhere(first, ["--anchors", kept]);
      expect(same.code ?? 0, String(same.stderr)).toBe(0);
      expect(String(same.stdout)).toContain(
        "No restore gap is acknowledged in the database only: every acknowledged one is marked on this host. Nothing was recorded.",
      );
      expect(await acknowledgements()).toBe("1");

      // Two more gaps an operator decided otherwise: one acknowledged as investigated, one as
      // restored-from-backup and later as other. Neither is made again for them, anywhere.
      const otherwise = async (reasons: readonly string[]) => {
        const id = await appendSecurityAuditRecordWith(audit.pool, {
          action: "audit.restore.detected",
          actor: { kind: "system" },
          metadata: {
            evidence: "anchor",
            databaseHead: 5,
            anchorSeq: 7,
            anchorAt: "2026-11-16T10:00:00.000000Z",
            anchorKind: "checkpoint-file-copy",
            missingAtLeast: 2,
          },
        });
        for (const [index, reason] of reasons.entries()) {
          await appendSecurityAuditRecordWith(audit.sealerPool, {
            action: "audit.gap.acknowledge",
            actor: { kind: "operator" },
            authority: "operator",
            operatorLabel: { label: "ops", systemUser: "root" },
            correlationId: `cli-otherwise-${id}-${index}`,
            causedBy: id,
            metadata: { reason, anchorSeq: 7 },
          });
        }
        return id;
      };
      const investigated = await otherwise(["investigated"]);
      const changed = await otherwise(["restored-from-backup", "other"]);
      expect(await acknowledgements()).toBe("4");
      const leftLines = (stdout: string | undefined) =>
        String(stdout)
          .split("\n")
          .filter((line) => line.startsWith("Left for an operator: "));

      // A later restore of a backup of this database, onto another host: the database carries the
      // acknowledgement, the new host's audit directory does not. Doctor counts it for nothing.
      const before = await doctor(second);
      expect(before?.status).toBe("failure");
      expect(before?.details.join(" ")).toContain(
        `audit.restore.detected ${recordId} is acknowledged in the database only`,
      );

      // Made again only as restored-from-backup, and never beside --record.
      for (const args of [
        ["--acknowledged-elsewhere", "--reason", "investigated", "--operator", "restore"],
        [
          "--acknowledged-elsewhere",
          "--record",
          recordId,
          "--reason",
          "restored-from-backup",
          "--operator",
          "restore",
        ],
      ]) {
        const usage = await cli(second, "audit-acknowledge-gap.js", args);
        expect(usage.code).toBe(64);
      }
      // Without its anchor among the files given, it cannot be checked: refused, nothing recorded.
      const without = await elsewhere(second);
      expect(without.code).toBe(1);
      expect(String(without.stdout)).toContain(
        "1 restore gap(s) acknowledged in the database only as restored-from-backup, none of them marked on this host",
      );
      expect(String(without.stdout)).toContain(`audit.restore.detected ${recordId}:`);
      expect(String(without.stderr)).toContain("give that file again with --anchors");
      expect(await acknowledgements()).toBe("4");
      expect((await readSecurityAuditGapClassifications(second)).byRecord.size).toBe(0);

      // With the copy, checked as the expected truncation, made again here: the record and the marker.
      // The two decided otherwise are named for an operator, with no record and no marker.
      const again = await elsewhere(second, ["--anchors", kept]);
      expect(again.code ?? 0, String(again.stderr)).toBe(0);
      expect(String(again.stdout)).toMatch(
        new RegExp(`^Recorded audit\\.gap\\.acknowledge [0-9a-f-]+ for ${recordId}\\.$`, "mu"),
      );
      expect(String(again.stdout).match(/^Recorded audit\.gap\.acknowledge /gmu)).toHaveLength(1);
      expect(String(again.stdout)).toContain("  Marked on this host as well.");
      expect(String(again.stdout)).toContain(
        "  Checked: the anchor matches the database at 1 checkpoint(s) through sequence 4",
      );
      expect(leftLines(again.stdout)).toEqual([
        `Left for an operator: audit.restore.detected ${investigated}, acknowledged in the database as investigated, not only as restored-from-backup. It is not acknowledged again here, and Doctor reports it until an operator acknowledges it in the audit service.`,
        `Left for an operator: audit.restore.detected ${changed}, acknowledged in the database as restored-from-backup, other, not only as restored-from-backup. It is not acknowledged again here, and Doctor reports it until an operator acknowledges it in the audit service.`,
      ]);
      expect(await acknowledgements()).toBe("5");
      const markers = await readSecurityAuditGapAcknowledgements(second);
      expect([...markers.keys()]).toEqual([recordId]);
      const classified = await readSecurityAuditGapClassifications(second);
      expect([...classified.byRecord.keys()]).toEqual([recordId]);
      expect(classified.byRecord.get(recordId)?.map((entry) => entry.result)).toEqual(["matches"]);
      const after = await doctor(second);
      const details = after?.details.join(" ") ?? "";
      expect(details).not.toContain(`${recordId} is acknowledged in the database only`);
      expect(details).toContain(
        `audit.restore.detected ${recordId}, restored-from-backup; checked when acknowledged: its anchor matched the database at 1 checkpoint through sequence 4`,
      );
      // The operator's own decisions still need them here: Doctor fails until they are made.
      expect(after?.status).toBe("failure");
      expect(details).toContain(`${investigated} is acknowledged in the database only`);
      expect(details).toContain(`${changed} is acknowledged in the database only`);

      // Made once: run again, and with a gap the database never acknowledged, nothing is recorded.
      // An open gap stays open, for an operator to look at.
      await appendSecurityAuditRecordWith(audit.pool, {
        action: "audit.restore.detected",
        actor: { kind: "system" },
        metadata: {
          evidence: "anchor",
          databaseHead: 5,
          anchorSeq: 9,
          anchorAt: "2026-11-16T11:00:00.000000Z",
          anchorKind: "host-checkpoint-file",
          missingAtLeast: 4,
        },
      });
      const once = await elsewhere(second, ["--anchors", kept]);
      expect(once.code ?? 0, String(once.stderr)).toBe(0);
      expect(String(once.stdout)).toContain("Nothing was recorded.");
      expect(leftLines(once.stdout)).toHaveLength(2);
      expect(await acknowledgements()).toBe("5");
      expect((await doctor(second))?.details.join(" ")).toContain(
        "Records are missing after a restore",
      );
    } finally {
      await worker.stop().catch(() => undefined);
      await audit.close();
    }
  });

  it("reads every restore record, page after page, so the oldest open gap still fails (#59)", async () => {
    const audit = await installation("restores");
    try {
      // The oldest: an anchor gap no one acknowledged. Then 110 newer cluster records, which
      // anything holding the runtime role can append: more than two pages of the reader's fifty.
      await appendSecurityAuditRecordWith(audit.pool, {
        action: "audit.restore.detected",
        actor: { kind: "system" },
        metadata: {
          evidence: "anchor",
          databaseHead: 1,
          anchorSeq: 5,
          anchorAt: "2026-11-16T11:00:00.000000Z",
          anchorKind: "host-checkpoint-file",
          missingAtLeast: 4,
        },
      });
      for (let index = 0; index < 110; index += 1) {
        await appendSecurityAuditRecordWith(audit.pool, {
          action: "audit.restore.detected",
          actor: { kind: "system" },
          metadata: { evidence: "cluster", rebaselined: true, recordsRewritten: 0 },
        });
      }
      const diagnosis = await readSecurityAuditDiagnosis(audit.pool, {
        hostEvidence: await hostEvidence(audit),
      });
      expect(diagnosis.restoreRecordCount).toBe(111);
      expect(diagnosis.restoreGaps).toHaveLength(111);
      expect(new Set(diagnosis.restoreGaps.map((gap) => gap.recordId)).size).toBe(111);
      // Newest first: the open anchor gap is the last one read, and it is read.
      expect(diagnosis.restoreGaps.at(-1)?.evidence).toBe("anchor");
      const check = securityAuditChecks(diagnosis).find(
        (entry) => entry.id === "audit.checkpoints",
      );
      expect(check?.status).toBe("failure");
      expect(check?.details.join(" ")).toContain("Records are missing after a restore");
      expect(check?.details.join(" ")).not.toContain("restore records, and Doctor read");
    } finally {
      await audit.close();
    }
  });

  it("refuses every record update but the re-baseline's own, and records nothing silently when the sealer's row is gone (#219)", async () => {
    const audit = await installation("refusals");
    try {
      await appendRecords(audit, 1, 1);
      const update = (sql: string) => errorOf(() => audit.admin.query(sql));
      expect((await update("UPDATE ekklesia_core_security_audit SET xid = '2'")).message).toMatch(
        /is refused/u,
      );
      await audit.admin.query("BEGIN");
      await audit.admin.query(
        "SELECT set_config('ekklesia.security_audit_rebaseline', 'on', true)",
      );
      // Unsealed: not even the re-baseline's rule applies.
      expect((await update("UPDATE ekklesia_core_security_audit SET xid = '2'")).message).toMatch(
        /is refused/u,
      );
      await audit.admin.query("ROLLBACK");
      await sealAll(audit);
      await audit.admin.query("BEGIN");
      await audit.admin.query(
        "SELECT set_config('ekklesia.security_audit_rebaseline', 'on', true)",
      );
      expect(
        (await update("UPDATE ekklesia_core_security_audit SET xid = '2', outcome = 'failed'"))
          .message,
      ).toMatch(/is refused/u);
      await audit.admin.query("ROLLBACK");
      // The re-baseline refuses without a detected restore, and a superseded generation, even to
      // the sealer role, the only one that may call it (P4). The runtime role may not call it at all.
      const sealer = await connect(audit.sealerUrl);
      const runtime = await connect(audit.url);
      try {
        const [{ generation = "0" } = {}] = await rows<{ generation: string }>(
          sealer,
          "SELECT generation::text FROM ekklesia_core_security_audit_sealer",
        );
        expect(
          (
            await errorOf(() =>
              sealer.query("SELECT ekklesia_core_security_audit_rebaseline($1)", [generation]),
            )
          ).code,
        ).toBe("E2R01");
        expect(
          (await errorOf(() => sealer.query("SELECT ekklesia_core_security_audit_rebaseline(-1)")))
            .code,
        ).toBe("E2F01");
        expect(
          (
            await errorOf(() =>
              runtime.query("SELECT ekklesia_core_security_audit_rebaseline($1)", [generation]),
            )
          ).code,
        ).toBe("42501");
      } finally {
        await sealer.end();
        await runtime.end();
      }

      expect((await update("DELETE FROM ekklesia_core_security_audit_sealer")).message).toMatch(
        /is refused/u,
      );
      await audit.admin.query(
        'ALTER TABLE ekklesia_core_security_audit_sealer DISABLE TRIGGER "ekklesia_core_security_audit_sealer_refuse_delete"',
      );
      const saved = await rows(audit.admin, "SELECT * FROM ekklesia_core_security_audit_sealer");
      await audit.admin.query("DELETE FROM ekklesia_core_security_audit_sealer");
      try {
        await expect(appendRecords(audit, 1, 2)).rejects.toMatchObject({
          code: "SECURITY_AUDIT_APPEND_FAILED",
        });
        const doctor = securityAuditChecks(await readSecurityAuditDiagnosis(audit.pool));
        expect(doctor.find((check) => check.id === "audit.sealing")).toMatchObject({
          status: "failure",
          summary: "Sealer state missing",
        });
      } finally {
        const row = saved[0] as Record<string, unknown>;
        await audit.admin.query(
          `INSERT INTO ekklesia_core_security_audit_sealer (reader, done_snapshot, target_snapshot, window_key, generation, latest_snapshot)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            row.reader,
            row.done_snapshot,
            row.target_snapshot,
            row.window_key,
            row.generation,
            row.latest_snapshot,
          ],
        );
        await audit.admin.query(
          'ALTER TABLE ekklesia_core_security_audit_sealer ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_sealer_refuse_delete"',
        );
      }
    } finally {
      await audit.close();
    }
  });
});

/** The standalone verifier's files, alone, in a directory of their own: what a reviewer copies. */
async function standaloneVerifier(): Promise<string> {
  const directory = await temporaryDirectory("standalone");
  const files = [
    "audit/assurance-report.js",
    "audit/assurance.js",
    "audit/canonical.js",
    "audit/checkpoint-file.js",
    "audit/checkpoint-format.js",
    "audit/export-format.js",
    "audit/export-lines.js",
    "audit/export-verify.js",
    "audit/host-evidence.js",
    "audit/signing-key.js",
    "audit/supplied-evidence.js",
    "audit/suspect-keys.js",
    "cli/audit-arguments.js",
    "cli/audit-verify-export.js",
  ];
  for (const file of files) {
    await mkdir(path.join(directory, path.dirname(file)), { recursive: true });
    await copyFile(path.join(coreDist, file), path.join(directory, file));
  }
  await writeFile(path.join(directory, "package.json"), '{"type":"module"}\n');
  return path.join(directory, "cli", "audit-verify-export.js");
}

async function standalone(
  script: string,
  args: readonly string[],
): Promise<{ code: number; stdout: string }> {
  try {
    const { stdout } = await run(process.execPath, [script, ...args], {
      // No environment at all: no database, no credential, no Ekklesia configuration.
      env: {},
      cwd: path.dirname(script),
    });
    return { code: 0, stdout };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    return { code: failure.code ?? -1, stdout: failure.stdout ?? "" };
  }
}

describe("the export and the standalone verifier", () => {
  it("verifies a host operator's export with the standalone script alone, and fails a tampered one", async () => {
    const audit = await installation("export");
    const { key, path: keyPath } = await newKey();
    try {
      await appendRecords(audit, 4, 1);
      await sealAll(audit);
      const worker = checkpointer(audit, { key });
      await worker.passNow();
      await worker.stop();
      const out = path.join(await temporaryDirectory("export"), "audit.jsonl");
      let text = "";
      const summary = await exportSecurityAudit(
        audit.pool,
        async (line) => {
          text += line;
        },
        { label: "reviewer", systemUser: "ops" },
        [{ keyId: key.keyId, publicKey: key.publicKey }],
      );
      await writeFile(out, text, { mode: 0o600 });
      expect(summary).toMatchObject({ links: 4, records: 4, checkpoints: 1, head: "4" });
      const [recorded] = await rows<{ n: string }>(
        audit.admin,
        "SELECT count(*)::text AS n FROM ekklesia_core_security_audit WHERE action = 'audit.export'",
      );
      expect(recorded?.n).toBe("1");

      const script = await standaloneVerifier();
      const anchorCopy = path.join(path.dirname(out), "kept-off-server.json");
      await copyFile(path.join(audit.directory, SECURITY_AUDIT_CHECKPOINT_FILE), anchorCopy);
      const verified = await standalone(script, [
        out,
        "--public-key",
        `${keyPath}.pub`,
        "--anchors",
        anchorCopy,
      ]);
      expect(verified.code, verified.stdout).toBe(0);
      expect(verified.stdout).toContain(
        "Assurance: verified, against kept-off-server.json, independent of this server only if it was kept off it.",
      );
      expect(verified.stdout).toContain("kept-off-server.json (checkpoint-file-copy)");

      // Without a trusted key, the export's own key proves nothing.
      const untrusted = await standalone(script, [out]);
      expect(untrusted.code).toBe(2);
      expect(untrusted.stdout).toContain("signed by a key not independently trusted");

      const tampered = text.replace("user-actor-2", "user-actor-9");
      const tamperedPath = path.join(path.dirname(out), "tampered.jsonl");
      await writeFile(tamperedPath, tampered);
      const failed = await standalone(script, [tamperedPath, "--public-key", `${keyPath}.pub`]);
      expect(failed.code).toBe(1);
      expect(failed.stdout).toContain("sequence 2: altered");
    } finally {
      await audit.close();
    }
  });
});

describe("the audit worker process", () => {
  it("refuses to start with an unusable key, and with a good one checkpoints with no mail configured", async () => {
    const audit = await installation("worker");
    const { path: keyPath } = await newKey();
    try {
      await appendRecords(audit, 2, 1);
      await sealAll(audit);
      const worker = path.join(coreDist, "cli", "audit-worker.js");
      const environment = {
        PATH: process.env.PATH ?? "",
        NODE_ENV: "development",
        EKKLESIA_SEALER_DATABASE_URL: audit.sealerUrl,
        EKKLESIA_AUDIT_DIR: audit.directory,
      };
      await chmod(keyPath, 0o644);
      const refused = await errorOf(() =>
        run(process.execPath, [worker], {
          env: { ...environment, EKKLESIA_AUDIT_SIGNING_KEY_FILE: keyPath },
        }),
      );
      const stderr = String((refused as { stderr?: string }).stderr);
      expect((refused as { code?: unknown }).code).toBe(1);
      expect(stderr).toContain("AUDIT_SIGNING_KEY_UNSAFE_PERMISSIONS");
      expect(stderr).not.toContain(keyPath);
      expect(stderr).not.toContain(audit.sealerUrl);
      await chmod(keyPath, 0o600);

      const child = spawn(process.execPath, [worker], {
        env: { ...environment, EKKLESIA_AUDIT_SIGNING_KEY_FILE: keyPath },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let output = "";
      child.stderr.on("data", (chunk) => {
        output += String(chunk);
      });
      const deadline = Date.now() + 30_000;
      while ((await checkpointRows(audit)).length === 0) {
        if (Date.now() > deadline) {
          throw new Error(`The worker made no checkpoint: ${output}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
      expect(output).toContain("Audit signing key loaded");
      expect(output).not.toMatch(/PRIVATE KEY|BEGIN/u);

      const diagnosis = await readSecurityAuditDiagnosis(audit.pool, {
        hostEvidence: await hostEvidence(audit, `${keyPath}.pub`),
      });
      const checks = securityAuditChecks(diagnosis);
      expect(checks.find((check) => check.id === "audit.checkpoints")?.status).toBe("pass");
      expect(checks.find((check) => check.id === "audit.anchors")?.status).toBe("warning");
    } finally {
      await audit.close();
    }
  });
});
