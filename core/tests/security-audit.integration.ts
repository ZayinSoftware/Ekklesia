import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createUserActor,
  parseAuthorizationScope,
  parseEkklesiaUserId,
  parsePermissionId,
  SYSTEM_ACTOR,
} from "@ekklesia/contracts";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  appendSecurityAuditRecord,
  appendSecurityAuditRecordWith,
  CORE_SECURITY_AUDIT_ACTIONS,
  readSecurityAuditDiagnosis,
  type SecurityAuditVerification,
  startSecurityAuditSealer,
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
  bootstrapPlatformOwner,
  createAuthorizationDrizzleDatabase,
  createAuthorizationStore,
  normalizedSet,
  reconcilePermissionRecords,
} from "../src/authorization/index.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { claimSnapshotReader, type SnapshotReaderClaim } from "../src/events/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  adminDatabaseUrl,
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  provisionDatabaseRoles,
  sealerUrlFor,
} from "./support/restricted-database.js";

/**
 * The security audit against real PostgreSQL (ADR 0080 slice 1; Stage 2 implementation plan,
 * task 8). Every concurrency case steps its transactions on separate connections, so an order is
 * forced rather than hoped for, and nothing waits on a timer to make a race happen. Every corruption
 * case first shows the verifier names it at the right sequence number.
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

async function errorOf(work: () => Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await work();
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new HarnessError("Expected the operation to fail.");
}

async function createDatabase(
  label: string,
): Promise<{ name: string; url: string; sealerUrl: string }> {
  databaseCounter += 1;
  const name = `ekk_audit_${process.pid}_${databaseCounter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const database = await createRestrictedDatabase(name);
  // `url` is the runtime role (ADR 0084): the store and the writer under test run as it. The sealer
  // runs as the audit worker's sealer role (P4), `sealerUrl`.
  return { name, url: database.runtimeUrl, sealerUrl: database.sealerUrl };
}

/** Drops a test's database as soon as it is done with it, so cleanup never piles up at the end. */
async function dropDatabase(name: string): Promise<void> {
  await dropRestrictedDatabase(name);
  trackedDatabases.delete(name);
}

async function applyCoreMigrations(url: string, upTo = Number.MAX_SAFE_INTEGER): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-audit-no-modules-"));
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
      aggregate: { ...aggregate, migrations: aggregate.migrations.slice(0, upTo) },
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

afterAll(async () => {
  for (const name of [...trackedDatabases]) {
    await dropDatabase(name).catch(() => undefined);
  }
}, 120_000);

/**
 * A migrated database with a pool, an administrative client, and the reader's definitions.
 *
 * `url` and `pool` are the runtime role, which the API's side under test uses; `sealerUrl` and
 * `sealerPool` are the audit worker's sealer role (ADR 0084 P4), which sealing uses. `admin` is the owner
 * role: the strongest identity an installation's own services ever hold, and the one that can
 * disable a trigger or rewrite a row, so the tampering these tests simulate runs as it (ADR 0084).
 */
interface Installation {
  readonly url: string;
  readonly pool: Pool;
  readonly sealerUrl: string;
  readonly sealerPool: Pool;
  readonly admin: Client;
  readonly store: SecurityAuditStoreDefinitions;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  const database = await createDatabase(label);
  await applyCoreMigrations(database.url);
  await assertRestrictedRuntime(database.url);
  const { pool, close } = createValidatedPostgresPool(database.url);
  const sealer = createValidatedPostgresPool(database.sealerUrl);
  const admin = await connect(ownerUrlFor(database.url));
  const store = await resolveSecurityAuditStore(pool);
  if (store === undefined) {
    throw new HarnessError("The audit store was not created.");
  }
  return {
    url: database.url,
    pool,
    sealerUrl: database.sealerUrl,
    sealerPool: sealer.pool,
    admin,
    store,
    close: async () => {
      await admin.end().catch(() => undefined);
      await sealer.close();
      await close();
      await dropDatabase(database.name).catch(() => undefined);
    },
  };
}

async function claim(audit: Installation): Promise<SnapshotReaderClaim | undefined> {
  return claimSnapshotReader({
    connect: async () => {
      const client = createValidatedPostgresClient(audit.sealerUrl);
      await client.connect();
      return client;
    },
    cursor: audit.store.cursor,
    identity: SECURITY_AUDIT_SEALER_IDENTITY,
    key: SECURITY_AUDIT_SEALER_LOCK_KEY,
    kind: "audit-sealer",
  });
}

async function held(audit: Installation): Promise<SnapshotReaderClaim> {
  const claimed = await claim(audit);
  if (claimed === undefined) {
    throw new HarnessError("The sealer could not be claimed.");
  }
  return claimed;
}

/** Seals until a pass seals nothing. */
async function sealAll(audit: Installation, sealer: SnapshotReaderClaim): Promise<number> {
  let total = 0;
  for (;;) {
    const pass = await sealSecurityAudit({
      pool: audit.sealerPool,
      claim: sealer,
      store: audit.store,
    });
    if (pass.status !== "sealed" && pass.status !== "idle") {
      throw new HarnessError(`Sealing stopped: ${pass.status}`);
    }
    total += pass.sealed;
    if (pass.status === "idle") {
      return total;
    }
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

async function append(client: Client | Pool, index: number): Promise<string> {
  return appendSecurityAuditRecordWith(client, grantRecord(index));
}

async function appendCommitted(audit: Installation, count: number, from = 1): Promise<void> {
  for (let index = from; index < from + count; index += 1) {
    await append(audit.pool, index);
  }
}

async function linkedActors(audit: Installation): Promise<string[]> {
  return (
    await rows<{ actor_id: string }>(
      audit.admin,
      `SELECT a.actor_id FROM ekklesia_core_security_audit_link l
         JOIN ekklesia_core_security_audit a ON a.id = l.record_id ORDER BY l.seq`,
    )
  ).map((row) => row.actor_id);
}

async function linkCount(audit: Installation): Promise<number> {
  return Number(
    (
      await rows<{ n: string }>(
        audit.admin,
        "SELECT count(*)::text AS n FROM ekklesia_core_security_audit_link",
      )
    )[0]?.n,
  );
}

/**
 * A fixture Account, inserted the way a Core service will write one: attributed, with the change
 * listed as described (ADR 0080 §5), so the capture trigger stays silent about this insert and these
 * tests see only the records they are about. Test-only: no service record is written for it.
 * Unattributed inserts, and their `account.created` records, are
 * `security-audit-capture.integration.ts`'s.
 */
async function seedUser(client: Client, id: string): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query(
      `SELECT set_config('ekklesia.audit_attributed', 'on', true),
              set_config('ekklesia.audit_described', $1, true)`,
      [JSON.stringify([{ action: "account.created", subject: id }])],
    );
    await client.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, 'Audit Test User', $2, false, now(), now())`,
      [id, `${id}@example.test`],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Runs `work` with one audit trigger disabled, then sets it back to ENABLE ALWAYS. */
async function withoutTrigger(
  audit: Installation,
  table: string,
  trigger: string,
  work: () => Promise<void>,
): Promise<void> {
  await audit.admin.query(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
  try {
    await work();
  } finally {
    await audit.admin.query(`ALTER TABLE "${table}" ENABLE ALWAYS TRIGGER "${trigger}"`);
  }
}

const noFindings = {
  altered: 0,
  missing: 0,
  "removed-or-reordered": 0,
  rewritten: 0,
  truncated: 0,
};

function expectClean(result: SecurityAuditVerification, head: string): void {
  expect(result.counts).toEqual(noFindings);
  expect(result.head).toBe(head);
  expect(result.integrity.ok).toBe(true);
  // Never "verified": nothing outside the database vouches for completeness yet (ADR 0080 §6).
  expect(result.assurance.state).toBe("completeness-cannot-be-established");
}

describe("every grant change produces exactly one record, sealed once", () => {
  it("records grant creation and revocation, owner grants, and the bootstrap, and the chain recomputes", async () => {
    const audit = await installation("grants");
    const { close, db } = createAuthorizationDrizzleDatabase(audit.url);
    try {
      for (const id of ["audit_owner", "audit_subject", "audit_admin"]) {
        await seedUser(audit.admin, id);
      }
      await bootstrapPlatformOwner(db, { userId: parseEkklesiaUserId("audit_owner") });
      // A grant at a scope needs a permission whose approved declaration accepts its type (ADR 0095
      // §6). Recording the permission writes its own record, which this test leaves aside.
      await reconcilePermissionRecords(db, {
        actor: { kind: "system" },
        audit: { correlationId: "startup-1" },
        observed: [
          {
            declaration: {
              baseline: "restricted",
              description: "Read calendar events.",
              implies: [],
              moduleVersion: "1.0.0",
              scopes: normalizedSet(["calendar.event"]),
            },
            moduleId: "calendar",
            permissionId: parsePermissionId("calendar.events.read"),
          },
        ],
      });
      const store = createAuthorizationStore(db);
      const actor = createUserActor("audit_admin");
      const grant = await store.createGrant({
        actor,
        permission: parsePermissionId("calendar.events.read"),
        scope: parseAuthorizationScope("calendar.event:1"),
        sourceKind: "explicit",
        userId: parseEkklesiaUserId("audit_subject"),
      });
      await store.revokeGrant({ actor, grantId: grant.id });
      await store.grantPlatformOwner(parseEkklesiaUserId("audit_admin"), SYSTEM_ACTOR);
      await store.revokePlatformOwner(parseEkklesiaUserId("audit_admin"), SYSTEM_ACTOR);

      const records = await rows<Record<string, unknown>>(
        audit.admin,
        `SELECT action, actor_kind, actor_id, authority, target_kind, target_id, subject_account_id,
                permission_id, scope, imported, category, retention_class
           FROM ekklesia_core_security_audit WHERE action NOT LIKE 'permission.%' ORDER BY position`,
      );
      expect(records).toEqual([
        {
          action: "platform_owner.grant",
          actor_kind: "operator",
          actor_id: null,
          authority: "operator",
          target_kind: "account",
          target_id: "audit_owner",
          subject_account_id: "audit_owner",
          permission_id: null,
          scope: null,
          imported: false,
          category: "authorization",
          retention_class: "administrative",
        },
        {
          action: "grant.create",
          actor_kind: "account",
          actor_id: "audit_admin",
          authority: null,
          target_kind: "grant",
          target_id: grant.id,
          subject_account_id: "audit_subject",
          permission_id: "calendar.events.read",
          scope: "calendar.event:1",
          imported: false,
          category: "authorization",
          retention_class: "administrative",
        },
        {
          action: "grant.revoke",
          actor_kind: "account",
          actor_id: "audit_admin",
          authority: null,
          target_kind: "grant",
          target_id: grant.id,
          subject_account_id: "audit_subject",
          permission_id: "calendar.events.read",
          scope: "calendar.event:1",
          imported: false,
          category: "authorization",
          retention_class: "administrative",
        },
        {
          action: "platform_owner.grant",
          actor_kind: "system",
          actor_id: null,
          authority: null,
          target_kind: "account",
          target_id: "audit_admin",
          subject_account_id: "audit_admin",
          permission_id: null,
          scope: null,
          imported: false,
          category: "authorization",
          retention_class: "administrative",
        },
        {
          action: "platform_owner.revoke",
          actor_kind: "system",
          actor_id: null,
          authority: null,
          target_kind: "account",
          target_id: "audit_admin",
          subject_account_id: "audit_admin",
          permission_id: null,
          scope: null,
          imported: false,
          category: "authorization",
          retention_class: "administrative",
        },
      ]);
      // The old table is no longer written.
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_authorization_audit")).toEqual(
        [],
      );

      // The five above and the permission's own record, each sealed once.
      const sealer = await held(audit);
      try {
        expect(await sealAll(audit, sealer)).toBe(6);
        expect(await sealAll(audit, sealer)).toBe(0);
      } finally {
        await sealer.release();
      }
      const once = await rows<{ n: string }>(
        audit.admin,
        `SELECT count(*)::text AS n FROM ekklesia_core_security_audit a
          WHERE (SELECT count(*) FROM ekklesia_core_security_audit_link l WHERE l.record_id = a.id) = 1`,
      );
      expect(once[0]?.n).toBe("6");
      expectClean(await verifySecurityAudit(audit.pool), "6");
    } finally {
      await close();
      await audit.close();
    }
  });

  it("stores no record outside its action's schema, and has nowhere to put a justification", async () => {
    const audit = await installation("schema");
    try {
      await appendCommitted(audit, 3);
      for (const record of await rows<{ action: string; metadata: Record<string, unknown> }>(
        audit.admin,
        "SELECT action, metadata FROM ekklesia_core_security_audit",
      )) {
        const definition =
          CORE_SECURITY_AUDIT_ACTIONS[record.action as keyof typeof CORE_SECURITY_AUDIT_ACTIONS];
        expect(definition, record.action).toBeDefined();
        for (const key of Object.keys(record.metadata)) {
          expect(Object.keys(definition.metadata)).toContain(key);
        }
      }
      expect(
        await rows(
          audit.admin,
          `SELECT column_name FROM information_schema.columns
            WHERE table_name LIKE 'ekklesia_core_security_audit%' AND column_name LIKE '%justification%'`,
        ),
      ).toEqual([]);
    } finally {
      await audit.close();
    }
  });
});

describe("transactions", () => {
  it("rolls a record back with its change, and a failed change leaves no record", async () => {
    const audit = await installation("rollback");
    const { close, db } = createAuthorizationDrizzleDatabase(audit.url);
    try {
      await audit.admin.query("BEGIN");
      await append(audit.admin, 1);
      await audit.admin.query("ROLLBACK");
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_security_audit")).toEqual([]);

      await seedUser(audit.admin, "rb_subject");
      const store = createAuthorizationStore(db);
      const input = {
        actor: createUserActor("rb_subject"),
        permission: parsePermissionId("calendar.events.read"),
        sourceKind: "explicit",
        userId: parseEkklesiaUserId("rb_subject"),
      } as const;
      await store.createGrant(input);
      expect((await errorOf(() => store.createGrant(input))).code).toBe(
        "AUTHORIZATION_GRANT_ALREADY_EXISTS",
      );
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_security_audit")).toHaveLength(1);
    } finally {
      await close();
      await audit.close();
    }
  });

  it("fails the grant when its record cannot be written, so no change is left unaudited", async () => {
    const audit = await installation("append_fails");
    const { close, db } = createAuthorizationDrizzleDatabase(audit.url);
    try {
      await seedUser(audit.admin, "af_subject");
      await audit.admin.query(
        `CREATE FUNCTION test_break_audit() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'audit store unavailable'; END; $$`,
      );
      await audit.admin.query(
        `CREATE TRIGGER test_break_audit BEFORE INSERT ON ekklesia_core_security_audit
           FOR EACH ROW EXECUTE FUNCTION test_break_audit()`,
      );
      const failure = await errorOf(() =>
        createAuthorizationStore(db).createGrant({
          actor: createUserActor("af_subject"),
          permission: parsePermissionId("calendar.events.read"),
          sourceKind: "explicit",
          userId: parseEkklesiaUserId("af_subject"),
        }),
      );
      expect(failure.code).toBe("AUTHORIZATION_GRANT_CREATE_FAILED");
      expect(failure.message).not.toContain("audit store unavailable");
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_grant")).toEqual([]);
    } finally {
      await close();
      await audit.close();
    }
  });

  it("never lets one append wait on another: appends take no shared lock", async () => {
    const audit = await installation("concurrent");
    const first = await connect(audit.url);
    const second = await connect(audit.url);
    try {
      await first.query("BEGIN");
      await append(first, 1);
      // Still open. A second writer must not wait for it: with a short lock timeout it would fail.
      await second.query("BEGIN");
      await second.query("SET LOCAL lock_timeout = '200ms'");
      await append(second, 2);
      await second.query("COMMIT");
      await first.query("COMMIT");

      // Twenty writers at once, each in its own transaction, all succeed.
      const writers = await Promise.all(Array.from({ length: 20 }, () => connect(audit.url)));
      try {
        await Promise.all(writers.map((client) => client.query("BEGIN")));
        await Promise.all(writers.map((client, index) => append(client, 100 + index)));
        await Promise.all(writers.map((client) => client.query("COMMIT")));
      } finally {
        await Promise.all(writers.map((client) => client.end()));
      }
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_security_audit")).toHaveLength(
        22,
      );
    } finally {
      await first.end();
      await second.end();
      await audit.close();
    }
  });

  it("makes a repeated producer step a no-op through its idempotency key", async () => {
    const audit = await installation("idempotent");
    try {
      const input = { ...grantRecord(1), idempotencyKey: "reconciler:attempt-1:step-2" };
      const first = await appendSecurityAuditRecordWith(audit.pool, input);
      const again = await appendSecurityAuditRecordWith(audit.pool, input);
      expect(again).toBe(first);
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_security_audit")).toHaveLength(1);
    } finally {
      await audit.close();
    }
  });

  it("reports an unreachable database as one fixed error, naming nothing", async () => {
    const { pool, close } = createValidatedPostgresPool(
      "postgresql://audit:secret-pass@127.0.0.1:1/none",
      {
        connectionTimeoutMs: 2_000,
      },
    );
    try {
      const failure = await errorOf(() => appendSecurityAuditRecordWith(pool, grantRecord(1)));
      expect(failure.code).toBe("SECURITY_AUDIT_APPEND_FAILED");
      expect(`${failure.message} ${failure.stack}`).not.toMatch(
        /secret-pass|127\.0\.0\.1|ECONNREFUSED/u,
      );

      const lines: string[] = [];
      const sealer = startSecurityAuditSealer({
        connect: async () => {
          throw new Error("unreachable");
        },
        intervalMs: 3_600_000,
        log: (line) => lines.push(line),
        pool,
      });
      await expect(sealer.passNow()).rejects.toBeDefined();
      await sealer.stop();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^Security audit sealing failed and will retry \([A-Z_]+\)\.$/u);
    } finally {
      await close();
    }
  });
});

describe("append-only", () => {
  it("refuses updating, deleting, or truncating a record, a link, a digest, or the installation identifier, even as a replica", async () => {
    const audit = await installation("append_only");
    try {
      await appendCommitted(audit, 2);
      const sealer = await held(audit);
      await sealAll(audit, sealer);
      await sealer.release();
      const statements = [
        "UPDATE ekklesia_core_security_audit SET actor_id = 'forged'",
        "DELETE FROM ekklesia_core_security_audit",
        "TRUNCATE ekklesia_core_security_audit",
        "UPDATE ekklesia_core_security_audit_link SET seq = seq + 100",
        "DELETE FROM ekklesia_core_security_audit_link",
        "TRUNCATE ekklesia_core_security_audit_link",
        "UPDATE ekklesia_core_security_audit_function SET definition_sha256 = repeat('0', 64)",
        "DELETE FROM ekklesia_core_security_audit_function",
        "INSERT INTO ekklesia_core_security_audit_function (name, definition_sha256) VALUES ('x()', repeat('0', 64))",
        "UPDATE ekklesia_core_installation SET installation_id = gen_random_uuid()",
        "DELETE FROM ekklesia_core_installation",
        "INSERT INTO ekklesia_core_authorization_audit (action, actor_type, subject_user_id) VALUES ('grant.create', 'system', 'u')",
        "TRUNCATE ekklesia_core_authorization_audit",
      ];
      // As the owner role, which holds every privilege on these tables, the refusal triggers are
      // what refuses. A replica session needs a superuser (session_replication_role), so that half
      // runs as the bootstrap superuser: ENABLE ALWAYS triggers still fire for it.
      const superuser = await connect(adminUrlFor(audit.url));
      try {
        for (const replica of [false, true]) {
          const client = replica ? superuser : audit.admin;
          for (const statement of statements) {
            await client.query("BEGIN");
            if (replica) {
              // A session that turns ordinary triggers off: ENABLE ALWAYS triggers still fire.
              await client.query("SET LOCAL session_replication_role = replica");
            }
            const failure = await errorOf(() => client.query(statement));
            await client.query("ROLLBACK");
            expect(failure.message, `${statement} (replica: ${replica})`).toMatch(
              /^ekklesia security audit: (UPDATE|DELETE|TRUNCATE|INSERT) on ekklesia_core_\w+ is refused$/u,
            );
          }
        }
      } finally {
        await superuser.end();
      }
      expect(await linkCount(audit)).toBe(2);
    } finally {
      await audit.close();
    }
  });

  it("refuses a record inserted around the append function, and envelope fields it does not define", async () => {
    const audit = await installation("append_path");
    try {
      const direct = await errorOf(() =>
        audit.admin.query(
          `INSERT INTO ekklesia_core_security_audit (id, xid, envelope_version, source, category, action,
             action_version, outcome, actor_kind, metadata, retention_class, occurred_at)
           VALUES (gen_random_uuid(), pg_current_xact_id(), 1, 'core', 'authorization', 'grant.create',
             1, 'succeeded', 'system', '{}', 'administrative', now())`,
        ),
      );
      expect(direct.message).toBe(
        "ekklesia security audit: records are appended only through the append function",
      );
      const base = {
        source: "core",
        category: "authorization",
        action: "grant.create",
        actionVersion: 1,
        outcome: "succeeded",
        actor: { kind: "system" },
        retentionClass: "administrative",
      };
      for (const [label, envelope] of [
        ["a justification", { ...base, justification: "case details" }],
        ["an assigned id", { ...base, id: "6d1f2c4e-1b2a-4c3d-8e9f-0a1b2c3d4e5f" }],
        ["a chosen time", { ...base, occurredAt: "2020-01-01T00:00:00Z" }],
        ["nested metadata", { ...base, metadata: { nested: { a: 1 } } }],
        [
          "seventeen metadata keys",
          {
            ...base,
            metadata: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i])),
          },
        ],
        ["a long metadata string", { ...base, metadata: { value: "x".repeat(201) } }],
        ["an extra actor field", { ...base, actor: { kind: "system", token: "t" } }],
        ["a numeric scope", { ...base, scope: 7 }],
        ["a full client address", { ...base, clientNetwork: "192.0.2.15/32" }],
        [
          "a module record outside its module",
          {
            ...base,
            source: "module",
            moduleId: "signage",
            category: "module",
            action: "calendar.event",
          },
        ],
        [
          "a module record in a Core category",
          { ...base, source: "module", moduleId: "signage", action: "signage.event" },
        ],
        ["a Core record naming a module", { ...base, moduleId: "signage" }],
      ] as const) {
        const failure = await errorOf(() =>
          audit.admin.query("SELECT ekklesia_core_security_audit_append($1::jsonb)", [
            JSON.stringify(envelope),
          ]),
        );
        expect(failure.message, label).toMatch(
          /^(ekklesia security audit: |new row for relation|invalid input syntax)/u,
        );
      }
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_security_audit")).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("accepts a forged Core record written with the shared role directly: the stated trust limit (ADR 0080 §11)", async () => {
    // Any code holding the database role, including a module's own SQL through the Database ABI,
    // can call the append function with source `core`. Nothing in one shared role can tell it apart,
    // and it is sealed as genuine. A separate runtime role (Stage 2.5) removes modification, never
    // insertion. If this test ever fails, a real control was added: update ADR 0080's limits.
    const audit = await installation("forged");
    try {
      await audit.admin.query("SELECT ekklesia_core_security_audit_append($1::jsonb)", [
        JSON.stringify({
          source: "core",
          category: "authorization",
          action: "grant.create",
          actionVersion: 1,
          outcome: "succeeded",
          actor: { kind: "account", id: "someone-else" },
          retentionClass: "administrative",
        }),
      ]);
      const sealer = await held(audit);
      expect(await sealAll(audit, sealer)).toBe(1);
      await sealer.release();
      expectClean(await verifySecurityAudit(audit.pool), "1");
    } finally {
      await audit.close();
    }
  });
});

describe("sealing", () => {
  it("seals a record committed late by a transaction that began first, exactly once", async () => {
    const audit = await installation("out_of_order");
    const early = await connect(audit.url);
    try {
      await early.query("BEGIN");
      await append(early, 1); // the lower position, still open
      await append(audit.pool, 2); // committed first
      const sealer = await held(audit);
      try {
        expect(await sealAll(audit, sealer)).toBe(1);
        expect(await linkedActors(audit)).toEqual(["user-actor-2"]);
        await early.query("COMMIT");
        expect(await sealAll(audit, sealer)).toBe(1);
        expect(await sealAll(audit, sealer)).toBe(0);
      } finally {
        await sealer.release();
      }
      // The chain's order is commit order across windows, not position.
      expect(await linkedActors(audit)).toEqual(["user-actor-2", "user-actor-1"]);
      expectClean(await verifySecurityAudit(audit.pool), "2");
    } finally {
      await early.end();
      await audit.close();
    }
  });

  it("keeps a window's membership when a transaction open at its start commits mid-window", async () => {
    const audit = await installation("mid_window");
    const late = await connect(audit.url);
    try {
      await appendCommitted(audit, 2, 1);
      await late.query("BEGIN");
      await append(late, 3);
      const sealer = await held(audit);
      try {
        // One record per batch, one batch per pass: the window stays open across passes.
        const step = () =>
          sealSecurityAudit({
            pool: audit.sealerPool,
            claim: sealer,
            store: audit.store,
            batchSize: 1,
            maxBatches: 1,
          });
        expect(await step()).toEqual({ status: "sealed", sealed: 1 });
        await late.query("COMMIT"); // committed while the window is open: it belongs to the next one
        expect(await step()).toEqual({ status: "sealed", sealed: 1 });
        expect(await linkedActors(audit)).toEqual(["user-actor-1", "user-actor-2"]);
        expect(await step()).toEqual({ status: "sealed", sealed: 1 });
        expect(await step()).toEqual({ status: "idle", sealed: 0 });
      } finally {
        await sealer.release();
      }
      expect(await linkedActors(audit)).toEqual(["user-actor-1", "user-actor-2", "user-actor-3"]);
      expectClean(await verifySecurityAudit(audit.pool), "3");
    } finally {
      await late.end();
      await audit.close();
    }
  });

  it("seals in bounded batches, a bounded number per pass", async () => {
    const audit = await installation("batches");
    try {
      await appendCommitted(audit, 25);
      const sealer = await held(audit);
      try {
        const pass = () =>
          sealSecurityAudit({
            pool: audit.sealerPool,
            claim: sealer,
            store: audit.store,
            batchSize: 10,
            maxBatches: 1,
          });
        expect(await pass()).toEqual({ status: "sealed", sealed: 10 });
        expect(await linkCount(audit)).toBe(10);
        expect(await pass()).toEqual({ status: "sealed", sealed: 10 });
        expect(await pass()).toEqual({ status: "sealed", sealed: 5 });
        expect(await pass()).toEqual({ status: "idle", sealed: 0 });
      } finally {
        await sealer.release();
      }
      expectClean(await verifySecurityAudit(audit.pool), "25");
    } finally {
      await audit.close();
    }
  });

  it("lets exactly one process seal: a second sealer waits, and takes over when the first stops", async () => {
    const audit = await installation("two_sealers");
    const options = (log: string[]) => ({
      connect: async () => {
        const client = createValidatedPostgresClient(audit.sealerUrl);
        await client.connect();
        return client;
      },
      intervalMs: 3_600_000,
      log: (line: string) => log.push(line),
      pool: audit.sealerPool,
    });
    const firstLog: string[] = [];
    const secondLog: string[] = [];
    const first = startSecurityAuditSealer(options(firstLog));
    const second = startSecurityAuditSealer(options(secondLog));
    try {
      await appendCommitted(audit, 3);
      expect(await first.passNow()).toEqual({ status: "sealed", sealed: 3 });
      expect(await second.passNow()).toBe("not-held");
      await appendCommitted(audit, 2, 10);
      await first.stop();
      expect(await second.passNow()).toEqual({ status: "sealed", sealed: 2 });
      expect(secondLog).toEqual([
        "Security audit sealing is running in another process.",
        "Security audit sealing is running.",
      ]);
      expectClean(await verifySecurityAudit(audit.pool), "5");
    } finally {
      await first.stop();
      await second.stop();
      await audit.close();
    }
  });

  it("fences a sealer whose claim was superseded: it records nothing", async () => {
    const audit = await installation("fenced");
    try {
      await appendCommitted(audit, 2);
      const stale = await held(audit);
      try {
        // Another claim has since incremented the generation (as after a lost connection).
        await audit.admin.query(
          "UPDATE ekklesia_core_security_audit_sealer SET generation = generation + 1",
        );
        const failure = await errorOf(() =>
          sealSecurityAudit({ pool: audit.sealerPool, claim: stale, store: audit.store }),
        );
        expect(failure.code).toBe("SNAPSHOT_READER_FENCED");
        expect(await linkCount(audit)).toBe(0);
      } finally {
        await stale.release();
      }
      const current = await held(audit);
      try {
        expect(await sealAll(audit, current)).toBe(2);
      } finally {
        await current.release();
      }
      expectClean(await verifySecurityAudit(audit.pool), "2");
    } finally {
      await audit.close();
    }
  });

  it("rolls an interrupted batch back whole, and the next pass seals it exactly once", async () => {
    const audit = await installation("interrupted");
    try {
      await appendCommitted(audit, 4);
      // The third link's insert fails mid-batch. A constraint, not a trigger: an extra trigger on the
      // link table is itself a changed protection, which stops sealing before any batch (#189).
      await audit.admin.query(
        `ALTER TABLE ekklesia_core_security_audit_link
           ADD CONSTRAINT test_crash_sealing CHECK (seq <> 3)`,
      );
      const sealer = await held(audit);
      try {
        await expect(
          sealSecurityAudit({ pool: audit.sealerPool, claim: sealer, store: audit.store }),
        ).rejects.toBeDefined();
        expect(await linkCount(audit)).toBe(0);
        const cursor = await rows<{ target: string | null; key: unknown }>(
          audit.admin,
          "SELECT target_snapshot::text AS target, window_key AS key FROM ekklesia_core_security_audit_sealer",
        );
        // The window may have been opened by the failed batch's transaction; it rolled back with it.
        expect(cursor[0]?.key).toBeNull();
        await audit.admin.query(
          "ALTER TABLE ekklesia_core_security_audit_link DROP CONSTRAINT test_crash_sealing",
        );
        expect(await sealAll(audit, sealer)).toBe(4);
      } finally {
        await sealer.release();
      }
      expectClean(await verifySecurityAudit(audit.pool), "4");
    } finally {
      await audit.close();
    }
  });

  it("continues after the holder dies, from what it committed, with no duplicate", async () => {
    const audit = await installation("crash");
    try {
      await appendCommitted(audit, 3);
      const first = await held(audit);
      expect(await sealAll(audit, first)).toBe(3);
      // The holder's connection is killed, from outside, as a crash would: its session lock goes
      // with it. Ending another role's backend needs the superuser.
      const superuser = await connect(adminUrlFor(audit.url));
      try {
        await superuser.query(
          `SELECT pg_terminate_backend(pid) FROM pg_locks
            WHERE locktype = 'advisory' AND classid = 1500000012 AND objid = 1 AND granted`,
        );
      } finally {
        await superuser.end();
      }
      await appendCommitted(audit, 2, 10);
      let next: SnapshotReaderClaim | undefined;
      for (let attempt = 0; attempt < 50 && next === undefined; attempt += 1) {
        next = await claim(audit);
      }
      if (next === undefined) {
        throw new HarnessError("The lock was not released with the dead session.");
      }
      try {
        expect(await sealAll(audit, next)).toBe(2);
      } finally {
        await next.release();
        await first.release();
      }
      expectClean(await verifySecurityAudit(audit.pool), "5");
    } finally {
      await audit.close();
    }
  });
});

describe("a changed protection stops sealing", () => {
  it.each([
    [
      "disabled",
      "ALTER TABLE ekklesia_core_security_audit DISABLE TRIGGER ekklesia_core_security_audit_refuse_delete",
      "trigger-not-always",
    ],
    [
      "set to ENABLE (origin only)",
      "ALTER TABLE ekklesia_core_security_audit ENABLE TRIGGER ekklesia_core_security_audit_refuse_delete",
      "trigger-not-always",
    ],
    [
      "dropped",
      "DROP TRIGGER ekklesia_core_security_audit_refuse_delete ON ekklesia_core_security_audit",
      "trigger-missing",
    ],
    [
      "a replaced function",
      `CREATE OR REPLACE FUNCTION ekklesia_core_security_audit_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$`,
      "function-changed",
    ],
  ])("when an audit trigger is %s, and resumes when it is restored", async (_label, change, kind) => {
    const audit = await installation("integrity");
    try {
      const original = (
        await rows<{ definition: string }>(
          audit.admin,
          "SELECT pg_get_functiondef('ekklesia_core_security_audit_refuse()'::regprocedure) AS definition",
        )
      )[0]?.definition as string;
      await appendCommitted(audit, 2);
      await audit.admin.query(change);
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
        const stopped = await sealer.passNow();
        expect(stopped).toMatchObject({ status: "integrity-failed", problems: [{ kind }] });
        expect(lines[0]).toMatch(
          /^CRITICAL: security audit sealing stopped: an audit protection changed/u,
        );
        expect(await linkCount(audit)).toBe(0);
        const diagnosis = await readSecurityAuditDiagnosis(audit.pool);
        expect(diagnosis.integrity?.ok).toBe(false);
        expect(diagnosis.unsealed.count).toBe(2);

        // Restored exactly as the migration made it.
        await audit.admin.query(original);
        await audit.admin.query(
          `DROP TRIGGER IF EXISTS ekklesia_core_security_audit_refuse_delete ON ekklesia_core_security_audit;
           CREATE TRIGGER ekklesia_core_security_audit_refuse_delete BEFORE DELETE ON ekklesia_core_security_audit
             FOR EACH ROW EXECUTE FUNCTION ekklesia_core_security_audit_refuse();
           ALTER TABLE ekklesia_core_security_audit ENABLE ALWAYS TRIGGER ekklesia_core_security_audit_refuse_delete;`,
        );
        expect(await sealer.passNow()).toEqual({ status: "sealed", sealed: 2 });
      } finally {
        await sealer.stop();
      }
    } finally {
      await audit.close();
    }
  });
});

describe("verification catches what was changed, at the right sequence numbers", () => {
  async function sealedChain(label: string, count: number): Promise<Installation> {
    const audit = await installation(label);
    await appendCommitted(audit, count);
    const sealer = await held(audit);
    try {
      await sealAll(audit, sealer);
    } finally {
      await sealer.release();
    }
    expectClean(await verifySecurityAudit(audit.pool), String(count));
    return audit;
  }

  async function recordAt(audit: Installation, seq: number): Promise<string> {
    return (
      await rows<{ id: string }>(
        audit.admin,
        "SELECT record_id::text AS id FROM ekklesia_core_security_audit_link WHERE seq = $1",
        [seq],
      )
    )[0]?.id as string;
  }

  it("reports an altered record", async () => {
    const audit = await sealedChain("altered", 5);
    try {
      await withoutTrigger(
        audit,
        "ekklesia_core_security_audit",
        "ekklesia_core_security_audit_refuse_update",
        async () => {
          await audit.admin.query(
            "UPDATE ekklesia_core_security_audit SET actor_id = 'forged' WHERE id = $1",
            [await recordAt(audit, 2)],
          );
        },
      );
      const result = await verifySecurityAudit(audit.pool);
      expect(result.findings).toEqual([
        { kind: "altered", fromSeq: "2", throughSeq: "2", evidence: "chain" },
      ]);
      expect(result.assurance.state).toBe("problem-found");
    } finally {
      await audit.close();
    }
  });

  it("reports a deleted record as missing", async () => {
    const audit = await sealedChain("missing", 5);
    try {
      await withoutTrigger(
        audit,
        "ekklesia_core_security_audit",
        "ekklesia_core_security_audit_refuse_delete",
        async () => {
          await audit.admin.query("DELETE FROM ekklesia_core_security_audit WHERE id = $1", [
            await recordAt(audit, 3),
          ]);
        },
      );
      expect((await verifySecurityAudit(audit.pool)).findings).toEqual([
        { kind: "missing", fromSeq: "3", throughSeq: "3", evidence: "chain" },
      ]);
    } finally {
      await audit.close();
    }
  });

  it("reports a removed link where the chain breaks", async () => {
    const audit = await sealedChain("removed", 5);
    try {
      await withoutTrigger(
        audit,
        "ekklesia_core_security_audit_link",
        "ekklesia_core_security_audit_link_refuse_change",
        async () => {
          await audit.admin.query("DELETE FROM ekklesia_core_security_audit_link WHERE seq = 4");
        },
      );
      const result = await verifySecurityAudit(audit.pool);
      expect(result.findings).toEqual([
        { kind: "removed-or-reordered", fromSeq: "5", throughSeq: "5", evidence: "chain" },
      ]);
      // Its record is no longer linked, and is reported, never silently resealed.
      expect(result.unsealed.count).toBe(1);
    } finally {
      await audit.close();
    }
  });

  it("reports reordered links at each position that no longer follows", async () => {
    const audit = await sealedChain("reordered", 5);
    try {
      await withoutTrigger(
        audit,
        "ekklesia_core_security_audit_link",
        "ekklesia_core_security_audit_link_refuse_change",
        async () => {
          await audit.admin.query(
            "UPDATE ekklesia_core_security_audit_link SET seq = 100 WHERE seq = 2",
          );
          await audit.admin.query(
            "UPDATE ekklesia_core_security_audit_link SET seq = 2 WHERE seq = 3",
          );
          await audit.admin.query(
            "UPDATE ekklesia_core_security_audit_link SET seq = 3 WHERE seq = 100",
          );
        },
      );
      const kinds = (await verifySecurityAudit(audit.pool)).findings.map(
        (finding) => `${finding.kind}@${finding.fromSeq}-${finding.throughSeq}`,
      );
      // Consecutive breaks are one range (task 12's report), each link still counted.
      expect(kinds).toEqual(["removed-or-reordered@2-4"]);
    } finally {
      await audit.close();
    }
  });

  it("cannot see a consistent rewrite or a truncated tail without an anchor, and never says verified", async () => {
    // The honest limit of slice 1 (ADR 0080 §6): someone holding the database can remove the newest
    // records with their links, or rewrite and re-hash everything. Signed checkpoints and anchors
    // (plan task 12) are what expose that; until then the assurance stays "cannot be established".
    const audit = await sealedChain("truncated", 5);
    try {
      await withoutTrigger(
        audit,
        "ekklesia_core_security_audit",
        "ekklesia_core_security_audit_refuse_delete",
        async () => {
          await withoutTrigger(
            audit,
            "ekklesia_core_security_audit_link",
            "ekklesia_core_security_audit_link_refuse_change",
            async () => {
              const newest = await recordAt(audit, 5);
              await audit.admin.query(
                "DELETE FROM ekklesia_core_security_audit_link WHERE seq = 5",
              );
              await audit.admin.query("DELETE FROM ekklesia_core_security_audit WHERE id = $1", [
                newest,
              ]);
            },
          );
        },
      );
      const result = await verifySecurityAudit(audit.pool);
      expect(result.counts).toEqual(noFindings);
      expect(result.head).toBe("4");
      expect(result.assurance.state).toBe("completeness-cannot-be-established");
    } finally {
      await audit.close();
    }
  });
});

describe("restore detection", () => {
  it("check A: an append that a recorded snapshot already covers sets the marker, still succeeds, and stops sealing", async () => {
    const audit = await installation("restore_a");
    try {
      // As after a logical restore onto a cluster whose transaction ids are behind the old one's.
      await audit.admin.query(
        "UPDATE ekklesia_core_security_audit_sealer SET latest_snapshot = '4000000000:4000000000:'",
      );
      await append(audit.pool, 1);
      const marker = await rows<{ set: boolean }>(
        audit.admin,
        "SELECT restore_detected_at IS NOT NULL AS set FROM ekklesia_core_security_audit_sealer",
      );
      expect(marker[0]?.set).toBe(true);
      const sealer = await held(audit);
      try {
        expect(
          // Detection alone (task 8); the re-baseline that follows by default is task 12's, proven
          // on real clusters in security-audit-restore.integration.ts.
          await sealSecurityAudit({
            pool: audit.sealerPool,
            claim: sealer,
            store: audit.store,
            rebaseline: false,
          }),
        ).toEqual({
          status: "restore-detected",
        });
      } finally {
        await sealer.release();
      }
      expect(await linkCount(audit)).toBe(0);
      const diagnosis = await readSecurityAuditDiagnosis(audit.pool);
      expect(diagnosis.restoreDetected).toBe(true);
      expect(diagnosis.unsealed.count).toBe(1);
    } finally {
      await audit.close();
    }
  });

  it("check B: a recorded snapshot ahead of this cluster stops sealing before any window opens", async () => {
    const audit = await installation("restore_b");
    try {
      await append(audit.pool, 1);
      await audit.admin.query(
        "UPDATE ekklesia_core_security_audit_sealer SET latest_snapshot = '4000000000:4000000000:'",
      );
      const sealer = await held(audit);
      try {
        expect(
          // Detection alone (task 8); the re-baseline that follows by default is task 12's, proven
          // on real clusters in security-audit-restore.integration.ts.
          await sealSecurityAudit({
            pool: audit.sealerPool,
            claim: sealer,
            store: audit.store,
            rebaseline: false,
          }),
        ).toEqual({
          status: "restore-detected",
        });
      } finally {
        await sealer.release();
      }
      const cursor = await rows<{ target: string | null }>(
        audit.admin,
        "SELECT target_snapshot::text AS target FROM ekklesia_core_security_audit_sealer",
      );
      expect(cursor[0]?.target).toBeNull();
      expect(await linkCount(audit)).toBe(0);
    } finally {
      await audit.close();
    }
  });
});

describe("the authorization audit's history", () => {
  it("is imported once, marked imported, with every field kept, then frozen and sealed in order", async () => {
    const database = await createDatabase("import");
    await applyCoreMigrations(database.url, 11); // through 0010
    // History an earlier release wrote, as the installation's single role: the owner stands for it.
    const admin = await connect(ownerUrlFor(database.url));
    try {
      await admin.query(
        `INSERT INTO ekklesia_core_authorization_audit
           (id, action, actor_type, actor_id, subject_user_id, permission_id, scope, grant_id, created_at)
         VALUES
           ('11111111-1111-4111-8111-111111111111', 'platform_owner.grant', 'system', 'authorization-bootstrap-cli', 'owner', null, null, null, '2026-01-01T00:00:00.123456Z'),
           ('22222222-2222-4222-8222-222222222222', 'grant.create', 'user', 'owner', 'member', 'calendar.events.read', 'calendar-event:9', '99999999-9999-4999-8999-999999999999', '2026-01-02T00:00:00.654321Z'),
           ('33333333-3333-4333-8333-333333333333', 'grant.revoke', 'user', 'owner', 'member', 'calendar.events.read', 'calendar-event:9', '99999999-9999-4999-8999-999999999999', '2026-01-03T00:00:00Z'),
           ('44444444-4444-4444-8444-444444444444', 'platform_owner.revoke', 'system', null, 'owner', null, null, null, '2026-01-04T00:00:00Z')`,
      );
      await applyCoreMigrations(database.url);
      const imported = await rows(
        admin,
        `SELECT id::text, action, imported, actor_kind, actor_id, subject_account_id, permission_id, scope,
                target_kind, target_id, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS at
           FROM ekklesia_core_security_audit ORDER BY position`,
      );
      expect(imported).toEqual([
        {
          id: "11111111-1111-4111-8111-111111111111",
          action: "platform_owner.grant",
          imported: true,
          actor_kind: "system",
          actor_id: "authorization-bootstrap-cli",
          subject_account_id: "owner",
          permission_id: null,
          scope: null,
          target_kind: "account",
          target_id: "owner",
          at: "2026-01-01T00:00:00.123456",
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          action: "grant.create",
          imported: true,
          actor_kind: "account",
          actor_id: "owner",
          subject_account_id: "member",
          permission_id: "calendar.events.read",
          scope: "calendar-event:9",
          target_kind: "grant",
          target_id: "99999999-9999-4999-8999-999999999999",
          at: "2026-01-02T00:00:00.654321",
        },
        {
          id: "33333333-3333-4333-8333-333333333333",
          action: "grant.revoke",
          imported: true,
          actor_kind: "account",
          actor_id: "owner",
          subject_account_id: "member",
          permission_id: "calendar.events.read",
          scope: "calendar-event:9",
          target_kind: "grant",
          target_id: "99999999-9999-4999-8999-999999999999",
          at: "2026-01-03T00:00:00.000000",
        },
        {
          id: "44444444-4444-4444-8444-444444444444",
          action: "platform_owner.revoke",
          imported: true,
          actor_kind: "system",
          actor_id: null,
          subject_account_id: "owner",
          permission_id: null,
          scope: null,
          target_kind: "account",
          target_id: "owner",
          at: "2026-01-04T00:00:00.000000",
        },
      ]);
      // The old table keeps its rows, readable, and refuses every change.
      expect(await rows(admin, "SELECT 1 FROM ekklesia_core_authorization_audit")).toHaveLength(4);
      for (const statement of [
        "UPDATE ekklesia_core_authorization_audit SET scope = 'x'",
        "DELETE FROM ekklesia_core_authorization_audit",
      ]) {
        expect((await errorOf(() => admin.query(statement))).message).toMatch(
          /^ekklesia security audit: (UPDATE|DELETE) on ekklesia_core_authorization_audit is refused$/u,
        );
      }

      const { pool, close } = createValidatedPostgresPool(database.url);
      const sealerPool = createValidatedPostgresPool(sealerUrlFor(database.url));
      const store = (await resolveSecurityAuditStore(pool)) as SecurityAuditStoreDefinitions;
      const audit: Installation = {
        url: database.url,
        pool,
        sealerUrl: sealerUrlFor(database.url),
        sealerPool: sealerPool.pool,
        admin,
        store,
        close: async () => {
          await sealerPool.close();
          await close();
        },
      };
      try {
        const sealer = await held(audit);
        try {
          expect(await sealAll(audit, sealer)).toBe(4);
        } finally {
          await sealer.release();
        }
        const order = await rows<{ id: string }>(
          admin,
          "SELECT record_id::text AS id FROM ekklesia_core_security_audit_link ORDER BY seq",
        );
        expect(order.map((row) => row.id[0])).toEqual(["1", "2", "3", "4"]);
        const verification = await verifySecurityAudit(pool);
        expectClean(verification, "4");
        expect(verification.legacyNotImported).toBe(0);
      } finally {
        await close();
      }
    } finally {
      await admin.end();
      await dropDatabase(database.name).catch(() => undefined);
    }
  });
});

/** What the previous release does for a grant: the grant and its row in the old table, in one transaction. */
async function previousReleaseGrant(
  client: Client,
  user: string,
  permission: string,
): Promise<void> {
  await client.query("BEGIN");
  try {
    const grant = await client.query<{ id: string }>(
      `INSERT INTO ekklesia_core_grant
         (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id)
       VALUES ($1, $2, null, 'explicit', null, 'user', $1) RETURNING id`,
      [user, permission],
    );
    await client.query(
      `INSERT INTO ekklesia_core_authorization_audit
         (action, actor_type, actor_id, subject_user_id, permission_id, grant_id)
       VALUES ('grant.create', 'user', $1, $1, $2, $3)`,
      [user, permission, grant.rows[0]?.id],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function legacyCounts(client: Client): Promise<{ legacy: number; imported: number }> {
  const row = (
    await rows<{ legacy: number; imported: number }>(
      client,
      `SELECT (SELECT count(*)::int FROM ekklesia_core_authorization_audit) AS legacy,
              (SELECT count(*)::int FROM ekklesia_core_security_audit WHERE imported) AS imported`,
    )
  )[0];
  return { legacy: row?.legacy ?? -1, imported: row?.imported ?? -1 };
}

describe("rollback and recovery around the import (Stage 2 plan, task 8)", () => {
  it("fails the previous release's grant changes closed against the migrated database: nothing changes unrecorded", async () => {
    const audit = await installation("rollback_closed");
    try {
      await seedUser(audit.admin, "rollback_user");
      const failure = await errorOf(() =>
        previousReleaseGrant(audit.admin, "rollback_user", "calendar.events.read"),
      );
      expect(failure.message).toBe(
        "ekklesia security audit: INSERT on ekklesia_core_authorization_audit is refused",
      );
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_grant")).toEqual([]);
      expect(await legacyCounts(audit.admin)).toEqual({ legacy: 0, imported: 0 });
    } finally {
      await audit.close();
    }
  });

  it("never loses legacy records written past the freeze silently: they are kept and reported, not imported", async () => {
    // The unsupported path: migrate, roll back, re-open the frozen table, let the previous release
    // write, close it again, and roll forward. Migration 0011 does not run again, so nothing imports
    // those rows. They must stay in the frozen table and fail verification and Doctor until someone
    // deals with them.
    const database = await createDatabase("past_freeze");
    await applyCoreMigrations(database.url, 11);
    // The previous release ran as the installation's single role; the owner role stands for it
    // here, since the runtime role can no longer write the authorization audit (ADR 0084).
    const admin = await connect(ownerUrlFor(database.url));
    try {
      await seedUser(admin, "legacy_user");
      await previousReleaseGrant(admin, "legacy_user", "calendar.events.read");
      await applyCoreMigrations(database.url);
      expect(await legacyCounts(admin)).toEqual({ legacy: 1, imported: 1 });

      await admin.query(
        "ALTER TABLE ekklesia_core_authorization_audit DISABLE TRIGGER ekklesia_core_authorization_audit_refuse_change",
      );
      await previousReleaseGrant(admin, "legacy_user", "calendar.events.write");
      await admin.query(
        "ALTER TABLE ekklesia_core_authorization_audit ENABLE ALWAYS TRIGGER ekklesia_core_authorization_audit_refuse_change",
      );
      await applyCoreMigrations(database.url); // rolling forward applies nothing: 0011 already ran
      expect(await legacyCounts(admin)).toEqual({ legacy: 2, imported: 1 });

      const { pool, close } = createValidatedPostgresPool(database.url);
      try {
        const verification = await verifySecurityAudit(pool);
        expect(verification.legacyNotImported).toBe(1);
        expect(verification.integrity.ok).toBe(true);
        const diagnosis = await readSecurityAuditDiagnosis(pool);
        expect(diagnosis.legacyNotImported).toBe(1);
      } finally {
        await close();
      }
      // And the record itself is preserved: the frozen table refuses its removal.
      expect(
        (await errorOf(() => admin.query("DELETE FROM ekklesia_core_authorization_audit"))).message,
      ).toBe("ekklesia security audit: DELETE on ekklesia_core_authorization_audit is refused");
    } finally {
      await admin.end();
      await dropDatabase(database.name).catch(() => undefined);
    }
  });

  it("recovers by restoring the pre-upgrade backup, and rolling forward imports what the previous release wrote", async () => {
    // The supported recovery: restore the backup taken before the upgrade (here a PostgreSQL copy of
    // that database, which is what a restored consistent backup is), run the previous release, then
    // upgrade again. The import runs again on the restored database and takes every legacy row.
    const original = await createDatabase("before_upgrade");
    await applyCoreMigrations(original.url, 11);
    // The previous release ran as the installation's single role; the owner role stands for it.
    let admin = await connect(ownerUrlFor(original.url));
    try {
      await seedUser(admin, "recovered_user");
      await previousReleaseGrant(admin, "recovered_user", "calendar.events.read");
    } finally {
      await admin.end();
    }
    const backupDatabase = await createDatabase("backup");
    {
      const server = await connect(adminDatabaseUrl());
      try {
        await server.query(`DROP DATABASE "${backupDatabase.name}"`);
        await server.query(`CREATE DATABASE "${backupDatabase.name}" TEMPLATE "${original.name}"`);
      } finally {
        await server.end();
      }
    }
    // A restore under ADR 0084 provisions again: the copy's objects belong to the original
    // database's owner role, and provisioning gives them to this database's own owner and reapplies
    // the manifest. It also issues new passwords, so the runtime URL is the one it returns.
    const backup = {
      name: backupDatabase.name,
      url: (await provisionDatabaseRoles(backupDatabase.name)).runtimeUrl,
    };

    // The upgrade, and work under it, that the restore then discards: the change and its record
    // go together, so nothing is left changed without a record.
    await applyCoreMigrations(original.url);
    await dropDatabase(original.name);

    // Restored: the previous release writes as it always did, then the installation rolls forward.
    admin = await connect(ownerUrlFor(backup.url));
    try {
      await previousReleaseGrant(admin, "recovered_user", "calendar.events.write");
      await applyCoreMigrations(backup.url);
      expect(await legacyCounts(admin)).toEqual({ legacy: 2, imported: 2 });
      const { pool, close } = createValidatedPostgresPool(backup.url);
      const sealerPool = createValidatedPostgresPool(sealerUrlFor(backup.url));
      const store = (await resolveSecurityAuditStore(pool)) as SecurityAuditStoreDefinitions;
      const audit: Installation = {
        url: backup.url,
        pool,
        sealerUrl: sealerUrlFor(backup.url),
        sealerPool: sealerPool.pool,
        admin,
        store,
        close: async () => {
          await sealerPool.close();
          await close();
        },
      };
      try {
        const sealer = await held(audit);
        try {
          expect(await sealAll(audit, sealer)).toBe(2);
        } finally {
          await sealer.release();
        }
        const verification = await verifySecurityAudit(pool);
        expectClean(verification, "2");
        expect(verification.legacyNotImported).toBe(0);
      } finally {
        await close();
      }
    } finally {
      await admin.end();
      await dropDatabase(backup.name).catch(() => undefined);
    }
  });
});

describe("Doctor's reading", () => {
  it("reports an absent store before the migration, and a clean one after, reading nothing it should not", async () => {
    const database = await createDatabase("doctor");
    await applyCoreMigrations(database.url, 11);
    const { pool, close } = createValidatedPostgresPool(database.url);
    try {
      expect((await readSecurityAuditDiagnosis(pool)).installed).toBe(false);
      await applyCoreMigrations(database.url);
      // Both writer paths: a `pg` client, and a Drizzle transaction as Core's stores use.
      await appendSecurityAuditRecordWith(pool, grantRecord(1));
      const { close: closeDrizzle, db } = createAuthorizationDrizzleDatabase(database.url);
      try {
        await db.transaction((tx) => appendSecurityAuditRecord(tx, grantRecord(2)));
      } finally {
        await closeDrizzle();
      }
      const diagnosis = await readSecurityAuditDiagnosis(pool);
      expect(diagnosis).toMatchObject({
        installed: true,
        // Task 8's 11 triggers and 3 functions, plus task 9's 10 capture triggers and 9 functions,
        // plus the event log's 8 triggers and 3 functions on its 5 tables (task 10), plus task 12's
        // 7 triggers and 5 functions on the checkpoint and claim tables, plus task 13's 12 triggers
        // and 1 function on the six device and module tables, and the baseline's 2 on its table,
        // plus task 14's 8 triggers and 1 function on its four role and permission-record tables,
        // plus task 15's 5 triggers and 4 functions on account status and the session table, plus
        // migration 0024's creation rule, 1 trigger and 1 function on the Account table, plus
        // migration 0030's 14 functions, Core's part of a module's transaction (ADR 0153 §4), plus
        // migration 0032's 2 triggers on rooms (ADR 0138).
        integrity: {
          ok: true,
          triggersChecked: 67,
          functionsChecked: 79,
          tablesChecked: 34,
          problems: [],
        },
        restoreDetected: false,
      });
      expect(diagnosis.records).toBe(2);
      expect(diagnosis.unsealed.count).toBe(2);
    } finally {
      await close();
      await dropDatabase(database.name).catch(() => undefined);
    }
  });
});
