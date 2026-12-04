import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createUserActor, parseEkklesiaUserId, parsePermissionId } from "@ekklesia/contracts";
import { Client, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { readSecurityAuditDiagnosis } from "../src/audit/diagnosis.js";
import { appendSecurityAuditRecordWith, checkSecurityAuditIntegrity } from "../src/audit/index.js";
import {
  createAuthorizationDrizzleDatabase,
  createAuthorizationStore,
} from "../src/authorization/index.js";
import { createValidatedPostgresPool, readDatabaseRoleDiagnosis } from "../src/database/index.js";
import { SEALER_PROGRESS_COLUMNS } from "../src/database/privileges.js";
import { databaseRoleChecks } from "../src/diagnostics/database-role-checks.js";
import { securityAuditChecks } from "../src/diagnostics/security-audit-checks.js";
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
  type RestrictedDatabase,
} from "./support/restricted-database.js";

/**
 * ADR 0084 §5 and §6, P2 and P4: the security audit under the role split (issues #196 and #197),
 * against real PostgreSQL with separate owner, runtime, and sealer credentials.
 *
 * - **The runtime role** is what the API, every in-process module, and Doctor connect as. It appends
 *   through the definer append function and reaches nothing else that writes the audit: no record, no
 *   link, no sealer progress, no checkpoint, directly or through a callable definer.
 * - **The sealer role** is the audit worker's. It holds exactly what sealing and checkpoints need,
 *   and nothing on identity, authorization, module, or event tables.
 *
 * The P2–P4 interim's probes, which once showed what the runtime role could still do, are kept here as
 * P4's regressions: each is now refused.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const tracked = new Set<string>();
let counter = 0;

afterAll(async () => {
  for (const name of [...tracked]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function rows<Row extends QueryResultRow>(
  client: Client,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

async function errorCode(client: Client, text: string, values: unknown[] = []): Promise<string> {
  try {
    await client.query(text, values);
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
  return "no error";
}

interface Installation {
  readonly database: RestrictedDatabase;
  readonly runtime: Client;
  readonly owner: Client;
  /** The audit worker's role (P4). */
  readonly sealer: Client;
  close(): Promise<void>;
}

/** `pnpm migrations:apply` in split-role mode, which also reconciles the runtime role's grants. */
async function migrate(database: RestrictedDatabase): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-p2-no-modules-"));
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
      database: createPostgresMigrationDatabase(ownerUrlFor(database.runtimeUrl)),
      privileges: privilegesFor(database.runtimeUrl),
    });
  } finally {
    await rm(modules, { recursive: true, force: true });
  }
}

async function installation(label: string): Promise<Installation> {
  counter += 1;
  const name = `ekk_p2_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const database = await createRestrictedDatabase(name);
  await migrate(database);
  await assertRestrictedRuntime(database.runtimeUrl);
  const runtime = await connect(database.runtimeUrl);
  const owner = await connect(ownerUrlFor(database.runtimeUrl));
  const sealer = await connect(database.sealerUrl);
  return {
    database,
    runtime,
    owner,
    sealer,
    close: async () => {
      await runtime.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await sealer.end().catch(() => undefined);
      await dropRestrictedDatabase(name).catch(() => undefined);
      tracked.delete(name);
    },
  };
}

async function withInstallation(label: string, work: (audit: Installation) => Promise<void>) {
  const audit = await installation(label);
  try {
    await work(audit);
  } finally {
    await audit.close();
  }
}

const grantRecord = (index: number) =>
  ({
    action: "grant.create",
    actor: { kind: "account", id: `user-actor-${index}` },
    permissionId: "calendar.events.read",
    subjectAccountId: `user-subject-${index}`,
    targetId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  }) as const;

async function recordCount(client: Client, action?: string): Promise<number> {
  const [row] = await rows<{ n: number }>(
    client,
    action === undefined
      ? "SELECT count(*)::int AS n FROM ekklesia_core_security_audit"
      : "SELECT count(*)::int AS n FROM ekklesia_core_security_audit WHERE action = $1",
    action === undefined ? [] : [action],
  );
  return row?.n ?? -1;
}

const DIRECT_INSERT = `INSERT INTO ekklesia_core_security_audit (id, xid, envelope_version, source, category,
  action, action_version, outcome, actor_kind, metadata, retention_class, occurred_at)
  VALUES (gen_random_uuid(), pg_current_xact_id(), 1, 'core', 'audit', 'audit.verify.failed', 2,
  'succeeded', 'system', '{}'::jsonb, 'administrative', clock_timestamp())`;

describe("the audit's records under the strict form (ADR 0084 §5, P2)", () => {
  it("refuses a direct insert to the runtime role, with or without the append function's flag", async () => {
    await withInstallation("insert", async (audit) => {
      // Without the flag the guard trigger would refuse; with it, before P2, the insert succeeded and
      // skipped the append function's validation (database-trust-boundaries.md §14.3).
      expect(await errorCode(audit.runtime, DIRECT_INSERT)).toBe("42501");
      await audit.runtime.query("BEGIN");
      await audit.runtime.query("SELECT set_config('ekklesia.security_audit_append', 'on', true)");
      expect(await errorCode(audit.runtime, DIRECT_INSERT)).toBe("42501");
      await audit.runtime.query("ROLLBACK");
      expect(await recordCount(audit.owner)).toBe(0);
      // The owner still meets the guard: the flag is the append function's alone.
      expect(await errorCode(audit.owner, DIRECT_INSERT)).toBe("P0001");
    });
  });

  it("refuses the runtime role any write to the restore marker, which restore check A still sets as the owner", async () => {
    await withInstallation("marker", async (audit) => {
      for (const statement of [
        "UPDATE ekklesia_core_security_audit_sealer SET restore_detected_at = clock_timestamp()",
        "UPDATE ekklesia_core_security_audit_sealer SET restore_detected_at = NULL",
        "UPDATE ekklesia_core_security_audit_sealer SET restore_detected_at = NULL, latest_snapshot = NULL",
      ]) {
        expect(await errorCode(audit.runtime, statement), statement).toBe("42501");
      }
      // Not the sealer role either (P4): only the definer append function and re-baseline touch it.
      for (const statement of [
        "UPDATE ekklesia_core_security_audit_sealer SET restore_detected_at = clock_timestamp()",
        "UPDATE ekklesia_core_security_audit_sealer SET restore_detected_at = NULL",
      ]) {
        expect(await errorCode(audit.sealer, statement), `sealer: ${statement}`).toBe("42501");
      }
      // Restore check A: an appending transaction already visible in the recorded snapshot (the
      // sealer's to record, P4). The definer append function sets the marker, as the owner.
      await audit.sealer.query(
        "UPDATE ekklesia_core_security_audit_sealer SET latest_snapshot = '4000000000:4000000000:'",
      );
      await appendSecurityAuditRecordWith(audit.runtime, grantRecord(1));
      const [marker] = await rows<{ set: boolean }>(
        audit.owner,
        "SELECT restore_detected_at IS NOT NULL AS set FROM ekklesia_core_security_audit_sealer",
      );
      expect(marker?.set).toBe(true);
    });
  });

  it("appends through the definer function in the caller's transaction: a rolled-back change leaves no record", async () => {
    await withInstallation("transactional", async (audit) => {
      await audit.runtime.query("BEGIN");
      await appendSecurityAuditRecordWith(audit.runtime, grantRecord(1));
      await audit.runtime.query("ROLLBACK");
      expect(await recordCount(audit.owner)).toBe(0);
      await audit.runtime.query("BEGIN");
      await appendSecurityAuditRecordWith(audit.runtime, grantRecord(2));
      await audit.runtime.query("COMMIT");
      expect(await recordCount(audit.owner)).toBe(1);

      // Table records: the capture triggers run as the runtime role and append through the definer.
      await audit.runtime.query("BEGIN");
      await audit.runtime.query(
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('p2-gone', 'x', 'gone@example.org')",
      );
      await audit.runtime.query("ROLLBACK");
      await audit.runtime.query(
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('p2-kept', 'x', 'kept@example.org')",
      );
      expect(await recordCount(audit.owner, "account.created")).toBe(1);
      // A sign-in, as Better Auth writes it: one session row, one record.
      await audit.runtime.query(
        `INSERT INTO ekklesia_core_session (id, token, user_id, expires_at, created_at, updated_at)
         VALUES ('p2-session', 'p2-token-${randomBytes(6).toString("hex")}', 'p2-kept', now() + interval '1 day', now(), now())`,
      );
      expect(await recordCount(audit.owner, "auth.signin")).toBe(1);
    });
  });

  it("records each grant change once, through the service path, with no duplicate capture record", async () => {
    await withInstallation("grants", async (audit) => {
      for (const id of ["p2_admin", "p2_subject"]) {
        await audit.runtime.query(
          "INSERT INTO ekklesia_core_user (id, name, email) VALUES ($1, $1, $1 || '@example.org')",
          [id],
        );
      }
      const { close, db } = createAuthorizationDrizzleDatabase(audit.database.runtimeUrl);
      try {
        const store = createAuthorizationStore(db);
        const actor = createUserActor("p2_admin");
        const grant = await store.createGrant({
          actor,
          permission: parsePermissionId("calendar.events.read"),
          sourceKind: "explicit",
          userId: parseEkklesiaUserId("p2_subject"),
        });
        await store.revokeGrant({ actor, grantId: grant.id });
      } finally {
        await close();
      }
      expect(await recordCount(audit.owner, "grant.create")).toBe(1);
      expect(await recordCount(audit.owner, "grant.revoke")).toBe(1);
      expect(await recordCount(audit.owner, "database.change.unattributed")).toBe(0);
    });
  });

  it("fails the protected change when its record cannot be appended", async () => {
    await withInstallation("fails", async (audit) => {
      // The sealer's row gone (#219): the definer append refuses, so the change it records fails.
      await audit.owner.query(
        'ALTER TABLE ekklesia_core_security_audit_sealer DISABLE TRIGGER "ekklesia_core_security_audit_sealer_refuse_delete"',
      );
      const saved = await rows<Record<string, unknown>>(
        audit.owner,
        "SELECT * FROM ekklesia_core_security_audit_sealer",
      );
      await audit.owner.query("DELETE FROM ekklesia_core_security_audit_sealer");
      try {
        expect(
          await errorCode(
            audit.runtime,
            "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('p2-refused', 'x', 'r@example.org')",
          ),
        ).not.toBe("no error");
        const [user] = await rows<{ n: number }>(
          audit.owner,
          "SELECT count(*)::int AS n FROM ekklesia_core_user WHERE id = 'p2-refused'",
        );
        expect(user?.n).toBe(0);
        const { close, db } = createAuthorizationDrizzleDatabase(audit.database.runtimeUrl);
        try {
          await expect(
            createAuthorizationStore(db).createGrant({
              actor: createUserActor("nobody"),
              permission: parsePermissionId("calendar.events.read"),
              sourceKind: "explicit",
              userId: parseEkklesiaUserId("nobody"),
            }),
          ).rejects.toBeDefined();
        } finally {
          await close();
        }
        const [grants] = await rows<{ n: number }>(
          audit.owner,
          "SELECT count(*)::int AS n FROM ekklesia_core_grant",
        );
        expect(grants?.n).toBe(0);
      } finally {
        const row = saved[0] as Record<string, unknown>;
        await audit.owner.query(
          `INSERT INTO ekklesia_core_security_audit_sealer
             (reader, done_snapshot, target_snapshot, window_key, generation, latest_snapshot)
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
        await audit.owner.query(
          'ALTER TABLE ekklesia_core_security_audit_sealer ENABLE ALWAYS TRIGGER "ekklesia_core_security_audit_sealer_refuse_delete"',
        );
      }
    });
  });

  it("grants exactly the strict form: definer append for both roles, no PUBLIC EXECUTE, sealer progress the sealer's alone", async () => {
    await withInstallation("exact", async (audit) => {
      const roles = audit.database.roles;
      const [append] = await rows<{
        definer: boolean;
        config: string[] | null;
        owner: string;
        acl: string[] | null;
      }>(
        audit.owner,
        `SELECT p.prosecdef AS definer, p.proconfig AS config, p.proowner::regrole::text AS owner,
                p.proacl::text[] AS acl
           FROM pg_proc p WHERE p.oid = 'ekklesia_core_security_audit_append(jsonb)'::regprocedure`,
      );
      expect(append).toMatchObject({
        definer: true,
        config: ["search_path=pg_catalog, public, pg_temp"],
        owner: roles.owner,
      });
      expect([...(append?.acl ?? [])].sort()).toEqual(
        [
          `${roles.owner}=X/${roles.owner}`,
          `${roles.runtime}=X/${roles.owner}`,
          `${roles.sealer}=X/${roles.owner}`,
        ].sort(),
      );
      // P4: the re-baseline and the audit worker's claim and checkpoint are the sealer role's alone.
      for (const signature of SEALER_ONLY) {
        const [entry] = await rows<{ definer: boolean; acl: string[] | null }>(
          audit.owner,
          "SELECT p.prosecdef AS definer, p.proacl::text[] AS acl FROM pg_proc p WHERE p.oid = $1::regprocedure",
          [signature],
        );
        expect(entry?.definer, signature).toBe(true);
        expect([...(entry?.acl ?? [])].sort(), signature).toEqual(
          [`${roles.owner}=X/${roles.owner}`, `${roles.sealer}=X/${roles.owner}`].sort(),
        );
      }
      const [publicExecute] = await rows<{ n: number }>(
        audit.owner,
        `SELECT count(*)::int AS n FROM pg_proc p
          WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ekklesia_core_%'
            AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0))`,
      );
      expect(publicExecute?.n).toBe(0);
      const [privileges] = await rows<Record<string, boolean>>(
        audit.runtime,
        `SELECT has_table_privilege('ekklesia_core_security_audit', 'INSERT') AS insert_records,
                has_table_privilege('ekklesia_core_security_audit', 'SELECT') AS read_records,
                has_table_privilege('ekklesia_core_security_audit_sealer', 'UPDATE') AS update_sealer_table,
                has_column_privilege('ekklesia_core_security_audit_sealer', 'restore_detected_at', 'UPDATE') AS update_marker`,
      );
      expect(privileges).toEqual({
        insert_records: false,
        read_records: true,
        update_sealer_table: false,
        update_marker: false,
      });
      for (const column of SEALER_PROGRESS_COLUMNS) {
        for (const [client, expected] of [
          [audit.runtime, false],
          [audit.sealer, true],
        ] as const) {
          const [granted] = await rows<{ ok: boolean }>(
            client,
            "SELECT has_column_privilege('ekklesia_core_security_audit_sealer', $1, 'UPDATE') AS ok",
            [column],
          );
          expect(granted?.ok, column).toBe(expected);
        }
      }
      expect((await checkSecurityAuditIntegrity(audit.runtime)).ok).toBe(true);
      expect((await checkSecurityAuditIntegrity(audit.sealer)).ok).toBe(true);
    });
  });
});

describe("the audit worker separated (ADR 0084 P4): no route for the runtime role to the audit's writes", () => {
  // Each probe below succeeded for the runtime role in the P2–P4 interim (the suite's earlier
  // version asserted exactly that). From P4 each is refused, directly and through a callable definer.
  it("refuses the runtime role a link, any move of the sealer's progress, and every sealer-only function", async () => {
    await withInstallation("p4-runtime", async (audit) => {
      await appendSecurityAuditRecordWith(audit.runtime, grantRecord(1));
      expect(await errorCode(audit.runtime, linkInsert(1))).toBe("42501");
      for (const column of SEALER_PROGRESS_COLUMNS) {
        const statement = `UPDATE ekklesia_core_security_audit_sealer SET ${column} = ${column}`;
        expect(await errorCode(audit.runtime, statement), statement).toBe("42501");
      }
      for (const statement of [
        "UPDATE ekklesia_core_security_audit_sealer SET done_snapshot = pg_current_snapshot()",
        "UPDATE ekklesia_core_security_audit_sealer SET generation = generation + 7",
        "UPDATE ekklesia_core_security_audit_sealer SET latest_snapshot = NULL",
        "SELECT * FROM ekklesia_core_security_audit_sealer FOR UPDATE",
        "UPDATE ekklesia_core_security_audit_checkpointer SET generation = generation + 1",
        `INSERT INTO ekklesia_core_security_audit_checkpoint (seq, link_hash, at, recorded_at) VALUES (1, '\\x${"00".repeat(32)}', now(), now())`,
      ]) {
        expect(await errorCode(audit.runtime, statement), statement).toBe("42501");
      }
      // The definers: re-baseline, claim, and checkpoint. EXECUTE is the boundary; the functions
      // themselves check a lock and a generation, not who calls.
      const [{ generation = "" } = {}] = await rows<{ generation: string }>(
        audit.runtime,
        "SELECT generation::text FROM ekklesia_core_security_audit_sealer",
      );
      expect(
        await errorCode(audit.runtime, "SELECT ekklesia_core_security_audit_rebaseline($1)", [
          generation,
        ]),
      ).toBe("42501");
      // Holding the worker's advisory lock needs no privilege; claiming with it does.
      await audit.runtime.query("SELECT pg_try_advisory_lock(1500000013, 1)");
      expect(
        await errorCode(audit.runtime, "SELECT ekklesia_core_security_audit_checkpointer_claim()"),
      ).toBe("42501");
      const [{ claimed = "" } = {}] = await rows<{ claimed: string }>(
        audit.owner,
        "SELECT generation::text AS claimed FROM ekklesia_core_security_audit_checkpointer",
      );
      expect(
        await errorCode(
          audit.runtime,
          `SELECT ekklesia_core_security_audit_record_checkpoint($1, 1, '\\x${"00".repeat(32)}', now(), NULL, NULL)`,
          [claimed],
        ),
      ).toBe("42501");
      await audit.runtime.query("SELECT pg_advisory_unlock(1500000013, 1)");
      // Nothing was written: no link, no checkpoint, the sealer where it was.
      for (const table of [
        "ekklesia_core_security_audit_link",
        "ekklesia_core_security_audit_checkpoint",
      ]) {
        const [count] = await rows<{ n: number }>(
          audit.owner,
          `SELECT count(*)::int AS n FROM ${table}`,
        );
        expect(count?.n, table).toBe(0);
      }
      // And it still appends, the one write it keeps.
      await appendSecurityAuditRecordWith(audit.runtime, grantRecord(2));
      expect(await recordCount(audit.owner, "grant.create")).toBe(2);
    });
  });

  it("refuses the runtime role the spurious re-baseline the interim allowed, so no restore marker can be raised and cleared", async () => {
    await withInstallation("p4-spurious", async (audit) => {
      await appendSecurityAuditRecordWith(audit.runtime, grantRecord(1));
      // Step 1 of the interim's sequence: force restore check A through latest_snapshot.
      expect(
        await errorCode(
          audit.runtime,
          "UPDATE ekklesia_core_security_audit_sealer SET latest_snapshot = '4000000000:4000000000:'",
        ),
      ).toBe("42501");
      // Step 2: seal what is left itself, then call the re-baseline with the generation it reads.
      expect(await errorCode(audit.runtime, linkInsert(1))).toBe("42501");
      const [{ generation = "" } = {}] = await rows<{ generation: string }>(
        audit.runtime,
        "SELECT generation::text FROM ekklesia_core_security_audit_sealer",
      );
      await audit.runtime.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      expect(
        await errorCode(audit.runtime, "SELECT ekklesia_core_security_audit_rebaseline($1)", [
          generation,
        ]),
      ).toBe("42501");
      await audit.runtime.query("ROLLBACK");
      expect(await recordCount(audit.owner, "audit.restore.detected")).toBe(0);
      const [state] = await rows<{ xids: number; marker: boolean }>(
        audit.owner,
        `SELECT (SELECT count(*)::int FROM ekklesia_core_security_audit WHERE xid = '2'::xid8) AS xids,
                (SELECT restore_detected_at IS NOT NULL FROM ekklesia_core_security_audit_sealer) AS marker`,
      );
      expect(state).toEqual({ xids: 0, marker: false });
    });
  });

  it("gives the sealer role exactly what sealing and checkpoints need, and nothing else", async () => {
    await withInstallation("p4-sealer", async (audit) => {
      await assertRestrictedSealer(audit.database.sealerUrl);
      await appendSecurityAuditRecordWith(audit.runtime, grantRecord(1));
      // What it does: a link, its own progress, and the three definers, which it may call.
      await audit.sealer.query("BEGIN");
      expect(await errorCode(audit.sealer, linkInsert(1))).toBe("no error");
      expect(
        await errorCode(
          audit.sealer,
          "UPDATE ekklesia_core_security_audit_sealer SET done_snapshot = done_snapshot, target_snapshot = target_snapshot, window_key = window_key, generation = generation, latest_snapshot = latest_snapshot",
        ),
      ).toBe("no error");
      expect(
        await errorCode(
          audit.sealer,
          "SELECT * FROM ekklesia_core_security_audit_sealer FOR UPDATE",
        ),
      ).toBe("no error");
      await audit.sealer.query("ROLLBACK");
      const [callable] = await rows<Record<string, boolean>>(
        audit.sealer,
        `SELECT bool_and(has_function_privilege(to_regprocedure(f), 'EXECUTE')) AS sealer_only,
                has_function_privilege('ekklesia_core_security_audit_append(jsonb)', 'EXECUTE') AS append
           FROM unnest($1::text[]) AS f`,
        [SEALER_ONLY],
      );
      expect(callable).toEqual({ sealer_only: true, append: true });
      // What it cannot: change or delete a link, a record, a checkpoint, or a digest; insert a
      // record directly; set the restore marker; or read anything outside the audit.
      for (const statement of [
        DIRECT_INSERT,
        "UPDATE ekklesia_core_security_audit SET action = action",
        "DELETE FROM ekklesia_core_security_audit",
        "UPDATE ekklesia_core_security_audit_link SET sealed_at = sealed_at",
        "DELETE FROM ekklesia_core_security_audit_link",
        "TRUNCATE ekklesia_core_security_audit_link",
        "UPDATE ekklesia_core_security_audit_sealer SET restore_detected_at = NULL",
        "DELETE FROM ekklesia_core_security_audit_checkpoint",
        "UPDATE ekklesia_core_security_audit_checkpointer SET generation = generation + 1",
        "UPDATE ekklesia_core_security_audit_function SET name = name",
        "SELECT 1 FROM ekklesia_core_user LIMIT 1",
        "SELECT 1 FROM ekklesia_core_session LIMIT 1",
        "SELECT 1 FROM ekklesia_core_account LIMIT 1",
        "SELECT 1 FROM ekklesia_core_grant LIMIT 1",
        "SELECT 1 FROM ekklesia_core_platform_owner LIMIT 1",
        "SELECT 1 FROM ekklesia_core_module_configuration LIMIT 1",
        "SELECT 1 FROM ekklesia_core_event LIMIT 1",
        "SELECT 1 FROM ekklesia_core_device LIMIT 1",
        "SELECT ekklesia_core_event_claim(1)",
        "CREATE TABLE public.ekklesia_core_shadow (id int)",
        "CREATE TEMP TABLE shadow (id int)",
        "CREATE SCHEMA shadow",
      ]) {
        expect(await errorCode(audit.sealer, statement), statement).toBe("42501");
      }
    });
  });

  it("is reported by Doctor's audit.privileges as a pass for the runtime role, and never for the owner", async () => {
    await withInstallation("doctor", async (audit) => {
      const runtimePool = createValidatedPostgresPool(audit.database.runtimeUrl);
      const ownerPool = createValidatedPostgresPool(ownerUrlFor(audit.database.runtimeUrl));
      try {
        const asRuntime = securityAuditChecks(await readSecurityAuditDiagnosis(runtimePool.pool));
        expect(asRuntime.find((check) => check.id === "audit.privileges")).toMatchObject({
          status: "pass",
          summary: "The API's database role can modify no audit table",
        });
        // No worker runs here: nobody holds the claims, and Doctor says so.
        expect(asRuntime.find((check) => check.id === "audit.worker")).toMatchObject({
          status: "warning",
          summary: "The audit worker is not running",
        });
        const asOwner = securityAuditChecks(await readSecurityAuditDiagnosis(ownerPool.pool));
        expect(asOwner.find((check) => check.id === "audit.privileges")).toMatchObject({
          status: "failure",
          summary: "This process connects as the audit's owner on a converted installation",
        });
        const diagnosis = await readSecurityAuditDiagnosis(runtimePool.pool);
        expect(diagnosis.privileges).toEqual({
          ownsAudit: false,
          converted: true,
          insertRecords: false,
          changeRecords: false,
          updateRestoreMarker: false,
          insertLinks: false,
          updateSealerProgress: false,
          changeCheckpoints: false,
          callSealerFunctions: false,
        });
        // A grant the interim held, restored by hand, is caught at once.
        await audit.owner.query(
          `GRANT EXECUTE ON FUNCTION ekklesia_core_security_audit_rebaseline(bigint) TO "${audit.database.roles.runtime}"`,
        );
        const widened = securityAuditChecks(await readSecurityAuditDiagnosis(runtimePool.pool));
        expect(widened.find((check) => check.id === "audit.privileges")).toMatchObject({
          status: "failure",
          summary: "The API's database role can write the audit",
        });
      } finally {
        await runtimePool.close();
        await ownerPool.close();
      }
    });
  });

  it("names a claim the runtime role holds as a failure in audit.worker, and the sealer's as a pass", async () => {
    await withInstallation("claims", async (audit) => {
      const runtimePool = createValidatedPostgresPool(audit.database.runtimeUrl);
      try {
        const worker = async () =>
          securityAuditChecks(await readSecurityAuditDiagnosis(runtimePool.pool)).find(
            (check) => check.id === "audit.worker",
          );
        // The runtime role can take the sealer's advisory lock (no privilege guards a lock), which
        // stalls sealing while it holds it. It cannot seal with it; Doctor names it.
        await audit.runtime.query("SELECT pg_advisory_lock(1500000012, 1)");
        expect(await worker()).toMatchObject({
          status: "failure",
          summary: "An audit claim is held by an unexpected role",
        });
        await audit.runtime.query("SELECT pg_advisory_unlock(1500000012, 1)");
        await audit.sealer.query(
          "SELECT pg_advisory_lock(1500000012, 1), pg_advisory_lock(1500000013, 1)",
        );
        const held = await worker();
        expect(held).toMatchObject({ status: "pass" });
        expect(held?.details.join(" ")).toContain(
          `The sealer's claim is held by ${audit.database.roles.sealer}.`,
        );
        await audit.sealer.query("SELECT pg_advisory_unlock_all()");
      } finally {
        await runtimePool.close();
      }
    });
  });

  it("reads only this database's claims: another installation's worker on the cluster is not this one's", async () => {
    await withInstallation("mine", async (mine) => {
      await withInstallation("theirs", async (theirs) => {
        const runtimePool = createValidatedPostgresPool(mine.database.runtimeUrl);
        try {
          // The other installation's worker holds both its claims, in its own database.
          await theirs.sealer.query(
            "SELECT pg_advisory_lock(1500000012, 1), pg_advisory_lock(1500000013, 1)",
          );
          const diagnosis = await readSecurityAuditDiagnosis(runtimePool.pool);
          expect(diagnosis.workers).toMatchObject({ sealer: null, checkpointer: null });
          expect(
            securityAuditChecks(diagnosis).find((check) => check.id === "audit.worker"),
          ).toMatchObject({ status: "warning", summary: "The audit worker is not running" });
          // Both installations' workers can hold their claims at once; each Doctor sees its own.
          await mine.sealer.query(
            "SELECT pg_advisory_lock(1500000012, 1), pg_advisory_lock(1500000013, 1)",
          );
          const both = await readSecurityAuditDiagnosis(runtimePool.pool);
          expect(both.workers).toMatchObject({
            sealer: { role: mine.database.roles.sealer },
            checkpointer: { role: mine.database.roles.sealer },
          });
          await mine.sealer.query("SELECT pg_advisory_unlock_all()");
          await theirs.sealer.query("SELECT pg_advisory_unlock_all()");
        } finally {
          await runtimePool.close();
        }
      });
    });
  });

  it("fails database.roles when another role is a member of the sealer role", async () => {
    await withInstallation("members", async (audit) => {
      const stranger = `${audit.database.name}_stranger`;
      const admin = await connect(audit.database.adminUrl);
      try {
        await admin.query(`CREATE ROLE "${stranger}" LOGIN INHERIT`);
        await admin.query(`GRANT "${audit.database.roles.sealer}" TO "${stranger}"`);
        // Through the membership alone, it reaches what the sealer may do.
        const [reach] = await rows<{ rebaseline: boolean }>(
          admin,
          "SELECT has_function_privilege($1, 'ekklesia_core_security_audit_rebaseline(bigint)', 'EXECUTE') AS rebaseline",
          [stranger],
        );
        expect(reach?.rebaseline).toBe(true);
        const roles = databaseRoleChecks(
          await readDatabaseRoleDiagnosis(audit.database.runtimeUrl, {
            connectionTimeoutMs: 10_000,
            operationTimeoutMs: 30_000,
          }),
          { migrationCredentialInEnvironment: false, modulePrefixes: [] },
        ).find((check) => check.id === "database.roles");
        expect(roles?.status).toBe("failure");
        expect(roles?.details.join(" ")).toContain(`${stranger} is a member of the sealer role`);
      } finally {
        await admin.query(`DROP ROLE IF EXISTS "${stranger}"`).catch(() => undefined);
        await admin.end();
      }
    });
  });

  it("names a column grant of the restore marker as drift, and reconciliation revokes it", async () => {
    await withInstallation("coldrift", async (audit) => {
      for (const role of [audit.database.roles.runtime, audit.database.roles.sealer]) {
        await audit.owner.query(
          `GRANT UPDATE (restore_detected_at) ON ekklesia_core_security_audit_sealer TO "${role}"`,
        );
      }
      const roleChecks = async () =>
        databaseRoleChecks(
          await readDatabaseRoleDiagnosis(audit.database.runtimeUrl, {
            connectionTimeoutMs: 10_000,
            operationTimeoutMs: 30_000,
          }),
          { migrationCredentialInEnvironment: false, modulePrefixes: [] },
        ).find((check) => check.id === "database.privileges");
      const drifted = await roleChecks();
      expect(drifted?.status).toBe("failure");
      for (const role of [audit.database.roles.runtime, audit.database.roles.sealer]) {
        expect(drifted?.details.join("\n")).toContain(
          `UPDATE on column public.ekklesia_core_security_audit_sealer.restore_detected_at for ${role}`,
        );
      }
      await migrate(audit.database);
      expect((await roleChecks())?.status).toBe("pass");
      for (const client of [audit.runtime, audit.sealer]) {
        expect(
          await errorCode(
            client,
            "UPDATE ekklesia_core_security_audit_sealer SET restore_detected_at = NULL",
          ),
        ).toBe("42501");
      }
    });
  });
});

/** Proves the sealer URL is a restricted role: no superuser or attribute, owning and member of
 * nothing, and logged in as itself. */
async function assertRestrictedSealer(url: string): Promise<void> {
  const client = await connect(url);
  try {
    const [row] = await rows<Record<string, unknown>>(
      client,
      `SELECT r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls AS elevated,
              (SELECT count(*)::int FROM pg_class WHERE relowner = r.oid)
            + (SELECT count(*)::int FROM pg_proc WHERE proowner = r.oid)
            + (SELECT count(*)::int FROM pg_namespace WHERE nspowner = r.oid) AS owned,
              (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS memberships,
              session_user = current_user AS itself,
              has_database_privilege(current_database(), 'CREATE') AS create_schema,
              has_database_privilege(current_database(), 'TEMPORARY') AS temporary
         FROM pg_roles r WHERE r.rolname = current_user`,
    );
    expect(row).toEqual({
      elevated: false,
      owned: 0,
      memberships: 0,
      itself: true,
      create_schema: false,
      temporary: false,
    });
  } finally {
    await client.end();
  }
}

const SEALER_ONLY = [
  "ekklesia_core_security_audit_rebaseline(bigint)",
  "ekklesia_core_security_audit_checkpointer_claim()",
  "ekklesia_core_security_audit_record_checkpoint(bigint, bigint, bytea, timestamp with time zone, text, bytea)",
];

/** A link with a wrong hash for the first unlinked record, as sequence `seq`. */
function linkInsert(seq: number): string {
  return `INSERT INTO ekklesia_core_security_audit_link
    (seq, record_id, retention_class, occurred_at, record_hash, prev_link_hash, link_hash, sealed_at)
    SELECT ${seq}, a.id, a.retention_class, a.occurred_at, '\\x${"00".repeat(32)}', '\\x${"00".repeat(32)}', '\\x${"00".repeat(32)}', now()
      FROM ekklesia_core_security_audit a
     WHERE NOT EXISTS (SELECT 1 FROM ekklesia_core_security_audit_link l WHERE l.record_id = a.id)
     ORDER BY a.position LIMIT 1`;
}
