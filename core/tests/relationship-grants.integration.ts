import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAuthenticatedPrincipal,
  type EkklesiaUserId,
  isModuleRelationshipGrantError,
  type ModuleDatabaseExecutor,
  type ModuleDatabaseQueryable,
  type ModuleDatabaseTransaction,
  type ModuleId,
  type ModuleRelationshipGrantRequest,
  type ModuleRelationshipGrants,
  type PermissionId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { Client, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { appendSecurityAuditRecordWith } from "../src/audit/index.js";
import {
  acceptPermissionExpansions,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createModuleRelationshipGrants,
  createPermissionReview,
  createRelationshipGrantWriter,
  isDelegableSource,
  normalizedSet,
  type ObservedPermission,
  reconcilePermissionRecords,
  recordInstalledScopeTypes,
  startFreshPermissionRecords,
} from "../src/authorization/index.js";
import {
  createValidatedPostgresPool,
  MODULE_POOL_CONNECTIONS,
  moduleLoginRoleName,
} from "../src/database/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  createFencedModuleDatabaseExecutor,
  createModuleDatabaseExecutor,
  runModuleDeliveryTransaction,
} from "../src/modules/index.js";
import { asAccountsCreatedBefore0024 } from "./support/legacy-accounts.js";
import {
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  moduleUrlFor,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * Relationship grants written in a module's own Database ABI transaction (ADR 0076 §4, ADR 0096),
 * against real PostgreSQL, on the module's own login (ADR 0153): what commits together, what rolls back together,
 * what is refused and how, what is a programming error, retries and concurrency, a record that cannot
 * be written, and the reviewed flag through the permission's lifecycle.
 */

const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const modulePrefixes = ["people_", "other_"];
const tracked = new Set<string>();
let counter = 0;

afterAll(async () => {
  for (const name of [...tracked]) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

const P = parsePermissionId;
const READ = P("people.records.read");
const EDIT = P("people.records.edit");
const NOTES = P("people.notes.read");
const OTHER_READ = P("other.things.read");
const ada = "u_ada" as EkklesiaUserId;
const sam = "u_sam" as EkklesiaUserId;
const lee = "u_lee" as EkklesiaUserId;
const TEAM = "people.team:youth";

function declared(
  permissionId: string,
  overrides: Partial<{ scopes: string[]; implies: string[]; relationshipGrantable: boolean }> = {},
): ObservedPermission {
  return {
    declaration: {
      baseline: "restricted",
      description: `${permissionId}.`,
      implies: normalizedSet(overrides.implies ?? []),
      moduleVersion: "1.0.0",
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

const people = (relationshipGrantable = true): readonly ObservedPermission[] => [
  declared(READ, { relationshipGrantable, scopes: ["people.team"] }),
  declared(EDIT, { implies: [READ], relationshipGrantable: true, scopes: ["people.team"] }),
  declared(NOTES),
];
const other = [declared(OTHER_READ, { relationshipGrantable: true })];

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

/** A fresh, fully migrated installation with the two modules' permissions recorded and their
 * relationship-grant declarations accepted, and a table of the module's own for its relationships. */
async function installation(label: string) {
  counter += 1;
  const name = `ekk_relgrant_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const url = (await createRestrictedDatabase(name, modulePrefixes)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-relationship-no-modules-"));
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
      privileges: privilegesFor(url, modulePrefixes),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
  await assertRestrictedRuntime(url);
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
  // The module's own table, as its migration would create it, with its login's rights.
  await owner.query(
    `CREATE TABLE people_membership (id text PRIMARY KEY, account text NOT NULL, team text NOT NULL)`,
  );
  await owner.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON people_membership TO "${moduleLoginRoleName(name, "people")}"`,
  );
  let starts = 0;
  const start = async (observed: readonly ObservedPermission[]) => {
    starts += 1;
    return reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: `startup-${starts}` },
      observed,
    });
  };
  const observed = [...core, ...people(), ...other];
  await start(observed);
  // A new permission's flag waits for the operator (ADR 0096 §7): accepted here, as a review would.
  await acceptPermissionExpansions(owner, {
    observed,
    permissionIds: [READ, EDIT, OTHER_READ],
  });

  const executors = new Map<string, ModuleDatabaseExecutor>();
  const pools = [pool];
  const executor = (moduleId: string) => {
    let found = executors.get(moduleId);
    if (found === undefined) {
      const own = createValidatedPostgresPool(moduleUrlFor(url, moduleId), {
        maxConnections: MODULE_POOL_CONNECTIONS,
      });
      pools.push(own);
      found = createModuleDatabaseExecutor(own.pool, { moduleId: moduleId as ModuleId });
      executors.set(moduleId, found);
    }
    return found;
  };
  const installedScopeTypes = new Set(["people.team"]);
  await recordInstalledScopeTypes(db, installedScopeTypes);
  // A short bound, so the `unavailable` path takes a moment; and Core's own, for concurrency.
  const hasty = createRelationshipGrantWriter({ access: "logins", lockTimeoutMs: 300 });
  const patient = createRelationshipGrantWriter({ access: "logins" });
  const grantsFor = (moduleId: string, writer = hasty): ModuleRelationshipGrants =>
    createModuleRelationshipGrants({ moduleId: moduleId as ModuleId, writer });
  const evaluator = createAuthorizationEvaluator({
    facts: createAuthorizationFactsReader(db),
    installedScopeTypes,
  });

  return {
    admin,
    close: async () => {
      await runtime.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await admin.end().catch(() => undefined);
      for (const each of pools) await each.close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    evaluator,
    db,
    executor,
    grantsFor,
    observed,
    owner,
    patient,
    runtime,
    start,
    url,
    /** Allowed for the Account, at the scope when one is given. */
    holds: async (user: EkklesiaUserId, permission: PermissionId, scope?: string) =>
      (
        await evaluator.authorize({
          baseline: "restricted",
          permission,
          principal: createAuthenticatedPrincipal(user),
          ...(scope === undefined ? {} : { scopes: [scope] }),
        })
      ).allowed,
    /** The module's relationship grants under its reference, revoked or not. */
    grantsUnder: (moduleId: string, sourceRef: string) =>
      rows<{
        id: string;
        user_id: string;
        permission_id: string;
        scope: string | null;
        created_by_actor_type: string;
        created_by_actor_id: string | null;
        revoked: boolean;
        revoked_by_actor_type: string | null;
        revoked_by_actor_id: string | null;
      }>(
        admin,
        `SELECT id, user_id, permission_id, scope, created_by_actor_type, created_by_actor_id,
                revoked_at IS NOT NULL AS revoked, revoked_by_actor_type, revoked_by_actor_id
           FROM ekklesia_core_grant
          WHERE source_kind = 'relationship' AND source_ref = $1 ORDER BY created_at, permission_id`,
        [`${moduleId}:${sourceRef}`],
      ),
    /** The relationship records, oldest first. */
    records: () =>
      rows<{
        action: string;
        actor_kind: string;
        actor_id: string | null;
        target_id: string | null;
        subject_account_id: string | null;
        permission_id: string | null;
        scope: string | null;
      }>(
        admin,
        `SELECT action, actor_kind, actor_id, target_id, subject_account_id, permission_id, scope
           FROM ekklesia_core_security_audit
          WHERE action LIKE 'grant.relationship.%' ORDER BY position`,
      ),
    unattributed: async () =>
      (
        await rows<{ n: number }>(
          admin,
          `SELECT count(*)::int AS n FROM ekklesia_core_security_audit
            WHERE action = 'database.change.unattributed'
              AND metadata ->> 'table' IN ('ekklesia_core_grant', 'ekklesia_core_permission_record')`,
        )
      )[0]?.n,
    memberships: async () =>
      (await rows<{ id: string }>(admin, "SELECT id FROM people_membership ORDER BY id")).map(
        (row) => row.id,
      ),
  };
}

type Install = Awaited<ReturnType<typeof installation>>;

/** The module's relationship and its grant, in one transaction, as the template does it. */
async function join(
  install: Install,
  grants: ModuleRelationshipGrants,
  input: { id: string; account: EkklesiaUserId; permission?: PermissionId; scope?: string },
) {
  return install.executor("people").transaction(async (tx) => {
    await tx.query({
      text: "INSERT INTO people_membership (id, account, team) VALUES ($1, $2, 'youth')",
      values: [input.id, input.account],
    });
    return grants.grant(tx, {
      account: input.account,
      permission: input.permission ?? READ,
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      sourceRef: `membership:${input.id}`,
    });
  });
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** The thrown error's code, checking it is the contract's sanitized error and carries nothing else. */
async function programmingError(run: () => Promise<unknown>): Promise<string | undefined> {
  const error = await caught(run);
  if (!isModuleRelationshipGrantError(error)) {
    return `not a relationship-grant error: ${String(error)}`;
  }
  expect(Object.keys(error).sort()).toEqual(["code", "name"]);
  expect((error as Error).stack).toBe(`${error.name}: ${error.message}`);
  expect(JSON.stringify({ ...error, message: error.message })).not.toMatch(/membership|SELECT|u_/u);
  return error.code;
}

/** Polls until another session waits on a lock, so a concurrency test orders its steps exactly. */
async function waitingOnLock(admin: Client, count = 1): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [found] = await rows<{ n: number }>(
      admin,
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()",
    );
    if ((found?.n ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("no session waited on a lock");
}

describe.sequential("relationship grants in the module's own transaction (ADR 0096)", () => {
  let install: Install;
  let grants: ModuleRelationshipGrants;

  it("prepares an installation whose module may grant its two permissions by relationship", async () => {
    install = await installation("main");
    grants = install.grantsFor("people");
    expect(await install.unattributed()).toBe(0);
  });

  it("commits the relationship, the grant, and its record together, with the module as actor and no source reference anywhere", async () => {
    expect(await join(install, grants, { account: ada, id: "1", scope: TEAM })).toEqual({
      created: true,
      outcome: "granted",
    });
    expect(await install.memberships()).toEqual(["1"]);
    const [grant] = await install.grantsUnder("people", "membership:1");
    expect(grant).toMatchObject({
      created_by_actor_id: "people",
      created_by_actor_type: "module",
      permission_id: READ,
      revoked: false,
      scope: TEAM,
      user_id: ada,
    });
    expect(await install.records()).toEqual([
      {
        action: "grant.relationship.create",
        actor_id: "people",
        actor_kind: "module",
        permission_id: READ,
        scope: TEAM,
        subject_account_id: ada,
        target_id: grant?.id,
      },
    ]);
    // The capture accepted it as described, and the module's reference is in no record.
    expect(await install.unattributed()).toBe(0);
    const [leaked] = await rows<{ n: number }>(
      install.admin,
      `SELECT count(*)::int AS n FROM ekklesia_core_security_audit AS a
        WHERE row_to_json(a)::text LIKE '%membership:1%'`,
    );
    expect(leaked?.n).toBe(0);
    // It authorizes, at its scope only, and its explanation names no reference.
    expect(await install.holds(ada, READ, TEAM)).toBe(true);
    expect(await install.holds(ada, READ, "people.team:other")).toBe(false);
    const explanation = await install.evaluator.explain({
      baseline: "restricted",
      permission: READ,
      principal: createAuthenticatedPrincipal(ada),
      scopes: [TEAM],
    });
    expect(explanation.sources).toEqual([
      { expiresAt: null, grantId: grant?.id, kind: "relationship-grant", scope: TEAM },
    ]);
  });

  it("is idempotent: a retry finds the effective grant and writes nothing", async () => {
    const before = await install.records();
    const retry = await install.executor("people").transaction((tx) =>
      grants.grant(tx, {
        account: ada,
        permission: READ,
        scope: TEAM,
        sourceRef: "membership:1",
      }),
    );
    expect(retry).toEqual({ created: false, outcome: "granted" });
    expect(await install.grantsUnder("people", "membership:1")).toHaveLength(1);
    expect(await install.records()).toEqual(before);
  });

  it("changes nobody's access while a change of modules is not decided, and then does (ADR 0143 §6)", async () => {
    const apart = await installation("held");
    const now = apart.grantsFor("people");
    await join(apart, now, { account: ada, id: "1", scope: TEAM });
    let allow: () => void = () => undefined;
    const allowed = new Promise<void>((resolve) => {
      allow = resolve;
    });
    const untilChangeable = vi.fn(() => allowed);
    const held = createModuleRelationshipGrants({
      moduleId: "people" as ModuleId,
      untilChangeable,
      writer: apart.patient,
    });
    const granted = join(apart, held, { account: sam, id: "2", scope: TEAM });
    const revoked = apart
      .executor("people")
      .transaction((tx) => held.revoke(tx, { sourceRef: "membership:1" }));
    await vi.waitFor(() => expect(untilChangeable).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await apart.grantsUnder("people", "membership:2")).toEqual([]);
    expect(await apart.holds(ada, READ, TEAM)).toBe(true);

    allow();
    expect(await granted).toEqual({ created: true, outcome: "granted" });
    expect(await revoked).toEqual({ outcome: "revoked", revoked: 1 });
    expect(await apart.holds(sam, READ, TEAM)).toBe(true);
    expect(await apart.holds(ada, READ, TEAM)).toBe(false);
    await apart.close();
  });

  it("rolls the grant and its record back with the module's transaction", async () => {
    const before = await install.records();
    const failure = new Error("the module changed its mind");
    const error = await caught(() =>
      install.executor("people").transaction(async (tx) => {
        await tx.query({
          text: "INSERT INTO people_membership (id, account, team) VALUES ('2', $1, 'youth')",
          values: [sam],
        });
        expect(
          await grants.grant(tx, { account: sam, permission: READ, sourceRef: "membership:2" }),
        ).toEqual({ created: true, outcome: "granted" });
        throw failure;
      }),
    );
    expect(error).toBe(failure);
    expect(await install.memberships()).toEqual(["1"]);
    expect(await install.grantsUnder("people", "membership:2")).toEqual([]);
    expect(await install.records()).toEqual(before);
    expect(await install.unattributed()).toBe(0);
  });

  it("follows the module's savepoint: undone with it, or kept with it", async () => {
    const before = await install.records();
    await install.executor("people").transaction(async (tx) => {
      await tx.query({
        text: "INSERT INTO people_membership (id, account, team) VALUES ('3', $1, 'youth')",
        values: [sam],
      });
      await caught(() =>
        tx.savepoint(async (savepoint) => {
          await grants.grant(savepoint, {
            account: sam,
            permission: READ,
            sourceRef: "membership:3",
          });
          throw new Error("undo the savepoint");
        }),
      );
      await tx.savepoint((savepoint) =>
        grants.grant(savepoint, { account: sam, permission: EDIT, sourceRef: "membership:3" }),
      );
    });
    expect(await install.memberships()).toEqual(["1", "3"]);
    expect(
      (await install.grantsUnder("people", "membership:3")).map((row) => row.permission_id),
    ).toEqual([EDIT]);
    expect((await install.records()).length).toBe(before.length + 1);
    expect(await install.unattributed()).toBe(0);
  });

  it("refuses by rule, writing nothing, and leaves the module's transaction for it to commit", async () => {
    const before = await install.records();
    const results = await install.executor("people").transaction(async (tx) => {
      await tx.query({
        text: "INSERT INTO people_membership (id, account, team) VALUES ('4', $1, 'youth')",
        values: [lee],
      });
      const attempt = (request: Partial<ModuleRelationshipGrantRequest>) =>
        grants.grant(tx, { account: lee, permission: READ, sourceRef: "membership:4", ...request });
      return [
        // Its own, recorded, but never declared relationship-grantable.
        await attempt({ permission: NOTES }),
        // Its own namespace, but recorded nowhere: no record is no approval.
        await attempt({ permission: P("people.unknown.read") }),
        // A type the permission does not accept, no type, no identifier, and too long a scope.
        await attempt({ scope: "other.type:1" }),
        await attempt({ scope: "untyped" }),
        await attempt({ scope: "people.team:" }),
        await attempt({ scope: `people.team:${"x".repeat(200)}` }),
        await attempt({ account: "u_nobody" }),
        // And a grant that is allowed, in the same transaction, after all of those.
        await attempt({}),
      ];
    });
    expect(results).toEqual([
      { outcome: "refused", reason: "not-relationship-grantable" },
      { outcome: "refused", reason: "not-relationship-grantable" },
      { outcome: "refused", reason: "scope-not-accepted" },
      { outcome: "refused", reason: "scope-not-accepted" },
      { outcome: "refused", reason: "scope-not-accepted" },
      { outcome: "refused", reason: "scope-not-accepted" },
      { outcome: "refused", reason: "account-not-found" },
      { created: true, outcome: "granted" },
    ]);
    expect(await install.memberships()).toEqual(["1", "3", "4"]);
    expect(await install.grantsUnder("people", "membership:4")).toHaveLength(1);
    expect((await install.records()).length).toBe(before.length + 1);
  });

  it("throws a sanitized programming error for a malformed request or another module's permission, sending nothing", async () => {
    const codes: (string | undefined)[] = [];
    await install.executor("people").transaction(async (tx) => {
      const grant = (request: unknown) =>
        programmingError(() => grants.grant(tx, request as ModuleRelationshipGrantRequest));
      const valid = { account: ada, permission: READ, sourceRef: "membership:5" };
      for (const request of [
        { ...valid, permission: OTHER_READ },
        { ...valid, permission: "core.authorization.grants.manage" },
        { ...valid, permission: "People.Records" },
        { ...valid, sourceRef: "" },
        { ...valid, sourceRef: " membership:5" },
        { ...valid, sourceRef: "membership:\n5" },
        { ...valid, sourceRef: "m".repeat(129) },
        { ...valid, sourceRef: 5 },
        // Outside the Account identifier contract (ADR 0100). A leading space is not: since 273b
        // ` u_ada` is its own, different Account, never u_ada.
        { ...valid, account: `${ada}${String.fromCharCode(0)}` },
        { ...valid, account: "" },
        { ...valid, scope: ` ${TEAM}` },
        { ...valid, extra: true },
        null,
        "membership:5",
      ]) {
        codes.push(await grant(request));
      }
      for (const request of [
        { permission: OTHER_READ, sourceRef: "membership:5" },
        { sourceRef: "" },
        { sourceRef: "membership:5", account: ada },
      ]) {
        codes.push(
          await programmingError(() => grants.revoke(tx, request as { sourceRef: string })),
        );
      }
      // Nothing was sent: the transaction is as it was, and commits.
      await tx.query({
        text: "INSERT INTO people_membership (id, account, team) VALUES ('5', $1, 'youth')",
        values: [ada],
      });
    });
    expect(new Set(codes)).toEqual(new Set(["MODULE_RELATIONSHIP_GRANT_REQUEST_INVALID"]));
    expect(codes).toHaveLength(17);
    expect(await install.memberships()).toContain("5");
    expect(await install.grantsUnder("people", "membership:5")).toEqual([]);
  });

  it("refuses anything but the module's own open, idle, read-committed read-write transaction", async () => {
    const request = { account: ada, permission: READ, sourceRef: "membership:6" };
    const invalid = (transaction: unknown) =>
      programmingError(() => grants.grant(transaction as ModuleDatabaseQueryable, request));
    const module = install.executor("people");
    const codes: (string | undefined)[] = [];
    // The executor itself, a fabricated one, and another module's transaction.
    codes.push(await invalid(module));
    codes.push(await invalid({ abiVersion: 1, query: async () => ({ rows: [] }) }));
    codes.push(await invalid(null));
    await install.executor("other").transaction(async (tx) => {
      codes.push(await invalid(tx));
    });
    // A transaction that has finished.
    let finished: unknown;
    await module.transaction((tx) => {
      finished = tx;
    });
    codes.push(await invalid(finished));
    // Isolation Core's writes are not sound in, and a read-only one.
    for (const options of [
      { isolation: "repeatable read" },
      { isolation: "serializable" },
      { readOnly: true },
    ] as const) {
      await module.transaction(async (tx) => {
        codes.push(await invalid(tx));
      }, options);
    }
    // Busy: a statement of the module's in flight, or a savepoint of its open, through it.
    await module.transaction(async (tx) => {
      const sleeping = tx.query({ text: "SELECT pg_sleep(0.1)" });
      codes.push(await invalid(tx));
      await sleeping;
      await tx.savepoint(async () => {
        codes.push(await invalid(tx));
      });
    });
    // A fenced executor's own (each statement its own transaction); its transactions are fine.
    const fenced = createFencedModuleDatabaseExecutor(module, { fence: async () => undefined });
    codes.push(await invalid(fenced.executor));
    expect(new Set(codes)).toEqual(new Set(["MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID"]));
    expect(codes).toHaveLength(11);
    expect(await install.grantsUnder("people", "membership:6")).toEqual([]);
    expect(await fenced.executor.transaction((tx) => grants.grant(tx, request))).toEqual({
      created: true,
      outcome: "granted",
    });
    fenced.close();

    // A transaction an earlier failed statement aborted: Core's savepoint cannot open in it.
    const aborted = await caught(() =>
      module.transaction(async (tx) => {
        await caught(() => tx.query({ text: "SELECT 1 / 0" }));
        codes.push(await invalid(tx));
      }),
    );
    expect(codes.at(-1)).toBe("MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID");
    expect(aborted).toMatchObject({ code: "MODULE_DATABASE_TRANSACTION_FAILED" });

    // A forgotten await: the module's transaction rolls back, the grant with it.
    const forgotten = await caught(() =>
      module.transaction((tx) => {
        void grants.grant(tx, { ...request, sourceRef: "membership:7" }).catch(() => undefined);
      }),
    );
    expect(forgotten).toMatchObject({ code: "MODULE_DATABASE_SCOPE_WORK_OUTSTANDING" });
    expect(await install.grantsUnder("people", "membership:7")).toEqual([]);
  });

  it("judges the transaction's actual isolation and access mode, whatever began it", async () => {
    const module = install.executor("people");
    const attempt = (ref: string) => (tx: ModuleDatabaseQueryable) =>
      grants.grant(tx, { account: ada, permission: READ, sourceRef: ref });
    const refused: (string | undefined)[] = [];
    /** A transaction begun as given, whose first statement changes its settings in SQL. */
    const changed = async (
      sql: string,
      ref: string,
      options?: Parameters<typeof module.transaction>[1],
    ) =>
      module.transaction(async (tx) => {
        await tx.query({ text: sql });
        refused.push(await programmingError(() => attempt(ref)(tx)));
        // Nothing of Core's was kept, and the module's transaction is still usable.
        return (await tx.query({ text: "SELECT 1 AS usable" })).rows[0];
      }, options);
    // Begun read committed and read-write, then changed in SQL: refused.
    for (const [sql, ref] of [
      ["SET TRANSACTION ISOLATION LEVEL REPEATABLE READ", "settings:1"],
      ["SET TRANSACTION ISOLATION LEVEL SERIALIZABLE", "settings:2"],
      ["SET LOCAL transaction_isolation TO 'repeatable read'", "settings:3"],
      ["SET TRANSACTION READ ONLY", "settings:4"],
      ["SET LOCAL transaction_read_only TO on", "settings:5"],
    ] as const) {
      expect(await changed(sql, ref)).toEqual({ usable: 1 });
    }
    // Made read-only inside the module's own savepoint, then asked through that savepoint.
    await module.transaction(async (tx) => {
      await tx.savepoint(async (savepoint) => {
        await savepoint.query({ text: "SET TRANSACTION READ ONLY" });
        refused.push(await programmingError(() => attempt("settings:6")(savepoint)));
      });
    });
    // An account event handler's transaction, changed the same way.
    await runModuleDeliveryTransaction(module, {
      complete: async () => undefined,
      deadlineMs: 10_000,
      work: async (tx) => {
        await tx.query({ text: "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE" });
        refused.push(await programmingError(() => attempt("settings:7")(tx)));
      },
    });
    expect(refused).toEqual(Array(7).fill("MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID"));
    for (let n = 1; n <= 7; n += 1) {
      expect(await install.grantsUnder("people", `settings:${n}`)).toEqual([]);
    }
    // Begun otherwise, then made read committed and read-write in SQL: what it is, not how it
    // began, decides.
    expect(
      await module.transaction(
        async (tx) => {
          await tx.query({ text: "SET TRANSACTION ISOLATION LEVEL READ COMMITTED" });
          return attempt("settings:8")(tx);
        },
        { isolation: "repeatable read" },
      ),
    ).toEqual({ created: true, outcome: "granted" });
    expect(
      await module.transaction(
        async (tx) => {
          await tx.query({ text: "SET TRANSACTION READ WRITE" });
          return attempt("settings:9")(tx);
        },
        { readOnly: true },
      ),
    ).toEqual({ created: true, outcome: "granted" });
  });

  it("commits with an account event handler's acknowledgement, or not at all", async () => {
    const module = install.executor("people");
    const delivered = await runModuleDeliveryTransaction(module, {
      complete: async () => undefined,
      deadlineMs: 10_000,
      work: (tx) => grants.grant(tx, { account: lee, permission: READ, sourceRef: "event:1" }),
    });
    expect(delivered).toEqual({ created: true, outcome: "granted" });
    expect(await install.grantsUnder("people", "event:1")).toHaveLength(1);
    const failed = await caught(() =>
      runModuleDeliveryTransaction(module, {
        complete: async () => {
          throw new Error("the acknowledgement failed");
        },
        deadlineMs: 10_000,
        work: (tx) => grants.grant(tx, { account: lee, permission: READ, sourceRef: "event:2" }),
      }),
    );
    expect(failed).toBeInstanceOf(Error);
    expect(await install.grantsUnder("people", "event:2")).toEqual([]);
    expect(await install.unattributed()).toBe(0);
  });

  it("revokes exactly the module's own grants under a reference, each with its record, and nothing of another module's", async () => {
    const otherGrants = install.grantsFor("other");
    // Another module, the same reference: its own grant, under its own namespace.
    expect(
      await install.executor("other").transaction((tx) =>
        otherGrants.grant(tx, {
          account: ada,
          permission: OTHER_READ,
          sourceRef: "membership:1",
        }),
      ),
    ).toEqual({ created: true, outcome: "granted" });
    // Two permissions under one reference.
    expect(
      await install
        .executor("people")
        .transaction(async (tx) => [
          await grants.grant(tx, { account: sam, permission: READ, sourceRef: "membership:8" }),
          await grants.grant(tx, { account: sam, permission: EDIT, sourceRef: "membership:8" }),
        ]),
    ).toEqual([
      { created: true, outcome: "granted" },
      { created: true, outcome: "granted" },
    ]);
    const before = (await install.records()).length;
    const module = install.executor("people");
    expect(
      await module.transaction((tx) =>
        grants.revoke(tx, { permission: EDIT, sourceRef: "membership:8" }),
      ),
    ).toEqual({ outcome: "revoked", revoked: 1 });
    expect(
      await module.transaction((tx) => grants.revoke(tx, { sourceRef: "membership:8" })),
    ).toEqual({ outcome: "revoked", revoked: 1 });
    expect(
      await module.transaction((tx) => grants.revoke(tx, { sourceRef: "membership:8" })),
    ).toEqual({ outcome: "revoked", revoked: 0 });
    expect(
      (await install.grantsUnder("people", "membership:8")).map((row) => [
        row.permission_id,
        row.revoked,
        row.revoked_by_actor_type,
        row.revoked_by_actor_id,
      ]),
    ).toEqual([
      // One transaction's grants share its time: by permission, then.
      [EDIT, true, "module", "people"],
      [READ, true, "module", "people"],
    ]);
    const records = await install.records();
    expect(records.slice(before).map((row) => [row.action, row.actor_kind, row.actor_id])).toEqual([
      ["grant.relationship.revoke", "module", "people"],
      ["grant.relationship.revoke", "module", "people"],
    ]);
    // The other module's grant under the same reference stands, and it cannot reach people's.
    expect(
      await install
        .executor("other")
        .transaction((tx) => otherGrants.revoke(tx, { sourceRef: "membership:3" })),
    ).toEqual({ outcome: "revoked", revoked: 0 });
    expect(await install.grantsUnder("people", "membership:3")).toMatchObject([{ revoked: false }]);
    expect(await install.grantsUnder("other", "membership:1")).toMatchObject([{ revoked: false }]);
    expect(await install.unattributed()).toBe(0);
  });

  it("never makes a relationship grant delegable, even through implication", async () => {
    // Sam holds EDIT by relationship (membership:3), which implies READ.
    const explanation = await install.evaluator.explain({
      baseline: "restricted",
      permission: READ,
      principal: createAuthenticatedPrincipal(sam),
    });
    expect(explanation.allowed).toBe(true);
    expect(explanation.sources.map((source) => [source.kind, source.includedBy])).toEqual([
      ["relationship-grant", EDIT],
    ]);
    expect(explanation.sources.every((source) => !isDelegableSource(source))).toBe(true);
  });

  it("serializes one relationship: a concurrent grant finds the first, and a revocation waits for it", async () => {
    const grants = install.grantsFor("people", install.patient);
    const module = install.executor("people");
    const request = { account: lee, permission: READ, sourceRef: "race:1" };
    /** Runs `first` in a transaction that stays open, holding its locks, until `second`, started
     * meanwhile, is seen waiting on one of them; then lets it commit. */
    const race = async <A, B>(
      first: (tx: ModuleDatabaseTransaction) => Promise<A>,
      second: () => Promise<B>,
    ): Promise<[A, B]> => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let ran!: () => void;
      const firstRan = new Promise<void>((resolve) => {
        ran = resolve;
      });
      const one = module.transaction(async (tx) => {
        const result = await first(tx);
        ran();
        await held;
        return result;
      });
      await firstRan;
      const two = second();
      await waitingOnLock(install.admin);
      release();
      return [await one, await two];
    };
    // A grant waits for a concurrent equivalent grant, and finds it.
    expect(
      await race(
        (tx) => grants.grant(tx, request),
        () => module.transaction((tx) => grants.grant(tx, request)),
      ),
    ).toEqual([
      { created: true, outcome: "granted" },
      { created: false, outcome: "granted" },
    ]);
    // A revocation of the reference waits for a concurrent grant under it, and revokes it too.
    expect(
      await race(
        (tx) => grants.grant(tx, { ...request, permission: EDIT }),
        () => module.transaction((tx) => grants.revoke(tx, { sourceRef: "race:1" })),
      ),
    ).toEqual([
      { created: true, outcome: "granted" },
      { outcome: "revoked", revoked: 2 },
    ]);
    expect(await install.grantsUnder("people", "race:1")).toMatchObject([
      { permission_id: READ, revoked: true },
      { permission_id: EDIT, revoked: true },
    ]);
  });

  it("is unavailable when a lock is not had in time, keeping nothing, and the worked example rolls the removal back", async () => {
    const module = install.executor("people");
    // An operator's recovery holds the record table.
    const holder = await connect(ownerUrlFor(install.url));
    try {
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE ekklesia_core_permission_record IN SHARE ROW EXCLUSIVE MODE");
      const result = await module.transaction(async (tx) => {
        await tx.query({ text: "SET LOCAL lock_timeout = '4321ms'" });
        const outcome = await grants.grant(tx, {
          account: lee,
          permission: READ,
          sourceRef: "membership:9",
        });
        // Core's bound was its own: the module's setting is as it left it.
        const shown = await tx.query({ text: "SHOW lock_timeout" });
        return { outcome, shown: shown.rows[0] };
      });
      expect(result).toEqual({
        outcome: { outcome: "unavailable" },
        shown: { lock_timeout: "4321ms" },
      });
      await holder.query("ROLLBACK");
    } finally {
      await holder.end().catch(() => undefined);
    }
    expect(await install.grantsUnder("people", "membership:9")).toEqual([]);

    // The worked example: removing membership 1 revokes its grant, and is rolled back when the
    // revocation cannot complete, so the access never outlives the relationship.
    const remove = (id: string) =>
      module.transaction(async (tx) => {
        await tx.query({ text: "DELETE FROM people_membership WHERE id = $1", values: [id] });
        const revoked = await grants.revoke(tx, { sourceRef: `membership:${id}` });
        if (revoked.outcome !== "revoked") {
          throw new Error("The membership's access could not be removed; nothing was changed.");
        }
        return revoked;
      });
    const lock = await connect(install.url);
    try {
      await lock.query("BEGIN");
      await lock.query(
        `SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
           'ekklesia.relationship-source'::text, 'people:membership:1'::text)::text, 0))`,
      );
      expect(await caught(() => remove("1"))).toBeInstanceOf(Error);
      expect(await install.memberships()).toContain("1");
      expect(await install.grantsUnder("people", "membership:1")).toMatchObject([
        { revoked: false },
      ]);
      await lock.query("ROLLBACK");
    } finally {
      await lock.end().catch(() => undefined);
    }
    expect(await remove("1")).toEqual({ outcome: "revoked", revoked: 1 });
    expect(await install.memberships()).not.toContain("1");
    expect(await install.grantsUnder("people", "membership:1")).toMatchObject([
      { revoked: true, revoked_by_actor_id: "people", revoked_by_actor_type: "module" },
    ]);
  });

  it("fails, keeping nothing of Core's, when the grant's record cannot be written", async () => {
    // A temporary trigger makes the record's insert fail after the grant's own insert, in the same
    // savepoint. The trigger is DDL, so the owner role creates and removes it.
    await install.owner.query(
      `CREATE FUNCTION ekklesia_test_break_relationship_record() RETURNS trigger AS $$
         BEGIN NEW.action := 'NOT A VALID ACTION'; RETURN NEW; END;
       $$ LANGUAGE plpgsql`,
    );
    await install.owner.query(
      `CREATE TRIGGER ekklesia_test_break_relationship_record_trigger
         BEFORE INSERT ON "ekklesia_core_security_audit"
         FOR EACH ROW WHEN (NEW.action = 'grant.relationship.create')
         EXECUTE FUNCTION ekklesia_test_break_relationship_record()`,
    );
    const before = await install.records();
    let left: unknown;
    let codeOf: string | undefined;
    try {
      await install.executor("people").transaction(async (tx) => {
        await tx.query({
          text: "INSERT INTO people_membership (id, account, team) VALUES ('10', $1, 'youth')",
          values: [lee],
        });
        codeOf = await programmingError(() =>
          grants.grant(tx, { account: lee, permission: READ, sourceRef: "membership:10" }),
        );
        // Inside the module's own transaction, nothing of Core's remains to take back.
        left = await grants.revoke(tx, { sourceRef: "membership:10" });
        // The module chooses: here it keeps its own work, which the guide says not to do for a
        // relationship that needs the grant.
      });
    } finally {
      await install.owner.query(
        `DROP TRIGGER ekklesia_test_break_relationship_record_trigger ON "ekklesia_core_security_audit"`,
      );
      await install.owner.query("DROP FUNCTION ekklesia_test_break_relationship_record()");
    }
    expect(codeOf).toBe("MODULE_RELATIONSHIP_GRANT_FAILED");
    expect(left).toEqual({ outcome: "revoked", revoked: 0 });
    expect(await install.memberships()).toContain("10");
    expect(await install.grantsUnder("people", "membership:10")).toEqual([]);
    expect(await install.records()).toEqual(before);
    expect(await install.unattributed()).toBe(0);
  });

  it("fails, revoking nothing, when a revocation's record cannot be written; the module rolls the removal back", async () => {
    await install.owner.query(
      `CREATE FUNCTION ekklesia_test_break_relationship_revoke() RETURNS trigger AS $$
         BEGIN NEW.action := 'NOT A VALID ACTION'; RETURN NEW; END;
       $$ LANGUAGE plpgsql`,
    );
    await install.owner.query(
      `CREATE TRIGGER ekklesia_test_break_relationship_revoke_trigger
         BEFORE INSERT ON "ekklesia_core_security_audit"
         FOR EACH ROW WHEN (NEW.action = 'grant.relationship.revoke')
         EXECUTE FUNCTION ekklesia_test_break_relationship_revoke()`,
    );
    const before = await install.records();
    let codeOf: string | undefined;
    try {
      const error = await caught(() =>
        install.executor("people").transaction(async (tx) => {
          await tx.query({ text: "DELETE FROM people_membership WHERE id = '3'" });
          codeOf = await programmingError(() => grants.revoke(tx, { sourceRef: "membership:3" }));
          throw new Error("The membership's access could not be removed; nothing was changed.");
        }),
      );
      expect(error).toBeInstanceOf(Error);
    } finally {
      await install.owner.query(
        `DROP TRIGGER ekklesia_test_break_relationship_revoke_trigger ON "ekklesia_core_security_audit"`,
      );
      await install.owner.query("DROP FUNCTION ekklesia_test_break_relationship_revoke()");
    }
    expect(codeOf).toBe("MODULE_RELATIONSHIP_GRANT_FAILED");
    expect(await install.memberships()).toContain("3");
    expect(await install.grantsUnder("people", "membership:3")).toMatchObject([{ revoked: false }]);
    expect(await install.records()).toEqual(before);
  });

  it("leaves the module's own lock_timeout as it set it, after a grant and a revocation", async () => {
    const shown = await install.executor("people").transaction(async (tx) => {
      await tx.query({ text: "SET LOCAL lock_timeout = '2345ms'" });
      const granted = await grants.grant(tx, {
        account: lee,
        permission: READ,
        sourceRef: "timeout:1",
      });
      const afterGrant = (await tx.query({ text: "SHOW lock_timeout" })).rows[0];
      const revoked = await grants.revoke(tx, { sourceRef: "timeout:1" });
      const afterRevoke = (await tx.query({ text: "SHOW lock_timeout" })).rows[0];
      return { afterGrant, afterRevoke, granted, revoked };
    });
    expect(shown).toEqual({
      afterGrant: { lock_timeout: "2345ms" },
      afterRevoke: { lock_timeout: "2345ms" },
      granted: { created: true, outcome: "granted" },
      revoked: { outcome: "revoked", revoked: 1 },
    });
  });

  it("grants and revokes by relationship for exactly the Account named, an identifier the old contract trimmed included, never the trimmed Account, each recorded (ADR 0100 step 273b, #267)", async () => {
    // U+00A0 followed by u_ada: the contract before 273b trimmed it to u_ada. Before #267 the grant's
    // record named a subject the writer refused, so the module's call failed and nothing was granted.
    const lookalike = `${String.fromCodePoint(0xa0)}${ada}` as EkklesiaUserId;
    // An Account an earlier release created: outside migration 0024's creation rule.
    await asAccountsCreatedBefore0024(install.owner, (client) =>
      client.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Lookalike', 'lookalike@example.test', true, now(), now())`,
        [lookalike],
      ),
    );
    const before = await install.records();
    const adaBefore = await install.holds(ada, READ, "people.team:lookalike");
    const granted = await install.executor("people").transaction(async (tx) => {
      await tx.query({
        text: "INSERT INTO people_membership (id, account, team) VALUES ('20', $1, 'youth')",
        values: [lookalike],
      });
      return grants.grant(tx, {
        account: lookalike,
        permission: READ,
        scope: "people.team:lookalike",
        sourceRef: "membership:20",
      });
    });
    expect(granted).toEqual({ created: true, outcome: "granted" });
    const [grant] = await install.grantsUnder("people", "membership:20");
    expect(grant).toMatchObject({ revoked: false, user_id: lookalike });
    expect(await install.holds(lookalike, READ, "people.team:lookalike")).toBe(true);
    expect(await install.holds(ada, READ, "people.team:lookalike")).toBe(adaBefore);
    const revoked = await install
      .executor("people")
      .transaction((tx) => grants.revoke(tx, { sourceRef: "membership:20" }));
    expect(revoked).toEqual({ outcome: "revoked", revoked: 1 });
    expect(await install.holds(lookalike, READ, "people.team:lookalike")).toBe(false);
    expect((await install.records()).slice(before.length)).toEqual([
      {
        action: "grant.relationship.create",
        actor_id: "people",
        actor_kind: "module",
        permission_id: READ,
        scope: "people.team:lookalike",
        subject_account_id: lookalike,
        target_id: grant?.id,
      },
      {
        action: "grant.relationship.revoke",
        actor_id: "people",
        actor_kind: "module",
        permission_id: READ,
        scope: "people.team:lookalike",
        subject_account_id: lookalike,
        target_id: grant?.id,
      },
    ]);
    // Never u_ada's: no grant under that scope names it.
    const named = await rows<{ user_id: string }>(
      install.admin,
      "SELECT DISTINCT user_id FROM ekklesia_core_grant WHERE scope = 'people.team:lookalike'",
    );
    expect(named).toEqual([{ user_id: lookalike }]);
    expect(await install.unattributed()).toBe(0);
  });

  it("closes", async () => {
    await install.close();
  });
});

describe.sequential("the capture describes a relationship grant only by its own module's record (migration 0023)", () => {
  it("leaves every change unattributed that no matching record describes", async () => {
    const install = await installation("capture");
    try {
      const client = install.runtime;
      /** One transaction: `write` changes a row, then each record is appended as Core appends it. */
      const forge = async (
        write: () => Promise<string>,
        records: (
          grantId: string,
        ) => readonly Parameters<typeof appendSecurityAuditRecordWith>[1][],
      ): Promise<string> => {
        await client.query("BEGIN");
        const grantId = await write();
        for (const record of records(grantId)) {
          await appendSecurityAuditRecordWith(client, record);
        }
        await client.query("COMMIT");
        return grantId;
      };
      const insert = async (
        sourceKind: string,
        sourceRef: string | null,
        actor: [string, string | null],
      ) =>
        (
          await client.query<{ id: string }>(
            `INSERT INTO ekklesia_core_grant
               (user_id, permission_id, source_kind, source_ref, created_by_actor_type, created_by_actor_id)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [ada, READ, sourceKind, sourceRef, actor[0], actor[1]],
          )
        ).rows[0]?.id as string;
      const created =
        (module: string, action = "grant.relationship.create") =>
        (target: string) => [
          {
            action: action as "grant.relationship.create",
            actor: { id: module, kind: "module" as const },
            permissionId: READ,
            subjectAccountId: ada,
            targetId: target,
          },
        ];
      const unattributedKeys = async () =>
        (
          await rows<{ key: string }>(
            install.admin,
            `SELECT metadata ->> 'key' AS key FROM ekklesia_core_security_audit
              WHERE action = 'database.change.unattributed' AND metadata ->> 'table' = 'ekklesia_core_grant'`,
          )
        ).map((row) => row.key);
      const expected: string[] = [];

      // The control: the module's own row, its own record. Described.
      const own = await forge(
        () => insert("relationship", "people:m:1", ["module", "people"]),
        created("people"),
      );
      // An explicit grant "described" by a relationship record: not described.
      expected.push(
        await forge(() => insert("explicit", null, ["system", null]), created("people")),
      );
      // Another module's record for people's row.
      expected.push(
        await forge(
          () => insert("relationship", "people:m:2", ["module", "people"]),
          created("other"),
        ),
      );
      // The row's actor is not the module its reference names.
      expected.push(
        await forge(
          () => insert("relationship", "people:m:3", ["module", "other"]),
          created("people"),
        ),
      );
      // An explicit grant's action, recorded by the system, for a relationship row.
      expected.push(
        await forge(
          () => insert("relationship", "people:m:4", ["module", "people"]),
          (target) => [
            {
              action: "grant.create",
              actor: { kind: "system" },
              permissionId: READ,
              subjectAccountId: ada,
              targetId: target,
            },
          ],
        ),
      );
      // A revocation by the module's record, of a row it revokes as itself: described. One that
      // also changes the scope: not. One recorded as another module: not.
      const revoke = (grantId: string, set: string, module: string) =>
        forge(
          async () => {
            await client.query(
              `UPDATE ekklesia_core_grant SET revoked_at = now(), revoked_by_actor_type = 'module',
                      revoked_by_actor_id = $2${set} WHERE id = $1`,
              [grantId, "people"],
            );
            return grantId;
          },
          created(module, "grant.relationship.revoke"),
        );
      const second = await forge(
        () => insert("relationship", "people:m:5", ["module", "people"]),
        created("people"),
      );
      const third = await forge(
        () => insert("relationship", "people:m:6", ["module", "people"]),
        created("people"),
      );
      await revoke(own, "", "people");
      expected.push(await revoke(second, ", scope = 'people.team:x'", "people"));
      expected.push(await revoke(third, "", "other"));

      expect((await unattributedKeys()).sort()).toEqual([...expected].sort());
      expect(await unattributedKeys()).not.toContain(own);
    } finally {
      await install.close();
    }
  });
});

describe.sequential("a permission's registration never approves relationship grants (migration 0023)", () => {
  it("describes a registration only when it holds the flag pending, never when it approves it", async () => {
    const install = await installation("registration");
    try {
      const client = install.runtime;
      /** One registration, as a start writes it, with its permission.registered record. */
      const register = async (permissionId: string, approved: boolean, pending: boolean | null) => {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO ekklesia_core_permission_record
             (permission_id, module_id, state, approved_baseline, approved_scopes, approved_implies,
              approved_description, approved_module_version, approved_relationship_grantable,
              pending_baseline, pending_scopes, pending_implies, pending_description,
              pending_module_version, pending_relationship_grantable)
           VALUES ($1, 'people', 'active', 'restricted', '{}', '{}', 'Forged.', '1.0.0', $2,
                   $3, $4, $5, $6, $7, $8)`,
          pending === null
            ? [permissionId, approved, null, null, null, null, null, null]
            : [permissionId, approved, "restricted", "{}", "{}", "Forged.", "1.0.0", pending],
        );
        await appendSecurityAuditRecordWith(client, {
          action: "permission.registered",
          actor: { kind: "system" },
          metadata: { moduleId: "people" },
          permissionId,
          targetId: permissionId,
        });
        await client.query("COMMIT");
      };
      const unattributedKeys = async () =>
        (
          await rows<{ key: string }>(
            install.admin,
            `SELECT metadata ->> 'key' AS key FROM ekklesia_core_security_audit
              WHERE action = 'database.change.unattributed'
                AND metadata ->> 'table' = 'ekklesia_core_permission_record'`,
          )
        ).map((row) => row.key);
      // Held, as Core registers a new permission that declares the flag: described.
      await register("people.held.read", false, true);
      // Neither declared nor approved: described.
      await register("people.plain.read", false, null);
      // Approved at registration, whether or not a pending declaration repeats it: not described.
      await register("people.approved.read", true, null);
      await register("people.approvedpending.read", true, true);
      expect((await unattributedKeys()).sort()).toEqual([
        "people.approved.read",
        "people.approvedpending.read",
      ]);
      // And Core's own start, registering a permission that declares the flag, is described.
      const before = await unattributedKeys();
      await install.start([
        ...install.observed,
        declared("people.extra.read", { relationshipGrantable: true }),
      ]);
      expect(await unattributedKeys()).toEqual(before);
    } finally {
      await install.close();
    }
  });
});

describe.sequential("the reviewed flag and the permission's state (ADR 0096 §7)", () => {
  it("narrows at once, preserving the grant; widens only by review; and revocation works throughout", async () => {
    const install = await installation("flag");
    try {
      const grants = install.grantsFor("people");
      const module = install.executor("people");
      for (const id of ["1", "2", "3", "4"]) {
        expect(await join(install, grants, { account: lee, id })).toEqual({
          created: true,
          outcome: "granted",
        });
      }
      expect(await install.holds(lee, READ)).toBe(true);
      const recordFlag = async () =>
        (
          await rows<{ approved: boolean; pending: boolean | null; state: string }>(
            install.admin,
            `SELECT approved_relationship_grantable AS approved,
                    pending_relationship_grantable AS pending, state
               FROM ekklesia_core_permission_record WHERE permission_id = $1`,
            [READ],
          )
        )[0];
      const nearMisses = async () =>
        (
          await install.evaluator.explain({
            baseline: "restricted",
            permission: READ,
            principal: createAuthenticatedPrincipal(lee),
          })
        ).nearMisses.map((entry) => entry.why);

      // The module withdraws the flag: narrowed at once. The grants stay, giving nothing.
      await install.start([...core, ...people(false), ...other]);
      expect(await recordFlag()).toEqual({ approved: false, pending: null, state: "active" });
      expect(await install.holds(lee, READ)).toBe(false);
      expect(new Set(await nearMisses())).toEqual(new Set(["relationship-not-approved"]));
      expect(
        (await install.grantsUnder("people", "membership:1")).map((row) => row.revoked),
      ).toEqual([false]);
      // A new one is refused; revoking one is not.
      expect(
        await module.transaction((tx) =>
          grants.grant(tx, { account: sam, permission: READ, sourceRef: "membership:5" }),
        ),
      ).toEqual({ outcome: "refused", reason: "not-relationship-grantable" });
      expect(
        await module.transaction((tx) => grants.revoke(tx, { sourceRef: "membership:1" })),
      ).toEqual({ outcome: "revoked", revoked: 1 });

      // The module declares it again: held for review, still giving nothing until accepted.
      await install.start(install.observed);
      expect(await recordFlag()).toEqual({ approved: false, pending: true, state: "active" });
      expect(await install.holds(lee, READ)).toBe(false);
      // The administrator's review shows it before it takes effect: an expansion adding it, which
      // only the host operator's acceptance approves. Lee's preserved grants count as it would stand.
      const item = await createPermissionReview({
        db: install.db,
        observed: install.observed,
        installedModules: new Set(["people"]),
        scopeTypeOwners: new Set(["people.team"]),
      }).get(READ);
      expect(item).toMatchObject({
        approved: { relationshipGrantable: false },
        changes: { relationshipGrantable: "added" },
        hostActions: ["accept-expansion"],
        kind: "expansion",
        pending: { relationshipGrantable: true },
        state: "active",
      });
      expect(item?.affects.direct.relationshipGrants).toBe(3);
      // What accepting adds is shown first, and recorded: the flag alone.
      const preview = await acceptPermissionExpansions(install.owner, {
        dryRun: true,
        observed: install.observed,
        permissionIds: [READ],
      });
      expect(preview.plans).toMatchObject([
        { impliesAdded: 0, permissionId: READ, relationshipGrantsAdded: true, scopesAdded: 0 },
      ]);
      expect(await install.holds(lee, READ)).toBe(false);
      await acceptPermissionExpansions(install.owner, {
        observed: install.observed,
        permissionIds: [READ],
      });
      expect(await recordFlag()).toEqual({ approved: true, pending: null, state: "active" });
      const [accepted] = await rows<{ metadata: Record<string, unknown> }>(
        install.admin,
        `SELECT metadata FROM ekklesia_core_security_audit
          WHERE action = 'permission.declaration.accept' AND permission_id = $1
          ORDER BY position DESC LIMIT 1`,
        [READ],
      );
      expect(accepted?.metadata).toMatchObject({
        impliesAdded: 0,
        relationshipGrantsAdded: true,
        scopesAdded: 0,
      });
      expect(await install.holds(lee, READ)).toBe(true);

      // The module is removed: dormant. Granting is refused; revoking is not.
      await install.start([...core, ...other]);
      expect((await recordFlag())?.state).toBe("dormant");
      expect(await install.holds(lee, READ)).toBe(false);
      expect(
        await module.transaction((tx) =>
          grants.grant(tx, { account: sam, permission: READ, sourceRef: "membership:6" }),
        ),
      ).toEqual({ outcome: "refused", reason: "permission-suspended" });
      expect(
        await module.transaction((tx) => grants.revoke(tx, { sourceRef: "membership:2" })),
      ).toEqual({ outcome: "revoked", revoked: 1 });

      // It returns: waiting for review. The same.
      await install.start(install.observed);
      expect((await recordFlag())?.state).toBe("pending_review");
      expect(
        await module.transaction((tx) =>
          grants.grant(tx, { account: sam, permission: READ, sourceRef: "membership:6" }),
        ),
      ).toEqual({ outcome: "refused", reason: "permission-suspended" });
      expect(
        await module.transaction((tx) => grants.revoke(tx, { sourceRef: "membership:3" })),
      ).toEqual({ outcome: "revoked", revoked: 1 });
      // Every change of the flag, the records, and the grants was described.
      expect(await install.unattributed()).toBe(0);

      // An earlier release's relationship grant may have no source reference: no module owns it,
      // and the operator's start-fresh purge revokes it, described by its grant.revoke, as before.
      await install.admin.query(
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, source_kind, created_by_actor_type)
           VALUES ($1, $2, 'relationship', 'system')`,
        [sam, NOTES],
      );
      const afterLegacy = await install.unattributed();
      const purged = await startFreshPermissionRecords(install.owner, {
        observed: install.observed,
        permissionIds: [NOTES],
      });
      expect(purged.changed).toBe(1);
      const left = await rows<{ n: number }>(
        install.admin,
        `SELECT count(*)::int AS n FROM ekklesia_core_grant
          WHERE permission_id = $1 AND revoked_at IS NULL`,
        [NOTES],
      );
      expect(left[0]?.n).toBe(0);
      expect(await install.unattributed()).toBe(afterLegacy);
    } finally {
      await install.close();
    }
  });
});
