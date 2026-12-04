import {
  createAuthenticatedPrincipal,
  createDevicePrincipal,
  type EkklesiaPrincipal,
  type ModuleRouteHandler,
  parseEkklesiaDeviceId,
  parsePermissionId,
  type RegisteredModuleHttpRoute,
} from "@ekklesia/contracts";
import {
  AuthorizationEvaluationError,
  type AuthorizationEvaluator,
  type AuthorizationHolding,
  type AuthorizeRequest,
  createPermissionRegistry,
} from "@ekklesia/core/authorization";
import {
  createModuleUiPublicationRegistry,
  EMPTY_MODULE_REALTIME_REGISTRY,
} from "@ekklesia/core/modules";
import { describe, expect, it, vi } from "vitest";
import { createApiApp } from "../src/app.js";
import { holdingAllows, routeScopeCandidate } from "../src/module-request-authorization.js";
import {
  MODULE_UI_PERMISSION_SCOPES_LIMIT,
  modulePermissionHints,
} from "../src/module-ui-inventory.js";
import {
  allowingDelegation,
  unusedInspection,
  unusedReview,
  unusedRoleStore,
} from "./support/authorization-facts.js";
import { testDashboardHostAssets } from "./support/dashboard-host-assets.js";
import { createInMemoryAccountStore } from "./support/in-memory-account-store.js";
import { createInMemoryDashboardStore } from "./support/in-memory-dashboard-store.js";
import { emptyModuleConfiguration } from "./support/in-memory-module-configuration.js";
import { emptyModuleLifecycle } from "./support/in-memory-module-lifecycle.js";
import { emptyModuleStorage } from "./support/in-memory-module-storage.js";
import { readyHealth } from "./support/ready-health.js";

/**
 * Module runtime authorization over HTTP (ADR 0076 §7, ADR 0094), with a fake evaluator that holds
 * each permission where the test says: the scoped gates, the handler context's `check`, `require`,
 * and `filter`, and the guard on `in-handler` routes. The same routes through the real evaluator,
 * on real PostgreSQL, are `module-scoped-routes.integration.ts`.
 */

const READ = parsePermissionId("calendar.events.read");
const ADMIN = parsePermissionId("calendar.admin");
const FOREIGN = parsePermissionId("people.records.read");
const ada = createAuthenticatedPrincipal("u_ada");
const display = createDevicePrincipal(
  parseEkklesiaDeviceId("4c5d0e6a-2b1f-4f3a-9d8e-7a6b5c4d3e2f"),
);

/** A route of the `calendar` module, unscoped unless the test says. */
function route(
  fields: Partial<RegisteredModuleHttpRoute> & { handler: ModuleRouteHandler },
): RegisteredModuleHttpRoute {
  return Object.freeze({
    bodyMode: "buffered",
    maxBodyBytes: 0,
    method: "GET",
    moduleId: "calendar",
    path: "/events",
    permission: READ,
    scope: null,
    ...fields,
  }) as RegisteredModuleHttpRoute;
}

/** Holds each permission `all`, at scopes, `unscoped` (a device), or not at all; decides `authorize`
 * exactly as Core's evaluator does for that holding (ADR 0094 §3). */
function heldEvaluator(
  held: Readonly<Record<string, AuthorizationHolding>>,
  fail = false,
): AuthorizationEvaluator & { asked: AuthorizeRequest[]; holdingReads: number } {
  const holding = (permission: unknown): AuthorizationHolding =>
    held[String(permission)] ?? { kind: "none" };
  const fake = {
    asked: [] as AuthorizeRequest[],
    authorize: async (request: AuthorizeRequest) => {
      if (fail) throw new AuthorizationEvaluationError();
      fake.asked.push(request);
      return {
        allowed: holdingAllows(holding(request.permission), (request.scopes ?? []) as string[]),
      };
    },
    authorizeMany: async () => [],
    explain: async () => {
      throw new Error("not used");
    },
    explainMany: async () => [],
    holdingReads: 0,
    holdingsMany: async (_principal: EkklesiaPrincipal, requests: { permission: unknown }[]) => {
      if (fail) throw new AuthorizationEvaluationError();
      fake.holdingReads += 1;
      return requests.map((request) => holding(request.permission));
    },
  };
  return fake as unknown as AuthorizationEvaluator & {
    asked: AuthorizeRequest[];
    holdingReads: number;
  };
}

function build(options: {
  readonly routes: readonly RegisteredModuleHttpRoute[];
  readonly evaluator: AuthorizationEvaluator;
  readonly principal?: EkklesiaPrincipal;
  readonly environment?: "development" | "production";
  readonly log?: (line: string) => void;
}) {
  const registry = createPermissionRegistry(
    [READ, ADMIN, FOREIGN].map((id) => ({ baseline: "restricted", description: "Test.", id })),
  );
  const app = createApiApp({
    account: createInMemoryAccountStore(),
    authorization: {
      delegation: allowingDelegation(),
      evaluator: options.evaluator,
      inspection: unusedInspection(),
      registry,
      review: unusedReview(),
      roles: unusedRoleStore(),
      store: {} as never,
    },
    dashboard: createInMemoryDashboardStore(),
    dashboardHostAssets: testDashboardHostAssets(),
    health: readyHealth(),
    moduleAuthorization: {
      environment: options.environment ?? "production",
      ...(options.log === undefined ? {} : { log: options.log }),
      // `calendar.events.read` accepts `calendar.event`; `calendar.admin` no scope type.
      permissionScopeTypes: new Map([
        [
          "calendar",
          new Map<string, readonly string[]>([
            [READ, ["calendar.event"]],
            [ADMIN, []],
          ]),
        ],
      ]),
    },
    moduleConfiguration: emptyModuleConfiguration(),
    moduleLifecycle: emptyModuleLifecycle(),
    moduleRealtime: EMPTY_MODULE_REALTIME_REGISTRY,
    moduleRoutes: options.routes,
    moduleServices: Object.freeze({ database: {} as never }),
    moduleStorage: emptyModuleStorage(),
    moduleUi: createModuleUiPublicationRegistry([]),
    runtime: {
      handleAuthRequest: vi.fn(),
      resolvePrincipal: vi.fn().mockResolvedValue(options.principal ?? ada),
    },
    trustedOrigins: ["https://dashboard.example.test"],
  });
  const get = async (path: string) => {
    const response = await app.request(`/api/v1/modules/calendar${path}`);
    return { body: await response.text(), status: response.status };
  };
  return { app, get };
}

const at = (...scopes: string[]): AuthorizationHolding => ({
  kind: "scopes",
  scopes: scopes as never,
});
const ok: ModuleRouteHandler = () => Response.json({ ok: true });

describe("a `param` route's gate (ADR 0094 §2)", () => {
  const paramRoute = route({
    handler: ok,
    path: "/events/:eventId",
    scope: { param: "eventId", type: "calendar.event" },
  });

  it("lets in a holder at exactly the scope the path names, and an unscoped holder anywhere", async () => {
    const scoped = heldEvaluator({ [READ]: at("calendar.event:e1") });
    const { get } = build({ evaluator: scoped, routes: [paramRoute] });
    expect((await get("/events/e1")).status).toBe(200);
    expect((await get("/events/e2")).status).toBe(403);
    expect(scoped.asked.map((request) => request.scopes)).toEqual([
      ["calendar.event:e1"],
      ["calendar.event:e2"],
    ]);
    const everywhere = build({
      evaluator: heldEvaluator({ [READ]: { kind: "all" } }),
      routes: [paramRoute],
    });
    expect((await everywhere.get("/events/e2")).status).toBe(200);
  });

  it("denies, without asking, a parameter that does not make exactly a valid scope", async () => {
    const evaluator = heldEvaluator({ [READ]: { kind: "all" } });
    const { get } = build({ evaluator, routes: [paramRoute] });
    // Too long for a scope, and one the scope grammar would change (a trailing space).
    expect((await get(`/events/${"x".repeat(300)}`)).status).toBe(403);
    expect((await get("/events/e1%20")).status).toBe(403);
    expect(evaluator.asked).toEqual([]);
  });

  it("leaves an undeclared route unscoped: a holder only at a scope is denied", async () => {
    const { get } = build({
      evaluator: heldEvaluator({ [READ]: at("calendar.event:e1") }),
      routes: [route({ handler: ok })],
    });
    expect((await get("/events")).status).toBe(403);
  });
});

describe("an `in-handler` route (ADR 0094 §2, §5)", () => {
  it("lets in anyone who holds the permission somewhere, and nobody else, before the handler", async () => {
    const handler = vi.fn<ModuleRouteHandler>(async (_request, context) =>
      Response.json({
        held: await context.authorization.check(READ, { scopes: ["calendar.event:e1"] }),
      }),
    );
    const scoped = build({
      evaluator: heldEvaluator({ [READ]: at("calendar.event:e1") }),
      routes: [route({ handler, scope: "in-handler" })],
    });
    expect(await scoped.get("/events")).toEqual({ body: '{"held":true}', status: 200 });
    const none = build({
      evaluator: heldEvaluator({}),
      routes: [route({ handler, scope: "in-handler" })],
    });
    expect((await none.get("/events")).status).toBe(403);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("refuses a success its handler never checked, with a 500 and one sanitized log line", async () => {
    const log = vi.fn();
    const { get } = build({
      evaluator: heldEvaluator({ [READ]: at("calendar.event:e1") }),
      log,
      routes: [route({ handler: ok, path: "/events/:eventId", scope: "in-handler" })],
    });
    const refused = await get("/events/secret-event-id");
    expect(refused).toEqual({
      body: '{"code":"MODULE_ROUTE_AUTHORIZATION_UNCHECKED"}',
      status: 500,
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toContain("calendar GET /events/:eventId");
    expect(log.mock.calls[0]?.[0]).not.toContain("secret-event-id");
  });

  it("passes an error response through unchecked, and a success that asked", async () => {
    const notFound: ModuleRouteHandler = () =>
      Response.json({ code: "NOT_FOUND" }, { status: 404 });
    const asked: ModuleRouteHandler = async (_request, context) =>
      (await context.authorization.check(READ))
        ? ok(_request, context)
        : notFound(_request, context);
    const { get } = build({
      evaluator: heldEvaluator({ [READ]: { kind: "all" } }),
      routes: [
        route({ handler: notFound, path: "/missing", scope: "in-handler" }),
        route({ handler: asked, path: "/asked", scope: "in-handler" }),
      ],
    });
    expect((await get("/missing")).status).toBe(404);
    expect((await get("/asked")).status).toBe(200);
  });
});

describe("the handler context's authorization (ADR 0094 §4)", () => {
  function withHandler(
    handler: ModuleRouteHandler,
    held: Readonly<Record<string, AuthorizationHolding>> = { [READ]: at("calendar.event:e1") },
    environment: "development" | "production" = "production",
    principal: EkklesiaPrincipal = ada,
  ) {
    const evaluator = heldEvaluator(held);
    return {
      evaluator,
      // `in-handler`, so a holder only at a scope reaches the handler and its own checks decide.
      ...build({
        environment,
        evaluator,
        principal,
        routes: [route({ handler, scope: "in-handler" })],
      }),
    };
  }
  const allHeld = { [READ]: { kind: "all" } as const };

  it("checks the module's own permission at the scopes it names, and nothing it does not declare", async () => {
    const answers: unknown[] = [];
    const { get } = withHandler(
      async (_request, context) => {
        const { check } = context.authorization;
        answers.push(
          await check(READ, { scopes: ["calendar.event:e1"] }),
          await check(READ, { scopes: ["calendar.event:e2"] }),
          await check(READ),
          // Another module's permission, a scope type it does not accept, a malformed scope, too many.
          await check(FOREIGN),
          await check(READ, { scopes: ["calendar.room:e1"] }),
          await check(READ, { scopes: ["no-type"] }),
          await check(READ, {
            scopes: Array.from({ length: 17 }, (_, i) => `calendar.event:e${i}`),
          }),
          await check(ADMIN, { scopes: ["calendar.event:e1"] }),
        );
        return ok(_request, context);
      },
      { ...allHeld, [READ]: at("calendar.event:e1"), [FOREIGN]: { kind: "all" } },
    );
    await get("/events");
    expect(answers).toEqual([true, false, false, false, false, false, false, false]);
  });

  it("answers require's denial with the gate's own 403, from whichever copy of the contracts threw it", async () => {
    const denied = withHandler(async (_request, context) => {
      await context.authorization.require(READ, { scopes: ["calendar.event:e2"] });
      return ok(_request, context);
    });
    expect(await denied.get("/events")).toEqual({
      body: '{"code":"AUTHORIZATION_DENIED"}',
      status: 403,
    });
    // A module's bundled copy of the error class: same name and code.
    class ModuleCopy extends Error {
      readonly code = "AUTHORIZATION_DENIED";
      override readonly name = "ModuleAuthorizationDeniedError";
    }
    const rethrown = withHandler(() => {
      throw new ModuleCopy("denied");
    });
    expect((await rethrown.get("/events")).status).toBe(403);
  });

  it("throws a usage error in development, and denies in production, for a misused require or filter", async () => {
    const misuse: ModuleRouteHandler = async (_request, context) => {
      await context.authorization.require(FOREIGN);
      return ok(_request, context);
    };
    expect((await withHandler(misuse, allHeld, "development").get("/events")).body).toBe(
      '{"code":"MODULE_HANDLER_FAILED"}',
    );
    expect((await withHandler(misuse, allHeld, "production").get("/events")).status).toBe(403);
    const badFilter: ModuleRouteHandler = async (_request, context) =>
      Response.json(
        await context.authorization.filter(READ, ["calendar.event:e1", "bad scope"], (scope) => [
          scope,
        ]),
      );
    expect((await withHandler(badFilter, allHeld, "development").get("/events")).status).toBe(500);
    // In production an item with a malformed scope is not kept, and the mistaken call does not
    // count toward this `in-handler` route's guard (ADR 0094 §5).
    expect((await withHandler(badFilter, allHeld, "production").get("/events")).body).toBe(
      '{"code":"MODULE_ROUTE_AUTHORIZATION_UNCHECKED"}',
    );
  });

  it("filters a list from one evaluation, in order, keeping unscoped items only for an unscoped holder", async () => {
    const items = [
      { id: 1, scopes: ["calendar.event:e1"] },
      { id: 2, scopes: ["calendar.event:e2"] },
      { id: 3, scopes: ["calendar.event:e3", "calendar.event:e1"] },
      { id: 4, scopes: [] },
    ];
    const listing: ModuleRouteHandler = async (_request, context) =>
      Response.json(
        (await context.authorization.filter(READ, items, (item) => item.scopes)).map(
          (item) => item.id,
        ),
      );
    const scoped = withHandler(listing);
    expect((await scoped.get("/events")).body).toBe("[1,3]");
    // One read for the `in-handler` gate, and one for the whole list: never one per item.
    expect(scoped.evaluator.holdingReads).toBe(2);
    expect(scoped.evaluator.asked).toEqual([]);
    expect((await withHandler(listing, allHeld).get("/events")).body).toBe("[1,2,3,4]");
    const tooMany: ModuleRouteHandler = async (_request, context) =>
      Response.json(
        await context.authorization.filter(READ, Array.from({ length: 501 }), () => []),
      );
    // Over the limit is a usage mistake: in production it keeps nothing, and, being invalid, it
    // does not satisfy the `in-handler` guard either (ADR 0094 §5).
    expect((await withHandler(tooMany, allHeld, "production").get("/events")).body).toBe(
      '{"code":"MODULE_ROUTE_AUTHORIZATION_UNCHECKED"}',
    );
  });

  it("answers an evaluation failure inside the handler with 503, never a decision", async () => {
    // The gate's own check succeeds; the handler's check then reaches a failing evaluator.
    const failing = build({
      evaluator: Object.assign(heldEvaluator({ [READ]: { kind: "all" } }), {
        authorize: vi
          .fn()
          .mockResolvedValueOnce({ allowed: true })
          .mockRejectedValue(new AuthorizationEvaluationError()),
      }) as AuthorizationEvaluator,
      routes: [
        route({
          handler: async (_request, context) => {
            await context.authorization.check(READ, { scopes: ["calendar.event:e1"] });
            return ok(_request, context);
          },
        }),
      ],
    });
    expect(await failing.get("/events")).toEqual({
      body: '{"code":"AUTHORIZATION_EVALUATION_FAILED"}',
      status: 503,
    });
  });

  it("lets a device's own permission answer unscoped checks only (ADR 0090 §4)", async () => {
    const answers: unknown[] = [];
    const { get } = withHandler(
      async (_request, context) => {
        answers.push(
          await context.authorization.check(READ),
          await context.authorization.check(READ, { scopes: ["calendar.event:e1"] }),
          await context.authorization.filter(READ, [[], ["calendar.event:e1"]], (scopes) => scopes),
        );
        return ok(_request, context);
      },
      { [READ]: { kind: "unscoped" } },
      "production",
      display,
    );
    expect((await get("/events")).status).toBe(200);
    expect(answers).toEqual([true, false, [[]]]);
  });
});

describe("routeScopeCandidate and holdingAllows", () => {
  const scope = { param: "boardId", type: "notes.board" } as const;

  it("builds exactly <type>:<value>, or nothing", () => {
    expect(routeScopeCandidate(scope, { boardId: "b-1" })).toBe("notes.board:b-1");
    expect(routeScopeCandidate(scope, { boardId: "" })).toBeUndefined();
    expect(routeScopeCandidate(scope, {})).toBeUndefined();
    // A value the scope grammar would change is no candidate; a space inside an id is the id.
    expect(routeScopeCandidate(scope, { boardId: "b-1 " })).toBeUndefined();
    expect(routeScopeCandidate(scope, { boardId: "b 1" })).toBe("notes.board:b 1");
    expect(routeScopeCandidate(scope, { boardId: "x".repeat(250) })).toBeUndefined();
    expect(routeScopeCandidate(scope, Object.create({ boardId: "inherited" }))).toBeUndefined();
  });

  it("decides each holding as authorize would", () => {
    expect(holdingAllows({ kind: "all" }, [])).toBe(true);
    expect(holdingAllows({ kind: "unscoped" }, [])).toBe(true);
    expect(holdingAllows({ kind: "unscoped" }, ["notes.board:1"])).toBe(false);
    expect(holdingAllows(at("notes.board:1"), ["notes.board:2", "notes.board:1"])).toBe(true);
    expect(holdingAllows(at("notes.board:1"), [])).toBe(false);
    expect(holdingAllows({ kind: "none" }, [])).toBe(false);
  });
});

describe("module UI permission hints (ADR 0094 §6)", () => {
  it("lists unscoped holdings for `has`, and scoped ones with their scopes, from one read", async () => {
    const many = Array.from(
      { length: MODULE_UI_PERMISSION_SCOPES_LIMIT + 5 },
      (_, index) => `calendar.event:${String(index).padStart(3, "0")}`,
    );
    const evaluator = heldEvaluator({
      "calendar.a": { kind: "all" },
      "calendar.b": at("calendar.event:e1", "calendar.event:e2"),
      "calendar.c": { kind: "unscoped" },
      "calendar.d": at(...many),
    });
    const declarations = ["calendar.a", "calendar.b", "calendar.c", "calendar.d", "calendar.e"].map(
      (id) => ({
        baseline: "restricted" as const,
        description: "Test.",
        id: parsePermissionId(id),
      }),
    );
    const hints = await modulePermissionHints(evaluator, ada, declarations);
    expect(hints.permissions).toEqual(["calendar.a", "calendar.c"]);
    const scopes = hints.permissionScopes ?? {};
    expect(Object.keys(scopes)).toEqual(["calendar.b", "calendar.d"]);
    expect(scopes["calendar.b"]).toEqual(["calendar.event:e1", "calendar.event:e2"]);
    expect(scopes["calendar.d"]).toEqual(many.slice(0, MODULE_UI_PERMISSION_SCOPES_LIMIT));
    expect(evaluator.holdingReads).toBe(1);
    // Nothing held only at a scope: the key is absent, for a page whose parser predates it.
    const none = await modulePermissionHints(
      heldEvaluator({ "calendar.a": { kind: "all" } }),
      ada,
      [{ baseline: "restricted", description: "Test.", id: parsePermissionId("calendar.a") }],
    );
    expect(none).toEqual({ permissions: ["calendar.a"] });
  });
});
