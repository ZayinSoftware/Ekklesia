import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SYSTEM_ACTOR,
  createUserActor,
  type EkklesiaUserId,
  type PermissionId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { appendSecurityAuditRecordWith, verifySecurityAudit } from "../src/audit/index.js";
import {
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  createPermissionRegistry,
  createRoleStore,
  normalizedSet,
  type ObservedPermission,
  type PermissionRegistry,
  RoleStoreError,
  readPermissionRecords,
  reconcilePermissionRecords,
  startPermissionRecordReconciliation,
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
 * ADR 0076 slice 2 and ADR 0087 against real PostgreSQL, as the runtime role: roles, assignments,
 * and permission records, their capture triggers, the startup comparison, and the role store's
 * rules. Plain SQL stands for an operator or a tool editing rows; the stores stand for Core.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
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
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-roles-18-no-modules-"));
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
  /** The runtime role, as the API is. */
  readonly admin: Client;
  /** The owner role: TRUNCATE. */
  readonly owner: Client;
  close(): Promise<void>;
}

/** `upTo` stops before migration 0018, standing for a new image started ahead of its migration. */
async function installation(label: string, upTo?: number): Promise<Installation> {
  databaseCounter += 1;
  const name = `ekk_roles18_${process.pid}_${databaseCounter}_${label}_${randomBytes(3).toString("hex")}`;
  trackedDatabases.add(name);
  const restricted = await createRestrictedDatabase(name);
  const url = restricted.runtimeUrl;
  await applyCoreMigrations(url, upTo);
  if (upTo === undefined) {
    await assertRestrictedRuntime(url);
  }
  const { pool, close } = createValidatedPostgresPool(url);
  const admin = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  return {
    admin,
    close: async () => {
      await admin.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await close();
      await dropRestrictedDatabase(name);
      trackedDatabases.delete(name);
    },
    owner,
    pool,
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
      audit.admin,
      `SELECT metadata FROM ekklesia_core_security_audit
        WHERE action = 'database.change.unattributed' ORDER BY position`,
    )
  ).map((row) => row.metadata);
}

async function head(audit: Installation): Promise<number> {
  const [row] = await rows<{ head: string | null }>(
    audit.admin,
    "SELECT max(position)::text AS head FROM ekklesia_core_security_audit",
  );
  return Number(row?.head ?? "0");
}

interface Recorded {
  readonly action: string;
  readonly target_id: string | null;
  readonly permission_id: string | null;
  readonly subject_account_id: string | null;
  readonly scope: string | null;
  readonly metadata: Record<string, unknown>;
  readonly correlation_id: string | null;
}

async function recordsSince(audit: Installation, after: number): Promise<Recorded[]> {
  return rows<Recorded>(
    audit.admin,
    `SELECT action, target_id, permission_id, subject_account_id, scope, metadata, correlation_id
       FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position`,
    [after],
  );
}

async function seedUser(audit: Installation, id: string): Promise<EkklesiaUserId> {
  await audit.admin.query(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, 'Test User', $2, false, now(), now())`,
    [id, `${id}@example.test`],
  );
  return id as EkklesiaUserId;
}

function declared(
  permissionId: string,
  overrides: Partial<{ scopes: string[]; implies: string[]; version: string }> = {},
): ObservedPermission {
  return {
    declaration: {
      baseline: "restricted",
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

const signage = [declared("signage.view"), declared("signage.timelines.manage")];
const people = [
  declared("people.records.read", { scopes: ["people.team"] }),
  declared("people.records.edit", { implies: ["people.records.read"], scopes: ["people.team"] }),
];

function registryOf(observed: readonly ObservedPermission[]): PermissionRegistry {
  return createPermissionRegistry(
    observed.map((entry) => ({
      baseline: entry.declaration.baseline,
      description: entry.declaration.description,
      id: parsePermissionId(entry.permissionId),
    })),
  );
}

const startup = (observed: readonly ObservedPermission[], correlationId = "startup-test") => ({
  actor: { kind: "system" } as const,
  audit: { correlationId },
  observed,
});

const permission = (id: string): PermissionId => parsePermissionId(id);

async function storeError(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RoleStoreError) {
      return error.code;
    }
    throw error;
  }
  throw new Error("expected a RoleStoreError");
}

describe.sequential("roles, assignments, and permission records (ADR 0076 slice 2, ADR 0087)", () => {
  it("records any change no service describes, by table, operation, and key, never a value", async () => {
    const audit = await installation("sql");
    try {
      const userId = await seedUser(audit, "u_sql");
      const [role] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_role (name, description, created_by_actor_type)
           VALUES ('Secret Youth Team', 'Confidential notes', 'system') RETURNING id::text`,
      );
      const roleId = role?.id ?? "";
      await audit.admin.query(
        `INSERT INTO ekklesia_core_role_permission (role_id, permission_id, added_by_actor_type)
           VALUES ($1, 'signage.view', 'system')`,
        [roleId],
      );
      const [assignment] = await rows<{ id: string }>(
        audit.admin,
        `INSERT INTO ekklesia_core_role_assignment (user_id, role_id, created_by_actor_type)
           VALUES ($1, $2, 'system') RETURNING id::text`,
        [userId, roleId],
      );
      await audit.admin.query(
        `INSERT INTO ekklesia_core_permission_record
           (permission_id, module_id, state, approved_baseline, approved_scopes, approved_implies,
            approved_description, approved_module_version)
           VALUES ('signage.view', 'signage', 'active', 'restricted', '{}', '{}', 'View.', '1.0.0')`,
      );
      await audit.admin.query(
        "UPDATE ekklesia_core_permission_record SET state = 'dormant' WHERE permission_id = 'signage.view'",
      );
      await audit.admin.query("UPDATE ekklesia_core_role SET name = 'Renamed' WHERE id = $1", [
        roleId,
      ]);
      const before = (await unattributed(audit)).length;
      // Operational writes record nothing: an updated_at alone.
      await audit.admin.query("UPDATE ekklesia_core_role SET updated_at = now() WHERE id = $1", [
        roleId,
      ]);
      await audit.admin.query(
        "UPDATE ekklesia_core_permission_record SET updated_at = now() WHERE permission_id = 'signage.view'",
      );
      expect((await unattributed(audit)).length).toBe(before);
      // The Account's deletion takes its assignment with it, and no service describes that yet.
      await audit.admin.query("DELETE FROM ekklesia_core_user WHERE id = $1", [userId]);
      await audit.admin.query("DELETE FROM ekklesia_core_role_permission WHERE role_id = $1", [
        roleId,
      ]);
      // The runtime role holds no TRUNCATE; the owner stands for a tool.
      await audit.owner.query("TRUNCATE ekklesia_core_role_permission");

      const captured = (await unattributed(audit)).filter(
        (record) => record.table !== "ekklesia_core_user",
      );
      expect(captured).toEqual([
        { key: roleId, operation: "insert", table: "ekklesia_core_role" },
        {
          key: `${roleId}:signage.view`,
          operation: "insert",
          table: "ekklesia_core_role_permission",
        },
        { key: assignment?.id, operation: "insert", table: "ekklesia_core_role_assignment" },
        { key: "signage.view", operation: "insert", table: "ekklesia_core_permission_record" },
        { key: "signage.view", operation: "update", table: "ekklesia_core_permission_record" },
        { key: roleId, operation: "update", table: "ekklesia_core_role" },
        { key: assignment?.id, operation: "delete", table: "ekklesia_core_role_assignment" },
        {
          key: `${roleId}:signage.view`,
          operation: "delete",
          table: "ekklesia_core_role_permission",
        },
        { operation: "truncate", table: "ekklesia_core_role_permission" },
      ]);
      const everything = JSON.stringify(
        await rows(audit.admin, "SELECT * FROM ekklesia_core_security_audit"),
      );
      expect(everything).not.toContain("Secret Youth Team");
      expect(everything).not.toContain("Confidential notes");
      expect(everything).not.toContain("Renamed");

      // The consistency check names state with no record of its creation (ADR 0087 §7).
      expect((await verifySecurityAudit(audit.pool)).inconsistent).toMatchObject({
        assignmentsWithoutCreation: 0,
        permissionRecordsWithoutRegistration: 1,
        rolesWithoutCreation: 1,
      });
    } finally {
      await audit.close();
    }
  });

  it("leaves to a service record only the exact change it names, not every change to its row's owner (review of #242)", async () => {
    const audit = await installation("exact");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const observed = [...coreObserved, ...signage, ...people];
      await reconcilePermissionRecords(db, startup(observed));
      const roles = createRoleStore(db, { registry: registryOf(observed) });
      const role = await roles.createRole({
        actor: SYSTEM_ACTOR,
        name: "Screens",
        permissions: [],
      });
      const sam = await seedUser(audit, "u_exact");
      const assignment = await roles.assignRole({
        actor: SYSTEM_ACTOR,
        roleId: role.id,
        userId: sam,
      });
      const before = (await unattributed(audit)).length;
      expect(before).toBe(0);

      /** One transaction, as Core's own would be: `described` records, then the writes. */
      const transaction = async (
        records: Parameters<typeof appendSecurityAuditRecordWith>[1][],
        writes: string[],
      ) => {
        await audit.admin.query("BEGIN");
        try {
          for (const record of records) {
            await appendSecurityAuditRecordWith(audit.admin, record);
          }
          for (const write of writes) {
            await audit.admin.query(write);
          }
          await audit.admin.query("COMMIT");
        } catch (error) {
          await audit.admin.query("ROLLBACK");
          throw error;
        }
      };
      const system = { kind: "system" } as const;

      // 1. Permission A is added and recorded; permission B is added in the same transaction, with
      //    no record naming it.
      await transaction(
        [
          {
            action: "role.update",
            actor: system,
            metadata: { change: "permission-added" },
            permissionId: "signage.view",
            targetId: role.id,
          },
        ],
        [
          `INSERT INTO ekklesia_core_role_permission (role_id, permission_id, added_by_actor_type)
             VALUES ('${role.id}', 'signage.view', 'system')`,
          `INSERT INTO ekklesia_core_role_permission (role_id, permission_id, added_by_actor_type)
             VALUES ('${role.id}', 'signage.timelines.manage', 'system')`,
        ],
      );
      // 2. The role's description is recorded as changed; its name changes too, unrecorded.
      await transaction(
        [
          {
            action: "role.update",
            actor: system,
            metadata: { change: "description-changed" },
            targetId: role.id,
          },
        ],
        [
          `UPDATE ekklesia_core_role SET description = 'New', name = 'Silently renamed' WHERE id = '${role.id}'`,
        ],
      );
      // 3. An assignment is recorded as revoked; its expiry changes too, unrecorded.
      await transaction(
        [
          {
            action: "role.assignment.revoke",
            actor: system,
            metadata: { roleId: role.id },
            subjectAccountId: sam,
            targetId: assignment.id,
          },
        ],
        [
          `UPDATE ekklesia_core_role_assignment
              SET revoked_at = now(), revoked_by_actor_type = 'system', expires_at = now() + interval '9 days'
            WHERE id = '${assignment.id}'`,
        ],
      );
      // 4. A permission is recorded as newly expanded; its approved declaration widens too, unrecorded.
      await transaction(
        [
          {
            action: "permission.declaration.expanded",
            actor: system,
            metadata: { moduleId: "signage" },
            permissionId: "signage.view",
            targetId: "signage.view",
          },
        ],
        [
          `UPDATE ekklesia_core_permission_record
              SET pending_baseline = 'authenticated', pending_scopes = '{}', pending_implies = '{}',
                  pending_description = 'View.', pending_module_version = '2.0.0',
                  approved_baseline = 'public'
            WHERE permission_id = 'signage.view'`,
        ],
      );

      expect((await unattributed(audit)).slice(before)).toEqual([
        {
          key: `${role.id}:signage.timelines.manage`,
          operation: "insert",
          table: "ekklesia_core_role_permission",
        },
        { key: role.id, operation: "update", table: "ekklesia_core_role" },
        { key: assignment.id, operation: "update", table: "ekklesia_core_role_assignment" },
        { key: "signage.view", operation: "update", table: "ekklesia_core_permission_record" },
      ]);
    } finally {
      await audit.close();
    }
  });

  it("gives the runtime role no DELETE on roles or permission records", async () => {
    const audit = await installation("privileges");
    try {
      for (const table of ["ekklesia_core_role", "ekklesia_core_permission_record"]) {
        await expect(audit.admin.query(`DELETE FROM ${table}`)).rejects.toMatchObject({
          code: "42501",
        });
      }
    } finally {
      await audit.close();
    }
  });

  it("seeds every registered permission active on the first start, and records nothing on the next", async () => {
    const audit = await installation("seed");
    try {
      const observed = [...coreObserved, ...signage];
      const start = await head(audit);
      const first = await reconcilePermissionRecords(
        createAuthorizationDrizzleView(audit.pool),
        startup(observed, "startup-one"),
      );
      expect(first).toHaveLength(observed.length);
      const records = await readPermissionRecords(createAuthorizationDrizzleView(audit.pool));
      expect(records.map((record) => [record.permissionId, record.state, record.moduleId])).toEqual(
        observed
          .map((entry) => [entry.permissionId, "active", entry.moduleId])
          .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
      );
      const recorded = await recordsSince(audit, start);
      expect(recorded.map((record) => record.action)).toEqual(
        observed.map(() => "permission.registered"),
      );
      expect(recorded.find((record) => record.permission_id === "signage.view")).toMatchObject({
        correlation_id: "startup-one",
        metadata: { moduleId: "signage" },
        target_id: "signage.view",
      });
      // Core's own permissions have no owner.
      expect(
        recorded.find((record) => record.permission_id === CORE_PERMISSION_DECLARATIONS[0]?.id)
          ?.metadata,
      ).toEqual({});

      // An ordinary restart, and a disabled module (still discovered), change nothing.
      const after = await head(audit);
      expect(
        await reconcilePermissionRecords(
          createAuthorizationDrizzleView(audit.pool),
          startup(observed, "startup-two"),
        ),
      ).toEqual([]);
      expect(await head(audit)).toBe(after);
      expect(await unattributed(audit)).toEqual([]);
      expect((await verifySecurityAudit(audit.pool)).inconsistent).toMatchObject({
        permissionRecordsWithoutRegistration: 0,
      });
    } finally {
      await audit.close();
    }
  });

  it("makes a removed module's permissions dormant, and holds them for review when it returns", async () => {
    const audit = await installation("lifecycle");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      await reconcilePermissionRecords(db, startup([...coreObserved, ...signage]));
      const removed = await head(audit);
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-removed"));
      expect(
        (await recordsSince(audit, removed)).map((record) => [record.action, record.permission_id]),
      ).toEqual([
        ["permission.dormant", "signage.timelines.manage"],
        ["permission.dormant", "signage.view"],
      ]);
      const returned = await head(audit);
      await reconcilePermissionRecords(
        db,
        startup(
          [
            ...coreObserved,
            ...signage.map((entry) => declared(entry.permissionId, { version: "2.0.0" })),
          ],
          "startup-returned",
        ),
      );
      expect((await recordsSince(audit, returned)).map((record) => record.action)).toEqual([
        "permission.returned",
        "permission.returned",
      ]);
      const view = (await readPermissionRecords(db)).find(
        (record) => record.permissionId === "signage.view",
      );
      expect(view).toMatchObject({
        approved: { moduleVersion: "1.0.0" },
        pending: { moduleVersion: "2.0.0" },
        state: "pending_review",
      });
      // A newer version with the same meaning, while waiting: the pending declaration becomes it,
      // recorded as a refresh and attributed; nothing reactivates (review of #242).
      const refreshed = await head(audit);
      await reconcilePermissionRecords(
        db,
        startup(
          [
            ...coreObserved,
            ...signage.map((entry) => declared(entry.permissionId, { version: "3.0.0" })),
          ],
          "startup-refreshed",
        ),
      );
      expect((await recordsSince(audit, refreshed)).map((record) => record.action)).toEqual([
        "permission.pending.refreshed",
        "permission.pending.refreshed",
      ]);
      expect(
        (await readPermissionRecords(db)).find((record) => record.permissionId === "signage.view"),
      ).toMatchObject({
        approved: { moduleVersion: "1.0.0" },
        pending: { moduleVersion: "3.0.0" },
        state: "pending_review",
      });
      // Restarting with the same module changes nothing more: it still waits for review.
      const waiting = await head(audit);
      await reconcilePermissionRecords(
        db,
        startup([
          ...coreObserved,
          ...signage.map((entry) => declared(entry.permissionId, { version: "3.0.0" })),
        ]),
      );
      expect(await head(audit)).toBe(waiting);
      expect(await unattributed(audit)).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("holds an expansion for review and applies a narrowing at once", async () => {
    const audit = await installation("declarations");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      await reconcilePermissionRecords(db, startup([...coreObserved, ...people]));
      const start = await head(audit);
      await reconcilePermissionRecords(
        db,
        startup([
          ...coreObserved,
          // Read gains an implied permission; edit loses its scope type and its implication.
          declared("people.records.read", {
            implies: ["people.records.edit"],
            scopes: ["people.team"],
          }),
          declared("people.records.edit"),
        ]),
      );
      expect(
        (await recordsSince(audit, start)).map((record) => [
          record.action,
          record.permission_id,
          record.metadata,
        ]),
      ).toEqual([
        [
          "permission.declaration.narrowed",
          "people.records.edit",
          { moduleId: "people", pendingCleared: false },
        ],
        ["permission.declaration.expanded", "people.records.read", { moduleId: "people" }],
      ]);
      const records = new Map(
        (await readPermissionRecords(db)).map((record) => [record.permissionId, record]),
      );
      expect(records.get("people.records.edit")).toMatchObject({
        approved: { implies: [], scopes: [] },
        pending: null,
        state: "active",
      });
      expect(records.get("people.records.read")).toMatchObject({
        approved: { implies: [], scopes: ["people.team"] },
        pending: { implies: ["people.records.edit"] },
        state: "active",
      });
      expect(await unattributed(audit)).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("registers each permission once when two instances start together", async () => {
    const audit = await installation("concurrent");
    try {
      const observed = [...coreObserved, ...signage];
      const other = createValidatedPostgresPool(audit.url);
      try {
        await Promise.all([
          reconcilePermissionRecords(
            createAuthorizationDrizzleView(audit.pool),
            startup(observed, "a"),
          ),
          reconcilePermissionRecords(
            createAuthorizationDrizzleView(other.pool),
            startup(observed, "b"),
          ),
        ]);
      } finally {
        await other.close();
      }
      const [count] = await rows<{ count: string }>(
        audit.admin,
        "SELECT count(*)::text AS count FROM ekklesia_core_security_audit WHERE action = 'permission.registered'",
      );
      expect(Number(count?.count)).toBe(observed.length);
    } finally {
      await audit.close();
    }
  });

  it("starts before migration 0018 is applied, and records once it is (ADR 0087 §3)", async () => {
    const audit = await installation("early", 18);
    const lines: string[] = [];
    try {
      const reconciliation = await startPermissionRecordReconciliation({
        db: createAuthorizationDrizzleView(audit.pool),
        delaysMs: [100],
        input: startup([...coreObserved, ...signage]),
        log: (line) => lines.push(line),
      });
      try {
        expect(reconciliation.state()).toBe("retrying");
        expect(lines).toHaveLength(1);
        // A sanitized line: no SQL, no driver message, no relation name.
        expect(lines[0]).not.toMatch(/relation|does not exist|select|lock table/iu);
        await applyCoreMigrations(audit.url);
        for (let tries = 0; tries < 100 && reconciliation.state() === "retrying"; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(reconciliation.state()).toBe("recorded");
        expect(
          (await readPermissionRecords(createAuthorizationDrizzleView(audit.pool))).length,
        ).toBe(coreObserved.length + signage.length);
      } finally {
        await reconciliation.stop();
      }
    } finally {
      await audit.close();
    }
  });

  it("stores roles and assignments with their records, and leaves nothing unattributed", async () => {
    const audit = await installation("roles");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const observed = [...coreObserved, ...signage, ...people];
      await reconcilePermissionRecords(db, startup(observed));
      const actor = createUserActor("u_admin");
      const roles = createRoleStore(db, { registry: registryOf(observed) });
      const jordan = await seedUser(audit, "u_jordan");
      const start = await head(audit);

      const editor = await roles.createRole({
        actor,
        audit: { correlationId: "req-1" },
        name: "Signage editor",
        permissions: [permission("signage.view"), permission("signage.timelines.manage")],
      });
      expect(editor.permissions).toEqual(["signage.timelines.manage", "signage.view"]);
      const renamed = await roles.renameRole({ actor, name: "Screens", roleId: editor.id });
      expect(renamed.name).toBe("Screens");
      await roles.describeRole({ actor, description: "Runs the screens.", roleId: editor.id });
      await roles.removeRolePermission({
        actor,
        permission: permission("signage.timelines.manage"),
        roleId: editor.id,
      });
      await roles.addRolePermission({
        actor,
        permission: permission("signage.timelines.manage"),
        roleId: editor.id,
      });
      const until = new Date(Date.now() + 86_400_000);
      const assignment = await roles.assignRole({
        actor,
        expiresAt: until,
        roleId: editor.id,
        userId: jordan,
      });
      const later = new Date(Date.now() + 2 * 86_400_000);
      await roles.changeAssignmentExpiry({ actor, assignmentId: assignment.id, expiresAt: later });
      await roles.changeAssignmentExpiry({ actor, assignmentId: assignment.id, expiresAt: null });
      await roles.revokeAssignment({ actor, assignmentId: assignment.id });
      await roles.archiveRole({ actor, roleId: editor.id });
      await roles.unarchiveRole({ actor, roleId: editor.id });

      const recorded = await recordsSince(audit, start);
      expect(
        recorded.map((record) => [
          record.action,
          record.target_id,
          record.permission_id,
          record.metadata,
        ]),
      ).toEqual([
        ["role.create", editor.id, null, {}],
        ["role.update", editor.id, "signage.timelines.manage", { change: "permission-added" }],
        ["role.update", editor.id, "signage.view", { change: "permission-added" }],
        ["role.update", editor.id, null, { change: "renamed" }],
        ["role.update", editor.id, null, { change: "description-changed" }],
        ["role.update", editor.id, "signage.timelines.manage", { change: "permission-removed" }],
        ["role.update", editor.id, "signage.timelines.manage", { change: "permission-added" }],
        ["role.assign", assignment.id, null, { expiresAt: until.toISOString(), roleId: editor.id }],
        [
          "role.assignment.expiry.change",
          assignment.id,
          null,
          {
            fromExpiresAt: until.toISOString(),
            roleId: editor.id,
            toExpiresAt: later.toISOString(),
          },
        ],
        [
          "role.assignment.expiry.change",
          assignment.id,
          null,
          { fromExpiresAt: later.toISOString(), roleId: editor.id },
        ],
        ["role.assignment.revoke", assignment.id, null, { roleId: editor.id }],
        ["role.archive", editor.id, null, {}],
        ["role.unarchive", editor.id, null, {}],
      ]);
      expect(recorded[0]?.correlation_id).toBe("req-1");
      expect(
        recorded
          .filter((record) => record.action.startsWith("role.assign"))
          .every((record) => record.subject_account_id === jordan),
      ).toBe(true);
      const everything = JSON.stringify(recorded);
      expect(everything).not.toContain("Screens");
      expect(everything).not.toContain("Runs the screens");
      expect(await unattributed(audit)).toEqual([]);
      expect((await verifySecurityAudit(audit.pool)).inconsistent).toMatchObject({
        assignmentsWithoutCreation: 0,
        permissionRecordsWithoutRegistration: 0,
        rolesWithoutCreation: 0,
      });
    } finally {
      await audit.close();
    }
  });

  it("refuses what the data does not allow (ADR 0087 §5)", async () => {
    const audit = await installation("rules");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const observed = [...coreObserved, ...signage, ...people];
      await reconcilePermissionRecords(db, startup(observed));
      const actor = SYSTEM_ACTOR;
      const roles = createRoleStore(db, { registry: registryOf(observed) });
      const sam = await seedUser(audit, "u_sam");

      // Unregistered, invalid, or not active.
      expect(
        await storeError(
          roles.createRole({ actor, name: "X", permissions: [permission("calendar.events.edit")] }),
        ),
      ).toBe("ROLE_PERMISSION_UNREGISTERED");
      expect(await storeError(roles.createRole({ actor, name: " padded ", permissions: [] }))).toBe(
        "ROLE_NAME_INVALID",
      );
      expect(
        await storeError(
          roles.createRole({ actor, name: "X", permissions: [], scopeType: "Bad Type" }),
        ),
      ).toBe("ROLE_SCOPE_TYPE_INVALID");
      // Signage removed: its permissions are dormant and cannot be added to a role, even though
      // this store's registry (an older start's) still lists them.
      await reconcilePermissionRecords(db, startup([...coreObserved, ...people]));
      expect(
        await storeError(
          roles.createRole({ actor, name: "Screens", permissions: [permission("signage.view")] }),
        ),
      ).toBe("ROLE_PERMISSION_NOT_ACTIVE");

      // A scoped role holds only permissions whose approved declaration accepts its scope type.
      expect(
        await storeError(
          roles.createRole({
            actor,
            name: "Team",
            permissions: [permission(CORE_PERMISSION_DECLARATIONS[0]?.id ?? "")],
            scopeType: "people.team",
          }),
        ),
      ).toBe("ROLE_PERMISSION_SCOPE_NOT_ACCEPTED");
      const team = await roles.createRole({
        actor,
        name: "Team reader",
        permissions: [permission("people.records.read")],
        scopeType: "people.team",
      });

      // Assignment scopes: none, or one of the role's type.
      for (const scope of ["groups.group:7", "people.team:", "people.team", " people.team:7"]) {
        expect(
          await storeError(roles.assignRole({ actor, roleId: team.id, scope, userId: sam })),
        ).toBe("ROLE_ASSIGNMENT_SCOPE_INVALID");
      }
      expect(
        await storeError(
          roles.assignRole({
            actor,
            expiresAt: new Date(Date.now() - 1000),
            roleId: team.id,
            userId: sam,
          }),
        ),
      ).toBe("ROLE_ASSIGNMENT_EXPIRATION_INVALID");
      const youth = await roles.assignRole({
        actor,
        roleId: team.id,
        scope: "people.team:youth",
        userId: sam,
      });
      await roles.assignRole({ actor, roleId: team.id, scope: "people.team:worship", userId: sam });
      expect(
        await storeError(
          roles.assignRole({ actor, roleId: team.id, scope: "people.team:youth", userId: sam }),
        ),
      ).toBe("ROLE_ASSIGNMENT_ALREADY_EXISTS");
      // Two at once: exactly one wins (ADR 0019's serialization).
      const settled = await Promise.allSettled([
        roles.assignRole({ actor, roleId: team.id, scope: "people.team:kids", userId: sam }),
        roles.assignRole({ actor, roleId: team.id, scope: "people.team:kids", userId: sam }),
      ]);
      expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);

      // A role with assignments keeps its scope type; an unscoped role takes no scope.
      expect(
        await storeError(roles.changeRoleScopeType({ actor, roleId: team.id, scopeType: null })),
      ).toBe("ROLE_SCOPE_TYPE_IN_USE");
      const plain = await roles.createRole({ actor, name: "Plain", permissions: [] });
      expect(
        await storeError(
          roles.assignRole({ actor, roleId: plain.id, scope: "people.team:youth", userId: sam }),
        ),
      ).toBe("ROLE_ASSIGNMENT_SCOPE_INVALID");
      // With no assignment and no permission it does not accept, a role's scope type can change.
      const scoped = await roles.changeRoleScopeType({
        actor,
        roleId: plain.id,
        scopeType: "people.team",
      });
      expect(scoped.scopeType).toBe("people.team");

      // An archived role cannot be assigned or extended with permissions.
      await roles.archiveRole({ actor, roleId: plain.id });
      expect(await storeError(roles.assignRole({ actor, roleId: plain.id, userId: sam }))).toBe(
        "ROLE_ARCHIVED",
      );
      expect(await storeError(roles.archiveRole({ actor, roleId: plain.id }))).toBe(
        "ROLE_ARCHIVED",
      );

      // An expired assignment can be extended, unless an equivalent one is in effect again.
      const past = createRoleStore(db, {
        now: () => new Date(Date.now() - 3_600_000),
        registry: registryOf(observed),
      });
      const lapsed = await past.assignRole({
        actor,
        expiresAt: new Date(Date.now() - 60_000),
        roleId: team.id,
        scope: "people.team:music",
        userId: sam,
      });
      const renewed = await roles.changeAssignmentExpiry({
        actor,
        assignmentId: lapsed.id,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      expect(renewed.expiresAt?.getTime()).toBeGreaterThan(Date.now());
      const again = await past.assignRole({
        actor,
        expiresAt: new Date(Date.now() - 60_000),
        roleId: team.id,
        scope: "people.team:art",
        userId: sam,
      });
      await roles.assignRole({ actor, roleId: team.id, scope: "people.team:art", userId: sam });
      expect(
        await storeError(
          roles.changeAssignmentExpiry({ actor, assignmentId: again.id, expiresAt: null }),
        ),
      ).toBe("ROLE_ASSIGNMENT_ALREADY_EXISTS");

      // Revoked, or never existing, is not found.
      await roles.revokeAssignment({ actor, assignmentId: youth.id });
      expect(await storeError(roles.revokeAssignment({ actor, assignmentId: youth.id }))).toBe(
        "ROLE_ASSIGNMENT_NOT_FOUND",
      );
      expect(
        await storeError(
          roles.changeAssignmentExpiry({ actor, assignmentId: "nope", expiresAt: null }),
        ),
      ).toBe("ROLE_ASSIGNMENT_NOT_FOUND");
      expect(await roles.getRole("not-a-uuid")).toBeUndefined();

      // Paged, newest first, and only this Account's.
      const first = await roles.listAssignmentsForUser(sam, { limit: 2 });
      expect(first.assignments).toHaveLength(2);
      expect(first.nextBoundary).toBeDefined();
      const rest = await roles.listAssignmentsForUser(sam, {
        ...(first.nextBoundary === undefined ? {} : { after: first.nextBoundary }),
        limit: 100,
      });
      const all = [...first.assignments, ...rest.assignments];
      expect(new Set(all.map((entry) => entry.id)).size).toBe(all.length);
      const [total] = await rows<{ count: string }>(
        audit.admin,
        "SELECT count(*)::text AS count FROM ekklesia_core_role_assignment WHERE user_id = $1",
        [sam],
      );
      expect(all).toHaveLength(Number(total?.count));
      expect(await unattributed(audit)).toEqual([]);
    } finally {
      await audit.close();
    }
  });
});
