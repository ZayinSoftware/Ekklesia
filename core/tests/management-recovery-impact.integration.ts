import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createAuthenticatedPrincipal,
  createUserActor,
  type EkklesiaUserId,
  type PermissionId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { deactivateAccount } from "../src/account/index.js";
import {
  acceptPermissionExpansions,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createPermissionRegistry,
  createPermissionReview,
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
import { seedRelationshipGrant } from "./support/relationship-grants.js";

/**
 * Review of #254, finding 1: approving a module's scope type restores Core's management authority at
 * it (ADR 0095 §3). The review's facts, the host command's preview and record, and what the evaluator
 * then decides must all show that authority, separately from the reviewed permission's own holders,
 * on real PostgreSQL. Also: a module that returns with a new permission accepting its type.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const cliPath = path.join(repositoryRoot, "core", "dist", "cli", "permission-records.js");
const execFileAsync = promisify(execFile);
const tracked = new Set<string>();
afterAll(async () => {
  for (const name of [...tracked]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

const P = (id: string): PermissionId => parsePermissionId(id);
const READ = P("people.read");
const WRITE = P("people.write");
const EXTRA = P("people.extra");
const actor = createUserActor("u_admin");
const sam = "u_sam" as EkklesiaUserId;
const ann = "u_ann" as EkklesiaUserId;
const bo = "u_bo" as EkklesiaUserId;
const dee = "u_dee" as EkklesiaUserId;
const eve = "u_eve" as EkklesiaUserId;
const fay = "u_fay" as EkklesiaUserId;
const team = new Set(["people.team"]);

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
const people = (
  permissions: readonly { readonly id: PermissionId; readonly scopes: readonly string[] }[],
): readonly ObservedPermission[] => [
  ...core,
  ...permissions.map((permission) => ({
    declaration: {
      baseline: "restricted" as const,
      description: `${permission.id}.`,
      implies: [],
      moduleVersion: "1.0.0",
      scopes: normalizedSet([...permission.scopes]),
    },
    moduleId: "people",
    permissionId: permission.id,
  })),
];
const installed = people([
  { id: READ, scopes: ["people.team"] },
  { id: WRITE, scopes: ["people.team"] },
]);
const registry = createPermissionRegistry(
  installed.map((entry) => ({
    baseline: entry.declaration.baseline,
    description: entry.declaration.description,
    id: P(entry.permissionId),
  })),
);

async function installation(first: readonly ObservedPermission[] = installed) {
  const name = `ekk_mgmtimpact_${process.pid}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekk-mgmt-impact-"));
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
  for (const id of [sam, ann, bo, dee, eve, fay, "u_admin"]) {
    await client.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Member', $2, true, now(), now())`,
      [id, `${id}@example.test`],
    );
  }
  const owner = async <T>(work: (connection: Client) => Promise<T>): Promise<T> => {
    const connection = new Client({ connectionString: ownerUrlFor(url) });
    connection.on("error", () => undefined);
    await connection.connect();
    try {
      return await work(connection);
    } finally {
      await connection.end().catch(() => undefined);
    }
  };
  let starts = 0;
  const start = (observed: readonly ObservedPermission[]) => {
    starts += 1;
    return reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: `startup-${starts}` },
      observed,
    });
  };
  await start(first);
  return {
    client,
    close: async () => {
      await client.end().catch(() => undefined);
      await pool.close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    db,
    owner,
    start,
    url,
  };
}

type Install = Awaited<ReturnType<typeof installation>>;

/**
 * Management at people.team, made while the type is reviewed: Sam by an explicit grant, Ann by a
 * role assignment; Bo only by a relationship grant, which never counts (a Core permission is never
 * relationship-grantable, ADR 0096 §7; seeded around the writer, which refuses it); Dee's grant,
 * then Dee deactivated; Eve's grant, revoked; Fay's assignment, its role then archived.
 */
async function seed(install: Install): Promise<void> {
  const store = createAuthorizationStore(install.db, { declaredScopeTypes: team });
  const roles = createRoleStore(install.db, { declaredScopeTypes: team, registry });
  const manage = (userId: EkklesiaUserId, scope: string) =>
    store.createGrant({
      actor,
      permission: CORE_AUTHORIZATION_GRANTS_MANAGE,
      scope: scope as never,
      sourceKind: "explicit",
      userId,
    });
  await manage(sam, "people.team:youth");
  await seedRelationshipGrant(install.client, {
    account: bo,
    moduleId: "people",
    permission: CORE_AUTHORIZATION_GRANTS_MANAGE,
    scope: "people.team:youth",
    sourceRef: `team:${bo}`,
  });
  await manage(dee, "people.team:a");
  const revoked = await manage(eve, "people.team:b");
  await store.revokeGrant({ actor, grantId: revoked.id });
  const assigners = await roles.createRole({
    actor,
    name: "Team assigners",
    permissions: [CORE_AUTHORIZATION_ROLES_ASSIGN],
    scopeType: "people.team",
  });
  await roles.assignRole({ actor, roleId: assigners.id, scope: "people.team:kids", userId: ann });
  const archived = await roles.createRole({
    actor,
    name: "Archived assigners",
    permissions: [CORE_AUTHORIZATION_ROLES_ASSIGN],
    scopeType: "people.team",
  });
  await roles.assignRole({ actor, roleId: archived.id, scope: "people.team:c", userId: fay });
  await roles.archiveRole({ actor, roleId: archived.id });
  await install.owner((owner) =>
    deactivateAccount(owner, { accountId: dee, actor: { kind: "operator" } }),
  );
}

/** Remove the module, then return it: its permissions wait for review. */
async function removeAndReturn(install: Install): Promise<void> {
  await install.start(core);
  await install.start(installed);
}

/** Every Account the evaluator lets manage at people.team, as holdings report it. */
async function managersAtTeam(install: Install): Promise<readonly string[]> {
  const evaluator = createAuthorizationEvaluator({
    declaredScopeTypes: team,
    facts: createAuthorizationFactsReader(install.db),
  });
  const found: string[] = [];
  for (const user of [sam, ann, bo, dee, eve, fay]) {
    const holdings = await evaluator.holdingsMany(createAuthenticatedPrincipal(user), [
      { baseline: "restricted", permission: CORE_AUTHORIZATION_GRANTS_MANAGE },
      { baseline: "restricted", permission: CORE_AUTHORIZATION_ROLES_ASSIGN },
    ]);
    if (
      holdings.some(
        (holding) =>
          holding.kind === "scopes" &&
          holding.scopes.some((scope) => scope.startsWith("people.team:")),
      )
    ) {
      found.push(user);
    }
  }
  return found.sort();
}

/** What restoring the type gives back: two delegable managers. A relationship grant of a Core
 * permission is never counted (ADR 0096 §7): `relationshipOnly` stays 0. */
const RESTORED = {
  accounts: 2,
  grantsManage: { assignments: 0, grants: 1 },
  ineffective: { archivedRoleAssignments: 1, deactivatedAccounts: 1 },
  relationshipOnly: { accounts: 0, grants: 0 },
  rolesAssign: { assignments: 1, grants: 0 },
  scopeTypes: 1,
};
/** The one record of what an operation restored, as its metadata. */
async function restoredRecords(install: Install) {
  return install.owner(async (owner) =>
    (
      await owner.query<{ metadata: Record<string, unknown> }>(
        "SELECT metadata FROM ekklesia_core_security_audit WHERE action = 'permission.management.restored' ORDER BY position",
      )
    ).rows.map((row) => row.metadata),
  );
}
/** The tables of every change the capture trigger could not attribute to a record. */
async function unattributedTables(install: Install): Promise<readonly unknown[]> {
  return install.owner(async (owner) =>
    (
      await owner.query<{ metadata: { table?: unknown } }>(
        "SELECT metadata FROM ekklesia_core_security_audit WHERE action = 'database.change.unattributed' ORDER BY position",
      )
    ).rows.map((row) => row.metadata.table),
  );
}
const RESTORED_RECORD = {
  accounts: 2,
  archivedRoleAssignments: 1,
  deactivatedAccounts: 1,
  grantsManageAssignments: 0,
  grantsManageGrants: 1,
  relationshipAccounts: 0,
  relationshipGrants: 0,
  rolesAssignAssignments: 1,
  rolesAssignGrants: 0,
  scopeTypes: 1,
};
const NOTHING = {
  accounts: 0,
  grantsManage: { assignments: 0, grants: 0 },
  ineffective: { archivedRoleAssignments: 0, deactivatedAccounts: 0 },
  relationshipOnly: { accounts: 0, grants: 0 },
  rolesAssign: { assignments: 0, grants: 0 },
  scopeTypes: 0,
};

describe.sequential("approving a scope type restores management, and every preview says so (review of #254)", () => {
  it("shows the restored management in the review and the reactivation preview, and the evaluator agrees", async () => {
    const install = await installation();
    try {
      await seed(install);
      expect(await managersAtTeam(install)).toEqual([ann, sam]);
      await removeAndReturn(install);
      expect(await managersAtTeam(install)).toEqual([]);

      const review = createPermissionReview({
        db: install.db,
        declaredScopeTypes: team,
        observed: installed,
        installedModules: new Set(["people"]),
        scopeTypeOwners: team,
      });
      const item = await review.get(READ);
      // The reviewed permission's own holders: none. Core's management it restores: shown apart.
      expect(item?.affects.accounts).toBe(0);
      expect((item as unknown as { managementRestored?: unknown })?.managementRestored).toEqual(
        RESTORED,
      );

      const preview = await install.owner((owner) =>
        reactivatePermissionRecords(owner, {
          declaredScopeTypes: team,
          dryRun: true,
          observed: installed,
          selection: { permissionIds: [READ, WRITE] },
        }),
      );
      // Two permissions approving one type: counted once.
      expect((preview as unknown as { managementRestored?: unknown }).managementRestored).toEqual(
        RESTORED,
      );
      await install.owner((owner) =>
        reactivatePermissionRecords(owner, {
          declaredScopeTypes: team,
          observed: installed,
          selection: { permissionIds: [READ] },
        }),
      );
      // The evaluator: the two delegable managers. Bo's relationship grant never counts.
      expect(await managersAtTeam(install)).toEqual([ann, sam]);
      // One record of the operation, in counts.
      expect(await restoredRecords(install)).toEqual([
        { ...RESTORED_RECORD, operation: "reactivate" },
      ]);
      // The type is already approved: reactivating the other restores nothing more.
      const second = await install.owner((owner) =>
        reactivatePermissionRecords(owner, {
          declaredScopeTypes: team,
          dryRun: true,
          observed: installed,
          selection: { permissionIds: [WRITE] },
        }),
      );
      expect((second as unknown as { managementRestored?: unknown }).managementRestored).toEqual(
        NOTHING,
      );
      // The review now shows the other one restoring nothing more.
      expect(
        ((await review.get(WRITE)) as unknown as { managementRestored?: unknown })
          ?.managementRestored,
      ).toEqual(NOTHING);
    } finally {
      await install.close();
    }
  });

  it("shows it for starting fresh, which discards only the permission's own holders", async () => {
    const install = await installation();
    try {
      await seed(install);
      await removeAndReturn(install);
      const preview = await install.owner((owner) =>
        startFreshPermissionRecords(owner, {
          declaredScopeTypes: team,
          dryRun: true,
          observed: installed,
          permissionIds: [READ],
        }),
      );
      expect((preview as unknown as { managementRestored?: unknown }).managementRestored).toEqual(
        RESTORED,
      );
      await install.owner((owner) =>
        startFreshPermissionRecords(owner, {
          declaredScopeTypes: team,
          observed: installed,
          permissionIds: [READ],
        }),
      );
      expect(await managersAtTeam(install)).toEqual([ann, sam]);
      expect(await restoredRecords(install)).toEqual([
        { ...RESTORED_RECORD, operation: "start-fresh" },
      ]);
    } finally {
      await install.close();
    }
  });

  it("shows it for an accepted expansion that newly approves a scope type", async () => {
    const install = await installation();
    try {
      const site = new Set(["people.team", "people.site"]);
      // Management at people.site, preserved from before it was approved (written around the stores).
      await install.owner((owner) =>
        owner.query(
          `INSERT INTO ekklesia_core_grant (user_id, permission_id, scope, source_kind, created_by_actor_type)
             VALUES ($1, $2, 'people.site:north', 'explicit', 'system')`,
          [sam, CORE_AUTHORIZATION_GRANTS_MANAGE],
        ),
      );
      const expanded = people([
        { id: READ, scopes: ["people.team", "people.site"] },
        { id: WRITE, scopes: ["people.team"] },
      ]);
      await install.start(expanded);
      const review = createPermissionReview({
        db: install.db,
        declaredScopeTypes: site,
        observed: expanded,
        installedModules: new Set(["people"]),
        scopeTypeOwners: site,
      });
      expect(
        ((await review.get(READ)) as unknown as { managementRestored?: unknown })
          ?.managementRestored,
      ).toEqual({
        ...NOTHING,
        accounts: 1,
        grantsManage: { assignments: 0, grants: 1 },
        scopeTypes: 1,
      });
      const preview = await install.owner((owner) =>
        acceptPermissionExpansions(owner, {
          declaredScopeTypes: site,
          dryRun: true,
          observed: expanded,
          permissionIds: [READ],
        }),
      );
      expect((preview as unknown as { managementRestored?: unknown }).managementRestored).toEqual({
        ...NOTHING,
        accounts: 1,
        grantsManage: { assignments: 0, grants: 1 },
        scopeTypes: 1,
      });
    } finally {
      await install.close();
    }
  });

  it("does not revive management when the module returns with a new permission accepting its type, until that is reviewed", async () => {
    const install = await installation();
    try {
      await seed(install);
      await install.start(core);
      // Returned with one more permission: recorded active at once, as a new permission is, but
      // the type it would be the first to approve is held as a pending expansion of it.
      const returned = people([
        { id: READ, scopes: ["people.team"] },
        { id: WRITE, scopes: ["people.team"] },
        { id: EXTRA, scopes: ["people.team"] },
      ]);
      await install.start(returned);
      expect(await managersAtTeam(install)).toEqual([]);
      // The held record is an insert that permission.registered describes: nothing unattributed.
      expect(await unattributedTables(install)).toEqual([]);
      const review = createPermissionReview({
        db: install.db,
        declaredScopeTypes: team,
        observed: returned,
        installedModules: new Set(["people"]),
        scopeTypeOwners: team,
      });
      const extra = await review.get(EXTRA);
      expect(extra?.kind).toBe("expansion");
      expect(extra?.state).toBe("active");
      expect(extra?.approved.scopeTypes).toEqual([]);
      expect(extra?.pending?.scopeTypes).toEqual(["people.team"]);
      expect((extra as unknown as { managementRestored?: unknown })?.managementRestored).toEqual(
        RESTORED,
      );
      // Accepting it is the review: the management it restores is previewed, then returns.
      const preview = await install.owner((owner) =>
        acceptPermissionExpansions(owner, {
          declaredScopeTypes: team,
          dryRun: true,
          observed: returned,
          permissionIds: [EXTRA],
        }),
      );
      expect((preview as unknown as { managementRestored?: unknown }).managementRestored).toEqual(
        RESTORED,
      );
      await install.owner((owner) =>
        acceptPermissionExpansions(owner, {
          declaredScopeTypes: team,
          observed: returned,
          permissionIds: [EXTRA],
        }),
      );
      expect(await managersAtTeam(install)).toEqual([ann, sam]);
      expect(await restoredRecords(install)).toEqual([
        { ...RESTORED_RECORD, operation: "accept-expansion" },
      ]);
    } finally {
      await install.close();
    }
  });

  it("counts an Account once across its sources, leaves an expired source out, and counts a disabled module's type", async () => {
    const install = await installation();
    try {
      await seed(install);
      // Sam also assigns roles, at another team. Eve held management until yesterday (written
      // around the stores: only time expires a source).
      const roles = createRoleStore(install.db, { declaredScopeTypes: team, registry });
      const [assigners] = (await roles.listRoles()).filter(
        (role) => role.name === "Team assigners",
      );
      await roles.assignRole({
        actor,
        roleId: assigners?.id as string,
        scope: "people.team:older",
        userId: sam,
      });
      await install.owner((owner) =>
        owner.query(
          `INSERT INTO ekklesia_core_grant
             (user_id, permission_id, scope, source_kind, created_by_actor_type, created_at, expires_at)
           VALUES ($1, $2, 'people.team:old', 'explicit', 'system', now() - interval '2 days',
                   now() - interval '1 day')`,
          [eve, CORE_AUTHORIZATION_GRANTS_MANAGE],
        ),
      );
      await removeAndReturn(install);
      // Disabled: installed, not running. Its management returns once it is enabled, with no
      // further review, so the review counts it now.
      const review = createPermissionReview({
        db: install.db,
        declaredScopeTypes: new Set(),
        observed: installed,
        installedModules: new Set(["people"]),
        scopeTypeOwners: team,
      });
      expect(
        ((await review.get(READ)) as unknown as { managementRestored?: unknown })
          ?.managementRestored,
      ).toEqual({ ...RESTORED, rolesAssign: { assignments: 2, grants: 0 } });
    } finally {
      await install.close();
    }
  });

  it("holds a new permission's scope type when only preserved management waits at it", async () => {
    const install = await installation();
    try {
      await seed(install);
      // Narrowed: both permissions stop accepting the type, and their records narrow at once. The
      // management at it is preserved, and inert; no record waits for review.
      const narrowed = people([
        { id: READ, scopes: [] },
        { id: WRITE, scopes: [] },
      ]);
      await install.start(narrowed);
      expect(await managersAtTeam(install)).toEqual([]);
      // A new permission accepting it would be the first to approve it again: held.
      const widened = people([
        { id: READ, scopes: [] },
        { id: WRITE, scopes: [] },
        { id: EXTRA, scopes: ["people.team"] },
      ]);
      await install.start(widened);
      expect(await managersAtTeam(install)).toEqual([]);
      expect(await unattributedTables(install)).toEqual([]);
      const extra = await createPermissionReview({
        db: install.db,
        declaredScopeTypes: team,
        observed: widened,
        installedModules: new Set(["people"]),
        scopeTypeOwners: team,
      }).get(EXTRA);
      expect(extra?.kind).toBe("expansion");
      expect(extra?.state).toBe("active");
      expect(extra?.pending?.scopeTypes).toEqual(["people.team"]);
      expect((extra as unknown as { managementRestored?: unknown })?.managementRestored).toEqual(
        RESTORED,
      );
      // Started again: still held. Removed and returned: the returned record keeps the type
      // pending, so reactivating it restores nothing, and only accepting it does, shown first.
      await install.start(widened);
      await install.start(core);
      await install.start(widened);
      expect(await managersAtTeam(install)).toEqual([]);
      const reactivated = await install.owner((owner) =>
        reactivatePermissionRecords(owner, {
          declaredScopeTypes: team,
          observed: widened,
          selection: { permissionIds: [EXTRA] },
        }),
      );
      expect(
        (reactivated as unknown as { managementRestored?: unknown }).managementRestored,
      ).toEqual(NOTHING);
      expect(await managersAtTeam(install)).toEqual([]);
      const accepted = await install.owner((owner) =>
        acceptPermissionExpansions(owner, {
          declaredScopeTypes: team,
          observed: widened,
          permissionIds: [EXTRA],
        }),
      );
      expect((accepted as unknown as { managementRestored?: unknown }).managementRestored).toEqual(
        RESTORED,
      );
      expect(await managersAtTeam(install)).toEqual([ann, sam]);
      expect(await restoredRecords(install)).toEqual([
        { ...RESTORED_RECORD, operation: "accept-expansion" },
      ]);
      expect(await unattributedTables(install)).toEqual([]);
    } finally {
      await install.close();
    }
  });

  it("counts one Account once across two newly approved types and two permissions in one selection", async () => {
    const site = new Set(["people.team", "people.site"]);
    const both = people([
      { id: READ, scopes: ["people.team"] },
      { id: WRITE, scopes: ["people.site"] },
    ]);
    const install = await installation(both);
    try {
      await seed(install);
      // Sam manages at both types.
      await createAuthorizationStore(install.db, { declaredScopeTypes: site }).createGrant({
        actor,
        permission: CORE_AUTHORIZATION_GRANTS_MANAGE,
        scope: "people.site:north" as never,
        sourceKind: "explicit",
        userId: sam,
      });
      await install.start(core);
      await install.start(both);
      const done = await install.owner((owner) =>
        reactivatePermissionRecords(owner, {
          declaredScopeTypes: site,
          observed: both,
          selection: { permissionIds: [READ, WRITE] },
        }),
      );
      expect((done as unknown as { managementRestored?: unknown }).managementRestored).toEqual({
        ...RESTORED,
        grantsManage: { assignments: 0, grants: 2 },
        scopeTypes: 2,
      });
      expect(await restoredRecords(install)).toEqual([
        {
          ...RESTORED_RECORD,
          grantsManageGrants: 2,
          operation: "reactivate",
          scopeTypes: 2,
        },
      ]);
    } finally {
      await install.close();
    }
  });

  it("rolls the whole operation back when its restoration record cannot be written", async () => {
    const install = await installation();
    try {
      await seed(install);
      // people.read's own holders, which starting it fresh would purge: a grant, and a role.
      await createAuthorizationStore(install.db, { declaredScopeTypes: team }).createGrant({
        actor,
        permission: READ,
        sourceKind: "explicit",
        userId: fay,
      });
      await createRoleStore(install.db, { declaredScopeTypes: team, registry }).createRole({
        actor,
        name: "Readers",
        permissions: [READ, WRITE],
      });
      await install.start(core);
      // Returned with a new permission whose type is held: an expansion to accept.
      const returned = people([
        { id: READ, scopes: ["people.team"] },
        { id: WRITE, scopes: ["people.team"] },
        { id: EXTRA, scopes: ["people.team"] },
      ]);
      await install.start(returned);
      const snapshot = () =>
        install.owner(async (owner) => ({
          audit: (await owner.query("SELECT count(*)::int AS n FROM ekklesia_core_security_audit"))
            .rows,
          grants: (await owner.query("SELECT id, revoked_at FROM ekklesia_core_grant ORDER BY id"))
            .rows,
          records: (
            await owner.query(
              `SELECT permission_id, state, approved_scopes, pending_scopes
                 FROM ekklesia_core_permission_record ORDER BY permission_id`,
            )
          ).rows,
          rolePermissions: (
            await owner.query(
              "SELECT role_id, permission_id FROM ekklesia_core_role_permission ORDER BY 1, 2",
            )
          ).rows,
        }));
      // The audit store refuses only the restoration record (a fault the owner injects).
      await install.owner(async (owner) => {
        await owner.query(
          `CREATE FUNCTION test_refuse_restored() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN
               IF NEW.action = 'permission.management.restored' THEN
                 RAISE EXCEPTION 'audit store unavailable';
               END IF;
               RETURN NEW;
             END; $$`,
        );
        await owner.query(
          `CREATE TRIGGER test_refuse_restored BEFORE INSERT ON ekklesia_core_security_audit
             FOR EACH ROW EXECUTE FUNCTION test_refuse_restored()`,
        );
      });
      const before = await snapshot();
      const failed = (work: Promise<unknown>) =>
        work.then(
          () => "succeeded",
          (error: { code?: string }) => error.code ?? "failed",
        );
      for (const [name, operation] of [
        [
          "reactivate",
          (owner: Client) =>
            reactivatePermissionRecords(owner, {
              declaredScopeTypes: team,
              observed: returned,
              selection: { permissionIds: [READ] },
            }),
        ],
        [
          "start-fresh",
          (owner: Client) =>
            startFreshPermissionRecords(owner, {
              declaredScopeTypes: team,
              observed: returned,
              permissionIds: [READ],
            }),
        ],
        [
          "accept-expansion",
          (owner: Client) =>
            acceptPermissionExpansions(owner, {
              declaredScopeTypes: team,
              observed: returned,
              permissionIds: [EXTRA],
            }),
        ],
      ] as const) {
        // Refused by the injected fault, and only by it (checked below).
        expect(await install.owner((owner) => failed(operation(owner))), name).toBe(
          "PERMISSION_RECOVERY_FAILED",
        );
        // Nothing of it remains: no record changed, no grant revoked, no role edited, no audit row.
        expect(await snapshot(), name).toEqual(before);
        expect(await managersAtTeam(install), name).toEqual([]);
      }
      // What starting fresh would have purged is all still there.
      expect(
        (
          await install.owner((owner) =>
            owner.query(
              "SELECT 1 FROM ekklesia_core_grant WHERE permission_id = $1 AND revoked_at IS NULL",
              [READ],
            ),
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await install.owner((owner) =>
            owner.query("SELECT 1 FROM ekklesia_core_role_permission WHERE permission_id = $1", [
              READ,
            ]),
          )
        ).rowCount,
      ).toBe(1);
      // The dry runs write nothing, and are unaffected: each previews the restoration.
      for (const preview of [
        await install.owner((owner) =>
          startFreshPermissionRecords(owner, {
            declaredScopeTypes: team,
            dryRun: true,
            observed: returned,
            permissionIds: [READ],
          }),
        ),
        await install.owner((owner) =>
          reactivatePermissionRecords(owner, {
            declaredScopeTypes: team,
            dryRun: true,
            observed: returned,
            selection: { permissionIds: [READ] },
          }),
        ),
      ]) {
        expect((preview as unknown as { managementRestored?: unknown }).managementRestored).toEqual(
          RESTORED,
        );
      }
      const preview = await install.owner((owner) =>
        acceptPermissionExpansions(owner, {
          declaredScopeTypes: team,
          dryRun: true,
          observed: returned,
          permissionIds: [EXTRA],
        }),
      );
      expect((preview as unknown as { managementRestored?: unknown }).managementRestored).toEqual(
        RESTORED,
      );
      expect(await snapshot()).toEqual(before);
      // Only that record was refused: without the fault, the same reactivation succeeds, once.
      await install.owner(async (owner) => {
        await owner.query("DROP TRIGGER test_refuse_restored ON ekklesia_core_security_audit");
        await owner.query("DROP FUNCTION test_refuse_restored()");
      });
      await install.owner((owner) =>
        reactivatePermissionRecords(owner, {
          declaredScopeTypes: team,
          observed: returned,
          selection: { permissionIds: [READ] },
        }),
      );
      expect(await restoredRecords(install)).toEqual([
        { ...RESTORED_RECORD, operation: "reactivate" },
      ]);
      expect(await managersAtTeam(install)).toEqual([ann, sam]);
    } finally {
      await install.close();
    }
  });
});

describe.sequential("starting fresh revokes a grant whose scope is longer than a record holds (#253)", () => {
  it("purges it, recording the revocation by id without the scope", async () => {
    const install = await installation();
    try {
      const longScope = `people.team:${"x".repeat(198)}`;
      // Written before the grant store refused such a scope (here, around the stores).
      const grantId = await install.owner(
        async (owner) =>
          (
            await owner.query<{ id: string }>(
              `INSERT INTO ekklesia_core_grant (user_id, permission_id, scope, source_kind, created_by_actor_type)
                 VALUES ($1, $2, $3, 'explicit', 'system') RETURNING id`,
              [sam, READ, longScope],
            )
          ).rows[0]?.id as string,
      );
      await removeAndReturn(install);
      await install.owner((owner) =>
        startFreshPermissionRecords(owner, {
          declaredScopeTypes: team,
          observed: installed,
          permissionIds: [READ],
        }),
      );
      const after = await install.owner(async (owner) => ({
        grant: (
          await owner.query<{ scope: string; revoked: boolean }>(
            "SELECT scope, revoked_at IS NOT NULL AS revoked FROM ekklesia_core_grant WHERE id = $1",
            [grantId],
          )
        ).rows,
        records: (
          await owner.query<{ action: string; scope: string | null }>(
            "SELECT action, scope FROM ekklesia_core_security_audit WHERE target_id = $1 ORDER BY position",
            [grantId],
          )
        ).rows,
      }));
      expect(after.grant).toEqual([{ revoked: true, scope: longScope }]);
      expect(after.records).toEqual([{ action: "grant.revoke", scope: null }]);
    } finally {
      await install.close();
    }
  });
});

describe.sequential("the host commands print the management they restore (review of #254)", () => {
  /** `people` installed as an operator would, declaring what `installed` observes, or (`site`) with
   * `people.read` also accepting `people.site`. Manifest only: the command runs no module code. */
  async function peopleModule(directory: string, site: boolean): Promise<void> {
    const module = path.join(directory, "people");
    await mkdir(path.join(module, "dist/server"), { recursive: true });
    await writeFile(
      path.join(module, "package.json"),
      JSON.stringify({
        ekklesia: { layer: "module" },
        name: "@test/people",
        type: "module",
        version: "1.0.0",
      }),
    );
    const permission = (id: PermissionId, scopes: readonly string[]) => ({
      baseline: "restricted",
      description: `${id}.`,
      id,
      protection: "internal",
      scopes,
    });
    await writeFile(
      path.join(module, "ekklesia.module.json"),
      JSON.stringify({
        manifestVersion: 10,
        id: "people",
        name: "People",
        version: "1.0.0",
        compatibility: { moduleSdk: ">=0.2.6 <0.3.0", platform: ">=0.2.10 <0.3.0" },
        capabilities: [],
        permissions: [
          permission(READ, site ? ["people.site", "people.team"] : ["people.team"]),
          permission(WRITE, ["people.team"]),
        ],
        scopeTypes: [
          ...(site ? [{ description: "A site.", id: "people.site" }] : []),
          { description: "A team.", id: "people.team" },
        ],
        entrypoints: { server: "./dist/server/index.js" },
      }),
    );
    await writeFile(
      path.join(module, "dist/server/index.js"),
      'export default { id: "people", version: "1.0.0", register() {} };',
    );
  }

  async function cli(args: readonly string[], environment: Record<string, string>) {
    try {
      const result = await execFileAsync(process.execPath, [cliPath, ...args], {
        cwd: repositoryRoot,
        env: { NODE_ENV: "development", PATH: process.env.PATH ?? "", ...environment },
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

  const RESTORED_LINE =
    "preserved scoped management for 2 Accounts: roles.assign by 1 assignment and 0 grants, grants.manage by 0 assignments and 1 grant; 0 more Accounts only by 0 relationship grants, which never delegates. Not restored: 1 assignment of archived roles, 1 deactivated Account.";
  const KEEPS_MANAGEMENT =
    "Starting fresh discards the permissions' own holders only: the management above is not discarded.";

  it("previews it for reactivating, starting fresh, and accepting an expansion, then records it", async () => {
    const install = await installation();
    const modules = await mkdtemp(path.join(tmpdir(), "ekk-mgmt-impact-cli-"));
    try {
      await seed(install);
      await removeAndReturn(install);
      await peopleModule(modules, false);
      const env = {
        EKKLESIA_MIGRATION_DATABASE_URL: ownerUrlFor(install.url),
        EKKLESIA_MODULES_DIR: modules,
      };

      const reactivate = await cli(["--reactivate", "--permission", READ, "--dry-run"], env);
      expect({ code: reactivate.code, stderr: reactivate.stderr }).toEqual({ code: 0, stderr: "" });
      expect(reactivate.stdout).toContain(
        `Core management (roles.assign, grants.manage) at 1 scope type newly approved: this would restore ${RESTORED_LINE}`,
      );
      expect(reactivate.stdout).not.toContain(KEEPS_MANAGEMENT);
      const fresh = await cli(["--start-fresh", "--permission", READ, "--dry-run"], env);
      expect(fresh.code).toBe(0);
      expect(fresh.stdout).toContain(`this would restore ${RESTORED_LINE}`);
      expect(fresh.stdout).toContain(KEEPS_MANAGEMENT);
      expect(await restoredRecords(install)).toEqual([]);

      const done = await cli(["--reactivate", "--permission", READ], env);
      expect(done.code).toBe(0);
      expect(done.stdout).toContain(`this restores ${RESTORED_LINE}`);
      expect(done.stdout).toContain("Recorded as permission.management.restored.");
      expect(await restoredRecords(install)).toEqual([
        { ...RESTORED_RECORD, operation: "reactivate" },
      ]);

      // people.read now also accepts people.site, where Sam's management was preserved.
      await install.owner((owner) =>
        owner.query(
          `INSERT INTO ekklesia_core_grant (user_id, permission_id, scope, source_kind, created_by_actor_type)
             VALUES ($1, $2, 'people.site:north', 'explicit', 'system')`,
          [sam, CORE_AUTHORIZATION_GRANTS_MANAGE],
        ),
      );
      await peopleModule(modules, true);
      await install.start(
        people([
          { id: READ, scopes: ["people.team", "people.site"] },
          { id: WRITE, scopes: ["people.team"] },
        ]),
      );
      const accept = await cli(["--accept-expansion", "--permission", READ, "--dry-run"], env);
      expect(accept.code).toBe(0);
      expect(accept.stdout).toContain(
        "at 1 scope type newly approved: this would restore preserved scoped management for 1 Account: roles.assign by 0 assignments and 0 grants, grants.manage by 0 assignments and 1 grant;",
      );
      expect(accept.stdout).not.toContain(KEEPS_MANAGEMENT);

      // Counts only: no Account, no scope.
      for (const output of [reactivate, fresh, done, accept]) {
        const text = output.stdout + output.stderr;
        for (const hidden of [sam, ann, bo, dee, fay, "people.team:", "people.site:", "youth"]) {
          expect(text).not.toContain(hidden);
        }
      }
    } finally {
      await rm(modules, { force: true, recursive: true });
      await install.close();
    }
  });
});
