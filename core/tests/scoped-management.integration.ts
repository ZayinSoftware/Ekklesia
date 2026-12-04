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
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createPermissionRegistry,
  createRoleStore,
  normalizedSet,
  type ObservedPermission,
  reactivatePermissionRecords,
  reconcilePermissionRecords,
  startFreshPermissionRecords,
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
 * The two management permissions accept every scope type the running modules declare (ADR 0095 §3),
 * and nothing else changes: the role store, the grant store, and the evaluator agree, on real
 * PostgreSQL, as the runtime role. A scoped grant needs no migration: its `grant.create` record
 * describes it, and nothing is unattributed.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const tracked = new Set<string>();

afterAll(async () => {
  for (const name of [...tracked]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

const P = (id: string): PermissionId => parsePermissionId(id);
const READ = P("people.read");
const sam = "u_sam" as EkklesiaUserId;
const actor = createUserActor("u_admin");
const declaredScopeTypes = new Set(["people.team"]);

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
const people: readonly ObservedPermission[] = [
  {
    declaration: {
      baseline: "restricted",
      description: "Read people.",
      implies: [],
      moduleVersion: "1.0.0",
      scopes: normalizedSet(["people.team"]),
    },
    moduleId: "people",
    permissionId: READ,
  },
];
const observed = [...core, ...people];
const registry = createPermissionRegistry(
  observed.map((entry) => ({
    baseline: entry.declaration.baseline,
    description: entry.declaration.description,
    id: P(entry.permissionId),
  })),
);

async function installation() {
  const name = `ekk_scopedmgmt_${process.pid}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekk-scoped-mgmt-"));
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
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  for (const id of [sam, "u_admin"]) {
    await client.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Member', $2, true, now(), now())`,
      [id, `${id}@example.test`],
    );
  }
  await reconcilePermissionRecords(db, {
    actor: { kind: "system" },
    audit: { correlationId: "startup-1" },
    observed,
  });
  return {
    client,
    url,
    close: async () => {
      await client.end().catch(() => undefined);
      await pool.close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    db,
  };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return (error as { readonly code?: string }).code ?? "unknown";
  }
}

describe.sequential("the management permissions accept every declared scope type (ADR 0095 §3)", () => {
  it("lets a role bound to a declared scope type hold them, and nothing else gains a scope type", async () => {
    const install = await installation();
    try {
      const roles = createRoleStore(install.db, { declaredScopeTypes, registry });
      expect(
        await code(
          roles.createRole({
            actor,
            name: "Team managers",
            permissions: [CORE_AUTHORIZATION_ROLES_ASSIGN, CORE_AUTHORIZATION_GRANTS_MANAGE],
            scopeType: "people.team",
          }),
        ),
      ).toBe("resolved");
      // A scope type no running module declares; and the unscoped-only administrative permission.
      for (const [permissions, scopeType] of [
        [[CORE_AUTHORIZATION_ROLES_ASSIGN], "people.site"],
        [[CORE_AUTHORIZATION_ROLES_MANAGE], "people.team"],
      ] as const) {
        expect(
          await code(
            roles.createRole({ actor, name: "No", permissions: [...permissions], scopeType }),
          ),
        ).toBe("ROLE_PERMISSION_SCOPE_NOT_ACCEPTED");
      }
      // Without the declared scope types, as before: no scope type.
      const unaware = createRoleStore(install.db, { registry });
      expect(
        await code(
          unaware.createRole({
            actor,
            name: "Unaware",
            permissions: [CORE_AUTHORIZATION_ROLES_ASSIGN],
            scopeType: "people.team",
          }),
        ),
      ).toBe("ROLE_PERMISSION_SCOPE_NOT_ACCEPTED");
    } finally {
      await install.close();
    }
  });

  it("lets the grant store grant at a scope only of a type the permission accepts", async () => {
    const install = await installation();
    try {
      const store = createAuthorizationStore(install.db, { declaredScopeTypes });
      const grant = (permission: PermissionId, scope: string) =>
        code(
          store.createGrant({
            actor,
            permission,
            scope: scope as never,
            sourceKind: "explicit",
            userId: sam,
          }),
        );
      expect(await grant(CORE_AUTHORIZATION_GRANTS_MANAGE, "people.team:youth")).toBe("resolved");
      expect(await grant(READ, "people.team:youth")).toBe("resolved");
      for (const [permission, scope] of [
        [CORE_AUTHORIZATION_ROLES_MANAGE, "people.team:youth"],
        [READ, "people.site:youth"],
        [READ, "people.team:"],
        [READ, "youth"],
        [P("people.unrecorded"), "people.team:youth"],
      ] as const) {
        expect(await grant(permission, scope), `${permission} at ${scope}`).toBe(
          "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED",
        );
      }
      // A store without the declared scope types refuses the management permission at a scope.
      const unaware = createAuthorizationStore(install.db);
      expect(
        await code(
          unaware.createGrant({
            actor,
            permission: CORE_AUTHORIZATION_ROLES_ASSIGN,
            scope: "people.team:kids" as never,
            sourceKind: "explicit",
            userId: sam,
          }),
        ),
      ).toBe("AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED");
      // No migration: the scoped grants' own records describe them.
      const unattributed = await install.client.query(
        "SELECT 1 FROM ekklesia_core_security_audit WHERE action = 'database.change.unattributed'",
      );
      expect(unattributed.rows).toEqual([]);
    } finally {
      await install.close();
    }
  });

  it("decides a scoped management source at a declared scope type, and only then", async () => {
    const install = await installation();
    try {
      const roles = createRoleStore(install.db, { declaredScopeTypes, registry });
      const managers = await roles.createRole({
        actor,
        name: "Team managers",
        permissions: [CORE_AUTHORIZATION_ROLES_ASSIGN],
        scopeType: "people.team",
      });
      await roles.assignRole({
        actor,
        roleId: managers.id,
        scope: "people.team:youth",
        userId: sam,
      });
      const facts = createAuthorizationFactsReader(install.db);
      const aware = createAuthorizationEvaluator({ declaredScopeTypes, facts });
      const unaware = createAuthorizationEvaluator({ facts });
      const at = (evaluator: typeof aware, scopes?: string[]) =>
        evaluator.authorize({
          baseline: "restricted",
          permission: CORE_AUTHORIZATION_ROLES_ASSIGN,
          principal: createAuthenticatedPrincipal(sam),
          ...(scopes === undefined ? {} : { scopes }),
        });
      expect(await at(aware, ["people.team:youth"])).toEqual({ allowed: true });
      expect(await at(aware, ["people.team:kids"])).toEqual({ allowed: false });
      expect(await at(aware)).toEqual({ allowed: false });
      // A module disabled or removed: its scope type is not declared, and the source goes inert.
      expect(await at(unaware, ["people.team:youth"])).toEqual({ allowed: false });
      const [holding] = await aware.holdingsMany(createAuthenticatedPrincipal(sam), [
        { baseline: "restricted", permission: CORE_AUTHORIZATION_ROLES_ASSIGN },
      ]);
      expect(holding).toEqual({ kind: "scopes", scopes: ["people.team:youth"] });
    } finally {
      await install.close();
    }
  });

  it("filters a listing by scope in the query (ADR 0095 §5)", async () => {
    const install = await installation();
    try {
      const store = createAuthorizationStore(install.db, { declaredScopeTypes });
      for (const scope of ["people.team:youth", "people.team:adults", "people.team:youth", null]) {
        await store
          .createGrant({
            actor,
            permission: READ,
            ...(scope === null ? {} : { scope: scope as never }),
            sourceKind: "explicit",
            userId: sam,
          })
          .catch(() => undefined);
      }
      // The equal youth grant is the same grant (0076 §4): three grants.
      const all = await store.listGrantsForUser(sam, { limit: 10 });
      expect(all.grants).toHaveLength(3);
      const youth = await store.listGrantsForUser(sam, {
        limit: 1,
        scopes: ["people.team:youth", "people.team:none"],
      });
      expect(youth.grants.map((grant) => grant.scope)).toEqual(["people.team:youth"]);
      expect(youth.nextBoundary).toBeUndefined();
      expect((await store.listGrantsForUser(sam, { limit: 10, scopes: [] })).grants).toEqual([]);

      const roles = createRoleStore(install.db, { declaredScopeTypes, registry });
      const team = await roles.createRole({
        actor,
        name: "Team readers",
        permissions: [READ],
        scopeType: "people.team",
      });
      for (const scope of ["people.team:youth", "people.team:adults"]) {
        await roles.assignRole({ actor, roleId: team.id, scope, userId: sam });
      }
      const assigned = await roles.listAssignmentsForUser(sam, {
        limit: 10,
        scopes: ["people.team:adults"],
      });
      expect(assigned.assignments.map((assignment) => assignment.scope)).toEqual([
        "people.team:adults",
      ]);
      expect(
        (await roles.listAssignmentsForUser(sam, { limit: 10, scopes: [] })).assignments,
      ).toEqual([]);
      // At most 200 characters, as the assignment's audit record holds.
      expect(
        await code(
          roles.assignRole({
            actor,
            roleId: team.id,
            scope: `people.team:${"x".repeat(189)}`,
            userId: sam,
          }),
        ),
      ).toBe("ROLE_ASSIGNMENT_SCOPE_INVALID");
      expect(
        await code(
          roles.assignRole({
            actor,
            roleId: team.id,
            scope: `people.team:${"x".repeat(188)}`,
            userId: sam,
          }),
        ),
      ).toBe("resolved");
    } finally {
      await install.close();
    }
  });

  it("revokes and shortens a source whose scope is longer than a record holds, recording it by id (#253)", async () => {
    const install = await installation();
    const owner = new Client({ connectionString: ownerUrlFor(install.url) });
    owner.on("error", () => undefined);
    await owner.connect();
    try {
      const longScope = `people.team:${"x".repeat(198)}`;
      expect(longScope).toHaveLength(210);
      const store = createAuthorizationStore(install.db, { declaredScopeTypes });
      const roles = createRoleStore(install.db, { declaredScopeTypes, registry });
      // Creating one is refused, clearly, before anything is written.
      expect(
        await code(
          store.createGrant({
            actor,
            permission: READ,
            scope: longScope as never,
            sourceKind: "explicit",
            userId: sam,
          }),
        ),
      ).toBe("AUTHORIZATION_GRANT_SCOPE_INVALID");
      // One written before that refusal existed (here, around the stores).
      const team = await roles.createRole({
        actor,
        name: "Team readers",
        permissions: [READ],
        scopeType: "people.team",
      });
      const inAMonth = `now() + interval '30 days'`;
      const grantId = (
        await install.client.query<{ id: string }>(
          `INSERT INTO ekklesia_core_grant
             (user_id, permission_id, scope, source_kind, created_by_actor_type, expires_at)
           VALUES ($1, $2, $3, 'explicit', 'system', ${inAMonth}) RETURNING id`,
          [sam, READ, longScope],
        )
      ).rows[0]?.id as string;
      const assignmentId = (
        await install.client.query<{ id: string }>(
          `INSERT INTO ekklesia_core_role_assignment
             (user_id, role_id, scope, created_by_actor_type, expires_at)
           VALUES ($1, $2::uuid, $3, 'system', ${inAMonth}) RETURNING id`,
          [sam, team.id, longScope],
        )
      ).rows[0]?.id as string;
      // Taking access away never fails on it: shortened, then revoked, each recorded.
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await store.changeGrantExpiry({ actor, expiresAt: tomorrow, grantId: grantId as never });
      await store.revokeGrant({ actor, grantId: grantId as never });
      await roles.changeAssignmentExpiry({ actor, assignmentId, expiresAt: tomorrow });
      await roles.revokeAssignment({ actor, assignmentId });
      const records = (
        await owner.query<{ action: string; target_id: string; scope: string | null }>(
          `SELECT action, target_id, scope FROM ekklesia_core_security_audit
            WHERE target_id IN ($1, $2) ORDER BY position`,
          [grantId, assignmentId],
        )
      ).rows;
      // By id, never with the scope cut short: the source's own row keeps it.
      expect(records).toEqual([
        { action: "grant.expiry.change", scope: null, target_id: grantId },
        { action: "grant.revoke", scope: null, target_id: grantId },
        { action: "role.assignment.expiry.change", scope: null, target_id: assignmentId },
        { action: "role.assignment.revoke", scope: null, target_id: assignmentId },
      ]);
      const kept = await install.client.query<{ scope: string; revoked: boolean }>(
        `SELECT scope, revoked_at IS NOT NULL AS revoked FROM ekklesia_core_grant WHERE id = $1
         UNION ALL
         SELECT scope, revoked_at IS NOT NULL FROM ekklesia_core_role_assignment WHERE id = $2`,
        [grantId, assignmentId],
      );
      expect(kept.rows).toEqual([
        { revoked: true, scope: longScope },
        { revoked: true, scope: longScope },
      ]);
    } finally {
      await owner.end().catch(() => undefined);
      await install.close();
    }
  });

  it("waits for review: a removed module's scope type goes inert, and a returned one stays inert until reactivated", async () => {
    const install = await installation();
    try {
      const roles = createRoleStore(install.db, { declaredScopeTypes, registry });
      const managers = await roles.createRole({
        actor,
        name: "Team managers",
        permissions: [CORE_AUTHORIZATION_ROLES_ASSIGN],
        scopeType: "people.team",
      });
      await roles.assignRole({
        actor,
        roleId: managers.id,
        scope: "people.team:youth",
        userId: sam,
      });
      // Changing a role's scope type follows the same rule as adding a permission.
      const plain = await roles.createRole({
        actor,
        name: "Plain managers",
        permissions: [CORE_AUTHORIZATION_GRANTS_MANAGE],
      });
      expect(
        await code(
          roles.changeRoleScopeType({ actor, roleId: plain.id, scopeType: "people.team" }),
        ),
      ).toBe("resolved");
      // Made while the type is reviewed: an expiring assignment, an expiring management grant, and
      // an archived scoped role. Each would give management again if extended or unarchived.
      const DAY = 24 * 60 * 60 * 1000;
      const later = (days: number) => new Date(Date.now() + days * DAY);
      const expiring = await roles.assignRole({
        actor,
        expiresAt: later(1),
        roleId: managers.id,
        scope: "people.team:band",
        userId: sam,
      });
      const archived = await roles.createRole({
        actor,
        name: "Archived managers",
        permissions: [CORE_AUTHORIZATION_ROLES_ASSIGN],
        scopeType: "people.team",
      });
      await roles.archiveRole({ actor, roleId: archived.id });
      const expiringGrant = await createAuthorizationStore(install.db, {
        declaredScopeTypes,
      }).createGrant({
        actor,
        expiresAt: later(1),
        permission: CORE_AUTHORIZATION_GRANTS_MANAGE,
        scope: "people.team:z" as never,
        sourceKind: "explicit",
        userId: sam,
      });
      /** Every change that would give scoped management, as the stores decide it. */
      const giving = async () => ({
        assign: await code(
          roles.assignRole({ actor, roleId: managers.id, scope: "people.team:x", userId: sam }),
        ),
        extendAssignment: await code(
          roles.changeAssignmentExpiry({ actor, assignmentId: expiring.id, expiresAt: later(3) }),
        ),
        extendGrant: await code(
          createAuthorizationStore(install.db, { declaredScopeTypes }).changeGrantExpiry({
            actor,
            expiresAt: later(3),
            grantId: expiringGrant.id,
          }),
        ),
        unarchive: await code(roles.unarchiveRole({ actor, roleId: archived.id })),
      });

      // The module keeps declaring the type throughout: only the review decides.
      const evaluator = createAuthorizationEvaluator({
        declaredScopeTypes,
        facts: createAuthorizationFactsReader(install.db),
      });
      const manages = async () =>
        (
          await evaluator.authorize({
            baseline: "restricted",
            permission: CORE_AUTHORIZATION_ROLES_ASSIGN,
            principal: createAuthenticatedPrincipal(sam),
            scopes: ["people.team:youth"],
          })
        ).allowed;
      const store = createAuthorizationStore(install.db, { declaredScopeTypes });
      const grantManagement = (scope: string) =>
        code(
          store.createGrant({
            actor,
            permission: CORE_AUTHORIZATION_GRANTS_MANAGE,
            scope: scope as never,
            sourceKind: "explicit",
            userId: sam,
          }),
        );
      const scopedRole = (name: string) =>
        code(
          roles.createRole({
            actor,
            name,
            permissions: [CORE_AUTHORIZATION_ROLES_ASSIGN],
            scopeType: "people.team",
          }),
        );
      expect(await manages()).toBe(true);

      // Removed: its permission goes dormant, and with it the type.
      await reconcilePermissionRecords(install.db, {
        actor: { kind: "system" },
        audit: { correlationId: "startup-2" },
        observed: core,
      });
      expect(await manages()).toBe(false);
      expect(await grantManagement("people.team:a")).toBe("AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED");

      // Returned: its permission waits for review, and so does the type.
      await reconcilePermissionRecords(install.db, {
        actor: { kind: "system" },
        audit: { correlationId: "startup-3" },
        observed,
      });
      const [state] = (
        await install.client.query(
          "SELECT state FROM ekklesia_core_permission_record WHERE permission_id = $1",
          [READ],
        )
      ).rows as { state: string }[];
      expect(state?.state).toBe("pending_review");
      expect(await manages()).toBe(false);
      expect(await grantManagement("people.team:b")).toBe("AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED");
      expect(await scopedRole("Returned managers")).toBe("ROLE_PERMISSION_SCOPE_NOT_ACCEPTED");
      // Nothing gives scoped management while the type waits: no assignment, extension, revival,
      // or unarchiving that would take effect at the review without showing in it.
      expect(await giving()).toEqual({
        assign: "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED",
        extendAssignment: "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED",
        extendGrant: "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED",
        unarchive: "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED",
      });
      // Taking access away is never refused.
      expect(
        await code(
          roles.changeAssignmentExpiry({
            actor,
            assignmentId: expiring.id,
            expiresAt: new Date(Date.now() + DAY / 2),
          }),
        ),
      ).toBe("resolved");

      // Reviewed: the operator reactivates it. The preserved assignment counts again, unchanged.
      const owner = new Client({ connectionString: ownerUrlFor(install.url) });
      owner.on("error", () => undefined);
      await owner.connect();
      try {
        await reactivatePermissionRecords(owner, {
          observed,
          selection: { permissionIds: [READ] },
        });
      } finally {
        await owner.end().catch(() => undefined);
      }
      expect(await manages()).toBe(true);
      expect(await grantManagement("people.team:c")).toBe("resolved");
      expect(await scopedRole("Reviewed managers")).toBe("resolved");
      expect(await giving()).toEqual({
        assign: "resolved",
        extendAssignment: "resolved",
        extendGrant: "resolved",
        unarchive: "resolved",
      });
      const assignments = (
        await install.client.query(
          "SELECT scope FROM ekklesia_core_role_assignment WHERE user_id = $1 AND revoked_at IS NULL",
          [sam],
        )
      ).rows as { scope: string }[];
      expect(assignments.map((row) => row.scope)).toContain("people.team:youth");

      // Starting the permission fresh is a review too: it makes the record active, approving the
      // type, so the preserved scoped management at it counts again. It discards only that
      // permission's own holders (ADR 0093), not management at its module's scopes.
      await reconcilePermissionRecords(install.db, {
        actor: { kind: "system" },
        audit: { correlationId: "startup-4" },
        observed: core,
      });
      await reconcilePermissionRecords(install.db, {
        actor: { kind: "system" },
        audit: { correlationId: "startup-5" },
        observed,
      });
      expect(await manages()).toBe(false);
      const fresh = new Client({ connectionString: ownerUrlFor(install.url) });
      fresh.on("error", () => undefined);
      await fresh.connect();
      try {
        await startFreshPermissionRecords(fresh, { observed, permissionIds: [READ] });
      } finally {
        await fresh.end().catch(() => undefined);
      }
      expect(await manages()).toBe(true);
    } finally {
      await install.close();
    }
  });
});
