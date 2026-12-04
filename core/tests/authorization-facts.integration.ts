import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAuthenticatedPrincipal,
  type EkklesiaUserId,
  type PermissionId,
  parsePermissionId,
  SYSTEM_ACTOR,
} from "@ekklesia/contracts";
import { Client, type Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { deactivateAccount } from "../src/account/index.js";
import {
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createPermissionRegistry,
  createRoleStore,
  normalizedSet,
  type ObservedPermission,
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
import { seedRelationshipGrant } from "./support/relationship-grants.js";

/**
 * The evaluator's facts port against real PostgreSQL, as the runtime role (ADR 0090 §6): what the
 * one statement reads, and decisions made through it. The decision procedure itself is
 * `authorization-evaluator.test.ts`.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const tracked = new Set<string>();
let counter = 0;
const DAY = 24 * 60 * 60 * 1000;

afterAll(async () => {
  for (const name of [...tracked]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

interface Installation {
  readonly url: string;
  readonly pool: Pool;
  readonly runtime: Client;
  readonly owner: Client;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  counter += 1;
  const name = `ekk_facts_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const restricted = await createRestrictedDatabase(name);
  const url = restricted.runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-facts-no-modules-"));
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
  const runtime = new Client({ connectionString: url });
  await runtime.connect();
  const owner = new Client({ connectionString: ownerUrlFor(url) });
  await owner.connect();
  return {
    close: async () => {
      await runtime.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    owner,
    pool,
    runtime,
    url,
  };
}

function declared(
  permissionId: string,
  overrides: Partial<{ scopes: string[]; implies: string[] }> = {},
): ObservedPermission {
  return {
    declaration: {
      baseline: "restricted",
      description: `${permissionId}.`,
      implies: normalizedSet(overrides.implies ?? []),
      moduleVersion: "1.0.0",
      scopes: normalizedSet(overrides.scopes ?? []),
    },
    moduleId: permissionId.split(".")[0] ?? null,
    permissionId,
  };
}

const coreObserved: readonly ObservedPermission[] = CORE_PERMISSION_DECLARATIONS.map((entry) => ({
  declaration: {
    baseline: entry.baseline,
    description: entry.description,
    implies: [],
    moduleVersion: null,
    scopes: [],
  },
  moduleId: null,
  permissionId: entry.id,
}));

const people = [
  declared("people.records.read", { scopes: ["people.team"] }),
  declared("people.records.edit", { implies: ["people.records.read"], scopes: ["people.team"] }),
];
const signage = [declared("signage.view")];
const READ = parsePermissionId("people.records.read");
const EDIT = parsePermissionId("people.records.edit");

function registryOf(observed: readonly ObservedPermission[]) {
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

async function seedUser(audit: Installation, id: string): Promise<EkklesiaUserId> {
  await audit.runtime.query(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, 'Test User', $2, true, now(), now())`,
    [id, `${id}@example.test`],
  );
  return id as EkklesiaUserId;
}

describe.sequential("the evaluator's facts, from real PostgreSQL (ADR 0090 §6)", () => {
  it("reads one owner's records, the Account's live and recently ended sources, its status, and its owner row", async () => {
    const audit = await installation("read");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const observed = [...coreObserved, ...people, ...signage];
      await reconcilePermissionRecords(db, startup(observed));
      const store = createAuthorizationStore(db);
      const roles = createRoleStore(db, { registry: registryOf(observed) });
      const sam = await seedUser(audit, "u_sam");
      const lee = await seedUser(audit, "u_lee");
      const actor = SYSTEM_ACTOR;

      const leads = await roles.createRole({
        actor,
        name: "Team leads",
        permissions: [EDIT],
        scopeType: "people.team",
      });
      const readers = await roles.createRole({ actor, name: "Readers", permissions: [READ] });
      const old = await roles.createRole({ actor, name: "Old readers", permissions: [READ] });
      const viewers = await roles.createRole({
        actor,
        name: "Viewers",
        permissions: [parsePermissionId("signage.view")],
      });
      const leadAssignment = await roles.assignRole({
        actor,
        roleId: leads.id,
        scope: "people.team:youth",
        userId: sam,
      });
      await roles.assignRole({ actor, roleId: readers.id, userId: sam });
      await roles.assignRole({ actor, roleId: old.id, userId: sam });
      await roles.assignRole({ actor, roleId: viewers.id, userId: sam });
      await roles.archiveRole({ actor, roleId: old.id });

      await store.createGrant({ actor, permission: READ, sourceKind: "explicit", userId: sam });
      await seedRelationshipGrant(audit.runtime, {
        account: sam,
        moduleId: "people",
        permission: READ,
        scope: "people.team:worship",
        sourceRef: "roster:1",
      });
      // Ended 10 and 40 days ago: the first is read, for explanations; the second is not.
      for (const [days, scope] of [
        [10, "people.team:ten"],
        [40, "people.team:forty"],
      ] as const) {
        await store.createGrant({
          actor,
          expiresAt: new Date(Date.now() + DAY),
          permission: READ,
          scope: scope as never,
          sourceKind: "explicit",
          userId: sam,
        });
        await audit.runtime.query(
          "UPDATE ekklesia_core_grant SET expires_at = now() - make_interval(days => $1) WHERE scope = $2",
          [days, scope],
        );
      }
      await store.createGrant({
        actor,
        permission: parsePermissionId("signage.view"),
        sourceKind: "explicit",
        userId: sam,
      });

      const facts = createAuthorizationFactsReader(db);
      const now = new Date();
      const read = await facts.readAuthorizationFacts({
        endedSince: new Date(now.getTime() - 30 * DAY),
        now,
        permissions: [READ],
        userId: sam,
      });
      // Only `people`'s records: implication never leaves an owner.
      expect(read.records.map((record) => record.permissionId)).toEqual([EDIT, READ]);
      expect(read.records.find((record) => record.permissionId === EDIT)).toEqual({
        approvedBaseline: "restricted",
        approvedImplies: [READ],
        // A permission recorded at a start is never approved for relationship grants by that start.
        approvedRelationshipGrantable: false,
        approvedScopes: ["people.team"],
        moduleId: "people",
        permissionId: EDIT,
        state: "active",
      });
      expect(read.grants.map((grant) => [grant.sourceKind, grant.scope]).sort()).toEqual([
        ["explicit", null],
        ["explicit", "people.team:ten"],
        ["relationship", "people.team:worship"],
      ]);
      expect(
        read.assignments
          .map((assignment) => [
            assignment.roleName,
            assignment.scope,
            assignment.roleArchivedAt !== null,
            assignment.permissionIds,
          ])
          .sort(),
      ).toEqual([
        ["Old readers", null, true, [READ]],
        ["Readers", null, false, [READ]],
        ["Team leads", "people.team:youth", false, [EDIT]],
      ]);
      expect(read.assignments.find((a) => a.roleName === "Team leads")?.id).toBe(leadAssignment.id);
      expect([read.deactivated, read.platformOwner]).toEqual([false, false]);

      // Nobody signed in: records only.
      const anonymous = await facts.readAuthorizationFacts({
        endedSince: now,
        now,
        permissions: [READ],
        userId: null,
      });
      expect(anonymous.records).toHaveLength(2);
      expect([anonymous.grants, anonymous.assignments]).toEqual([[], []]);
      expect([anonymous.deactivated, anonymous.platformOwner]).toEqual([false, false]);

      // Another Account's status and owner row.
      await store.grantPlatformOwner(lee, actor);
      // Another owner, so Lee is not the last active one (ADR 0088 §7).
      await store.grantPlatformOwner(await seedUser(audit, "u_spare"), actor);
      await deactivateAccount(audit.owner, { accountId: lee, actor: { kind: "operator" } });
      const other = await facts.readAuthorizationFacts({
        endedSince: now,
        now,
        permissions: [READ],
        userId: lee,
      });
      expect([other.deactivated, other.platformOwner, other.grants, other.assignments]).toEqual([
        true,
        true,
        [],
        [],
      ]);
      // A permission with no record reads nothing at all.
      const none = await facts.readAuthorizationFacts({
        endedSince: now,
        now,
        permissions: [parsePermissionId("nobody.read")],
        userId: sam,
      });
      expect([none.records, none.grants, none.assignments]).toEqual([[], [], []]);
    } finally {
      await audit.close();
    }
  });

  it("decides through the real port: roles, implication at a scope, archival, and suspended records", async () => {
    const audit = await installation("decide");
    try {
      const db = createAuthorizationDrizzleView(audit.pool);
      const observed = [...coreObserved, ...people];
      await reconcilePermissionRecords(db, startup(observed));
      const roles = createRoleStore(db, { registry: registryOf(observed) });
      const store = createAuthorizationStore(db);
      const rita = await seedUser(audit, "u_rita");
      const owner = await seedUser(audit, "u_owner");
      await store.grantPlatformOwner(owner, SYSTEM_ACTOR);
      const leads = await roles.createRole({
        actor: SYSTEM_ACTOR,
        name: "Team leads",
        permissions: [EDIT],
        scopeType: "people.team",
      });
      await roles.assignRole({
        actor: SYSTEM_ACTOR,
        roleId: leads.id,
        scope: "people.team:youth",
        userId: rita,
      });
      const evaluator = createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) });
      const decide = async (userId: EkklesiaUserId, permission: PermissionId, scopes?: string[]) =>
        (
          await evaluator.authorize({
            baseline: "restricted",
            permission,
            principal: createAuthenticatedPrincipal(userId),
            ...(scopes === undefined ? {} : { scopes }),
          })
        ).allowed;
      // `edit` at youth, and `read` there by implication; nowhere else, and not unscoped.
      expect(await decide(rita, EDIT, ["people.team:youth"])).toBe(true);
      expect(await decide(rita, READ, ["people.team:youth"])).toBe(true);
      expect(await decide(rita, READ, ["people.team:worship"])).toBe(false);
      expect(await decide(rita, READ)).toBe(false);
      const explained = await evaluator.explain({
        baseline: "restricted",
        permission: READ,
        principal: createAuthenticatedPrincipal(rita),
        scopes: ["people.team:youth"],
      });
      expect(explained.sources).toEqual([
        expect.objectContaining({ includedBy: EDIT, kind: "role", roleName: "Team leads" }),
      ]);

      // The module removed: suspended for Rita, still the owner's by the bypass.
      await reconcilePermissionRecords(db, startup(coreObserved, "startup-removed"));
      expect(await decide(rita, EDIT, ["people.team:youth"])).toBe(false);
      expect(await decide(owner, EDIT)).toBe(true);
      // Back, pending review: still suspended for Rita.
      await reconcilePermissionRecords(db, startup(observed, "startup-back"));
      expect(await decide(rita, EDIT, ["people.team:youth"])).toBe(false);

      // Archiving the role ends it at the next check.
      const fresh = await installation("archive");
      try {
        const freshDb = createAuthorizationDrizzleView(fresh.pool);
        await reconcilePermissionRecords(freshDb, startup(observed));
        const freshRoles = createRoleStore(freshDb, { registry: registryOf(observed) });
        const sam = await seedUser(fresh, "u_sam");
        const readers = await freshRoles.createRole({
          actor: SYSTEM_ACTOR,
          name: "Readers",
          permissions: [READ],
        });
        await freshRoles.assignRole({ actor: SYSTEM_ACTOR, roleId: readers.id, userId: sam });
        const freshEvaluator = createAuthorizationEvaluator({
          facts: createAuthorizationFactsReader(freshDb),
        });
        const check = async () =>
          (
            await freshEvaluator.authorize({
              baseline: "restricted",
              permission: READ,
              principal: createAuthenticatedPrincipal(sam),
            })
          ).allowed;
        expect(await check()).toBe(true);
        await freshRoles.archiveRole({ actor: SYSTEM_ACTOR, roleId: readers.id });
        expect(await check()).toBe(false);
      } finally {
        await fresh.close();
      }
    } finally {
      await audit.close();
    }
  });
});
