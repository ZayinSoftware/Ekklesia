import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AuthorizationScope,
  createUserActor,
  type GrantId,
  parseAuthorizationScope,
  parseEkklesiaUserId,
  parseGrantId,
  parsePermissionId,
  SYSTEM_ACTOR,
} from "@ekklesia/contracts";
import { Client, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { deactivateAccount, reactivateAccount } from "../src/account/index.js";
import { buildSecurityAuditEnvelope } from "../src/audit/index.js";
import {
  AuthorizationStoreError,
  createAuthorizationDrizzleDatabase,
  createAuthorizationStore,
  reconcilePermissionRecords,
} from "../src/authorization/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import { seedRelationshipGrant } from "./support/relationship-grants.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";
import { asAccountsCreatedBefore0024 } from "./support/legacy-accounts.js";

/**
 * ADR 0080 §12 moved ADR 0019's authorization history into the security audit, so these tests read
 * the new store, projected into the old table's column names. The old table is frozen and keeps only
 * what it held before the move.
 */
const AUTHORIZATION_AUDIT = `(SELECT a."id", a."action",
    CASE a."actor_kind" WHEN 'account' THEN 'user' ELSE a."actor_kind" END AS "actor_type",
    a."actor_id", a."subject_account_id" AS "subject_user_id", a."permission_id", a."scope",
    CASE WHEN a."target_kind" = 'grant' THEN a."target_id"::uuid END AS "grant_id",
    a."occurred_at" AS "created_at"
  FROM "ekklesia_core_security_audit" AS a
  WHERE a."category" = 'authorization' AND NOT a."imported") AS "authorization_audit"`;

/**
 * A record for each permission these tests grant at a scope, accepting the scope type they use: the
 * store refuses a scoped grant of a permission whose approved declaration does not name the scope's
 * type (ADR 0095 §6). Written as a start writes it, through the startup comparison.
 */
async function acceptScopeType(
  db: Parameters<typeof reconcilePermissionRecords>[0],
  permissions: readonly string[],
  scopeType: string,
): Promise<void> {
  await reconcilePermissionRecords(db, {
    actor: { kind: "system" },
    audit: { correlationId: "seed-scope-types" },
    observed: permissions.map((permissionId) => ({
      declaration: {
        baseline: "restricted",
        description: "Seeded for scoped grants.",
        implies: [],
        moduleVersion: "1.0.0",
        scopes: [scopeType],
      },
      moduleId: permissionId.split(".")[0] ?? null,
      permissionId,
    })),
  });
}

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

class IntegrationHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

function harnessError(message: string): IntegrationHarnessError {
  return new IntegrationHarnessError(message);
}

function makeDatabaseName(label: string): string {
  const safeLabel = label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "")
    .slice(0, 14);
  databaseCounter += 1;
  return `ekk_authz_${process.pid}_${databaseCounter}_${safeLabel || "scenario"}_${randomBytes(4).toString("hex")}`;
}

async function openAdministrativeClient(connectionString: string): Promise<Client> {
  const client = new Client({ connectionString });
  client.on("error", () => undefined);
  try {
    await client.connect();
    return client;
  } catch {
    try {
      await client.end();
    } catch {
      // The public harness failure remains static when connection cleanup also fails.
    }
    throw harnessError("The authorization integration database connection failed.");
  }
}

async function safeQuery<Row extends QueryResultRow>(
  client: Client,
  text: string,
  values: unknown[] = [],
): Promise<readonly Row[]> {
  try {
    const result = await client.query<Row>(text, values);
    return result.rows;
  } catch {
    throw harnessError("An integration database administration operation failed.");
  }
}

async function safeEnd(client: Client): Promise<void> {
  try {
    await client.end();
  } catch {
    throw harnessError("An integration database connection could not be closed.");
  }
}

async function dropDatabase(databaseName: string): Promise<void> {
  await dropRestrictedDatabase(databaseName);
  trackedDatabases.delete(databaseName);
}

async function createDisposableDatabase(label: string): Promise<{ name: string; url: string }> {
  const name = makeDatabaseName(label);
  trackedDatabases.add(name);
  const database = await createRestrictedDatabase(name);
  return { name, url: database.runtimeUrl };
}

async function applyCoreMigrations(url: string): Promise<void> {
  const emptyModulesDirectory = await mkdtemp(path.join(tmpdir(), "ekklesia-authz-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: emptyModulesDirectory,
        platformVersion: "0.1.0",
      },
    });
    expect(aggregate.migrations.map((entry) => entry.identity)).toEqual([
      "core:0000_identity_core_tables",
      "core:0001_authorization_core_tables",
      "core:0002_authorization_integrity",
      "core:0003_dashboard_navigation_tables",
      "core:0004_module_lifecycle_state",
      "core:0005_module_configuration",
      "core:0006_device_identity",
      "core:0007_verified_bootstrap_owners",
      "core:0008_user_preferences",
      "core:0009_platform_display_pairing",
      "core:0010_dashboard_group_icon",
      "core:0011_security_audit",
      "core:0012_security_audit_capture",
      "core:0013_event_log",
      "core:0014_event_delivery",

      "core:0015_security_audit_checkpoints",
      "core:0016_security_audit_strict_privileges",
      "core:0017_device_module_audit",
      "core:0018_roles_permission_records",
      "core:0019_account_status",
      "core:0020_permission_reactivation",
      "core:0021_grant_expiry_change",
      "core:0022_permission_declaration_accept",
      "core:0023_relationship_grants",
      "core:0024_account_identifier_alignment",
      "core:0025_installation_identity_branding",
      "core:0026_security_audit_mail_applied",
      "core:0027_password_reset_stored_hashed",
      "core:0028_encryption_keys",
      "core:0029_installation_time_zone",
      "core:0030_module_transaction_functions",
      "core:0031_session_client_reduced",
      "core:0032_rooms_and_device_names",
    ]);
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
    await assertRestrictedRuntime(url);
  } finally {
    await rm(emptyModulesDirectory, { recursive: true, force: true });
  }
}

async function seedUser(client: Client, id: string, email: string): Promise<void> {
  await safeQuery(
    client,
    `insert into "ekklesia_core_user" (id, name, email, email_verified, created_at, updated_at)
     values ($1, $2, $3, false, now(), now())`,
    [id, "Integration Test User", email],
  );
}

afterAll(async () => {
  for (const databaseName of [...trackedDatabases]) {
    await dropDatabase(databaseName).catch(() => undefined);
  }
}, 120_000);

describe.sequential("live Core authorization store", () => {
  let database: { name: string; url: string };
  let admin: Client;
  let store: ReturnType<typeof createAuthorizationStore>;
  let close: () => Promise<void>;

  const userOneId = parseEkklesiaUserId("authz_user_one");
  const userTwoId = parseEkklesiaUserId("authz_user_two");
  const permission = parsePermissionId("calendar.events.read");
  const scope: AuthorizationScope = parseAuthorizationScope("calendar-event:123");
  const actor = createUserActor("authz_user_two"); // an operator/admin user distinct from the subject

  it("applies a fresh migration and creates exactly the expected Core tables with their constraints", async () => {
    database = await createDisposableDatabase("fresh");
    await applyCoreMigrations(database.url);

    admin = await openAdministrativeClient(database.url);
    const tables = await safeQuery<{ table_name: string }>(
      admin,
      `select table_name from information_schema.tables
       where table_schema = 'public' and table_name like 'ekklesia_core_%'
       order by table_name`,
    );
    // The complete Core schema after every migration, asserted exactly so a new table is a
    // deliberate change here rather than an unnoticed one.
    expect(tables.map((row) => row.table_name)).toEqual([
      "ekklesia_core_account",
      // Account status (migration 0019, ADR 0088): one row per deactivated Account.
      "ekklesia_core_account_status",
      "ekklesia_core_authorization_audit",
      "ekklesia_core_dashboard_group",
      "ekklesia_core_dashboard_placement",
      // Device identity is Core's, and deliberately its own tables rather than rows smuggled into
      // the user or grant tables (ADR 0036).
      "ekklesia_core_device",
      "ekklesia_core_device_pairing_request",
      "ekklesia_core_device_permission",
      // Platform encryption (ADR 0081, migration 0028).
      "ekklesia_core_encryption_setup",
      "ekklesia_core_event",
      "ekklesia_core_event_consumer",
      "ekklesia_core_event_deferred_stream",
      "ekklesia_core_event_delivery",
      "ekklesia_core_event_retention_snapshot",
      "ekklesia_core_event_stream",
      "ekklesia_core_grant",
      // The installation identifier the audit chain starts from (ADR 0077, ADR 0080 §6).
      "ekklesia_core_installation",
      // The church's name and branding, one row each (ADR 0102 §9, migration 0025).
      "ekklesia_core_installation_branding",
      "ekklesia_core_installation_identity",
      // The scope types the installed modules declare (ADR 0153 §4, migration 0030).
      "ekklesia_core_installed_scope_type",
      "ekklesia_core_key",
      "ekklesia_core_migrations",
      "ekklesia_core_module_configuration",
      // The module inventory the audit's module records compare with (ADR 0086, task 13).
      "ekklesia_core_module_inventory",
      "ekklesia_core_module_state",
      // Permission records, roles, and assignments (ADR 0076 slice 2, ADR 0087, task 14).
      "ekklesia_core_permission_record",
      "ekklesia_core_platform_owner",
      "ekklesia_core_platform_owner_bootstrap",
      "ekklesia_core_role",
      "ekklesia_core_role_assignment",
      "ekklesia_core_role_permission",
      // The church's rooms, which devices are put in (migration 0032, ADR 0138).
      "ekklesia_core_room",
      // The security audit: records, their recorded function digests, the sealed chain, and the
      // sealer's progress (ADR 0080).
      "ekklesia_core_security_audit",
      "ekklesia_core_security_audit_baseline",
      "ekklesia_core_security_audit_checkpoint",
      "ekklesia_core_security_audit_checkpointer",
      "ekklesia_core_security_audit_function",
      "ekklesia_core_security_audit_link",
      "ekklesia_core_security_audit_sealer",
      "ekklesia_core_session",
      "ekklesia_core_user",
      // A person's own preferences, one typed column each (ADR 0062).
      "ekklesia_core_user_preference",
      "ekklesia_core_verification",
    ]);

    await seedUser(admin, userOneId, "authz-one@example.test");
    await seedUser(admin, userTwoId, "authz-two@example.test");

    const handle = createAuthorizationDrizzleDatabase(database.url);
    close = handle.close;
    store = createAuthorizationStore(handle.db);
    await acceptScopeType(handle.db, [permission, "calendar.events.archive"], "calendar-event");
  });

  it("creates a grant and finds it as active for the matching user, permission, and scope", async () => {
    const grant = await store.createGrant({
      actor,
      permission,
      scope,
      sourceKind: "explicit",
      userId: userOneId,
    });

    expect(grant.userId).toBe(userOneId);
    expect(grant.permission).toBe(permission);
    expect(grant.scope).toBe(scope);
    expect(grant.sourceKind).toBe("explicit");
    expect(grant.revokedAt).toBeUndefined();

    const active = await store.hasActiveGrant({
      now: new Date(),
      permission,
      scope,
      userId: userOneId,
    });
    expect(active).toBe(true);
  });

  it("does not find the grant for a different user, a different permission, or a different scope", async () => {
    expect(
      await store.hasActiveGrant({ now: new Date(), permission, scope, userId: userTwoId }),
    ).toBe(false);
    expect(
      await store.hasActiveGrant({
        now: new Date(),
        permission: parsePermissionId("calendar.events.write"),
        scope,
        userId: userOneId,
      }),
    ).toBe(false);
    expect(
      await store.hasActiveGrant({
        now: new Date(),
        permission,
        scope: parseAuthorizationScope("calendar-event:456"),
        userId: userOneId,
      }),
    ).toBe(false);
  });

  it("never lets the scoped grant satisfy an unscoped request", async () => {
    const active = await store.hasActiveGrant({ now: new Date(), permission, userId: userOneId });
    expect(active).toBe(false);
  });

  it("lets an unscoped grant satisfy both unscoped and scoped requests for the same permission", async () => {
    const unscopedPermission = parsePermissionId("calendar.events.list");
    // A relationship grant, as its module writes one: the store's lookup counts it too.
    await seedRelationshipGrant(admin, {
      account: userOneId,
      moduleId: "calendar",
      permission: unscopedPermission,
      sourceRef: "volunteer:42",
    });

    expect(
      await store.hasActiveGrant({
        now: new Date(),
        permission: unscopedPermission,
        userId: userOneId,
      }),
    ).toBe(true);
    expect(
      await store.hasActiveGrant({
        now: new Date(),
        permission: unscopedPermission,
        scope: parseAuthorizationScope("anything-at-all"),
        userId: userOneId,
      }),
    ).toBe(true);
  });

  it("records exactly one atomic audit entry for the grant it just created", async () => {
    const rows = await safeQuery<{
      action: string;
      actor_id: string | null;
      actor_type: string;
      permission_id: string | null;
      scope: string | null;
      subject_user_id: string;
    }>(
      admin,
      `select action, actor_id, actor_type, permission_id, scope, subject_user_id
       from ${AUTHORIZATION_AUDIT}
       where subject_user_id = $1 and permission_id = $2`,
      [userOneId, permission],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "grant.create",
      actor_id: userTwoId,
      actor_type: "user",
      permission_id: permission,
      scope,
      subject_user_id: userOneId,
    });
  });

  it("refuses to create a grant that is already expired on arrival", async () => {
    // The store no longer accepts a past expiration at all: such a grant is dead the moment it is
    // written, which is never what a caller meant. This is validated before any transaction opens.
    let captured: unknown;
    try {
      await store.createGrant({
        actor,
        expiresAt: new Date(Date.now() - 1_000),
        permission: parsePermissionId("calendar.events.export"),
        sourceKind: "explicit",
        userId: userOneId,
      });
    } catch (error) {
      captured = error;
    }
    expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_EXPIRATION_INVALID" });
    expect(
      await safeQuery(admin, `select id from "ekklesia_core_grant" where permission_id = $1`, [
        "calendar.events.export",
      ]),
    ).toHaveLength(0);
  });

  it("denies a grant once its expiry has passed, evaluated against a real elapsed instant", async () => {
    const expiringPermission = parsePermissionId("calendar.events.expiring");
    const expiresAt = new Date(Date.now() + 60_000);
    await store.createGrant({
      actor,
      expiresAt,
      permission: expiringPermission,
      sourceKind: "explicit",
      userId: userOneId,
    });

    // Deterministic rather than sleeping: the read port evaluates expiration against the instant
    // it is given, so advancing that instant past the stored expiry is a real elapsed-time check.
    expect(
      await store.hasActiveGrant({
        now: new Date(expiresAt.getTime() - 1_000),
        permission: expiringPermission,
        userId: userOneId,
      }),
    ).toBe(true);
    expect(
      await store.hasActiveGrant({
        now: new Date(expiresAt.getTime() + 1_000),
        permission: expiringPermission,
        userId: userOneId,
      }),
    ).toBe(false);
  });

  it("allows a grant that has not yet expired", async () => {
    const notYetExpiredPermission = parsePermissionId("calendar.events.import");
    const future = new Date(Date.now() + 86_400_000);
    await store.createGrant({
      actor,
      expiresAt: future,
      permission: notYetExpiredPermission,
      sourceKind: "explicit",
      userId: userOneId,
    });

    const active = await store.hasActiveGrant({
      now: new Date(),
      permission: notYetExpiredPermission,
      userId: userOneId,
    });
    expect(active).toBe(true);
  });

  const revocablePermission = parsePermissionId("calendar.events.delete");
  let revocableGrantId: GrantId;

  it("revokes an active grant, records the revocation audit entry, and stops it authorizing", async () => {
    const grant = await store.createGrant({
      actor,
      permission: revocablePermission,
      sourceKind: "explicit",
      userId: userOneId,
    });
    revocableGrantId = grant.id;

    await store.revokeGrant({ actor, grantId: grant.id });

    const active = await store.hasActiveGrant({
      now: new Date(),
      permission: revocablePermission,
      userId: userOneId,
    });
    expect(active).toBe(false);

    const audit = await safeQuery<{ action: string }>(
      admin,
      `select action from ${AUTHORIZATION_AUDIT} where grant_id = $1 order by created_at`,
      [revocableGrantId],
    );
    expect(audit.map((row) => row.action)).toEqual(["grant.create", "grant.revoke"]);
  });

  it("refuses to revoke an already-revoked grant a second time", async () => {
    let captured: unknown;
    try {
      await store.revokeGrant({ actor, grantId: revocableGrantId });
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(AuthorizationStoreError);
    expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });
  });

  it("refuses a scope longer than the grant's record holds, before writing anything (#253)", async () => {
    const refusedPermission = parsePermissionId("calendar.events.archive");
    const tooLong = `calendar-event:${"x".repeat(186)}` as AuthorizationScope; // 201 characters
    expect(tooLong).toHaveLength(201);
    let captured: unknown;
    try {
      await store.createGrant({
        actor,
        permission: refusedPermission,
        scope: tooLong,
        sourceKind: "explicit",
        userId: userOneId,
      });
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(AuthorizationStoreError);
    expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_SCOPE_INVALID" });
    expect(
      await safeQuery(admin, `select id from "ekklesia_core_grant" where permission_id = $1`, [
        refusedPermission,
      ]),
    ).toHaveLength(0);
    expect(
      await safeQuery(
        admin,
        `select id from ${AUTHORIZATION_AUDIT} where permission_id = $1 and action like 'grant.%'`,
        [refusedPermission],
      ),
    ).toHaveLength(0);
    // Exactly as long as a record holds: granted, and recorded.
    const longest = `calendar-event:${"x".repeat(185)}` as AuthorizationScope;
    expect(longest).toHaveLength(200);
    const granted = await store.createGrant({
      actor,
      permission: refusedPermission,
      scope: longest,
      sourceKind: "explicit",
      userId: userOneId,
    });
    expect(granted.scope).toBe(longest);
    await store.revokeGrant({ actor, grantId: granted.id, sourceKind: "explicit" });

    // Measured as the record's envelope measures it, in UTF-16 code units: an astral character
    // counts twice. 201 units are 200 characters, which the database column would hold but the
    // envelope refuses, so the store refuses them too; 200 units are granted and recorded.
    const astral = "\u{1F600}";
    const envelopeTakes = (scope: string) => {
      try {
        buildSecurityAuditEnvelope({
          action: "grant.create",
          actor: { id: "u_admin", kind: "account" },
          permissionId: refusedPermission,
          scope,
          subjectAccountId: userOneId,
          targetId: "00000000-0000-4000-8000-000000000001",
        });
        return true;
      } catch {
        return false;
      }
    };
    const astralTooLong = `calendar-event:${"x".repeat(184)}${astral}`;
    const astralLongest = `calendar-event:${"x".repeat(183)}${astral}`;
    expect([astralTooLong.length, [...astralTooLong].length]).toEqual([201, 200]);
    expect([astralLongest.length, [...astralLongest].length]).toEqual([200, 199]);
    expect(envelopeTakes(astralTooLong)).toBe(false);
    expect(envelopeTakes(astralLongest)).toBe(true);
    let astralCaptured: unknown;
    try {
      await store.createGrant({
        actor,
        permission: refusedPermission,
        scope: astralTooLong as AuthorizationScope,
        sourceKind: "explicit",
        userId: userOneId,
      });
    } catch (error) {
      astralCaptured = error;
    }
    expect(astralCaptured).toMatchObject({ code: "AUTHORIZATION_GRANT_SCOPE_INVALID" });
    const astralGranted = await store.createGrant({
      actor,
      permission: refusedPermission,
      scope: astralLongest as AuthorizationScope,
      sourceKind: "explicit",
      userId: userOneId,
    });
    expect(astralGranted.scope).toBe(astralLongest);
    await store.revokeGrant({ actor, grantId: astralGranted.id, sourceKind: "explicit" });
  });

  it("rolls back the whole grant-plus-audit transaction when the audit write violates a real constraint", async () => {
    const doomedPermission = parsePermissionId("calendar.events.archive");
    // Force the grant.create record to violate a real constraint: the audit action CHECK permits
    // only the known actions, so a temporary trigger that rewrites the action makes the record's
    // insert fail after the grant's own insert, in the same transaction. The trigger is DDL, so the
    // owner role creates and removes it; the store under test still runs as the runtime role (ADR
    // 0084).
    const fixtureOwner = await openAdministrativeClient(ownerUrlFor(database.url));
    await safeQuery(
      fixtureOwner,
      `create function ekklesia_test_break_grant_record() returns trigger as $$
         begin new.action := 'NOT A VALID ACTION'; return new; end;
       $$ language plpgsql`,
    );
    await safeQuery(
      fixtureOwner,
      `create trigger ekklesia_test_break_grant_record_trigger before insert on "ekklesia_core_security_audit"
       for each row execute function ekklesia_test_break_grant_record()`,
    );
    let captured: unknown;
    try {
      await store.createGrant({
        actor,
        permission: doomedPermission,
        scope: "calendar-event:doomed" as AuthorizationScope,
        sourceKind: "explicit",
        userId: userOneId,
      });
    } catch (error) {
      captured = error;
    } finally {
      await safeQuery(
        fixtureOwner,
        `drop trigger ekklesia_test_break_grant_record_trigger on "ekklesia_core_security_audit"`,
      );
      await safeQuery(fixtureOwner, "drop function ekklesia_test_break_grant_record()");
      await fixtureOwner.end();
    }

    expect(captured).toBeInstanceOf(AuthorizationStoreError);
    expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_CREATE_FAILED" });

    const orphanedGrants = await safeQuery(
      admin,
      `select id from "ekklesia_core_grant" where permission_id = $1 and scope = 'calendar-event:doomed'`,
      [doomedPermission],
    );
    expect(orphanedGrants).toHaveLength(0);
    // The grant's own record; the seeded permission record has its own, and is not the grant's.
    const orphanedAudit = await safeQuery(
      admin,
      `select id from ${AUTHORIZATION_AUDIT} where permission_id = $1 and action like 'grant.%' and scope = 'calendar-event:doomed'`,
      [doomedPermission],
    );
    expect(orphanedAudit).toHaveLength(0);
  });

  it("is not a platform owner before ever being granted ownership", async () => {
    expect(await store.isActivePlatformOwner(userOneId)).toBe(false);
  });

  it("grants, records the audit entry for, and looks up platform-owner authority", async () => {
    await store.grantPlatformOwner(userOneId, actor);

    expect(await store.isActivePlatformOwner(userOneId)).toBe(true);
    expect(await store.isActivePlatformOwner(userTwoId)).toBe(false);

    const audit = await safeQuery<{ action: string; subject_user_id: string }>(
      admin,
      `select action, subject_user_id from ${AUTHORIZATION_AUDIT} where action = 'platform_owner.grant'`,
    );
    expect(audit).toEqual([{ action: "platform_owner.grant", subject_user_id: userOneId }]);
  });

  it("revokes platform-owner authority, records the audit entry, and stops future lookups from succeeding", async () => {
    await store.revokePlatformOwner(userOneId, actor);

    expect(await store.isActivePlatformOwner(userOneId)).toBe(false);

    const audit = await safeQuery<{ action: string }>(
      admin,
      `select action from ${AUTHORIZATION_AUDIT} where action = 'platform_owner.revoke'`,
    );
    expect(audit).toHaveLength(1);
  });

  it("refuses to revoke platform-owner authority a user never held (or already lost)", async () => {
    let captured: unknown;
    try {
      await store.revokePlatformOwner(userTwoId, actor);
    } catch (error) {
      captured = error;
    }
    expect(captured).toBeInstanceOf(AuthorizationStoreError);
    expect(captured).toMatchObject({ code: "AUTHORIZATION_PLATFORM_OWNER_NOT_FOUND" });
  });

  it("re-grants platform-owner authority after a revocation (upsert), reactivating rather than duplicating the row", async () => {
    await store.grantPlatformOwner(userOneId, SYSTEM_ACTOR);
    expect(await store.isActivePlatformOwner(userOneId)).toBe(true);

    const rows = await safeQuery(
      admin,
      `select user_id from "ekklesia_core_platform_owner" where user_id = $1`,
      [userOneId],
    );
    expect(rows).toHaveLength(1);
  });

  it("holds no platform-owner authority for a deactivated Account, and keeps its owner record as history (ADR 0100, step 273a)", async () => {
    expect(await store.isActivePlatformOwner(userOneId)).toBe(true);
    // A second owner, because the last active owner can't be deactivated (ADR 0088).
    await store.grantPlatformOwner(userTwoId, SYSTEM_ACTOR);
    // Account status changes as the owner role, as the host command does (ADR 0088 §1).
    const statusOwner = await openAdministrativeClient(ownerUrlFor(database.url));
    await deactivateAccount(statusOwner, { accountId: userOneId, actor: { kind: "operator" } });
    try {
      // The regression: the Account directory's gate asked only for the owner row, so a deactivated
      // owner, reached through a confused session, kept its authority (#273).
      expect(await store.isActivePlatformOwner(userOneId)).toBe(false);
      const record = await safeQuery(
        admin,
        `select user_id from "ekklesia_core_platform_owner" where user_id = $1 and revoked_at is null`,
        [userOneId],
      );
      expect(record).toHaveLength(1);
    } finally {
      await reactivateAccount(statusOwner, { accountId: userOneId, actor: { kind: "operator" } });
      await safeEnd(statusOwner);
      await store.revokePlatformOwner(userTwoId, SYSTEM_ACTOR);
    }
    expect(await store.isActivePlatformOwner(userOneId)).toBe(true);
    expect(await store.isActivePlatformOwner(userTwoId)).toBe(false);
  });

  it("reports a stored grant as exactly its own Account's, never another's (ADR 0100, steps 273a and 273b)", async () => {
    // U+00A0 followed by userOne's identifier: the contract before 273b trimmed it to userOne. 273a's
    // read failed closed; 273b's exact contract reads it as its own Account's grant.
    const lookalike = `${String.fromCodePoint(0xa0)}${userOneId}`;
    // An Account an earlier release created: outside migration 0024's creation rule.
    await asAccountsCreatedBefore0024(ownerUrlFor(database.url), (client) =>
      seedUser(client as Client, lookalike, "authz-lookalike@example.test"),
    );
    const inserted = await safeQuery<{ id: string }>(
      admin,
      `insert into "ekklesia_core_grant"
         (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id)
       values ($1, $2, null, 'explicit', null, 'user', $3) returning id`,
      [lookalike, permission, userTwoId],
    );
    const grantId = parseGrantId(inserted[0]?.id as string);
    const read = await store.getGrant(grantId);
    expect(read?.userId).toBe(lookalike);
    expect(read?.userId).not.toBe(userOneId);
    // userOne's own listing never holds the lookalike's row; the lookalike's holds exactly it.
    const page = await store.listGrantsForUser(userOneId, { limit: 100 });
    expect(page.grants.map((grant) => grant.id)).not.toContain(grantId);
    expect(page.grants.every((grant) => grant.userId === userOneId)).toBe(true);
    const own = await store.listGrantsForUser(parseEkklesiaUserId(lookalike), { limit: 100 });
    expect(own.grants.map((grant) => [grant.id, grant.userId])).toEqual([[grantId, lookalike]]);
    // Nothing was changed by the reads.
    const rows = await safeQuery<{ user_id: string; revoked_at: Date | null }>(
      admin,
      `select user_id, revoked_at from "ekklesia_core_grant" where id = $1`,
      [grantId],
    );
    expect(rows).toEqual([{ revoked_at: null, user_id: lookalike }]);
  });

  it("shuts down cleanly", async () => {
    await close();
    await safeEnd(admin);
    await dropDatabase(database.name);
  });
});

describe.sequential("live Core authorization store — no automatic migration", () => {
  it("creates no authorization tables merely by constructing the database, the store, or an evaluator against an unmigrated database", async () => {
    const database = await createDisposableDatabase("unmigrated");
    try {
      const { db, close } = createAuthorizationDrizzleDatabase(database.url);
      const store = createAuthorizationStore(db);
      expect(store).toBeDefined();
      await close();

      const admin = await openAdministrativeClient(database.url);
      try {
        const tables = await safeQuery(
          admin,
          `select table_name from information_schema.tables where table_schema = 'public'`,
        );
        expect(tables).toHaveLength(0);
      } finally {
        await safeEnd(admin);
      }
    } finally {
      await dropDatabase(database.name);
    }
  });
});

/**
 * Pass 3 grant-integrity scenarios, all against real PostgreSQL because every property under test
 * is a database-concurrency or database-constraint property that a fake cannot establish.
 *
 * The administrative client each scenario uses (`openAdministrativeClient`) is **test-only
 * provisioning and inspection infrastructure**: it seeds users, plants legacy duplicate rows that
 * the production store would now refuse to create, and reads back the resulting state. It is never
 * an API pool or a runtime connection, and it is closed in `afterAll` along with its disposable
 * database.
 */
describe.sequential("live Core authorization store — grant equivalence and revocation", () => {
  let database: { name: string; url: string };
  let admin: Client;
  let store: ReturnType<typeof createAuthorizationStore>;
  let close: () => Promise<void>;

  const subject = parseEkklesiaUserId("equiv_subject");
  const other = parseEkklesiaUserId("equiv_other");
  const actor = createUserActor("equiv_other");
  const permission = parsePermissionId("calendar.events.read");

  async function effectiveCount(userId: string, permissionId: string): Promise<number> {
    const rows = await safeQuery<{ n: string }>(
      admin,
      `select count(*)::int as n from "ekklesia_core_grant"
       where user_id = $1 and permission_id = $2 and revoked_at is null
         and (expires_at is null or expires_at > now())`,
      [userId, permissionId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  it("prepares a disposable database with the three Core migrations applied", async () => {
    database = await createDisposableDatabase("equivalence");
    await applyCoreMigrations(database.url);
    admin = await openAdministrativeClient(database.url);
    await seedUser(admin, subject, "equiv-subject@example.test");
    await seedUser(admin, other, "equiv-other@example.test");
    const handle = createAuthorizationDrizzleDatabase(database.url);
    close = handle.close;
    store = createAuthorizationStore(handle.db);
    await acceptScopeType(handle.db, [permission], "calendar-event");
    expect(await effectiveCount(subject, permission)).toBe(0);
  });

  it("creates the first unscoped explicit grant and writes exactly one create audit row", async () => {
    const grant = await store.createGrant({
      actor,
      permission,
      sourceKind: "explicit",
      userId: subject,
    });

    expect(grant.scope).toBeUndefined();
    const audit = await safeQuery<{ action: string }>(
      admin,
      `select action from ${AUTHORIZATION_AUDIT} where grant_id = $1`,
      [grant.id],
    );
    expect(audit.map((row) => row.action)).toEqual(["grant.create"]);
  });

  it("refuses a sequential equivalent creation, leaving no second grant and no second audit row", async () => {
    const auditBefore = await safeQuery(
      admin,
      `select id from ${AUTHORIZATION_AUDIT} where subject_user_id = $1 and permission_id = $2`,
      [subject, permission],
    );

    let captured: unknown;
    try {
      await store.createGrant({ actor, permission, sourceKind: "explicit", userId: subject });
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(AuthorizationStoreError);
    expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_ALREADY_EXISTS" });
    expect(await effectiveCount(subject, permission)).toBe(1);
    const auditAfter = await safeQuery(
      admin,
      `select id from ${AUTHORIZATION_AUDIT} where subject_user_id = $1 and permission_id = $2`,
      [subject, permission],
    );
    expect(auditAfter).toHaveLength(auditBefore.length);
  });

  it("a differing expiration does not make an otherwise identical issuance distinct", async () => {
    let captured: unknown;
    try {
      await store.createGrant({
        actor,
        expiresAt: new Date(Date.now() + 3_600_000),
        permission,
        sourceKind: "explicit",
        userId: subject,
      });
    } catch (error) {
      captured = error;
    }
    expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_ALREADY_EXISTS" });
    expect(await effectiveCount(subject, permission)).toBe(1);
  });

  it("a different subject, permission, scope, source kind, or source reference is not equivalent", async () => {
    const distinct = [
      { permission, sourceKind: "explicit" as const, userId: other },
      {
        permission: parsePermissionId("calendar.events.write"),
        sourceKind: "explicit" as const,
        userId: subject,
      },
      {
        permission,
        scope: parseAuthorizationScope("calendar-event:1"),
        sourceKind: "explicit" as const,
        userId: subject,
      },
    ];
    for (const input of distinct) {
      const grant = await store.createGrant({ actor, ...input });
      expect(grant.id).toBeDefined();
    }
    // A relationship grant of the same subject and permission, as its module writes one (the store
    // itself refuses that source kind): not equivalent to an explicit one, before or after.
    await seedRelationshipGrant(admin, {
      account: subject,
      moduleId: "calendar",
      permission,
      sourceRef: "roster:7",
    });
    // A second issuance of one of those distinct tuples is itself a duplicate.
    let captured: unknown;
    try {
      await store.createGrant({
        actor,
        permission,
        scope: parseAuthorizationScope("calendar-event:1"),
        sourceKind: "explicit",
        userId: subject,
      });
    } catch (error) {
      captured = error;
    }
    expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_ALREADY_EXISTS" });
  });

  it("refuses the relationship source kind, writing nothing: only its module creates one (ADR 0096 §4)", async () => {
    const before = await effectiveCount(subject, "calendar.events.relationship-only");
    for (const sourceRef of [undefined, "calendar:roster:8"]) {
      let captured: unknown;
      try {
        await store.createGrant({
          actor,
          permission: parsePermissionId("calendar.events.relationship-only"),
          sourceKind: "relationship",
          ...(sourceRef === undefined ? {} : { sourceRef }),
          userId: subject,
        });
      } catch (error) {
        captured = error;
      }
      expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_SOURCE_KIND_INVALID" });
    }
    expect(await effectiveCount(subject, "calendar.events.relationship-only")).toBe(before);
    // Nor is a relationship grant's expiry changed, by any caller: its module ends it.
    const relationship = await seedRelationshipGrant(admin, {
      account: subject,
      moduleId: "calendar",
      permission: "calendar.events.relationship-only",
      sourceRef: "roster:9",
    });
    let changed: unknown;
    try {
      await store.changeGrantExpiry({
        actor,
        expiresAt: new Date(Date.now() + 86_400_000),
        grantId: relationship,
      });
    } catch (error) {
      changed = error;
    }
    expect(changed).toMatchObject({ code: "AUTHORIZATION_GRANT_SOURCE_KIND_INVALID" });
    const [row] = await safeQuery<{ expires_at: Date | null }>(
      admin,
      `select expires_at from "ekklesia_core_grant" where id = $1`,
      [relationship],
    );
    expect(row?.expires_at).toBeNull();
  });

  it("serializes concurrent equivalent creations to exactly one grant and one conflict", async () => {
    const concurrentPermission = parsePermissionId("calendar.events.concurrent");
    // Six genuinely concurrent transactions against the same tuple. The transaction-scoped
    // advisory lock is what makes this deterministic: no sleeps, no retries, no process-local
    // mutex — a second API process would be serialized identically.
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        store.createGrant({
          actor,
          permission: concurrentPermission,
          sourceKind: "explicit",
          userId: subject,
        }),
      ),
    );

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(5);
    for (const result of rejected) {
      expect((result as PromiseRejectedResult).reason).toMatchObject({
        code: "AUTHORIZATION_GRANT_ALREADY_EXISTS",
      });
    }
    expect(await effectiveCount(subject, concurrentPermission)).toBe(1);
    const audit = await safeQuery(
      admin,
      `select id from ${AUTHORIZATION_AUDIT}
       where subject_user_id = $1 and permission_id = $2 and action = 'grant.create'`,
      [subject, concurrentPermission],
    );
    expect(audit).toHaveLength(1);
  });

  it("allows a fresh issuance once the previous equivalent is revoked, and again once one expires", async () => {
    const cyclePermission = parsePermissionId("calendar.events.cycle");
    const first = await store.createGrant({
      actor,
      permission: cyclePermission,
      sourceKind: "explicit",
      userId: subject,
    });
    await store.revokeGrant({ actor, grantId: first.id, sourceKind: "explicit" });

    // Revoked equivalents do not block a new issuance.
    const second = await store.createGrant({
      actor,
      expiresAt: new Date(Date.now() + 60_000),
      permission: cyclePermission,
      sourceKind: "explicit",
      userId: subject,
    });
    expect(second.id).not.toBe(first.id);

    // Force the second grant past its expiry through the administrative client, which is the only
    // deterministic way to observe "expired equivalent" without sleeping.
    await safeQuery(
      admin,
      `update "ekklesia_core_grant" set expires_at = now() - interval '1 second' where id = $1`,
      [second.id],
    );
    const third = await store.createGrant({
      actor,
      permission: cyclePermission,
      sourceKind: "explicit",
      userId: subject,
    });
    expect(third.id).not.toBe(second.id);
    expect(await effectiveCount(subject, cyclePermission)).toBe(1);
  });

  it("one revocation revokes every unrevoked equivalent, audits each by its own id, and leaves nothing authorizing", async () => {
    const legacyPermission = parsePermissionId("calendar.events.legacy");
    // Plant the exact state the old store could produce: several equivalent issuances, including
    // one already expired but never revoked, plus two deliberately non-equivalent neighbours.
    const legacyIds: string[] = [];
    for (const expires of ["null", "now() + interval '1 hour'", "now() - interval '1 hour'"]) {
      const rows = await safeQuery<{ id: string }>(
        admin,
        `insert into "ekklesia_core_grant"
           (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id, expires_at)
         values ($1, $2, null, 'explicit', null, 'user', $3, ${expires}) returning id`,
        [subject, legacyPermission, other],
      );
      legacyIds.push(rows[0]?.id as string);
    }
    const scopedNeighbour = await safeQuery<{ id: string }>(
      admin,
      `insert into "ekklesia_core_grant"
         (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id)
       values ($1, $2, 'calendar-event:9', 'explicit', null, 'user', $3) returning id`,
      [subject, legacyPermission, other],
    );
    // Deliberately on its own permission: an unscoped relationship grant for `legacyPermission`
    // would legitimately keep authorizing after this revocation (it is a different equivalence
    // tuple), which would make the "nothing authorizes" assertion below meaningless rather than
    // wrong. The scoped neighbour above stays on the same permission because a scoped grant never
    // satisfies an unscoped check.
    const relationshipNeighbour = await safeQuery<{ id: string }>(
      admin,
      `insert into "ekklesia_core_grant"
         (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id)
       values ($1, 'calendar.events.legacyrel', null, 'relationship', 'roster:9', 'user', $2) returning id`,
      [subject, other],
    );
    expect(await effectiveCount(subject, legacyPermission)).toBe(3);

    await store.revokeGrant({
      actor,
      grantId: parseGrantId(legacyIds[0] as string),
      sourceKind: "explicit",
    });

    const revoked = await safeQuery<{ id: string; revoked_at: Date | null }>(
      admin,
      `select id, revoked_at from "ekklesia_core_grant" where id = any($1::uuid[])`,
      [legacyIds],
    );
    // Every unrevoked equivalent, including the expired-but-unrevoked one, is now revoked.
    expect(revoked.every((row) => row.revoked_at !== null)).toBe(true);

    const auditRows = await safeQuery<{ grant_id: string }>(
      admin,
      `select grant_id from ${AUTHORIZATION_AUDIT}
       where action = 'grant.revoke' and grant_id = any($1::uuid[])`,
      [legacyIds],
    );
    // One audit row per grant actually revoked, each carrying that row's own id.
    expect(auditRows).toHaveLength(legacyIds.length);
    expect([...new Set(auditRows.map((row) => row.grant_id))].sort()).toEqual(
      [...legacyIds].sort(),
    );

    // Differently scoped and differently sourced grants are untouched.
    const untouched = await safeQuery<{ revoked_at: Date | null }>(
      admin,
      `select revoked_at from "ekklesia_core_grant" where id = any($1::uuid[])`,
      [[scopedNeighbour[0]?.id, relationshipNeighbour[0]?.id]],
    );
    expect(untouched.every((row) => row.revoked_at === null)).toBe(true);

    // No equivalent issuance continues authorizing the user.
    expect(
      await store.hasActiveGrant({
        now: new Date(),
        permission: legacyPermission,
        userId: subject,
      }),
    ).toBe(false);
  });

  it("serializes a concurrent create and revoke on the same tuple without leaving an unexplained duplicate", async () => {
    const racePermission = parsePermissionId("calendar.events.race");
    const seed = await store.createGrant({
      actor,
      permission: racePermission,
      sourceKind: "explicit",
      userId: subject,
    });

    const [revokeResult, createResult] = await Promise.allSettled([
      store.revokeGrant({ actor, grantId: seed.id, sourceKind: "explicit" }),
      store.createGrant({
        actor,
        permission: racePermission,
        sourceKind: "explicit",
        userId: subject,
      }),
    ]);

    // Whichever order the two transactions serialize in, the end state is consistent with that
    // order: either the create lost to an effective equivalent (0 effective), or it ran after the
    // revoke (1 effective). Two effective equivalents is the state this pass makes impossible.
    expect(revokeResult.status).toBe("fulfilled");
    const effective = await effectiveCount(subject, racePermission);
    expect(effective).toBeLessThanOrEqual(1);
    if (createResult.status === "rejected") {
      expect(createResult.reason).toMatchObject({ code: "AUTHORIZATION_GRANT_ALREADY_EXISTS" });
      expect(effective).toBe(0);
    } else {
      expect(effective).toBe(1);
    }
  });

  it("rolls back every grant and audit change when the multi-row revocation transaction fails", async () => {
    const doomedPermission = parsePermissionId("calendar.events.doomed");
    const rows = await safeQuery<{ id: string }>(
      admin,
      `insert into "ekklesia_core_grant"
         (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id)
       values ($1, $2, null, 'explicit', null, 'user', $3), ($1, $2, null, 'explicit', null, 'user', $3)
       returning id`,
      [subject, doomedPermission, other],
    );
    // Force the audit insert inside the revoke transaction to violate a real constraint: the audit
    // action CHECK only permits the four known actions, so a temporary trigger that rewrites the
    // action makes the whole multi-row revocation fail after the grant updates were staged. The
    // trigger is DDL, so the owner role creates and removes it; the store under test still runs as
    // the runtime role (ADR 0084).
    const fixtureOwner = await openAdministrativeClient(ownerUrlFor(database.url));
    await safeQuery(
      fixtureOwner,
      `create function ekklesia_test_break_audit() returns trigger as $$
         begin new.action := 'NOT A VALID ACTION'; return new; end;
       $$ language plpgsql`,
    );
    await safeQuery(
      fixtureOwner,
      `create trigger ekklesia_test_break_audit_trigger before insert on "ekklesia_core_security_audit"
       for each row execute function ekklesia_test_break_audit()`,
    );
    try {
      let captured: unknown;
      try {
        await store.revokeGrant({
          actor,
          grantId: parseGrantId(rows[0]?.id as string),
          sourceKind: "explicit",
        });
      } catch (error) {
        captured = error;
      }
      expect(captured).toMatchObject({ code: "AUTHORIZATION_GRANT_REVOKE_FAILED" });

      const after = await safeQuery<{ revoked_at: Date | null }>(
        admin,
        `select revoked_at from "ekklesia_core_grant" where id = any($1::uuid[])`,
        [rows.map((row) => row.id)],
      );
      expect(after.every((row) => row.revoked_at === null)).toBe(true);
      const audit = await safeQuery(
        admin,
        `select id from ${AUTHORIZATION_AUDIT} where permission_id = $1`,
        [doomedPermission],
      );
      expect(audit).toHaveLength(0);
    } finally {
      // Always restored, even when an assertion above fails.
      await safeQuery(
        fixtureOwner,
        `drop trigger if exists ekklesia_test_break_audit_trigger on "ekklesia_core_security_audit"`,
      );
      await safeQuery(fixtureOwner, `drop function if exists ekklesia_test_break_audit()`);
      await safeEnd(fixtureOwner);
    }
  });

  it("reports duplicate conflict, not-found, and infrastructure failure as three distinct sanitized outcomes", async () => {
    const codes: string[] = [];
    try {
      await store.createGrant({ actor, permission, sourceKind: "explicit", userId: subject });
    } catch (error) {
      codes.push((error as AuthorizationStoreError).code);
    }
    try {
      await store.revokeGrant({
        actor,
        grantId: parseGrantId("00000000-0000-4000-8000-000000000000"),
        sourceKind: "explicit",
      });
    } catch (error) {
      codes.push((error as AuthorizationStoreError).code);
    }
    await close();
    try {
      await store.hasActiveGrant({ now: new Date(), permission, userId: subject });
    } catch (error) {
      codes.push((error as AuthorizationStoreError).code);
    }

    expect(codes).toEqual([
      "AUTHORIZATION_GRANT_ALREADY_EXISTS",
      "AUTHORIZATION_GRANT_NOT_FOUND",
      "AUTHORIZATION_GRANT_LOOKUP_FAILED",
    ]);
    await safeEnd(admin);
  });
});

describe.sequential("live Core authorization store — bounded keyset pagination", () => {
  let database: { name: string; url: string };
  let admin: Client;
  let store: ReturnType<typeof createAuthorizationStore>;
  let close: () => Promise<void>;

  const subject = parseEkklesiaUserId("page_subject");

  it("seeds explicit and relationship grants, including several sharing one created_at", async () => {
    database = await createDisposableDatabase("pagination");
    await applyCoreMigrations(database.url);
    admin = await openAdministrativeClient(database.url);
    await seedUser(admin, subject, "page-subject@example.test");
    const handle = createAuthorizationDrizzleDatabase(database.url);
    close = handle.close;
    store = createAuthorizationStore(handle.db);

    // Seven explicit grants all sharing one identical `created_at`, which is exactly the case a
    // timestamp-only keyset boundary would skip or repeat, plus relationship grants that must
    // never appear on any page.
    await safeQuery(
      admin,
      `insert into "ekklesia_core_grant"
         (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id, created_at)
       select $1, 'calendar.events.p' || generation, null, 'explicit', null, 'user', $1,
              timestamptz '2026-01-01 00:00:00Z'
       from generate_series(1, 7) as generation`,
      [subject],
    );
    await safeQuery(
      admin,
      `insert into "ekklesia_core_grant"
         (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id, created_at)
       select $1, 'calendar.events.r' || generation, null, 'relationship', 'roster:' || generation, 'user', $1,
              timestamptz '2026-01-01 00:00:00Z'
       from generate_series(1, 3) as generation`,
      [subject],
    );
    expect(
      await safeQuery(admin, `select id from "ekklesia_core_grant" where user_id = $1`, [subject]),
    ).toHaveLength(10);
  });

  it("traverses every explicit grant exactly once across pages, excluding relationship grants", async () => {
    const seen: string[] = [];
    let after: { createdAt: Date; id: GrantId } | undefined;
    let pages = 0;
    for (;;) {
      const page = await store.listGrantsForUser(subject, {
        ...(after === undefined ? {} : { after }),
        limit: 3,
        sourceKind: "explicit",
      });
      pages += 1;
      seen.push(...page.grants.map((grant) => grant.id));
      expect(page.grants.every((grant) => grant.sourceKind === "explicit")).toBe(true);
      if (page.nextBoundary === undefined) {
        expect(page.grants.length).toBeLessThanOrEqual(3);
        break;
      }
      after = page.nextBoundary;
      expect(pages).toBeLessThan(10);
    }

    // 7 explicit rows at limit 3 → pages of 3, 3, 1. No duplicates, no omissions, deterministic
    // despite every row sharing one created_at.
    expect(pages).toBe(3);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    // Ordering is created_at DESC, id DESC — with equal timestamps that is a pure descending id
    // sort, which is exactly what makes traversal total and repeatable.
    expect([...seen].sort().reverse()).toEqual(seen);
  });

  it("honours the 1 and 100 boundaries and rejects anything outside them", async () => {
    expect(
      (await store.listGrantsForUser(subject, { limit: 1, sourceKind: "explicit" })).grants,
    ).toHaveLength(1);
    const all = await store.listGrantsForUser(subject, { limit: 100, sourceKind: "explicit" });
    expect(all.grants).toHaveLength(7);
    expect(all.nextBoundary).toBeUndefined();
    for (const limit of [0, 101, -1, 1.5]) {
      await expect(store.listGrantsForUser(subject, { limit })).rejects.toMatchObject({
        code: "AUTHORIZATION_GRANT_LIMIT_INVALID",
      });
    }
    await close();
    await safeEnd(admin);
  });
});

/**
 * A revocation must never succeed by revoking a *replacement* grant it never addressed.
 *
 * `revokeGrant` discovers the addressed grant's equivalence tuple before taking that tuple's
 * advisory lock, because the tuple columns are immutable once written. The all-equivalent update
 * that follows matches on the tuple, not on the addressed id — so without an under-lock
 * revalidation of the target itself, a revoker that paused between its target read and the lock
 * could wake up after the target was revoked and a fresh equivalent created, and then revoke that
 * replacement while reporting success. No serial order explains that outcome, and it contradicts
 * the rule that an already-revoked target keeps not-found behavior.
 *
 * Reproducing it needs the interleaving forced, not raced: an ordinary `Promise.all` would depend
 * on timing luck. The tuple advisory lock is cooperative, so a test-only connection can hold the
 * exact key the store computes — using the identical SQL expression, not a re-derived constant —
 * while ordinary `UPDATE`/`INSERT` statements proceed normally. That is the same test-only
 * administrative provisioning this suite already uses to seed legacy duplicates and force
 * expirations; no production test hook exists to pause the store.
 */
describe.sequential("live Core authorization store — stale revocation under the equivalence lock", () => {
  /** Bounded, condition-based wait — never an arbitrary sleep. Returns once a backend is genuinely
   * blocked on an advisory lock in this disposable database, which is the only way to know the
   * stale revocation has passed its target read and reached the lock. */
  async function awaitAdvisoryLockWait(client: Client): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const rows = await safeQuery<{ waiting: number }>(
        client,
        `select count(*)::int as waiting
         from pg_locks l
         join pg_stat_activity a on a.pid = l.pid
         where l.locktype = 'advisory'
           and not l.granted
           and a.wait_event_type = 'Lock'
           and a.wait_event = 'advisory'
           and l.database = (select oid from pg_database where datname = current_database())`,
      );
      if (Number(rows[0]?.waiting ?? 0) > 0) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw harnessError("The stale revocation never reached the advisory-lock wait.");
  }

  /** An independent outer deadline, so a regression can never hang the suite. The timer is always
   * cleared, including when the awaited promise rejects. */
  async function withDeadline<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(harnessError("The stale revocation did not settle before its deadline.")),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  it("rejects a revocation whose addressed target was revoked and replaced while it waited for the tuple lock", async () => {
    const database = await createDisposableDatabase("stale_revoke");
    await applyCoreMigrations(database.url);
    const admin = await openAdministrativeClient(database.url);
    const lockHolder = await openAdministrativeClient(database.url);
    const handle = createAuthorizationDrizzleDatabase(database.url);
    let staleSettled: Promise<unknown> | undefined;
    let lockHeld = false;

    try {
      const subject = parseEkklesiaUserId("stale_subject");
      const manager = parseEkklesiaUserId("stale_manager");
      await seedUser(admin, subject, "stale-subject@example.test");
      await seedUser(admin, manager, "stale-manager@example.test");
      const store = createAuthorizationStore(handle.db);
      const actor = createUserActor(manager);
      const permission = parsePermissionId("calendar.events.stale");

      const firstGrant = await store.createGrant({
        actor,
        permission,
        sourceKind: "explicit",
        userId: subject,
      });

      // Hold the exact tuple key the store derives, computed with the identical SQL expression.
      await safeQuery(lockHolder, "begin");
      await safeQuery(
        lockHolder,
        `select pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
           $1::text, $2::text, null::text, 'explicit'::text, null::text
         )::text, 0))`,
        [subject, permission],
      );
      lockHeld = true;

      // The stale revoker reads its target successfully, then blocks on the held lock.
      const stale = store.revokeGrant({ actor, grantId: firstGrant.id, sourceKind: "explicit" });
      staleSettled = stale.then(
        () => ({ status: "fulfilled" as const }),
        (error: unknown) => ({ error, status: "rejected" as const }),
      );
      await awaitAdvisoryLockWait(admin);

      // Committed while the stale revoker waits: the target is revoked and audited, then a fresh
      // equivalent replacement is created — exactly what a concurrent revoker and creator produce.
      await safeQuery(
        admin,
        `update "ekklesia_core_grant"
         set revoked_at = now(), revoked_by_actor_type = 'user', revoked_by_actor_id = $2
         where id = $1`,
        [firstGrant.id, manager],
      );
      await safeQuery(
        admin,
        `select ekklesia_core_security_audit_append(jsonb_build_object(
           'source', 'core', 'category', 'authorization', 'action', 'grant.revoke',
           'actionVersion', 1, 'outcome', 'succeeded', 'retentionClass', 'administrative',
           'actor', jsonb_build_object('kind', 'account', 'id', $1::text),
           'subjectAccountId', $2::text, 'permissionId', $3::text,
           'target', jsonb_build_object('kind', 'grant', 'id', $4::text)))`,
        [manager, subject, permission, firstGrant.id],
      );
      const replacementRows = await safeQuery<{ id: string }>(
        admin,
        `insert into "ekklesia_core_grant"
           (user_id, permission_id, scope, source_kind, source_ref, created_by_actor_type, created_by_actor_id)
         values ($1, $2, null, 'explicit', null, 'user', $3)
         returning id`,
        [subject, permission, manager],
      );
      const replacementId = replacementRows[0]?.id as string;
      expect(replacementId).toBeDefined();

      // Release the cooperative lock and let the stale revoker resume.
      await safeQuery(lockHolder, "commit");
      lockHeld = false;

      const outcome = (await withDeadline(staleSettled, 30_000)) as {
        error?: unknown;
        status: "fulfilled" | "rejected";
      };

      // The addressed target no longer exists in the state it was addressed in.
      expect(outcome.status).toBe("rejected");
      expect(outcome.error).toBeInstanceOf(AuthorizationStoreError);
      expect(outcome.error).toMatchObject({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });

      // The replacement it never addressed is untouched, and no audit row claims otherwise.
      const replacement = await safeQuery<{ revoked_at: Date | null }>(
        admin,
        `select revoked_at from "ekklesia_core_grant" where id = $1`,
        [replacementId],
      );
      expect(replacement[0]?.revoked_at).toBeNull();
      expect(
        await safeQuery(
          admin,
          `select id from ${AUTHORIZATION_AUDIT}
           where action = 'grant.revoke' and grant_id = $1`,
          [replacementId],
        ),
      ).toHaveLength(0);

      // The end state is consistent with a serial order: revoke(G1), create(G2), reject(stale).
      expect(await store.hasActiveGrant({ now: new Date(), permission, userId: subject })).toBe(
        true,
      );
      const effective = await safeQuery<{ n: number }>(
        admin,
        `select count(*)::int as n from "ekklesia_core_grant"
         where user_id = $1 and permission_id = $2 and revoked_at is null`,
        [subject, permission],
      );
      expect(Number(effective[0]?.n)).toBe(1);
      const revokeAudit = await safeQuery<{ grant_id: string }>(
        admin,
        `select grant_id from ${AUTHORIZATION_AUDIT} where action = 'grant.revoke'`,
      );
      expect(revokeAudit.map((row) => row.grant_id)).toEqual([firstGrant.id]);
    } finally {
      // The lock is released first, so a failed assertion above can never leave the stale
      // revocation blocked forever; every client, pool, promise, and database is then cleaned up.
      if (lockHeld) {
        await safeQuery(lockHolder, "rollback").catch(() => undefined);
      }
      if (staleSettled) {
        await withDeadline(staleSettled, 30_000).catch(() => undefined);
      }
      await safeEnd(lockHolder).catch(() => undefined);
      await safeEnd(admin).catch(() => undefined);
      await handle.close().catch(() => undefined);
      await dropDatabase(database.name).catch(() => undefined);
    }
  });
});

describe.sequential("live Core authorization store — expiry changes and suspended permissions (task 17a)", () => {
  let database: { name: string; url: string };
  let admin: Client;
  let owner: Client;
  let store: ReturnType<typeof createAuthorizationStore>;
  let close: () => Promise<void>;

  const subject = parseEkklesiaUserId("expiry_subject");
  const actor = createUserActor("expiry_actor");
  const permission = parsePermissionId("calendar.events.read");
  const DAY = 24 * 60 * 60 * 1000;
  const inDays = (days: number) => new Date(Math.ceil((Date.now() + days * DAY) / 1000) * 1000);

  async function auditOf(grantId: string) {
    return safeQuery<{ action: string; metadata: Record<string, string>; actor_id: string }>(
      admin,
      `select action, metadata, actor_id from "ekklesia_core_security_audit"
        where target_kind = 'grant' and target_id = $1 order by position`,
      [grantId],
    );
  }

  async function unattributedCount(): Promise<number> {
    const rows = await safeQuery<{ n: number }>(
      admin,
      `select count(*)::int as n from "ekklesia_core_security_audit"
        where action = 'database.change.unattributed'`,
    );
    return Number(rows[0]?.n ?? 0);
  }

  it("prepares a disposable database with every Core migration applied", async () => {
    database = await createDisposableDatabase("expiry");
    await applyCoreMigrations(database.url);
    admin = await openAdministrativeClient(database.url);
    owner = await openAdministrativeClient(ownerUrlFor(database.url));
    await seedUser(admin, subject, "expiry-subject@example.test");
    await seedUser(admin, parseEkklesiaUserId("expiry_actor"), "expiry-actor@example.test");
    const handle = createAuthorizationDrizzleDatabase(database.url);
    close = handle.close;
    store = createAuthorizationStore(handle.db);
  });

  it("changes an expiry in place, recorded once as grant.expiry.change and never as an unattributed change", async () => {
    const before = await unattributedCount();
    const created = await store.createGrant({
      actor,
      expiresAt: inDays(1),
      permission,
      sourceKind: "explicit",
      userId: subject,
    });
    // Computed once: a second reading could fall in the next second.
    const tenDays = inDays(10);
    const extended = await store.changeGrantExpiry({
      actor,
      expiresAt: tenDays,
      grantId: created.id,
      sourceKind: "explicit",
    });
    const forever = await store.changeGrantExpiry({ actor, expiresAt: null, grantId: created.id });

    expect(extended.id).toBe(created.id);
    expect(extended.expiresAt?.toISOString()).toBe(tenDays.toISOString());
    expect(forever.expiresAt).toBeUndefined();
    expect(await store.getGrant(created.id)).toMatchObject({ id: created.id, permission });
    const audit = await auditOf(created.id);
    expect(audit.map((row) => row.action)).toEqual([
      "grant.create",
      "grant.expiry.change",
      "grant.expiry.change",
    ]);
    expect(audit[1]?.metadata).toEqual({
      fromExpiresAt: created.expiresAt?.toISOString(),
      toExpiresAt: tenDays.toISOString(),
    });
    expect(audit[2]?.metadata).toEqual({ fromExpiresAt: tenDays.toISOString() });
    expect(audit[1]?.actor_id).toBe("expiry_actor");
    expect(await unattributedCount()).toBe(before);
  });

  it("writes nothing when the expiry does not change", async () => {
    const [grant] = (await store.listGrantsForUser(subject, { limit: 10 })).grants.filter(
      (item) => item.permission === permission,
    );
    const count = (await auditOf(grant?.id as string)).length;
    await store.changeGrantExpiry({ actor, expiresAt: null, grantId: grant?.id as GrantId });
    expect((await auditOf(grant?.id as string)).length).toBe(count);
  });

  it("still captures an expiry written around the store as an unattributed change", async () => {
    const before = await unattributedCount();
    await owner.query(
      `update "ekklesia_core_grant" set expires_at = now() + interval '5 days'
        where user_id = $1 and revoked_at is null`,
      [subject],
    );
    expect(await unattributedCount()).toBe(before + 1);
  });

  it("refuses an unknown, revoked, or wrong-kind grant, and a past expiry, without writing", async () => {
    const created = await store.createGrant({
      actor,
      permission: parsePermissionId("calendar.events.write"),
      sourceKind: "explicit",
      userId: subject,
    });
    const code = async (promise: Promise<unknown>) =>
      promise.then(
        () => "resolved",
        (error: { code?: string }) => error.code,
      );

    expect(
      await code(
        store.changeGrantExpiry({
          actor,
          expiresAt: null,
          grantId: parseGrantId("00000000-0000-4000-8000-000000000000"),
        }),
      ),
    ).toBe("AUTHORIZATION_GRANT_NOT_FOUND");
    expect(
      await code(
        store.changeGrantExpiry({
          actor,
          expiresAt: inDays(3),
          grantId: created.id,
          sourceKind: "relationship",
        }),
      ),
    ).toBe("AUTHORIZATION_GRANT_NOT_FOUND");
    expect(
      await code(
        store.changeGrantExpiry({
          actor,
          expiresAt: new Date(Date.now() - DAY),
          grantId: created.id,
        }),
      ),
    ).toBe("AUTHORIZATION_GRANT_EXPIRATION_INVALID");
    await store.revokeGrant({ actor, grantId: created.id });
    expect(
      await code(store.changeGrantExpiry({ actor, expiresAt: inDays(3), grantId: created.id })),
    ).toBe("AUTHORIZATION_GRANT_NOT_FOUND");
    expect((await auditOf(created.id)).map((row) => row.action)).toEqual([
      "grant.create",
      "grant.revoke",
    ]);
  });

  it("refuses to revive an expired grant while an equivalent one is effective", async () => {
    const lapsed = parsePermissionId("calendar.events.lapse");
    const expired = await store.createGrant({
      actor,
      expiresAt: inDays(1),
      permission: lapsed,
      sourceKind: "explicit",
      userId: subject,
    });
    await owner.query(
      `update "ekklesia_core_grant" set expires_at = now() - interval '1 hour' where id = $1`,
      [expired.id],
    );
    await store.createGrant({ actor, permission: lapsed, sourceKind: "explicit", userId: subject });

    await expect(
      store.changeGrantExpiry({ actor, expiresAt: null, grantId: expired.id }),
    ).rejects.toMatchObject({ code: "AUTHORIZATION_GRANT_ALREADY_EXISTS" });
  });

  it("refuses a grant of a dormant or pending permission, and allows it once the record is active", async () => {
    const suspended = parsePermissionId("calendar.events.export");
    await owner.query(
      `INSERT INTO ekklesia_core_permission_record
         (permission_id, module_id, state, approved_baseline, approved_scopes, approved_implies,
          approved_description, approved_module_version)
         VALUES ($1, 'calendar', 'dormant', 'restricted', '{}', '{}', 'Export.', '1.0.0')`,
      [suspended],
    );
    const attempt = () =>
      store.createGrant({ actor, permission: suspended, sourceKind: "explicit", userId: subject });

    await expect(attempt()).rejects.toMatchObject({
      code: "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
    });
    await owner.query(
      `UPDATE ekklesia_core_permission_record
          SET state = 'pending_review', pending_baseline = 'restricted', pending_scopes = '{}',
              pending_implies = '{}', pending_description = 'Export.', pending_module_version = '1.1.0'
        WHERE permission_id = $1`,
      [suspended],
    );
    await expect(attempt()).rejects.toMatchObject({
      code: "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
    });
    expect(
      await safeQuery(admin, `select id from "ekklesia_core_grant" where permission_id = $1`, [
        suspended,
      ]),
    ).toHaveLength(0);
    await owner.query(
      `UPDATE ekklesia_core_permission_record
          SET state = 'active', pending_baseline = NULL, pending_scopes = NULL, pending_implies = NULL,
              pending_description = NULL, pending_module_version = NULL
        WHERE permission_id = $1`,
      [suspended],
    );
    await expect(attempt()).resolves.toMatchObject({ permission: suspended });
  });

  it("shuts down cleanly", async () => {
    await close();
    await safeEnd(admin);
    await safeEnd(owner);
    await dropDatabase(database.name);
    trackedDatabases.delete(database.name);
  });
});
