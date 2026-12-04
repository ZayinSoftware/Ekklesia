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

/**
 * Review of #254, finding 3: ADR 0076 §2 — a permission may accept another module's scope type, and
 * when that module is **missing**, grants and assignments at its types are inert. `sites` declares
 * `sites.campus`; `rosters` depends on it (optionally) and its `rosters.read` accepts
 * `sites.campus`. Ann holds `rosters.read` at the main campus. On real PostgreSQL, as the runtime role.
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
const ROSTERS = P("rosters.read");
const SITES = P("sites.read");
const ann = "u_ann" as EkklesiaUserId;
const actor = createUserActor("u_admin");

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
const observed = (
  moduleId: string,
  permissionId: PermissionId,
  scopes: readonly string[],
): ObservedPermission => ({
  declaration: {
    baseline: "restricted",
    description: `${permissionId}.`,
    implies: [],
    moduleVersion: "1.0.0",
    scopes: normalizedSet([...scopes]),
  },
  moduleId,
  permissionId,
});
const rosters = observed("rosters", ROSTERS, ["sites.campus"]);
/** `rosters.read` narrowed away from `sites.campus`. */
const rostersBare = observed("rosters", ROSTERS, []);
/** `sites` with a permission approving its own type, or (`sitesBare`) one that does not. */
const sites = observed("sites", SITES, ["sites.campus"]);
const sitesBare = observed("sites", SITES, []);

async function installation(first: readonly ObservedPermission[]) {
  const name = `ekk_xmodule_${process.pid}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const modules = await mkdtemp(path.join(tmpdir(), "ekk-xmodule-"));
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
  for (const id of [ann, "u_admin"]) {
    await client.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Member', $2, true, now(), now())`,
      [id, `${id}@example.test`],
    );
  }
  let starts = 0;
  const start = (current: readonly ObservedPermission[]) => {
    starts += 1;
    return reconcilePermissionRecords(db, {
      actor: { kind: "system" },
      audit: { correlationId: `startup-${starts}` },
      observed: current,
    });
  };
  await start(first);
  return {
    close: async () => {
      await client.end().catch(() => undefined);
      await pool.close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    db,
    start,
  };
}

type Install = Awaited<ReturnType<typeof installation>>;

/**
 * Ann's `rosters.read` at the main campus, as each part of the evaluator sees it, given the scope
 * types the installed modules declare (`installed`) and the running ones (`running`).
 */
async function seen(install: Install, installed: readonly string[], running = installed) {
  const evaluator = createAuthorizationEvaluator({
    declaredScopeTypes: new Set(running),
    facts: createAuthorizationFactsReader(install.db),
    installedScopeTypes: new Set(installed),
  });
  const principal = createAuthenticatedPrincipal(ann);
  const ask = { baseline: "restricted" as const, permission: ROSTERS };
  const decided = (await evaluator.authorize({ ...ask, principal, scopes: ["sites.campus:main"] }))
    .allowed;
  const [holding] = await evaluator.holdingsMany(principal, [ask]);
  const explained = await evaluator.explain({ ...ask, principal, scopes: ["sites.campus:main"] });
  return {
    decided,
    explained: explained.allowed ? "source" : (explained.nearMisses[0]?.why ?? "none"),
    holding: holding?.kind,
  };
}

const HELD = { decided: true, explained: "source", holding: "scopes" };
const registry = createPermissionRegistry(
  [...core, sites, rosters].map((entry) => ({
    baseline: entry.declaration.baseline,
    description: entry.declaration.description,
    id: P(entry.permissionId),
  })),
);
/** The stores' answer to giving `rosters.read` at a campus, given the installed scope types. */
async function gives(install: Install, installed: readonly string[], scope: string) {
  const outcome = (promise: Promise<unknown>) =>
    promise.then(
      () => "resolved",
      (error: { code?: string }) => error.code,
    );
  const installedScopeTypes = new Set(installed);
  const roles = createRoleStore(install.db, { installedScopeTypes, registry });
  const [role] = (await roles.listRoles()).filter((entry) => entry.name === "Campus readers");
  return {
    assign: await outcome(
      roles.assignRole({ actor, roleId: role?.id as string, scope, userId: ann }),
    ),
    grant: await outcome(
      createAuthorizationStore(install.db, { installedScopeTypes }).createGrant({
        actor,
        permission: ROSTERS,
        scope: scope as never,
        sourceKind: "explicit",
        userId: ann,
      }),
    ),
  };
}
const INERT = { decided: false, explained: "scope-type-not-accepted", holding: "none" };

describe.sequential("another module's scope types follow their owner (ADR 0076 §2; review of #254)", () => {
  it("makes grants at a missing owner's scope type inert, gives nothing new there, and restores them when it returns", async () => {
    const install = await installation([...core, sites, rosters]);
    try {
      await createAuthorizationStore(install.db).createGrant({
        actor,
        permission: ROSTERS,
        scope: "sites.campus:main" as never,
        sourceKind: "explicit",
        userId: ann,
      });
      await createRoleStore(install.db, {
        installedScopeTypes: new Set(["sites.campus"]),
        registry,
      }).createRole({
        actor,
        name: "Campus readers",
        permissions: [ROSTERS],
        scopeType: "sites.campus",
      });
      expect(await seen(install, ["sites.campus"])).toEqual(HELD);
      expect(await gives(install, ["sites.campus"], "sites.campus:east")).toEqual({
        assign: "resolved",
        grant: "resolved",
      });
      // Disabled: still installed (ADR 0028), its records active. Nothing changes.
      expect(await seen(install, ["sites.campus"], [])).toEqual(HELD);

      // Removed while rosters keeps running (an optional dependency; with a required one, rosters
      // would be installed but blocked, and the same holds): sites.campus has no owner. Inert in
      // decisions, holdings, and explanations, and nothing new is given at it.
      await install.start([...core, rosters]);
      expect(await seen(install, [])).toEqual(INERT);
      expect(await gives(install, [], "sites.campus:north")).toEqual({
        assign: "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED",
        grant: "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED",
      });

      // Returned, its own permission waiting for review: the owner is installed, so another
      // module's reviewed permission counts at its type again at once (the maintainer's choice).
      await install.start([...core, sites, rosters]);
      expect(await seen(install, ["sites.campus"])).toEqual(HELD);
    } finally {
      await install.close();
    }
  });

  it("keeps an installed owner's type whether or not one of its own permissions approves it", async () => {
    const install = await installation([...core, sitesBare, rosters]);
    try {
      await createAuthorizationStore(install.db).createGrant({
        actor,
        permission: ROSTERS,
        scope: "sites.campus:main" as never,
        sourceKind: "explicit",
        userId: ann,
      });
      expect(await seen(install, ["sites.campus"])).toEqual(HELD);
    } finally {
      await install.close();
    }
  });

  it("keeps it inert when the owner returns but the dependent permission does not permit it", async () => {
    const grantAnn = (install: Install) =>
      createAuthorizationStore(install.db).createGrant({
        actor,
        permission: ROSTERS,
        scope: "sites.campus:main" as never,
        sourceKind: "explicit",
        userId: ann,
      });
    const refused = (answer: Awaited<ReturnType<typeof seen>>) => ({
      decided: answer.decided,
      holding: answer.holding,
    });
    // Both removed, then both returned: rosters.read waits for review, so nothing of it counts.
    const waiting = await installation([...core, sites, rosters]);
    try {
      await grantAnn(waiting);
      expect(await seen(waiting, ["sites.campus"])).toEqual(HELD);
      await waiting.start(core);
      await waiting.start([...core, sites, rosters]);
      expect(refused(await seen(waiting, ["sites.campus"]))).toEqual({
        decided: false,
        holding: "none",
      });
    } finally {
      await waiting.close();
    }
    // The owner removed while rosters.read narrows away from its type, then both return: the type
    // is only pending in rosters.read's record, so its approved declaration does not permit it.
    const narrowed = await installation([...core, sites, rosters]);
    try {
      await grantAnn(narrowed);
      await narrowed.start([...core, rostersBare]);
      await narrowed.start([...core, sites, rosters]);
      expect(refused(await seen(narrowed, ["sites.campus"]))).toEqual({
        decided: false,
        holding: "none",
      });
    } finally {
      await narrowed.close();
    }
  });
});
