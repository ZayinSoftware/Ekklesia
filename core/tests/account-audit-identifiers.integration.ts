import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AuthorizationUserActor,
  createUserActor,
  type EkklesiaUserId,
  type PermissionId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { Client, type QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AccountReadNotRecordedError,
  createAccountDirectory,
  deactivateAccount,
  reactivateAccount,
  recordAccountRead,
} from "../src/account/index.js";
import { verifySecurityAudit } from "../src/audit/index.js";
import {
  bootstrapPlatformOwner,
  CORE_PERMISSION_DECLARATIONS,
  createAccessInspection,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createPermissionRegistry,
  createPermissionReview,
  createRoleStore,
  normalizedSet,
  type ObservedPermission,
  reconcilePermissionRecords,
  startFreshPermissionRecords,
} from "../src/authorization/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import { createDeviceDrizzleView, createDeviceStore } from "../src/devices/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  createModuleConfigurationStore,
  createModuleConfigurationView,
  createModuleLifecycleStore,
  createModuleLifecycleView,
} from "../src/modules/index.js";
import { asAccountsCreatedBefore0024 } from "./support/legacy-accounts.js";
import {
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * #267 (ADR 0099, reconciled by ADR 0100 decision 6): Core's audited service paths with Accounts an
 * earlier release created, whose identifiers the writer's shared rule refused in an Account field.
 * Each runs against PostgreSQL as the restricted runtime role the API uses (or as the migration
 * owner, for the host's operator commands), and asserts the change itself, exactly one service
 * record attributed exactly as given, and nothing unattributed beside it. An ordinary Account `a`
 * stands beside every lookalike, so a change reaching another Account would show.
 *
 * Before #267, every one of these failed closed with `SECURITY_AUDIT_RECORD_INVALID` (the #267
 * investigation, §4; reproduced again for this change in the lab).
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const name = `ekk_267_${process.pid}_${randomBytes(3).toString("hex")}`;

const cp = (...points: number[]) => String.fromCodePoint(...points);
/** Accounts outside the writer's shared rule `[A-Za-z0-9._:@/-]{1,200}`, all valid by ADR 0100. */
const exact = (value: string) => value as EkklesiaUserId;
const LEGACY = Object.freeze({
  issue267: exact("-imported o'brien $id"),
  nbspA: exact(`${cp(0xa0)}a`),
  bidi: exact(`a${cp(0x202e)}b`),
  separator: exact(`a${cp(0x2028)}b`),
  replacement: exact(`a${cp(0xfffd)}b`),
  astral128: exact(cp(0x1f464).repeat(128)),
});
const CONTROL = exact("a");
const OWNER = LEGACY.issue267;
const SHARED_RULE = /^[A-Za-z0-9._:@/-]{1,200}$/u;

const P = (id: string): PermissionId => parsePermissionId(id);
const READ = P("people.read");
const core: readonly ObservedPermission[] = CORE_PERMISSION_DECLARATIONS.map((declaration) => ({
  declaration: {
    baseline: declaration.baseline,
    description: declaration.description,
    implies: [],
    moduleVersion: null,
    scopes: [],
  },
  moduleId: null,
  permissionId: declaration.id,
}));
const NOTES = P("people.notes");
const people: readonly ObservedPermission[] = [READ, NOTES].map((permissionId) => ({
  declaration: {
    baseline: "restricted",
    description: `${permissionId}.`,
    implies: normalizedSet([]),
    moduleVersion: "1.0.0",
    scopes: normalizedSet([]),
  },
  moduleId: "people",
  permissionId,
}));
const registryOf = (observed: readonly ObservedPermission[]) =>
  createPermissionRegistry(
    observed.map((entry) => ({
      baseline: entry.declaration.baseline,
      description: entry.declaration.description,
      id: P(entry.permissionId),
    })),
  );

let url = "";
let pool: ReturnType<typeof createValidatedPostgresPool>;
let runtime: Client;
let owner: Client;
let admin: Client;

async function connect(target: string): Promise<Client> {
  const client = new Client({ connectionString: target });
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

interface Recorded {
  readonly action: string;
  readonly outcome: string;
  readonly actor_kind: string;
  readonly actor_id: string | null;
  readonly target_kind: string | null;
  readonly target_id: string | null;
  readonly subject_account_id: string | null;
}

async function head(): Promise<number> {
  const [row] = await rows<{ p: string }>(
    runtime,
    "SELECT coalesce(max(position), 0)::text AS p FROM ekklesia_core_security_audit",
  );
  return Number(row?.p ?? 0);
}

/** Every record since `mark`, in order, with exactly the fields attribution needs. */
async function since(mark: number): Promise<Recorded[]> {
  return rows<Recorded>(
    runtime,
    `SELECT action, outcome, actor_kind, actor_id, target_kind, target_id, subject_account_id
       FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position`,
    [mark],
  );
}

beforeAll(async () => {
  url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-267-no-modules-"));
  try {
    await applyModuleMigrations({
      aggregate: await discoverAllMigrations({
        coreMigrationsDirectory,
        moduleDiscovery: {
          moduleSdkVersion: "0.1.0",
          modulesDirectory: modules,
          platformVersion: "0.1.0",
        },
      }),
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
  await assertRestrictedRuntime(url);
  pool = createValidatedPostgresPool(url);
  runtime = await connect(url);
  owner = await connect(ownerUrlFor(url));
  admin = await connect(adminUrlFor(url));
  // Accounts an earlier release created: outside migration 0024's creation rule.
  await asAccountsCreatedBefore0024(owner, async (client) => {
    for (const [index, id] of [...Object.values(LEGACY), CONTROL].entries()) {
      await client.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ($1, $2, $3, true, now(), now())`,
        [id, `Member ${index}`, `m${index}@example.test`],
      );
    }
  });
  for (const id of Object.values(LEGACY)) {
    expect(SHARED_RULE.test(id), JSON.stringify(id)).toBe(false);
  }
}, 120_000);

afterAll(async () => {
  await runtime?.end().catch(() => undefined);
  await owner?.end().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await pool?.close().catch(() => undefined);
  await dropRestrictedDatabase(name).catch(() => undefined);
}, 120_000);

describe.sequential("audited operations with Accounts outside the writer's shared rule (#267)", () => {
  it("bootstraps #267's own Account as the platform owner, recorded exactly (host command's service)", async () => {
    const mark = await head();
    await bootstrapPlatformOwner(createAuthorizationDrizzleView(pool.pool), {
      correlationId: "lab-267-bootstrap",
      userId: OWNER,
    });
    expect(
      await rows(
        runtime,
        "SELECT user_id FROM ekklesia_core_platform_owner WHERE revoked_at IS NULL",
      ),
    ).toEqual([{ user_id: OWNER }]);
    expect(await since(mark)).toEqual([
      {
        action: "platform_owner.grant",
        actor_id: null,
        actor_kind: "operator",
        outcome: "succeeded",
        subject_account_id: OWNER,
        target_id: OWNER,
        target_kind: "account",
      },
    ]);
  });

  it("answers and records a directory read of each, by #267's Account as the reader", async () => {
    const directory = createAccountDirectory({ queryable: pool.pool });
    for (const id of [...Object.values(LEGACY), CONTROL]) {
      const mark = await head();
      const found = await directory.get(id);
      expect(found?.id, JSON.stringify(id)).toBe(id);
      await recordAccountRead(pool.pool, {
        actor: OWNER,
        audit: { correlationId: "lab-267-read" },
        record: { account: id, kind: "detail" },
      });
      expect(await since(mark)).toEqual([
        {
          action: "account.directory.read",
          actor_id: OWNER,
          actor_kind: "account",
          outcome: "succeeded",
          subject_account_id: id,
          target_id: id,
          target_kind: "account",
        },
      ]);
    }
  });

  it("inspects each Account's access, the viewer an Account outside the rule too", async () => {
    const db = createAuthorizationDrizzleView(pool.pool);
    await reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: "lab-267-startup" },
      observed: core,
    });
    const inspection = createAccessInspection({
      db,
      evaluator: createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) }),
      registry: registryOf(core),
    });
    const cases: [subject: EkklesiaUserId, viewer: EkklesiaUserId][] = [
      ...[...Object.values(LEGACY), CONTROL].map(
        (subject) => [subject, LEGACY.bidi] as [EkklesiaUserId, EkklesiaUserId],
      ),
      // A lookalike is another Account, never "self": `a` inspecting [U+00A0]a is recorded.
      [LEGACY.nbspA, CONTROL],
    ];
    for (const [subject, viewer] of cases) {
      const mark = await head();
      const listed = await inspection.effectiveAccess({ subject, viewer });
      expect(listed.permissions.length, JSON.stringify(subject)).toBeGreaterThan(0);
      // Its own access is the Account's to see, and is not an inspection (ADR 0092): no record.
      expect(await since(mark), JSON.stringify([subject, viewer])).toEqual(
        subject === viewer
          ? []
          : [
              {
                action: "access.inspect",
                actor_id: viewer,
                actor_kind: "account",
                outcome: "succeeded",
                subject_account_id: subject,
                target_id: subject,
                target_kind: "account",
              },
            ],
      );
    }
  });

  it("creates, changes, and revokes a direct grant of each, by an Account outside the rule, and only of that Account", async () => {
    const grants = createAuthorizationStore(createAuthorizationDrizzleView(pool.pool));
    const actor = createUserActor(LEGACY.nbspA);
    const permission = P("core.devices.manage");
    for (const id of [...Object.values(LEGACY), CONTROL]) {
      const mark = await head();
      const grant = await grants.createGrant({
        actor,
        expiresAt: new Date(Date.now() + 86_400_000),
        permission,
        sourceKind: "explicit",
        userId: id,
      });
      await grants.changeGrantExpiry({
        actor,
        expiresAt: new Date(Date.now() + 2 * 86_400_000),
        grantId: grant.id,
      });
      await grants.revokeGrant({ actor, grantId: grant.id });
      expect(
        await rows(
          runtime,
          "SELECT user_id, revoked_at IS NOT NULL AS revoked FROM ekklesia_core_grant WHERE id = $1",
          [grant.id],
        ),
      ).toEqual([{ revoked: true, user_id: id }]);
      const expected = (action: string) => ({
        action,
        actor_id: LEGACY.nbspA,
        actor_kind: "account",
        outcome: "succeeded",
        subject_account_id: id,
        target_id: grant.id,
        target_kind: "grant",
      });
      expect(await since(mark), JSON.stringify(id)).toEqual([
        expected("grant.create"),
        expected("grant.expiry.change"),
        expected("grant.revoke"),
      ]);
    }
    // Never the control instead: its only grant is its own.
    expect(
      await rows(runtime, "SELECT count(*)::int AS n FROM ekklesia_core_grant WHERE user_id = 'a'"),
    ).toEqual([{ n: 1 }]);
  });

  it("creates a role, then assigns, changes, and revokes it for each, the actor an Account outside the rule", async () => {
    const roles = createRoleStore(createAuthorizationDrizzleView(pool.pool), {
      registry: registryOf(core),
    });
    const actor = createUserActor(LEGACY.separator);
    const mark = await head();
    const role = await roles.createRole({
      actor,
      name: "Device managers",
      permissions: [P("core.devices.manage")],
    });
    // The role, then its permission (ADR 0087 §4), each by the Account exactly.
    expect(
      (await since(mark)).map((record) => [record.action, record.actor_id, record.target_id]),
    ).toEqual([
      ["role.create", LEGACY.separator, role.id],
      ["role.update", LEGACY.separator, role.id],
    ]);
    for (const id of [...Object.values(LEGACY), CONTROL]) {
      const start = await head();
      const assignment = await roles.assignRole({ actor, roleId: role.id, userId: id });
      await roles.changeAssignmentExpiry({
        actor,
        assignmentId: assignment.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      await roles.revokeAssignment({ actor, assignmentId: assignment.id });
      expect(
        await rows(
          runtime,
          "SELECT user_id, revoked_at IS NOT NULL AS revoked FROM ekklesia_core_role_assignment WHERE id = $1",
          [assignment.id],
        ),
      ).toEqual([{ revoked: true, user_id: id }]);
      const expected = (action: string) => ({
        action,
        actor_id: LEGACY.separator,
        actor_kind: "account",
        outcome: "succeeded",
        subject_account_id: id,
        target_id: assignment.id,
        target_kind: "assignment",
      });
      expect(await since(start), JSON.stringify(id)).toEqual([
        expected("role.assign"),
        expected("role.assignment.expiry.change"),
        expected("role.assignment.revoke"),
      ]);
    }
  });

  it("deactivates and reactivates each from the host, ending its sessions, recorded exactly, never the control", async () => {
    // #267's Account is the platform owner, and the last active one: the last-owner rule holds for
    // it exactly as for any Account, and nothing changes.
    const refused = await head();
    await expect(
      deactivateAccount(owner, { accountId: OWNER, actor: { kind: "operator" } }),
    ).rejects.toMatchObject({ code: "ACCOUNT_STATUS_LAST_ACTIVE_OWNER" });
    expect(await rows(runtime, "SELECT user_id FROM ekklesia_core_account_status")).toEqual([]);
    expect(await since(refused)).toEqual([]);
    for (const id of Object.values(LEGACY).filter((id) => id !== OWNER)) {
      const token = randomBytes(12).toString("hex");
      await runtime.query(
        `INSERT INTO ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
           VALUES ($1, now() + interval '1 day', $2, now(), now(), $3)`,
        [`s_${token}`, token, id],
      );
      const mark = await head();
      expect(
        await deactivateAccount(owner, { accountId: id, actor: { kind: "operator" } }),
      ).toEqual({
        changed: true,
        sessionsEnded: 1,
      });
      expect(
        await rows(runtime, "SELECT user_id FROM ekklesia_core_account_status ORDER BY user_id"),
      ).toEqual([{ user_id: id }]);
      expect(
        await rows(
          runtime,
          "SELECT count(*)::int AS n FROM ekklesia_core_session WHERE user_id = $1",
          [id],
        ),
      ).toEqual([{ n: 0 }]);
      expect(
        await reactivateAccount(owner, { accountId: id, actor: { kind: "operator" } }),
      ).toEqual({
        changed: true,
        sessionsEnded: 0,
      });
      expect(await rows(runtime, "SELECT user_id FROM ekklesia_core_account_status")).toEqual([]);
      const expected = (action: string) => ({
        action,
        actor_id: null,
        actor_kind: "operator",
        outcome: "succeeded",
        subject_account_id: id,
        target_id: id,
        target_kind: "account",
      });
      expect(await since(mark), JSON.stringify(id)).toEqual([
        expected("account.deactivated"),
        expected("account.sessions.end"),
        expected("account.reactivated"),
      ]);
    }
  });

  it("pairs, retargets, and revokes a display by an Account outside the rule, and records module decisions by one", async () => {
    const devices = createDeviceStore(createDeviceDrizzleView(pool.pool));
    const lifecycle = createModuleLifecycleStore(createModuleLifecycleView(pool.pool));
    const configuration = createModuleConfigurationStore(createModuleConfigurationView(pool.pool));
    const by = LEGACY.astral128;
    const now = new Date();
    const created = await devices.createPairingRequest({
      display: { moduleId: "signage", permissionId: P("signage.display.view") },
      now,
    });
    const mark = await head();
    await devices.approvePairingRequest({
      approvedBy: by,
      code: created.code,
      deviceName: "Hall",
      now,
    });
    const claimed = await devices.claimPairingRequest({ claimSecret: created.claimSecret, now });
    const deviceId = claimed.paired?.deviceId ?? ("" as never);
    await devices.setDisplayTarget({
      changedBy: by,
      deviceId,
      now,
      permissionId: P("calendar.display.view"),
    });
    await devices.revokeDevice({ deviceId, now, revokedBy: by });
    await lifecycle.setEnabled({
      actor: { id: by, kind: "account" },
      enabled: false,
      moduleId: "signage",
    });
    await configuration.replace({
      actor: { id: LEGACY.replacement, kind: "account" },
      moduleId: "signage",
      values: [{ key: "channel", value: "main" }],
    });
    const records = await since(mark);
    // Each decision by an Account names it exactly; the device's own claim is the device's.
    expect(records.map((record) => [record.action, record.actor_kind, record.actor_id])).toEqual([
      ["device.pairing.approve", "account", by],
      ["device.pairing.complete", "device", deviceId],
      ["device.permission.revoke", "account", by],
      ["device.permission.grant", "account", by],
      ["device.revoke", "account", by],
      ["module.disable", "account", by],
      ["module.configuration.change", "account", LEGACY.replacement],
    ]);
    expect(records.every((record) => record.subject_account_id === null)).toBe(true);
  });

  it("keeps a dormant permission by a reviewer outside the rule, then purges it with holders outside the rule, each grant's subject exact", async () => {
    const db = createAuthorizationDrizzleView(pool.pool);
    await reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: "lab-267-people" },
      observed: [...core, ...people],
    });
    const grants = createAuthorizationStore(db);
    const holders = [LEGACY.issue267, LEGACY.nbspA, LEGACY.astral128, CONTROL];
    const granted = new Map<string, string>();
    for (const id of holders) {
      const grant = await grants.createGrant({
        actor: createUserActor(OWNER),
        permission: READ,
        sourceKind: "explicit",
        userId: id,
      });
      granted.set(grant.id, id);
    }
    // The people module is removed: its permission is dormant.
    await reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: "lab-267-people-gone" },
      observed: core,
    });
    const review = createPermissionReview({
      db,
      installedModules: new Set(["people"]),
      observed: core,
      scopeTypeOwners: new Set(),
    });
    const kept = await head();
    expect((await review.keepDormant({ permission: NOTES, reviewer: LEGACY.bidi })).state).toBe(
      "dormant",
    );
    expect(
      (await since(kept)).map((record) => [record.action, record.actor_kind, record.actor_id]),
    ).toEqual([["permission.dormant.keep", "account", LEGACY.bidi]]);

    const mark = await head();
    const report = await startFreshPermissionRecords(owner, {
      observed: [...core, ...people],
      permissionIds: [READ],
    });
    expect(report.changed).toBe(1);
    expect(
      await rows(
        runtime,
        "SELECT count(*)::int AS n FROM ekklesia_core_grant WHERE permission_id = $1 AND revoked_at IS NULL",
        [READ],
      ),
    ).toEqual([{ n: 0 }]);
    const revoked = (await since(mark)).filter((record) => record.action === "grant.revoke");
    // One record per holder, each naming exactly that holder's grant and Account.
    expect(revoked.map((record) => [record.target_id, record.subject_account_id]).sort()).toEqual(
      [...granted.entries()].sort(),
    );
    expect(revoked.every((record) => record.actor_kind === "operator")).toBe(true);
    const actions = (await since(mark)).map((record) => record.action).sort();
    expect(actions).toEqual(
      [
        ...holders.map(() => "grant.revoke"),
        "permission.dormant.purge",
        "permission.reactivate",
      ].sort(),
    );
  });

  it("leaves nothing unattributed, and the chain recomputes with every one of these records", async () => {
    expect(
      await rows(
        runtime,
        "SELECT count(*)::int AS n FROM ekklesia_core_security_audit WHERE action = 'database.change.unattributed' AND metadata->>'table' <> 'ekklesia_core_user'",
      ),
    ).toEqual([{ n: 0 }]);
    const verification = await verifySecurityAudit(pool.pool);
    expect(Object.values(verification.inconsistent).every((count) => count === 0)).toBe(true);
    // Every Account field of every record above holds an identifier exactly as stored.
    const named = await rows<{ id: string }>(
      runtime,
      `SELECT DISTINCT subject_account_id AS id FROM ekklesia_core_security_audit
        WHERE subject_account_id IS NOT NULL AND subject_account_id NOT IN (SELECT id FROM ekklesia_core_user)`,
    );
    expect(named).toEqual([]);
  });
});

describe.sequential("a record refused or failed for another reason still fails its change closed (#267)", () => {
  it("rolls a grant back for an Account outside the rule when its record can't be written, and answers no read", async () => {
    await owner.query(
      `CREATE FUNCTION test_267_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'refused'; END $$`,
    );
    await owner.query(
      `CREATE TRIGGER test_267_refuse_audit BEFORE INSERT ON ekklesia_core_security_audit
         FOR EACH ROW EXECUTE FUNCTION test_267_refuse_audit()`,
    );
    try {
      const grants = createAuthorizationStore(createAuthorizationDrizzleView(pool.pool));
      const before = await rows(runtime, "SELECT count(*)::int AS n FROM ekklesia_core_grant");
      const mark = await head();
      for (const id of [LEGACY.nbspA, LEGACY.bidi, CONTROL]) {
        await expect(
          grants.createGrant({
            actor: createUserActor(OWNER),
            permission: P("core.devices.manage"),
            sourceKind: "explicit",
            userId: id,
          }),
        ).rejects.toMatchObject({ code: "AUTHORIZATION_GRANT_CREATE_FAILED" });
        await expect(
          recordAccountRead(pool.pool, { actor: OWNER, record: { account: id, kind: "detail" } }),
        ).rejects.toBeInstanceOf(AccountReadNotRecordedError);
        await expect(
          deactivateAccount(owner, { accountId: id, actor: { kind: "operator" } }),
        ).rejects.toMatchObject({ code: "ACCOUNT_STATUS_CHANGE_FAILED" });
      }
      expect(await rows(runtime, "SELECT count(*)::int AS n FROM ekklesia_core_grant")).toEqual(
        before,
      );
      expect(await rows(runtime, "SELECT user_id FROM ekklesia_core_account_status")).toEqual([]);
      expect(await since(mark)).toEqual([]);
    } finally {
      await owner.query("DROP TRIGGER test_267_refuse_audit ON ekklesia_core_security_audit");
      await owner.query("DROP FUNCTION test_267_refuse_audit()");
    }
  });

  it("still refuses, before any SQL, a record whose Account field is no Account identifier, and changes nothing", async () => {
    // A caller handing the writer a value outside the contract: the store refuses it before its
    // transaction, and the record is never relaxed.
    const roles = createRoleStore(createAuthorizationDrizzleView(pool.pool), {
      registry: registryOf(core),
    });
    const mark = await head();
    await expect(
      roles.createRole({
        // Built around the contract's own parse, as a caller's bug would hand it over.
        actor: Object.freeze({
          type: "user",
          userId: `a${cp(0)}b` as EkklesiaUserId,
        }) as AuthorizationUserActor,
        name: "Refused",
        permissions: [P("core.devices.manage")],
      }),
    ).rejects.toBeDefined();
    expect(
      await rows(
        runtime,
        "SELECT count(*)::int AS n FROM ekklesia_core_role WHERE name = 'Refused'",
      ),
    ).toEqual([{ n: 0 }]);
    expect(await since(mark)).toEqual([]);
    // The host's status change, whose record the writer refuses before any SQL: the Account named is
    // valid and exists, but the record is not, so nothing changes, and no capture stands in for it.
    // First with no session to end, so the status record is the change's only record; then with one.
    const bare = await head();
    await expect(
      deactivateAccount(owner, {
        accountId: LEGACY.nbspA,
        actor: { id: `a${cp(0)}b`, kind: "account" },
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_STATUS_CHANGE_FAILED" });
    expect(await rows(runtime, "SELECT user_id FROM ekklesia_core_account_status")).toEqual([]);
    expect(await since(bare)).toEqual([]);
    const token = randomBytes(12).toString("hex");
    await runtime.query(
      `INSERT INTO ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
         VALUES ($1, now() + interval '1 day', $2, now(), now(), $3)`,
      [`s_${token}`, token, LEGACY.nbspA],
    );
    const refused = await head();
    await expect(
      deactivateAccount(owner, {
        accountId: LEGACY.nbspA,
        actor: { id: `a${cp(0)}b`, kind: "account" },
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_STATUS_CHANGE_FAILED" });
    expect(await rows(runtime, "SELECT user_id FROM ekklesia_core_account_status")).toEqual([]);
    expect(
      await rows(
        runtime,
        "SELECT count(*)::int AS n FROM ekklesia_core_session WHERE user_id = $1",
        [LEGACY.nbspA],
      ),
    ).toEqual([{ n: 1 }]);
    expect(await since(refused)).toEqual([]);
  });
});
