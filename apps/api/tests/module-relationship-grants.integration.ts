import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAuthenticatedPrincipal,
  createUserActor,
  type EkklesiaPrincipal,
  type EkklesiaUserId,
  type ModuleId,
  parsePermissionId,
} from "@ekklesia/contracts";
import {
  acceptPermissionExpansions,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createModuleRelationshipGrants,
  createRelationshipGrantWriter,
  reconcilePermissionRecords,
  recordInstalledScopeTypes,
} from "@ekklesia/core/authorization";
import { createValidatedPostgresPool, type PostgresPoolHandle } from "@ekklesia/core/database";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import {
  composeObservedPermissions,
  composePlatformPermissionRegistry,
  createModuleDatabaseExecutor,
  discoverModules,
  EMPTY_MODULE_REALTIME_REGISTRY,
  type ModuleRuntimeServicesLookup,
  type StartedModuleRuntime,
  startModuleRuntime,
} from "@ekklesia/core/modules";
import { Hono } from "hono";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountModuleHttpRoutes } from "../src/module-http-routes.js";
import { modulePermissionScopeTypes } from "../src/module-request-authorization.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  moduleUrlFor,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * The template's relationship-grant worked example (ADR 0076 §4, ADR 0096), as built and installed,
 * through Core's module runtime, its route gates, its relationship-grant service in the module's own
 * transaction, and its one evaluator, as the runtime role on real PostgreSQL. Mo may manage board
 * members (a grant); adding Ada to board alpha lets her read its notes, and removing her ends it.
 * Only identity resolution is doubled: the principal comes from a test header.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const templateModule = path.join(repositoryRoot, "templates", "module");
const versions = { moduleSdkVersion: "0.2.12", platformVersion: "0.2.12" } as const;
const ORIGIN = "http://dashboard.test";
const NOTE = "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0b01";

const mo = "u_mo" as EkklesiaUserId;
const ada = "u_ada" as EkklesiaUserId;
const lee = "u_lee" as EkklesiaUserId;

let name: string;
let scratch: string;
let runtimeUrl: string;
let runtime: StartedModuleRuntime;
let closePool: () => Promise<void>;
let own: PostgresPoolHandle;
let admin: Client;
let app: Hono;
let observed: ReturnType<typeof composeObservedPermissions>;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-relationship-routes-"));
  const modulesDirectory = path.join(scratch, "modules");
  await mkdir(path.join(modulesDirectory, "example"), { recursive: true });
  for (const entry of ["package.json", "ekklesia.module.json", "drizzle", "dist"]) {
    await cp(path.join(templateModule, entry), path.join(modulesDirectory, "example", entry), {
      recursive: true,
    });
  }
  // An installed package bundles its dependencies (ADR 0049); this copy borrows the workspace's.
  await symlink(
    path.join(templateModule, "node_modules"),
    path.join(modulesDirectory, "example", "node_modules"),
  );
  name = `ekk_relroutes_${process.pid}_${randomBytes(3).toString("hex")}`;
  runtimeUrl = (await createRestrictedDatabase(name, ["example_"])).runtimeUrl;
  await applyModuleMigrations({
    aggregate: await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: { ...versions, modulesDirectory, modulesDirectoryRequired: true },
    }),
    database: createPostgresMigrationDatabase(ownerUrlFor(runtimeUrl)),
    privileges: privilegesFor(runtimeUrl, ["example_"]),
  });
  await assertRestrictedRuntime(runtimeUrl);

  const { pool, close } = createValidatedPostgresPool(runtimeUrl);
  closePool = close;
  const db = createAuthorizationDrizzleView(pool);
  const modules = await discoverModules({ ...versions, modulesDirectory });
  observed = composeObservedPermissions(modules);
  const registry = composePlatformPermissionRegistry(modules);
  await reconcilePermissionRecords(db, {
    actor: { kind: "system" },
    audit: { correlationId: "startup-1" },
    observed,
  });

  admin = new Client({ connectionString: runtimeUrl });
  await admin.connect();
  for (const id of [mo, ada, lee]) {
    await admin.query(
      `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ($1, 'Member', $2, true, now(), now())`,
      [id, `${id}@example.test`],
    );
  }
  own = createValidatedPostgresPool(moduleUrlFor(runtimeUrl, "example"));
  await own.pool.query(
    "INSERT INTO example_board_notes (id, board_id, body) VALUES ($1, 'alpha', 'Alpha one')",
    [NOTE],
  );
  await createAuthorizationStore(db).createGrant({
    actor: createUserActor("u_admin"),
    permission: parsePermissionId("example.boards.members.manage"),
    sourceKind: "explicit",
    userId: mo,
  });

  const installedScopeTypes = new Set(["example.board"]);
  await recordInstalledScopeTypes(db, installedScopeTypes);
  const services: ModuleRuntimeServicesLookup = new Map([
    [
      "example",
      Object.freeze({
        database: createModuleDatabaseExecutor(own.pool, { moduleId: "example" }),
        relationshipGrants: createModuleRelationshipGrants({
          moduleId: "example" as ModuleId,
          writer: createRelationshipGrantWriter({ access: "logins", lockTimeoutMs: 300 }),
        }),
      }),
    ],
  ]);
  runtime = await startModuleRuntime({ ...versions, modulesDirectory, services });
  app = new Hono();
  mountModuleHttpRoutes(app, runtime.routes, {
    configurations: new Map(),
    environment: "production",
    evaluator: createAuthorizationEvaluator({
      facts: createAuthorizationFactsReader(db),
      installedScopeTypes,
    }),
    log: () => undefined,
    permissionScopeTypes: modulePermissionScopeTypes(modules),
    realtime: EMPTY_MODULE_REALTIME_REGISTRY,
    registry,
    runtime: {
      handleAuthRequest: async () => new Response(null, { status: 404 }),
      resolvePrincipal: async (headers: Headers): Promise<EkklesiaPrincipal> =>
        createAuthenticatedPrincipal(headers.get("x-test-user") ?? "u_nobody"),
    },
    services,
    storages: new Map(),
    trustedOrigins: new Set([ORIGIN]),
  });
}, 180_000);

afterAll(async () => {
  await runtime?.stop().catch(() => undefined);
  await admin?.end().catch(() => undefined);
  await own?.close().catch(() => undefined);
  await closePool?.().catch(() => undefined);
  await dropRestrictedDatabase(name).catch(() => undefined);
  await rm(scratch, { force: true, recursive: true });
}, 120_000);

async function as(user: EkklesiaUserId, method: string, local: string) {
  const response = await app.request(`/api/v1/modules/example${local}`, {
    headers: { origin: ORIGIN, "x-test-user": user },
    method,
  });
  const text = await response.text();
  return { body: text.length > 0 ? (JSON.parse(text) as unknown) : null, status: response.status };
}

const members = async () =>
  (
    await own.pool.query<{ id: string; board_id: string; account_id: string }>(
      "SELECT id, board_id, account_id FROM example_board_members ORDER BY board_id, account_id",
    )
  ).rows;

const relationshipGrants = async () =>
  (
    await admin.query<{ user_id: string; scope: string; revoked: boolean; source_ref: string }>(
      `SELECT user_id, scope, revoked_at IS NOT NULL AS revoked, source_ref
         FROM ekklesia_core_grant WHERE source_kind = 'relationship' ORDER BY created_at`,
    )
  ).rows;

describe("the template's board members through Core (ADR 0096)", () => {
  it("refuses, keeping no membership, until an administrator accepts relationship grants of the permission", async () => {
    expect(await as(mo, "PUT", "/boards/alpha/members/u_ada")).toEqual({
      body: { code: "MEMBER_ACCESS_REFUSED", reason: "not-relationship-grantable" },
      status: 409,
    });
    expect(await members()).toEqual([]);
    expect(await relationshipGrants()).toEqual([]);
    expect((await as(ada, "GET", "/boards/alpha/notes")).status).toBe(403);
  });

  it("adds a member and the access together, once accepted, and only at that board", async () => {
    const owner = new Client({ connectionString: ownerUrlFor(runtimeUrl) });
    await owner.connect();
    try {
      await acceptPermissionExpansions(owner, {
        observed,
        permissionIds: ["example.notes.read"],
      });
    } finally {
      await owner.end();
    }
    expect(await as(mo, "PUT", "/boards/alpha/members/u_ada")).toEqual({
      body: { created: true },
      status: 201,
    });
    const [member] = await members();
    expect(member).toMatchObject({ account_id: ada, board_id: "alpha" });
    expect(await relationshipGrants()).toEqual([
      {
        revoked: false,
        scope: "example.board:alpha",
        source_ref: `example:member:${member?.id}`,
        user_id: ada,
      },
    ]);
    expect(await as(ada, "GET", "/boards/alpha/notes")).toEqual({
      body: [{ body: "Alpha one", id: NOTE }],
      status: 200,
    });
    expect((await as(ada, "GET", "/boards/beta/notes")).status).toBe(403);
    // A retry finds both, and writes neither again.
    expect(await as(mo, "PUT", "/boards/alpha/members/u_ada")).toEqual({
      body: { created: false },
      status: 200,
    });
    expect(await relationshipGrants()).toHaveLength(1);
  });

  it("refuses an unknown Account and a caller who may not manage members, changing nothing", async () => {
    expect(await as(mo, "PUT", "/boards/alpha/members/u_nobody")).toEqual({
      body: { code: "ACCOUNT_NOT_FOUND" },
      status: 404,
    });
    expect((await as(lee, "PUT", "/boards/alpha/members/u_lee")).status).toBe(403);
    expect((await members()).map((row) => row.account_id)).toEqual([ada]);
    expect(await relationshipGrants()).toHaveLength(1);
  });

  it("keeps the member and the access when the revocation cannot complete, and removes both when it can", async () => {
    const [member] = await members();
    const holder = new Client({ connectionString: runtimeUrl });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query(
        `SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
           'ekklesia.relationship-source'::text, $1::text)::text, 0))`,
        [`example:member:${member?.id}`],
      );
      expect(await as(mo, "DELETE", "/boards/alpha/members/u_ada")).toEqual({
        body: { code: "TRY_AGAIN" },
        status: 503,
      });
      expect(await members()).toHaveLength(1);
      expect((await as(ada, "GET", "/boards/alpha/notes")).status).toBe(200);
      await holder.query("ROLLBACK");
    } finally {
      await holder.end();
    }
    expect(await as(mo, "DELETE", "/boards/alpha/members/u_ada")).toEqual({
      body: null,
      status: 204,
    });
    expect(await members()).toEqual([]);
    expect(await relationshipGrants()).toMatchObject([{ revoked: true, user_id: ada }]);
    expect((await as(ada, "GET", "/boards/alpha/notes")).status).toBe(403);
    expect(await as(mo, "DELETE", "/boards/alpha/members/u_ada")).toEqual({
      body: { code: "NOT_FOUND" },
      status: 404,
    });
  });

  it("records every change by the module, describing each, and none of its references", async () => {
    const records = (
      await admin.query<{ action: string; actor_kind: string; actor_id: string }>(
        `SELECT action, actor_kind, actor_id FROM ekklesia_core_security_audit
          WHERE action LIKE 'grant.relationship.%' ORDER BY position`,
      )
    ).rows;
    expect(records).toEqual([
      { action: "grant.relationship.create", actor_id: "example", actor_kind: "module" },
      { action: "grant.relationship.revoke", actor_id: "example", actor_kind: "module" },
    ]);
    const unattributed = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ekklesia_core_security_audit
        WHERE action = 'database.change.unattributed' AND metadata ->> 'table' = 'ekklesia_core_grant'`,
    );
    expect(unattributed.rows[0]?.n).toBe(0);
    const leaked = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ekklesia_core_security_audit AS a
        WHERE row_to_json(a)::text LIKE '%member:%'`,
    );
    expect(leaked.rows[0]?.n).toBe(0);
  });
});
