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
  parsePermissionId,
} from "@ekklesia/contracts";
import {
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createRoleStore,
  reconcilePermissionRecords,
} from "@ekklesia/core/authorization";
import { createValidatedPostgresPool } from "@ekklesia/core/database";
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
 * The template's scoped-authorization worked example (ADR 0076 §7, ADR 0094), as built and installed,
 * through Core's module runtime, its route gates, and its one evaluator, as the runtime role on real
 * PostgreSQL. An administrator gives Ada `example.notes.read` for board alpha only (a role bound to
 * `example.board`, assigned at `example.board:alpha`), and Sam unscoped (a grant); Lee holds nothing.
 * Only identity resolution is doubled: the principal comes from a test header.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const templateModule = path.join(repositoryRoot, "templates", "module");
const versions = { moduleSdkVersion: "0.2.15", platformVersion: "0.2.15" } as const;
const NOTES_READ = parsePermissionId("example.notes.read");

const ada = "u_ada" as EkklesiaUserId;
const sam = "u_sam" as EkklesiaUserId;
const lee = "u_lee" as EkklesiaUserId;
const NOTE = {
  alpha: "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a01",
  alphaTwo: "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a03",
  beta: "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a02",
};

let name: string;
let scratch: string;
let runtime: StartedModuleRuntime;
let closePool: () => Promise<void>;
let app: Hono;
const logged: string[] = [];

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-scoped-routes-"));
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
  name = `ekk_scoped_${process.pid}_${randomBytes(3).toString("hex")}`;
  const { runtimeUrl } = await createRestrictedDatabase(name, ["example_"]);
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: { ...versions, modulesDirectory, modulesDirectoryRequired: true },
  });
  await applyModuleMigrations({
    aggregate,
    database: createPostgresMigrationDatabase(ownerUrlFor(runtimeUrl)),
    privileges: privilegesFor(runtimeUrl, ["example_"]),
  });
  await assertRestrictedRuntime(runtimeUrl);

  const { pool, close } = createValidatedPostgresPool(runtimeUrl);
  const own = createValidatedPostgresPool(moduleUrlFor(runtimeUrl, "example"));
  closePool = async () => {
    await own.close();
    await close();
  };
  const db = createAuthorizationDrizzleView(pool);
  const modules = await discoverModules({ ...versions, modulesDirectory });
  const observed = composeObservedPermissions(modules);
  const registry = composePlatformPermissionRegistry(modules);
  await reconcilePermissionRecords(db, {
    actor: { kind: "system" },
    audit: { correlationId: "startup-1" },
    observed,
  });

  const client = new Client({ connectionString: runtimeUrl });
  await client.connect();
  try {
    for (const id of [ada, sam, lee]) {
      await client.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ($1, 'Member', $2, true, now(), now())`,
        [id, `${id}@example.test`],
      );
    }
    for (const [id, board, body] of [
      [NOTE.alpha, "alpha", "Alpha one"],
      [NOTE.beta, "beta", "Beta one"],
      [NOTE.alphaTwo, "alpha", "Alpha two"],
    ] as const) {
      await own.pool.query(
        "INSERT INTO example_board_notes (id, board_id, body) VALUES ($1, $2, $3)",
        [id, board, body],
      );
    }
  } finally {
    await client.end();
  }
  const actor = createUserActor("u_admin");
  const roles = createRoleStore(db, { registry });
  const boardReaders = await roles.createRole({
    actor,
    name: "Board readers",
    permissions: [NOTES_READ],
    scopeType: "example.board",
  });
  await roles.assignRole({
    actor,
    roleId: boardReaders.id,
    scope: "example.board:alpha",
    userId: ada,
  });
  await createAuthorizationStore(db).createGrant({
    actor,
    permission: NOTES_READ,
    sourceKind: "explicit",
    userId: sam,
  });

  const services: ModuleRuntimeServicesLookup = new Map([
    [
      "example",
      Object.freeze({ database: createModuleDatabaseExecutor(own.pool, { moduleId: "example" }) }),
    ],
  ]);
  runtime = await startModuleRuntime({ ...versions, modulesDirectory, services });
  app = new Hono();
  mountModuleHttpRoutes(app, runtime.routes, {
    configurations: new Map(),
    environment: "production",
    evaluator: createAuthorizationEvaluator({ facts: createAuthorizationFactsReader(db) }),
    log: (line) => logged.push(line),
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
    trustedOrigins: new Set(),
  });
}, 180_000);

afterAll(async () => {
  await runtime?.stop().catch(() => undefined);
  await closePool?.().catch(() => undefined);
  await dropRestrictedDatabase(name).catch(() => undefined);
  await rm(scratch, { force: true, recursive: true });
}, 120_000);

async function as(user: EkklesiaUserId, local: string) {
  const response = await app.request(`/api/v1/modules/example${local}`, {
    headers: { "x-test-user": user },
  });
  const text = await response.text();
  return { body: text.length > 0 ? (JSON.parse(text) as unknown) : null, status: response.status };
}

const bodies = (result: { body: unknown }) =>
  (result.body as { body: string }[]).map((note) => note.body);

describe("the template's scoped routes through Core (ADR 0094)", () => {
  it("lets a `param` route serve exactly the board the gate checked", async () => {
    expect(bodies(await as(ada, "/boards/alpha/notes"))).toEqual(["Alpha one", "Alpha two"]);
    // The route's one declared permission is named to a signed-in Account (ADR 0097 §10): never the
    // board, and the same denial for a board that does not exist, so nothing about it is disclosed.
    const denied = await as(ada, "/boards/beta/notes");
    expect(denied).toEqual({
      body: { code: "AUTHORIZATION_DENIED", permission: "example.notes.read" },
      status: 403,
    });
    expect(await as(ada, "/boards/no-such-board/notes")).toEqual(denied);
    expect(bodies(await as(sam, "/boards/beta/notes"))).toEqual(["Beta one"]);
    expect((await as(lee, "/boards/alpha/notes")).status).toBe(403);
  });

  it("lists, through `filter`, only the notes on boards each viewer holds", async () => {
    expect(bodies(await as(ada, "/notes"))).toEqual(["Alpha one", "Alpha two"]);
    expect(bodies(await as(sam, "/notes"))).toEqual(["Alpha one", "Beta one", "Alpha two"]);
    // Lee holds it nowhere: the `in-handler` gate refuses before the handler reads anything.
    expect((await as(lee, "/notes")).status).toBe(403);
  });

  it("answers a note the viewer may not read exactly as one that does not exist", async () => {
    expect(await as(ada, `/notes/${NOTE.alpha}`)).toEqual({
      body: { boardId: "alpha", body: "Alpha one", id: NOTE.alpha },
      status: 200,
    });
    const forbidden = await as(ada, `/notes/${NOTE.beta}`);
    const missing = await as(ada, "/notes/6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0aff");
    expect(forbidden).toEqual({ body: { code: "NOT_FOUND" }, status: 404 });
    expect(missing).toEqual(forbidden);
    expect((await as(sam, `/notes/${NOTE.beta}`)).status).toBe(200);
    // Every in-handler success asked first: the guard refused nothing.
    expect(logged).toEqual([]);
  });

  it("keeps the template's unscoped routes unscoped: a holder only at a board is not let in", async () => {
    // `example.records.read` accepts no scope type; nobody here holds it.
    expect((await as(ada, "/records")).status).toBe(403);
    expect(runtime.routes.map((route) => [route.path, route.scope])).toEqual([
      ["/records", null],
      ["/account-links", null],
      ["/boards/:boardId/notes", { param: "boardId", type: "example.board" }],
      ["/notes", "in-handler"],
      ["/notes/:noteId", "in-handler"],
      // The relationship-grant worked example (`module-relationship-grants.integration.ts`).
      ["/boards/:boardId/members/:accountId", { param: "boardId", type: "example.board" }],
      ["/boards/:boardId/members/:accountId", { param: "boardId", type: "example.board" }],
    ]);
  });
});
