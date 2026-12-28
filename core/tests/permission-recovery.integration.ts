import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { appendSecurityAuditRecordWith, verifySecurityAudit } from "../src/audit/index.js";
import {
  acceptPermissionExpansions,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  normalizedSet,
  type ObservedPermission,
  PermissionRecoveryError,
  reactivatePermissionRecords,
  readPermissionRecords,
  reconcilePermissionRecords,
  startFreshPermissionRecords,
  startPermissionRecordReconciliation,
} from "../src/authorization/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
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
 * The host operator's recovery of suspended permission records (ADR 0087 §8, ADR 0089; Stage 2
 * plan, task 15a) against real PostgreSQL, under both the owner and the runtime credential: the
 * reactivation itself, migration 0020's capture boundary, and its serialization with the startup
 * comparison. Plain SQL stands for code holding only the runtime role, an installed module's
 * included.
 */

const execFileAsync = promisify(execFile);
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const cliPath = path.join(repositoryRoot, "core", "dist", "cli", "permission-records.js");
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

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

async function applyCoreMigrations(url: string, upTo = Number.MAX_SAFE_INTEGER): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-recovery-no-modules-"));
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
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

interface Installation {
  readonly url: string;
  readonly pool: Pool;
  /** The runtime role: the API, and every module's SQL. */
  readonly runtime: Client;
  /** The owner role: the host operator's migration credential. */
  readonly owner: Client;
  /** The bootstrap superuser: fixtures only. */
  readonly admin: Client;
  readonly roles: { readonly owner: string; readonly runtime: string };
  close(): Promise<void>;
}

/** `upTo` stops before a migration, standing for a database not yet migrated to it. */
async function installation(label: string, upTo?: number): Promise<Installation> {
  databaseCounter += 1;
  const name = `ekk_recov_${process.pid}_${databaseCounter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const restricted = await createRestrictedDatabase(name);
  const url = restricted.runtimeUrl;
  await applyCoreMigrations(url, upTo);
  if (upTo === undefined) {
    await assertRestrictedRuntime(url);
  }
  const { pool, close } = createValidatedPostgresPool(url);
  const runtime = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  const admin = await connect(adminUrlFor(url));
  const roles = restrictedDatabaseFor(url).roles;
  return {
    admin,
    close: async () => {
      await runtime.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await admin.end().catch(() => undefined);
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
    owner,
    pool,
    roles: { owner: roles.owner, runtime: roles.runtime },
    runtime,
    url,
  };
}

interface Unattributed {
  readonly table: string;
  readonly operation: string;
  readonly key?: string;
}

async function unattributed(audit: Installation): Promise<Unattributed[]> {
  return (
    await rows<{ metadata: Unattributed }>(
      audit.runtime,
      `SELECT metadata FROM ekklesia_core_security_audit
        WHERE action = 'database.change.unattributed' ORDER BY position`,
    )
  ).map((row) => row.metadata);
}

async function head(audit: Installation): Promise<number> {
  const [row] = await rows<{ head: string | null }>(
    audit.runtime,
    "SELECT max(position)::text AS head FROM ekklesia_core_security_audit",
  );
  return Number(row?.head ?? "0");
}

interface Recorded {
  readonly action: string;
  readonly actor_kind: string;
  readonly authority: string | null;
  readonly target_id: string | null;
  readonly permission_id: string | null;
  readonly metadata: Record<string, unknown>;
  readonly correlation_id: string | null;
}

async function recordsSince(audit: Installation, after: number): Promise<Recorded[]> {
  return rows<Recorded>(
    audit.runtime,
    `SELECT action, actor_kind, authority, target_id, permission_id, metadata, correlation_id
       FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position`,
    [after],
  );
}

function declared(
  permissionId: string,
  overrides: Partial<{
    scopes: string[];
    implies: string[];
    version: string;
    baseline: "public" | "authenticated" | "restricted";
  }> = {},
): ObservedPermission {
  return {
    declaration: {
      baseline: overrides.baseline ?? "restricted",
      description: `${permissionId}.`,
      implies: normalizedSet(overrides.implies ?? []),
      moduleVersion: overrides.version ?? "1.0.0",
      scopes: normalizedSet(overrides.scopes ?? []),
    },
    moduleId: permissionId.split(".")[0] ?? null,
    permissionId,
  };
}

const coreObserved: readonly ObservedPermission[] = CORE_PERMISSION_DECLARATIONS.map(
  (declaration) => ({
    declaration: {
      baseline: declaration.baseline,
      description: declaration.description,
      implies: [],
      moduleVersion: null,
      scopes: [],
    },
    moduleId: null,
    permissionId: declaration.id,
  }),
);

/** Core's administrative permission today (task 17 adds `core.authorization.roles.manage`). */
const ROLES_MANAGE = "core.authorization.grants.manage";
const signage = [declared("signage.view"), declared("signage.timelines.manage")];

const startup = (observed: readonly ObservedPermission[], correlationId = "startup-test") => ({
  actor: { kind: "system" } as const,
  audit: { correlationId },
  observed,
});

async function stateOf(audit: Installation, permissionId: string) {
  return (await readPermissionRecords(createAuthorizationDrizzleView(audit.pool))).find(
    (record) => record.permissionId === permissionId,
  );
}

/** The record table, as it stands: everything but the timestamps. */
async function snapshot(audit: Installation): Promise<unknown[]> {
  return rows(
    audit.runtime,
    `SELECT permission_id, module_id, state, approved_baseline, approved_scopes, approved_implies,
            approved_description, approved_module_version, pending_baseline, pending_scopes,
            pending_implies, pending_description, pending_module_version
       FROM ekklesia_core_permission_record ORDER BY permission_id`,
  );
}

async function recoveryError(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PermissionRecoveryError) {
      expect(error.message).not.toMatch(/select|update|insert|postgres|ekk_recov|password/iu);
      return error.code;
    }
    throw error;
  }
  throw new Error("expected a PermissionRecoveryError");
}

/** Waits, bounded, until `count` sessions in this database wait on a lock (an admin view). */
async function waitForLockWaiters(audit: Installation, count: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const [row] = await rows<{ waiting: number }>(
      audit.admin,
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((row?.waiting ?? 0) >= count) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`fewer than ${count} sessions waited on a lock`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A valid `permission.reactivate` record's metadata, for forging one as another role would. */
const forgedFacts = {
  approvedBaseline: "restricted",
  assignments: 0,
  currentBaseline: "restricted",
  descriptionChanged: false,
  fromState: "dormant",
  grants: 0,
  impliesDropped: 0,
  impliesPending: 0,
  roles: 0,
  scopesDropped: 0,
  scopesPending: 0,
};

/** Records `signage.view` dormant: registered, then its module removed. */
async function withDormantSignage(audit: Installation): Promise<void> {
  const db = createAuthorizationDrizzleView(audit.pool);
  await reconcilePermissionRecords(db, startup([...coreObserved, ...signage]));
  await reconcilePermissionRecords(db, startup(coreObserved, "startup-removed"));
}

describe.sequential("permission-record operator recovery (ADR 0087 §8, task 15a)", () => {
  it("connects as the role that owns the record table, which migration 0020 identifies by session_user", async () => {
    const audit = await installation("owner");
    try {
      const [owner] = await rows<{ is_owner: boolean; session: string }>(
        audit.owner,
        `SELECT session_user AS session,
                (SELECT r.oid FROM pg_roles AS r WHERE r.rolname = session_user)
                  = (SELECT relowner FROM pg_class WHERE oid = 'ekklesia_core_permission_record'::regclass) AS is_owner`,
      );
      expect(owner).toEqual({ is_owner: true, session: audit.roles.owner });
      const [runtime] = await rows<{ is_owner: boolean }>(
        audit.runtime,
        `SELECT (SELECT r.oid FROM pg_roles AS r WHERE r.rolname = session_user)
                  = (SELECT relowner FROM pg_class WHERE oid = 'ekklesia_core_permission_record'::regclass) AS is_owner`,
      );
      expect(runtime?.is_owner).toBe(false);
    } finally {
      await audit.close();
    }
  });

  it("reactivates a dormant registered permission, with one record, no platform owner, and no product Account", async () => {
    const audit = await installation("dormant");
    try {
      await withDormantSignage(audit);
      // Nobody exists in the product: no Account, no session, no grant, no platform owner.
      expect(
        await rows(
          audit.runtime,
          `SELECT (SELECT count(*) FROM ekklesia_core_user)::int AS users,
                  (SELECT count(*) FROM ekklesia_core_session)::int AS sessions,
                  (SELECT count(*) FROM ekklesia_core_platform_owner)::int AS owners,
                  (SELECT count(*) FROM ekklesia_core_grant)::int AS grants`,
        ),
      ).toEqual([{ grants: 0, owners: 0, sessions: 0, users: 0 }]);
      const before = await head(audit);
      const report = await reactivatePermissionRecords(audit.owner, {
        correlationId: "cli-test",
        observed: [...coreObserved, declared("signage.view", { version: "2.0.0+build.7" })],
        selection: { permissionIds: ["signage.view"] },
      });
      expect(report.reactivated).toBe(1);
      expect(await stateOf(audit, "signage.view")).toMatchObject({
        approved: { moduleVersion: "1.0.0", scopes: [], implies: [] },
        pending: null,
        state: "active",
      });
      const written = await recordsSince(audit, before);
      expect(written).toEqual([
        {
          action: "permission.reactivate",
          actor_kind: "operator",
          authority: "operator",
          correlation_id: "cli-test",
          metadata: {
            ...forgedFacts,
            approvedVersion: "1.0.0",
            currentBuild: "build.7",
            currentVersion: "2.0.0",
            moduleId: "signage",
          },
          permission_id: "signage.view",
          target_id: "signage.view",
        },
      ]);
      // Described exactly: nothing unattributed, and the chain verifies.
      expect(await unattributed(audit)).toEqual([]);
      // The migrated function matches the digest this release pins (ADR 0080 §6, layer 2).
      expect((await verifySecurityAudit(audit.pool)).integrity).toMatchObject({
        ok: true,
        problems: [],
      });
      // Its sibling, not selected, is untouched.
      expect((await stateOf(audit, "signage.timelines.manage"))?.state).toBe("dormant");
    } finally {
      await audit.close();
    }
  });

  it("reactivates a pending-review permission, and leaves a missing one dormant without writing anything", async () => {
    const audit = await installation("pending");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      await withDormantSignage(audit);
      // signage.view returns (pending review); signage.timelines.manage stays missing.
      await reconcilePermissionRecords(
        db,
        startup([...coreObserved, declared("signage.view")], "startup-returned"),
      );
      expect((await stateOf(audit, "signage.view"))?.state).toBe("pending_review");
      const before = await head(audit);
      const tableBefore = await snapshot(audit);
      // The missing one alone: nothing to do, nothing written.
      const refused = await reactivatePermissionRecords(audit.owner, {
        observed: [...coreObserved, declared("signage.view")],
        selection: { permissionIds: ["signage.timelines.manage", "signage.nonexistent"] },
      });
      expect(refused.reactivated).toBe(0);
      expect(refused.plans.map((plan) => plan.kind)).toEqual(["unknown", "not-registered"]);
      expect(await snapshot(audit)).toEqual(tableBefore);
      expect(await head(audit)).toBe(before);
      // The whole module: the returned one only.
      const report = await reactivatePermissionRecords(audit.owner, {
        observed: [...coreObserved, declared("signage.view")],
        selection: { moduleIds: ["signage"] },
      });
      expect(report.plans.map((plan) => [plan.permissionId, plan.kind])).toEqual([
        ["signage.timelines.manage", "not-registered"],
        ["signage.view", "reactivate"],
      ]);
      expect(
        (await recordsSince(audit, before)).map((r) => [r.action, r.metadata.fromState]),
      ).toEqual([["permission.reactivate", "pending_review"]]);
      expect(await stateOf(audit, "signage.view")).toMatchObject({
        pending: null,
        state: "active",
      });
      expect((await stateOf(audit, "signage.timelines.manage"))?.state).toBe("dormant");
      expect(await unattributed(audit)).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("leaves a wider current declaration pending, and uses the intersection for a mixed change", async () => {
    const audit = await installation("intersection");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const approved = [
        declared("people.records.read", { scopes: ["people.team"] }),
        declared("people.records.edit", {
          implies: ["people.records.read", "people.records.export"],
          scopes: ["people.team", "people.site"],
        }),
      ];
      await reconcilePermissionRecords(db, startup([...coreObserved, ...approved]));
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-removed"));
      // The module returns: `read` wider (a new scope type, a looser baseline); `edit` mixed (one
      // `implies` target and one scope type swapped for others).
      const current = [
        declared("people.records.read", {
          baseline: "authenticated",
          scopes: ["people.team", "people.region"],
          version: "2.0.0",
        }),
        declared("people.records.edit", {
          implies: ["people.records.read", "people.records.delete"],
          scopes: ["people.team", "people.region"],
          version: "2.0.0",
        }),
      ];
      await reconcilePermissionRecords(db, startup([...coreObserved, ...current], "startup-back"));
      const before = await head(audit);
      await reactivatePermissionRecords(audit.owner, {
        observed: [...coreObserved, ...current],
        selection: { moduleIds: ["people"] },
      });
      expect(await stateOf(audit, "people.records.read")).toMatchObject({
        approved: { baseline: "restricted", moduleVersion: "1.0.0", scopes: ["people.team"] },
        pending: { baseline: "authenticated", scopes: ["people.region", "people.team"] },
        state: "active",
      });
      expect(await stateOf(audit, "people.records.edit")).toMatchObject({
        approved: {
          baseline: "restricted",
          implies: ["people.records.read"],
          moduleVersion: "2.0.0",
          scopes: ["people.team"],
        },
        pending: {
          implies: ["people.records.delete", "people.records.read"],
          scopes: ["people.region", "people.team"],
        },
        state: "active",
      });
      const written = await recordsSince(audit, before);
      expect(written.map((record) => [record.permission_id, record.metadata])).toEqual([
        [
          "people.records.edit",
          expect.objectContaining({
            approvedBaseline: "restricted",
            currentBaseline: "restricted",
            impliesDropped: 1,
            impliesPending: 1,
            scopesDropped: 1,
            scopesPending: 1,
          }),
        ],
        [
          "people.records.read",
          expect.objectContaining({
            approvedBaseline: "restricted",
            currentBaseline: "authenticated",
            impliesDropped: 0,
            scopesDropped: 0,
            scopesPending: 1,
          }),
        ],
      ]);
      expect(await unattributed(audit)).toEqual([]);
      // A start straight afterwards, with the same registry, writes nothing and approves nothing.
      const settled = await head(audit);
      const table = await snapshot(audit);
      await reconcilePermissionRecords(db, startup([...coreObserved, ...current], "startup-again"));
      expect(await head(audit)).toBe(settled);
      expect(await snapshot(audit)).toEqual(table);
    } finally {
      await audit.close();
    }
  });

  it("creates no grant or role assignment, and counts the preserved holders it lets authorize again", async () => {
    const audit = await installation("holders");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      await reconcilePermissionRecords(db, startup([...coreObserved, ...signage]));
      // A role with signage.view, assigned to one Account, and one direct grant, all before the
      // module was removed. Written directly by the bootstrap superuser, as fixtures.
      const account = "u_holder";
      await audit.runtime.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ($1, 'Holder', 'holder@example.test', true, now(), now())`,
        [account],
      );
      const [role] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_role (name, description, created_by_actor_type)
           VALUES ('Screens', 'Screens.', 'system') RETURNING id`,
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_role_permission (role_id, permission_id, added_by_actor_type)
           VALUES ($1, 'signage.view', 'system')`,
        [role?.id],
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_role_assignment (user_id, role_id, created_by_actor_type)
           VALUES ($1, $2, 'system')`,
        [account, role?.id],
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
           VALUES ($1, 'signage.view', 'explicit', 'system')`,
        [account],
      );
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-removed"));
      const counts = async () =>
        rows(
          audit.runtime,
          `SELECT (SELECT count(*) FROM ekklesia_core_grant)::int AS grants,
                  (SELECT count(*) FROM ekklesia_core_role)::int AS roles,
                  (SELECT count(*) FROM ekklesia_core_role_permission)::int AS entries,
                  (SELECT count(*) FROM ekklesia_core_role_assignment)::int AS assignments,
                  (SELECT count(*) FROM ekklesia_core_platform_owner)::int AS owners`,
        );
      const holdersBefore = await counts();
      const before = await head(audit);
      await reactivatePermissionRecords(audit.owner, {
        observed: [...coreObserved, ...signage],
        selection: { moduleIds: ["signage"] },
      });
      expect(await counts()).toEqual(holdersBefore);
      const written = await recordsSince(audit, before);
      expect(written.map((record) => record.action)).toEqual([
        "permission.reactivate",
        "permission.reactivate",
      ]);
      expect(written.find((r) => r.permission_id === "signage.view")?.metadata).toMatchObject({
        assignments: 1,
        grants: 1,
        roles: 1,
      });
      expect(
        written.find((r) => r.permission_id === "signage.timelines.manage")?.metadata,
      ).toMatchObject({
        assignments: 0,
        grants: 0,
        roles: 0,
      });
    } finally {
      await audit.close();
    }
  });

  it("changes nothing when its record cannot be written, and nothing more when run again", async () => {
    const audit = await installation("rollback");
    try {
      await withDormantSignage(audit);
      const tableBefore = await snapshot(audit);
      const before = await head(audit);
      // The audit store refuses every append (a fault the owner injects).
      await audit.owner.query(
        `CREATE FUNCTION test_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$
           BEGIN RAISE EXCEPTION 'audit store unavailable'; END; $$`,
      );
      await audit.owner.query(
        `CREATE TRIGGER test_refuse_audit BEFORE INSERT ON ekklesia_core_security_audit
           FOR EACH ROW EXECUTE FUNCTION test_refuse_audit()`,
      );
      expect(
        await recoveryError(
          reactivatePermissionRecords(audit.owner, {
            observed: [...coreObserved, ...signage],
            selection: { moduleIds: ["signage"] },
          }),
        ),
      ).toBe("PERMISSION_RECOVERY_FAILED");
      await audit.owner.query("DROP TRIGGER test_refuse_audit ON ekklesia_core_security_audit");
      await audit.owner.query("DROP FUNCTION test_refuse_audit()");
      expect(await snapshot(audit)).toEqual(tableBefore);
      expect(await head(audit)).toBe(before);
      // Run again: once each; and a third time: nothing.
      const first = await reactivatePermissionRecords(audit.owner, {
        observed: [...coreObserved, ...signage],
        selection: { moduleIds: ["signage"] },
      });
      expect(first.reactivated).toBe(2);
      const once = await head(audit);
      const again = await reactivatePermissionRecords(audit.owner, {
        observed: [...coreObserved, ...signage],
        selection: { moduleIds: ["signage"], permissionIds: ["signage.view"] },
      });
      expect(again.reactivated).toBe(0);
      expect(again.plans.map((plan) => plan.kind)).toEqual(["already-active"]);
      expect(await head(audit)).toBe(once);
      expect(
        (await recordsSince(audit, before)).filter((r) => r.action === "permission.reactivate"),
      ).toHaveLength(2);
    } finally {
      await audit.close();
    }
  });

  it("restores Core's own administrative permission after a rollback to an older Core and a roll-forward", async () => {
    const audit = await installation("core-rollback");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-current"));
      // An older Core that does not declare the permission a review needs.
      const older = coreObserved.filter((entry) => entry.permissionId !== ROLES_MANAGE);
      await reconcilePermissionRecords(db, startup(older, "startup-older"));
      expect((await stateOf(audit, ROLES_MANAGE))?.state).toBe("dormant");
      // Rolled forward: it returns only as pending review, and nobody could review it.
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-forward"));
      expect((await stateOf(audit, ROLES_MANAGE))?.state).toBe("pending_review");
      const before = await head(audit);
      const report = await reactivatePermissionRecords(audit.owner, {
        observed: coreObserved,
        selection: { core: true },
      });
      expect(report.plans.map((plan) => [plan.permissionId, plan.kind])).toEqual([
        [ROLES_MANAGE, "reactivate"],
      ]);
      expect((await stateOf(audit, ROLES_MANAGE))?.state).toBe("active");
      expect(await recordsSince(audit, before)).toEqual([
        expect.objectContaining({
          action: "permission.reactivate",
          metadata: expect.not.objectContaining({ moduleId: expect.anything() }),
          permission_id: ROLES_MANAGE,
        }),
      ]);
      expect(await unattributed(audit)).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("refuses the runtime role, before anything is written, even when it may SET ROLE to the owner", async () => {
    const audit = await installation("refuse-runtime");
    try {
      await withDormantSignage(audit);
      const tableBefore = await snapshot(audit);
      const input = {
        observed: [...coreObserved, ...signage],
        selection: { core: true, moduleIds: ["signage"] },
      };
      expect(await recoveryError(reactivatePermissionRecords(audit.runtime, input))).toBe(
        "PERMISSION_RECOVERY_NOT_OWNER",
      );
      await audit.admin.query(`GRANT "${audit.roles.owner}" TO "${audit.roles.runtime}"`);
      await audit.runtime.query(`SET ROLE "${audit.roles.owner}"`);
      expect(await recoveryError(reactivatePermissionRecords(audit.runtime, input))).toBe(
        "PERMISSION_RECOVERY_NOT_OWNER",
      );
      await audit.runtime.query("RESET ROLE");
      await audit.admin.query(`REVOKE "${audit.roles.owner}" FROM "${audit.roles.runtime}"`);
      expect(await snapshot(audit)).toEqual(tableBefore);
    } finally {
      await audit.close();
    }
  });

  it("records a return to active as unattributed unless the owner's own session describes it exactly", async () => {
    const audit = await installation("forgery");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const modules = ["alpha", "beta", "gamma", "delta", "epsilon"].map((id) =>
        declared(`${id}.view`),
      );
      await reconcilePermissionRecords(db, startup([...coreObserved, ...modules]));
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-removed"));
      const forge = async (client: Client, permissionId: string, scopes: string[] = []) => {
        await client.query("BEGIN");
        await appendSecurityAuditRecordWith(client, {
          action: "permission.reactivate",
          actor: { kind: "operator" },
          authority: "operator",
          metadata: { ...forgedFacts, moduleId: permissionId.split(".")[0] ?? "" },
          permissionId,
          targetId: permissionId,
        });
        await client.query(
          `UPDATE ekklesia_core_permission_record SET state = 'active', approved_scopes = $2
            WHERE permission_id = $1`,
          [permissionId, scopes],
        );
        await client.query("COMMIT");
      };
      // 1. The runtime role, with a forged record naming the change exactly.
      await forge(audit.runtime, "alpha.view");
      // 2. The runtime role, allowed to SET ROLE to the owner: current_user is the owner,
      //    session_user is not.
      await audit.admin.query(`GRANT "${audit.roles.owner}" TO "${audit.roles.runtime}"`);
      await audit.runtime.query(`SET ROLE "${audit.roles.owner}"`);
      await forge(audit.runtime, "beta.view");
      await audit.runtime.query("RESET ROLE");
      await audit.admin.query(`REVOKE "${audit.roles.owner}" FROM "${audit.roles.runtime}"`);
      // 3. The runtime role through an owner-owned SECURITY DEFINER function: inside it,
      //    current_user is the owner, session_user is not.
      await audit.owner.query(
        `CREATE FUNCTION test_definer_reactivate(target text) RETURNS void
           LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
           UPDATE ekklesia_core_permission_record SET state = 'active' WHERE permission_id = target $$`,
      );
      await audit.owner.query(
        `GRANT EXECUTE ON FUNCTION test_definer_reactivate(text) TO "${audit.roles.runtime}"`,
      );
      await audit.runtime.query("BEGIN");
      await appendSecurityAuditRecordWith(audit.runtime, {
        action: "permission.reactivate",
        actor: { kind: "operator" },
        authority: "operator",
        metadata: { ...forgedFacts, moduleId: "gamma" },
        permissionId: "gamma.view",
        targetId: "gamma.view",
      });
      await audit.runtime.query("SELECT test_definer_reactivate('gamma.view')");
      await audit.runtime.query("COMMIT");
      await audit.owner.query("DROP FUNCTION test_definer_reactivate(text)");
      // 4. The owner's own session, naming the change, but widening what was approved.
      await forge(audit.owner, "delta.view", ["delta.team"]);
      // 5. The owner's own session, naming the change exactly: attributed (the control).
      await forge(audit.owner, "epsilon.view");

      for (const id of ["alpha.view", "beta.view", "gamma.view", "delta.view", "epsilon.view"]) {
        expect((await stateOf(audit, id))?.state).toBe("active");
      }
      expect(await unattributed(audit)).toEqual([
        { key: "alpha.view", operation: "update", table: "ekklesia_core_permission_record" },
        { key: "beta.view", operation: "update", table: "ekklesia_core_permission_record" },
        { key: "gamma.view", operation: "update", table: "ekklesia_core_permission_record" },
        { key: "delta.view", operation: "update", table: "ekklesia_core_permission_record" },
      ]);
      // A return to active described by anything else stays unattributed too, as in 0018.
      await reconcilePermissionRecords(
        db,
        startup([...coreObserved, declared("zeta.view")], "startup-zeta"),
      );
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-zeta-gone"));
      await audit.owner.query("BEGIN");
      await appendSecurityAuditRecordWith(audit.owner, {
        action: "permission.returned",
        actor: { kind: "system" },
        metadata: { moduleId: "zeta" },
        permissionId: "zeta.view",
        targetId: "zeta.view",
      });
      await audit.owner.query(
        "UPDATE ekklesia_core_permission_record SET state = 'active' WHERE permission_id = 'zeta.view'",
      );
      await audit.owner.query("COMMIT");
      expect((await unattributed(audit)).at(-1)).toEqual({
        key: "zeta.view",
        operation: "update",
        table: "ekklesia_core_permission_record",
      });
    } finally {
      await audit.close();
    }
  });

  it("refuses a database not migrated to 0023, and a busy record table, with sanitized errors", async () => {
    // Through 0022: every command reads and writes the records' relationship-grant flag, which
    // migration 0023 adds, so each refuses before reading anything.
    const unmigrated = await installation("unmigrated", 23);
    try {
      const selection = { moduleIds: ["signage"] };
      expect(
        await recoveryError(
          reactivatePermissionRecords(unmigrated.owner, { observed: coreObserved, selection }),
        ),
      ).toBe("PERMISSION_RECOVERY_NOT_MIGRATED");
      expect(
        await recoveryError(
          startFreshPermissionRecords(unmigrated.owner, {
            observed: coreObserved,
            permissionIds: ["signage.view"],
          }),
        ),
      ).toBe("PERMISSION_RECOVERY_NOT_MIGRATED");
      expect(
        await recoveryError(
          acceptPermissionExpansions(unmigrated.owner, {
            observed: coreObserved,
            permissionIds: ["signage.view"],
          }),
        ),
      ).toBe("PERMISSION_RECOVERY_NOT_MIGRATED");
    } finally {
      await unmigrated.close();
    }
    const audit = await installation("busy");
    const holder = await connect(ownerUrlFor(audit.url));
    try {
      await withDormantSignage(audit);
      const tableBefore = await snapshot(audit);
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE ekklesia_core_permission_record IN SHARE ROW EXCLUSIVE MODE");
      expect(
        await recoveryError(
          reactivatePermissionRecords(audit.owner, {
            lockTimeoutMs: 200,
            observed: [...coreObserved, ...signage],
            selection: { moduleIds: ["signage"] },
          }),
        ),
      ).toBe("PERMISSION_RECOVERY_BUSY");
      await holder.query("ROLLBACK");
      expect(await snapshot(audit)).toEqual(tableBefore);
    } finally {
      await holder.end().catch(() => undefined);
      await audit.close();
    }
  });

  it("serializes with a start's comparison in either order, and a start never approves an expansion", async () => {
    const audit = await installation("serialize");
    const holder = await connect(ownerUrlFor(audit.url));
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const approved = [declared("people.records.read")];
      const wider = [
        declared("people.records.read", { scopes: ["people.team"], version: "2.0.0" }),
      ];
      await reconcilePermissionRecords(db, startup([...coreObserved, ...approved]));
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-removed"));
      // Order 1: a start (whose module set lacks `people`) holds the lock first; recovery waits,
      // then reads what it committed.
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE ekklesia_core_permission_record IN SHARE ROW EXCLUSIVE MODE");
      const starting = reconcilePermissionRecords(
        db,
        startup([...coreObserved, ...wider], "startup-wider"),
      );
      await waitForLockWaiters(audit, 1);
      const recovering = reactivatePermissionRecords(audit.owner, {
        observed: [...coreObserved, ...wider],
        selection: { moduleIds: ["people"] },
      });
      await waitForLockWaiters(audit, 2);
      await holder.query("COMMIT");
      await starting;
      const first = await recovering;
      expect(first.reactivated).toBe(1);
      // The start made it pending review with the wider declaration; recovery then reactivated the
      // approved part only, and left the new scope type pending.
      expect(await stateOf(audit, "people.records.read")).toMatchObject({
        approved: { scopes: [] },
        pending: { scopes: ["people.team"] },
        state: "active",
      });
      // Order 2: recovery holds nothing to do now; a start with the same wider registry comes
      // after, waits for a held lock, and changes nothing: it never approves the expansion.
      const settled = await head(audit);
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE ekklesia_core_permission_record IN SHARE ROW EXCLUSIVE MODE");
      const again = reconcilePermissionRecords(
        db,
        startup([...coreObserved, ...wider], "startup-2"),
      );
      await waitForLockWaiters(audit, 1);
      await holder.query("COMMIT");
      await again;
      expect(await head(audit)).toBe(settled);
      expect(await stateOf(audit, "people.records.read")).toMatchObject({
        approved: { scopes: [] },
        pending: { scopes: ["people.team"] },
      });
      // A start whose registry lacks the module, queued behind a recovery: it decides afresh, and
      // records it (ADR 0087 §3: one start decides). Recovery is not sticky.
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-removed-again"));
      await reconcilePermissionRecords(db, startup([...coreObserved, ...wider], "startup-back"));
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE ekklesia_core_permission_record IN SHARE ROW EXCLUSIVE MODE");
      const recoveringFirst = reactivatePermissionRecords(audit.owner, {
        observed: [...coreObserved, ...wider],
        selection: { moduleIds: ["people"] },
      });
      await waitForLockWaiters(audit, 1);
      const removing = reconcilePermissionRecords(db, startup(coreObserved, "startup-stale"));
      await waitForLockWaiters(audit, 2);
      const removedAt = await head(audit);
      await holder.query("COMMIT");
      await recoveringFirst;
      await removing;
      expect(
        (await recordsSince(audit, removedAt)).map((r) => [r.action, r.permission_id]),
      ).toEqual([
        ["permission.reactivate", "people.records.read"],
        ["permission.dormant", "people.records.read"],
      ]);
      expect((await stateOf(audit, "people.records.read"))?.state).toBe("dormant");
      expect(await unattributed(audit)).toEqual([]);
    } finally {
      await holder.end().catch(() => undefined);
      await audit.close();
    }
  });

  it("stops a start's retry that read the records before a recovery, so a stale observation cannot undo it", async () => {
    const audit = await installation("stale-retry");
    try {
      await withDormantSignage(audit);
      const db = createAuthorizationDrizzleView(audit.pool);
      // signage returns, pending review.
      await reconcilePermissionRecords(db, startup([...coreObserved, ...signage], "startup-back"));
      // A start whose module mount is empty: its write fails (a fault only the runtime role meets),
      // after it read the records.
      await audit.owner.query("CREATE TABLE test_fail_runtime_writes (on_ boolean)");
      await audit.owner.query("INSERT INTO test_fail_runtime_writes VALUES (true)");
      await audit.owner.query(
        `CREATE FUNCTION test_fail_runtime() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
           SET search_path = pg_catalog, public AS $$
           BEGIN
             IF session_user = '${audit.roles.runtime}' AND EXISTS (SELECT 1 FROM test_fail_runtime_writes) THEN
               RAISE EXCEPTION 'injected';
             END IF;
             RETURN NEW;
           END; $$`,
      );
      await audit.owner.query(
        `CREATE TRIGGER test_fail_runtime BEFORE UPDATE ON ekklesia_core_permission_record
           FOR EACH ROW EXECUTE FUNCTION test_fail_runtime()`,
      );
      const logged: string[] = [];
      const reconciliation = await startPermissionRecordReconciliation({
        db,
        delaysMs: [50],
        input: startup(coreObserved, "startup-empty-mount"),
        log: (line) => logged.push(line),
      });
      try {
        expect(reconciliation.state()).toBe("retrying");
        // The operator recovers meanwhile.
        const report = await reactivatePermissionRecords(audit.owner, {
          observed: [...coreObserved, ...signage],
          selection: { moduleIds: ["signage"] },
        });
        expect(report.reactivated).toBe(2);
        // The fault clears; the next retry sees the records changed since it read them, and stops.
        await audit.owner.query("DELETE FROM test_fail_runtime_writes");
        const deadline = Date.now() + 10_000;
        while (reconciliation.state() === "retrying" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(reconciliation.state()).toBe("superseded");
      } finally {
        await reconciliation.stop();
      }
      expect((await stateOf(audit, "signage.view"))?.state).toBe("active");
      expect((await stateOf(audit, "signage.timelines.manage"))?.state).toBe("active");
      expect(logged.join("\n")).not.toMatch(/injected|select|update/iu);
      await audit.owner.query("DROP TRIGGER test_fail_runtime ON ekklesia_core_permission_record");
    } finally {
      await audit.close();
    }
  });
});

describe.sequential("pnpm permissions:records and permissions:reactivate, as an operator runs them", () => {
  async function cli(
    args: readonly string[],
    environment: Record<string, string>,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    try {
      const result = await execFileAsync(process.execPath, [cliPath, ...args], {
        cwd: repositoryRoot,
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "development", ...environment },
        timeout: 60_000,
      });
      return { code: 0, stderr: result.stderr, stdout: result.stdout };
    } catch (error) {
      const failed = error as { code?: number; stdout?: string; stderr?: string };
      return {
        code: typeof failed.code === "number" ? failed.code : 1,
        stderr: failed.stderr ?? "",
        stdout: failed.stdout ?? "",
      };
    }
  }

  it("says on one line which of a module's permissions are active, for the installer to keep", async () => {
    const audit = await installation("cli-active");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const active = async (moduleId: string) => {
        const said = await cli(["--active", "--module", moduleId], {
          EKKLESIA_MIGRATION_DATABASE_URL: ownerUrlFor(audit.url),
          // No module is read: the one it is asked about may be what is being taken out.
          EKKLESIA_MODULES_DIR: path.join(tmpdir(), "ekklesia-recovery-nowhere"),
        });
        expect(said).toMatchObject({ code: 0, stderr: "" });
        return said.stdout;
      };
      await reconcilePermissionRecords(db, startup([...coreObserved, ...signage]));
      expect(await active("signage")).toBe(
        "Active permissions: signage.timelines.manage signage.view\n",
      );
      // One the module stopped declaring waits for a decision, and isn't kept.
      const left = signage.filter(
        ({ permissionId }) => permissionId !== "signage.timelines.manage",
      );
      await reconcilePermissionRecords(db, startup([...coreObserved, ...left], "startup-left"));
      expect(await active("signage")).toBe("Active permissions: signage.view\n");
      expect(await active("people")).toBe("Active permissions: none\n");
    } finally {
      await audit.close();
    }
  });

  it("lists, dry-runs, and reactivates through the built command, and prints nothing it must not", async () => {
    const audit = await installation("cli");
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-recovery-cli-modules-"));
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const older = coreObserved.filter((entry) => entry.permissionId !== ROLES_MANAGE);
      await reconcilePermissionRecords(db, startup(coreObserved));
      await reconcilePermissionRecords(db, startup(older, "startup-older"));
      const ownerUrl = ownerUrlFor(audit.url);
      const env = { EKKLESIA_MIGRATION_DATABASE_URL: ownerUrl, EKKLESIA_MODULES_DIR: modules };
      const secret = new URL(ownerUrl).password;
      // A connection nothing listens on, with a password of its own, built from parts at run time.
      const unreachableUrl = new URL("postgresql://127.0.0.1:1/nowhere");
      unreachableUrl.username = "someone";
      unreachableUrl.password = `pw-${randomBytes(6).toString("hex")}`;

      const listed = await cli(["--list"], env);
      expect({ code: listed.code, stderr: listed.stderr }).toEqual({ code: 0, stderr: "" });
      expect(listed.stdout).toContain(`${ROLES_MANAGE} (Core), dormant: active`);
      const dry = await cli(["--reactivate", "--core", "--dry-run"], env);
      expect(dry.code).toBe(0);
      expect(dry.stdout).toContain(
        "Would reactivate 1 permission record (dry run; nothing was changed)",
      );
      expect((await stateOf(audit, ROLES_MANAGE))?.state).toBe("dormant");
      const done = await cli(["--reactivate", "--core"], env);
      expect(done.code).toBe(0);
      expect(done.stdout).toContain(
        "Reactivated 1 permission record, each recorded as permission.reactivate",
      );
      expect((await stateOf(audit, ROLES_MANAGE))?.state).toBe("active");
      const repeat = await cli(["--reactivate", "--core"], env);
      expect(repeat.stdout).toContain("Nothing to reactivate; nothing was changed.");

      // The runtime role's credential is refused before any connection.
      const asRuntime = await cli(["--reactivate", "--core"], {
        DATABASE_URL: audit.url,
        EKKLESIA_MODULES_DIR: modules,
      });
      expect(asRuntime.code).toBe(1);
      expect(asRuntime.stderr).toContain("never as the runtime role");
      // An unreachable database, an invalid module package, and bad arguments: fixed messages.
      const unreachable = await cli(["--list"], {
        EKKLESIA_MIGRATION_DATABASE_URL: unreachableUrl.toString(),
        EKKLESIA_MODULES_DIR: modules,
      });
      expect(unreachable.code).toBe(1);
      expect(unreachable.stderr).toContain(
        "Could not connect to the database. Nothing was changed",
      );
      const broken = path.join(modules, "broken");
      await mkdir(broken);
      await writeFile(path.join(broken, "ekklesia.module.json"), "{ not json");
      const invalid = await cli(["--reactivate", "--core"], env);
      expect(invalid.code).toBe(1);
      expect(invalid.stderr).toContain("Nothing was changed.");
      await rm(broken, { force: true, recursive: true });
      const usage = await cli(["--reactivate"], env);
      expect(usage.code).toBe(1);
      expect(usage.stderr).toContain("Usage:");
      for (const output of [listed, dry, done, repeat, asRuntime, unreachable, invalid, usage]) {
        const text = output.stdout + output.stderr;
        expect(text).not.toContain(secret);
        expect(text).not.toContain(unreachableUrl.password);
        expect(text).not.toMatch(/SELECT|UPDATE|ekk_recov|at .*\.js:\d+/u);
      }
    } finally {
      await rm(modules, { force: true, recursive: true });
      await audit.close();
    }
  });

  it("starts a permission fresh and refuses an ineligible expansion through the built command (ADR 0093)", async () => {
    const audit = await installation("clifresh");
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-recovery-cli-modules-"));
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      await reconcilePermissionRecords(db, startup(coreObserved));
      await audit.runtime.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ('u_cli', 'Member', 'cli@example.test', true, now(), now())`,
      );
      await audit.runtime.query(
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
           VALUES ('u_cli', $1, 'explicit', 'system')`,
        [ROLES_MANAGE],
      );
      const older = coreObserved.filter((entry) => entry.permissionId !== ROLES_MANAGE);
      await reconcilePermissionRecords(db, startup(older, "startup-older"));
      const ownerUrl = ownerUrlFor(audit.url);
      const env = { EKKLESIA_MIGRATION_DATABASE_URL: ownerUrl, EKKLESIA_MODULES_DIR: modules };
      const secret = new URL(ownerUrl).password;

      const dry = await cli(["--start-fresh", "--permission", ROLES_MANAGE, "--dry-run"], env);
      expect(dry.code).toBe(0);
      expect(dry.stdout).toContain("Would start 1 permission fresh (dry run; nothing was changed)");
      expect(dry.stdout).toContain(`${ROLES_MANAGE} (Core): removed from 0 roles`);
      expect(dry.stdout).toContain("1 grant and 0 relationship grants revoked");
      expect((await stateOf(audit, ROLES_MANAGE))?.state).toBe("dormant");
      const fresh = await cli(["--start-fresh", "--permission", ROLES_MANAGE], env);
      expect(fresh.code).toBe(0);
      expect(fresh.stdout).toContain("Started 1 permission fresh");
      expect((await stateOf(audit, ROLES_MANAGE))?.state).toBe("active");
      expect(
        await rows(audit.runtime, "SELECT 1 FROM ekklesia_core_grant WHERE revoked_at IS NULL"),
      ).toEqual([]);
      expect(await unattributed(audit)).toEqual([
        // The fixture's own grant, written around the stores: unattributed, as it should be.
        expect.objectContaining({ operation: "insert", table: "ekklesia_core_grant" }),
      ]);
      // Now active: starting it fresh again is refused, naming it.
      const again = await cli(["--start-fresh", "--permission", ROLES_MANAGE], env);
      expect(again.code).toBe(1);
      expect(again.stderr).toContain(`${ROLES_MANAGE}: A selected permission is not in a state`);
      // No Core permission has an expansion pending: accepting is refused, naming it.
      const accept = await cli(["--accept-expansion", "--permission", ROLES_MANAGE], env);
      expect(accept.code).toBe(1);
      expect(accept.stderr).toContain(`${ROLES_MANAGE}: A selected permission is not in a state`);
      const usage = await cli(["--start-fresh", "--core"], env);
      expect(usage.code).toBe(1);
      expect(usage.stderr).toContain("take --permission only");
      for (const output of [dry, fresh, again, accept, usage]) {
        const text = output.stdout + output.stderr;
        expect(text).not.toContain(secret);
        expect(text).not.toMatch(/SELECT|UPDATE|DELETE|ekk_recov|at .*\.js:\d+/u);
      }
    } finally {
      await rm(modules, { force: true, recursive: true });
      await audit.close();
    }
  });
});
