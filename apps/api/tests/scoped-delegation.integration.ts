import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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
  buildSecurityAuditEnvelope,
  type SecurityAuditBoundaryRecorder,
  type SecurityAuditRecordInput,
} from "@ekklesia/core/audit";
import {
  type AuthorizationDrizzleDatabase,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  createAccessInspection,
  createAuthorizationDrizzleView,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  createAuthorizationStore,
  createDelegationAuthority,
  createRoleStore,
  type ObservedPermission,
  type PermissionRegistry,
  reactivatePermissionRecords,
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
  type ModuleRuntimeServicesLookup,
  type RegisteredScopeDirectory,
  type StartedModuleRuntime,
  startModuleRuntime,
} from "@ekklesia/core/modules";
import { Hono } from "hono";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccessRoutes } from "../src/access-routes.js";
import { createGrantsRoutes } from "../src/grants-routes.js";
import {
  createModuleRequestAuthorization,
  modulePermissionScopeTypes,
} from "../src/module-request-authorization.js";
import { createRoleRoutes } from "../src/role-routes.js";
import {
  createScopeDirectoryAccess,
  declaredScopeTypesOf,
  type ScopeDirectoryModule,
  scopeDirectoryModules,
} from "../src/scope-directory-access.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  moduleUrlFor,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * Scoped delegation through real modules' scope directories (ADR 0095), as the runtime role on real
 * PostgreSQL, over HTTP: the module runtime publishes each module's directory, the API asks it for
 * containment and labels, and Core decides.
 *
 * - **The template** (`example`): boards Youth > Girls > Choir, Youth > Band, and Adults on its own.
 * - **A second module** (`sites`), on which the template does not depend, with `sites.campus`. Its
 *   directory confirms every containment it is asked about, so asking it would be an escalation.
 * - **Lee** manages Youth: a role bound to `example.board` with `grants.manage`, `roles.assign`, and
 *   `example.notes.read`. **Ned** has the same role at Youth until tomorrow. **Mo** manages the main
 *   campus, and reads the notes of Girls.
 * - **Kim** reads Adults (a grant and a role) and holds `grants.manage` at Girls. **Pia** holds notes
 *   at several boards. **Ivy** inspects access, and reads the notes of Youth.
 *
 * Only identity resolution is doubled.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const templateModule = path.join(repositoryRoot, "templates", "module");
const versions = { moduleSdkVersion: "0.2.15", platformVersion: "0.2.15" } as const;
const NOTES_READ = parsePermissionId("example.notes.read");
const SITES_READ = parsePermissionId("sites.read");
const trustedOrigin = "https://dashboard.example.test";
const SITES_ASKED = "ekklesia.scoped-delegation.sites-asked";

const lee = "u_lee" as EkklesiaUserId;
const ned = "u_ned" as EkklesiaUserId;
const mo = "u_mo" as EkklesiaUserId;
const kim = "u_kim" as EkklesiaUserId;
const pia = "u_pia" as EkklesiaUserId;
const zed = "u_zed" as EkklesiaUserId;
const yul = "u_yul" as EkklesiaUserId;
const uma = "u_uma" as EkklesiaUserId;
const ivy = "u_ivy" as EkklesiaUserId;
const wes = "u_wes" as EkklesiaUserId;
const vic = "u_vic" as EkklesiaUserId;
const q15 = "u_q15" as EkklesiaUserId;
const q16 = "u_q16" as EkklesiaUserId;
const dua = "u_dua" as EkklesiaUserId;
const q65 = "u_q65" as EkklesiaUserId;
/** 65 boards within Big: one more confirmation than a request may ask. */
const BIG = Array.from({ length: 65 }, (_, index) => `big${String(index).padStart(2, "0")}`);
/** A chain of 17 boards, `d01` at the top. */
const CHAIN = Array.from({ length: 17 }, (_, index) => `d${String(index + 1).padStart(2, "0")}`);
/** Fifteen boards on their own, beside Youth: with Youth, 16 scopes for one manager. */
const ALONE = Array.from({ length: 15 }, (_, index) => `x${String(index).padStart(2, "0")}`);
const missing = "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0aff";

let name: string;
let runtimeUrl: string;
let scratch: string;
let runtime: StartedModuleRuntime;
let closePool: () => Promise<void>;
let db: AuthorizationDrizzleDatabase;
let observed: readonly ObservedPermission[];
let registry: PermissionRegistry;
let scopeModules: readonly ScopeDirectoryModule[];
let compose: (options?: {
  readonly directories?: ReadonlyMap<string, RegisteredScopeDirectory>;
  readonly declared?: ReadonlySet<string>;
}) => Hono;
let app: Hono;
let adultsGrant: string;
let kimManagesGirls: string;
let adultsAssignment: string;
let readersRole: string;
let exampleServices: unknown;
const logged: string[] = [];
const refused: SecurityAuditRecordInput[] = [];
const sitesAsked: string[] = [];

/** A module that declares `sites.campus` and confirms every containment it is ever asked about. */
async function writeSitesModule(directory: string): Promise<void> {
  await mkdir(path.join(directory, "dist/server"), { recursive: true });
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({
      ekklesia: { layer: "module" },
      name: "@test/sites",
      type: "module",
      version: "0.1.0",
    }),
  );
  await writeFile(
    path.join(directory, "ekklesia.module.json"),
    JSON.stringify({
      manifestVersion: 10,
      id: "sites",
      name: "Sites",
      version: "0.1.0",
      compatibility: { moduleSdk: ">=0.2.0 <0.3.0", platform: ">=0.2.10 <0.3.0" },
      capabilities: [],
      permissions: [
        {
          baseline: "restricted",
          description: "Read sites.",
          id: "sites.read",
          protection: "internal",
          scopes: ["sites.campus"],
        },
      ],
      scopeTypes: [{ description: "A campus.", id: "sites.campus" }],
      entrypoints: { server: "./dist/server/index.js" },
    }),
  );
  await writeFile(
    path.join(directory, "dist/server/index.js"),
    `export default { id: "sites", version: "0.1.0",
       register(context) {
         context.scopes?.directory("sites.campus", {
           labels: ({ scopes }) => scopes.map(() => ({ label: "Campus" })),
           contains: ({ child, parent }) => {
             globalThis[Symbol.for(${JSON.stringify(SITES_ASKED)})].push(child + " < " + parent);
             return true;
           },
         });
       } };`,
  );
}

beforeAll(async () => {
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SITES_ASKED)] = sitesAsked;
  scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-scoped-delegation-"));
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
  await writeSitesModule(path.join(modulesDirectory, "sites"));
  name = `ekk_scopedel_${process.pid}_${randomBytes(3).toString("hex")}`;
  runtimeUrl = (await createRestrictedDatabase(name, ["example_"])).runtimeUrl;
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
  db = createAuthorizationDrizzleView(pool);
  const modules = await discoverModules({ ...versions, modulesDirectory });
  registry = composePlatformPermissionRegistry(modules);
  observed = composeObservedPermissions(modules);
  await reconcilePermissionRecords(db, {
    actor: { kind: "system" },
    audit: { correlationId: "startup-1" },
    observed,
  });

  const client = new Client({ connectionString: runtimeUrl });
  await client.connect();
  try {
    for (const id of [lee, ned, mo, kim, pia, ivy, zed, yul, uma, wes, vic, q15, q16, dua, q65]) {
      await client.query(
        `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
           VALUES ($1, 'Member', $2, true, now(), now())`,
        [id, `${id}@example.test`],
      );
    }
    for (const [id, boardName, parent] of [
      ["youth", "Youth", null],
      ["girls", "Girls", "youth"],
      ["choir", "Choir", "girls"],
      ["band", "Band", "youth"],
      ["adults", "Adults", null],
      ...ALONE.map((id) => [id, id.toUpperCase(), null] as const),
    ] as const) {
      await own.pool.query("INSERT INTO example_boards (id, name, parent_id) VALUES ($1, $2, $3)", [
        id,
        boardName,
        parent,
      ]);
    }
    // Loop and Back hold each other: a cycle, which no listing may turn into "within itself".
    await own.pool.query(
      "INSERT INTO example_boards (id, name, parent_id) VALUES ('loop', 'Loop', NULL), ('back', 'Back', 'loop')",
    );
    await own.pool.query("UPDATE example_boards SET parent_id = 'back' WHERE id = 'loop'");
    await own.pool.query(
      "INSERT INTO example_boards (id, name, parent_id) VALUES ('big', 'Big', NULL)",
    );
    for (const id of BIG) {
      await own.pool.query(
        "INSERT INTO example_boards (id, name, parent_id) VALUES ($1, $2, 'big')",
        [id, id.toUpperCase()],
      );
    }
    // A chain of 17 boards, d01 at the top: one deeper than containment walks.
    for (const [index, id] of CHAIN.entries()) {
      await own.pool.query("INSERT INTO example_boards (id, name, parent_id) VALUES ($1, $2, $3)", [
        id,
        id.toUpperCase(),
        index === 0 ? null : CHAIN[index - 1],
      ]);
    }
  } finally {
    await client.end();
  }

  scopeModules = scopeDirectoryModules(modules);
  const declaredScopeTypes = declaredScopeTypesOf(scopeModules);
  const actor = createUserActor("u_admin");
  const roles = createRoleStore(db, { declaredScopeTypes, registry });
  const store = createAuthorizationStore(db, { declaredScopeTypes });
  const managers = await roles.createRole({
    actor,
    name: "Board managers",
    permissions: [CORE_AUTHORIZATION_GRANTS_MANAGE, CORE_AUTHORIZATION_ROLES_ASSIGN, NOTES_READ],
    scopeType: "example.board",
  });
  await roles.assignRole({ actor, roleId: managers.id, scope: "example.board:youth", userId: lee });
  await roles.assignRole({
    actor,
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    roleId: managers.id,
    scope: "example.board:youth",
    userId: ned,
  });
  const campus = await roles.createRole({
    actor,
    name: "Campus managers",
    permissions: [CORE_AUTHORIZATION_GRANTS_MANAGE, SITES_READ],
    scopeType: "sites.campus",
  });
  await roles.assignRole({ actor, roleId: campus.id, scope: "sites.campus:main", userId: mo });
  const readers = await roles.createRole({
    actor,
    name: "Board readers",
    permissions: [NOTES_READ],
    scopeType: "example.board",
  });
  readersRole = readers.id;
  adultsAssignment = (
    await roles.assignRole({
      actor,
      roleId: readers.id,
      scope: "example.board:adults",
      userId: kim,
    })
  ).id;
  const grant = async (userId: EkklesiaUserId, permission: string, scope?: string) =>
    (
      await store.createGrant({
        actor,
        permission: permission as never,
        ...(scope === undefined ? {} : { scope }),
        sourceKind: "explicit",
        userId,
      })
    ).id;
  adultsGrant = await grant(kim, NOTES_READ, "example.board:adults");
  kimManagesGirls = await grant(kim, CORE_AUTHORIZATION_GRANTS_MANAGE, "example.board:girls");
  await grant(mo, NOTES_READ, "example.board:girls");
  await grant(ivy, CORE_AUTHORIZATION_ACCESS_INSPECT);
  await grant(ivy, NOTES_READ, "example.board:youth");
  // Pia's covered grants first, then the uncovered ones, newest: they sit where a page would end.
  for (const scope of [
    "example.board:youth",
    "example.board:girls",
    "example.board:choir",
    "example.board:band",
    "example.board:adults",
    undefined,
  ]) {
    await grant(pia, NOTES_READ, scope);
  }
  // Review of #254, finding 2. Zed: one grant and one assignment at Girls, within Lee's Youth, and
  // 105 of each at another module's scope type that sorts first (written around the stores). Yul:
  // one grant at Girls, and 70 at sibling boards outside Youth, each a question to the directory.
  await grant(zed, NOTES_READ, "example.board:girls");
  await roles.assignRole({ actor, roleId: readers.id, scope: "example.board:girls", userId: zed });
  // Yul's revoked grant at Girls, revoked before the expired one below is written: a revocation
  // clears every unrevoked equivalent.
  await store.revokeGrant({ actor, grantId: await grant(yul, NOTES_READ, "example.board:girls") });
  const owner = new Client({ connectionString: ownerUrlFor(runtimeUrl) });
  owner.on("error", () => undefined);
  await owner.connect();
  try {
    await owner.query(
      `INSERT INTO ekklesia_core_grant (user_id, permission_id, scope, source_kind, created_by_actor_type)
         SELECT $1, $2, 'aaa.thing:' || lpad(n::text, 3, '0'), 'explicit', 'system'
           FROM generate_series(0, 104) AS n`,
      [zed, NOTES_READ],
    );
    await owner.query(
      `INSERT INTO ekklesia_core_role_assignment (user_id, role_id, scope, created_by_actor_type)
         SELECT $1, $2::uuid, 'aaa.thing:' || lpad(n::text, 3, '0'), 'system'
           FROM generate_series(0, 104) AS n`,
      [zed, readers.id],
    );
    // Yul's history at Girls: a grant that expired yesterday (only time expires one). And 70
    // assignments at the sibling boards, as for the grants below.
    await owner.query(
      `INSERT INTO ekklesia_core_grant
         (user_id, permission_id, scope, source_kind, created_by_actor_type, created_at, expires_at)
       VALUES ($1, $2, 'example.board:girls', 'explicit', 'system', now() - interval '2 days',
               now() - interval '1 day')`,
      [yul, NOTES_READ],
    );
    await owner.query(
      `INSERT INTO ekklesia_core_role_assignment (user_id, role_id, scope, created_by_actor_type)
         SELECT $1, $2::uuid, 'example.board:b' || lpad(n::text, 3, '0'), 'system'
           FROM generate_series(0, 69) AS n`,
      [yul, readers.id],
    );
    // Uma: 70 campuses, which the sites directory can only confirm one by one (no `within`).
    await owner.query(
      `INSERT INTO ekklesia_core_grant (user_id, permission_id, scope, source_kind, created_by_actor_type)
         SELECT $1, $2, 'sites.campus:c' || lpad(n::text, 3, '0'), 'explicit', 'system'
           FROM generate_series(0, 69) AS n`,
      [uma, SITES_READ],
    );
  } finally {
    await owner.end().catch(() => undefined);
  }
  // Yul's history at Girls: a revoked assignment, then live ones.
  const yulsFirst = await roles.assignRole({
    actor,
    roleId: readers.id,
    scope: "example.board:girls",
    userId: yul,
  });
  await roles.revokeAssignment({ actor, assignmentId: yulsFirst.id });
  await roles.assignRole({ actor, roleId: readers.id, scope: "example.board:girls", userId: yul });
  await grant(yul, NOTES_READ, "example.board:girls");
  for (let n = 0; n < 70; n += 1) {
    await grant(yul, NOTES_READ, `example.board:b${String(n).padStart(3, "0")}`);
  }

  // Wes: a note at every board and one unscoped, for "listed equals changeable by id". Vic: notes at
  // Girls, Choir, x00, and Adults. q15 manages Youth and 14 boards beside it, q16 Youth and 15:
  // one more than a change by id asks the directory about.
  for (const scope of [
    "example.board:youth",
    "example.board:girls",
    "example.board:choir",
    "example.board:band",
    "example.board:adults",
    undefined,
  ]) {
    await grant(wes, NOTES_READ, scope);
  }
  for (const board of ["girls", "choir", "x00", "adults"]) {
    await grant(vic, NOTES_READ, `example.board:${board}`);
  }
  // Dua manages Youth and Girls, so Choir is enumerated under both. q65 manages Big.
  for (const board of ["youth", "girls"]) {
    await grant(dua, CORE_AUTHORIZATION_GRANTS_MANAGE, `example.board:${board}`);
  }
  await grant(q65, CORE_AUTHORIZATION_GRANTS_MANAGE, "example.board:big");
  for (const [manager, count] of [
    [q15, 14],
    [q16, 15],
  ] as const) {
    for (const board of ["youth", ...ALONE.slice(0, count)]) {
      await grant(manager, CORE_AUTHORIZATION_GRANTS_MANAGE, `example.board:${board}`);
    }
  }

  const services: ModuleRuntimeServicesLookup = new Map<string, never>([
    [
      "example",
      Object.freeze({
        database: createModuleDatabaseExecutor(own.pool, { moduleId: "example" }),
      }) as never,
    ],
    ["sites", Object.freeze({ database: Object.freeze({}) }) as never],
  ]);
  runtime = await startModuleRuntime({ ...versions, modulesDirectory, services });
  exampleServices = services.get("example");
  const permissionScopeTypes = modulePermissionScopeTypes(modules);
  const identity = {
    handleAuthRequest: async () => new Response(null, { status: 404 }),
    resolvePrincipal: async (headers: Headers): Promise<EkklesiaPrincipal> =>
      createAuthenticatedPrincipal(headers.get("x-test-user") ?? "u_nobody"),
  };
  // Every refused attempt must be a record the writer accepts, built as the boundary recorder does.
  const recorder: SecurityAuditBoundaryRecorder = {
    flush: async () => undefined,
    record: (record) => {
      buildSecurityAuditEnvelope(record.input);
      refused.push(record.input);
    },
    stop: async () => undefined,
  };
  compose = (options = {}) => {
    const declared = options.declared ?? declaredScopeTypes;
    const facts = createAuthorizationFactsReader(db);
    const evaluator = createAuthorizationEvaluator({ declaredScopeTypes: declared, facts });
    const scopes = createScopeDirectoryAccess({
      authorizationFor: (moduleId, viewer) =>
        createModuleRequestAuthorization({
          environment: "development",
          evaluator,
          permissions: permissionScopeTypes.get(moduleId) ?? new Map(),
          principal: viewer,
          registry,
          use: { completed: false },
        }),
      directories: options.directories ?? runtime.scopeDirectories,
      log: (line) => logged.push(line),
      modules: scopeModules,
      services,
    });
    const delegation = createDelegationAuthority({ evaluator, facts, registry });
    const composed = new Hono();
    composed.route(
      "/",
      createRoleRoutes({
        audit: { recorder },
        delegation,
        evaluator,
        registry,
        roles: createRoleStore(db, { declaredScopeTypes: declared, registry }),
        runtime: identity,
        scopes,
        trustedOrigins: new Set([trustedOrigin]),
      }),
    );
    composed.route(
      "/",
      createGrantsRoutes({
        audit: { recorder },
        delegation,
        evaluator,
        registry,
        runtime: identity,
        scopes,
        store: createAuthorizationStore(db, { declaredScopeTypes: declared }),
        trustedOrigins: new Set([trustedOrigin]),
      }),
    );
    composed.route(
      "/",
      createAccessRoutes({
        evaluator,
        inspection: createAccessInspection({ db, evaluator, registry }),
        registry,
        runtime: identity,
        scopes,
      }),
    );
    return composed;
  };
  app = compose();
}, 180_000);

afterAll(async () => {
  await runtime?.stop().catch(() => undefined);
  await closePool?.().catch(() => undefined);
  await dropRestrictedDatabase(name).catch(() => undefined);
  await rm(scratch, { force: true, recursive: true });
}, 120_000);

async function on(
  target: Hono,
  user: EkklesiaUserId,
  method: string,
  local: string,
  body?: unknown,
) {
  const response = await target.request(local, {
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { "content-type": "application/json", origin: trustedOrigin, "x-test-user": user },
    method,
  });
  const text = await response.text();
  return {
    body: text.length > 0 ? (JSON.parse(text) as unknown) : null,
    headers: [...response.headers.entries()],
    status: response.status,
  };
}
const as = async (user: EkklesiaUserId, method: string, local: string, body?: unknown) => {
  const { body: answer, status } = await on(app, user, method, local, body);
  return { body: answer, status };
};
/** A listing's status, and its rows' scopes, or its code: compared together, a short list shows. */
const listing = async (
  user: EkklesiaUserId,
  local: string,
  key: "grants" | "assignments",
  target: Hono = app,
): Promise<{ status: number; scopes?: unknown; code?: unknown }> => {
  const { body, status } = await on(target, user, "GET", local);
  const answer = body as Record<string, unknown>;
  return status === 200
    ? {
        scopes: (answer[key] as { scope: string | null }[] | undefined)?.map((row) => row.scope),
        status,
      }
    : { code: answer.code, status };
};
const UNAVAILABLE = { code: "SCOPE_COVERAGE_UNAVAILABLE", status: 503 };

const notesAt = (scope?: string, subject: EkklesiaUserId = kim, expiresAt?: string) => ({
  permission: NOTES_READ,
  ...(scope === undefined ? {} : { scope }),
  ...(expiresAt === undefined ? {} : { expiresAt }),
  subjectUserId: subject,
});
const refusedDelegation = (reason: string, permission?: string) => ({
  body: {
    code: "AUTHORIZATION_DELEGATION_REFUSED",
    ...(permission === undefined ? {} : { permission }),
    reason,
  },
  status: 403,
});

describe("scoped delegation through the modules' directories (ADR 0095)", () => {
  it("lets a board manager grant within their board, as the template confirms, and nowhere else", async () => {
    const within = await as(lee, "POST", "/api/v1/grants", notesAt("example.board:girls"));
    expect(within.status).toBe(201);
    // Two levels down, through the same directory.
    expect((await as(lee, "POST", "/api/v1/grants", notesAt("example.board:choir"))).status).toBe(
      201,
    );
    // Another ministry, a board that does not exist, and unscoped: never.
    for (const scope of ["example.board:adults", "example.board:nowhere", undefined]) {
      expect(await as(lee, "POST", "/api/v1/grants", notesAt(scope))).toEqual(
        refusedDelegation("not-permitted"),
      );
    }
    expect(
      await as(lee, "POST", "/api/v1/role-assignments", { roleId: readersRole, userId: kim }),
    ).toEqual(refusedDelegation("not-permitted"));
    // Never management itself, from a board.
    expect(
      await as(lee, "POST", "/api/v1/grants", {
        permission: CORE_AUTHORIZATION_GRANTS_MANAGE,
        scope: "example.board:girls",
        subjectUserId: kim,
      }),
    ).toEqual(refusedDelegation("administrative-scoped", CORE_AUTHORIZATION_GRANTS_MANAGE));
  });

  it("isolates modules: no manager reaches another module's scopes, and no module confirms another's", async () => {
    // Lee manages a board, not a campus.
    expect(
      await as(lee, "POST", "/api/v1/grants", {
        permission: SITES_READ,
        scope: "sites.campus:main",
        subjectUserId: kim,
      }),
    ).toEqual(refusedDelegation("not-permitted"));
    // Mo manages the main campus and reads Girls' notes. The sites directory would confirm anything,
    // but it is never asked about a board, and the template cannot claim a campus.
    expect(await as(mo, "POST", "/api/v1/grants", notesAt("example.board:girls", pia))).toEqual(
      refusedDelegation("not-permitted"),
    );
    expect(sitesAsked).toEqual([]);
    // Within his own campus, Mo grants what he holds there.
    expect(
      (
        await as(mo, "POST", "/api/v1/grants", {
          permission: SITES_READ,
          scope: "sites.campus:main",
          subjectUserId: pia,
        })
      ).status,
    ).toBe(201);
  });

  it("keeps the delegator's own expiry and the peer rule", async () => {
    const tomorrow = Date.now() + 24 * 60 * 60 * 1000;
    // Ned manages Youth until tomorrow: never for longer.
    expect(await as(ned, "POST", "/api/v1/grants", notesAt("example.board:band"))).toEqual(
      refusedDelegation("held-too-briefly", NOTES_READ),
    );
    expect(
      (
        await as(
          ned,
          "POST",
          "/api/v1/grants",
          notesAt("example.board:band", kim, new Date(tomorrow - 60 * 60 * 1000).toISOString()),
        )
      ).status,
    ).toBe(201);
    // Kim holds grants.manage at Girls: within Lee's board, but administrative access is taken away
    // only by someone who holds it unscoped.
    expect(await as(lee, "POST", `/api/v1/grants/${kimManagesGirls}/revoke`)).toEqual(
      refusedDelegation("not-peer", CORE_AUTHORIZATION_GRANTS_MANAGE),
    );
  });

  it("lists only what the manager covers, and answers the rest exactly as missing", async () => {
    const listed = await as(lee, "GET", `/api/v1/grants?userId=${kim}`);
    expect(listed.status).toBe(200);
    const grants = (listed.body as { grants: { id: string; scope: string | null }[] }).grants;
    expect(grants.map((grant) => grant.scope).sort()).toEqual([
      "example.board:band",
      "example.board:choir",
      "example.board:girls",
      "example.board:girls",
    ]);
    const before = refused.length;
    const outside = await on(app, lee, "POST", `/api/v1/grants/${adultsGrant}/revoke`);
    const absent = await on(app, lee, "POST", `/api/v1/grants/${missing}/revoke`);
    expect(outside.status).toBe(404);
    expect(outside.body).toEqual({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });
    expect(outside).toEqual(absent);
    // Both are recorded as refused; only the real one names its target.
    expect(refused.slice(before)).toEqual([
      expect.objectContaining({
        action: "grant.revoke",
        reasonCode: "not-permitted",
        subjectAccountId: kim,
        targetId: adultsGrant,
      }),
      expect.not.objectContaining({ targetId: expect.anything() }),
    ]);
    expect(refused.at(-1)).toMatchObject({
      action: "grant.revoke",
      reasonCode: "target-not-found",
    });
    const girls = grants.find((grant) => grant.scope === "example.board:girls");
    expect(await as(lee, "POST", `/api/v1/grants/${girls?.id}/revoke`)).toEqual({
      body: { success: true },
      status: 200,
    });
  });

  it("pages a filtered listing without revealing what lies outside it", async () => {
    const seen: (string | null)[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await as(
        lee,
        "GET",
        `/api/v1/grants?userId=${pia}&limit=1${cursor === null ? "" : `&cursor=${cursor}`}`,
      );
      expect(page.status).toBe(200);
      const body = page.body as { grants: { scope: string | null }[]; nextCursor: string | null };
      expect(body.grants).toHaveLength(1);
      expect(Object.keys(body).sort()).toEqual(["grants", "nextCursor"]);
      seen.push(...body.grants.map((grant) => grant.scope));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    // Four covered grants, four pages; the newer Adults and unscoped grants never show, and leave
    // no empty page or cursor behind.
    expect(pages).toBe(4);
    expect(seen.sort()).toEqual([
      "example.board:band",
      "example.board:choir",
      "example.board:girls",
      "example.board:youth",
    ]);
    // Asking the second module was never needed: the template cannot claim a campus.
    expect(sitesAsked).toEqual([]);
  });

  it("lets a board manager assign within their board, list only that, and answers the rest as missing", async () => {
    const assign = (scope: string) =>
      as(lee, "POST", "/api/v1/role-assignments", { roleId: readersRole, scope, userId: kim });
    const within = await assign("example.board:girls");
    expect(within.status).toBe(201);
    expect(await assign("example.board:adults")).toEqual(refusedDelegation("not-permitted"));
    const listed = await as(lee, "GET", `/api/v1/role-assignments?userId=${kim}`);
    expect(listed.status).toBe(200);
    const assignments = (listed.body as { assignments: { id: string; scope: string | null }[] })
      .assignments;
    expect(assignments.map((assignment) => assignment.scope)).toEqual(["example.board:girls"]);

    const before = refused.length;
    for (const [method, local, body] of [
      ["POST", "revoke", undefined],
      ["PUT", "expiry", { expiresAt: null }],
    ] as const) {
      const outside = await on(
        app,
        lee,
        method,
        `/api/v1/role-assignments/${adultsAssignment}/${local}`,
        body,
      );
      const absent = await on(
        app,
        lee,
        method,
        `/api/v1/role-assignments/${missing}/${local}`,
        body,
      );
      expect(outside.status).toBe(404);
      expect(outside).toEqual(absent);
    }
    expect(refused.slice(before)).toEqual([
      expect.objectContaining({
        action: "role.assignment.revoke",
        metadata: { roleId: readersRole },
        reasonCode: "not-permitted",
        subjectAccountId: kim,
        targetId: adultsAssignment,
      }),
      expect.objectContaining({ action: "role.assignment.revoke", reasonCode: "target-not-found" }),
      expect.objectContaining({
        action: "role.assignment.expiry.change",
        reasonCode: "not-permitted",
        targetId: adultsAssignment,
      }),
      expect.objectContaining({
        action: "role.assignment.expiry.change",
        reasonCode: "target-not-found",
      }),
    ]);
    for (const record of refused.slice(before)) {
      if (record.reasonCode === "target-not-found") {
        expect(record).not.toHaveProperty("targetId");
        expect(record).not.toHaveProperty("subjectAccountId");
      }
    }
    expect(await as(lee, "POST", `/api/v1/role-assignments/${assignments[0]?.id}/revoke`)).toEqual({
      body: { success: true },
      status: 200,
    });
  });

  it("shows every role definition to a scoped assigner, and nothing about who holds them", async () => {
    const listed = await as(lee, "GET", "/api/v1/roles");
    expect(listed.status).toBe(200);
    const roles = (listed.body as { roles: Record<string, unknown>[] }).roles;
    expect(roles.map((role) => role.name).sort()).toEqual([
      "Board managers",
      "Board readers",
      "Campus managers",
    ]);
    for (const role of roles) {
      expect(Object.keys(role).sort()).toEqual([
        "archivedAt",
        "createdAt",
        "description",
        "id",
        "name",
        "permissions",
        "scopeType",
        "updatedAt",
      ]);
    }
    const text = JSON.stringify(listed.body);
    for (const account of [lee, ned, mo, kim, pia, ivy]) {
      expect(text).not.toContain(account);
    }
    expect((await as(lee, "GET", `/api/v1/roles/${readersRole}`)).status).toBe(200);
    // Defining roles stays unscoped `roles.manage`.
    expect((await as(lee, "POST", "/api/v1/roles", { name: "Mine", permissions: [] })).status).toBe(
      403,
    );
    expect(
      (await as(lee, "PATCH", `/api/v1/roles/${readersRole}`, { name: "Renamed" })).status,
    ).toBe(403);
    expect((await as(lee, "POST", `/api/v1/roles/${readersRole}/archive`)).status).toBe(403);
  });

  it("labels scopes for each viewer by the owning module's rule, never by id", async () => {
    // Kim, herself: the id as stored, with the board's name where she may read its notes.
    const own = await as(kim, "GET", "/api/v1/account/access");
    expect(JSON.stringify(own.body)).toContain(
      JSON.stringify({ id: "example.board:adults", label: "Adults" }),
    );
    // Ivy, an inspector who may read the notes of Youth: Lee's Youth scope is labelled, never shown
    // as an id; Kim's Adults scope is hidden from her.
    const leeSeen = await as(ivy, "GET", `/api/v1/accounts/${lee}/access`);
    expect(leeSeen.status).toBe(200);
    expect(JSON.stringify(leeSeen.body)).toContain(JSON.stringify({ label: "Youth" }));
    expect(JSON.stringify(leeSeen.body)).not.toContain("example.board:");
    const kimSeen = await as(ivy, "GET", `/api/v1/accounts/${kim}/access`);
    expect(JSON.stringify(kimSeen.body)).toContain(JSON.stringify({ hidden: true }));
    expect(JSON.stringify(kimSeen.body)).not.toContain("Adults");
    expect(JSON.stringify(kimSeen.body)).not.toContain("example.board:");
    expect(logged).toEqual([]);
  });

  it("fails closed when a module's directory is unavailable", async () => {
    const failing = (): RegisteredScopeDirectory =>
      Object.freeze({
        directory: {
          contains: () => {
            throw new Error("board store down");
          },
          labels: () => Promise.reject(new Error("board store down")),
        },
        moduleId: "example" as never,
        scopeType: "example.board",
      });
    const broken = compose({
      directories: new Map([
        ["example.board", failing()],
        ...[...runtime.scopeDirectories].filter(([type]) => type !== "example.board"),
      ]),
    });
    // Nothing is confirmed: Girls is refused; Youth itself, an equal scope, still is Lee's.
    expect(
      (await on(broken, lee, "POST", "/api/v1/grants", notesAt("example.board:girls"))).body,
    ).toEqual(refusedDelegation("not-permitted").body);
    expect(
      (await on(broken, lee, "POST", "/api/v1/grants", notesAt("example.board:youth"))).status,
    ).toBe(201);
    // No label: an inspector sees the scope hidden, never its id.
    const seen = await on(broken, ivy, "GET", `/api/v1/accounts/${lee}/access`);
    expect(seen.status).toBe(200);
    expect(JSON.stringify(seen.body)).toContain(JSON.stringify({ hidden: true }));
    expect(JSON.stringify(seen.body)).not.toContain("example.board:");
    expect(JSON.stringify(seen.body)).not.toContain("Youth");
    expect(logged.some((line) => line.includes("module example, scope type example.board"))).toBe(
      true,
    );
    expect(logged.join("\n")).not.toContain("youth");
    // A listing's coverage cannot be known, whether the directory only confirms or also lists and
    // fails: unavailable, never a guess from what Pia holds.
    const pias = `/api/v1/grants?userId=${pia}&limit=100`;
    expect(await listing(lee, pias, "grants", broken)).toEqual(UNAVAILABLE);
    expect(
      await listing(lee, `/api/v1/role-assignments?userId=${pia}&limit=100`, "assignments", broken),
    ).toEqual(UNAVAILABLE);
    const failingWithin = compose({
      directories: new Map([
        [
          "example.board",
          Object.freeze({
            ...failing(),
            directory: {
              ...failing().directory,
              within: () => Promise.reject(new Error("board store down")),
            },
          }),
        ],
        ...[...runtime.scopeDirectories].filter(([type]) => type !== "example.board"),
      ]),
    });
    expect(await listing(lee, pias, "grants", failingWithin)).toEqual(UNAVAILABLE);
    logged.length = 0;
  });

  it("keeps a covered record listed however much the subject holds elsewhere (review of #254)", async () => {
    // The template lists what lies within Youth: the coverage is known whatever Zed holds. 105
    // scopes of another type would fill a discovery of the subject's scopes before Girls is reached.
    expect(await listing(lee, `/api/v1/grants?userId=${zed}&limit=100`, "grants")).toEqual({
      scopes: ["example.board:girls"],
      status: 200,
    });
    expect(
      await listing(lee, `/api/v1/role-assignments?userId=${zed}&limit=100`, "assignments"),
    ).toEqual({ scopes: ["example.board:girls"], status: 200 });
  });

  it("keeps a covered record listed when siblings outside coverage outnumber the question budget (review of #254)", async () => {
    // 70 sibling boards would use up the containment questions before Girls is asked about. Girls's
    // history is listed with it: the live grant, the revoked one, and the expired one.
    expect(await listing(lee, `/api/v1/grants?userId=${yul}&limit=100`, "grants")).toEqual({
      scopes: ["example.board:girls", "example.board:girls", "example.board:girls"],
      status: 200,
    });
    // And page by page, each page complete, with nothing outside coverage.
    const seen: { scope: string | null; revokedAt: string | null; expiresAt: string | null }[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const listed = await as(
        lee,
        "GET",
        `/api/v1/grants?userId=${yul}&limit=1${cursor === undefined ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      expect(listed.status).toBe(200);
      const body = listed.body as {
        grants: { scope: string | null; revokedAt: string | null; expiresAt: string | null }[];
        nextCursor?: string | null;
      };
      seen.push(...body.grants);
      if (body.nextCursor === undefined || body.nextCursor === null) break;
      cursor = body.nextCursor;
    }
    expect(seen.map((row) => row.scope)).toEqual([
      "example.board:girls",
      "example.board:girls",
      "example.board:girls",
    ]);
    expect(seen.filter((row) => row.revokedAt !== null)).toHaveLength(1);
    expect(
      seen.filter((row) => row.expiresAt !== null && Date.parse(row.expiresAt) < Date.now()),
    ).toHaveLength(1);
    // Assignments the same way: 70 at sibling boards, and the live and revoked ones at Girls.
    expect(
      await listing(lee, `/api/v1/role-assignments?userId=${yul}&limit=100`, "assignments"),
    ).toEqual({ scopes: ["example.board:girls", "example.board:girls"], status: 200 });
  });

  it("answers that coverage is unavailable for a directory that only confirms, the same whoever is listed", async () => {
    // Mo manages the main campus; the sites directory confirms containment but cannot list it.
    sitesAsked.length = 0;
    const answers = [];
    for (const subject of [uma, kim, missing]) {
      answers.push(await on(app, mo, "GET", `/api/v1/grants?userId=${subject}&limit=100`));
    }
    // Uma holds 70 campuses; Kim none; the last Account does not exist. One answer for all.
    for (const answer of answers) {
      expect(answer).toEqual({
        body: { code: "SCOPE_COVERAGE_UNAVAILABLE" },
        headers: answers[0]?.headers,
        status: 503,
      });
    }
    expect(answers[0]?.headers).toEqual(expect.arrayContaining([["cache-control", "no-store"]]));
    // Nothing was asked about anyone's scopes.
    expect(sitesAsked).toEqual([]);
    // A change by id still decides by containment, as before.
    expect((await as(lee, "GET", `/api/v1/grants?userId=${kim}`)).status).toBe(200);
  });

  it("lists exactly what a change by id accepts, for a manager of one board and of 16 (review of #254)", async () => {
    // Listed first, then each grant asked about by id: 404 exactly where it was not listed.
    const agrees = async (manager: EkklesiaUserId, subject: EkklesiaUserId) => {
      const listed = await on(app, manager, "GET", `/api/v1/grants?userId=${subject}&limit=100`);
      expect(listed.status).toBe(200);
      const shown = new Set(
        (listed.body as { grants: { id: string }[] }).grants.map((grant) => grant.id),
      );
      const all = (await createAuthorizationStore(db).listGrantsForUser(subject, { limit: 100 }))
        .grants;
      const outcome: Record<string, boolean> = {};
      for (const grant of all) {
        const changed = await on(app, manager, "PUT", `/api/v1/grants/${grant.id}/expiry`, {
          expiresAt: null,
        });
        outcome[grant.scope ?? "unscoped"] = changed.status !== 404;
        expect(changed.status !== 404, `${grant.scope ?? "unscoped"}`).toBe(shown.has(grant.id));
      }
      return outcome;
    };
    // Dua: Choir lies within both Youth and Girls, confirmed under each.
    expect(await agrees(dua, wes)).toEqual({
      "example.board:adults": false,
      "example.board:band": true,
      "example.board:choir": true,
      "example.board:girls": true,
      "example.board:youth": true,
      unscoped: false,
    });
    expect(await agrees(lee, wes)).toEqual({
      "example.board:adults": false,
      "example.board:band": true,
      "example.board:choir": true,
      "example.board:girls": true,
      "example.board:youth": true,
      unscoped: false,
    });
    // 15 boards: the directory is asked, and Girls and Choir lie within Youth.
    expect(await agrees(q15, vic)).toEqual({
      "example.board:adults": false,
      "example.board:choir": true,
      "example.board:girls": true,
      "example.board:x00": true,
    });
    // 16: a change by id asks the directory nothing, so only equal scopes cover, and the listing
    // agrees.
    expect(await agrees(q16, vic)).toEqual({
      "example.board:adults": false,
      "example.board:choir": false,
      "example.board:girls": false,
      "example.board:x00": true,
    });
  });

  it("lists, on real data, exactly what the template's containment confirms (review of #254)", async () => {
    const registered = runtime.scopeDirectories.get("example.board")?.directory;
    if (registered?.within === undefined || registered.contains === undefined) {
      throw new Error("Expected the template to list and confirm containment.");
    }
    const boards = [
      "youth",
      "girls",
      "choir",
      "band",
      "adults",
      "x00",
      "loop",
      "back",
      ...CHAIN,
      "missing",
    ];
    for (const parent of boards) {
      const page = await registered.within({
        limit: 100,
        parent: `example.board:${parent}`,
        services: exampleServices as never,
      });
      expect(page.more).toBe(false);
      // Strictly within: never the parent, even in a cycle.
      expect(page.scopes).not.toContain(`example.board:${parent}`);
      // The depth both stop at: 15 levels below the top of the chain, and not 16.
      if (parent === "d01") {
        expect(page.scopes).toContain("example.board:d16");
        expect(page.scopes).not.toContain("example.board:d17");
      }
      for (const child of boards.filter((board) => board !== parent)) {
        expect(
          await registered.contains({
            child: `example.board:${child}`,
            parent: `example.board:${parent}`,
            services: exampleServices as never,
          }),
          `${child} within ${parent}`,
        ).toBe(page.scopes.includes(`example.board:${child}`));
      }
    }
  });

  it("never lists what within proposes and contains refuses, nor on an unconfirmed answer (review of #254)", async () => {
    const real = runtime.scopeDirectories.get("example.board");
    if (real === undefined) throw new Error("Expected the template's directory.");
    const others = [...runtime.scopeDirectories].filter(([type]) => type !== "example.board");
    const variant = (directory: Partial<typeof real.directory>) =>
      compose({
        directories: new Map([
          [
            "example.board",
            Object.freeze({ ...real, directory: { ...real.directory, ...directory } }),
          ],
          ...others,
        ]),
      });
    // A within that also lists Adults within Youth, which the template's contains refuses.
    const overReporting = variant({
      within: async (request: { readonly parent: string }) => {
        const page = (await real.directory.within?.(request as never)) as {
          scopes: string[];
          more: boolean;
        };
        return request.parent === "example.board:youth"
          ? { more: false, scopes: [...page.scopes, "example.board:adults"] }
          : page;
      },
    });
    // A consistent within, but contains answers malformed, fails, or never answers.
    const unconfirmed = [
      variant({ contains: () => "true" as never }),
      variant({ contains: () => Promise.reject(new Error("board store down")) }),
      variant({ contains: () => new Promise<boolean>(() => undefined) }),
    ];
    for (const target of [overReporting, ...unconfirmed]) {
      // Grants and assignments; a person with records there, one with none, and one who does
      // not exist: one answer, and nothing of anyone's records.
      const answers = [];
      for (const subject of [wes, kim, missing]) {
        for (const local of [
          `/api/v1/grants?userId=${subject}&limit=100`,
          `/api/v1/role-assignments?userId=${subject}&limit=100`,
        ]) {
          answers.push(await on(target, lee, "GET", local));
        }
      }
      for (const answer of answers) {
        expect(answer).toEqual({
          body: { code: "SCOPE_COVERAGE_UNAVAILABLE" },
          headers: answers[0]?.headers,
          status: 503,
        });
      }
    }
    // A change by id at Adults is still decided by contains: answered as missing.
    const adults = (
      await createAuthorizationStore(db).listGrantsForUser(wes, { limit: 100 })
    ).grants.find((grant) => grant.scope === "example.board:adults");
    expect(
      (
        await on(overReporting, lee, "PUT", `/api/v1/grants/${adults?.id}/expiry`, {
          expiresAt: null,
        })
      ).status,
    ).toBe(404);
    // Logged by module and type only.
    expect(
      logged.some((line) =>
        line.includes(
          "module example, scope type example.board: contains refused what within listed",
        ),
      ),
    ).toBe(true);
    expect(logged.join("\n")).not.toContain("adults");
    logged.length = 0;
  });

  it("is unavailable when confirming a manager's coverage needs more questions than a request may ask", async () => {
    // 65 boards within Big: 65 confirmations, past the 64-question budget.
    expect(await listing(q65, `/api/v1/grants?userId=${wes}&limit=100`, "grants")).toEqual(
      UNAVAILABLE,
    );
    // Within the budget, the same directories list as before.
    expect(await listing(lee, `/api/v1/grants?userId=${wes}&limit=100`, "grants")).toMatchObject({
      status: 200,
    });
  });

  it("follows the module out and back, and back in only after review", async () => {
    const lists = (target: Hono) =>
      on(target, lee, "GET", `/api/v1/grants?userId=${kim}`).then((result) => result.status);
    // Not running (disabled or removed): its scope type is not declared.
    expect(await lists(compose({ declared: new Set(["sites.campus"]) }))).toBe(403);
    // Removed: its permissions go dormant, and the type with them, whatever is declared.
    const reconcile = (correlationId: string, current: readonly ObservedPermission[]) =>
      reconcilePermissionRecords(db, {
        actor: { kind: "system" },
        audit: { correlationId },
        observed: current,
      });
    await reconcile(
      "startup-2",
      observed.filter((entry) => entry.moduleId !== "example"),
    );
    expect(await lists(compose())).toBe(403);
    // Returned: its permissions wait for review, and so does management at its boards.
    await reconcile("startup-3", observed);
    expect(await lists(compose())).toBe(403);
    // Reviewed: the operator reactivates them, and the preserved assignment counts again.
    const owner = new Client({ connectionString: ownerUrlFor(runtimeUrl) });
    owner.on("error", () => undefined);
    await owner.connect();
    try {
      await reactivatePermissionRecords(owner, {
        observed,
        selection: { permissionIds: [NOTES_READ] },
      });
    } finally {
      await owner.end().catch(() => undefined);
    }
    expect(await lists(compose())).toBe(200);
  });
});
