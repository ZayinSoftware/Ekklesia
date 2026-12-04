import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
} from "@ekklesia/contracts";
import {
  AuthorizationEvaluationError,
  type AuthorizationStore,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  CORE_PERMISSION_REGISTRY,
  type ManagementReach,
  type PermissionCatalog,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  createModuleUiPublicationRegistry,
  EMPTY_MODULE_REALTIME_REGISTRY,
  type ModuleDatabase,
} from "@ekklesia/core/modules";
import { describe, expect, it, vi } from "vitest";
import { createApiApp } from "../src/app.js";
import type {
  ScopeCovering,
  ScopeDirectoryAccess,
  ScopeLabelOutcome,
} from "../src/scope-directory-access.js";
import {
  evaluatorFrom,
  reachingByEvaluator,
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
 * The permission catalog and the scope choices (ADR 0097 §7–§8): admission, operation-specific reach,
 * ADR 0095 §5's coverage reused with its `503`, labels for the viewer with only shown ones offered,
 * and nothing enumerated for an unscoped reach. The catalog's content is `core/tests/permission-catalog`.
 */

const ASSIGN = String(CORE_AUTHORIZATION_ROLES_ASSIGN);
const GRANTS = String(CORE_AUTHORIZATION_GRANTS_MANAGE);
const MANAGE = String(CORE_AUTHORIZATION_ROLES_MANAGE);

const CATALOG_ENTRY = {
  acceptedScopeTypes: ["boards.board"],
  administrative: true,
  approved: { baseline: "restricted", description: "Assign roles.", implies: [], scopeTypes: [] },
  awaitingReview: false,
  id: ASSIGN,
  module: null,
  registered: true,
  state: "active",
} as const;

interface HarnessOptions {
  readonly grants?: Readonly<Record<string, readonly string[]>>;
  readonly reach?: Readonly<Record<string, Readonly<Record<string, ManagementReach>>>>;
  readonly covering?: ScopeCovering;
  readonly labels?: Readonly<Record<string, ScopeLabelOutcome>>;
  readonly catalogFails?: boolean;
}

function harness(options: HarnessOptions = {}) {
  const grants = options.grants ?? {};
  const evaluator = evaluatorFrom({
    authorize: vi.fn(async (request) => ({
      allowed:
        request.principal.kind === "authenticated" &&
        (grants[request.principal.userId] ?? []).includes(String(request.permission)),
    })) as never,
  });
  const byEvaluator = reachingByEvaluator(
    { expandRole: vi.fn(), grant: vi.fn(), revoke: vi.fn() } as never,
    evaluator,
  );
  const delegation = {
    ...byEvaluator,
    reach: vi.fn(async (principal: EkklesiaPrincipal, management: never) => {
      const override =
        principal.kind === "authenticated"
          ? options.reach?.[principal.userId]?.[String(management)]
          : undefined;
      return override ?? byEvaluator.reach(principal, management);
    }),
  };
  const covering = vi.fn(async () => options.covering ?? { available: true as const, scopes: [] });
  const labels = vi.fn(
    async (_viewer: EkklesiaPrincipal, asked: readonly string[]) =>
      new Map(
        asked.map((scope) => [scope, options.labels?.[scope] ?? { kind: "hidden" as const }]),
      ),
  );
  const scopes: ScopeDirectoryAccess = {
    begin: () => ({
      confirm: async () => [],
      covering,
      labels: labels as never,
      mayClaim: () => true,
    }),
  };
  const catalog: PermissionCatalog = {
    list: vi.fn(async () => {
      if (options.catalogFails) throw new AuthorizationEvaluationError();
      return [CATALOG_ENTRY] as never;
    }),
  };
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: vi.fn(),
    resolvePrincipal: vi.fn(async (headers: Headers) => {
      const match = /session=([a-z_]+)/u.exec(headers.get("cookie") ?? "");
      return match?.[1] === undefined
        ? ANONYMOUS_PRINCIPAL
        : createAuthenticatedPrincipal(match[1]);
    }),
  };
  const app = createApiApp({
    account: createInMemoryAccountStore(),
    authorization: {
      catalog,
      delegation: delegation as never,
      evaluator,
      inspection: unusedInspection(),
      registry: CORE_PERMISSION_REGISTRY,
      review: unusedReview(),
      roles: unusedRoleStore(),
      scopes,
      store: { isActivePlatformOwner: vi.fn(async () => false) } as unknown as AuthorizationStore,
    },
    dashboard: createInMemoryDashboardStore(),
    dashboardHostAssets: testDashboardHostAssets(),
    health: readyHealth(),
    moduleConfiguration: emptyModuleConfiguration(),
    moduleLifecycle: emptyModuleLifecycle(),
    moduleRealtime: EMPTY_MODULE_REALTIME_REGISTRY,
    moduleRoutes: Object.freeze([]),
    moduleServices: Object.freeze({ database: {} as ModuleDatabase }),
    moduleStorage: emptyModuleStorage(),
    moduleUi: createModuleUiPublicationRegistry([]),
    runtime,
    trustedOrigins: ["https://dashboard.example.test"],
  });
  const get = (path: string, session?: string) =>
    app.request(path, { headers: session === undefined ? {} : { cookie: `session=${session}` } });
  return { catalog, covering, delegation, get, labels };
}

describe("GET /api/v1/permissions (ADR 0097 §7)", () => {
  it("admits roles.manage, and roles.assign or grants.manage reach, scoped or not", async () => {
    const h = harness({
      grants: { u_assign: [ASSIGN], u_grants: [GRANTS], u_manage: [MANAGE] },
      reach: {
        u_scoped: { [GRANTS]: { kind: "scopes", scopes: ["boards.board:youth" as never] } },
      },
    });
    for (const session of ["u_manage", "u_assign", "u_grants", "u_scoped"]) {
      const response = await h.get("/api/v1/permissions", session);
      expect(response.status, session).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ permissions: [CATALOG_ENTRY] });
    }
  });

  it("refuses everyone else, naming no permission (a gate of more than one)", async () => {
    const h = harness({ grants: { u_plain: [] } });
    for (const session of ["u_plain", undefined]) {
      const response = await h.get("/api/v1/permissions", session);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ code: "AUTHORIZATION_DENIED" });
    }
    expect(h.catalog.list).not.toHaveBeenCalled();
  });

  it("takes no query, and fails closed when the records cannot be read", async () => {
    const h = harness({ grants: { u_manage: [MANAGE] } });
    expect((await h.get("/api/v1/permissions?all=1", "u_manage")).status).toBe(400);
    const failing = harness({ catalogFails: true, grants: { u_manage: [MANAGE] } });
    const response = await failing.get("/api/v1/permissions", "u_manage");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_EVALUATION_FAILED" });
  });
});

describe("GET /api/v1/scope-choices (ADR 0097 §8)", () => {
  const youth = "boards.board:youth";
  const kids = "boards.board:kids";
  const hidden = "boards.board:staff";
  const room = "rooms.room:hall";

  it("decides by the named management permission's own reach, never the other's", async () => {
    const h = harness({ grants: { u_assign: [ASSIGN] } });
    expect((await h.get(`/api/v1/scope-choices?management=${ASSIGN}`, "u_assign")).status).toBe(
      200,
    );
    const other = await h.get(`/api/v1/scope-choices?management=${GRANTS}`, "u_assign");
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({ code: "AUTHORIZATION_DENIED" });
  });

  it("takes exactly a management permission and an optional scope type, and no Account", async () => {
    const h = harness({ grants: { u_assign: [ASSIGN] } });
    for (const query of [
      "",
      "?management=core.authorization.roles.manage",
      `?management=${ASSIGN}&management=${ASSIGN}`,
      `?management=${ASSIGN}&type=Not%20A%20Type`,
      `?management=${ASSIGN}&userId=u_sam`,
    ]) {
      expect((await h.get(`/api/v1/scope-choices${query}`, "u_assign")).status, query).toBe(400);
    }
  });

  it("says only whether the reach is everywhere when no type is asked, enumerating nothing", async () => {
    const unscoped = harness({ grants: { u_assign: [ASSIGN] } });
    expect(
      await (await unscoped.get(`/api/v1/scope-choices?management=${ASSIGN}`, "u_assign")).json(),
    ).toEqual({ everywhere: true, scopes: [] });
    const scoped = harness({
      reach: { u_lead: { [ASSIGN]: { kind: "scopes", scopes: [youth as never] } } },
    });
    expect(
      await (await scoped.get(`/api/v1/scope-choices?management=${ASSIGN}`, "u_lead")).json(),
    ).toEqual({ everywhere: false, scopes: [] });
    expect(scoped.covering).not.toHaveBeenCalled();
  });

  it("offers an unscoped manager no scopes: nothing can enumerate a type from the top (#263)", async () => {
    const h = harness({ grants: { u_owner: [ASSIGN] } });
    const response = await h.get(
      `/api/v1/scope-choices?management=${ASSIGN}&type=boards.board`,
      "u_owner",
    );
    expect(await response.json()).toEqual({ everywhere: true, scopes: [] });
    expect(h.covering).not.toHaveBeenCalled();
  });

  it("offers a scoped manager the covered scopes of the type whose labels they may see, and nothing else", async () => {
    const h = harness({
      covering: { available: true, scopes: [kids, hidden, room] },
      labels: {
        [kids]: { kind: "shown", label: "Kids" },
        [youth]: { kind: "shown", label: "Youth" },
      },
      reach: { u_lead: { [ASSIGN]: { kind: "scopes", scopes: [youth as never] } } },
    });
    const response = await h.get(
      `/api/v1/scope-choices?management=${ASSIGN}&type=boards.board`,
      "u_lead",
    );
    expect(response.status).toBe(200);
    // The hidden scope is omitted, uncounted, never offered by identifier; the room is another type.
    expect(await response.json()).toEqual({
      everywhere: false,
      scopes: [
        { label: "Kids", scope: kids },
        { label: "Youth", scope: youth },
      ],
    });
    // ADR 0095 §5's coverage from the viewer's own scopes, and labels asked for the viewer.
    expect(h.covering).toHaveBeenCalledWith([youth]);
    const [viewer, asked] = h.labels.mock.calls[0] ?? [];
    expect(viewer).toEqual(createAuthenticatedPrincipal("u_lead"));
    expect([...(asked ?? [])].sort()).toEqual([hidden, kids, youth].sort());
  });

  it("omits a scope whose label is missing or unavailable, without failing the answer", async () => {
    const h = harness({
      covering: { available: true, scopes: [kids] },
      labels: { [kids]: { kind: "unavailable" }, [youth]: { kind: "missing" } },
      reach: { u_lead: { [ASSIGN]: { kind: "scopes", scopes: [youth as never] } } },
    });
    const response = await h.get(
      `/api/v1/scope-choices?management=${ASSIGN}&type=boards.board`,
      "u_lead",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ everywhere: false, scopes: [] });
  });

  it("answers 0095's sanitized coverage refusal when coverage cannot all be known", async () => {
    const h = harness({
      covering: { available: false },
      reach: { u_lead: { [ASSIGN]: { kind: "scopes", scopes: [youth as never] } } },
    });
    const response = await h.get(
      `/api/v1/scope-choices?management=${ASSIGN}&type=boards.board`,
      "u_lead",
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ code: "SCOPE_COVERAGE_UNAVAILABLE" });
    expect(h.labels).not.toHaveBeenCalled();
  });
});
