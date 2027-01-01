import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  appendSecurityAuditRecordWith,
  checkSecurityAuditIntegrity,
  EXPECTED_SECURITY_AUDIT_FUNCTIONS,
  EXPECTED_SECURITY_AUDIT_TRIGGERS,
  readSecurityAuditDiagnosis,
  recordSecurityAuditVerificationFailure,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
  SECURITY_AUDIT_INTEGRITY_EXPECTATIONS,
  type SecurityAuditIntegrityProblem,
  type SecurityAuditSealPass,
  startSecurityAuditSealer,
  verifySecurityAudit,
} from "../src/audit/index.js";
import {
  formatSecurityAuditVerification,
  securityAuditVerificationFailed,
} from "../src/cli/audit-report.js";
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
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/**
 * The audit protection check against real PostgreSQL (#189; ADR 0080 §6, layer 2). Every case first
 * proves its change really defeats a protection — a change that commits with no record, or a sealed
 * row that can be changed — inside a transaction it rolls back, and then that the one shared check
 * names it, the sealer stops, Doctor fails, and `pnpm audit:verify` fails. Recovery restores the
 * objects from the release's own migration text, never from the database being checked.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

class HarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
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

afterAll(async () => {
  for (const name of [...trackedDatabases]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

/** The audit migrations' text, in order: the only source the recovery steps below restore from. */
const releasedSql = (async () =>
  (await readFile(path.join(coreMigrationsDirectory, "0011_security_audit.sql"), "utf8")) +
  (await readFile(path.join(coreMigrationsDirectory, "0012_security_audit_capture.sql"), "utf8")) +
  (await readFile(
    path.join(coreMigrationsDirectory, "0015_security_audit_checkpoints.sql"),
    "utf8",
  )) +
  (await readFile(
    path.join(coreMigrationsDirectory, "0016_security_audit_strict_privileges.sql"),
    "utf8",
  )) +
  // Migration 0021 replaces 0012's capture function for grants (task 17a), and 0023 replaces it
  // again for relationship grants (task 18c).
  (await readFile(path.join(coreMigrationsDirectory, "0021_grant_expiry_change.sql"), "utf8")) +
  (await readFile(path.join(coreMigrationsDirectory, "0023_relationship_grants.sql"), "utf8")) +
  // Migration 0027 creates the reset-request capture again, for both stored forms (ADR 0121 §3).
  (await readFile(
    path.join(coreMigrationsDirectory, "0027_password_reset_stored_hashed.sql"),
    "utf8",
  )) +
  // Migration 0031 replaces 0012's client-kind function: a kind describes itself (ADR 0081 §1).
  (await readFile(path.join(coreMigrationsDirectory, "0031_session_client_reduced.sql"), "utf8")) +
  // Migration 0032 replaces 0017's capture function for the device and module tables, and adds rooms
  // to it (ADR 0138 §12).
  (await readFile(
    path.join(coreMigrationsDirectory, "0032_rooms_and_device_names.sql"),
    "utf8",
  )))();

/**
 * `url` and `pool` are the runtime role, so every check reads as the API and Doctor do (ADR 0084).
 * `admin` is the owner role: the identity that can change a trigger or a function, so the tampering
 * these tests simulate, and the recovery, run as it.
 */
interface Installation {
  readonly name: string;
  readonly url: string;
  readonly pool: Pool;
  /** The audit worker's sealer role (ADR 0084 P4): sealer passes run as it, the way the worker does. */
  readonly sealerUrl: string;
  readonly sealerPool: Pool;
  readonly admin: Client;
  /** The bootstrap superuser, for the tamperings no Ekklesia role can perform any more. */
  readonly superuser: Client;
  readonly runtimeRole: string;
  readonly sealerRole: string;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  databaseCounter += 1;
  const name = `ekk_auditint_${process.pid}_${databaseCounter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-auditint-no-modules-"));
  try {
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
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
  await assertRestrictedRuntime(url);
  const { pool, close } = createValidatedPostgresPool(url);
  const sealerUrl = restrictedDatabaseFor(url).sealerUrl;
  const sealer = createValidatedPostgresPool(sealerUrl);
  const admin = await connect(ownerUrlFor(url));
  const superuser = await connect(adminUrlFor(url));
  await seedVictim(admin);
  return {
    name,
    url,
    pool,
    sealerUrl,
    sealerPool: sealer.pool,
    admin,
    superuser,
    runtimeRole: restrictedDatabaseFor(url).roles.runtime,
    sealerRole: restrictedDatabaseFor(url).roles.sealer,
    close: async () => {
      await admin.end().catch(() => undefined);
      await superuser.end().catch(() => undefined);
      await sealer.close();
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
  };
}

async function withInstallation(
  label: string,
  work: (audit: Installation) => Promise<void>,
): Promise<void> {
  const audit = await installation(label);
  try {
    await work(audit);
  } finally {
    await audit.close();
  }
}

const VICTIM = "user-victim";

/** The Account the probes act on, inserted attributed so it leaves no record of its own. */
async function seedVictim(client: Client): Promise<void> {
  await client.query("BEGIN");
  await client.query(
    `SELECT set_config('ekklesia.audit_attributed', 'on', true),
            set_config('ekklesia.audit_described', $1, true)`,
    [JSON.stringify([{ action: "account.created", subject: VICTIM }])],
  );
  await client.query(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
     VALUES ($1, 'Victim', 'victim@example.test', false, now(), now())`,
    [VICTIM],
  );
  await client.query(
    `INSERT INTO ekklesia_core_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
     VALUES ('account-victim', $1, 'credential', $1, 'hash-1', now(), now())`,
    [VICTIM],
  );
  await client.query(`SELECT set_config('ekklesia.audit_described', $1, true)`, [
    JSON.stringify([
      { action: "account.created", subject: VICTIM },
      { action: "account.signin-method.add", subject: VICTIM },
    ]),
  ]);
  await client.query("COMMIT");
}

/** The changes the probes make, each of which the capture triggers must record exactly once. */
const PROBES = Object.freeze({
  grant: `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
          VALUES ('${VICTIM}', 'core.authorization.grants.manage', 'explicit', 'system')`,
  owner: `INSERT INTO ekklesia_core_platform_owner (user_id, granted_by_actor_type) VALUES ('${VICTIM}', 'system')`,
  signin: `INSERT INTO ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
           VALUES ('session-victim', now() + interval '1 day', 'token-victim', now(), now(), '${VICTIM}')`,
  password: `UPDATE ekklesia_core_account SET password = 'hash-2' WHERE id = 'account-victim'`,
  email: `UPDATE ekklesia_core_user SET email = 'changed@example.test' WHERE id = '${VICTIM}'`,
});

const recordCount = async (client: Client) =>
  Number(
    (
      await rows<{ n: string }>(
        client,
        "SELECT count(*)::text AS n FROM ekklesia_core_security_audit",
      )
    )[0]?.n,
  );

/**
 * The records one change writes, on a fresh connection (so database and role defaults apply), in a
 * transaction rolled back afterwards. Deferred capture triggers are fired before counting.
 */
async function recordsFor(audit: Installation, change: string): Promise<number> {
  const client = await connect(audit.url);
  try {
    await client.query("BEGIN");
    const before = await recordCount(client);
    await client.query(change);
    await client.query("SET CONSTRAINTS ALL IMMEDIATE");
    return (await recordCount(client)) - before;
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
}

/**
 * Whether a change to a sealed row is accepted, in a transaction rolled back afterwards, by the
 * owner role: it holds every privilege on the audit's tables, so what these probes measure is the
 * refusal triggers alone. The runtime role is refused earlier, by privilege (`runtimeRefusal`).
 */
async function accepted(audit: Installation, change: string): Promise<boolean> {
  const client = await connect(ownerUrlFor(audit.url));
  try {
    await client.query("BEGIN");
    const result = await client.query(change);
    return (result.rowCount ?? 0) > 0;
  } catch {
    return false;
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
}

/** The SQLSTATE the runtime role gets for a change, or `undefined` when it is accepted. */
async function runtimeRefusal(audit: Installation, change: string): Promise<string | undefined> {
  const client = await connect(audit.url);
  try {
    await client.query("BEGIN");
    await client.query(change);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
}

/** The SQLSTATE a client gets for a statement, or `undefined` when it succeeds; rolled back. */
async function refusalFor(client: Client, statement: string): Promise<string | undefined> {
  await client.query("BEGIN");
  try {
    await client.query(statement);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await client.query("ROLLBACK");
  }
}

const UPDATE_SEALED_RECORD = `UPDATE ekklesia_core_security_audit SET actor_id = 'someone-else'
  WHERE position = (SELECT min(position) FROM ekklesia_core_security_audit)`;
const UPDATE_SEALED_LINK = `UPDATE ekklesia_core_security_audit_link SET sealed_at = sealed_at WHERE seq = 1`;

async function appendGrantRecord(audit: Installation, index: number): Promise<void> {
  await appendSecurityAuditRecordWith(audit.pool, {
    action: "grant.create",
    actor: { kind: "account", id: `user-actor-${index}` },
    permissionId: "calendar.events.read",
    subjectAccountId: `user-subject-${index}`,
    targetId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  });
}

/** Runs one sealer pass the way the audit worker does, as the sealer role, capturing its log line. */
async function sealerPass(audit: Installation): Promise<{
  readonly pass: SecurityAuditSealPass | "not-held" | "store-missing";
  readonly lines: string[];
}> {
  const lines: string[] = [];
  const sealer = startSecurityAuditSealer({
    connect: async () => {
      const client = createValidatedPostgresClient(audit.sealerUrl);
      await client.connect();
      return client;
    },
    intervalMs: 3_600_000,
    log: (line) => lines.push(line),
    pool: audit.sealerPool,
  });
  try {
    return { pass: await sealer.passNow(), lines };
  } finally {
    await sealer.stop();
  }
}

const linkCount = async (audit: Installation) =>
  Number(
    (
      await rows<{ n: string }>(
        audit.admin,
        "SELECT count(*)::text AS n FROM ekklesia_core_security_audit_link",
      )
    )[0]?.n,
  );

const linkHashes = async (audit: Installation) =>
  (
    await rows<{ seq: string; link: string }>(
      audit.admin,
      "SELECT seq::text, encode(link_hash, 'hex') AS link FROM ekklesia_core_security_audit_link ORDER BY seq",
    )
  ).map((row) => `${row.seq}:${row.link}`);

/** The migration's own statement for a trigger, recreated and set ENABLE ALWAYS. */
async function restoreTrigger(audit: Installation, name: string): Promise<void> {
  const trigger = EXPECTED_SECURITY_AUDIT_TRIGGERS.find((expected) => expected.name === name);
  // The release's newest definition: migration 0027 creates the reset-request capture again.
  const statement = [
    ...(await releasedSql).matchAll(
      new RegExp(`CREATE (?:CONSTRAINT )?TRIGGER "${name}" [\\s\\S]*?\\(\\);`, "gu"),
    ),
  ].at(-1)?.[0];
  if (trigger === undefined || statement === undefined) {
    throw new HarnessError("No released statement for that trigger.");
  }
  await audit.admin.query(`DROP TRIGGER IF EXISTS "${name}" ON "${trigger.table}"`);
  await audit.admin.query(statement);
  await audit.admin.query(`ALTER TABLE "${trigger.table}" ENABLE ALWAYS TRIGGER "${name}"`);
}

/** The migration's own definition of a function, recreated in place (`CREATE OR REPLACE`). */
async function restoreFunction(audit: Installation, name: string): Promise<void> {
  // The release's newest definition: migration 0015 replaces the append function (#219), and 0021
  // then 0023 the grants' capture function.
  const statement = [
    ...(await releasedSql).matchAll(
      new RegExp(`CREATE (?:OR REPLACE )?FUNCTION "${name}"\\([\\s\\S]*?\\$\\$;`, "gu"),
    ),
  ].at(-1)?.[0];
  if (statement === undefined) {
    throw new HarnessError("No released statement for that function.");
  }
  await audit.admin.query(
    statement.replace(/^CREATE (?:OR REPLACE )?FUNCTION/u, "CREATE OR REPLACE FUNCTION"),
  );
}

/** What every reader of the check reports, from one database state. */
async function everyReader(audit: Installation) {
  const integrity = await checkSecurityAuditIntegrity(audit.pool);
  const diagnosis = await readSecurityAuditDiagnosis(audit.pool);
  const doctor = securityAuditChecks(diagnosis);
  const verification = await verifySecurityAudit(audit.pool);
  return {
    integrity,
    doctor: Object.fromEntries(doctor.map((check) => [check.id, check])),
    verification,
    report: formatSecurityAuditVerification(verification),
    verifyFails: securityAuditVerificationFailed(verification),
  };
}

/** Two records sealed, as a running installation has: the history recovery must keep intact. */
async function sealedBaseline(audit: Installation): Promise<string[]> {
  await appendGrantRecord(audit, 1);
  await appendGrantRecord(audit, 2);
  const { pass } = await sealerPass(audit);
  expect(pass).toMatchObject({ status: "sealed" });
  expect((await checkSecurityAuditIntegrity(audit.pool)).ok).toBe(true);
  return linkHashes(audit);
}

/** Asserts that the check, the sealer, Doctor, and `audit:verify` all report exactly `problems`. */
async function expectDetected(
  audit: Installation,
  problems: readonly SecurityAuditIntegrityProblem[],
): Promise<void> {
  const links = await linkCount(audit);
  const readers = await everyReader(audit);
  expect(readers.integrity.problems).toEqual(problems);
  expect(readers.integrity.ok).toBe(false);

  // The sealer stops: nothing more is sealed while a protection is changed, and it says so. (Some
  // changes make every append fail, closed; the record is then simply absent.)
  await appendGrantRecord(audit, 90).catch(() => undefined);
  const { pass, lines } = await sealerPass(audit);
  expect(pass).toEqual({ status: "integrity-failed", problems });
  expect(lines[0]).toMatch(
    /^CRITICAL: security audit sealing stopped: an audit protection changed \(/u,
  );
  expect(await linkCount(audit)).toBe(links);

  // Doctor fails the protections, and never passes the chain.
  expect(readers.doctor["audit.capture"]).toMatchObject({
    status: "failure",
    summary: "Audit protections changed",
  });
  expect(readers.doctor["audit.sealing"]?.status).not.toBe("pass");
  expect(readers.doctor["audit.integrity"]?.status).not.toBe("pass");

  // audit:verify fails and names the problem; it never reports the chain as clean without saying it
  // cannot be relied on.
  expect(readers.verifyFails).toBe(true);
  expect(readers.report).toContain(
    "  Protections: CRITICAL. Sealing and checkpoints have stopped.",
  );
  expect(readers.report).not.toContain("  Result: no problem found in the chain.");
}

/** After restoring trusted objects: no problem anywhere, sealing resumes, history unchanged. */
async function expectRecovered(audit: Installation, sealedBefore: string[]): Promise<void> {
  const readers = await everyReader(audit);
  expect(readers.integrity.problems).toEqual([]);
  expect(readers.doctor["audit.capture"]?.status).toBe("pass");
  const { pass } = await sealerPass(audit);
  // Sealing resumes: whatever waited while the protection was changed is sealed now.
  expect(pass === "not-held" || pass === "store-missing" ? pass : pass.status).toMatch(
    /^(sealed|idle)$/u,
  );
  const after = await linkHashes(audit);
  expect(after.slice(0, sealedBefore.length)).toEqual(sealedBefore);
  const verification = await verifySecurityAudit(audit.pool);
  expect(verification.counts).toEqual({
    altered: 0,
    missing: 0,
    "removed-or-reordered": 0,
    rewritten: 0,
    truncated: 0,
  });
  expect(verification.assurance.state).toBe("completeness-cannot-be-established");
  expect(securityAuditVerificationFailed(verification)).toBe(false);
}

describe("the release is the reference (#189)", () => {
  it("finds a freshly migrated database exactly as the release defines it, and its normal changes each recorded once", async () => {
    await withInstallation("clean", async (audit) => {
      const integrity = await checkSecurityAuditIntegrity(audit.pool);
      expect(integrity).toEqual({
        ok: true,
        // Before task 13: 37 triggers, 58 functions, and 21 tables, the audit's and the event log's
        // (ADR 0085 §2.6). Task 13 (migration 0017) adds a row and a TRUNCATE trigger on each of six
        // device and module tables, so 12 triggers and 6 tables, and their one capture function; and
        // the consistency baseline, one table with 2 refusal triggers. Task 14 (migration 0018) adds
        // the same two triggers on each of its four tables, and their one capture function. Task 15
        // (migration 0019) adds account status (an event capture, a TRUNCATE refusal, and an audit
        // capture, the session ending) and the session refusal: 5 triggers, 4 functions, and the status
        // table. Migration 0024 adds the creation rule on the Account table: 1 trigger, 1 function.
        // Migration 0030 adds Core's part of a module's transaction: 14 functions (ADR 0153 §4).
        // Migration 0032 (ADR 0138) adds the two triggers on rooms, one table.
        triggersChecked: 67,
        functionsChecked: 79,
        tablesChecked: 34,
        problems: [],
      });
      // Each live function, its recorded digest, and the release's constant are the same.
      const digests = await rows<{ name: string; current: string; recorded: string }>(
        audit.admin,
        `SELECT r.name, ${SECURITY_AUDIT_FUNCTION_DIGEST_SQL} AS current, r.definition_sha256 AS recorded
           FROM ekklesia_core_security_audit_function r
           JOIN pg_proc p ON p.oid = to_regprocedure(r.name)
           JOIN pg_language l ON l.oid = p.prolang ORDER BY r.name`,
      );
      expect(
        Object.fromEntries(digests.map((row) => [row.name, [row.current, row.recorded]])),
      ).toEqual(
        // The audit's functions and the event log's (migration 0013 records its own digests here).
        Object.fromEntries(
          SECURITY_AUDIT_INTEGRITY_EXPECTATIONS.functions.map((f) => [
            f.signature,
            [f.sha256, f.sha256],
          ]),
        ),
      );
      // Under unchanged protections, every probe is recorded exactly once, and sealed rows are refused.
      for (const [probe, change] of Object.entries(PROBES)) {
        expect(await recordsFor(audit, change), probe).toBe(1);
      }
      const sealed = await sealedBaseline(audit);
      expect(await accepted(audit, UPDATE_SEALED_RECORD)).toBe(false);
      expect(await accepted(audit, UPDATE_SEALED_LINK)).toBe(false);
      await expectRecovered(audit, sealed);
    });
  });
});

describe("the four reproductions of #189", () => {
  it("1: the record refusal recreated with the same name and function, WHEN (false), ENABLE ALWAYS", async () => {
    // Since migration 0015 the records' update refusal is its own trigger (task 12).
    await withInstallation("fable1", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(`
        DROP TRIGGER ekklesia_core_security_audit_refuse_update ON ekklesia_core_security_audit;
        CREATE TRIGGER ekklesia_core_security_audit_refuse_update BEFORE UPDATE ON ekklesia_core_security_audit
          FOR EACH ROW WHEN (false) EXECUTE FUNCTION ekklesia_core_security_audit_refuse_update();
        ALTER TABLE ekklesia_core_security_audit ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_refuse_update;`);
      expect(await accepted(audit, UPDATE_SEALED_RECORD)).toBe(true);
      // The runtime role is still refused: it holds no UPDATE on the audit (ADR 0084).
      expect(await runtimeRefusal(audit, UPDATE_SEALED_RECORD)).toBe("42501");
      await expectDetected(audit, [
        {
          kind: "trigger-definition-changed",
          trigger: "ekklesia_core_security_audit_refuse_update",
        },
      ]);
      await restoreTrigger(audit, "ekklesia_core_security_audit_refuse_update");
      expect(await accepted(audit, UPDATE_SEALED_RECORD)).toBe(false);
      await expectRecovered(audit, sealed);
    });
  });

  it("2: the grant capture recreated as AFTER INSERT … WHEN (false), with the same name and function", async () => {
    await withInstallation("fable2", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(`
        DROP TRIGGER ekklesia_core_grant_audit_capture ON ekklesia_core_grant;
        CREATE TRIGGER ekklesia_core_grant_audit_capture AFTER INSERT ON ekklesia_core_grant
          FOR EACH ROW WHEN (false) EXECUTE FUNCTION ekklesia_core_security_audit_capture_unattributed();
        ALTER TABLE ekklesia_core_grant ENABLE ALWAYS TRIGGER ekklesia_core_grant_audit_capture;`);
      expect(await recordsFor(audit, PROBES.grant)).toBe(0);
      await expectDetected(audit, [
        { kind: "trigger-definition-changed", trigger: "ekklesia_core_grant_audit_capture" },
      ]);
      await restoreTrigger(audit, "ekklesia_core_grant_audit_capture");
      expect(await recordsFor(audit, PROBES.grant)).toBe(1);
      await expectRecovered(audit, sealed);
    });
  });

  it("a verification that fails for a changed protection is recorded, with what was wrong in counts (#209)", async () => {
    await withInstallation("verifyrecord", async (audit) => {
      await sealedBaseline(audit);
      const recorded = async () =>
        (
          await audit.admin.query<{ action_version: number; metadata: Record<string, unknown> }>(
            `SELECT action_version, metadata FROM ekklesia_core_security_audit
              WHERE action = 'audit.verify.failed' ORDER BY occurred_at`,
          )
        ).rows;
      expect(await recorded()).toEqual([]);

      // The chain recomputes; only a protection is changed. Version 1 recorded nothing for this.
      await audit.admin.query(
        "ALTER TABLE ekklesia_core_grant DISABLE TRIGGER ekklesia_core_grant_audit_capture",
      );
      const verification = await verifySecurityAudit(audit.pool);
      expect(verification.counts).toEqual({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
      expect(securityAuditVerificationFailed(verification)).toBe(true);

      await recordSecurityAuditVerificationFailure(audit.pool, verification, {
        systemUser: "tester",
      });
      expect(await recorded()).toEqual([
        {
          action_version: 3,
          metadata: {
            altered: 0,
            missing: 0,
            removedOrReordered: 0,
            protectionProblems: verification.integrity.problems.length,
            restoreDetected: false,
            legacyNotImported: 0,
            rewritten: 0,
            truncated: 0,
          },
        },
      ]);
      expect(verification.integrity.problems.length).toBeGreaterThan(0);
    });
  });

  it("3: the link refusal recreated to call a same-named function in another schema", async () => {
    await withInstallation("fable3", async (audit) => {
      const sealed = await sealedBaseline(audit);
      // The owner role cannot create a schema (ADR 0084), so only the superuser can stage this.
      expect(await refusalFor(audit.admin, "CREATE SCHEMA shadow")).toBe("42501");
      await audit.superuser.query(`
        CREATE SCHEMA shadow;
        CREATE FUNCTION shadow.ekklesia_core_security_audit_refuse() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RETURN coalesce(NEW, OLD); END; $$;
        DROP TRIGGER ekklesia_core_security_audit_link_refuse_change ON ekklesia_core_security_audit_link;
        CREATE TRIGGER ekklesia_core_security_audit_link_refuse_change BEFORE UPDATE OR DELETE ON ekklesia_core_security_audit_link
          FOR EACH ROW EXECUTE FUNCTION shadow.ekklesia_core_security_audit_refuse();
        ALTER TABLE ekklesia_core_security_audit_link ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_link_refuse_change;`);
      expect(await accepted(audit, UPDATE_SEALED_LINK)).toBe(true);
      await expectDetected(audit, [
        { kind: "function-shadowed", function: "ekklesia_core_security_audit_refuse()" },
        {
          kind: "trigger-function-changed",
          trigger: "ekklesia_core_security_audit_link_refuse_change",
        },
      ]);
      await restoreTrigger(audit, "ekklesia_core_security_audit_link_refuse_change");
      await audit.superuser.query("DROP SCHEMA shadow CASCADE");
      expect(await accepted(audit, UPDATE_SEALED_LINK)).toBe(false);
      await expectRecovered(audit, sealed);
    });
  });

  it("4: an added BEFORE INSERT trigger on the audit table that drops unattributed records", async () => {
    await withInstallation("fable4", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(`
        CREATE FUNCTION zz_filter() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.action = 'database.change.unattributed' THEN RETURN NULL; END IF; RETURN NEW; END; $$;
        CREATE TRIGGER zz_filter BEFORE INSERT ON ekklesia_core_security_audit
          FOR EACH ROW EXECUTE FUNCTION zz_filter();
        ALTER TABLE ekklesia_core_security_audit ENABLE ALWAYS TRIGGER zz_filter;`);
      expect(await recordsFor(audit, PROBES.grant)).toBe(0);
      expect(await recordsFor(audit, PROBES.owner)).toBe(0);
      await expectDetected(audit, [
        { kind: "trigger-unexpected", table: "ekklesia_core_security_audit", trigger: "zz_filter" },
      ]);
      await audit.admin.query(
        "DROP TRIGGER zz_filter ON ekklesia_core_security_audit; DROP FUNCTION zz_filter()",
      );
      expect(await recordsFor(audit, PROBES.grant)).toBe(1);
      await expectRecovered(audit, sealed);
    });
  });

  it("reports a recorded digest rewritten to match a replaced function", async () => {
    await withInstallation("digest", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(`
        CREATE OR REPLACE FUNCTION ekklesia_core_security_audit_refuse() RETURNS trigger LANGUAGE plpgsql
          AS $$ BEGIN RETURN coalesce(NEW, OLD); END; $$;
        ALTER TABLE ekklesia_core_security_audit_function DISABLE TRIGGER ekklesia_core_security_audit_function_refuse_change;
        UPDATE ekklesia_core_security_audit_function SET definition_sha256 = (
          SELECT ${SECURITY_AUDIT_FUNCTION_DIGEST_SQL} FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
           WHERE p.oid = 'ekklesia_core_security_audit_refuse()'::regprocedure)
         WHERE name = 'ekklesia_core_security_audit_refuse()';
        ALTER TABLE ekklesia_core_security_audit_function ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_function_refuse_change;`);
      // Since migration 0015 a record's update runs its own refusal; a link's still runs this one.
      expect(await accepted(audit, UPDATE_SEALED_LINK)).toBe(true);
      await expectDetected(audit, [
        { kind: "function-changed", function: "ekklesia_core_security_audit_refuse()" },
        { kind: "digest-changed", function: "ekklesia_core_security_audit_refuse()" },
      ]);
      // The recovery restores the function and its digest from the release, never from the database.
      await restoreFunction(audit, "ekklesia_core_security_audit_refuse");
      const released = EXPECTED_SECURITY_AUDIT_FUNCTIONS.find(
        (f) => f.signature === "ekklesia_core_security_audit_refuse()",
      )?.sha256;
      await audit.admin.query(`
        ALTER TABLE ekklesia_core_security_audit_function DISABLE TRIGGER ekklesia_core_security_audit_function_refuse_change;
        UPDATE ekklesia_core_security_audit_function SET definition_sha256 = '${released}'
         WHERE name = 'ekklesia_core_security_audit_refuse()';
        ALTER TABLE ekklesia_core_security_audit_function ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_function_refuse_change;`);
      await expectRecovered(audit, sealed);
    });
  });
});

const DEFINITION_CHANGED = "trigger-definition-changed" as const;

describe("a trigger changed but keeping its name and function", () => {
  it.each([
    [
      "events: the account capture no longer fires on a password change (UPDATE OF provider_id)",
      `DROP TRIGGER ekklesia_core_account_audit_capture ON ekklesia_core_account;
       CREATE CONSTRAINT TRIGGER ekklesia_core_account_audit_capture AFTER INSERT OR UPDATE OF provider_id OR DELETE ON ekklesia_core_account
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ekklesia_core_security_audit_capture_account();
       ALTER TABLE ekklesia_core_account ENABLE ALWAYS TRIGGER ekklesia_core_account_audit_capture;`,
      "ekklesia_core_account_audit_capture",
      PROBES.password,
    ],
    [
      "events: the grant capture fires on INSERT only",
      `DROP TRIGGER ekklesia_core_grant_audit_capture ON ekklesia_core_grant;
       CREATE CONSTRAINT TRIGGER ekklesia_core_grant_audit_capture AFTER INSERT ON ekklesia_core_grant
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ekklesia_core_security_audit_capture_unattributed();
       ALTER TABLE ekklesia_core_grant ENABLE ALWAYS TRIGGER ekklesia_core_grant_audit_capture;`,
      "ekklesia_core_grant_audit_capture",
      `UPDATE ekklesia_core_grant SET revoked_at = now()`,
    ],
    [
      "timing: the session capture made BEFORE",
      `DROP TRIGGER ekklesia_core_session_audit_capture ON ekklesia_core_session;
       CREATE TRIGGER ekklesia_core_session_audit_capture BEFORE INSERT ON ekklesia_core_session
         FOR EACH ROW EXECUTE FUNCTION ekklesia_core_security_audit_capture_session();
       ALTER TABLE ekklesia_core_session ENABLE ALWAYS TRIGGER ekklesia_core_session_audit_capture;`,
      "ekklesia_core_session_audit_capture",
      null,
    ],
    [
      "level: the user capture made FOR EACH STATEMENT",
      `DROP TRIGGER ekklesia_core_user_audit_capture ON ekklesia_core_user;
       CREATE TRIGGER ekklesia_core_user_audit_capture AFTER INSERT OR UPDATE OR DELETE ON ekklesia_core_user
         FOR EACH STATEMENT EXECUTE FUNCTION ekklesia_core_security_audit_capture_user();
       ALTER TABLE ekklesia_core_user ENABLE ALWAYS TRIGGER ekklesia_core_user_audit_capture;`,
      "ekklesia_core_user_audit_capture",
      PROBES.email,
    ],
    [
      "deferral: the session capture made NOT DEFERRABLE",
      `DROP TRIGGER ekklesia_core_session_audit_capture ON ekklesia_core_session;
       CREATE CONSTRAINT TRIGGER ekklesia_core_session_audit_capture AFTER INSERT ON ekklesia_core_session
         NOT DEFERRABLE FOR EACH ROW EXECUTE FUNCTION ekklesia_core_security_audit_capture_session();
       ALTER TABLE ekklesia_core_session ENABLE ALWAYS TRIGGER ekklesia_core_session_audit_capture;`,
      "ekklesia_core_session_audit_capture",
      null,
    ],
    [
      "condition: the reset-request capture given a WHEN that never matches",
      `DROP TRIGGER ekklesia_core_verification_audit_capture ON ekklesia_core_verification;
       CREATE CONSTRAINT TRIGGER ekklesia_core_verification_audit_capture AFTER INSERT ON ekklesia_core_verification
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.identifier LIKE 'never:%')
         EXECUTE FUNCTION ekklesia_core_security_audit_capture_verification();
       ALTER TABLE ekklesia_core_verification ENABLE ALWAYS TRIGGER ekklesia_core_verification_audit_capture;`,
      "ekklesia_core_verification_audit_capture",
      `INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
       VALUES ('v-1', 'reset-password:token', '${VICTIM}', now() + interval '1 hour', now(), now())`,
    ],
    [
      "condition: the reset-request capture put back as it was before reset links were stored hashed (ADR 0121 §3)",
      `DROP TRIGGER ekklesia_core_verification_audit_capture ON ekklesia_core_verification;
       CREATE CONSTRAINT TRIGGER ekklesia_core_verification_audit_capture AFTER INSERT ON ekklesia_core_verification
         DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.identifier LIKE 'reset-password:%')
         EXECUTE FUNCTION ekklesia_core_security_audit_capture_verification();
       ALTER TABLE ekklesia_core_verification ENABLE ALWAYS TRIGGER ekklesia_core_verification_audit_capture;`,
      "ekklesia_core_verification_audit_capture",
      `INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
       VALUES ('v-1', 'reset-password-sha256:Zm9yLXRoZS1pbnRlZ3JpdHktdGVzdC1vbmx5', '${VICTIM}', now() + interval '1 hour', now(), now())`,
    ],
    [
      "arguments: the link refusal given an argument",
      `DROP TRIGGER ekklesia_core_security_audit_link_refuse_change ON ekklesia_core_security_audit_link;
       CREATE TRIGGER ekklesia_core_security_audit_link_refuse_change BEFORE UPDATE OR DELETE ON ekklesia_core_security_audit_link
         FOR EACH ROW EXECUTE FUNCTION ekklesia_core_security_audit_refuse('x');
       ALTER TABLE ekklesia_core_security_audit_link ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_link_refuse_change;`,
      "ekklesia_core_security_audit_link_refuse_change",
      null,
    ],
  ])("%s", async (_label, change, trigger, missedChange) => {
    await withInstallation("definition", async (audit) => {
      await audit.admin.query(PROBES.grant);
      const sealed = await sealedBaseline(audit);
      if (missedChange !== null) {
        expect(await recordsFor(audit, missedChange)).toBe(1);
      }
      await audit.admin.query(change);
      if (missedChange !== null) {
        expect(await recordsFor(audit, missedChange)).toBe(0);
      }
      await expectDetected(audit, [{ kind: DEFINITION_CHANGED, trigger }]);
      await restoreTrigger(audit, trigger);
      if (missedChange !== null) {
        expect(await recordsFor(audit, missedChange)).toBe(1);
      }
      await expectRecovered(audit, sealed);
    });
  });

  it.each([
    ["disabled", "DISABLE TRIGGER", "trigger-not-always"],
    ["set to ENABLE (origin only)", "ENABLE TRIGGER", "trigger-not-always"],
    ["set to ENABLE REPLICA", "ENABLE REPLICA TRIGGER", "trigger-not-always"],
  ] as const)("the grant capture %s", async (_label, alter, kind) => {
    await withInstallation("enabled", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(
        `ALTER TABLE ekklesia_core_grant ${alter} ekklesia_core_grant_audit_capture`,
      );
      await expectDetected(audit, [{ kind, trigger: "ekklesia_core_grant_audit_capture" }]);
      await restoreTrigger(audit, "ekklesia_core_grant_audit_capture");
      await expectRecovered(audit, sealed);
    });
  });

  it("dropped, or pointed at a copy of its function under another name", async () => {
    await withInstallation("dropped", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(
        "DROP TRIGGER ekklesia_core_platform_owner_audit_capture ON ekklesia_core_platform_owner",
      );
      expect(await recordsFor(audit, PROBES.owner)).toBe(0);
      await expectDetected(audit, [
        { kind: "trigger-missing", trigger: "ekklesia_core_platform_owner_audit_capture" },
      ]);
      // A same-schema copy under another name, with an identical body.
      await audit.admin.query(`
        CREATE FUNCTION ekklesia_core_copy() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$;
        CREATE CONSTRAINT TRIGGER ekklesia_core_platform_owner_audit_capture AFTER INSERT OR UPDATE OR DELETE ON ekklesia_core_platform_owner
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ekklesia_core_copy();
        ALTER TABLE ekklesia_core_platform_owner ENABLE ALWAYS TRIGGER ekklesia_core_platform_owner_audit_capture;`);
      expect((await checkSecurityAuditIntegrity(audit.pool)).problems).toEqual([
        {
          kind: "trigger-function-changed",
          trigger: "ekklesia_core_platform_owner_audit_capture",
        },
      ]);
      await restoreTrigger(audit, "ekklesia_core_platform_owner_audit_capture");
      await audit.admin.query("DROP FUNCTION ekklesia_core_copy()");
      await expectRecovered(audit, sealed);
    });
  });
});

describe("an audit function changed", () => {
  it.each([
    [
      "its body replaced",
      `CREATE OR REPLACE FUNCTION ekklesia_core_security_audit_capture_unattributed() RETURNS trigger
         LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$`,
      "ekklesia_core_security_audit_capture_unattributed",
      "ekklesia_core_security_audit_capture_unattributed()",
      PROBES.grant,
    ],
    [
      "made STRICT, which silences the email-change record",
      "ALTER FUNCTION ekklesia_core_security_audit_described(text[], text, text) STRICT",
      "ekklesia_core_security_audit_described",
      "ekklesia_core_security_audit_described(text[],text,text)",
      PROBES.email,
    ],
    [
      "its volatility changed",
      "ALTER FUNCTION ekklesia_core_security_audit_attributed() IMMUTABLE",
      "ekklesia_core_security_audit_attributed",
      "ekklesia_core_security_audit_attributed()",
      null,
    ],
    [
      "made SECURITY DEFINER",
      "ALTER FUNCTION ekklesia_core_security_audit_attributed() SECURITY DEFINER",
      "ekklesia_core_security_audit_attributed",
      "ekklesia_core_security_audit_attributed()",
      null,
    ],
    [
      "its definer status removed (P2)",
      "ALTER FUNCTION ekklesia_core_security_audit_append(jsonb) SECURITY INVOKER",
      "ekklesia_core_security_audit_append",
      "ekklesia_core_security_audit_append(jsonb)",
      null,
    ],
    [
      "given its own search_path",
      "ALTER FUNCTION ekklesia_core_security_audit_append(jsonb) SET search_path = public",
      "ekklesia_core_security_audit_append",
      "ekklesia_core_security_audit_append(jsonb)",
      null,
    ],
  ])("%s", async (_label, change, name, signature, missedChange) => {
    await withInstallation("function", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(change);
      if (missedChange !== null) {
        expect(await recordsFor(audit, missedChange)).toBe(0);
      }
      // A changed security mode is also named as such (P2: the release's manifest says which
      // functions are definers).
      await expectDetected(audit, [
        { kind: "function-changed", function: signature },
        ...(/SECURITY (DEFINER|INVOKER)/u.test(change)
          ? [{ kind: "function-security-changed" as const, function: signature }]
          : []),
      ]);
      await restoreFunction(audit, name);
      if (missedChange !== null) {
        expect(await recordsFor(audit, missedChange)).toBe(1);
      }
      await expectRecovered(audit, sealed);
    });
  });

  // P2 (ADR 0084 §5): who owns a definer, and who may execute one, are part of the release.
  it.each([
    [
      "the append function executable by PUBLIC",
      () => "GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_append(jsonb) TO PUBLIC",
      () => "REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_append(jsonb) FROM PUBLIC",
      "function-public-execute",
      "ekklesia_core_security_audit_append(jsonb)",
    ],
    [
      "the re-baseline executable by PUBLIC",
      () => "GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_rebaseline(bigint) TO PUBLIC",
      () =>
        "REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_rebaseline(bigint) FROM PUBLIC",
      "function-public-execute",
      "ekklesia_core_security_audit_rebaseline(bigint)",
    ],
    [
      "the re-baseline, the sealer role's alone, granted to the runtime role (P4)",
      (audit: Installation) =>
        `GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_rebaseline(bigint) TO "${audit.runtimeRole}"`,
      (audit: Installation) =>
        `REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_rebaseline(bigint) FROM "${audit.runtimeRole}"`,
      "function-execute-unexpected",
      "ekklesia_core_security_audit_rebaseline(bigint)",
    ],
    [
      "the checkpoint function, the sealer role's alone, granted to the runtime role (P4)",
      (audit: Installation) =>
        `GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_record_checkpoint(bigint, bigint, bytea, timestamp with time zone, text, bytea) TO "${audit.runtimeRole}"`,
      (audit: Installation) =>
        `REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_record_checkpoint(bigint, bigint, bytea, timestamp with time zone, text, bytea) FROM "${audit.runtimeRole}"`,
      "function-execute-unexpected",
      "ekklesia_core_security_audit_record_checkpoint(bigint,bigint,bytea,timestamp with time zone,text,bytea)",
    ],
    [
      "an event delivery transition, the runtime role's alone, granted to the sealer role (P4)",
      (audit: Installation) =>
        `GRANT EXECUTE ON FUNCTION ekklesia_core_event_claim(integer) TO "${audit.sealerRole}"`,
      (audit: Installation) =>
        `REVOKE EXECUTE ON FUNCTION ekklesia_core_event_claim(integer) FROM "${audit.sealerRole}"`,
      "function-execute-unexpected",
      "ekklesia_core_event_claim(integer)",
    ],
    [
      "the event capture function granted to the runtime role",
      (audit: Installation) =>
        `GRANT EXECUTE ON FUNCTION ekklesia_core_event_capture_user() TO "${audit.runtimeRole}"`,
      (audit: Installation) =>
        `REVOKE EXECUTE ON FUNCTION ekklesia_core_event_capture_user() FROM "${audit.runtimeRole}"`,
      "function-execute-unexpected",
      "ekklesia_core_event_capture_user()",
    ],
  ] as const)("%s", async (_label, change, undo, kind, signature) => {
    await withInstallation("grant", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(change(audit));
      await expectDetected(audit, [{ kind, function: signature }]);
      await audit.admin.query(undo(audit));
      await expectRecovered(audit, sealed);
    });
  });

  it("a definer the runtime role may call, granted to a third role too (P2)", async () => {
    await withInstallation("third", async (audit) => {
      const sealed = await sealedBaseline(audit);
      const third = `${audit.runtimeRole}_third`;
      await audit.superuser.query(`CREATE ROLE "${third}" NOLOGIN`);
      try {
        await audit.admin.query(
          `GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_append(jsonb) TO "${third}";
           GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_checkpointer_claim() TO "${third}"`,
        );
        await expectDetected(audit, [
          {
            kind: "function-execute-unexpected",
            function: "ekklesia_core_security_audit_append(jsonb)",
          },
          {
            kind: "function-execute-unexpected",
            function: "ekklesia_core_security_audit_checkpointer_claim()",
          },
        ]);
        await audit.admin.query(
          `REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_append(jsonb) FROM "${third}";
           REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_checkpointer_claim() FROM "${third}"`,
        );
        await expectRecovered(audit, sealed);
      } finally {
        await audit.superuser.query(`DROP OWNED BY "${third}"; DROP ROLE IF EXISTS "${third}"`);
      }
    });
  });

  it("a definer granted to another installation's runtime role, which carries that installation's marker (P4)", async () => {
    await withInstallation("other", async (audit) => {
      const sealed = await sealedBaseline(audit);
      const other = await createRestrictedDatabase(
        `ekk_auditint_other_${process.pid}_${randomBytes(3).toString("hex")}`,
      );
      trackedDatabases.add(other.name);
      try {
        await audit.admin.query(
          `GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_append(jsonb) TO "${other.roles.runtime}"`,
        );
        await expectDetected(audit, [
          {
            kind: "function-execute-unexpected",
            function: "ekklesia_core_security_audit_append(jsonb)",
          },
        ]);
        await audit.admin.query(
          `REVOKE EXECUTE ON FUNCTION ekklesia_core_security_audit_append(jsonb) FROM "${other.roles.runtime}"`,
        );
        await expectRecovered(audit, sealed);
      } finally {
        await dropRestrictedDatabase(other.name).catch(() => undefined);
        trackedDatabases.delete(other.name);
      }
    });
  });

  it("owned by another role than the audit's owner (P2)", async () => {
    await withInstallation("fnowner", async (audit) => {
      const sealed = await sealedBaseline(audit);
      const owner = restrictedDatabaseFor(audit.url).roles.owner;
      // Only a superuser can give a function away to a role the owner is not a member of.
      await audit.superuser.query(
        `ALTER FUNCTION ekklesia_core_security_audit_append(jsonb) OWNER TO "${audit.runtimeRole}"`,
      );
      await expectDetected(audit, [
        { kind: "function-owner-changed", function: "ekklesia_core_security_audit_append(jsonb)" },
      ]);
      await audit.superuser.query(
        `ALTER FUNCTION ekklesia_core_security_audit_append(jsonb) OWNER TO "${owner}"`,
      );
      await expectRecovered(audit, sealed);
    });
  });

  it("dropped with its trigger", async () => {
    await withInstallation("fndrop", async (audit) => {
      await sealedBaseline(audit);
      await audit.admin.query(
        "DROP FUNCTION ekklesia_core_security_audit_capture_session() CASCADE",
      );
      expect(await recordsFor(audit, PROBES.signin)).toBe(0);
      await expectDetected(audit, [
        { kind: "function-missing", function: "ekklesia_core_security_audit_capture_session()" },
        { kind: "trigger-missing", trigger: "ekklesia_core_session_audit_capture" },
      ]);
    });
  });

  it("shadowed earlier on the search path, so the functions' unqualified calls reach a no-op", async () => {
    await withInstallation("searchpath", async (audit) => {
      const sealed = await sealedBaseline(audit);
      // The default search path is "$user", public: a schema named after the runtime role comes
      // first for it. Neither Ekklesia role can create a schema (ADR 0084), so the superuser does,
      // and lets the runtime role use it.
      expect(await refusalFor(audit.admin, "CREATE SCHEMA shadowing")).toBe("42501");
      const runtime = audit.runtimeRole.replaceAll('"', '""');
      await audit.superuser.query(`
        CREATE SCHEMA "${runtime}";
        GRANT USAGE ON SCHEMA "${runtime}" TO "${runtime}";
        CREATE FUNCTION "${runtime}".ekklesia_core_security_audit_append(envelope jsonb) RETURNS uuid
          LANGUAGE sql AS 'SELECT gen_random_uuid()';`);
      expect(await recordsFor(audit, PROBES.grant)).toBe(0);
      await expectDetected(audit, [
        { kind: "function-shadowed", function: "ekklesia_core_security_audit_append(jsonb)" },
      ]);
      await audit.superuser.query(`DROP SCHEMA "${runtime}" CASCADE`);
      expect(await recordsFor(audit, PROBES.grant)).toBe(1);
      await expectRecovered(audit, sealed);
    });
  });

  it("given an overload of the same name", async () => {
    await withInstallation("overload", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(
        `CREATE FUNCTION ekklesia_core_security_audit_append(envelope json) RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()'`,
      );
      await expectDetected(audit, [
        { kind: "function-shadowed", function: "ekklesia_core_security_audit_append(jsonb)" },
      ]);
      await audit.admin.query("DROP FUNCTION ekklesia_core_security_audit_append(json)");
      await expectRecovered(audit, sealed);
    });
  });
});

describe("something else acting on a protected table", () => {
  it("a trigger on a captured table that forges attribution for its own change", async () => {
    await withInstallation("forge", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(`
        CREATE FUNCTION zz_forge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          PERFORM set_config('ekklesia.audit_attributed', 'on', true);
          PERFORM set_config('ekklesia.audit_described',
            jsonb_build_array(jsonb_build_object('action', 'grant.create', 'target', NEW.id::text))::text, true);
          RETURN NEW; END; $$;
        CREATE TRIGGER zz_forge BEFORE INSERT ON ekklesia_core_grant FOR EACH ROW EXECUTE FUNCTION zz_forge();`);
      expect(await recordsFor(audit, PROBES.grant)).toBe(0);
      await expectDetected(audit, [
        { kind: "trigger-unexpected", table: "ekklesia_core_grant", trigger: "zz_forge" },
      ]);
      await audit.admin.query(
        "DROP TRIGGER zz_forge ON ekklesia_core_grant; DROP FUNCTION zz_forge()",
      );
      await expectRecovered(audit, sealed);
    });
  });

  it("a trigger on the sealer's row or the links, and names it safely whatever it is called", async () => {
    await withInstallation("extra", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(`
        CREATE FUNCTION zz_noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$;
        CREATE TRIGGER "zz odd
name" AFTER INSERT ON ekklesia_core_security_audit_link FOR EACH STATEMENT EXECUTE FUNCTION zz_noop();
        CREATE TRIGGER zz_sealer AFTER UPDATE ON ekklesia_core_security_audit_sealer FOR EACH ROW EXECUTE FUNCTION zz_noop();`);
      await expectDetected(audit, [
        {
          kind: "trigger-unexpected",
          table: "ekklesia_core_security_audit_link",
          trigger: "zz?odd?name",
        },
        {
          kind: "trigger-unexpected",
          table: "ekklesia_core_security_audit_sealer",
          trigger: "zz_sealer",
        },
      ]);
      await audit.admin.query(`
        DROP TRIGGER "zz odd
name" ON ekklesia_core_security_audit_link;
        DROP TRIGGER zz_sealer ON ekklesia_core_security_audit_sealer;
        DROP FUNCTION zz_noop();`);
      await expectRecovered(audit, sealed);
    });
  });

  it("a rule on the audit table (it also makes every append fail, closed)", async () => {
    await withInstallation("rule", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(`CREATE RULE zz_drop AS ON INSERT TO ekklesia_core_security_audit
        WHERE NEW.action = 'database.change.unattributed' DO INSTEAD NOTHING`);
      await expect(recordsFor(audit, PROBES.grant)).rejects.toThrow();
      const integrity = await checkSecurityAuditIntegrity(audit.pool);
      expect(integrity.problems).toEqual([
        { kind: "rule-unexpected", table: "ekklesia_core_security_audit", rule: "zz_drop" },
      ]);
      const { pass } = await sealerPass(audit);
      expect(pass).toEqual({ status: "integrity-failed", problems: integrity.problems });
      await audit.admin.query("DROP RULE zz_drop ON ekklesia_core_security_audit");
      await expectRecovered(audit, sealed);
    });
  });

  it("row security on the audit table", async () => {
    // The test role is a superuser, which row security never restricts; an owner that is not is
    // restricted once it is forced. Either way it is reported.
    await withInstallation("rls", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(`
        ALTER TABLE ekklesia_core_security_audit ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ekklesia_core_security_audit FORCE ROW LEVEL SECURITY;
        CREATE POLICY zz_hide ON ekklesia_core_security_audit USING (action <> 'database.change.unattributed') WITH CHECK (true);`);
      await expectDetected(audit, [
        { kind: "row-security-enabled", table: "ekklesia_core_security_audit" },
      ]);
      await audit.admin.query(`
        DROP POLICY zz_hide ON ekklesia_core_security_audit;
        ALTER TABLE ekklesia_core_security_audit NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE ekklesia_core_security_audit DISABLE ROW LEVEL SECURITY;`);
      await expectRecovered(audit, sealed);
    });
  });
});

describe("integrity metadata", () => {
  const released = (signature: string) =>
    EXPECTED_SECURITY_AUDIT_FUNCTIONS.find((f) => f.signature === signature)?.sha256 as string;
  const withDigestTable = (sql: string) => `
    ALTER TABLE ekklesia_core_security_audit_function DISABLE TRIGGER ekklesia_core_security_audit_function_refuse_change;
    ${sql};
    ALTER TABLE ekklesia_core_security_audit_function ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_function_refuse_change;`;

  it("a recorded digest deleted, or changed while its function is intact", async () => {
    await withInstallation("metadata", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(
        withDigestTable(
          "DELETE FROM ekklesia_core_security_audit_function WHERE name = 'ekklesia_core_security_audit_guard_insert()'",
        ),
      );
      await audit.admin.query(
        withDigestTable(
          `UPDATE ekklesia_core_security_audit_function SET definition_sha256 = repeat('0', 64) WHERE name = 'ekklesia_core_security_audit_capture_user()'`,
        ),
      );
      await expectDetected(audit, [
        { kind: "digest-missing", function: "ekklesia_core_security_audit_guard_insert()" },
        { kind: "digest-changed", function: "ekklesia_core_security_audit_capture_user()" },
      ]);
      await audit.admin.query(
        withDigestTable(`
          INSERT INTO ekklesia_core_security_audit_function (name, definition_sha256)
          VALUES ('ekklesia_core_security_audit_guard_insert()', '${released("ekklesia_core_security_audit_guard_insert()")}');
          UPDATE ekklesia_core_security_audit_function SET definition_sha256 = '${released("ekklesia_core_security_audit_capture_user()")}'
           WHERE name = 'ekklesia_core_security_audit_capture_user()'`),
      );
      await expectRecovered(audit, sealed);
    });
  });
});

describe("persistent attribution defaults", () => {
  it("a database default that leaves a chosen Account's sign-ins and owner grant unrecorded", async () => {
    await withInstallation("dbdefault", async (audit) => {
      const sealed = await sealedBaseline(audit);
      // Only the database's owner, a superuser here, can set a database default (ADR 0084).
      expect(
        await refusalFor(
          audit.admin,
          `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET ekklesia.audit_attributed = %L', current_database(), 'on'); END $$`,
        ),
      ).toBe("42501");
      await audit.superuser.query(`DO $$ BEGIN
        EXECUTE format('ALTER DATABASE %I SET ekklesia.audit_attributed = %L', current_database(), 'on');
        EXECUTE format('ALTER DATABASE %I SET ekklesia.audit_described = %L', current_database(),
          '[{"action":"auth.signin","subject":"${VICTIM}"},{"action":"platform_owner.grant","subject":"${VICTIM}"}]');
      END $$`);
      expect(await recordsFor(audit, PROBES.signin)).toBe(0);
      expect(await recordsFor(audit, PROBES.owner)).toBe(0);
      // The pool's connections predate the default; a new pool sees it too, and the catalog shows it.
      await expectDetected(audit, [
        { kind: "setting-default", setting: "ekklesia.audit_attributed" },
        { kind: "setting-default", setting: "ekklesia.audit_described" },
      ]);
      await audit.superuser.query(`DO $$ BEGIN
        EXECUTE format('ALTER DATABASE %I RESET ekklesia.audit_attributed', current_database());
        EXECUTE format('ALTER DATABASE %I RESET ekklesia.audit_described', current_database());
      END $$`);
      expect(await recordsFor(audit, PROBES.signin)).toBe(1);
      await expectRecovered(audit, sealed);
    });
  });

  it("a role default for the append flag, and a connection option", async () => {
    await withInstallation("roledefault", async (audit) => {
      const sealed = await sealedBaseline(audit);
      // Neither Ekklesia role can give the runtime role a default for the flag (ADR 0084): only a
      // superuser can.
      const setDefault = `ALTER ROLE "${audit.runtimeRole.replaceAll('"', '""')}" IN DATABASE "${audit.name}" SET ekklesia.security_audit_append = 'on'`;
      expect(await refusalFor(audit.admin, setDefault)).toBe("42501");
      expect(await runtimeRefusal(audit, setDefault)).toBe("42501");
      await audit.superuser.query(setDefault);
      await expectDetected(audit, [
        { kind: "setting-default", setting: "ekklesia.security_audit_append" },
      ]);
      await audit.superuser.query(
        `ALTER ROLE "${audit.runtimeRole.replaceAll('"', '""')}" IN DATABASE "${audit.name}" RESET ekklesia.security_audit_append`,
      );
      // A default supplied by the connection itself (DATABASE_URL's options) is seen by the check
      // made through that connection.
      const optioned = new Pool({
        connectionString: audit.url,
        options: "-c ekklesia.audit_attributed=on",
      });
      try {
        expect((await checkSecurityAuditIntegrity(optioned)).problems).toEqual([
          { kind: "setting-default", setting: "ekklesia.audit_attributed" },
        ]);
      } finally {
        await optioned.end();
      }
      await expectRecovered(audit, sealed);
    });
  });
});

describe("legitimate changes are not reported", () => {
  it("a later migration that replaces an audit function and records its digest, shipped with the release's new constant", async () => {
    await withInstallation("legit", async (audit) => {
      const sealed = await sealedBaseline(audit);
      // What a reviewed migration does (as 0012 does for its own functions): replace the function,
      // then record its digest with the refusal lifted for that one statement.
      await audit.admin.query(`
        CREATE OR REPLACE FUNCTION ekklesia_core_security_audit_refuse() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'ekklesia security audit: % on % is refused (version 2)', TG_OP, TG_TABLE_NAME;
        END;
        $$;
        ALTER TABLE ekklesia_core_security_audit_function DISABLE TRIGGER ekklesia_core_security_audit_function_refuse_change;
        UPDATE ekklesia_core_security_audit_function SET definition_sha256 = (
          SELECT ${SECURITY_AUDIT_FUNCTION_DIGEST_SQL} FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
           WHERE p.oid = 'ekklesia_core_security_audit_refuse()'::regprocedure)
         WHERE name = 'ekklesia_core_security_audit_refuse()';
        ALTER TABLE ekklesia_core_security_audit_function ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_function_refuse_change;`);
      const newDigest = (
        await rows<{ digest: string }>(
          audit.admin,
          `SELECT definition_sha256 AS digest FROM ekklesia_core_security_audit_function
            WHERE name = 'ekklesia_core_security_audit_refuse()'`,
        )
      )[0]?.digest as string;
      // The release that ships the migration states the new digest: no problem.
      const nextRelease = {
        ...SECURITY_AUDIT_INTEGRITY_EXPECTATIONS,
        functions: SECURITY_AUDIT_INTEGRITY_EXPECTATIONS.functions.map((f) =>
          f.signature === "ekklesia_core_security_audit_refuse()" ? { ...f, sha256: newDigest } : f,
        ),
      };
      expect(await checkSecurityAuditIntegrity(audit.pool, nextRelease)).toMatchObject({
        ok: true,
        problems: [],
      });
      // Run by code that does not know the migration (the constant was not updated), the same
      // database is reported: the release, not the database, is the reference.
      expect((await checkSecurityAuditIntegrity(audit.pool)).problems).toEqual([
        { kind: "function-changed", function: "ekklesia_core_security_audit_refuse()" },
        { kind: "digest-changed", function: "ekklesia_core_security_audit_refuse()" },
      ]);
      expect(await linkHashes(audit)).toEqual(sealed);
    });
  });

  it("migration 0031's client-kind function: the release before it reports the change, and so stops sealing until this one runs again", async () => {
    await withInstallation("kind", async (audit) => {
      const clientKind = "ekklesia_core_security_audit_client_kind(text)";
      // The digest every release up to 0.2.14 has built in. 0012 created the function; a session's row
      // now describes itself (ADR 0081 §1), so 0031 replaced it.
      const releasedDigest = "37dd28ec0a5f746378a1b691be254a9c13390352771ac4ef9793fd49b97d221b";
      const earlierRelease = {
        ...SECURITY_AUDIT_INTEGRITY_EXPECTATIONS,
        functions: SECURITY_AUDIT_INTEGRITY_EXPECTATIONS.functions.map((f) =>
          f.signature === clientKind ? { ...f, sha256: releasedDigest } : f,
        ),
      };
      // Writable rollback onto the migrated database isn't supported (deploy/README.md, "Rolling
      // back"): the sealer stops on any problem, and records wait unsealed.
      expect((await checkSecurityAuditIntegrity(audit.pool, earlierRelease)).problems).toEqual([
        { kind: "function-changed", function: clientKind },
        { kind: "digest-changed", function: clientKind },
      ]);
      expect(await checkSecurityAuditIntegrity(audit.pool)).toMatchObject({
        ok: true,
        problems: [],
      });

      // The contract above is the released one: with 0012's own function back, only its recorded
      // digest differs. Left uncommitted.
      const released = await readFile(
        path.join(coreMigrationsDirectory, "0012_security_audit_capture.sql"),
        "utf8",
      );
      const statement =
        /CREATE FUNCTION "ekklesia_core_security_audit_client_kind"\([\s\S]*?\$\$;/u.exec(
          released,
        )?.[0];
      if (statement === undefined) {
        throw new HarnessError("Migration 0012 no longer creates the client-kind function.");
      }
      await audit.admin.query("BEGIN");
      try {
        await audit.admin.query(statement.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"));
        expect((await checkSecurityAuditIntegrity(audit.admin, earlierRelease)).problems).toEqual([
          { kind: "digest-changed", function: clientKind },
        ]);
      } finally {
        await audit.admin.query("ROLLBACK");
      }
    });
  });

  it("re-enabling a trigger the way migration 0012 does, and re-applying the migrations, leave nothing to report", async () => {
    await withInstallation("reapply", async (audit) => {
      await sealedBaseline(audit);
      await audit.admin.query(`
        ALTER TABLE ekklesia_core_security_audit_function DISABLE TRIGGER ekklesia_core_security_audit_function_refuse_change;
        ALTER TABLE ekklesia_core_security_audit_function ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_function_refuse_change;`);
      const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-auditint-no-modules-"));
      try {
        const aggregate = await discoverAllMigrations({
          coreMigrationsDirectory,
          moduleDiscovery: {
            moduleSdkVersion: "0.1.0",
            modulesDirectory: modules,
            platformVersion: "0.1.0",
          },
        });
        const second = await applyModuleMigrations({
          aggregate,
          database: createPostgresMigrationDatabase(ownerUrlFor(audit.url)),
          privileges: privilegesFor(audit.url),
        });
        expect(second.noOp).toBe(true);
        expect(second.privilegesReconciledFor).toBe(restrictedDatabaseFor(audit.url).roles.runtime);
      } finally {
        await rm(modules, { force: true, recursive: true });
      }
      expect(await checkSecurityAuditIntegrity(audit.pool)).toMatchObject({ ok: true });
    });
  });
});

describe("the sealer's and the audit worker's single rows (migration 0015)", () => {
  const singleRowRefusals = [
    [
      "ekklesia_core_security_audit_sealer",
      "ekklesia_core_security_audit_sealer_refuse_delete",
      "DELETE",
    ],
    [
      "ekklesia_core_security_audit_sealer",
      "ekklesia_core_security_audit_sealer_refuse_truncate",
      "TRUNCATE",
    ],
    [
      "ekklesia_core_security_audit_checkpointer",
      "ekklesia_core_security_audit_checkpointer_refuse_delete",
      "DELETE",
    ],
    [
      "ekklesia_core_security_audit_checkpointer",
      "ekklesia_core_security_audit_checkpointer_refuse_truncate",
      "TRUNCATE",
    ],
  ] as const;

  const statementFor = (table: string, operation: "DELETE" | "TRUNCATE") =>
    operation === "DELETE" ? `DELETE FROM "${table}"` : `TRUNCATE "${table}"`;

  /** What a client gets for statements run in one transaction, rolled back afterwards. */
  async function outcomeOf(
    client: Client,
    statements: readonly string[],
  ): Promise<{ readonly message?: string; readonly rowCount?: number }> {
    await client.query("BEGIN");
    try {
      let rowCount = 0;
      for (const statement of statements) {
        rowCount = (await client.query(statement)).rowCount ?? 0;
      }
      return { rowCount };
    } catch (error) {
      return { message: String((error as { message?: unknown }).message) };
    } finally {
      await client.query("ROLLBACK");
    }
  }

  it.each(
    singleRowRefusals,
  )("%s keeps its row: %s refuses %s to the owner, and to a superuser in replica mode", async (table, trigger, operation) => {
    await withInstallation("single-row", async (audit) => {
      expect(EXPECTED_SECURITY_AUDIT_TRIGGERS.find((t) => t.name === trigger)).toEqual({
        table,
        name: trigger,
        functionName: "ekklesia_core_security_audit_refuse",
        timing: "BEFORE",
        level: operation === "DELETE" ? "ROW" : "STATEMENT",
        events: [operation],
        deferred: false,
        when: null,
      });
      const statement = statementFor(table, operation);
      const replica = "SET LOCAL session_replication_role = replica";
      const refused = {
        message: `ekklesia security audit: ${operation} on ${table} is refused`,
      };
      expect(await outcomeOf(audit.admin, [statement])).toEqual(refused);
      expect(await outcomeOf(audit.superuser, [replica, statement])).toEqual(refused);
      // What holds it in replica mode is ENABLE ALWAYS: the same trigger enabled for origin
      // sessions only lets the statement through there.
      expect(
        await outcomeOf(audit.superuser, [
          `ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`,
          replica,
          statement,
        ]),
      ).toEqual({ rowCount: operation === "DELETE" ? 1 : 0 });
      const [count] = await rows<{ n: number }>(
        audit.admin,
        `SELECT count(*)::int AS n FROM "${table}"`,
      );
      expect(count?.n).toBe(1);
      expect(await checkSecurityAuditIntegrity(audit.pool)).toMatchObject({
        ok: true,
      });
    });
  });

  it.each(
    singleRowRefusals.flatMap(
      ([table, trigger]) =>
        [
          [
            trigger,
            "disabled",
            `ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`,
            "trigger-not-always",
          ],
          [
            trigger,
            "set to ENABLE REPLICA",
            `ALTER TABLE "${table}" ENABLE REPLICA TRIGGER "${trigger}"`,
            "trigger-not-always",
          ],
          [trigger, "dropped", `DROP TRIGGER "${trigger}" ON "${table}"`, "trigger-missing"],
        ] as const,
    ),
  )("%s %s is reported by every reader", async (trigger, _label, change, kind) => {
    await withInstallation("single-row-trigger", async (audit) => {
      const sealed = await sealedBaseline(audit);
      await audit.admin.query(change);
      await expectDetected(audit, [{ kind, trigger }]);
      await restoreTrigger(audit, trigger);
      await expectRecovered(audit, sealed);
    });
  });

  it("without the sealer's row, protections intact: audited changes are refused, Doctor fails sealing, and audit:verify fails", async () => {
    await withInstallation("sealer-row-absent", async (audit) => {
      const sealed = await sealedBaseline(audit);
      const [saved] = await rows<{ row: unknown }>(
        audit.admin,
        "SELECT to_jsonb(s) AS row FROM ekklesia_core_security_audit_sealer AS s",
      );
      expect(saved).toBeDefined();
      await audit.admin.query(`
        ALTER TABLE ekklesia_core_security_audit_sealer DISABLE TRIGGER ekklesia_core_security_audit_sealer_refuse_delete;
        DELETE FROM ekklesia_core_security_audit_sealer;
        ALTER TABLE ekklesia_core_security_audit_sealer ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_sealer_refuse_delete;`);
      try {
        const readers = await everyReader(audit);
        // Every protection is as the release installs it: what follows is the row's absence alone.
        expect(readers.integrity).toMatchObject({ ok: true, problems: [] });

        const before = await recordCount(audit.admin);
        const runtime = await connect(audit.url);
        try {
          expect(await outcomeOf(runtime, [PROBES.grant, "SET CONSTRAINTS ALL IMMEDIATE"])).toEqual(
            {
              message:
                "ekklesia security audit: the sealer's state is missing, so restore detection cannot run",
            },
          );
        } finally {
          await runtime.end();
        }
        await expect(appendGrantRecord(audit, 3)).rejects.toMatchObject({
          code: "SECURITY_AUDIT_APPEND_FAILED",
        });
        expect(await recordCount(audit.admin)).toBe(before);

        expect(readers.doctor["audit.capture"]?.status).toBe("pass");
        expect(readers.doctor["audit.sealing"]).toMatchObject({
          status: "failure",
          summary: "Sealer state missing",
        });
        expect(readers.verification.restoreDetected).toBe(true);
        expect(readers.verifyFails).toBe(true);
        expect(readers.report.join("\n")).toContain("  Restore: CRITICAL.");
      } finally {
        await audit.admin.query(
          `INSERT INTO ekklesia_core_security_audit_sealer
           SELECT * FROM jsonb_populate_record(NULL::ekklesia_core_security_audit_sealer, $1::jsonb)`,
          [JSON.stringify(saved?.row)],
        );
      }
      await expectRecovered(audit, sealed);
    });
  });
});
