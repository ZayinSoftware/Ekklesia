import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import type { SecurityAuditAnchor } from "../src/audit/assurance.js";
import {
  SECURITY_AUDIT_CHECKPOINT_FILE,
  writeSecurityAuditPublicKeyFile,
} from "../src/audit/checkpoint-file.js";
import {
  formatSecurityAuditCheckpointTime,
  parseSecurityAuditAnchorFile,
  type SecurityAuditCheckpoint,
  serializeSecurityAuditAnchorFile,
  signSecurityAuditCheckpoint,
} from "../src/audit/checkpoint-format.js";
import { readSecurityAuditDiagnosis } from "../src/audit/diagnosis.js";
import { readSecurityAuditHostEvidence } from "../src/audit/host-evidence.js";
import {
  SECURITY_AUDIT_SUSPECT_KEY_LOCK_KEY,
  SECURITY_AUDIT_SUSPECT_KEY_LOCK_NAMESPACE,
} from "../src/audit/operations.js";
import {
  appendSecurityAuditRecordWith,
  recordSecurityAuditSuspectKey,
  type SecurityAuditCheckpointer,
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
import {
  readSecurityAuditSuspectKeys,
  SECURITY_AUDIT_SUSPECT_KEYS_FILE,
} from "../src/audit/suspect-keys.js";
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
 * `pnpm audit:suspect-key` and the suspect-key marker against real PostgreSQL (ADR 0080 A8's necessary
 * part, as ADR 0102 §15 and decision C2 decide it; slice S12-2). The command runs as it runs in the
 * audit service: the built CLI, the sealer role, the audit directory. A signing key replaced in a
 * compromise recovery is marked suspect from a time *T*: afterwards only the checkpoints of it that
 * evidence from before *T* held are relied on, and one its holder signed later, whatever time it
 * carries, proves nothing. A record in the database alone changes nothing. Time is a clock the test
 * moves.
 */

const run = promisify(execFile);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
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

async function rows<Row extends QueryResultRow>(
  client: Client | Pool,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

interface Installation {
  readonly url: string;
  readonly pool: Pool;
  readonly sealerUrl: string;
  readonly sealerPool: Pool;
  readonly admin: Client;
  readonly store: SecurityAuditStoreDefinitions;
  readonly directory: string;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  counter += 1;
  const name = `ekk_suspect_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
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
  const admin = new Client({ connectionString: ownerUrlFor(database.runtimeUrl) });
  admin.on("error", () => undefined);
  await admin.connect();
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

/** Seals everything committed, as the audit worker's sealer does, as the sealer role. */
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

async function newKey(): Promise<{ key: SecurityAuditSigningKey; path: string }> {
  const directory = await temporaryDirectory("key");
  const keyPath = path.join(directory, "signing-key.pem");
  await createSecurityAuditSigningKey(keyPath);
  return { key: await loadSecurityAuditSigningKey(keyPath), path: keyPath };
}

/** A clock the test moves, three days in the past so that it never passes the database's own. */
class Clock {
  #now = Date.now() - 3 * 24 * 60 * 60_000;
  now = () => new Date(this.#now);
  advance(minutes: number): void {
    this.#now += minutes * 60_000;
  }
}

function checkpointer(
  audit: Installation,
  key: SecurityAuditSigningKey,
  clock: Clock,
): SecurityAuditCheckpointer {
  return startSecurityAuditCheckpointer({
    pool: audit.sealerPool,
    connect: dedicated(audit.sealerUrl),
    signingKey: key,
    directory: audit.directory,
    now: clock.now,
    firstPassDelayMs: 3_600_000,
    passIntervalMs: 3_600_000,
    log: () => undefined,
  });
}

interface Ran {
  readonly code?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

/** A built CLI, as the audit service runs it: its sealer role, its directory. */
function cli(name: string, args: readonly string[], env: Record<string, string>): Promise<Ran> {
  return run(process.execPath, [path.join(repositoryRoot, "core", "dist", "cli", name), ...args], {
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "development", ...env },
  }).then(
    (result) => ({ code: 0, stdout: result.stdout, stderr: result.stderr }),
    (error: Ran) => error,
  );
}

async function suspectRecords(audit: Installation) {
  return rows<{ id: string; metadata: Record<string, unknown>; actor_kind: string }>(
    audit.admin,
    `SELECT id::text, metadata, actor_kind FROM ekklesia_core_security_audit
      WHERE action = 'audit.signing-key.suspect' ORDER BY occurred_at, id`,
  );
}

describe("a replaced signing key marked suspect (ADR 0080 A8, ADR 0102 §15; slice S12-2)", () => {
  it("relies afterwards only on the key's checkpoints that evidence from before T held; a database record alone changes nothing", async () => {
    const audit = await installation("marker");
    const clock = new Clock();
    const { key: old } = await newKey();
    const { key: replacement, path: replacementPath } = await newKey();
    try {
      // The old key checkpoints 4, then 8.
      await appendRecords(audit, 4, 1);
      await sealAll(audit);
      const first = checkpointer(audit, old, clock);
      await first.passNow();
      await appendRecords(audit, 4, 5);
      await sealAll(audit);
      clock.advance(16);
      await first.passNow();
      await first.stop();
      // The anchors copy kept off this server from before the exposure: the evidence.
      const kept = path.join(await temporaryDirectory("kept"), "anchors-before.json");
      const keptText = await readFile(path.join(audit.directory, SECURITY_AUDIT_CHECKPOINT_FILE));
      await writeFile(kept, keptText);
      const installationId = parseSecurityAuditAnchorFile(keptText.toString("utf8")).installationId;

      // T, then the key is replaced: the new key checkpoints 8 at its start and 12.
      clock.advance(60);
      const from = formatSecurityAuditCheckpointTime(clock.now());
      clock.advance(60);
      const second = checkpointer(audit, replacement, clock);
      // As the audit worker does at its start: the public half beside the checkpoint file.
      await writeSecurityAuditPublicKeyFile(
        audit.directory,
        await readFile(`${replacementPath}.pub`, "utf8"),
      );
      await second.passNow();
      await appendRecords(audit, 4, 9);
      await sealAll(audit);
      clock.advance(16);
      await second.passNow();
      await second.stop();
      const [{ link: headLink = "" } = {}] = await rows<{ link: string }>(
        audit.admin,
        "SELECT encode(link_hash, 'hex') AS link FROM ekklesia_core_security_audit_link WHERE seq = 12",
      );

      // Whoever holds the old key signs 12 with an early time, as though the chain stood there
      // before T, and keeps it as an anchors copy.
      const backdated = signSecurityAuditCheckpoint(
        installationId,
        {
          seq: "12",
          linkHash: headLink,
          at: formatSecurityAuditCheckpointTime(new Date(Date.parse(from) - 30 * 60_000)),
        },
        old,
      );
      const oldPublic = { keyId: old.keyId, publicKey: old.publicKey };
      const forged: SecurityAuditAnchor = {
        label: "forged.json",
        kind: "checkpoint-file-copy",
        file: { installationId, signingKeys: [oldPublic], checkpoints: [backdated] },
      };
      const forgedPath = path.join(await temporaryDirectory("forged"), "forged.json");
      await writeFile(forgedPath, serializeSecurityAuditAnchorFile(forged.file));
      const verify = async () => {
        const host = await readSecurityAuditHostEvidence({
          directory: audit.directory,
          publicKeyFile: `${replacementPath}.pub`,
        });
        return verifySecurityAudit(audit.pool, {
          anchors: [...host.anchors, forged],
          trustedKeys: host.trustedKeys,
          ...(host.suspectKeys.status === "ok" ? { suspectKeyMarker: host.suspectKeys.file } : {}),
        });
      };
      const doctor = async () =>
        securityAuditChecks(
          await readSecurityAuditDiagnosis(audit.pool, {
            hostEvidence: await readSecurityAuditHostEvidence({
              directory: audit.directory,
              publicKeyFile: `${replacementPath}.pub`,
            }),
          }),
        ).find((check) => check.id === "audit.checkpoints");

      // Unmarked, the old key is trusted as any: the backdated checkpoint is relied on.
      const unmarked = await verify();
      expect(unmarked.anchors.find((anchor) => anchor.label === "forged.json")?.status).toBe(
        "matches",
      );
      expect(unmarked.suspectKeys).toEqual({ marker: "none", keys: [] });

      // A record in the database alone, as anyone holding a database role can write: nothing changes
      // but a warning that names it.
      const databaseOnly = await recordSecurityAuditSuspectKey(audit.pool, {
        keyId: old.keyId,
        from,
        evidence: 0,
        held: 0,
        operator: { label: "someone" },
        beforeCommit: async () => undefined,
      });
      const recordedOnly = await verify();
      expect(recordedOnly.anchors.find((anchor) => anchor.label === "forged.json")?.status).toBe(
        "matches",
      );
      expect(recordedOnly.checkpoints.suspectKey).toBe(0);
      expect(recordedOnly.suspectRecords).toEqual([{ recordId: databaseOnly, keyId: old.keyId }]);
      const warned = await doctor();
      expect(warned?.status).toBe("warning");
      expect(warned?.details.join(" ")).toContain(
        `audit.signing-key.suspect ${databaseOnly} is in the database, but this server's suspect-key marker does not name it`,
      );

      const environment = {
        EKKLESIA_SEALER_DATABASE_URL: audit.sealerUrl,
        EKKLESIA_AUDIT_DIR: audit.directory,
      };
      const mark = (args: readonly string[]) =>
        cli("audit-suspect-key.js", [...args, "--operator", "ops"], environment);
      const recorded = async () => (await suspectRecords(audit)).length;

      // The key this server signs with is refused: its every later checkpoint would prove nothing.
      const inUse = await mark(["--key", replacement.keyId, "--from", from]);
      expect(inUse.code).toBe(1);
      expect(String(inUse.stderr)).toContain("is the key this server signs with");
      // Evidence holding a checkpoint of the key from after T is not from before T: refused.
      const late = path.join(await temporaryDirectory("late"), "anchors-late.json");
      const kept0 = parseSecurityAuditAnchorFile(keptText.toString("utf8"));
      const after: SecurityAuditCheckpoint = signSecurityAuditCheckpoint(
        installationId,
        {
          seq: "12",
          linkHash: headLink,
          at: formatSecurityAuditCheckpointTime(new Date(Date.parse(from) + 60_000)),
        },
        old,
      );
      await writeFile(
        late,
        serializeSecurityAuditAnchorFile({ ...kept0, checkpoints: [...kept0.checkpoints, after] }),
      );
      const refused = await mark(["--key", old.keyId, "--from", from, "--evidence", late]);
      expect(refused.code).toBe(1);
      expect(String(refused.stderr)).toContain(`not before ${from}`);
      expect(await recorded()).toBe(1);
      expect(await readdir(audit.directory)).not.toContain(SECURITY_AUDIT_SUSPECT_KEYS_FILE);

      // Marked with the evidence from before T.
      const marked = await mark(["--key", old.keyId, "--from", from, "--evidence", kept]);
      expect(marked.stderr).toBe("");
      expect(marked.code).toBe(0);
      const records = await suspectRecords(audit);
      expect(records).toHaveLength(2);
      const recordId = records.find((record) => record.id !== databaseOnly)?.id ?? "";
      expect(String(marked.stdout)).toContain(
        `Recorded audit.signing-key.suspect ${recordId} for key ${old.keyId}, suspected exposed from ${from}.`,
      );
      expect(records.find((record) => record.id === recordId)).toMatchObject({
        actor_kind: "operator",
        metadata: { keyId: old.keyId, from, evidence: 1, held: 2 },
      });
      const read = await readSecurityAuditSuspectKeys(audit.directory);
      expect(read.status).toBe("ok");
      const marker = read.status === "ok" ? read.file : undefined;
      expect(marker?.installationId).toBe(installationId);
      expect(marker?.keys).toHaveLength(1);
      expect(marker?.keys[0]).toMatchObject({
        keyId: old.keyId,
        from,
        recordId,
        evidence: [
          {
            label: "anchors-before.json",
            sha256: createHash("sha256").update(keptText).digest("hex"),
            checkpoints: 2,
          },
        ],
      });
      expect(marker?.keys[0]?.held.map((checkpoint) => checkpoint.seq)).toEqual(["4", "8"]);

      // Applied: the store's checkpoints 4 and 8, read back from the database, are the ones held; the
      // backdated one proves nothing. The record in the database alone is still named.
      const applied = await verify();
      expect(applied.anchors.find((anchor) => anchor.label === "forged.json")?.status).toBe(
        "suspect-key",
      );
      expect(applied.suspectKeys).toEqual({
        marker: "applied",
        keys: [{ keyId: old.keyId, from, recordId, held: 2, relied: 2, notRelied: 1 }],
      });
      expect(applied.checkpoints.suspectKey).toBe(0);
      expect(applied.suspectRecords.map((record) => record.recordId).sort()).toEqual(
        [databaseOnly, recordId].sort(),
      );
      const noted = await doctor();
      expect(noted?.status).toBe("warning");
      const details = noted?.details.join(" ") ?? "";
      expect(details).toContain(
        `is recorded as suspect from ${from} (audit.signing-key.suspect ${recordId})`,
      );
      expect(details).toContain(`audit.signing-key.suspect ${databaseOnly} is in the database`);
      expect(details).not.toContain(`audit.signing-key.suspect ${recordId} is in the database`);

      // pnpm audit:verify, with the backdated copy given: the copy is not relied on.
      const verified = await cli("audit-verify.js", ["--anchors", forgedPath], {
        DATABASE_URL: audit.url,
        EKKLESIA_AUDIT_DIR: audit.directory,
        EKKLESIA_AUDIT_PUBLIC_KEY_FILE: `${replacementPath}.pub`,
      });
      expect(String(verified.stdout)).toContain("Suspect keys (this server's marker");
      expect(String(verified.stdout)).toContain(
        "2 of its checkpoints relied on, each held by evidence from before then (2 held in all); 1 other it signed proves nothing.",
      );
      expect(String(verified.stdout)).toContain(
        `audit.signing-key.suspect ${databaseOnly} (key ${old.keyId}) is in the database, but this server's suspect-key marker does not name it`,
      );
      expect(String(verified.stdout)).toContain(
        "is signed by a key recorded as suspect, at checkpoints no evidence from before its exposure holds, so it was not relied on.",
      );

      // A checkpoint of the old key written into the store with an early time proves nothing either.
      await audit.admin.query(
        "INSERT INTO ekklesia_core_security_audit_checkpoint (seq, link_hash, at, key_id, signature, recorded_at) VALUES ($1, decode($2, 'hex'), $3, $4, decode($5, 'base64'), now())",
        [backdated.seq, backdated.linkHash, backdated.at, backdated.keyId, backdated.signature],
      );
      const stored = await verify();
      expect(stored.checkpoints.suspectKey).toBe(1);
      expect(stored.suspectKeys.keys[0]).toMatchObject({ relied: 2, notRelied: 1 });

      // Marked again, with no evidence: the entry is replaced, and none of the key's is relied on.
      const again = await mark(["--key", old.keyId, "--from", from]);
      expect(again.code).toBe(0);
      expect(String(again.stdout)).toContain(
        `replacing the marker of audit.signing-key.suspect ${recordId}`,
      );
      const replaced = await verify();
      expect(replaced.suspectKeys.keys).toHaveLength(1);
      expect(replaced.suspectKeys.keys[0]).toMatchObject({ held: 0, relied: 0, notRelied: 3 });
      expect(replaced.checkpoints.suspectKey).toBe(3);

      // A marker that cannot be read is never overwritten.
      await writeFile(path.join(audit.directory, SECURITY_AUDIT_SUSPECT_KEYS_FILE), "{");
      const unreadable = await mark(["--key", old.keyId, "--from", from]);
      expect(unreadable.code).toBe(1);
      expect(String(unreadable.stderr)).toContain("suspect-key marker cannot be read");
      expect(
        await readFile(path.join(audit.directory, SECURITY_AUDIT_SUSPECT_KEYS_FILE), "utf8"),
      ).toBe("{");
      expect(await recorded()).toBe(3);
      const failed = await doctor();
      expect(failed?.status).toBe("failure");
      expect(failed?.details.join(" ")).toContain("suspect-key marker cannot be read");
    } finally {
      await audit.close();
    }
  });

  it("serializes overlapping marks: each merges its entry into the marker as it is under the lock, so none is lost", async () => {
    const audit = await installation("overlap");
    const { key: first, path: firstPath } = await newKey();
    const { key: second, path: secondPath } = await newKey();
    const lock = [SECURITY_AUDIT_SUSPECT_KEY_LOCK_NAMESPACE, SECURITY_AUDIT_SUSPECT_KEY_LOCK_KEY];
    try {
      const from = formatSecurityAuditCheckpointTime(new Date(Date.now() - 60 * 60_000));
      const mark = (keyId: string, publicKey: string) =>
        cli(
          "audit-suspect-key.js",
          ["--key", keyId, "--from", from, "--public-key", publicKey, "--operator", "ops"],
          { EKKLESIA_SEALER_DATABASE_URL: audit.sealerUrl, EKKLESIA_AUDIT_DIR: audit.directory },
        );
      // The marker's lock, held here: both runs read the marker (none yet) and check it before they
      // reach the lock, then wait for it. Each must merge into the marker as it is once it holds the
      // lock, or the second would replace the first's entry with its own early reading.
      await audit.admin.query("BEGIN");
      await audit.admin.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", lock);
      const runs = Promise.all([
        mark(first.keyId, `${firstPath}.pub`),
        mark(second.keyId, `${secondPath}.pub`),
      ]);
      const deadline = Date.now() + 30_000;
      for (;;) {
        const [{ waiting = 0 } = {}] = await rows<{ waiting: number }>(
          audit.admin,
          `SELECT count(*)::int AS waiting FROM pg_locks
            WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND objsubid = 2 AND NOT granted`,
          lock,
        );
        if (waiting === 2) {
          break;
        }
        if (Date.now() > deadline) {
          throw new Error("The two runs never both waited for the marker's lock.");
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await audit.admin.query("COMMIT");
      const ran = await runs;
      expect(ran.map((result) => [result.code, result.stderr])).toEqual([
        [0, ""],
        [0, ""],
      ]);
      const records = await suspectRecords(audit);
      expect(records).toHaveLength(2);
      const read = await readSecurityAuditSuspectKeys(audit.directory);
      expect(read.status).toBe("ok");
      const keys = read.status === "ok" ? read.file.keys : [];
      expect(keys.map((key) => key.keyId).sort()).toEqual([first.keyId, second.keyId].sort());
      expect(keys.map((key) => key.recordId).sort()).toEqual(
        records.map((record) => record.id).sort(),
      );
    } finally {
      await audit.admin.query("ROLLBACK").catch(() => undefined);
      await audit.close();
    }
  });
});
