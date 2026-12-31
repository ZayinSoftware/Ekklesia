import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createUserActor,
  parseEkklesiaUserId,
  parsePermissionId,
  SYSTEM_ACTOR,
} from "@ekklesia/contracts";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  appendSecurityAuditRecordWith,
  clientKindOf,
  clientNetworkOf,
  createSecurityAuditBoundaryRecorder,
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
} from "../src/authorization/index.js";
import {
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { claimSnapshotReader } from "../src/events/index.js";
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
} from "./support/restricted-database.js";

/**
 * The table path of the security audit against real PostgreSQL (ADR 0080 slice 2 and §5's coverage
 * table; Stage 2 implementation plan, task 9). Every write here is plain SQL on its own connection,
 * as Better Auth's or an operator's would be, so what is proved is the trigger, not a service.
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

async function applyCoreMigrations(url: string): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-capture-no-modules-"));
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
}

afterAll(async () => {
  for (const name of [...trackedDatabases]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

/**
 * `url`, `pool`, and `admin` are all the runtime role (ADR 0084): every change these tests make,
 * and every capture it causes, runs exactly as the API's would.
 */
interface Installation {
  readonly url: string;
  /** The audit worker's sealer role (ADR 0084 P4): sealing runs as it. */
  readonly sealerUrl: string;
  readonly pool: Pool;
  readonly admin: Client;
  /** The owner role, for what the runtime role cannot do: TRUNCATE, and fault-injecting DDL. */
  readonly owner: Client;
  readonly store: SecurityAuditStoreDefinitions;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  databaseCounter += 1;
  const name = `ekk_capture_${process.pid}_${databaseCounter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const restricted = await createRestrictedDatabase(name);
  const url = restricted.runtimeUrl;
  await applyCoreMigrations(url);
  await assertRestrictedRuntime(url);
  const { pool, close } = createValidatedPostgresPool(url);
  const admin = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  const store = await resolveSecurityAuditStore(pool);
  if (store === undefined) {
    throw new HarnessError("The audit store was not created.");
  }
  return {
    url,
    sealerUrl: restricted.sealerUrl,
    pool,
    admin,
    owner,
    store,
    close: async () => {
      await admin.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
  };
}

interface CapturedRecord {
  readonly action: string;
  readonly outcome: string;
  readonly category: string;
  readonly retention_class: string;
  readonly actor_kind: string;
  readonly actor_id: string | null;
  readonly actor_session_id: string | null;
  readonly target_kind: string | null;
  readonly target_id: string | null;
  readonly subject_account_id: string | null;
  readonly client_network: string | null;
  readonly client_kind: string | null;
  readonly metadata: Record<string, unknown>;
}

async function records(audit: Installation): Promise<CapturedRecord[]> {
  return rows<CapturedRecord>(
    audit.admin,
    `SELECT action, outcome, category, retention_class, actor_kind, actor_id, actor_session_id,
            target_kind, target_id, subject_account_id, client_network::text AS client_network,
            client_kind, metadata
       FROM ekklesia_core_security_audit ORDER BY position`,
  );
}

async function actions(audit: Installation): Promise<string[]> {
  return (await records(audit)).map((record) => record.action);
}

/** Every stored record, as text: what a search for a secret would have to find. */
async function everything(audit: Installation): Promise<string> {
  return (
    await rows<{ text: string }>(
      audit.admin,
      "SELECT coalesce(string_agg(to_jsonb(a)::text, E'\\n'), '') AS text FROM ekklesia_core_security_audit a",
    )
  )[0]?.text as string;
}

async function count(audit: Installation): Promise<number> {
  return Number(
    (
      await rows<{ n: string }>(
        audit.admin,
        "SELECT count(*)::text AS n FROM ekklesia_core_security_audit",
      )
    )[0]?.n,
  );
}

/**
 * A fixture Account written the way a Core service will write one: attributed, with its change
 * listed as described, so it leaves no record. Test-only: no service record is written for it.
 */
async function attributedUser(audit: Installation, id: string): Promise<void> {
  await audit.admin.query("BEGIN");
  await audit.admin.query(
    `SELECT set_config('ekklesia.audit_attributed', 'on', true),
            set_config('ekklesia.audit_described', $1, true)`,
    [JSON.stringify([{ action: "account.created", subject: id }])],
  );
  await audit.admin.query(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
     VALUES ($1, 'Fixture', $2, false, now(), now())`,
    [id, `${id}@example.test`],
  );
  await audit.admin.query("COMMIT");
}

const firefoxOnLinux = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";

describe("every row of the coverage table, operation by operation (ADR 0080 §5)", () => {
  it("ekklesia_core_session: an insert is a sign-in; refreshes and endings record nothing", async () => {
    const audit = await installation("session");
    try {
      await attributedUser(audit, "u_session");
      const token = `session-token-${randomBytes(16).toString("hex")}`;
      await audit.admin.query(
        `INSERT INTO ekklesia_core_session (id, expires_at, token, ip_address, user_agent, user_id, created_at, updated_at)
         VALUES ('s_1', now() + interval '1 day', $1, '203.0.113.77', $2, 'u_session', now(), now())`,
        [token, firefoxOnLinux],
      );
      expect(await records(audit)).toEqual([
        {
          action: "auth.signin",
          outcome: "succeeded",
          category: "authentication",
          retention_class: "routine",
          actor_kind: "account",
          actor_id: "u_session",
          actor_session_id: "s_1",
          target_kind: "account",
          target_id: "u_session",
          subject_account_id: "u_session",
          client_network: "203.0.113.0/24",
          client_kind: "Firefox on Linux",
          metadata: {},
        },
      ]);

      // Better Auth's refresh, an updated_at, and the ending: none is recorded.
      await audit.admin.query(
        "UPDATE ekklesia_core_session SET expires_at = now() + interval '2 days', updated_at = now()",
      );
      await audit.admin.query("DELETE FROM ekklesia_core_session");
      expect(await count(audit)).toBe(1);

      // Neither the token nor the address is anywhere in the store.
      const stored = await everything(audit);
      expect(stored).not.toContain(token);
      expect(stored).not.toContain("203.0.113.77");
      expect(stored).not.toContain("Gecko");
    } finally {
      await audit.close();
    }
  });

  it("ekklesia_core_account: sign-in methods by provider, a password change without its hash, nothing else", async () => {
    const audit = await installation("account");
    try {
      await attributedUser(audit, "u_account");
      const hash = `scrypt-hash-${randomBytes(16).toString("hex")}`;
      const newHash = `scrypt-hash-${randomBytes(16).toString("hex")}`;
      await audit.admin.query(
        `INSERT INTO ekklesia_core_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
         VALUES ('a_1', 'u_account', 'credential', 'u_account', $1, now(), now())`,
        [hash],
      );
      await audit.admin.query(
        "UPDATE ekklesia_core_account SET password = $1, updated_at = now()",
        [newHash],
      );
      // Any other update, including one that rewrites the password to its own value: nothing.
      await audit.admin.query(
        "UPDATE ekklesia_core_account SET scope = 'openid', updated_at = now(), password = password",
      );
      await audit.admin.query("DELETE FROM ekklesia_core_account");

      const captured = await records(audit);
      expect(captured.map((record) => [record.action, record.metadata])).toEqual([
        ["account.signin-method.add", { providerId: "credential" }],
        ["auth.password.changed", {}],
        ["account.signin-method.remove", { providerId: "credential" }],
      ]);
      for (const record of captured) {
        expect(record).toMatchObject({
          actor_kind: "database",
          subject_account_id: "u_account",
          target_id: "u_account",
        });
      }
      const stored = await everything(audit);
      expect(stored).not.toContain(hash);
      expect(stored).not.toContain(newHash);
    } finally {
      await audit.close();
    }
  });

  it("ekklesia_core_user: created, address changed, verified and unverified, deleted; nothing for name, image, or updated_at", async () => {
    const audit = await installation("user");
    try {
      await audit.admin.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ('u_user', 'Someone', 'first@example.test', false, now(), now())`,
      );
      await audit.admin.query(
        "UPDATE ekklesia_core_user SET name = 'Renamed', image = 'x', updated_at = now()",
      );
      await audit.admin.query("UPDATE ekklesia_core_user SET email = 'second@example.test'");
      await audit.admin.query("UPDATE ekklesia_core_user SET email_verified = true");
      await audit.admin.query("UPDATE ekklesia_core_user SET email_verified = false");
      await audit.admin.query("DELETE FROM ekklesia_core_user");

      const captured = await records(audit);
      expect(captured.map((record) => [record.action, record.metadata])).toEqual([
        ["account.created", { how: "database" }],
        ["account.email.changed", {}],
        ["auth.email.verified", {}],
        ["account.email.unverified", {}],
        ["account.deleted", {}],
      ]);
      expect(captured.every((record) => record.subject_account_id === "u_user")).toBe(true);
      const stored = await everything(audit);
      expect(stored).not.toContain("example.test");
      expect(stored).not.toContain("Renamed");
    } finally {
      await audit.close();
    }
  });

  it("ekklesia_core_verification: a reset request names the Account, never the token; nothing else is recorded", async () => {
    const audit = await installation("verification");
    try {
      await attributedUser(audit, "u_reset");
      const token = randomBytes(18).toString("base64url");
      await audit.admin.query(
        `INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
         VALUES ('v_1', $1, 'u_reset', now() + interval '1 hour', now(), now()),
                ('v_2', 'email-verification:someone', 'u_reset', now() + interval '1 hour', now(), now())`,
        [`reset-password:${token}`],
      );
      await audit.admin.query("UPDATE ekklesia_core_verification SET value = 'u_reset'");
      await audit.admin.query("DELETE FROM ekklesia_core_verification");

      expect(await records(audit)).toEqual([
        expect.objectContaining({
          action: "auth.password.reset.request",
          actor_kind: "anonymous",
          subject_account_id: "u_reset",
          metadata: {},
        }),
      ]);
      expect(await everything(audit)).not.toContain(token);
    } finally {
      await audit.close();
    }
  });

  it("ekklesia_core_verification: a reset row stored as a hash is recorded the same way, never with its stored form (ADR 0121 §3)", async () => {
    const audit = await installation("verification-hashed");
    try {
      await attributedUser(audit, "u_reset");
      const token = randomBytes(18).toString("base64url");
      const stored = `reset-password-sha256:${createHash("sha256").update(`reset-password:${token}`, "utf8").digest("base64url")}`;
      await audit.admin.query(
        `INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
         VALUES ('v_1', $1, 'u_reset', now() + interval '1 hour', now(), now())`,
        [stored],
      );
      await audit.admin.query("DELETE FROM ekklesia_core_verification");

      expect(await records(audit)).toEqual([
        expect.objectContaining({
          action: "auth.password.reset.request",
          actor_kind: "anonymous",
          subject_account_id: "u_reset",
          metadata: {},
        }),
      ]);
      const everyRecord = await everything(audit);
      expect(everyRecord).not.toContain(token);
      expect(everyRecord).not.toContain(stored.slice("reset-password-sha256:".length));
    } finally {
      await audit.close();
    }
  });

  it("grants, owners, and the bootstrap marker: every unattributed change and truncate, by key only", async () => {
    const audit = await installation("unattributed");
    try {
      await attributedUser(audit, "u_grant");
      const [grant] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
         VALUES ('u_grant', 'calendar.events.read', 'explicit', 'system') RETURNING id::text AS id`,
      );
      await audit.admin.query(
        "UPDATE ekklesia_core_grant SET revoked_at = now(), revoked_by_actor_type = 'system'",
      );
      await audit.admin.query("DELETE FROM ekklesia_core_grant");
      await audit.admin.query(
        `INSERT INTO ekklesia_core_platform_owner (user_id, granted_by_actor_type) VALUES ('u_grant', 'system')`,
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_platform_owner_bootstrap (id, consumed_for_user_id) VALUES ('singleton', 'u_grant')`,
      );
      // The runtime role holds no TRUNCATE (ADR 0084); the owner role does, and its truncates are
      // captured like anyone's.
      expect((await errorOf(() => audit.admin.query("TRUNCATE ekklesia_core_grant"))).code).toBe(
        "42501",
      );
      await audit.owner.query("TRUNCATE ekklesia_core_grant");
      await audit.owner.query("TRUNCATE ekklesia_core_platform_owner_bootstrap");

      const captured = await records(audit);
      expect(captured.map((record) => record.metadata)).toEqual([
        { table: "ekklesia_core_grant", operation: "insert", key: grant?.id },
        { table: "ekklesia_core_grant", operation: "update", key: grant?.id },
        { table: "ekklesia_core_grant", operation: "delete", key: grant?.id },
        { table: "ekklesia_core_platform_owner", operation: "insert", key: "u_grant" },
        {
          table: "ekklesia_core_platform_owner_bootstrap",
          operation: "insert",
          key: "singleton",
        },
        { table: "ekklesia_core_grant", operation: "truncate" },
        { table: "ekklesia_core_platform_owner_bootstrap", operation: "truncate" },
      ]);
      for (const record of captured) {
        expect(record).toMatchObject({
          action: "database.change.unattributed",
          actor_kind: "database",
          category: "platform",
          target_kind: null,
          target_id: null,
        });
      }
      expect(await everything(audit)).not.toContain("calendar.events.read");
    } finally {
      await audit.close();
    }
  });
});

describe("attribution, transactions, and failure", () => {
  it("lets a service record silence only the change it describes, never another in the same transaction", async () => {
    const audit = await installation("described");
    // One transaction mixes ordinary changes with a TRUNCATE, which only the owner role may issue
    // (ADR 0084), so the whole transaction is the owner's. Attribution works the same for any role.
    const writer = audit.owner;
    try {
      await attributedUser(audit, "u_svc");
      await attributedUser(audit, "u_other");
      await writer.query("BEGIN");
      // The described change: a grant, and the service record that names it.
      const [described] = await rows<{ id: string }>(
        writer,
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
         VALUES ('u_svc', 'calendar.events.read', 'explicit', 'system') RETURNING id::text AS id`,
      );
      await appendSecurityAuditRecordWith(writer, {
        action: "grant.create",
        actor: { kind: "system" },
        permissionId: "calendar.events.read",
        subjectAccountId: "u_svc",
        targetId: described?.id,
      });
      // Unrelated monitored changes in the same transaction, before and after nothing else: another
      // grant, an owner, a session, an Account's address, and a truncate.
      const [other] = await rows<{ id: string }>(
        writer,
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
         VALUES ('u_other', 'calendar.events.read', 'explicit', 'system') RETURNING id::text AS id`,
      );
      await writer.query(
        "INSERT INTO ekklesia_core_platform_owner (user_id, granted_by_actor_type) VALUES ('u_other', 'system')",
      );
      await writer.query(
        `INSERT INTO ekklesia_core_session (id, expires_at, token, user_id, created_at, updated_at)
         VALUES ('s_other', now() + interval '1 day', 'other-token', 'u_other', now(), now())`,
      );
      await writer.query(
        "UPDATE ekklesia_core_user SET email = 'moved@example.test' WHERE id = 'u_other'",
      );
      await writer.query("TRUNCATE ekklesia_core_platform_owner_bootstrap");
      await writer.query("COMMIT");

      const captured = await records(audit);
      expect(captured.map((record) => [record.action, record.metadata])).toEqual([
        ["grant.create", {}],
        [
          "database.change.unattributed",
          { table: "ekklesia_core_platform_owner_bootstrap", operation: "truncate" },
        ],
        [
          "database.change.unattributed",
          { table: "ekklesia_core_grant", operation: "insert", key: other?.id },
        ],
        [
          "database.change.unattributed",
          { table: "ekklesia_core_platform_owner", operation: "insert", key: "u_other" },
        ],
        ["auth.signin", {}],
        ["account.email.changed", {}],
      ]);
      // And nothing for the described grant itself: exactly one record for it, the service's.
      expect(JSON.stringify(captured)).not.toContain(`"key":"${described?.id}"`);
    } finally {
      await audit.close();
    }
  });

  it("lets grant.expiry.change describe an update of that grant's expiry alone, and nothing else (task 17a)", async () => {
    const audit = await installation("expiry");
    const writer = audit.owner;
    try {
      await attributedUser(audit, "u_exp");
      const insert = async () =>
        (
          await rows<{ id: string }>(
            writer,
            `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
             VALUES ('u_exp', 'calendar.events.read', 'explicit', 'system') RETURNING id::text AS id`,
          )
        )[0]?.id as string;
      const grant = await insert();
      const other = await insert();
      const before = (await records(audit)).length;
      const describedThen = async (target: string, change: string) => {
        await writer.query("BEGIN");
        await appendSecurityAuditRecordWith(writer, {
          action: "grant.expiry.change",
          actor: { kind: "system" },
          metadata: { toExpiresAt: "2099-01-01T00:00:00.000Z" },
          permissionId: "calendar.events.read",
          subjectAccountId: "u_exp",
          targetId: target,
        });
        await writer.query(change, [grant]);
        await writer.query("COMMIT");
      };

      // Described: the expiry alone, of the grant the record names.
      await describedThen(
        grant,
        "UPDATE ekklesia_core_grant SET expires_at = '2099-01-01T00:00:00Z' WHERE id = $1",
      );
      // Not described: the expiry with another column, a revocation, or another grant's record.
      await describedThen(
        grant,
        "UPDATE ekklesia_core_grant SET expires_at = '2098-01-01T00:00:00Z', permission_id = 'calendar.events.write' WHERE id = $1",
      );
      await describedThen(
        grant,
        "UPDATE ekklesia_core_grant SET revoked_at = now(), revoked_by_actor_type = 'system' WHERE id = $1",
      );
      await describedThen(
        other,
        "UPDATE ekklesia_core_grant SET expires_at = '2097-01-01T00:00:00Z' WHERE id = $1",
      );

      const captured = (await records(audit)).slice(before);
      expect(captured.map((record) => [record.action, record.metadata])).toEqual([
        ["grant.expiry.change", { toExpiresAt: "2099-01-01T00:00:00.000Z" }],
        ["grant.expiry.change", { toExpiresAt: "2099-01-01T00:00:00.000Z" }],
        [
          "database.change.unattributed",
          { table: "ekklesia_core_grant", operation: "update", key: grant },
        ],
        ["grant.expiry.change", { toExpiresAt: "2099-01-01T00:00:00.000Z" }],
        [
          "database.change.unattributed",
          { table: "ekklesia_core_grant", operation: "update", key: grant },
        ],
        ["grant.expiry.change", { toExpiresAt: "2099-01-01T00:00:00.000Z" }],
        [
          "database.change.unattributed",
          { table: "ekklesia_core_grant", operation: "update", key: grant },
        ],
      ]);
    } finally {
      await audit.close();
    }
  });

  it("records a Core service's write once, by its service record, and never also by a trigger", async () => {
    const audit = await installation("attributed");
    const { close, db } = createAuthorizationDrizzleDatabase(audit.url);
    try {
      await attributedUser(audit, "u_owner");
      await attributedUser(audit, "u_subject");
      await bootstrapPlatformOwner(db, {
        correlationId: "cli-test-run",
        userId: parseEkklesiaUserId("u_owner"),
      });
      const store = createAuthorizationStore(db);
      const grant = await store.createGrant({
        actor: createUserActor("u_owner"),
        audit: {
          actorSessionId: "s_owner",
          client: { address: "2001:db8:abcd:12ff::1", userAgent: firefoxOnLinux },
          correlationId: "request-1",
        },
        permission: parsePermissionId("calendar.events.read"),
        sourceKind: "explicit",
        userId: parseEkklesiaUserId("u_subject"),
      });
      await store.revokeGrant({ actor: createUserActor("u_owner"), grantId: grant.id });
      await store.grantPlatformOwner(parseEkklesiaUserId("u_subject"), SYSTEM_ACTOR);

      expect(await actions(audit)).toEqual([
        "platform_owner.grant",
        "grant.create",
        "grant.revoke",
        "platform_owner.grant",
      ]);
      const [bootstrap, created] = await rows<{
        correlation_id: string | null;
        actor_session_id: string | null;
        client_network: string | null;
        client_kind: string | null;
      }>(
        audit.admin,
        `SELECT correlation_id, actor_session_id, client_network::text AS client_network, client_kind
           FROM ekklesia_core_security_audit ORDER BY position LIMIT 2`,
      );
      expect(bootstrap?.correlation_id).toBe("cli-test-run");
      expect(created).toEqual({
        actor_session_id: "s_owner",
        client_kind: "Firefox on Linux",
        client_network: "2001:db8:abcd:1200::/56",
        correlation_id: "request-1",
      });
    } finally {
      await close();
      await audit.close();
    }
  });

  it("leaves nothing for a write rolled back after its trigger ran, and records only what committed", async () => {
    const audit = await installation("rollback");
    try {
      await attributedUser(audit, "u_rb");
      await audit.admin.query("BEGIN");
      await audit.admin.query(
        `INSERT INTO ekklesia_core_session (id, expires_at, token, user_id, created_at, updated_at)
         VALUES ('s_rb', now() + interval '1 day', 'rb-token', 'u_rb', now(), now())`,
      );
      await audit.admin.query("UPDATE ekklesia_core_user SET email_verified = true");
      // Forced to fire now, inside the transaction, so the rollback below undoes a written record.
      await audit.admin.query("SET CONSTRAINTS ALL IMMEDIATE");
      expect(await count(audit)).toBe(2);
      await audit.admin.query("ROLLBACK");
      expect(await count(audit)).toBe(0);
    } finally {
      await audit.close();
    }
  });

  it("keeps a committed change's record when the writer's connection dies right after commit", async () => {
    const audit = await installation("killed");
    try {
      await attributedUser(audit, "u_killed");
      const writer = await connect(audit.url);
      const [{ pid } = { pid: 0 }] = await rows<{ pid: number }>(
        writer,
        "SELECT pg_backend_pid() AS pid",
      );
      await writer.query(
        `INSERT INTO ekklesia_core_session (id, expires_at, token, user_id, created_at, updated_at)
         VALUES ('s_k', now() + interval '1 day', 'killed-token', 'u_killed', now(), now())`,
      );
      await audit.admin.query("SELECT pg_terminate_backend($1)", [pid]);
      await writer.end().catch(() => undefined);
      expect(await actions(audit)).toEqual(["auth.signin"]);
    } finally {
      await audit.close();
    }
  });

  it("fails the write when its record cannot be written: no change is left unaudited", async () => {
    const audit = await installation("append_fails");
    try {
      await attributedUser(audit, "u_fail");
      // The fault is DDL, so the owner role injects it; the write under test is the runtime role's.
      await audit.owner.query(
        `CREATE FUNCTION test_break_audit() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'audit store unavailable'; END; $$`,
      );
      await audit.owner.query(
        `CREATE TRIGGER test_break_audit BEFORE INSERT ON ekklesia_core_security_audit
           FOR EACH ROW EXECUTE FUNCTION test_break_audit()`,
      );
      const failure = await errorOf(() =>
        audit.admin.query(
          `INSERT INTO ekklesia_core_session (id, expires_at, token, user_id, created_at, updated_at)
           VALUES ('s_f', now() + interval '1 day', 'fail-token', 'u_fail', now(), now())`,
        ),
      );
      expect(failure.message).toContain("audit store unavailable");
      expect(await rows(audit.admin, "SELECT 1 FROM ekklesia_core_session")).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("still fires in a session with session_replication_role = replica", async () => {
    const audit = await installation("replica");
    // Only a superuser can turn ordinary triggers off for its session, so the superuser is the one
    // whose changes must still be captured.
    const superuser = await connect(adminUrlFor(audit.url));
    try {
      await attributedUser(audit, "u_replica");
      await superuser.query("SET session_replication_role = replica");
      await superuser.query("UPDATE ekklesia_core_user SET email = 'changed@example.test'");
      await superuser.query("TRUNCATE ekklesia_core_platform_owner_bootstrap");
      await superuser.query("SET session_replication_role = DEFAULT");
      expect(await actions(audit)).toEqual([
        "account.email.changed",
        "database.change.unattributed",
      ]);
    } finally {
      await superuser.end();
      await audit.close();
    }
  });

  it("records concurrent sign-ins once each, with neither waiting on the other", async () => {
    const audit = await installation("concurrent");
    const writers = await Promise.all([connect(audit.url), connect(audit.url)]);
    try {
      await attributedUser(audit, "u_c");
      await Promise.all(writers.map((writer) => writer.query("BEGIN")));
      await Promise.all(
        writers.map((writer, index) =>
          writer.query(
            `INSERT INTO ekklesia_core_session (id, expires_at, token, user_id, created_at, updated_at)
             VALUES ($1, now() + interval '1 day', $2, 'u_c', now(), now())`,
            [`s_c${index}`, `token-c${index}`],
          ),
        ),
      );
      // Both commit, in either order, while the other's record is still uncommitted.
      await writers[1]?.query("COMMIT");
      await writers[0]?.query("COMMIT");
      const sessions = (await records(audit)).map((record) => record.actor_session_id).sort();
      expect(sessions).toEqual(["s_c0", "s_c1"]);
    } finally {
      await Promise.all(writers.map((writer) => writer.end().catch(() => undefined)));
      await audit.close();
    }
  });
});

describe("the consistency check and the chain", () => {
  it("reports a grant inserted with forged attribution and no service record", async () => {
    const audit = await installation("forged");
    try {
      await attributedUser(audit, "u_forged");
      expect((await verifySecurityAudit(audit.pool)).inconsistent).toEqual({
        assignmentsWithoutCreation: 0,
        devicesWithoutPairing: 0,
        grantsWithoutCreation: 0,
        modulesWithoutDecision: 0,
        ownersWithoutGrant: 0,
        permissionRecordsWithoutRegistration: 0,
        rolesWithoutCreation: 0,
      });
      // The attribution flag alone silences nothing: attribution is per change, and no record
      // describes these, so the triggers record both and the consistency check reports both.
      await audit.admin.query("BEGIN");
      await audit.admin.query("SELECT set_config('ekklesia.audit_attributed', 'on', true)");
      await audit.admin.query(
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
         VALUES ('u_forged', 'calendar.events.read', 'explicit', 'system')`,
      );
      await audit.admin.query(
        "INSERT INTO ekklesia_core_platform_owner (user_id, granted_by_actor_type) VALUES ('u_forged', 'system')",
      );
      await audit.admin.query("COMMIT");
      expect(await actions(audit)).toEqual([
        "database.change.unattributed",
        "database.change.unattributed",
      ]);
      expect((await verifySecurityAudit(audit.pool)).inconsistent).toEqual({
        assignmentsWithoutCreation: 0,
        devicesWithoutPairing: 0,
        grantsWithoutCreation: 1,
        modulesWithoutDecision: 0,
        ownersWithoutGrant: 1,
        permissionRecordsWithoutRegistration: 0,
        rolesWithoutCreation: 0,
      });

      // A full forgery, flag and described list both claimed with no record (the shared role can,
      // ADR 0080 §11), silences the trigger: only the consistency check can notice.
      await audit.admin.query("BEGIN");
      const [grant] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
         VALUES ('u_forged', 'calendar.events.write', 'explicit', 'system') RETURNING id::text AS id`,
      );
      await audit.admin.query(
        `SELECT set_config('ekklesia.audit_attributed', 'on', true),
                set_config('ekklesia.audit_described', $1, true)`,
        [JSON.stringify([{ action: "grant.create", target: grant?.id }])],
      );
      await audit.admin.query("COMMIT");
      expect(await count(audit)).toBe(2);
      const result = await verifySecurityAudit(audit.pool);
      expect(result.inconsistent).toEqual({
        assignmentsWithoutCreation: 0,
        devicesWithoutPairing: 0,
        grantsWithoutCreation: 2,
        modulesWithoutDecision: 0,
        ownersWithoutGrant: 1,
        permissionRecordsWithoutRegistration: 0,
        rolesWithoutCreation: 0,
      });
      // Reported, not counted as a broken chain.
      expect(result.counts).toEqual({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
    } finally {
      await audit.close();
    }
  });

  it("seals table and boundary records into the one chain, which then verifies", async () => {
    const audit = await installation("sealed");
    try {
      await audit.admin.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ('u_seal', 'Seal', 'seal@example.test', false, now(), now())`,
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_session (id, expires_at, token, user_id, created_at, updated_at)
         VALUES ('s_seal', now() + interval '1 day', 'seal-token', 'u_seal', now(), now())`,
      );
      const recorder = createSecurityAuditBoundaryRecorder({
        pool: audit.pool,
        summaryIntervalMs: 0,
      });
      recorder.record({
        input: {
          action: "auth.signin.failed",
          actor: { kind: "anonymous" },
          outcome: "failed",
          reasonCode: "invalid-credentials",
        },
      });
      await recorder.stop();

      const claim = await claimSnapshotReader({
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
      if (claim === undefined) {
        throw new HarnessError("The sealer could not be claimed.");
      }
      try {
        const sealerPool = createValidatedPostgresPool(audit.sealerUrl);
        const pass = await sealSecurityAudit({
          pool: sealerPool.pool,
          claim,
          store: audit.store,
        }).finally(() => sealerPool.close());
        expect(pass).toMatchObject({ status: "sealed", sealed: 3 });
      } finally {
        await claim.release();
      }
      const result = await verifySecurityAudit(audit.pool);
      expect(result.counts).toEqual({
        altered: 0,
        missing: 0,
        "removed-or-reordered": 0,
        rewritten: 0,
        truncated: 0,
      });
      expect(result.head).toBe("3");
      expect(result.integrity.ok).toBe(true);
    } finally {
      await audit.close();
    }
  });
});

describe("the client, described once", () => {
  it("derives the same network and kind in SQL as in TypeScript", async () => {
    const audit = await installation("client");
    try {
      const addresses = [
        "203.0.113.77",
        "10.0.0.1",
        "::ffff:198.51.100.9",
        "::FFFF:c633:6409",
        "::198.51.100.9",
        "fe80::1%eth0",
        "2001:DB8:ABCD:12FF::1",
        "1:2:3:4:5:6:7:8",
        "2001:db8:abcd:12ff::1",
        "2001:db8::1",
        "fe80::1:2:3:4",
        "::1",
        "",
        "not-an-address",
        "300.1.1.1",
        " 192.0.2.1 ",
        // What a session's row holds (ADR 0081 §1): each function keeps what it made.
        "203.0.113.0/24",
        "2001:db8:abcd:1200::/56",
      ];
      const agents = [
        firefoxOnLinux,
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1",
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36 OPR/80.0",
        "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        "curl/8.5.0",
        "",
        // What a session's row holds, and near misses, which are user agents like any other.
        ...["Edge", "Opera", "Firefox", "Chrome", "Safari", "Other browser"].flatMap((browser) =>
          ["iOS", "Android", "ChromeOS", "Windows", "macOS", "Linux", "another platform"].map(
            (platform) => `${browser} on ${platform}`,
          ),
        ),
        "Firefox on Linux ",
        "Firefox on Linux\n",
        "Lynx on Linux",
        "firefox on linux",
      ];
      for (const address of addresses) {
        const [row] = await rows<{ network: string | null }>(
          audit.admin,
          "SELECT ekklesia_core_security_audit_client_network($1)::text AS network",
          [address],
        );
        expect([address, row?.network ?? undefined]).toEqual([address, clientNetworkOf(address)]);
      }
      for (const agent of agents) {
        const [row] = await rows<{ kind: string | null }>(
          audit.admin,
          "SELECT ekklesia_core_security_audit_client_kind($1) AS kind",
          [agent],
        );
        expect([agent, row?.kind ?? undefined]).toEqual([agent, clientKindOf(agent)]);
        // Described once more, a kind stays itself: the capture trigger reads it from the row.
        const kind = clientKindOf(agent);
        expect([agent, clientKindOf(kind)]).toEqual([agent, kind]);
      }
    } finally {
      await audit.close();
    }
  });
});
