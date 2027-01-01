import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AuthorizationScope,
  createAuthenticatedPrincipal,
  createUserActor,
  type EkklesiaUserId,
  type PermissionBaseline,
  type PermissionId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { deactivateAccount } from "../src/account/index.js";
import { appendSecurityAuditRecordWith, verifySecurityAudit } from "../src/audit/index.js";
import {
  acceptPermissionExpansions,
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
  PermissionRecoveryError,
  PermissionReviewError,
  reactivatePermissionRecords,
  readPermissionRecords,
  reconcilePermissionRecords,
  startFreshPermissionRecords,
} from "../src/authorization/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import { seedRelationshipGrant, writeRelationshipGrant } from "./support/relationship-grants.js";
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
 * The review of permission records (ADR 0076 §11, ADR 0093; Stage 2 plan, task 17c) against real
 * PostgreSQL: the administrator's facts and keep-dormant over the runtime role, the host operator's
 * start-fresh and accept-expansion over the owner role, migration 0022's capture boundary, and
 * start-fresh's lock order against the stores.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const tracked = new Set<string>();
let counter = 0;

afterAll(async () => {
  for (const name of [...tracked]) {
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
  client: Client | Pool,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

const P = (id: string): PermissionId => parsePermissionId(id);
const READ = P("people.read");
const NOTES = P("people.notes");
const WRITE = P("people.write");
const EXPORT = P("people.export");
const ada = "u_ada" as EkklesiaUserId;
const sam = "u_sam" as EkklesiaUserId;
const lee = "u_lee" as EkklesiaUserId;
const actor = createUserActor("u_ada");

function declared(
  permissionId: string,
  overrides: Partial<{
    scopes: string[];
    implies: string[];
    version: string;
    baseline: "public" | "authenticated" | "restricted";
    description: string;
    relationshipGrantable: boolean;
  }> = {},
): ObservedPermission {
  return {
    declaration: {
      baseline: overrides.baseline ?? "restricted",
      description: overrides.description ?? `${permissionId}.`,
      implies: normalizedSet(overrides.implies ?? []),
      moduleVersion: overrides.version ?? "1.0.0",
      ...(overrides.relationshipGrantable === undefined
        ? {}
        : { relationshipGrantable: overrides.relationshipGrantable }),
      scopes: normalizedSet(overrides.scopes ?? []),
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
const registryOf = (observed: readonly ObservedPermission[]) =>
  createPermissionRegistry(
    observed.map((entry) => ({
      baseline: entry.declaration.baseline,
      description: entry.declaration.description,
      id: P(entry.permissionId),
    })),
  );

/** `upTo` stops before a migration, standing for a database not yet migrated to it. */
async function installation(label: string, upTo = Number.MAX_SAFE_INTEGER) {
  counter += 1;
  const name = `ekk_review_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-review-no-modules-"));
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
  if (upTo === Number.MAX_SAFE_INTEGER) {
    await assertRestrictedRuntime(url);
  }
  const pool = createValidatedPostgresPool(url);
  const db = createAuthorizationDrizzleView(pool.pool);
  const runtime = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  const admin = await connect(adminUrlFor(url));
  for (const id of [ada, sam, lee]) {
    await runtime.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Member', $2, true, now(), now())`,
      [id, `${id}@example.test`],
    );
  }
  const evaluator = createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) });
  return {
    admin,
    close: async () => {
      await runtime.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await admin.end().catch(() => undefined);
      await pool.close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    db,
    holds: async (
      user: EkklesiaUserId,
      permission: PermissionId,
      scope?: string,
      /** The baseline the caller declares; the evaluator applies the stricter of it and the record's. */
      baseline: PermissionBaseline = "restricted",
    ) =>
      (
        await evaluator.authorize({
          baseline,
          permission,
          principal: createAuthenticatedPrincipal(user),
          ...(scope === undefined ? {} : { scopes: [scope as AuthorizationScope] }),
        })
      ).allowed,
    owner,
    pool: pool.pool,
    reconcile: (observed: readonly ObservedPermission[], correlationId: string) =>
      reconcilePermissionRecords(db, {
        actor: { kind: "system" },
        audit: { correlationId },
        observed,
      }),
    roles: restrictedDatabaseFor(url).roles,
    runtime,
    url,
  };
}

type Installation = Awaited<ReturnType<typeof installation>>;

async function stateOf(install: Installation, permissionId: string) {
  return (await readPermissionRecords(install.db)).find(
    (record) => record.permissionId === permissionId,
  );
}

async function unattributed(install: Installation): Promise<unknown[]> {
  return (
    await rows<{ metadata: unknown }>(
      install.runtime,
      `SELECT metadata FROM ekklesia_core_security_audit
        WHERE action = 'database.change.unattributed' ORDER BY position`,
    )
  ).map((row) => row.metadata);
}

async function actionsSince(install: Installation, after: number): Promise<string[]> {
  return (
    await rows<{ action: string }>(
      install.runtime,
      "SELECT action FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position",
      [after],
    )
  ).map((row) => row.action);
}

async function head(install: Installation): Promise<number> {
  const [row] = await rows<{ head: string | null }>(
    install.runtime,
    "SELECT max(position)::text AS head FROM ekklesia_core_security_audit",
  );
  return Number(row?.head ?? "0");
}

async function recoveryCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    if (error instanceof PermissionRecoveryError) {
      // No SQL, driver text, or credential: a statement's shape, not an ordinary word like "selected".
      expect(error.message).not.toMatch(
        /\b(select|update|insert|delete)\s+(\*|1|ekklesia|into|from)|postgres|password|ekk_review/iu,
      );
      return error.code;
    }
    if (error instanceof PermissionReviewError) return error.code;
    throw error;
  }
}

/** Waits, bounded, until a session's query like `pattern` waits on a lock (a superuser view). */
async function waitingOnLock(install: Installation, pattern: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const [row] = await rows<{ n: number }>(
      install.admin,
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE $1`,
      [pattern],
    );
    if ((row?.n ?? 0) > 0) return;
    if (Date.now() > deadline) throw new Error(`No session waited on a lock for ${pattern}.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// people.read allows relationship grants: held at its registration, then accepted (ADR 0096 §7).
const people = [declared(READ, { relationshipGrantable: true }), declared(NOTES)];

/**
 * people.read held three ways, then made dormant: two roles (one with people.notes too), a live
 * assignment of each, a direct grant, and a relationship grant (through Core's writer, once the
 * operator accepted the declaration that allows it).
 */
async function withHolders(install: Installation) {
  await install.reconcile([...core, ...people], "startup-1");
  await acceptPermissionExpansions(install.owner, {
    observed: [...core, ...people],
    permissionIds: [READ],
  });
  const registry = registryOf([...core, ...people]);
  const roles = createRoleStore(install.db, { registry });
  const grants = createAuthorizationStore(install.db);
  const team = await roles.createRole({ actor, name: "Team", permissions: [READ, NOTES] });
  const readers = await roles.createRole({ actor, name: "Readers", permissions: [READ] });
  await roles.assignRole({ actor, roleId: team.id, userId: ada });
  await roles.assignRole({ actor, roleId: readers.id, userId: sam });
  const direct = await grants.createGrant({
    actor,
    permission: READ,
    sourceKind: "explicit",
    userId: lee,
  });
  const relationship = await writeRelationshipGrant(install.owner, "people", {
    account: lee,
    permission: READ,
    sourceRef: "roster:1",
  });
  await install.reconcile([...core, declared(NOTES)], "startup-read-gone");
  return { direct, readers, relationship, roles, team };
}

describe.sequential("the administrator's review (ADR 0093)", () => {
  it("lists what waits, with ADR 0076 §11's facts, in counts, and the host actions that apply", async () => {
    const install = await installation("facts");
    try {
      await withHolders(install);
      // people.export returns wider: dormant, then declared again with a scope type and an implies.
      await install.reconcile([...core, declared(NOTES), declared(EXPORT)], "startup-export");
      await install.reconcile([...core, declared(NOTES)], "startup-export-gone");
      await install.reconcile(
        [
          ...core,
          declared(NOTES),
          declared(EXPORT, { implies: [NOTES], scopes: ["people.team"], version: "2.0.0" }),
        ],
        "startup-export-back",
      );
      const review = createPermissionReview({
        db: install.db,
        observed: [
          ...core,
          declared(NOTES),
          declared(EXPORT, { implies: [NOTES], scopes: ["people.team"], version: "2.0.0" }),
        ],
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set(),
      });

      const items = await review.list();
      // Nobody ever had people.export, so it waits for nobody (ADR 0143 §8); it is still found.
      expect(items.map((item) => [item.permission, item.kind, item.state])).toEqual([
        [READ, "dormant", "dormant"],
      ]);
      const read = items.find((item) => item.permission === READ);
      expect(read).toMatchObject({
        affects: {
          accounts: 3,
          baseline: "restricted",
          direct: { accounts: 3, assignments: 2, grants: 1, relationshipGrants: 1 },
          indirect: { accounts: 0, assignments: 0, grants: 0, relationshipGrants: 0 },
          ineffective: {
            archivedRoleAssignments: 0,
            deactivatedAccounts: 0,
            scopeTypeNotAccepted: 0,
            throughSuspended: 0,
          },
          references: { assignments: 2, grants: 1, relationshipGrants: 1 },
          roles: { direct: 2, indirect: 0 },
          untypedScopes: 0,
        },
        changes: null,
        current: null,
        hostActions: [],
        impliedBy: [],
        registered: false,
      });
      const exported = await review.get(EXPORT);
      expect(exported).toMatchObject({
        kind: "returned",
        state: "pending_review",
        changes: {
          baseline: "same",
          impliesAdded: [NOTES],
          scopeTypesAdded: ["people.team"],
        },
        hostActions: ["reactivate", "start-fresh"],
        pending: { moduleVersion: "2.0.0", scopeTypes: ["people.team"] },
        registered: true,
        scopeTypesWithoutOwner: ["people.team"],
      });
      // No Account id anywhere: counts only.
      expect(JSON.stringify([items, exported])).not.toMatch(/u_ada|u_sam|u_lee/u);
      expect(await review.get(NOTES)).toBeUndefined();
    } finally {
      await install.close();
    }
  });

  it("lists a suspended permission only while its module is installed and it would give access to anyone", async () => {
    const install = await installation("waits");
    try {
      await withHolders(install);
      const open = P("people.open");
      const Y = P("people.y");
      const PRINT = P("people.print");
      const all = [
        ...core,
        declared(NOTES),
        declared(WRITE),
        declared(PRINT),
        declared(EXPORT, { implies: [Y] }),
        declared(Y),
        declared(open, { baseline: "authenticated" }),
      ];
      await install.reconcile(all, "startup-all");
      const roles = createRoleStore(install.db, { registry: registryOf(all) });
      await roles.createRole({ actor, name: "Writers", permissions: [WRITE] });
      const exporters = await roles.createRole({
        actor,
        name: "Exporters",
        permissions: [EXPORT],
      });
      await roles.assignRole({ actor, roleId: exporters.id, userId: lee });
      // The whole module is away, but for people.notes: everything else is dormant.
      const left = [...core, declared(NOTES)];
      await install.reconcile(left, "startup-left");
      const listed = async (
        installedModules: ReadonlySet<string>,
        observed: readonly ObservedPermission[] = left,
      ) =>
        (
          await createPermissionReview({
            db: install.db,
            installedModules,
            observed,
            scopeTypeOwners: new Set(),
          }).list()
        ).map((item) => item.permission);

      // people.print: nobody ever had it. people.open: everyone signed in, with nothing naming it.
      // people.write is on a role nobody has been given yet, and people.y came with people.export.
      const waiting = [EXPORT, open, READ, WRITE, Y];
      expect(await listed(new Set(["people"]))).toEqual(waiting);
      // A module that declares no permission any more is still installed; one that is away is not.
      expect(await listed(new Set(["people"]), core)).toEqual(waiting);
      expect(await listed(new Set(["calendar"]))).toEqual([]);
      expect(await listed(new Set())).toEqual([]);
      // A link from the role still opens it, and it can still be kept switched off.
      const away = createPermissionReview({
        db: install.db,
        installedModules: new Set(),
        observed: core,
        scopeTypeOwners: new Set(),
      });
      expect((await away.get(READ))?.state).toBe("dormant");
      expect((await away.keepDormant({ permission: READ, reviewer: ada })).state).toBe("dormant");
    } finally {
      await install.close();
    }
  });

  it("knows who can use a removed module once it is back, and whose access still waits then", async () => {
    const install = await installation("again");
    try {
      const LEAD = P("teams.lead");
      const SING = P("songs.sing");
      const SEE = P("songs.see");
      const all = [
        ...core,
        declared(LEAD, { scopes: ["teams.team"] }),
        declared(SING),
        declared(SEE, { baseline: "authenticated" }),
        declared(NOTES),
      ];
      await install.reconcile(all, "startup-all");
      const roles = createRoleStore(install.db, {
        installedScopeTypes: new Set(["teams.team"]),
        registry: registryOf(all),
      });
      const leaders = await roles.createRole({
        actor,
        name: "Leaders",
        permissions: [LEAD],
        scopeType: "teams.team",
      });
      const lees = await roles.assignRole({
        actor,
        roleId: leaders.id,
        scope: "teams.team:1",
        userId: lee,
      });
      // Nobody was given this one, and everyone signed in has the other without being given it.
      await roles.createRole({ actor, name: "Singers", permissions: [SING] });
      const readers = await roles.createRole({ actor, name: "Readers", permissions: [NOTES] });
      const sams = await roles.assignRole({ actor, roleId: readers.id, userId: sam });
      const review = createPermissionReview({
        db: install.db,
        installedModules: new Set(["people"]),
        observed: [...core, declared(NOTES)],
        scopeTypeOwners: new Set(),
      });
      /** Each comes back as it was, with these permissions given back. */
      const returning = async (modules: Readonly<Record<string, readonly string[]>>) =>
        Object.fromEntries(
          await review.returningHolders(
            new Map(
              Object.entries(modules).map(([id, returns]) => [
                id,
                { declares: all.filter(({ moduleId }) => moduleId === id), returns },
              ]),
            ),
          ),
        );
      const everything = { calendar: [], people: [NOTES], songs: [SING, SEE], teams: [LEAD] };
      const nothing = { returns: "none", waits: false };
      expect(await returning(everything)).toEqual({
        people: nothing,
        songs: nothing,
        teams: nothing,
      });
      await install.reconcile([...core, declared(NOTES)], "startup-without");
      expect(await returning(everything)).toEqual({
        people: nothing,
        songs: { returns: "all", waits: false },
        teams: { returns: "all", waits: false },
      });
      // What wasn't active when its module was removed waits on.
      expect(await returning({ songs: [SING], teams: [] })).toEqual({
        songs: { returns: "none", waits: true },
        teams: { returns: "none", waits: true },
      });
      expect(await returning({})).toEqual({});
      // Access taken away while the module was gone doesn't come back with it.
      await roles.revokeAssignment({ actor, assignmentId: lees.id });
      expect(await returning({ teams: [LEAD] })).toEqual({
        teams: { returns: "none", waits: false },
      });
      // Only of what is installed, and only of what has a permission.
      const notes = async () => Object.fromEntries(await review.moduleHolders());
      expect(await notes()).toEqual({ people: { given: true, waits: false } });
      // An owner can use everything: the role an owner has too says nothing about anybody else.
      const grants = createAuthorizationStore(install.db);
      await grants.grantPlatformOwner(ada, actor);
      await roles.assignRole({ actor, roleId: readers.id, userId: ada });
      expect(await notes()).toEqual({ people: { given: true, waits: false } });
      await roles.revokeAssignment({ actor, assignmentId: sams.id });
      expect(await notes()).toEqual({ people: { given: false, waits: false } });
      await install.reconcile(core, "startup-without-people");
      expect(await returning({ people: [NOTES] })).toEqual({
        people: { returns: "none", waits: false },
      });
      // Somebody who is an owner no more has only what they were given.
      await grants.revokePlatformOwner(ada, actor);
      expect(await returning({ people: [NOTES] })).toEqual({
        people: { returns: "all", waits: false },
      });
    } finally {
      await install.close();
    }
  });

  it("says beforehand what a newer release's narrower and wider permissions then do, and afterwards what they did", async () => {
    const install = await installation("newer");
    try {
      const [SING, LEAD, PLAN] = [P("songs.sing"), P("songs.lead"), P("songs.plan")];
      const [team, choir] = ["songs.team", "songs.choir"];
      const both = [...core, declared(SING), declared(LEAD, { scopes: [team, choir] })];
      const first = [...both, declared(PLAN, { scopes: [team] })];
      await install.reconcile(first, "startup-first");
      const grants = createAuthorizationStore(install.db, {
        installedScopeTypes: new Set([team, choir]),
      });
      for (const [permission, userId, scope] of [
        [SING, ada, undefined],
        [LEAD, sam, `${team}:1`],
        [PLAN, lee, `${team}:1`],
      ] as const) {
        await grants.createGrant({
          actor,
          permission,
          sourceKind: "explicit",
          userId,
          ...(scope === undefined ? {} : { scope: scope as AuthorizationScope }),
        });
      }
      await install.reconcile(core, "startup-without");

      const reviewOf = (observed: readonly ObservedPermission[], modules: readonly string[]) =>
        createPermissionReview({
          db: install.db,
          installedModules: new Set(modules),
          observed,
          scopeTypeOwners: new Set(modules.length === 0 ? [] : [team, choir]),
        });
      const returns = [SING, LEAD, PLAN];
      const newer = (observed: readonly ObservedPermission[]) => ({
        declares: observed.filter(({ moduleId }) => moduleId === "songs"),
        returns,
      });
      const beforehand = async (observed: readonly ObservedPermission[]) =>
        (await reviewOf(core, []).returningHolders(new Map([["songs", newer(observed)]]))).get(
          "songs",
        );
      expect(await beforehand(first)).toEqual({ returns: "all", waits: false });
      // songs.sing is gone, songs.lead is narrower, and songs.plan is wider.
      const second = [
        ...core,
        declared(LEAD, { scopes: [choir], version: "2.0.0" }),
        declared(PLAN, { scopes: [team, choir], version: "2.0.0" }),
      ];
      expect(await beforehand(second)).toEqual({ returns: "part", waits: true });

      // It is installed, and nothing is given back yet: what the owner sees if that never works.
      await install.reconcile(second, "startup-second");
      const review = reviewOf(second, ["songs"]);
      expect((await review.moduleHolders()).get("songs")).toEqual({ given: false, waits: true });
      await reactivatePermissionRecords(install.owner, {
        observed: second,
        selection: { permissionIds: returns },
      });
      expect((await review.moduleHolders()).get("songs")).toEqual({ given: true, waits: true });
      expect((await review.list()).map(({ kind, permission }) => [permission, kind])).toEqual([
        [PLAN, "expansion"],
        [SING, "dormant"],
      ]);
      expect(await install.holds(ada, SING)).toBe(false);
      expect(await install.holds(sam, LEAD, `${team}:1`)).toBe(false);
      expect(await install.holds(lee, PLAN, `${team}:1`)).toBe(true);

      // Going back to the first: songs.sing comes back, and what the second narrowed is asked about.
      expect(
        (await review.returningHolders(new Map([["songs", newer(first)]]))).get("songs"),
      ).toEqual({
        returns: "all",
        waits: true,
      });
      await install.reconcile(first, "startup-back");
      await reactivatePermissionRecords(install.owner, {
        observed: first,
        selection: { permissionIds: returns },
      });
      const again = reviewOf(first, ["songs"]);
      expect((await again.moduleHolders()).get("songs")).toEqual({ given: true, waits: true });
      expect((await again.list()).map(({ kind, permission }) => [permission, kind])).toEqual([
        [LEAD, "expansion"],
      ]);
      expect(await install.holds(ada, SING)).toBe(true);
      expect(await install.holds(sam, LEAD, `${team}:1`)).toBe(false);
      expect(await install.holds(lee, PLAN, `${team}:1`)).toBe(true);
    } finally {
      await install.close();
    }
  });

  it("keeps a suspended permission dormant: nothing changes, and the decision is recorded", async () => {
    const install = await installation("keep");
    try {
      await withHolders(install);
      const review = createPermissionReview({
        db: install.db,
        observed: [...core, declared(NOTES)],
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set(),
      });
      const before = JSON.stringify(await stateOf(install, READ));
      const mark = await head(install);

      const kept = await review.keepDormant({
        audit: { correlationId: "request-keep" },
        permission: READ,
        reviewer: ada,
      });
      expect(kept.state).toBe("dormant");
      expect(JSON.stringify(await stateOf(install, READ))).toBe(before);
      const [record] = await rows<{
        action: string;
        actor_id: string;
        permission_id: string;
        metadata: Record<string, unknown>;
      }>(
        install.runtime,
        "SELECT action, actor_id, permission_id, metadata FROM ekklesia_core_security_audit WHERE position > $1",
        [mark],
      );
      expect(record).toEqual({
        action: "permission.dormant.keep",
        actor_id: ada,
        metadata: {
          accounts: 3,
          assignments: 2,
          baseline: "restricted",
          grants: 2,
          indirectAccounts: 0,
          moduleId: "people",
          roles: 2,
          state: "dormant",
        },
        permission_id: READ,
      });

      expect(await recoveryCode(review.keepDormant({ permission: NOTES, reviewer: ada }))).toBe(
        "PERMISSION_REVIEW_NOT_FOUND",
      );
      expect(
        await recoveryCode(review.keepDormant({ permission: P("people.none"), reviewer: ada })),
      ).toBe("PERMISSION_REVIEW_NOT_FOUND");
      expect(await unattributed(install)).toEqual([]);
    } finally {
      await install.close();
    }
  });

  it("decides keep-dormant on the state a recovery committed, waiting for it under the record lock", async () => {
    const install = await installation("keeprace");
    const holder = await connect(install.url);
    try {
      await withHolders(install);
      const review = createPermissionReview({
        db: install.db,
        observed: [...core, ...people],
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set(),
      });
      // The recovery holds its lock, waiting on a row this session holds.
      await holder.query("BEGIN");
      await holder.query(
        "SELECT 1 FROM ekklesia_core_permission_record WHERE permission_id = $1 FOR UPDATE",
        [READ],
      );
      const recovery = reactivatePermissionRecords(install.owner, {
        observed: [...core, ...people],
        selection: { permissionIds: [READ] },
      });
      await waitingOnLock(install, "%update ekklesia_core_permission_record%");
      const keep = recoveryCode(review.keepDormant({ permission: READ, reviewer: ada }));
      await waitingOnLock(install, "%lock table%ekklesia_core_permission_record%share mode%");
      await holder.query("COMMIT");

      expect((await recovery).reactivated).toBe(1);
      expect(await keep).toBe("PERMISSION_REVIEW_NOT_FOUND");
      expect(
        await rows(
          install.runtime,
          "SELECT 1 FROM ekklesia_core_security_audit WHERE action = 'permission.dormant.keep'",
        ),
      ).toEqual([]);
    } finally {
      await holder.end().catch(() => undefined);
      await install.close();
    }
  });
});

describe.sequential("start fresh (ADR 0093)", () => {
  it("removes it from every role and revokes its grants, then reactivates it with no holders, every change described", async () => {
    const install = await installation("fresh");
    try {
      const { team, readers } = await withHolders(install);
      // A dry run plans and checks everything, and changes nothing.
      const untouched = JSON.stringify(await readPermissionRecords(install.db));
      const dry = await startFreshPermissionRecords(install.owner, {
        dryRun: true,
        observed: [...core, ...people],
        permissionIds: [READ],
      });
      expect(dry).toMatchObject({ changed: 0, plans: [{ permissionId: READ, roles: 2 }] });
      expect(JSON.stringify(await readPermissionRecords(install.db))).toBe(untouched);
      const mark = await head(install);

      const report = await startFreshPermissionRecords(install.owner, {
        correlationId: "cli-fresh",
        observed: [...core, ...people],
        permissionIds: [READ],
      });

      expect(report).toMatchObject({
        changed: 1,
        plans: [
          {
            assignments: 2,
            fromState: "dormant",
            grants: 1,
            permissionId: READ,
            relationshipGrants: 1,
            roles: 2,
          },
        ],
      });
      expect((await stateOf(install, READ))?.state).toBe("active");
      for (const user of [ada, sam, lee]) {
        expect(await install.holds(user, READ)).toBe(false);
      }
      // The roles and assignments are kept: Ada still holds people.notes through Team.
      expect(await install.holds(ada, NOTES)).toBe(true);
      const left = await rows<{ role_id: string; permission_id: string }>(
        install.runtime,
        "SELECT role_id::text, permission_id FROM ekklesia_core_role_permission ORDER BY permission_id",
      );
      expect(left).toEqual([{ permission_id: NOTES, role_id: team.id }]);
      expect(
        await rows(install.runtime, "SELECT 1 FROM ekklesia_core_grant WHERE revoked_at IS NULL"),
      ).toEqual([]);

      const recorded = await actionsSince(install, mark);
      expect(recorded.sort()).toEqual(
        [
          "grant.revoke",
          "grant.revoke",
          "permission.dormant.purge",
          "permission.reactivate",
          "role.update",
          "role.update",
        ].sort(),
      );
      const [purge] = await rows<{ metadata: Record<string, unknown>; actor_kind: string }>(
        install.runtime,
        "SELECT metadata, actor_kind FROM ekklesia_core_security_audit WHERE action = 'permission.dormant.purge'",
      );
      expect(purge).toEqual({
        actor_kind: "operator",
        metadata: {
          assignmentsAffected: 2,
          fromState: "dormant",
          grantsRevoked: 1,
          moduleId: "people",
          relationshipGrantsRevoked: 1,
          rolesRemoved: 2,
        },
      });
      expect(readers.id).toBeDefined();
      expect(await unattributed(install)).toEqual([]);
      const verification = await verifySecurityAudit(install.pool);
      expect(Object.values(verification.inconsistent).every((count) => count === 0)).toBe(true);

      // Run again: nothing to start fresh.
      expect(
        await recoveryCode(
          startFreshPermissionRecords(install.owner, {
            observed: [...core, ...people],
            permissionIds: [READ],
          }),
        ),
      ).toBe("PERMISSION_RECOVERY_NOT_ELIGIBLE");
    } finally {
      await install.close();
    }
  });

  it("refuses, changing nothing, while another permission implies it, active or suspended, or when it would stay suspended", async () => {
    const install = await installation("freshrefused");
    try {
      await install.reconcile(
        [...core, ...people, declared(WRITE, { implies: [READ] })],
        "startup-1",
      );
      const grants = createAuthorizationStore(install.db);
      await grants.createGrant({ actor, permission: READ, sourceKind: "explicit", userId: lee });
      // people.read gone; people.write, which implies it, still declared.
      await install.reconcile(
        [...core, declared(NOTES), declared(WRITE, { implies: [READ] })],
        "startup-gone",
      );
      const snapshot = async () =>
        JSON.stringify([
          await readPermissionRecords(install.db),
          await rows(install.runtime, "SELECT id, revoked_at FROM ekklesia_core_grant ORDER BY id"),
        ]);
      const before = await snapshot();
      const fresh = (permissionIds: string[], observed: readonly ObservedPermission[]) =>
        recoveryCode(startFreshPermissionRecords(install.owner, { observed, permissionIds }));

      const all = [...core, ...people, declared(WRITE, { implies: [READ] })];
      expect(await fresh([READ], all)).toBe("PERMISSION_RECOVERY_IMPLIED");
      // The implier suspended too: its holders would hold it again at its recovery.
      await install.reconcile([...core, declared(NOTES)], "startup-write-gone");
      const afterWrite = await snapshot();
      expect(await fresh([READ], all)).toBe("PERMISSION_RECOVERY_IMPLIED");
      // Not declared now: it would stay suspended after a purge.
      expect(await fresh([READ], [...core, declared(NOTES)])).toBe(
        "PERMISSION_RECOVERY_NOT_ELIGIBLE",
      );
      // Active: nothing to start fresh. All or nothing: one ineligible refuses the whole selection.
      expect(await fresh([NOTES], all)).toBe("PERMISSION_RECOVERY_NOT_ELIGIBLE");
      expect(await fresh([READ, NOTES], all)).not.toBe("resolved");
      expect(await snapshot()).toBe(afterWrite);
      expect(before).not.toBe(afterWrite);
    } finally {
      await install.close();
    }
  });

  it.each([
    ["a waiting unarchive", "unarchive"],
    ["a waiting assignment", "assign"],
    ["a store revocation in flight", "revoke"],
  ] as const)("does not deadlock with %s", async (_label, other) => {
    const install = await installation(`freshorder_${other}`);
    // The owner role: a row lock needs UPDATE, which the runtime role may not hold on every table.
    const holder = await connect(ownerUrlFor(install.url));
    try {
      const { readers, direct, roles } = await withHolders(install);
      if (other === "unarchive") {
        await roles.archiveRole({ actor, roleId: readers.id });
      }
      // Hold start-fresh inside its transaction, after its table lock, on a role_permission row.
      await holder.query("BEGIN");
      if (other === "revoke") {
        // A store revocation in flight: attributed, holding the grant's row, not yet committed.
        await appendSecurityAuditRecordWith(holder, {
          action: "grant.revoke",
          actor: { id: "u_ada", kind: "account" },
          permissionId: READ,
          subjectAccountId: lee,
          targetId: direct.id,
        });
        await holder.query(
          "UPDATE ekklesia_core_grant SET revoked_at = now(), revoked_by_actor_type = 'user', revoked_by_actor_id = 'u_ada' WHERE id = $1",
          [direct.id],
        );
      } else {
        await holder.query(
          "SELECT 1 FROM ekklesia_core_role_permission WHERE permission_id = $1 FOR UPDATE",
          [READ],
        );
      }
      const fresh = startFreshPermissionRecords(install.owner, {
        observed: [...core, ...people],
        permissionIds: [READ],
      });
      await waitingOnLock(
        install,
        other === "revoke"
          ? "%update ekklesia_core_grant%"
          : "%delete from ekklesia_core_role_permission%",
      );
      const store =
        other === "unarchive"
          ? recoveryCode(roles.unarchiveRole({ actor, roleId: readers.id }))
          : other === "assign"
            ? recoveryCode(roles.assignRole({ actor, roleId: readers.id, userId: ada }))
            : Promise.resolve("held");
      if (other !== "revoke") {
        await waitingOnLock(install, "%lock table%ekklesia_core_permission_record%share mode%");
      }
      await holder.query("COMMIT");

      expect((await fresh).changed).toBe(1);
      // Decided after start-fresh: the role no longer holds the permission, so nothing waits on it.
      expect(await store).toBe(other === "revoke" ? "held" : "resolved");
      expect((await stateOf(install, READ))?.state).toBe("active");
      expect(await install.holds(ada, READ)).toBe(false);
      expect(await install.holds(sam, READ)).toBe(false);
      // The grant revoked once, by whichever committed first, never twice.
      const revocations = await rows<{ n: number }>(
        install.runtime,
        "SELECT count(*)::int AS n FROM ekklesia_core_security_audit WHERE action = 'grant.revoke' AND target_id = $1",
        [direct.id],
      );
      expect(revocations[0]?.n).toBe(1);
      expect(await unattributed(install)).toEqual([]);
    } finally {
      await holder.end().catch(() => undefined);
      await install.close();
    }
  });
});

describe.sequential("accept an expansion (ADR 0093)", () => {
  /** people.read active and held; its module now also declares implies people.notes, pending. */
  async function withExpansion(install: Installation, notesState: "active" | "dormant" = "active") {
    await install.reconcile([...core, ...people], "startup-1");
    const roles = createRoleStore(install.db, { registry: registryOf([...core, ...people]) });
    const readers = await roles.createRole({ actor, name: "Readers", permissions: [READ] });
    await roles.assignRole({ actor, roleId: readers.id, userId: sam });
    const wider = [
      ...core,
      declared(READ, {
        baseline: "restricted",
        implies: [NOTES],
        scopes: ["people.team"],
        version: "2.0.0",
      }),
      ...(notesState === "active" ? [declared(NOTES)] : []),
    ];
    await install.reconcile(wider, "startup-wider");
    return wider;
  }

  it("approves the pending declaration exactly, by the owner's own session, and its holders gain what it implies", async () => {
    const install = await installation("accept");
    try {
      const wider = await withExpansion(install);
      expect(await install.holds(sam, NOTES)).toBe(false);
      const mark = await head(install);

      const report = await acceptPermissionExpansions(install.owner, {
        correlationId: "cli-accept",
        observed: wider,
        permissionIds: [READ],
      });

      expect(report).toMatchObject({
        changed: 1,
        plans: [
          {
            accounts: 1,
            assignments: 1,
            impliesAdded: 1,
            permissionId: READ,
            roles: 1,
            scopesAdded: 1,
          },
        ],
      });
      const record = await stateOf(install, READ);
      expect(record?.state).toBe("active");
      expect(record?.pending).toBeNull();
      expect(record?.approved).toMatchObject({
        implies: [NOTES],
        moduleVersion: "2.0.0",
        scopes: ["people.team"],
      });
      expect(await install.holds(sam, NOTES)).toBe(true);
      expect(await actionsSince(install, mark)).toEqual(["permission.declaration.accept"]);
      const [accepted] = await rows<{ metadata: Record<string, unknown>; actor_kind: string }>(
        install.runtime,
        "SELECT metadata, actor_kind FROM ekklesia_core_security_audit WHERE action = 'permission.declaration.accept'",
      );
      expect(accepted).toEqual({
        actor_kind: "operator",
        metadata: {
          acceptedBaseline: "restricted",
          acceptedVersion: "2.0.0",
          accounts: 1,
          approvedBaseline: "restricted",
          approvedVersion: "1.0.0",
          assignments: 1,
          descriptionChanged: false,
          grants: 0,
          impliesAdded: 1,
          moduleId: "people",
          relationshipGrantsAdded: false,
          roles: 1,
          scopesAdded: 1,
        },
      });
      expect(await unattributed(install)).toEqual([]);
      // A start with the same registry changes nothing: it is a fixed point.
      const quiet = await head(install);
      await install.reconcile(wider, "startup-again");
      expect(await actionsSince(install, quiet)).toEqual([]);
    } finally {
      await install.close();
    }
  });

  it("refuses, changing nothing, a stale or ineligible expansion, or one that would imply a suspended permission", async () => {
    const install = await installation("acceptrefused");
    try {
      const wider = await withExpansion(install, "dormant");
      const before = JSON.stringify(await readPermissionRecords(install.db));
      const accept = (permissionIds: string[], observed: readonly ObservedPermission[]) =>
        recoveryCode(acceptPermissionExpansions(install.owner, { observed, permissionIds }));

      // people.notes is dormant: accepting would give Readers a claim on it at its recovery.
      expect((await stateOf(install, NOTES))?.state).toBe("dormant");
      expect(await accept([READ], wider)).toBe("PERMISSION_RECOVERY_SUSPENDED_IMPLICATION");
      // The installed software now declares something else than what is pending.
      expect(await accept([READ], [...core, declared(READ, { implies: [NOTES] })])).toBe(
        "PERMISSION_RECOVERY_STALE",
      );
      // Nothing pending on it, or not active.
      expect(await accept([NOTES], wider)).toBe("PERMISSION_RECOVERY_NOT_ELIGIBLE");
      expect(JSON.stringify(await readPermissionRecords(install.db))).toBe(before);
    } finally {
      await install.close();
    }
  });

  it("records an accepted expansion as unattributed unless the owner's own session describes it exactly (migration 0022)", async () => {
    const install = await installation("acceptcapture");
    try {
      const forge = async (client: Client, permissionId: string, update: string): Promise<void> => {
        await client.query("BEGIN");
        await appendSecurityAuditRecordWith(client, {
          action: "permission.declaration.accept",
          actor: { kind: "operator" },
          authority: "operator",
          metadata: {
            acceptedBaseline: "restricted",
            accounts: 0,
            approvedBaseline: "restricted",
            assignments: 0,
            descriptionChanged: false,
            grants: 0,
            impliesAdded: 0,
            relationshipGrantsAdded: false,
            moduleId: permissionId.split(".")[0] ?? "",
            roles: 0,
            scopesAdded: 1,
          },
          permissionId,
          targetId: permissionId,
        });
        await client.query(update, [permissionId]);
        await client.query("COMMIT");
      };
      const exact = `UPDATE ekklesia_core_permission_record
          SET approved_baseline = pending_baseline, approved_scopes = pending_scopes,
              approved_implies = pending_implies, approved_description = pending_description,
              approved_module_version = pending_module_version, pending_baseline = NULL,
              pending_scopes = NULL, pending_implies = NULL, pending_description = NULL,
              pending_module_version = NULL
        WHERE permission_id = $1`;
      const ids = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"].map(
        (id) => `${id}.view`,
      );
      await install.reconcile([...core, ...ids.map((id) => declared(id))], "startup-1");
      await install.reconcile(
        [...core, ...ids.map((id) => declared(id, { scopes: [`${id.split(".")[0]}.team`] }))],
        "startup-wider",
      );
      // 1. The runtime role, with a record naming the change exactly.
      await forge(install.runtime, "alpha.view", exact);
      // 2. The runtime role, allowed to SET ROLE to the owner: session_user is still the runtime.
      await install.admin.query(`GRANT "${install.roles.owner}" TO "${install.roles.runtime}"`);
      await install.runtime.query(`SET ROLE "${install.roles.owner}"`);
      await forge(install.runtime, "beta.view", exact);
      await install.runtime.query("RESET ROLE");
      await install.admin.query(`REVOKE "${install.roles.owner}" FROM "${install.roles.runtime}"`);
      // 3. The owner, but the approved declaration is not the pending one.
      await forge(
        install.owner,
        "gamma.view",
        `UPDATE ekklesia_core_permission_record SET approved_scopes = '{other.team}',
            pending_baseline = NULL, pending_scopes = NULL, pending_implies = NULL,
            pending_description = NULL, pending_module_version = NULL WHERE permission_id = $1`,
      );
      // 4. The owner, but the pending declaration is not cleared.
      await forge(
        install.owner,
        "delta.view",
        `UPDATE ekklesia_core_permission_record SET approved_scopes = pending_scopes
          WHERE permission_id = $1`,
      );
      // 5. The owner, naming another permission's record.
      await install.owner.query("BEGIN");
      await appendSecurityAuditRecordWith(install.owner, {
        action: "permission.declaration.accept",
        actor: { kind: "operator" },
        authority: "operator",
        metadata: {
          acceptedBaseline: "restricted",
          accounts: 0,
          approvedBaseline: "restricted",
          assignments: 0,
          descriptionChanged: false,
          grants: 0,
          impliesAdded: 0,
          relationshipGrantsAdded: false,
          roles: 0,
          scopesAdded: 1,
        },
        permissionId: "zeta.view",
        targetId: "zeta.view",
      });
      await install.owner.query(exact, ["epsilon.view"]);
      await install.owner.query("COMMIT");
      // 6. The owner's own session, naming the change exactly: attributed (the control).
      await forge(install.owner, "zeta.view", exact);
      // 7. The owner, exactly, but with a state change in the same update.
      await forge(install.owner, "eta.view", exact.replace("SET ", "SET state = 'dormant', "));
      // 8. The owner, exactly, but approving relationship grants the pending declaration does not
      //    allow (migration 0023, ADR 0096 §7). The control above, which leaves the flag as it was,
      //    is still described: an earlier release's acceptance.
      await forge(
        install.owner,
        "theta.view",
        exact.replace("SET ", "SET approved_relationship_grantable = true, "),
      );

      expect((await unattributed(install)).map((entry) => (entry as { key: string }).key)).toEqual([
        "alpha.view",
        "beta.view",
        "gamma.view",
        "delta.view",
        "epsilon.view",
        "eta.view",
        "theta.view",
      ]);
    } finally {
      await install.close();
    }
  });
});

describe.sequential("who may decide, and on what (ADR 0093)", () => {
  it("refuses the runtime role and an unmigrated database, before anything is written", async () => {
    const install = await installation("owneronly");
    try {
      await withHolders(install);
      const before = JSON.stringify(await readPermissionRecords(install.db));
      expect(
        await recoveryCode(
          startFreshPermissionRecords(install.runtime, {
            observed: [...core, ...people],
            permissionIds: [READ],
          }),
        ),
      ).toBe("PERMISSION_RECOVERY_NOT_OWNER");
      expect(
        await recoveryCode(
          acceptPermissionExpansions(install.runtime, {
            observed: [...core, ...people],
            permissionIds: [READ],
          }),
        ),
      ).toBe("PERMISSION_RECOVERY_NOT_OWNER");
      expect(JSON.stringify(await readPermissionRecords(install.db))).toBe(before);
    } finally {
      await install.close();
    }
    // Migrated through 0022: accepting an expansion needs 0022's capture branch and 0023's
    // relationship-grant flag, which it copies.
    const unmigrated = await installation("unmigrated23", 23);
    try {
      expect(
        await recoveryCode(
          acceptPermissionExpansions(unmigrated.owner, {
            observed: [...core, ...people],
            permissionIds: [READ],
          }),
        ),
      ).toBe("PERMISSION_RECOVERY_NOT_MIGRATED");
    } finally {
      await unmigrated.close();
    }
  });

  it("keeps only a suspended permission dormant, and offers accept-expansion only when the command would accept it", async () => {
    const install = await installation("expansionkeep");
    try {
      await install.reconcile([...core, ...people, declared(WRITE)], "startup-1");
      const wider = [
        ...core,
        declared(READ, { implies: [NOTES] }),
        declared(NOTES),
        declared(WRITE, { implies: [EXPORT] }),
        declared(EXPORT),
      ];
      // people.read widens to imply people.notes (active); people.write widens to imply
      // people.export, which this start records for the first time.
      await install.reconcile(wider, "startup-wider");
      const review = (observed: readonly ObservedPermission[]) =>
        createPermissionReview({
          db: install.db,
          installedModules: new Set(["people"]),
          observed,
          scopeTypeOwners: new Set(),
        });

      const items = await review(wider).list();
      expect(items.map((item) => [item.permission, item.kind, item.hostActions])).toEqual([
        [READ, "expansion", ["accept-expansion"]],
        [WRITE, "expansion", ["accept-expansion"]],
      ]);
      // Stale: the software now declares something else than what is pending.
      const stale = await review([...core, declared(READ), declared(NOTES)]).get(READ);
      expect(stale?.hostActions).toEqual([]);
      // people.export suspended: accepting people.write would newly imply it.
      await install.reconcile(
        [
          ...core,
          declared(READ, { implies: [NOTES] }),
          declared(NOTES),
          declared(WRITE, { implies: [EXPORT] }),
        ],
        "startup-export-gone",
      );
      expect((await review(wider).get(WRITE))?.hostActions).toEqual([]);

      expect(
        await recoveryCode(review(wider).keepDormant({ permission: READ, reviewer: ada })),
      ).toBe("PERMISSION_REVIEW_NOT_SUSPENDED");
      expect(
        await rows(
          install.runtime,
          "SELECT 1 FROM ekklesia_core_security_audit WHERE action = 'permission.dormant.keep'",
        ),
      ).toEqual([]);

      // Accepting what is offered leaves the audit consistent.
      await acceptPermissionExpansions(install.owner, { observed: wider, permissionIds: [READ] });
      const verification = await verifySecurityAudit(install.pool);
      expect(Object.values(verification.inconsistent).every((count) => count === 0)).toBe(true);
      expect(await unattributed(install)).toEqual([]);
    } finally {
      await install.close();
    }
  });

  it("records an accepted expansion made inside an owner-owned definer function as unattributed", async () => {
    const install = await installation("definer");
    try {
      await install.reconcile([...core, declared("theta.view")], "startup-1");
      await install.reconcile(
        [...core, declared("theta.view", { scopes: ["theta.team"] })],
        "startup-wider",
      );
      await install.owner.query(
        `CREATE FUNCTION test_definer_accept(target text) RETURNS void
           LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
           UPDATE ekklesia_core_permission_record
              SET approved_baseline = pending_baseline, approved_scopes = pending_scopes,
                  approved_implies = pending_implies, approved_description = pending_description,
                  approved_module_version = pending_module_version, pending_baseline = NULL,
                  pending_scopes = NULL, pending_implies = NULL, pending_description = NULL,
                  pending_module_version = NULL
            WHERE permission_id = target $$`,
      );
      await install.owner.query(
        `GRANT EXECUTE ON FUNCTION test_definer_accept(text) TO "${install.roles.runtime}"`,
      );
      await install.runtime.query("BEGIN");
      await appendSecurityAuditRecordWith(install.runtime, {
        action: "permission.declaration.accept",
        actor: { kind: "operator" },
        authority: "operator",
        metadata: {
          acceptedBaseline: "restricted",
          accounts: 0,
          approvedBaseline: "restricted",
          assignments: 0,
          descriptionChanged: false,
          grants: 0,
          impliesAdded: 0,
          relationshipGrantsAdded: false,
          moduleId: "theta",
          roles: 0,
          scopesAdded: 1,
        },
        permissionId: "theta.view",
        targetId: "theta.view",
      });
      await install.runtime.query("SELECT test_definer_accept('theta.view')");
      await install.runtime.query("COMMIT");
      expect((await stateOf(install, "theta.view"))?.approved.scopes).toEqual(["theta.team"]);
      expect(await unattributed(install)).toEqual([
        { key: "theta.view", operation: "update", table: "ekklesia_core_permission_record" },
      ]);
    } finally {
      await install.close();
    }
  });
});

/**
 * Review of #248: the review's impact is what the evaluator would decide once the permission is
 * active as approved (direct and transitively implied holders, deduplicated), with preserved but
 * ineffective sources and baseline access told apart; start-fresh never leaves a permission held
 * by its baseline; and no raw scope reaches a review response.
 */
describe.sequential("impact, baseline eligibility, and scope disclosure (review of #248)", () => {
  const TOP = P("people.top");
  const MID = P("people.mid");
  const Y = P("people.y");
  const Z = P("people.z");
  const OTHER = P("people.other");
  const kim = "u_kim" as EkklesiaUserId;
  const zoe = "u_zoe" as EkklesiaUserId;
  const rex = "u_rex" as EkklesiaUserId;

  async function moreUsers(install: Installation) {
    for (const id of [kim, zoe, rex]) {
      await install.runtime.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ($1, 'Member', $2, true, now(), now())`,
        [id, `${id}@example.test`],
      );
    }
  }

  it("counts direct and transitively implied holders, deduplicated, apart from ineffective sources, and recovery agrees", async () => {
    const install = await installation("impact");
    try {
      await moreUsers(install);
      const declarations = [
        ...core,
        declared(TOP, { implies: [MID] }),
        declared(MID, { implies: [Y] }),
        declared(Y),
        declared(OTHER),
      ];
      await install.reconcile(declarations, "startup-1");
      const roles = createRoleStore(install.db, { registry: registryOf(declarations) });
      const grants = createAuthorizationStore(install.db);
      // Ada: Y directly, twice over (a grant, and a role with TOP and Y): one direct Account.
      await grants.createGrant({ actor, permission: Y, sourceKind: "explicit", userId: ada });
      const both = await roles.createRole({ actor, name: "Both", permissions: [TOP, Y] });
      await roles.assignRole({ actor, roleId: both.id, userId: ada });
      // Sam: through TOP (a role with another permission too) and through MID (a grant).
      const leaders = await roles.createRole({ actor, name: "Leaders", permissions: [TOP, OTHER] });
      await roles.assignRole({ actor, roleId: leaders.id, userId: sam });
      await grants.createGrant({ actor, permission: MID, sourceKind: "explicit", userId: sam });
      // Lee: through MID, by a relationship grant, which gives nothing: MID's approved declaration
      // does not allow them (ADR 0096 §7). Seeded around the writer, which refuses it.
      await seedRelationshipGrant(install.runtime, {
        account: lee,
        moduleId: "people",
        permission: MID,
        sourceRef: "roster:2",
      });
      // Kim: through TOP, then deactivated. Zoe: Y by an archived role. Rex: ended sources only.
      await grants.createGrant({ actor, permission: TOP, sourceKind: "explicit", userId: kim });
      await deactivateAccount(install.owner, { accountId: kim, actor: { kind: "operator" } });
      const old = await roles.createRole({ actor, name: "Old", permissions: [Y] });
      await roles.assignRole({ actor, roleId: old.id, userId: zoe });
      await roles.archiveRole({ actor, roleId: old.id });
      const revoked = await grants.createGrant({
        actor,
        permission: Y,
        sourceKind: "explicit",
        userId: rex,
      });
      await grants.revokeGrant({ actor, grantId: revoked.id });
      const expired = await grants.createGrant({
        actor,
        expiresAt: new Date(Date.now() + 86_400_000),
        permission: TOP,
        sourceKind: "explicit",
        userId: rex,
      });
      await install.owner.query(
        "UPDATE ekklesia_core_grant SET expires_at = now() - interval '1 hour' WHERE id = $1",
        [expired.id],
      );
      // Y is lost; TOP and MID still imply it.
      const without = [
        ...core,
        declared(TOP, { implies: [MID] }),
        declared(MID, { implies: [Y] }),
        declared(OTHER),
      ];
      await install.reconcile(without, "startup-y-gone");
      const review = createPermissionReview({
        db: install.db,
        observed: declarations,
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set(),
      });

      const item = await review.get(Y);
      // The operator recovers it: exactly the Accounts counted hold it.
      await reactivatePermissionRecords(install.owner, {
        observed: declarations,
        selection: { permissionIds: [Y] },
      });
      const holding = [];
      for (const user of [ada, sam, lee, kim, zoe, rex]) {
        if (await install.holds(user, Y)) holding.push(user);
      }
      // Lee's relationship grant gives nothing, and the count agrees with the evaluator.
      expect(holding).toEqual([ada, sam]);
      expect(item?.affects.accounts).toBe(holding.length);
      expect(item?.affects).toMatchObject({
        accounts: 2,
        baseline: "restricted",
        direct: { accounts: 1, assignments: 1, grants: 1, relationshipGrants: 0 },
        indirect: { accounts: 1, assignments: 1, grants: 1, relationshipGrants: 0 },
        ineffective: {
          archivedRoleAssignments: 1,
          deactivatedAccounts: 1,
          relationshipNotApproved: 1,
          scopeTypeNotAccepted: 0,
          throughSuspended: 0,
        },
        roles: { direct: 2, indirect: 1 },
      });
      // Implied, so it cannot be started fresh; it can be reactivated.
      expect(item?.hostActions).toEqual(["reactivate"]);
      expect(item?.impliedBy).toEqual([MID]);
    } finally {
      await install.close();
    }
  });

  it("follows approved scope types along the path, tells a suspended link apart, and never returns a raw scope", async () => {
    const install = await installation("impactscope");
    try {
      const team = ["people.team"];
      const declarations = [
        ...core,
        declared(TOP, { implies: [MID], scopes: team }),
        declared(MID, { implies: [Y], scopes: team }),
        declared(Y, { scopes: team }),
      ];
      await install.reconcile(declarations, "startup-1");
      const grants = createAuthorizationStore(install.db);
      // Sam: TOP at a team, through MID, which is then suspended: preserved, not effective.
      await grants.createGrant({
        actor,
        permission: TOP,
        scope: "people.team:youth",
        sourceKind: "explicit",
        userId: sam,
      });
      // Written around the stores: Y at an untyped scope, and at a scope type no module declares.
      for (const scope of ["zz-raw-scope-secret-41", "gone.thing:zz-resource-secret-42"]) {
        await install.owner.query(
          `INSERT INTO ekklesia_core_grant (user_id, permission_id, scope, source_kind, created_by_actor_type)
             VALUES ($1, $2, $3, 'explicit', 'system')`,
          [lee, Y, scope],
        );
      }
      await install.reconcile(
        [...core, declared(TOP, { implies: [MID], scopes: team })],
        "startup-gone",
      );
      const review = createPermissionReview({
        db: install.db,
        observed: declarations,
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set(["people.team"]),
      });

      const text = JSON.stringify(await review.list());
      expect(text).not.toContain("zz-raw-scope-secret-41");
      expect(text).not.toContain("zz-resource-secret-42");
      expect(text).not.toContain("youth");
      const item = await review.get(Y);
      expect(item?.scopeTypesWithoutOwner).toEqual(["gone.thing"]);
      expect(item?.affects).toMatchObject({
        accounts: 0,
        ineffective: { scopeTypeNotAccepted: 2, throughSuspended: 1 },
        untypedScopes: 1,
      });
    } finally {
      await install.close();
    }
  });

  it("counts scoped implication along active records, and judges scope types as reactivation would approve them", async () => {
    const install = await installation("impactnarrow");
    try {
      const [team, site] = ["people.team", "people.site"];
      const declarations = [
        ...core,
        declared(TOP, { implies: [MID], scopes: [team] }),
        declared(MID, { implies: [Y], scopes: [team] }),
        declared(Y, { scopes: [site, team] }),
      ];
      await install.reconcile(declarations, "startup-1");
      const grants = createAuthorizationStore(install.db);
      const scoped = async (userId: EkklesiaUserId, permission: PermissionId, scope: string) =>
        grants.createGrant({
          actor,
          permission,
          scope: scope as AuthorizationScope,
          sourceKind: "explicit",
          userId,
        });
      // Sam: TOP at a team, through MID, every record active and accepting the team type.
      await scoped(sam, TOP, "people.team:x");
      // Ada: Y at a team. Lee: Y at a site, a type the returning declaration no longer accepts.
      await scoped(ada, Y, "people.team:y");
      await scoped(lee, Y, "people.site:z");
      await install.reconcile(
        [
          ...core,
          declared(TOP, { implies: [MID], scopes: [team] }),
          declared(MID, { implies: [Y], scopes: [team] }),
        ],
        "startup-y-gone",
      );
      // Y returns declaring the team type only: reactivation would approve the narrower one.
      const narrowed = [
        ...core,
        declared(TOP, { implies: [MID], scopes: [team] }),
        declared(MID, { implies: [Y], scopes: [team] }),
        declared(Y, { scopes: [team] }),
      ];
      await install.reconcile(narrowed, "startup-y-back");
      const review = createPermissionReview({
        db: install.db,
        observed: narrowed,
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set([team, site]),
      });

      const item = await review.get(Y);
      await reactivatePermissionRecords(install.owner, {
        observed: narrowed,
        selection: { permissionIds: [Y] },
      });
      expect((await stateOf(install, Y))?.approved.scopes).toEqual([team]);
      expect(await install.holds(sam, Y, "people.team:x")).toBe(true);
      expect(await install.holds(ada, Y, "people.team:y")).toBe(true);
      expect(await install.holds(lee, Y, "people.site:z")).toBe(false);
      expect(item?.kind).toBe("returned");
      expect(item?.affects.accounts).toBe(2);
      expect(item?.affects).toMatchObject({
        direct: { accounts: 1, grants: 1 },
        indirect: { accounts: 1, grants: 1 },
        ineffective: { scopeTypeNotAccepted: 1, throughSuspended: 0 },
        references: { grants: 2 },
        untypedScopes: 0,
      });
      // Scope-type ids only; never the resource part of a scope.
      expect(JSON.stringify(item)).not.toMatch(/people\.(team|site):/u);
    } finally {
      await install.close();
    }
  });

  it("counts who an expansion reaches through what implies it, and accepting agrees", async () => {
    const install = await installation("impactexpand");
    try {
      const before = [...core, declared(TOP, { implies: [Y] }), declared(Y), declared(Z)];
      await install.reconcile(before, "startup-1");
      const roles = createRoleStore(install.db, { registry: registryOf(before) });
      const leaders = await roles.createRole({ actor, name: "Leaders", permissions: [TOP] });
      await roles.assignRole({ actor, roleId: leaders.id, userId: sam });
      // Y's module now declares that Y implies Z: pending, reaching Sam through TOP.
      const wider = [
        ...core,
        declared(TOP, { implies: [Y] }),
        declared(Y, { implies: [Z] }),
        declared(Z),
      ];
      await install.reconcile(wider, "startup-wider");
      const review = createPermissionReview({
        db: install.db,
        observed: wider,
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set(),
      });

      const item = await review.get(Y);
      expect(item?.kind).toBe("expansion");
      expect(await install.holds(sam, Z)).toBe(false);
      await acceptPermissionExpansions(install.owner, { observed: wider, permissionIds: [Y] });
      // Accepting reaches Sam through TOP: the review must have counted him.
      expect(await install.holds(sam, Z)).toBe(true);
      expect(item?.affects.accounts).toBe(1);
      expect(item?.affects).toMatchObject({
        direct: { accounts: 0 },
        indirect: { accounts: 1, assignments: 1 },
      });
      const [record] = await rows<{ metadata: Record<string, unknown> }>(
        install.runtime,
        "SELECT metadata FROM ekklesia_core_security_audit WHERE action = 'permission.declaration.accept'",
      );
      // The direct references keep their meaning; the Accounts it reaches are counted apart.
      expect(record?.metadata).toMatchObject({ accounts: 1, assignments: 0, grants: 0, roles: 0 });
    } finally {
      await install.close();
    }
  });

  it("offers exactly the host actions whose commands accept the permission, in a dry run", async () => {
    const install = await installation("agreement");
    try {
      const open = P("people.open");
      await install.reconcile(
        [
          ...core,
          ...people,
          declared(EXPORT),
          declared(WRITE),
          declared(open, { baseline: "authenticated" }),
          declared(TOP, { implies: [Y] }),
          declared(Y),
        ],
        "startup-1",
      );
      await install.reconcile([...core, declared(NOTES), declared(WRITE)], "startup-gone");
      // people.export, people.open, and people.y return; people.read and people.top stay gone;
      // people.write widens to imply people.notes.
      const observed = [
        ...core,
        declared(NOTES),
        declared(WRITE, { implies: [NOTES] }),
        declared(EXPORT),
        declared(open, { baseline: "authenticated" }),
        declared(Y),
      ];
      await install.reconcile(observed, "startup-back");
      const review = createPermissionReview({
        db: install.db,
        observed,
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set(),
      });
      const items = (
        await Promise.all([EXPORT, open, READ, TOP, WRITE, Y].map((id) => review.get(id)))
      ).filter((item) => item !== undefined);
      expect(items.map((item) => [item.permission, item.hostActions])).toEqual([
        [EXPORT, ["reactivate", "start-fresh"]],
        [open, ["reactivate"]],
        [READ, []],
        [TOP, []],
        [WRITE, ["accept-expansion"]],
        [Y, ["reactivate"]],
      ]);
      const before = JSON.stringify(await readPermissionRecords(install.db));
      const accepts = async (action: string, permission: string) => {
        if (action === "reactivate") {
          const report = await reactivatePermissionRecords(install.owner, {
            dryRun: true,
            observed,
            selection: { permissionIds: [permission] },
          });
          return report.plans[0]?.kind === "reactivate";
        }
        const command =
          action === "start-fresh" ? startFreshPermissionRecords : acceptPermissionExpansions;
        return (
          (await recoveryCode(
            command(install.owner, { dryRun: true, observed, permissionIds: [permission] }),
          )) === "resolved"
        );
      };
      for (const item of items) {
        for (const action of ["reactivate", "start-fresh", "accept-expansion"]) {
          expect([item.permission, action, await accepts(action, item.permission)]).toEqual([
            item.permission,
            action,
            (item.hostActions as readonly string[]).includes(action),
          ]);
        }
      }
      expect(JSON.stringify(await readPermissionRecords(install.db))).toBe(before);
    } finally {
      await install.close();
    }
  });

  it.each([
    "authenticated",
    "public",
  ] as const)("refuses to start fresh a permission its %s baseline would let everyone hold, offers only reactivation, and starts it fresh once narrowed to restricted", async (baseline) => {
    const install = await installation(`baseline_${baseline}`);
    try {
      const open = P("people.open");
      const lobby = P("people.lobby");
      await install.reconcile(
        [...core, ...people, declared(open, { baseline }), declared(lobby, { baseline })],
        "startup-1",
      );
      await install.reconcile([...core, ...people], "startup-open-gone");
      const returned = [...core, ...people, declared(open, { baseline })];
      const review = (observed: readonly ObservedPermission[]) =>
        createPermissionReview({
          db: install.db,
          installedModules: new Set(["people"]),
          observed,
          scopeTypeOwners: new Set(),
        });
      const snapshot = async () => JSON.stringify(await readPermissionRecords(install.db));
      const before = await snapshot();
      for (const dryRun of [true, false]) {
        expect(
          await recoveryCode(
            startFreshPermissionRecords(install.owner, {
              dryRun,
              observed: returned,
              permissionIds: [open],
            }),
          ),
        ).toBe("PERMISSION_RECOVERY_BASELINE");
      }
      // With an eligible permission alongside: the whole selection is refused.
      await withHolders(install);
      const both = [...core, ...people, declared(open, { baseline })];
      const beforeBoth = await snapshot();
      for (const dryRun of [true, false]) {
        expect(
          await recoveryCode(
            startFreshPermissionRecords(install.owner, {
              dryRun,
              observed: both,
              permissionIds: [READ, open],
            }),
          ),
        ).toBe("PERMISSION_RECOVERY_BASELINE");
      }
      expect(await snapshot()).toBe(beforeBoth);
      expect(
        await rows(
          install.runtime,
          "SELECT 1 FROM ekklesia_core_grant WHERE revoked_at IS NOT NULL",
        ),
      ).toEqual([]);
      expect(before).not.toBe(beforeBoth);
      const item = await review(returned).get(open);
      expect(item?.hostActions).toEqual(["reactivate"]);
      expect(item?.affects.baseline).toBe(baseline);

      // The installed software now declares it restricted: recovery would narrow it, so it may be
      // started fresh, and afterwards an Account with no source does not hold it.
      const narrowed = [...core, ...people, declared(open)];
      expect((await review(narrowed).get(open))?.hostActions).toEqual([
        "reactivate",
        "start-fresh",
      ]);
      await startFreshPermissionRecords(install.owner, {
        observed: narrowed,
        permissionIds: [open],
      });
      expect((await stateOf(install, open))?.approved.baseline).toBe("restricted");
      expect(await install.holds(ada, open)).toBe(false);
      // Even asked under the old baseline: the record's restricted one applies.
      expect(await install.holds(ada, open, undefined, baseline)).toBe(false);

      // Baseline access needs no source: the review counts none, and states the baseline apart.
      const lobbyDeclared = [...narrowed, declared(lobby, { baseline })];
      const none = { accounts: 0, assignments: 0, grants: 0, relationshipGrants: 0 };
      expect((await review(lobbyDeclared).get(lobby))?.affects).toMatchObject({
        accounts: 0,
        baseline,
        direct: none,
        indirect: none,
        references: { assignments: 0, grants: 0, relationshipGrants: 0 },
      });
      expect(await install.holds(ada, lobby, undefined, baseline)).toBe(false);
      await reactivatePermissionRecords(install.owner, {
        observed: lobbyDeclared,
        selection: { permissionIds: [lobby] },
      });
      expect(await install.holds(ada, lobby, undefined, baseline)).toBe(true);
    } finally {
      await install.close();
    }
  });
});
