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
import { deactivateAccount } from "../src/account/index.js";
import {
  AccessInspectionError,
  bootstrapPlatformOwner,
  CORE_PERMISSION_DECLARATIONS,
  createAccessInspection,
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
 * Effective access and explanations (ADR 0076 §8, ADR 0092) against real PostgreSQL, as the runtime
 * role: the facts reader's sources, including a suspended permission's preserved ones, shaped for the
 * Account itself and for an inspector, and the `access.inspect` record, written before an inspection
 * is answered or the inspection refused.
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
  client: Client,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

const P = (id: string): PermissionId => parsePermissionId(id);
const READ = P("people.records.read");
const EDIT = P("people.records.edit");
const NOTES = P("people.notes.read");
const VIEW = P("signage.view");

function declared(
  permissionId: string,
  options: { readonly implies?: string[]; readonly scopes?: string[] } = {},
): ObservedPermission {
  return {
    declaration: {
      baseline: "restricted",
      description: `${permissionId}.`,
      implies: normalizedSet(options.implies ?? []),
      moduleVersion: "1.0.0",
      scopes: normalizedSet(options.scopes ?? []),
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
const people = [
  declared(READ),
  declared(EDIT, { implies: [READ] }),
  declared(NOTES, { scopes: ["people.team"] }),
];
const signage = [declared(VIEW)];
const registryOf = (observed: readonly ObservedPermission[]) =>
  createPermissionRegistry(
    observed.map((entry) => ({
      baseline: entry.declaration.baseline,
      description: entry.declaration.description,
      id: P(entry.permissionId),
    })),
  );

const ada = "u_ada" as EkklesiaUserId;
const ins = "u_inspector" as EkklesiaUserId;
const actor = createUserActor("u_inspector");

/**
 * Ada holds: Editors (people.records.edit, so people.records.read by implication), a direct grant of
 * people.records.read expiring, people.notes.read only at one team, a revoked grant, and a grant of
 * signage.view, whose module is then removed (signage.view becomes dormant and unregistered).
 */
async function installation(label: string) {
  counter += 1;
  const name = `ekk_inspect_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-inspect-no-modules-"));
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
  for (const id of [ada, ins]) {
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
  const everything = [...core, ...people, ...signage];
  await reconcile(everything, "startup-1");
  const roles = createRoleStore(db, { registry: registryOf(everything) });
  const grants = createAuthorizationStore(db);
  const editors = await roles.createRole({ actor, name: "Editors", permissions: [EDIT] });
  const editorsAssignment = await roles.assignRole({ actor, roleId: editors.id, userId: ada });
  const team = await roles.createRole({
    actor,
    name: "Youth team",
    permissions: [NOTES],
    scopeType: "people.team",
  });
  await roles.assignRole({ actor, roleId: team.id, scope: "people.team:youth", userId: ada });
  const expiring = await grants.createGrant({
    actor,
    expiresAt: new Date(Date.now() + 86_400_000),
    permission: READ,
    sourceKind: "explicit",
    userId: ada,
  });
  const revoked = await grants.createGrant({
    actor,
    permission: EDIT,
    sourceKind: "explicit",
    userId: ada,
  });
  await grants.revokeGrant({ actor, grantId: revoked.id });
  const screens = await roles.createRole({ actor, name: "Screens", permissions: [VIEW] });
  await roles.assignRole({ actor, roleId: screens.id, userId: ada });
  const viewGrant = await grants.createGrant({
    actor,
    permission: VIEW,
    sourceKind: "explicit",
    userId: ada,
  });
  // The signage module is removed: its permission is dormant, and the running registry lacks it.
  const running = [...core, ...people];
  await reconcile(running, "startup-without-signage");
  const inspection = createAccessInspection({
    db,
    evaluator: createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) }),
    registry: registryOf(running),
  });
  const inspections = async () =>
    rows<{
      outcome: string;
      actor_id: string;
      subject_account_id: string;
      permission_id: string | null;
      metadata: Record<string, string>;
    }>(
      admin,
      `SELECT outcome, actor_id, subject_account_id, permission_id, metadata
         FROM ekklesia_core_security_audit WHERE action = 'access.inspect' ORDER BY position`,
    );
  return {
    admin,
    db,
    reconcile,
    close: async () => {
      await admin.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await pool.close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    ids: {
      editorsAssignment: editorsAssignment.id,
      expiring: expiring.id,
      revoked: revoked.id,
      viewGrant: viewGrant.id,
    },
    inspection,
    inspections,
    owner,
  };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    if (error instanceof AccessInspectionError) return error.code;
    throw error;
  }
}

describe.sequential("effective access and explanations (ADR 0092)", () => {
  it("reads a suspended permission's preserved sources from PostgreSQL: by grant, by role, and by implication, dormant and pending", async () => {
    const install = await installation("preserved");
    try {
      // The start no longer declares people.records.read; people.records.edit still implies it.
      await install.reconcile(
        [
          ...core,
          declared(EDIT, { implies: [READ] }),
          declared(NOTES, { scopes: ["people.team"] }),
        ],
        "startup-read-gone",
      );
      const explained = () =>
        install.inspection.explain({ permission: READ, subject: ada, viewer: ada });
      const preserved = async () =>
        (await explained()).nearMisses
          .filter((miss) => miss.why === "permission-suspended")
          .map((miss) => [miss.kind, miss.grantId ?? miss.roleName, miss.includedBy ?? null]);
      const expected = [
        ["grant", install.ids.expiring, null],
        ["role", "Editors", EDIT],
      ];
      expect((await explained()).outcome).toBe("dormant");
      expect(await preserved()).toEqual(expected);

      // It returns: pending review, with the same preserved sources.
      await install.reconcile([...core, ...people], "startup-read-back");
      expect((await explained()).outcome).toBe("pending-review");
      expect(await preserved()).toEqual(expected);
    } finally {
      await install.close();
    }
  });

  it("shows an owner everything through the bypass, a dormant unregistered permission included", async () => {
    const install = await installation("owner");
    try {
      await bootstrapPlatformOwner(install.db, { userId: ins });
      const listed = await install.inspection.effectiveAccess({ subject: ins, viewer: ins });
      expect(listed.permissions.find((entry) => entry.permission === VIEW)).toMatchObject({
        allowed: true,
        outcome: "allowed",
        registered: false,
        sources: [{ kind: "platform-owner" }],
      });
      expect(listed.permissions.every((entry) => entry.allowed)).toBe(true);
    } finally {
      await install.close();
    }
  });

  it("lists everything usable, held only at a scope, recently ended, and suspended with its preserved sources", async () => {
    const install = await installation("listing");
    try {
      const own = await install.inspection.effectiveAccess({ subject: ada, viewer: ada });
      const byId = new Map(own.permissions.map((entry) => [entry.permission as string, entry]));

      expect(own.deactivated).toBe(false);
      // Baselines everyone signed in has.
      expect(byId.get("core.account.self.manage")).toMatchObject({
        allowed: true,
        sources: [{ kind: "baseline", scope: null }],
      });
      // By a role, by a direct grant, and by implication of the role's permission.
      expect(byId.get(READ)?.allowed).toBe(true);
      expect(
        byId
          .get(READ)
          ?.sources.map((source) => [
            source.kind,
            source.grantId ?? source.roleName,
            source.includedBy ?? null,
          ]),
      ).toEqual(
        expect.arrayContaining([
          ["grant", install.ids.expiring, null],
          ["role", "Editors", EDIT],
        ]),
      );
      expect(byId.get(EDIT)).toMatchObject({ allowed: true });
      expect(byId.get(EDIT)?.nearMisses.map((miss) => [miss.grantId, miss.why])).toEqual([
        [install.ids.revoked, "revoked"],
      ]);
      // Held only at a scope: not usable unscoped, shown with the scope as stored to Ada herself.
      expect(byId.get(NOTES)).toMatchObject({
        allowed: false,
        nearMisses: [
          {
            kind: "role",
            roleName: "Youth team",
            scope: { id: "people.team:youth" },
            why: "other-scope",
          },
        ],
      });
      // Dormant and no longer registered: listed from the records, with the grant it preserves.
      expect(byId.get(VIEW)).toMatchObject({
        allowed: false,
        description: "signage.view.",
        nearMisses: [
          { grantId: install.ids.viewGrant, kind: "grant", why: "permission-suspended" },
          { kind: "role", roleName: "Screens", why: "permission-suspended" },
        ],
        outcome: "dormant",
        registered: false,
      });
      // Nothing she holds no source of.
      expect(byId.has("core.authorization.grants.manage")).toBe(false);
      expect(await install.inspections()).toEqual([]);
    } finally {
      await install.close();
    }
  });

  it("hides every scope from an inspector, and records each inspection of another Account before answering", async () => {
    const install = await installation("inspector");
    try {
      const listed = await install.inspection.effectiveAccess({
        audit: { correlationId: "request-1" },
        subject: ada,
        viewer: ins,
      });
      const notes = listed.permissions.find((entry) => entry.permission === NOTES);
      expect(notes?.nearMisses[0]?.scope).toEqual({ hidden: true });
      expect(JSON.stringify(listed)).not.toContain("people.team:youth");
      // The same Account's own view and the inspector's agree on everything but scopes.
      const own = await install.inspection.effectiveAccess({ subject: ada, viewer: ada });
      expect(
        listed.permissions.map((entry) => [entry.permission, entry.allowed, entry.outcome]),
      ).toEqual(own.permissions.map((entry) => [entry.permission, entry.allowed, entry.outcome]));

      const explained = await install.inspection.explain({
        permission: READ,
        subject: ada,
        viewer: ins,
      });
      expect(explained.allowed).toBe(true);
      expect(
        await code(
          install.inspection.explain({
            permission: NOTES,
            scope: "people.team:youth",
            subject: ada,
            viewer: ins,
          }),
        ),
      ).toBe("ACCESS_INSPECTION_SCOPE_NOT_ALLOWED");
      // Ada asking about herself may name the scope.
      const atTeam = await install.inspection.explain({
        permission: NOTES,
        scope: "people.team:youth",
        subject: ada,
        viewer: ada,
      });
      expect(atTeam).toMatchObject({
        allowed: true,
        sources: [{ scope: { id: "people.team:youth" } }],
      });

      expect(await install.inspections()).toEqual([
        {
          actor_id: ins,
          metadata: { view: "effective-access" },
          outcome: "succeeded",
          permission_id: null,
          subject_account_id: ada,
        },
        {
          actor_id: ins,
          metadata: { view: "explanation" },
          outcome: "succeeded",
          permission_id: READ,
          subject_account_id: ada,
        },
      ]);
      const [correlated] = await rows<{ correlation_id: string }>(
        install.admin,
        "SELECT correlation_id FROM ekklesia_core_security_audit WHERE action = 'access.inspect' ORDER BY position LIMIT 1",
      );
      expect(correlated?.correlation_id).toBe("request-1");
    } finally {
      await install.close();
    }
  });

  it("answers no inspection it cannot record, while an Account's own view still works", async () => {
    const install = await installation("failclosed");
    try {
      await install.owner.query(
        `CREATE FUNCTION test_refuse_inspect() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           IF NEW.action = 'access.inspect' THEN RAISE EXCEPTION 'refused by test'; END IF;
           RETURN NEW;
         END $$`,
      );
      await install.owner.query(
        `CREATE TRIGGER test_refuse_inspect BEFORE INSERT ON ekklesia_core_security_audit
           FOR EACH ROW EXECUTE FUNCTION test_refuse_inspect()`,
      );

      expect(await code(install.inspection.effectiveAccess({ subject: ada, viewer: ins }))).toBe(
        "ACCESS_INSPECTION_NOT_RECORDED",
      );
      expect(
        await code(install.inspection.explain({ permission: READ, subject: ada, viewer: ins })),
      ).toBe("ACCESS_INSPECTION_NOT_RECORDED");
      expect(
        (await install.inspection.effectiveAccess({ subject: ada, viewer: ada })).permissions
          .length,
      ).toBeGreaterThan(0);
      expect(await install.inspections()).toEqual([]);
    } finally {
      await install.close();
    }
  });

  it("labels scopes the owning module shows the viewer, asked once per answer and after the record (ADR 0095 §7)", async () => {
    const install = await installation("labels");
    try {
      const asked: { readonly scopes: readonly string[]; readonly recorded: number }[] = [];
      const labels =
        (shown: Readonly<Record<string, string>>) => async (scopes: readonly string[]) => {
          asked.push({ recorded: (await install.inspections()).length, scopes: [...scopes] });
          return new Map(
            scopes.flatMap((scope) => (shown[scope] === undefined ? [] : [[scope, shown[scope]]])),
          ) as ReadonlyMap<string, string>;
        };
      const youthLabel = { "people.team:youth": "Youth" };

      // An inspector: the label, never the id; asked after the record is written.
      const inspected = await install.inspection.effectiveAccess({
        labels: labels(youthLabel),
        subject: ada,
        viewer: ins,
      });
      const notes = inspected.permissions.find((entry) => entry.permission === NOTES);
      expect(notes?.nearMisses[0]?.scope).toEqual({ label: "Youth" });
      expect(JSON.stringify(inspected)).not.toContain("people.team:youth");
      expect(asked).toEqual([{ recorded: 1, scopes: ["people.team:youth"] }]);

      // A scope the module does not show the inspector stays hidden.
      const hidden = await install.inspection.effectiveAccess({
        labels: labels({}),
        subject: ada,
        viewer: ins,
      });
      expect(
        hidden.permissions.find((entry) => entry.permission === NOTES)?.nearMisses[0]?.scope,
      ).toEqual({ hidden: true });

      // A failing directory only hides labels: the answer is still given.
      const failed = await install.inspection.explain({
        labels: async () => {
          throw new Error("directory down");
        },
        permission: NOTES,
        subject: ada,
        viewer: ins,
      });
      expect(failed.nearMisses[0]?.scope).toEqual({ hidden: true });

      // The Account itself: the id as stored, with its label.
      const own = await install.inspection.explain({
        labels: labels(youthLabel),
        permission: NOTES,
        scope: "people.team:youth",
        subject: ada,
        viewer: ada,
      });
      expect(own.sources[0]?.scope).toEqual({ id: "people.team:youth", label: "Youth" });

      // An inspection that cannot be recorded asks no label.
      await install.owner.query(
        `CREATE FUNCTION test_refuse_inspect_labels() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           IF NEW.action = 'access.inspect' THEN RAISE EXCEPTION 'refused by test'; END IF;
           RETURN NEW;
         END $$`,
      );
      await install.owner.query(
        `CREATE TRIGGER test_refuse_inspect_labels BEFORE INSERT ON ekklesia_core_security_audit
           FOR EACH ROW EXECUTE FUNCTION test_refuse_inspect_labels()`,
      );
      const before = asked.length;
      expect(
        await code(
          install.inspection.effectiveAccess({
            labels: labels(youthLabel),
            subject: ada,
            viewer: ins,
          }),
        ),
      ).toBe("ACCESS_INSPECTION_NOT_RECORDED");
      expect(asked).toHaveLength(before);
    } finally {
      await install.close();
    }
  });

  it("refuses to inspect an Account that does not exist, recording nothing, and shows a deactivated one as such", async () => {
    const install = await installation("subjects");
    try {
      expect(
        await code(
          install.inspection.effectiveAccess({
            subject: "u_nobody" as EkklesiaUserId,
            viewer: ins,
          }),
        ),
      ).toBe("ACCESS_INSPECTION_ACCOUNT_NOT_FOUND");
      expect(await install.inspections()).toEqual([]);

      await deactivateAccount(install.owner, { accountId: ada, actor: { kind: "operator" } });
      const listed = await install.inspection.effectiveAccess({ subject: ada, viewer: ins });
      expect(listed.deactivated).toBe(true);
      expect(listed.permissions.filter((entry) => entry.allowed)).toEqual([]);
    } finally {
      await install.close();
    }
  });
});

/**
 * Review of #247: a suspended permission's preserved sources are judged by its **approved**
 * declaration, as an ordinary decision is, so an explanation never claims recovery restores what
 * recovery cannot. Each claim is checked against the decision after the operator's real recovery.
 */
describe.sequential("a suspended permission's preserved sources keep their approved scope types (review of #247)", () => {
  const TEAM = "people.team:youth";
  const EDITN = P("people.notes.edit");
  const sam = "u_sam" as EkklesiaUserId;
  const lee = "u_lee" as EkklesiaUserId;

  /** A migrated database with Ada, Sam, Lee, and an inspector, and the stores over it. */
  async function fresh(label: string) {
    counter += 1;
    const name = `ekk_inspect_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
    tracked.add(name);
    const url = (await createRestrictedDatabase(name)).runtimeUrl;
    const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-inspect-no-modules-"));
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
    for (const id of [ada, sam, lee, ins]) {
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
    const evaluator = createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) });
    return {
      close: async () => {
        await admin.end().catch(() => undefined);
        await owner.end().catch(() => undefined);
        await pool.close();
        await dropRestrictedDatabase(name);
        tracked.delete(name);
      },
      db,
      decide: async (user: EkklesiaUserId, scope?: string) =>
        (
          await evaluator.authorize({
            baseline: "restricted",
            permission: NOTES,
            principal: createAuthenticatedPrincipal(user),
            ...(scope === undefined ? {} : { scopes: [scope] }),
          })
        ).allowed,
      grants: createAuthorizationStore(db),
      inspect: (registry: ReturnType<typeof registryOf>) =>
        createAccessInspection({ db, evaluator, registry }),
      owner,
      reconcile,
      recover: async (observed: readonly ObservedPermission[]) => {
        const client = await connect(ownerUrlFor(url));
        try {
          return await reactivatePermissionRecords(client, {
            observed,
            selection: { permissionIds: [NOTES] },
          });
        } finally {
          await client.end();
        }
      },
      roles: (registry: ReturnType<typeof registryOf>) => createRoleStore(db, { registry }),
    };
  }

  const sorted = (entries: readonly unknown[][]) =>
    [...entries].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  const reasons = (
    nearMisses: readonly {
      readonly kind: string;
      readonly grantId?: string;
      readonly roleName?: string;
      readonly includedBy?: string;
      readonly scope: unknown;
      readonly why: string;
    }[],
  ) =>
    nearMisses
      .map((miss) => [
        miss.grantId === undefined ? miss.roleName : "grant",
        miss.scope,
        miss.includedBy ?? null,
        miss.why,
      ])
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

  it.each([
    "dormant",
    "pending_review",
    "pending_review_widened",
  ] as const)("the target's approved declaration narrowed to no scope types, then %s: scoped sources are not restored, and recovery agrees", async (state) => {
    const install = await fresh(`target_${state}`);
    try {
      const before = [
        ...core,
        declared(NOTES, { scopes: ["people.team"] }),
        declared(EDITN, { implies: [NOTES], scopes: ["people.team"] }),
      ];
      await install.reconcile(before, "startup-1");
      const roles = install.roles(registryOf(before));
      const team = await roles.createRole({
        actor,
        name: "Team",
        permissions: [NOTES],
        scopeType: "people.team",
      });
      const archived = await roles.createRole({ actor, name: "Old", permissions: [NOTES] });
      // Ada: an ended grant (expired first: an effective equivalent would refuse it), an unscoped
      // grant (restored), and an archived role, each keeping its reason.
      const expired = await install.grants.createGrant({
        actor,
        expiresAt: new Date(Date.now() + 86_400_000),
        permission: NOTES,
        sourceKind: "explicit",
        userId: ada,
      });
      await install.owner.query(
        "UPDATE ekklesia_core_grant SET expires_at = now() - interval '1 hour' WHERE id = $1",
        [expired.id],
      );
      await install.grants.createGrant({
        actor,
        permission: NOTES,
        sourceKind: "explicit",
        userId: ada,
      });
      await roles.assignRole({ actor, roleId: archived.id, userId: ada });
      await roles.archiveRole({ actor, roleId: archived.id });
      // Sam: only at the team, by grant, by role, and through EDITN.
      await install.grants.createGrant({
        actor,
        permission: NOTES,
        scope: TEAM,
        sourceKind: "explicit",
        userId: sam,
      });
      await roles.assignRole({ actor, roleId: team.id, scope: TEAM, userId: sam });
      await install.grants.createGrant({
        actor,
        permission: EDITN,
        scope: TEAM,
        sourceKind: "explicit",
        userId: sam,
      });

      // The module narrows NOTES to no scope types (applied at once), then the start loses it.
      const narrowed = [
        ...core,
        declared(NOTES),
        declared(EDITN, { implies: [NOTES], scopes: ["people.team"] }),
      ];
      await install.reconcile(narrowed, "startup-narrowed");
      await install.reconcile(
        [...core, declared(EDITN, { implies: [NOTES], scopes: ["people.team"] })],
        "startup-gone",
      );
      // It returns as approved, or wider: accepting people.team again is an expansion, pending
      // review, and never counts before it is accepted (ADR 0076 §11).
      const returned =
        state === "pending_review_widened"
          ? [
              ...core,
              declared(NOTES, { scopes: ["people.team"] }),
              declared(EDITN, { implies: [NOTES], scopes: ["people.team"] }),
            ]
          : narrowed;
      if (state !== "dormant") {
        await install.reconcile(returned, "startup-back");
      }
      const registry = registryOf(returned);
      const inspection = install.inspect(registry);

      const adaOwn = await inspection.explain({ permission: NOTES, subject: ada, viewer: ada });
      expect(adaOwn.outcome).toBe(state === "dormant" ? "dormant" : "pending-review");
      const [notesRecord] = await rows<{ approved_scopes: string[] }>(
        install.owner,
        "SELECT approved_scopes FROM ekklesia_core_permission_record WHERE permission_id = $1",
        [NOTES],
      );
      expect(notesRecord?.approved_scopes).toEqual([]);
      expect(reasons(adaOwn.nearMisses)).toEqual(
        sorted([
          ["grant", null, null, "permission-suspended"],
          ["grant", null, null, "expired"],
          ["Old", null, null, "role-archived"],
        ]),
      );
      const samOwn = await inspection.explain({
        permission: NOTES,
        scope: TEAM,
        subject: sam,
        viewer: sam,
      });
      expect(reasons(samOwn.nearMisses)).toEqual(
        sorted([
          ["grant", { id: TEAM }, null, "scope-type-not-accepted"],
          ["grant", { id: TEAM }, EDITN, "scope-type-not-accepted"],
          ["Team", { id: TEAM }, null, "scope-type-not-accepted"],
        ]),
      );
      // An inspector sees the same reasons, with the scopes hidden.
      const samInspected = await inspection.explain({
        permission: NOTES,
        subject: sam,
        viewer: ins,
      });
      expect(reasons(samInspected.nearMisses).map(([, scope, , why]) => [scope, why])).toEqual([
        [{ hidden: true }, "scope-type-not-accepted"],
        [{ hidden: true }, "scope-type-not-accepted"],
        [{ hidden: true }, "scope-type-not-accepted"],
      ]);

      // The operator recovers it, under the intersection with the running registry (ADR 0089):
      // exactly what the explanation said.
      expect((await install.recover(returned)).reactivated).toBe(1);
      expect(await install.decide(ada)).toBe(true);
      expect(await install.decide(sam, TEAM)).toBe(false);
      expect(await install.decide(sam)).toBe(false);
    } finally {
      await install.close();
    }
  });

  it.each([
    "dormant",
    "pending_review",
  ] as const)("the implication path narrowed while the target keeps its scope type, then %s: only the direct scoped source is restored, and recovery agrees", async (state) => {
    const install = await fresh(`path_${state}`);
    try {
      const before = [
        ...core,
        declared(NOTES, { scopes: ["people.team"] }),
        declared(EDITN, { implies: [NOTES], scopes: ["people.team"] }),
      ];
      await install.reconcile(before, "startup-1");
      // Sam: NOTES itself at the team (restored). Lee: only EDITN at the team (not restored).
      await install.grants.createGrant({
        actor,
        permission: NOTES,
        scope: TEAM,
        sourceKind: "explicit",
        userId: sam,
      });
      await install.grants.createGrant({
        actor,
        permission: EDITN,
        scope: TEAM,
        sourceKind: "explicit",
        userId: lee,
      });
      // EDITN narrows to no scope types; then NOTES is lost.
      const narrowed = [
        ...core,
        declared(NOTES, { scopes: ["people.team"] }),
        declared(EDITN, { implies: [NOTES] }),
      ];
      await install.reconcile(narrowed, "startup-narrowed");
      await install.reconcile([...core, declared(EDITN, { implies: [NOTES] })], "startup-gone");
      if (state === "pending_review") {
        await install.reconcile(narrowed, "startup-back");
      }
      const inspection = install.inspect(registryOf(narrowed));

      const samOwn = await inspection.explain({
        permission: NOTES,
        scope: TEAM,
        subject: sam,
        viewer: sam,
      });
      expect(reasons(samOwn.nearMisses)).toEqual(
        sorted([["grant", { id: TEAM }, null, "permission-suspended"]]),
      );
      const leeOwn = await inspection.explain({
        permission: NOTES,
        scope: TEAM,
        subject: lee,
        viewer: lee,
      });
      expect(reasons(leeOwn.nearMisses)).toEqual(
        sorted([["grant", { id: TEAM }, EDITN, "scope-type-not-accepted"]]),
      );

      expect((await install.recover(narrowed)).reactivated).toBe(1);
      expect(await install.decide(sam, TEAM)).toBe(true);
      expect(await install.decide(lee, TEAM)).toBe(false);
    } finally {
      await install.close();
    }
  });
});
