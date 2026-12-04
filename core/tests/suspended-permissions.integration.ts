import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAuthenticatedPrincipal,
  createUserActor,
  type EkklesiaUserId,
  type PermissionId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { Client, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  AuthorizationStoreError,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createPermissionRegistry,
  createRoleStore,
  normalizedSet,
  type ObservedPermission,
  PERMISSION_RECORD_LOCK_TIMEOUT_MS,
  RoleStoreError,
  reactivatePermissionRecords,
  reconcilePermissionRecords,
} from "../src/authorization/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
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
 * No new or expanded authorization while its permission is suspended (ADR 0076 §11, ADR 0091 §5),
 * against real PostgreSQL, as the runtime role: a change that would make a dormant or pending
 * permission effective once the operator recovers it (ADR 0089) is refused by the stores, whoever
 * asks, and a change that only takes access away never is. The orderings against the startup
 * comparison and the operator's recovery run in separate transactions, coordinated on observed lock
 * waits.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const trackedDatabases = new Set<string>();
let counter = 0;

afterAll(async () => {
  for (const name of [...trackedDatabases]) {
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

const P = (id: string): PermissionId => parsePermissionId(id);
const READ = P("people.records.read");
const EDIT = P("people.records.edit");
const VIEW = P("signage.view");
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(Math.ceil((Date.now() + days * DAY) / 1000) * 1000);

function declared(permissionId: string, implies: string[] = []): ObservedPermission {
  return {
    declaration: {
      baseline: "restricted",
      description: `${permissionId}.`,
      implies: normalizedSet(implies),
      moduleVersion: "1.0.0",
      scopes: [],
    },
    moduleId: permissionId.split(".")[0] ?? null,
    permissionId,
  };
}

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
const people = [declared(READ), declared(EDIT, [READ])];
const signage = [declared(VIEW)];
/** Every permission, as the running registry has them: the stores need them registered. */
const everything = [...core, ...people, ...signage];
const registry = createPermissionRegistry(
  everything.map((entry) => ({
    baseline: entry.declaration.baseline,
    description: entry.declaration.description,
    id: P(entry.permissionId),
  })),
);

async function installation(label: string) {
  counter += 1;
  const name = `ekk_susp_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-suspended-no-modules-"));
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
  const pool = createValidatedPostgresPool(url);
  const db = createAuthorizationDrizzleView(pool.pool);
  const admin = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  const roles = createRoleStore(db, { registry });
  const grants = createAuthorizationStore(db);
  const evaluator = createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) });
  for (const id of ["u_admin", "u_sam", "u_ada"]) {
    await admin.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Member', $2, true, now(), now())`,
      [id, `${id}@example.test`],
    );
  }
  const reconcile = (observed: readonly ObservedPermission[], correlationId: string) =>
    reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId },
      observed,
    });
  await reconcile(everything, "startup-1");
  return {
    admin,
    /** May `user` use `permission` now, by the real evaluator? */
    allowed: async (user: string, permission: PermissionId) =>
      (
        await evaluator.authorize({
          baseline: "restricted",
          permission,
          principal: createAuthenticatedPrincipal(user),
        })
      ).allowed,
    close: async () => {
      await admin.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await pool.close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
    grants,
    owner,
    reconcile,
    /** The operator's recovery of one module's permissions (ADR 0089), on its own owner session. */
    recover: async (moduleId: string) => {
      const client = await connect(ownerUrlFor(url));
      try {
        return await reactivatePermissionRecords(client, {
          observed: everything,
          selection: { moduleIds: [moduleId] },
        });
      } finally {
        await client.end();
      }
    },
    roles,
    state: async (permission: PermissionId) =>
      (
        await rows<{ state: string }>(
          admin,
          "SELECT state FROM ekklesia_core_permission_record WHERE permission_id = $1",
          [permission],
        )
      )[0]?.state,
    url,
  };
}

type Installation = Awaited<ReturnType<typeof installation>>;

const actor = createUserActor("u_admin");
const sam = "u_sam" as EkklesiaUserId;
const ada = "u_ada" as EkklesiaUserId;

/** Suspends `people` the two ways a start can: dormant (it disappeared) or pending review (it came
 * back after being dormant). */
async function suspend(install: Installation, how: "dormant" | "pending_review") {
  await install.reconcile([...core, ...signage], "startup-without-people");
  if (how === "pending_review") {
    await install.reconcile(everything, "startup-people-returned");
  }
  expect(await install.state(READ)).toBe(how);
  expect(await install.state(EDIT)).toBe(how);
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    if (error instanceof RoleStoreError || error instanceof AuthorizationStoreError) {
      return error.code;
    }
    throw error;
  }
}

async function actions(install: Installation, after = 0): Promise<string[]> {
  return (
    await rows<{ action: string }>(
      install.admin,
      `SELECT action FROM ekklesia_core_security_audit WHERE position > $1
         AND action NOT LIKE 'permission.%' ORDER BY position`,
      [after],
    )
  ).map((row) => row.action);
}

async function head(install: Installation): Promise<number> {
  const [row] = await rows<{ head: string | null }>(
    install.admin,
    "SELECT max(position)::text AS head FROM ekklesia_core_security_audit",
  );
  return Number(row?.head ?? "0");
}

/** Waits, bounded, until a session of `client`'s role is waiting on a lock with a query like
 * `pattern`: the observable point at which an ordering is set. */
async function waitingOnLock(client: Client, pattern: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const [row] = await rows<{ n: number }>(
      client,
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock' AND query ILIKE $1`,
      [pattern],
    );
    if ((row?.n ?? 0) > 0) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`No session waited on a lock for ${pattern}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe.each(["dormant", "pending_review"] as const)("a %s permission", (how) => {
  it("cannot be newly assigned through an existing role, and recovery does not make a refused assignment effective", async () => {
    const install = await installation(`assign_${how}`);
    try {
      const role = await install.roles.createRole({ actor, name: "Readers", permissions: [READ] });
      // Held before the suspension: kept, and effective again after recovery.
      await install.roles.assignRole({ actor, roleId: role.id, userId: ada });
      await suspend(install, how);
      const before = await head(install);

      expect(await code(install.roles.assignRole({ actor, roleId: role.id, userId: sam }))).toBe(
        "ROLE_PERMISSION_NOT_ACTIVE",
      );
      expect(await actions(install, before)).toEqual([]);

      await install.recover("people");
      expect(await install.allowed(sam, READ)).toBe(false);
      expect(await install.allowed(ada, READ)).toBe(true);
      // Once recovered, the assignment can be made.
      expect(await code(install.roles.assignRole({ actor, roleId: role.id, userId: sam }))).toBe(
        "resolved",
      );
    } finally {
      await install.close();
    }
  });

  it("cannot have an assignment extended or revived, but it can be shortened and revoked", async () => {
    const install = await installation(`assignexp_${how}`);
    try {
      const role = await install.roles.createRole({ actor, name: "Readers", permissions: [READ] });
      const bounded = await install.roles.assignRole({
        actor,
        expiresAt: inDays(10),
        roleId: role.id,
        userId: sam,
      });
      const lapsing = await install.roles.assignRole({
        actor,
        expiresAt: inDays(5),
        roleId: role.id,
        userId: ada,
      });
      // Ada's assignment has expired.
      await install.owner.query(
        "UPDATE ekklesia_core_role_assignment SET expires_at = now() - interval '1 hour' WHERE id = $1",
        [lapsing.id],
      );
      await suspend(install, how);
      const before = await head(install);
      const change = (assignmentId: string, expiresAt: Date | null) =>
        code(install.roles.changeAssignmentExpiry({ actor, assignmentId, expiresAt }));

      expect(await change(bounded.id, inDays(20))).toBe("ROLE_PERMISSION_NOT_ACTIVE");
      expect(await change(bounded.id, null)).toBe("ROLE_PERMISSION_NOT_ACTIVE");
      expect(await change(lapsing.id, inDays(2))).toBe("ROLE_PERMISSION_NOT_ACTIVE");
      expect(await actions(install, before)).toEqual([]);

      expect(await change(bounded.id, inDays(3))).toBe("resolved");
      expect(await code(install.roles.revokeAssignment({ actor, assignmentId: bounded.id }))).toBe(
        "resolved",
      );
      expect(await actions(install, before)).toEqual([
        "role.assignment.expiry.change",
        "role.assignment.revoke",
      ]);

      await install.recover("people");
      expect(await install.allowed(ada, READ)).toBe(false);
      expect(await change(lapsing.id, inDays(2))).toBe("resolved");
      expect(await install.allowed(ada, READ)).toBe(true);
    } finally {
      await install.close();
    }
  });

  it("cannot have a grant extended or revived, but it can be shortened and revoked", async () => {
    const install = await installation(`grantexp_${how}`);
    try {
      const bounded = await install.grants.createGrant({
        actor,
        expiresAt: inDays(10),
        permission: READ,
        sourceKind: "explicit",
        userId: sam,
      });
      const lapsing = await install.grants.createGrant({
        actor,
        expiresAt: inDays(5),
        permission: READ,
        sourceKind: "explicit",
        userId: ada,
      });
      await install.owner.query(
        "UPDATE ekklesia_core_grant SET expires_at = now() - interval '1 hour' WHERE id = $1",
        [lapsing.id],
      );
      await suspend(install, how);
      const before = await head(install);
      const change = (grantId: typeof bounded.id, expiresAt: Date | null) =>
        code(install.grants.changeGrantExpiry({ actor, expiresAt, grantId }));

      expect(await change(bounded.id, inDays(20))).toBe("AUTHORIZATION_GRANT_PERMISSION_SUSPENDED");
      expect(await change(bounded.id, null)).toBe("AUTHORIZATION_GRANT_PERMISSION_SUSPENDED");
      expect(await change(lapsing.id, inDays(2))).toBe("AUTHORIZATION_GRANT_PERMISSION_SUSPENDED");
      expect(
        await code(
          install.grants.createGrant({
            actor,
            permission: READ,
            sourceKind: "explicit",
            userId: ada,
          }),
        ),
      ).toBe("AUTHORIZATION_GRANT_PERMISSION_SUSPENDED");
      expect(await actions(install, before)).toEqual([]);

      expect(await change(bounded.id, inDays(3))).toBe("resolved");
      await install.grants.revokeGrant({ actor, grantId: bounded.id });
      expect(await actions(install, before)).toEqual(["grant.expiry.change", "grant.revoke"]);

      await install.recover("people");
      expect(await install.allowed(ada, READ)).toBe(false);
    } finally {
      await install.close();
    }
  });

  it("keeps a role archived while a permission it gives is suspended, and still archives and narrows", async () => {
    const install = await installation(`unarchive_${how}`);
    try {
      const archived = await install.roles.createRole({
        actor,
        name: "Archived readers",
        permissions: [READ, VIEW],
      });
      await install.roles.assignRole({ actor, roleId: archived.id, userId: sam });
      await install.roles.archiveRole({ actor, roleId: archived.id });
      const live = await install.roles.createRole({
        actor,
        name: "Live readers",
        permissions: [READ, VIEW],
      });
      await suspend(install, how);
      const before = await head(install);

      expect(await code(install.roles.unarchiveRole({ actor, roleId: archived.id }))).toBe(
        "ROLE_PERMISSION_NOT_ACTIVE",
      );
      expect((await install.roles.getRole(archived.id))?.archivedAt).toBeDefined();
      expect(await actions(install, before)).toEqual([]);

      // Taking access away is never refused.
      await install.roles.removeRolePermission({ actor, permission: READ, roleId: live.id });
      await install.roles.archiveRole({ actor, roleId: live.id });
      expect(await actions(install, before)).toEqual(["role.update", "role.archive"]);

      await install.recover("people");
      expect(await install.allowed(sam, READ)).toBe(false);
      expect(await code(install.roles.unarchiveRole({ actor, roleId: archived.id }))).toBe(
        "resolved",
      );
      expect(await install.allowed(sam, READ)).toBe(true);
    } finally {
      await install.close();
    }
  });
});

describe("an active permission that implies a suspended one", () => {
  it("cannot be newly granted, assigned, added, or extended while what it implies is suspended", async () => {
    const install = await installation("implies");
    try {
      const role = await install.roles.createRole({ actor, name: "Editors", permissions: [VIEW] });
      const bounded = await install.grants.createGrant({
        actor,
        expiresAt: inDays(10),
        permission: EDIT,
        sourceKind: "explicit",
        userId: ada,
      });
      // The start no longer declares people.records.read, but people.records.edit still implies it.
      await install.reconcile([...core, ...signage, declared(EDIT, [READ])], "startup-read-gone");
      expect(await install.state(READ)).toBe("dormant");
      expect(await install.state(EDIT)).toBe("active");
      const before = await head(install);

      expect(
        await code(
          install.grants.createGrant({
            actor,
            permission: EDIT,
            sourceKind: "explicit",
            userId: sam,
          }),
        ),
      ).toBe("AUTHORIZATION_GRANT_PERMISSION_SUSPENDED");
      expect(
        await code(
          install.grants.changeGrantExpiry({ actor, expiresAt: null, grantId: bounded.id }),
        ),
      ).toBe("AUTHORIZATION_GRANT_PERMISSION_SUSPENDED");
      expect(
        await code(install.roles.createRole({ actor, name: "New editors", permissions: [EDIT] })),
      ).toBe("ROLE_PERMISSION_NOT_ACTIVE");
      expect(
        await code(install.roles.addRolePermission({ actor, permission: EDIT, roleId: role.id })),
      ).toBe("ROLE_PERMISSION_NOT_ACTIVE");
      expect(await actions(install, before)).toEqual([]);
    } finally {
      await install.close();
    }
  });
});

describe("orderings against the startup comparison and the operator's recovery", () => {
  it("an assignment that waits on a comparison suspending its permission is refused, and nothing is left of it", async () => {
    const install = await installation("order1");
    const holder = await connect(install.url);
    try {
      const role = await install.roles.createRole({ actor, name: "Readers", permissions: [READ] });
      // Hold the comparison inside its transaction: it has its table lock and waits to update the
      // record this session holds.
      await holder.query("BEGIN");
      await holder.query(
        "SELECT 1 FROM ekklesia_core_permission_record WHERE permission_id = $1 FOR UPDATE",
        [READ],
      );
      const comparison = install.reconcile([...core, ...signage], "startup-suspending");
      await waitingOnLock(install.admin, "%update%ekklesia_core_permission_record%");
      const assignment = code(install.roles.assignRole({ actor, roleId: role.id, userId: sam }));
      await waitingOnLock(install.admin, "%lock table%ekklesia_core_permission_record%share mode%");
      await holder.query("COMMIT");

      await comparison;
      expect(await assignment).toBe("ROLE_PERMISSION_NOT_ACTIVE");
      expect(await install.state(READ)).toBe("dormant");
      expect(
        await rows(
          install.admin,
          "SELECT 1 FROM ekklesia_core_role_assignment WHERE user_id = $1",
          [sam],
        ),
      ).toEqual([]);
      expect(await actions(install)).not.toContain("role.assign");
    } finally {
      await holder.end().catch(() => undefined);
      await install.close();
    }
  });

  it("a comparison that waits on an assignment already holding the records suspends after it commits", async () => {
    const install = await installation("order2");
    const holder = await connect(install.url);
    try {
      const role = await install.roles.createRole({ actor, name: "Readers", permissions: [READ] });
      // Hold the assignment after its check: its insert waits on the Account row this session holds.
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM ekklesia_core_user WHERE id = $1 FOR UPDATE", [sam]);
      const before = await head(install);
      const assignment = install.roles.assignRole({ actor, roleId: role.id, userId: sam });
      await waitingOnLock(install.admin, "%insert into%ekklesia_core_role_assignment%");
      const comparison = install.reconcile([...core, ...signage], "startup-suspending");
      await waitingOnLock(install.admin, "%lock table%share row exclusive%");
      await holder.query("COMMIT");

      await assignment;
      await comparison;
      expect(await install.state(READ)).toBe("dormant");
      const recorded = (
        await rows<{ action: string }>(
          install.admin,
          "SELECT action FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position",
          [before],
        )
      ).map((row) => row.action);
      // Serial: the assignment, then the suspension of what it gives.
      expect(recorded.indexOf("role.assign")).toBeGreaterThanOrEqual(0);
      expect(recorded.indexOf("role.assign")).toBeLessThan(recorded.indexOf("permission.dormant"));
      expect(await install.allowed(sam, READ)).toBe(false);
    } finally {
      await holder.end().catch(() => undefined);
      await install.close();
    }
  });

  it("an extension that waits on the operator's recovery is decided on the recovered record", async () => {
    const install = await installation("order3");
    const holder = await connect(install.url);
    try {
      const role = await install.roles.createRole({ actor, name: "Readers", permissions: [READ] });
      const assigned = await install.roles.assignRole({
        actor,
        expiresAt: inDays(5),
        roleId: role.id,
        userId: sam,
      });
      await suspend(install, "dormant");
      // Hold the recovery inside its transaction, after its table lock.
      await holder.query("BEGIN");
      await holder.query(
        "SELECT 1 FROM ekklesia_core_permission_record WHERE permission_id = $1 FOR UPDATE",
        [READ],
      );
      const recovery = install.recover("people");
      await waitingOnLock(install.owner, "%ekklesia_core_permission_record%");
      const extension = code(
        install.roles.changeAssignmentExpiry({
          actor,
          assignmentId: assigned.id,
          expiresAt: inDays(30),
        }),
      );
      await waitingOnLock(install.admin, "%lock table%ekklesia_core_permission_record%share mode%");
      await holder.query("COMMIT");

      expect((await recovery).reactivated).toBe(2);
      expect(await extension).toBe("resolved");
      const recorded = (
        await rows<{ action: string }>(
          install.admin,
          `SELECT action FROM ekklesia_core_security_audit
            WHERE action IN ('permission.reactivate', 'role.assignment.expiry.change')
            ORDER BY position`,
        )
      ).map((row) => row.action);
      expect(recorded).toEqual([
        "permission.reactivate",
        "permission.reactivate",
        "role.assignment.expiry.change",
      ]);
    } finally {
      await holder.end().catch(() => undefined);
      await install.close();
    }
  });

  it("an unarchive that waits on a comparison suspending a permission is refused, and the role stays archived", async () => {
    const install = await installation("order4");
    const holder = await connect(install.url);
    try {
      const role = await install.roles.createRole({ actor, name: "Readers", permissions: [READ] });
      await install.roles.assignRole({ actor, roleId: role.id, userId: sam });
      await install.roles.archiveRole({ actor, roleId: role.id });
      await holder.query("BEGIN");
      await holder.query(
        "SELECT 1 FROM ekklesia_core_permission_record WHERE permission_id = $1 FOR UPDATE",
        [READ],
      );
      const comparison = install.reconcile([...core, ...signage], "startup-suspending");
      await waitingOnLock(install.admin, "%update%ekklesia_core_permission_record%");
      const unarchive = code(install.roles.unarchiveRole({ actor, roleId: role.id }));
      await waitingOnLock(install.admin, "%lock table%ekklesia_core_permission_record%share mode%");
      await holder.query("COMMIT");

      await comparison;
      expect(await unarchive).toBe("ROLE_PERMISSION_NOT_ACTIVE");
      expect((await install.roles.getRole(role.id))?.archivedAt).toBeDefined();
      expect(await actions(install)).not.toContain("role.unarchive");
    } finally {
      await holder.end().catch(() => undefined);
      await install.close();
    }
  });
});

describe("failure and retry", () => {
  it("fails a change, sanitized and with nothing written, when the records stay locked past the bound", async () => {
    const install = await installation("timeout");
    const holder = await connect(install.url);
    try {
      const role = await install.roles.createRole({ actor, name: "Readers", permissions: [READ] });
      const before = await head(install);
      // A comparison or recovery that never finishes, holding the table's lock.
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE ekklesia_core_permission_record IN SHARE ROW EXCLUSIVE MODE");
      const started = Date.now();
      expect(await code(install.roles.assignRole({ actor, roleId: role.id, userId: sam }))).toBe(
        "ROLE_ASSIGNMENT_CHANGE_FAILED",
      );
      expect(Date.now() - started).toBeGreaterThanOrEqual(PERMISSION_RECORD_LOCK_TIMEOUT_MS - 500);
      await holder.query("ROLLBACK");
      expect(await actions(install, before)).toEqual([]);
      // The bound was for that lock only: the next change goes through.
      expect(await code(install.roles.assignRole({ actor, roleId: role.id, userId: sam }))).toBe(
        "resolved",
      );
    } finally {
      await holder.end().catch(() => undefined);
      await install.close();
    }
  }, 40_000);

  it("rolls an extension back when its record cannot be written, and records one success on retry", async () => {
    const install = await installation("rollback");
    try {
      const role = await install.roles.createRole({ actor, name: "Readers", permissions: [READ] });
      const assigned = await install.roles.assignRole({
        actor,
        expiresAt: inDays(5),
        roleId: role.id,
        userId: sam,
      });
      const grant = await install.grants.createGrant({
        actor,
        expiresAt: inDays(5),
        permission: READ,
        sourceKind: "explicit",
        userId: ada,
      });
      await install.owner.query(
        `CREATE FUNCTION test_refuse_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           IF NEW.action IN ('role.assignment.expiry.change', 'grant.expiry.change') THEN
             RAISE EXCEPTION 'refused by test';
           END IF;
           RETURN NEW;
         END $$`,
      );
      await install.owner.query(
        `CREATE TRIGGER test_refuse_expiry BEFORE INSERT ON ekklesia_core_security_audit
           FOR EACH ROW EXECUTE FUNCTION test_refuse_expiry()`,
      );
      // One target, computed once: a retry must ask for exactly the same expiry, or it is a second
      // change rather than a retry.
      const target = inDays(30);
      const extendAssignment = () =>
        install.roles.changeAssignmentExpiry({
          actor,
          assignmentId: assigned.id,
          expiresAt: target,
        });
      const extendGrant = () =>
        install.grants.changeGrantExpiry({ actor, expiresAt: target, grantId: grant.id });

      expect(await code(extendAssignment())).toBe("ROLE_ASSIGNMENT_CHANGE_FAILED");
      expect(await code(extendGrant())).toBe("AUTHORIZATION_GRANT_CHANGE_FAILED");
      expect((await install.roles.getAssignment(assigned.id))?.expiresAt).toEqual(
        assigned.expiresAt,
      );
      expect((await install.grants.getGrant(grant.id))?.expiresAt).toEqual(grant.expiresAt);

      await install.owner.query("DROP TRIGGER test_refuse_expiry ON ekklesia_core_security_audit");
      // A retry succeeds once; repeating it changes nothing and records nothing.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await extendAssignment();
        await extendGrant();
      }
      const recorded = await rows<{ action: string; n: number }>(
        install.admin,
        `SELECT action, count(*)::int AS n FROM ekklesia_core_security_audit
          WHERE action IN ('role.assignment.expiry.change', 'grant.expiry.change')
          GROUP BY action ORDER BY action`,
      );
      expect(recorded).toEqual([
        { action: "grant.expiry.change", n: 1 },
        { action: "role.assignment.expiry.change", n: 1 },
      ]);
    } finally {
      await install.close();
    }
  });
});
