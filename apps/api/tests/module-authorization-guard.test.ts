import {
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  type ModuleRouteHandler,
  type ModuleRouteHandlerContext,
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
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiApp } from "../src/app.js";
import { holdingAllows } from "../src/module-request-authorization.js";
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
 * The `in-handler` guard counts **completed, valid** authorization operations (ADR 0094 §5, review
 * of #252): a call that is still pending when the handler answers, one that is malformed, and one
 * whose evaluation failed never satisfy it, and a detached call can never surface as an unhandled
 * rejection. And the strict arguments of `check`, `require`, and `filter` (§4). Every asynchronous
 * case is driven by deferred promises the test settles itself.
 */

const READ = parsePermissionId("calendar.events.read");
const FOREIGN = parsePermissionId("people.records.read");
const ada = createAuthenticatedPrincipal("u_ada");
const E1 = "calendar.event:e1";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, reject, resolve };
}

/** Holds each permission where the test says. `defer`, set by a handler, makes every later
 * evaluation wait on a deferred the test settles: with the answer it would have given, a denial, or
 * an infrastructure failure. */
function controlledEvaluator(held: Readonly<Record<string, AuthorizationHolding>>) {
  const holding = (permission: unknown): AuthorizationHolding =>
    held[String(permission)] ?? { kind: "none" };
  const pending: {
    readonly wait: Deferred<unknown>;
    readonly answer: unknown;
    readonly deny: unknown;
  }[] = [];
  let onPending: Deferred<void> = deferred();
  const later = <T>(answer: T, deny: T): Promise<T> => {
    if (!fake.defer) return Promise.resolve(answer);
    const wait = deferred<unknown>();
    pending.push({ answer, deny, wait });
    onPending.resolve();
    return wait.promise as Promise<T>;
  };
  const fake = {
    authorize: (request: AuthorizeRequest) =>
      later(
        { allowed: holdingAllows(holding(request.permission), (request.scopes ?? []) as string[]) },
        { allowed: false },
      ),
    authorizeMany: async () => [],
    defer: false,
    explain: async () => {
      throw new Error("not used");
    },
    explainMany: async () => [],
    holdingReads: 0,
    holdingsMany: (_principal: EkklesiaPrincipal, requests: { permission: unknown }[]) => {
      fake.holdingReads += 1;
      return later(
        requests.map((request) => holding(request.permission)),
        requests.map(() => ({ kind: "none" }) as AuthorizationHolding),
      );
    },
    /** Waits until an evaluation is pending. */
    pendingEvaluation: async () => {
      await onPending.promise;
      onPending = deferred();
    },
    /** Settles every pending evaluation, oldest first. */
    settle: (how: "answer" | "deny" | "fail") => {
      for (const entry of pending.splice(0)) {
        if (how === "fail") entry.wait.reject(new AuthorizationEvaluationError());
        else entry.wait.resolve(how === "answer" ? entry.answer : entry.deny);
      }
    },
  };
  return fake;
}

type Controlled = ReturnType<typeof controlledEvaluator>;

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
    scope: "in-handler",
    ...fields,
  }) as RegisteredModuleHttpRoute;
}

function build(options: {
  readonly routes: readonly RegisteredModuleHttpRoute[];
  readonly evaluator: Controlled;
  readonly environment?: "development" | "production";
}) {
  const registry = createPermissionRegistry(
    [READ, FOREIGN].map((id) => ({ baseline: "restricted", description: "Test.", id })),
  );
  const log = vi.fn();
  const app = createApiApp({
    account: createInMemoryAccountStore(),
    authorization: {
      delegation: allowingDelegation(),
      evaluator: options.evaluator as unknown as AuthorizationEvaluator,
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
      log,
      permissionScopeTypes: new Map([
        ["calendar", new Map<string, readonly string[]>([[READ, ["calendar.event"]]])],
      ]),
    },
    moduleConfiguration: emptyModuleConfiguration(),
    moduleLifecycle: emptyModuleLifecycle(),
    moduleRealtime: EMPTY_MODULE_REALTIME_REGISTRY,
    moduleRoutes: options.routes,
    moduleServices: Object.freeze({ database: {} as never }),
    moduleStorage: emptyModuleStorage(),
    moduleUi: createModuleUiPublicationRegistry([]),
    runtime: { handleAuthRequest: vi.fn(), resolvePrincipal: vi.fn().mockResolvedValue(ada) },
    trustedOrigins: ["https://dashboard.example.test"],
  });
  const get = async (path = "/events") => {
    const response = await app.request(`/api/v1/modules/calendar${path}`);
    return { body: await response.text(), status: response.status };
  };
  return { get, log };
}

const at = (...scopes: string[]): AuthorizationHolding => ({
  kind: "scopes",
  scopes: scopes as never,
});
const ok = () => Response.json({ ok: true });
const UNCHECKED = { body: '{"code":"MODULE_ROUTE_AUTHORIZATION_UNCHECKED"}', status: 500 };
type Context = ModuleRouteHandlerContext;

/** The unhandled rejections raised while `work` runs and the event loop then turns twice. */
async function unhandledDuring(work: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (reason: unknown) => {
    seen.push(reason);
  };
  process.on("unhandledRejection", listener);
  try {
    await work();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off("unhandledRejection", listener);
  }
  return seen;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the in-handler guard counts completed, valid operations (ADR 0094 §5)", () => {
  it("refuses a success that never asked", async () => {
    const evaluator = controlledEvaluator({ [READ]: at(E1) });
    expect(await build({ evaluator, routes: [route({ handler: ok })] }).get()).toEqual(UNCHECKED);
  });

  it.each([
    ["check", (context: Context) => context.authorization.check(READ, { scopes: [E1] })],
    ["require", (context: Context) => context.authorization.require(READ, { scopes: [E1] })],
    ["filter", (context: Context) => context.authorization.filter(READ, [E1], (scope) => [scope])],
  ] as const)("refuses a success whose %s was started but not finished (a missing await)", async (_name, start) => {
    const evaluator = controlledEvaluator({ [READ]: at(E1) });
    const handler: ModuleRouteHandler = (_request, context) => {
      evaluator.defer = true;
      void start(context).catch(() => undefined);
      return ok();
    };
    const { get } = build({ evaluator, routes: [route({ handler })] });
    expect(await get()).toEqual(UNCHECKED);
    // Finishing it afterwards changes nothing: the response was already decided.
    evaluator.settle("answer");
  });

  it.each([
    ["denies", "deny"],
    ["fails", "fail"],
  ] as const)("never lets a detached operation that later %s surface as an unhandled rejection", async (_label, how) => {
    for (const start of [
      (context: Context) => context.authorization.require(READ, { scopes: [E1] }),
      (context: Context) => context.authorization.check(READ, { scopes: [E1] }),
      (context: Context) => context.authorization.filter(READ, [E1], (scope) => [scope]),
    ]) {
      const evaluator = controlledEvaluator({ [READ]: at(E1) });
      const handler: ModuleRouteHandler = (_request, context) => {
        evaluator.defer = true;
        // Detached, with no handler attached by the module: exactly the mistake.
        start(context);
        return ok();
      };
      let answer: unknown;
      const unhandled = await unhandledDuring(async () => {
        answer = await build({ evaluator, routes: [route({ handler })] }).get();
        evaluator.settle(how);
      });
      // Both at once, so neither failure hides the other.
      expect({ answer, unhandled: unhandled.length }).toEqual({ answer: UNCHECKED, unhandled: 0 });
    }
  });

  it("does not count an evaluation that failed, even when the handler catches it", async () => {
    const evaluator = controlledEvaluator({ [READ]: at(E1) });
    const handler: ModuleRouteHandler = async (_request, context) => {
      evaluator.defer = true;
      const asked = context.authorization.check(READ, { scopes: [E1] });
      await evaluator.pendingEvaluation();
      evaluator.settle("fail");
      try {
        await asked;
      } catch {
        // A module that swallows the failure and answers success anyway.
      }
      return ok();
    };
    expect(await build({ evaluator, routes: [route({ handler })] }).get()).toEqual(UNCHECKED);
  });

  it("answers an uncaught evaluation failure with 503, as before", async () => {
    const evaluator = controlledEvaluator({ [READ]: at(E1) });
    const handler: ModuleRouteHandler = async (_request, context) => {
      evaluator.defer = true;
      const asked = context.authorization.require(READ, { scopes: [E1] });
      await evaluator.pendingEvaluation();
      evaluator.settle("fail");
      await asked;
      return ok();
    };
    expect(await build({ evaluator, routes: [route({ handler })] }).get()).toEqual({
      body: '{"code":"AUTHORIZATION_EVALUATION_FAILED"}',
      status: 503,
    });
  });

  it("counts a completed check that answered false: how the handler uses it is the module's", async () => {
    const evaluator = controlledEvaluator({ [READ]: at(E1) });
    const handler: ModuleRouteHandler = async (_request, context) => {
      const allowed = await context.authorization.check(READ, { scopes: ["calendar.event:e2"] });
      return Response.json({ allowed });
    };
    expect(await build({ evaluator, routes: [route({ handler })] }).get()).toEqual({
      body: '{"allowed":false}',
      status: 200,
    });
  });

  it("counts a completed filter that kept nothing, and an empty list without reading", async () => {
    const evaluator = controlledEvaluator({ [READ]: at(E1) });
    const routes = [
      route({
        handler: async (_request, context) =>
          Response.json(
            await context.authorization.filter(READ, ["calendar.event:e2"], (scope) => [scope]),
          ),
        path: "/none-kept",
      }),
      route({
        handler: async (_request, context) =>
          Response.json(await context.authorization.filter(READ, [], () => [])),
        path: "/empty",
      }),
    ];
    const { get } = build({ evaluator, routes });
    expect(await get("/none-kept")).toEqual({ body: "[]", status: 200 });
    const reads = evaluator.holdingReads;
    expect(await get("/empty")).toEqual({ body: "[]", status: 200 });
    // Only the gate read; the empty list itself needed none.
    expect(evaluator.holdingReads).toBe(reads + 1);
  });

  it("does not count an invalid call", async () => {
    const evaluator = controlledEvaluator({ [READ]: { kind: "all" }, [FOREIGN]: { kind: "all" } });
    const routes = [
      route({
        handler: async (_request, context) => {
          // Another module's permission, and a scope type READ does not accept: both false.
          await context.authorization.check(FOREIGN);
          await context.authorization.check(READ, { scopes: ["calendar.room:1"] });
          return ok();
        },
      }),
    ];
    expect(await build({ evaluator, routes }).get()).toEqual(UNCHECKED);
  });

  it("keeps each request's guard to itself, however their operations interleave", async () => {
    const evaluator = controlledEvaluator({ [READ]: at(E1) });
    const routes = [
      route({
        handler: async (_request, context) => {
          evaluator.defer = true;
          const allowed = await context.authorization.check(READ, { scopes: [E1] });
          return Response.json({ allowed });
        },
        path: "/asks",
      }),
      route({ handler: ok, path: "/skips" }),
    ];
    const { get } = build({ evaluator, routes });
    const asking = get("/asks");
    await evaluator.pendingEvaluation();
    // While the first request's check is pending, another request answers without asking.
    evaluator.defer = false;
    expect(await get("/skips")).toEqual(UNCHECKED);
    evaluator.settle("answer");
    expect(await asking).toEqual({ body: '{"allowed":true}', status: 200 });
  });
});

describe("strict arguments (ADR 0094 §4)", () => {
  function withHandler(
    handler: ModuleRouteHandler,
    environment: "development" | "production" = "production",
    held: Readonly<Record<string, AuthorizationHolding>> = { [READ]: { kind: "all" } },
    scope: RegisteredModuleHttpRoute["scope"] = "in-handler",
  ) {
    return build({
      environment,
      evaluator: controlledEvaluator(held),
      routes: [route({ handler, scope })],
    });
  }

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "calendar.event:e1"],
    ["an object", { scopes: ["calendar.event:e1"] }],
  ])("refuses a filter callback that returns %s instead of a list of scopes", async (_label, value) => {
    const filtering: ModuleRouteHandler = async (_request, context) =>
      Response.json(
        await context.authorization.filter(READ, ["kept", "bad"], (item) =>
          item === "kept" ? [] : (value as never),
        ),
      );
    // Development: the mistake is seen.
    expect(await withHandler(filtering, "development").get()).toEqual({
      body: '{"code":"MODULE_HANDLER_FAILED"}',
      status: 500,
    });
    // Production: the item is excluded, never treated as unscoped. On an unscoped route, where the
    // guard does not apply, the exclusion shows.
    expect(await withHandler(filtering, "production", undefined, null).get()).toEqual({
      body: '["kept"]',
      status: 200,
    });
    // On an `in-handler` route the mistaken call does not count toward the guard, whether one item
    // or every item was wrong.
    expect(await withHandler(filtering, "production").get()).toEqual(UNCHECKED);
    const allWrong: ModuleRouteHandler = async (_request, context) =>
      Response.json(await context.authorization.filter(READ, ["a", "b"], () => value as never));
    expect(await withHandler(allWrong, "production").get()).toEqual(UNCHECKED);
  });

  it("takes `{ scopes: undefined }` as an omitted list: an unscoped check, which counts", async () => {
    const handler: ModuleRouteHandler = async (_request, context) =>
      Response.json({
        // A JavaScript caller can pass it; the type forbids it under exactOptionalPropertyTypes.
        allowed: await context.authorization.check(READ, { scopes: undefined } as never),
      });
    expect(await withHandler(handler).get()).toEqual({ body: '{"allowed":true}', status: 200 });
  });

  it("counts a completed denial, even when the handler catches it", async () => {
    const handler: ModuleRouteHandler = async (_request, context) => {
      try {
        await context.authorization.require(READ, { scopes: ["calendar.event:e2"] });
      } catch {
        return Response.json({ code: "NOT_FOUND" }, { status: 404 });
      }
      return ok();
    };
    const caughtAnd200: ModuleRouteHandler = async (_request, context) => {
      await context.authorization
        .require(READ, { scopes: ["calendar.event:e2"] })
        .catch(() => undefined);
      return ok();
    };
    const scoped = { [READ]: at(E1) };
    expect((await withHandler(handler, "production", scoped).get()).status).toBe(404);
    // How the handler uses a completed decision is the module's: Core does not judge it.
    expect((await withHandler(caughtAnd200, "production", scoped).get()).status).toBe(200);
  });

  it("takes an explicitly empty scope list as an unscoped check, which counts", async () => {
    const handler: ModuleRouteHandler = async (_request, context) =>
      Response.json({ allowed: await context.authorization.check(READ, { scopes: [] }) });
    expect(await withHandler(handler).get()).toEqual({ body: '{"allowed":true}', status: 200 });
  });

  it.each([
    ["null", null],
    ["an array", [E1]],
    ["a string", E1],
    ["a misspelt key", { scope: [E1] }],
    ["an extra key", { scopes: [E1], at: "now" }],
    ["scopes that are not a list", { scopes: E1 }],
  ])("refuses malformed options (%s): check answers false, require throws or denies, and neither counts", async (_label, malformed) => {
    const checking: ModuleRouteHandler = async (_request, context) =>
      Response.json({ allowed: await context.authorization.check(READ, malformed as never) });
    // The answer is false, and the call does not satisfy the guard.
    expect(await withHandler(checking).get()).toEqual(UNCHECKED);
    const requiring: ModuleRouteHandler = async (_request, context) => {
      await context.authorization.require(READ, malformed as never);
      return ok();
    };
    expect((await withHandler(requiring, "development").get()).body).toBe(
      '{"code":"MODULE_HANDLER_FAILED"}',
    );
    expect((await withHandler(requiring, "production").get()).status).toBe(403);
  });

  it("refuses a typed scope with no identifier, and keeps opaque identifiers", async () => {
    const answers: unknown[] = [];
    // Held everywhere, so only validity decides each answer.
    const held = { [READ]: { kind: "all" } as const };
    const handler: ModuleRouteHandler = async (_request, context) => {
      answers.push(
        await context.authorization.check(READ, { scopes: ["calendar.event:"] }),
        await context.authorization.check(READ, { scopes: ["calendar.event:a b"] }),
        await context.authorization.check(READ, { scopes: ["calendar.event:a:b:c"] }),
        await context.authorization.filter(
          READ,
          ["calendar.event:", "calendar.event:a b"],
          (scope) => [scope],
        ),
      );
      return ok();
    };
    expect((await withHandler(handler, "production", held).get()).status).toBe(200);
    expect(answers).toEqual([false, true, true, ["calendar.event:a b"]]);
    const requiring: ModuleRouteHandler = async (_request, context) => {
      await context.authorization.require(READ, { scopes: ["calendar.event:"] });
      return ok();
    };
    expect((await withHandler(requiring, "development", held).get()).body).toBe(
      '{"code":"MODULE_HANDLER_FAILED"}',
    );
    expect((await withHandler(requiring, "production", held).get()).status).toBe(403);
  });
});
