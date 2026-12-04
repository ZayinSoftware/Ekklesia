import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  parseEkklesiaUserId,
} from "@ekklesia/contracts";
import {
  type AuthorizationStore,
  createAuthorizationEvaluator,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  composePlatformPermissionRegistry,
  createModuleUiPublicationRegistry,
  discoverModules,
  EMPTY_MODULE_REALTIME_REGISTRY,
  type LegacyModuleRuntimeServices,
  type ModuleDatabase,
} from "@ekklesia/core/modules";
import type { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiApp } from "../src/app.js";
import {
  DASHBOARD_NAVIGATION_LAYOUT_PATH,
  DASHBOARD_NAVIGATION_PATH,
} from "../src/dashboard-routes.js";
import { MODULE_UI_INVENTORY_PATH } from "../src/module-ui-inventory.js";
import {
  allowingDelegation,
  predicateAuthorizationFacts,
  unusedInspection,
  unusedReview,
  unusedRoleStore,
} from "./support/authorization-facts.js";
import { testDashboardHostAssets } from "./support/dashboard-host-assets.js";
import { createInMemoryAccountStore } from "./support/in-memory-account-store.js";
import { createInMemoryDashboardStore } from "./support/in-memory-dashboard-store.js";
import { moduleConfigurationOptionFor } from "./support/in-memory-module-configuration.js";
import {
  createInMemoryModuleLifecycleStore,
  moduleLifecycleSnapshotFor,
} from "./support/in-memory-module-lifecycle.js";
import { moduleStorageOptionFor } from "./support/in-memory-module-storage.js";
import { readyHealth } from "./support/ready-health.js";

const trustedOrigin = "https://dashboard.example.test";
const untrustedOrigin = "https://evil.example.test";
const viewerId = parseEkklesiaUserId("33333333-3333-4333-8333-333333333333");

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

interface ModuleFixture {
  readonly id: string;
  readonly name: string;
  readonly withUi?: boolean;
  /** Present, the fixture is a manifest v9 module declaring this navigation (ADR 0063). */
  readonly navigation?: unknown;
}

async function createModule(modulesDirectory: string, fixture: ModuleFixture): Promise<void> {
  const moduleDirectory = path.join(modulesDirectory, fixture.id);
  await mkdir(path.join(moduleDirectory, "dist/server"), { recursive: true });
  await writeFile(
    path.join(moduleDirectory, "package.json"),
    JSON.stringify({
      ekklesia: { layer: "module" },
      name: `@test/module-${fixture.id}`,
      type: "module",
      version: "1.0.0",
    }),
  );
  await writeFile(
    path.join(moduleDirectory, "ekklesia.module.json"),
    JSON.stringify({
      compatibility: { moduleSdk: "^0.1.0", platform: "^0.1.0" },
      entrypoints: {
        server: "./dist/server/index.js",
        ...(fixture.withUi === false ? {} : { ui: "./dist/ui/index.js" }),
      },
      id: fixture.id,
      manifestVersion: fixture.navigation === undefined ? 8 : 9,
      name: fixture.name,
      ...(fixture.navigation === undefined ? {} : { navigation: fixture.navigation }),
      version: "1.0.0",
    }),
  );
  await writeFile(
    path.join(moduleDirectory, "dist/server/index.js"),
    `export default { id: ${JSON.stringify(fixture.id)}, version: "1.0.0" };`,
  );
  if (fixture.withUi !== false) {
    await mkdir(path.join(moduleDirectory, "dist/ui"), { recursive: true });
    await writeFile(
      path.join(moduleDirectory, "dist/ui/index.js"),
      `export default { id: ${JSON.stringify(fixture.id)}, version: "1.0.0", mount() {} };\n`,
    );
  }
}

type DashboardSeed = NonNullable<Parameters<typeof createInMemoryDashboardStore>[0]>;

interface InstallOptions {
  readonly fixtures?: readonly ModuleFixture[];
  readonly principal?: EkklesiaPrincipal;
  readonly platformOwner?: boolean;
  readonly configuration?: DashboardSeed;
  /** Modules an administrator turned off: discovered, kept in the editor, and never mounted. */
  readonly disabled?: readonly string[];
}

const defaultFixtures: readonly ModuleFixture[] = [
  { id: "video", name: "Video" },
  { id: "livestream", name: "Livestream" },
  { id: "calendar", name: "Calendar" },
];

async function install(
  options: InstallOptions = {},
): Promise<{ app: Hono; dashboard: ReturnType<typeof createInMemoryDashboardStore> }> {
  const modulesDirectory = await mkdtemp(path.join(tmpdir(), "ekklesia-dashboard-routes-"));
  temporaryDirectories.push(modulesDirectory);
  for (const fixture of options.fixtures ?? defaultFixtures) {
    await createModule(modulesDirectory, fixture);
  }
  const modules = await discoverModules({
    moduleSdkVersion: "0.1.0",
    modulesDirectory,
    platformVersion: "0.1.0",
  });

  const evaluator = createAuthorizationEvaluator({
    facts: predicateAuthorizationFacts({
      declarations: composePlatformPermissionRegistry(modules).declarations,
      isPlatformOwner: () => options.platformOwner === true,
    }),
  });
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: vi.fn().mockResolvedValue(new Response(null, { status: 200 })),
    resolvePrincipal: vi.fn().mockResolvedValue(options.principal ?? ANONYMOUS_PRINCIPAL),
  };
  const store = {
    createGrant: vi.fn(),
    changeGrantExpiry: vi.fn(),
    getGrant: vi.fn(),
    grantPlatformOwner: vi.fn(),
    hasActiveGrant: vi.fn().mockResolvedValue(false),
    isActivePlatformOwner: vi.fn().mockResolvedValue(false),
    listGrantsForUser: vi.fn().mockResolvedValue({ grants: [] }),
    revokeGrant: vi.fn(),
    revokePlatformOwner: vi.fn(),
  } as unknown as AuthorizationStore;
  const snapshot = moduleLifecycleSnapshotFor(modules, {
    modules: (options.disabled ?? []).map((moduleId) => ({ enabled: false, moduleId })),
  });
  const running = modules.filter((module) =>
    snapshot.startedModuleIds.includes(module.manifest.id),
  );
  const dashboard = createInMemoryDashboardStore(options.configuration ?? {});

  const app = createApiApp({
    authorization: {
      delegation: allowingDelegation(),
      inspection: unusedInspection(),
      review: unusedReview(),
      roles: unusedRoleStore(),
      evaluator,
      registry: composePlatformPermissionRegistry(modules),
      store,
    },
    account: createInMemoryAccountStore(),
    dashboard,
    dashboardHostAssets: testDashboardHostAssets(),
    health: readyHealth(),
    moduleRoutes: Object.freeze([]),
    moduleRealtime: EMPTY_MODULE_REALTIME_REGISTRY,
    moduleServices: Object.freeze({
      database: Object.freeze({}) as unknown as ModuleDatabase,
    }) as LegacyModuleRuntimeServices,
    moduleUi: createModuleUiPublicationRegistry(running),
    moduleLifecycle: {
      snapshot,
      store: createInMemoryModuleLifecycleStore(),
    },
    moduleConfiguration: moduleConfigurationOptionFor(modules),
    moduleStorage: moduleStorageOptionFor(modules),
    runtime,
    trustedOrigins: [trustedOrigin],
  });

  return { app, dashboard };
}

function signedIn(): EkklesiaPrincipal {
  return createAuthenticatedPrincipal(viewerId);
}

interface NavigationEntry {
  readonly name: string;
  readonly navigation: {
    readonly icon: string | null;
    readonly landingLabel: string;
    readonly landingIcon: string | null;
    readonly pages: readonly {
      readonly id: string;
      readonly label: string;
      readonly path: string;
    }[];
  };
  readonly module: {
    readonly id: string;
    readonly version: string;
    readonly ui: { readonly url: string };
    readonly api: { readonly baseUrl: string };
    readonly permissions: readonly string[];
  };
}

interface NavigationBody {
  readonly groups: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly icon: string | null;
    readonly order: number;
    readonly modules: readonly NavigationEntry[];
  }>;
  readonly ungrouped: readonly NavigationEntry[];
}

async function navigationOf(app: Hono): Promise<NavigationBody> {
  const response = await app.request(DASHBOARD_NAVIGATION_PATH);
  expect(response.status).toBe(200);
  return (await response.json()) as NavigationBody;
}

/** An administrator: a platform owner, who passes the evaluator's owner bypass for the restricted
 * manage permission exactly as in production. */
async function administrator(
  configuration: DashboardSeed = {},
  options: Omit<InstallOptions, "configuration" | "platformOwner" | "principal"> = {},
) {
  return install({ ...options, configuration, platformOwner: true, principal: signedIn() });
}

function mutate(
  app: Hono,
  method: "PUT" | "DELETE" | "POST" | "PATCH",
  url: string,
  body?: unknown,
) {
  return app.request(url, {
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    headers: {
      origin: trustedOrigin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    method,
  });
}

describe("Dashboard navigation — reading", () => {
  it("shows every mountable module as ungrouped when nothing is configured", async () => {
    const { app } = await install({ principal: signedIn() });

    const navigation = await navigationOf(app);

    expect(navigation.groups).toEqual([]);
    // A fresh installation is immediately usable: no initialization write, no manual database edit.
    expect(navigation.ungrouped.map((entry) => entry.name)).toEqual([
      "Calendar",
      "Livestream",
      "Video",
    ]);
  });

  it("renders the module's own manifest name, never its id", async () => {
    const { app } = await install({ principal: signedIn() });

    const navigation = await navigationOf(app);

    expect(navigation.ungrouped.map((entry) => entry.name)).not.toContain("livestream");
    expect(navigation.ungrouped.find((entry) => entry.module.id === "livestream")?.name).toBe(
      "Livestream",
    );
  });

  it("groups and orders exactly as the stored configuration says", async () => {
    const { app } = await install({
      configuration: {
        groups: [
          { id: "planning", label: "Planning", sortOrder: 20 },
          { id: "media", label: "Media", sortOrder: 10 },
        ],
        placements: [
          { groupId: "media", moduleId: "livestream", sortOrder: 20 },
          { groupId: "media", moduleId: "video", sortOrder: 10 },
          { groupId: "planning", moduleId: "calendar", sortOrder: 10 },
        ],
      },
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);

    expect(
      navigation.groups.map((group) => [group.label, group.modules.map((entry) => entry.name)]),
    ).toEqual([
      ["Media", ["Video", "Livestream"]],
      ["Planning", ["Calendar"]],
    ]);
    expect(navigation.ungrouped).toEqual([]);
  });

  it("embeds the generic mount descriptor unchanged inside each entry", async () => {
    const { app } = await install({ principal: signedIn() });

    const navigation = await navigationOf(app);
    const livestream = navigation.ungrouped.find((entry) => entry.module.id === "livestream");

    // Presentation wraps the host-neutral descriptor; it never rewrites it.
    expect(livestream?.module).toEqual({
      contributions: [],
      api: { baseUrl: "/api/v1/modules/livestream" },
      display: null,
      id: "livestream",
      permissions: [],
      realtime: { baseUrl: "/api/v1/module-realtime/livestream" },
      ui: { url: "/api/v1/module-ui/livestream/1.0.0" },
      version: "1.0.0",
    });
    expect(Object.keys(livestream ?? {}).sort()).toEqual(["module", "name", "navigation"]);
    // A module that declares no navigation — this manifest v8 fixture — is drawn with the generic
    // icon and has its root as its only page (ADR 0063). Never a group or an order.
    // Its landing view is called by the module's own name: there is no generic label (ADR 0069).
    expect(livestream?.navigation).toEqual({
      icon: null,
      landingIcon: null,
      landingLabel: livestream?.name,
      pages: [],
    });
    expect(livestream?.navigation.landingLabel).not.toBe("Home");
  });

  it("carries a manifest v9 module's own icon and pages beside its descriptor, in declared order", async () => {
    const { app } = await install({
      fixtures: [
        {
          id: "signage",
          name: "Signage",
          navigation: {
            icon: "monitor-play",
            landingIcon: "play",
            landingLabel: "Playback",
            pages: [
              { icon: "calendar", id: "timelines", label: "Timelines", path: "timelines" },
              { id: "media", label: "Media", path: "media" },
            ],
          },
        },
        {
          id: "library",
          name: "Library",
          // A released v9 module that never labelled its landing view or drew an icon.
          navigation: { pages: [{ id: "books", label: "Books", path: "books" }] },
        },
        { id: "calendar", name: "Calendar" },
      ],
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);
    const signage = navigation.ungrouped.find((entry) => entry.module.id === "signage");
    const calendar = navigation.ungrouped.find((entry) => entry.module.id === "calendar");

    expect(signage?.navigation).toEqual({
      icon: "monitor-play",
      landingIcon: "play",
      landingLabel: "Playback",
      pages: [
        { icon: "calendar", id: "timelines", label: "Timelines", path: "timelines" },
        // No icon is `null` on the wire, never a placeholder name.
        { icon: null, id: "media", label: "Media", path: "media" },
      ],
    });
    // The label is already resolved on the wire: a module that gave none is called by its own name.
    expect(navigation.ungrouped.find((entry) => entry.module.id === "library")?.navigation).toEqual(
      {
        icon: null,
        landingIcon: null,
        landingLabel: "Library",
        pages: [{ icon: null, id: "books", label: "Books", path: "books" }],
      },
    );
    // The host-neutral descriptor is untouched by navigation: it lives beside it, never inside.
    expect(Object.keys(signage?.module ?? {}).sort()).toEqual(
      Object.keys(calendar?.module ?? {}).sort(),
    );
    // A manifest v8 module beside it keeps the generic icon and its single root page.
    expect(calendar?.navigation).toEqual({
      icon: null,
      landingIcon: null,
      landingLabel: "Calendar",
      pages: [],
    });
  });

  it("refuses at discovery a v9 module whose navigation is unsafe, so it never reaches the sidebar", async () => {
    const { app } = await install({
      fixtures: [
        { id: "calendar", name: "Calendar" },
        {
          id: "escape",
          name: "Escape",
          navigation: { pages: [{ id: "out", label: "Out", path: "../settings" }] },
        },
      ],
      principal: signedIn(),
    }).catch((error: unknown) => ({ app: undefined, error }));

    // Discovery is atomic (ADR 0005): an invalid manifest fails the whole inventory rather than
    // quietly dropping one module, exactly as for any other manifest error.
    expect(app).toBeUndefined();
  });

  it("agrees exactly with the generic inventory about what is mountable", async () => {
    const { app } = await install({
      configuration: {
        groups: [{ id: "media", label: "Media", sortOrder: 10 }],
        placements: [{ groupId: "media", moduleId: "video", sortOrder: 10 }],
      },
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);
    const inventory = (await (await app.request(MODULE_UI_INVENTORY_PATH)).json()) as {
      modules: ReadonlyArray<{ id: string }>;
    };

    const navigationModules = [
      ...navigation.groups.flatMap((group) => group.modules),
      ...navigation.ungrouped,
    ].map((entry) => entry.module);
    // Both derive from one publication registry through one shared description, so they cannot
    // disagree about what exists or about any URL.
    expect(navigationModules.map((module) => module.id).sort()).toEqual(
      inventory.modules.map((module) => module.id).sort(),
    );
  });

  it("keeps the generic inventory free of presentation metadata", async () => {
    const { app } = await install({ principal: signedIn() });

    const body = await (await app.request(MODULE_UI_INVENTORY_PATH)).text();

    // The host-neutral contract a standalone host consumes must not learn Ekklesia has folders or
    // display names. That layering is the whole reason navigation is a separate route.
    for (const field of ["name", "label", "group", "order", "ungrouped"]) {
      expect(body, field).not.toContain(`"${field}"`);
    }
  });

  it("omits a module that is no longer installed, without breaking navigation", async () => {
    const { app } = await install({
      configuration: {
        groups: [{ id: "media", label: "Media", sortOrder: 10 }],
        placements: [
          { groupId: "media", moduleId: "video", sortOrder: 10 },
          { groupId: "media", moduleId: "removed-module", sortOrder: 20 },
        ],
      },
      fixtures: [{ id: "video", name: "Video" }],
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);

    expect(navigation.groups[0]?.modules.map((entry) => entry.module.id)).toEqual(["video"]);
    expect(JSON.stringify(navigation)).not.toContain("removed-module");
  });

  it("keeps a newly installed module visible alongside an existing arrangement", async () => {
    const { app } = await install({
      configuration: {
        groups: [{ id: "media", label: "Media", sortOrder: 10 }],
        placements: [{ groupId: "media", moduleId: "video", sortOrder: 10 }],
      },
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);

    expect(navigation.groups[0]?.modules.map((entry) => entry.name)).toEqual(["Video"]);
    // Calendar and Livestream were never configured and are still reachable.
    expect(navigation.ungrouped.map((entry) => entry.name)).toEqual(["Calendar", "Livestream"]);
  });

  it("excludes a module that ships no UI, exactly like the inventory does", async () => {
    const { app } = await install({
      fixtures: [
        { id: "video", name: "Video" },
        { id: "roster", name: "Roster", withUi: false },
      ],
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);

    expect(JSON.stringify(navigation)).not.toContain("Roster");
  });

  it("leaks no filesystem path, package root, or manifest internal", async () => {
    const { app } = await install({ principal: signedIn() });

    const body = await (await app.request(DASHBOARD_NAVIGATION_PATH)).text();

    expect(body).not.toContain(tmpdir());
    expect(body).not.toContain("dist");
    expect(body).not.toContain("@test/module-");
    expect(body).not.toContain("ekklesia.module.json");
    expect(body).not.toContain("entrypoints");
    expect(body).not.toContain("manifestVersion");
  });

  it("is per-principal, uncached, and refused to anonymous callers", async () => {
    const { app: anonymous } = await install();
    const { app } = await install({ principal: signedIn() });

    const denied = await anonymous.request(DASHBOARD_NAVIGATION_PATH);
    const allowed = await app.request(DASHBOARD_NAVIGATION_PATH, {
      headers: { origin: trustedOrigin },
    });

    expect(denied.status).toBe(403);
    expect(await denied.text()).not.toContain("Livestream");
    expect(allowed.headers.get("cache-control")).toBe("no-store");
    const vary = allowed.headers.get("vary")?.toLowerCase() ?? "";
    expect(vary).toContain("origin");
    expect(vary).toContain("cookie");
  });
});

describe("Dashboard navigation — organizing", () => {
  it("creates a group and places a module, and both persist into the resolved view", async () => {
    const { app } = await administrator();

    expect(
      (
        await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, {
          label: "Media",
          order: 10,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/placements/livestream`, {
          groupId: "media",
          order: 10,
        })
      ).status,
    ).toBe(200);

    const navigation = await navigationOf(app);

    expect(navigation.groups.map((group) => group.label)).toEqual(["Media"]);
    expect(navigation.groups[0]?.modules.map((entry) => entry.name)).toEqual(["Livestream"]);
    expect(navigation.ungrouped.map((entry) => entry.name)).toEqual(["Calendar", "Video"]);
  });

  it("renames a group without moving anything", async () => {
    const { app } = await administrator({
      groups: [{ id: "media", label: "Media", sortOrder: 10 }],
      placements: [{ groupId: "media", moduleId: "livestream", sortOrder: 10 }],
    });

    await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, {
      label: "Sunday Production",
      order: 10,
    });
    const navigation = await navigationOf(app);

    expect(navigation.groups[0]).toMatchObject({ id: "media", label: "Sunday Production" });
    expect(navigation.groups[0]?.modules.map((entry) => entry.name)).toEqual(["Livestream"]);
  });

  it("moves a module between groups and changes only its placement", async () => {
    const { app } = await administrator({
      groups: [
        { id: "media", label: "Media", sortOrder: 10 },
        { id: "sunday-production", label: "Sunday Production", sortOrder: 5 },
      ],
      placements: [
        { groupId: "media", moduleId: "livestream", sortOrder: 10 },
        { groupId: "media", moduleId: "video", sortOrder: 20 },
      ],
    });
    const before = await navigationOf(app);
    const livestreamBefore = before.groups
      .flatMap((group) => group.modules)
      .find((entry) => entry.module.id === "livestream");

    await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/placements/livestream`, {
      groupId: "sunday-production",
      order: 10,
    });
    const after = await navigationOf(app);
    const livestreamAfter = after.groups
      .flatMap((group) => group.modules)
      .find((entry) => entry.module.id === "livestream");

    // The one property this whole pass exists to guarantee: the module — its artifact URL, its API
    // root, its permissions, its version, its name — is byte-identical across the move.
    expect(livestreamAfter).toEqual(livestreamBefore);
    expect(
      after.groups.find((group) => group.id === "sunday-production")?.modules.map((e) => e.name),
    ).toEqual(["Livestream"]);
    expect(after.groups.find((group) => group.id === "media")?.modules.map((e) => e.name)).toEqual([
      "Video",
    ]);
  });

  it("ungroups a module deliberately", async () => {
    const { app } = await administrator({
      groups: [{ id: "media", label: "Media", sortOrder: 10 }],
      placements: [{ groupId: "media", moduleId: "video", sortOrder: 10 }],
    });

    await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/placements/video`, {
      groupId: null,
      order: 5,
    });
    const navigation = await navigationOf(app);

    // The group is empty now, so the everyday navigation no longer draws it (ADR 0067).
    expect(navigation.groups).toEqual([]);
    expect(navigation.ungrouped.map((entry) => entry.name)).toEqual([
      "Video",
      "Calendar",
      "Livestream",
    ]);
  });

  it("ungroups a deleted group's modules rather than losing them", async () => {
    const { app } = await administrator({
      groups: [{ id: "media", label: "Media", sortOrder: 10 }],
      placements: [{ groupId: "media", moduleId: "video", sortOrder: 10 }],
    });

    const deleted = await mutate(app, "DELETE", `${DASHBOARD_NAVIGATION_PATH}/groups/media`);
    const navigation = await navigationOf(app);

    expect(deleted.status).toBe(204);
    expect(navigation.groups).toEqual([]);
    expect(navigation.ungrouped.map((entry) => entry.name)).toEqual([
      "Video",
      "Calendar",
      "Livestream",
    ]);
  });

  it("refuses a placement naming a group that does not exist", async () => {
    const { app } = await administrator();

    const response = await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/placements/video`, {
      groupId: "not-a-group",
      order: 10,
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "DASHBOARD_GROUP_NOT_FOUND" });
  });

  it("refuses a body carrying anything beyond the declared fields", async () => {
    const { app } = await administrator();

    const bodies: readonly unknown[] = [
      { label: "Media", order: 10, parentGroupId: "root" },
      { label: "Media", order: 10, ownerModuleId: "video" },
      { label: "Media" },
      { label: "", order: 10 },
      { label: "Media", order: -1 },
      { label: "Media", order: 1.5 },
      { label: 42, order: 10 },
      [],
      null,
    ];
    for (const body of bodies) {
      const response = await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json(), JSON.stringify(body)).toEqual({ code: "INVALID_REQUEST" });
    }
  });

  it("refuses a malformed group identifier in the path", async () => {
    const { app } = await administrator();

    const response = await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/groups/Not%20Valid`, {
      label: "Media",
      order: 10,
    });

    expect(response.status).toBe(400);
  });
});

describe("Dashboard navigation — authority", () => {
  it("refuses organizing to a signed-in user without the manage permission", async () => {
    // Reading works for any signed-in user; organizing does not.
    const { app } = await install({ principal: signedIn() });

    expect((await app.request(DASHBOARD_NAVIGATION_PATH)).status).toBe(200);
    const response = await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, {
      label: "Media",
      order: 10,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "AUTHORIZATION_DENIED",
      permission: "core.dashboard.navigation.manage",
    });
  });

  it("refuses organizing from an untrusted origin, before authorization even runs", async () => {
    const { app } = await administrator();

    const response = await app.request(`${DASHBOARD_NAVIGATION_PATH}/groups/media`, {
      body: JSON.stringify({ label: "Media", order: 10 }),
      headers: { "content-type": "application/json", origin: untrustedOrigin },
      method: "PUT",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "UNTRUSTED_ORIGIN" });
  });

  it("refuses organizing to an anonymous caller", async () => {
    const { app } = await install();

    for (const [method, url, body] of [
      ["PUT", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, { label: "Media", order: 10 }],
      ["DELETE", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, undefined],
      ["PUT", `${DASHBOARD_NAVIGATION_PATH}/placements/video`, { groupId: null, order: 0 }],
    ] as const) {
      const response = await mutate(app, method, url, body);
      expect(response.status, `${method} ${url}`).toBe(403);
    }
  });

  it("grants no module authority to an administrator who reorganizes the Dashboard", async () => {
    // The platform owner holds `core.dashboard.navigation.manage` through the owner bypass. That
    // says nothing about any module: the hints in the navigation view are still evaluated per
    // module permission, and every module route stays enforced on its own.
    const { app } = await administrator();

    await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, {
      label: "Media",
      order: 10,
    });
    await mutate(app, "PUT", `${DASHBOARD_NAVIGATION_PATH}/placements/livestream`, {
      groupId: "media",
      order: 10,
    });
    const navigation = await navigationOf(app);

    const livestream = navigation.groups[0]?.modules[0];
    // The fixture modules declare no permissions at all, so an owner still holds none for them:
    // moving a module into a folder cannot manufacture a permission hint, let alone a grant.
    expect(livestream?.module.permissions).toEqual([]);
  });

  it("routes no method the navigation contract does not define", async () => {
    const { app } = await administrator();

    for (const method of ["POST", "PATCH", "PUT", "DELETE"] as const) {
      const response = await app.request(DASHBOARD_NAVIGATION_PATH, {
        headers: { origin: trustedOrigin },
        method,
      });
      expect(response.status, method).toBe(404);
    }
  });
});

interface LayoutModule {
  readonly id: string;
  readonly name: string;
  readonly icon: string | null;
  readonly pages: readonly string[];
  readonly state: string;
}

interface LayoutBody {
  readonly groups: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly icon: string | null;
    readonly modules: readonly LayoutModule[];
  }>;
  readonly ungrouped: readonly LayoutModule[];
}

async function layoutOf(app: Hono): Promise<LayoutBody> {
  const response = await app.request(DASHBOARD_NAVIGATION_LAYOUT_PATH);
  expect(response.status).toBe(200);
  return (await response.json()) as LayoutBody;
}

function arrangement(layout: LayoutBody) {
  return {
    groups: layout.groups.map((group) => ({
      id: group.id,
      modules: group.modules.map((module) => module.id),
    })),
    ungrouped: layout.ungrouped.map((module) => module.id),
  };
}

const signageFixture: ModuleFixture = {
  id: "signage",
  name: "Signage",
  navigation: {
    icon: "monitor-play",
    pages: [
      { id: "channels", label: "Channels", path: "channels" },
      { id: "timelines", label: "Timelines", path: "timelines" },
    ],
  },
};

const presentationFixtures: readonly ModuleFixture[] = [
  signageFixture,
  { id: "announcements", name: "Announcements" },
  { id: "people", name: "People" },
  { id: "media", name: "Media" },
];

describe("Dashboard navigation groups (ADR 0067) — what everyone sees", () => {
  it("carries each group's icon, and null for one drawn with the generic folder", async () => {
    const { app } = await install({
      configuration: {
        groups: [
          { icon: "monitor-play", id: "presentation", label: "Presentation", sortOrder: 0 },
          { id: "people", label: "People & Ministry", sortOrder: 1 },
        ],
        placements: [
          { groupId: "presentation", moduleId: "signage", sortOrder: 0 },
          { groupId: "people", moduleId: "people", sortOrder: 0 },
        ],
      },
      fixtures: presentationFixtures,
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);

    expect(navigation.groups.map((group) => [group.label, group.icon])).toEqual([
      ["Presentation", "monitor-play"],
      ["People & Ministry", null],
    ]);
  });

  it("draws no group with nothing in it, and no group whose only module is turned off", async () => {
    const { app } = await install({
      configuration: {
        groups: [
          { id: "empty", label: "Empty", sortOrder: 0 },
          { id: "presentation", label: "Presentation", sortOrder: 1 },
          { id: "people", label: "People & Ministry", sortOrder: 2 },
        ],
        placements: [
          { groupId: "presentation", moduleId: "signage", sortOrder: 0 },
          { groupId: "people", moduleId: "people", sortOrder: 0 },
          { groupId: "empty", moduleId: "uninstalled", sortOrder: 0 },
        ],
      },
      disabled: ["people"],
      fixtures: presentationFixtures,
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);

    expect(navigation.groups.map((group) => group.label)).toEqual(["Presentation"]);
    expect(JSON.stringify(navigation)).not.toContain("People");
    expect(JSON.stringify(navigation)).not.toContain("uninstalled");
  });

  it("keeps a module's own pages under it, wherever it is placed", async () => {
    const { app } = await install({
      configuration: {
        groups: [{ id: "presentation", label: "Presentation", sortOrder: 0 }],
        placements: [{ groupId: "presentation", moduleId: "signage", sortOrder: 0 }],
      },
      fixtures: presentationFixtures,
      principal: signedIn(),
    });

    const navigation = await navigationOf(app);
    const signage = navigation.groups[0]?.modules[0];

    expect(signage?.module.id).toBe("signage");
    expect(signage?.navigation.pages.map((page) => page.path)).toEqual(["channels", "timelines"]);
    // A group is never part of a module's address: its UI and API stay where they always were.
    expect(signage?.module.ui.url).toBe("/api/v1/module-ui/signage/1.0.0");
    expect(signage?.module.api.baseUrl).toBe("/api/v1/modules/signage");
  });
});

describe("Dashboard navigation groups (ADR 0067) — the editor's view", () => {
  it("lists every installed module with a Dashboard UI exactly once, turned off or not", async () => {
    const { app } = await administrator(
      {
        groups: [
          { icon: "monitor-play", id: "presentation", label: "Presentation", sortOrder: 0 },
          { id: "empty", label: "Not used yet", sortOrder: 1 },
        ],
        placements: [
          { groupId: "presentation", moduleId: "signage", sortOrder: 0 },
          { groupId: "presentation", moduleId: "announcements", sortOrder: 1 },
          { groupId: "presentation", moduleId: "gone", sortOrder: 2 },
        ],
      },
      {
        disabled: ["announcements"],
        fixtures: [...presentationFixtures, { id: "roster", name: "Roster", withUi: false }],
      },
    );

    const layout = await layoutOf(app);

    expect(layout.groups.map((group) => [group.label, group.icon])).toEqual([
      ["Presentation", "monitor-play"],
      // Empty, and still here to fill, rename, or delete.
      ["Not used yet", null],
    ]);
    expect(layout.groups[0]?.modules).toEqual([
      {
        icon: "monitor-play",
        id: "signage",
        name: "Signage",
        pages: ["Channels", "Timelines"],
        state: "running",
      },
      { icon: null, id: "announcements", name: "Announcements", pages: [], state: "disabled" },
    ]);
    // Never configured, so ungrouped — the place a newly installed module appears — by id.
    expect(layout.ungrouped.map((module) => module.id)).toEqual(["media", "people"]);
    // A stale placement for a module that is not installed invents no item, and a display-only
    // module has no place in the Dashboard's navigation.
    expect(JSON.stringify(layout)).not.toContain("gone");
    expect(JSON.stringify(layout)).not.toContain("Roster");
  });

  it("is refused to anyone who may not organize the Dashboard", async () => {
    const { app: reader } = await install({ principal: signedIn() });
    const { app: anonymous } = await install();

    expect((await reader.request(DASHBOARD_NAVIGATION_LAYOUT_PATH)).status).toBe(403);
    expect((await anonymous.request(DASHBOARD_NAVIGATION_LAYOUT_PATH)).status).toBe(403);
  });
});

describe("Dashboard navigation groups (ADR 0067) — creating, renaming, deleting", () => {
  it("creates a group with an opaque id of the server's choosing, after every other group", async () => {
    const { app } = await administrator({
      groups: [{ id: "media", label: "Media", sortOrder: 4 }],
    });

    const response = await mutate(app, "POST", `${DASHBOARD_NAVIGATION_PATH}/groups`, {
      icon: "monitor-play",
      label: "  Presentation  ",
    });
    const created = (await response.json()) as { id: string; label: string; icon: string };

    expect(response.status).toBe(201);
    expect(created.label).toBe("Presentation");
    expect(created.icon).toBe("monitor-play");
    expect(created.id).not.toContain("presentation");
    expect((await layoutOf(app)).groups.map((group) => group.label)).toEqual([
      "Media",
      "Presentation",
    ]);
  });

  it("creates a group with no icon, drawn with the generic folder", async () => {
    const { app } = await administrator();

    const response = await mutate(app, "POST", `${DASHBOARD_NAVIGATION_PATH}/groups`, {
      label: "People & Ministry",
    });

    expect(response.status).toBe(201);
    expect(((await response.json()) as { icon: unknown }).icon).toBeNull();
  });

  it("refuses a name that would look the same as another group's in the sidebar", async () => {
    const { app } = await administrator({
      groups: [{ id: "media", label: "Media", sortOrder: 0 }],
    });

    for (const label of ["Media", "media", "MEDIA", " media ", "Ｍｅｄｉａ"]) {
      const response = await mutate(app, "POST", `${DASHBOARD_NAVIGATION_PATH}/groups`, { label });
      expect(response.status, label).toBe(409);
      expect(await response.json(), label).toEqual({ code: "DASHBOARD_GROUP_LABEL_TAKEN" });
    }
  });

  it("refuses a name or icon it cannot safely draw, and any field it does not define", async () => {
    const { app } = await administrator();

    const bodies: readonly unknown[] = [
      { label: "" },
      { label: "   " },
      { label: "x".repeat(61) },
      { label: "Line\nbreak" },
      { label: "Tab\there" },
      { label: "Bell\u0007" },
      { label: "Spoof\u202eevil" },
      { label: "Media", icon: "not-a-lucide-icon" },
      { label: "Media", icon: "<svg onload=alert(1)>" },
      { label: "Media", icon: { $$typeof: "react.element" } },
      { label: "Media", icon: 7 },
      { id: "chosen-by-client", label: "Media" },
      { label: "Media", order: 3 },
      { label: "Media", parentGroupId: "root" },
      [],
      null,
    ];
    for (const body of bodies) {
      const response = await mutate(app, "POST", `${DASHBOARD_NAVIGATION_PATH}/groups`, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json(), JSON.stringify(body)).toEqual({ code: "INVALID_REQUEST" });
    }
    expect((await layoutOf(app)).groups).toEqual([]);
  });

  it("accepts a name of exactly the longest length, and other scripts and symbols", async () => {
    const { app } = await administrator();

    for (const label of ["x".repeat(60), "Ministère & Œuvres", "子どもミニストリー", "Music 🎵"]) {
      const response = await mutate(app, "POST", `${DASHBOARD_NAVIGATION_PATH}/groups`, { label });
      expect(response.status, label).toBe(201);
    }
  });

  it("renames a group, changes its icon, and clears it, keeping its id and its modules", async () => {
    const { app } = await administrator(
      {
        groups: [{ id: "presentation", label: "Presentation", sortOrder: 0 }],
        placements: [{ groupId: "presentation", moduleId: "signage", sortOrder: 0 }],
      },
      { fixtures: presentationFixtures },
    );
    const url = `${DASHBOARD_NAVIGATION_PATH}/groups/presentation`;

    expect((await mutate(app, "PATCH", url, { label: "Worship" })).status).toBe(200);
    expect((await mutate(app, "PATCH", url, { icon: "music" })).status).toBe(200);
    let layout = await layoutOf(app);
    expect(layout.groups[0]).toMatchObject({ icon: "music", id: "presentation", label: "Worship" });
    expect(layout.groups[0]?.modules.map((module) => module.id)).toEqual(["signage"]);

    expect((await mutate(app, "PATCH", url, { icon: null })).status).toBe(200);
    layout = await layoutOf(app);
    expect(layout.groups[0]?.icon).toBeNull();
  });

  it("refuses renaming a group to another group's name, an empty change, and an unknown group", async () => {
    const { app } = await administrator({
      groups: [
        { id: "media", label: "Media", sortOrder: 0 },
        { id: "people", label: "People", sortOrder: 1 },
      ],
    });

    const taken = await mutate(app, "PATCH", `${DASHBOARD_NAVIGATION_PATH}/groups/people`, {
      label: "MEDIA",
    });
    expect(taken.status).toBe(409);
    // Renaming a group to its own name in another case is not a collision.
    expect(
      (
        await mutate(app, "PATCH", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, {
          label: "MEDIA",
        })
      ).status,
    ).toBe(200);
    expect(
      (await mutate(app, "PATCH", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, {})).status,
    ).toBe(400);
    expect(
      (await mutate(app, "PATCH", `${DASHBOARD_NAVIGATION_PATH}/groups/nope`, { label: "X" }))
        .status,
    ).toBe(404);
  });

  it("deletes a group by returning its modules to Ungrouped — after those already there", async () => {
    const { app } = await administrator(
      {
        groups: [{ id: "presentation", label: "Presentation", sortOrder: 0 }],
        placements: [
          { groupId: "presentation", moduleId: "signage", sortOrder: 0 },
          { groupId: "presentation", moduleId: "announcements", sortOrder: 1 },
          { groupId: null, moduleId: "media", sortOrder: 0 },
          { groupId: null, moduleId: "people", sortOrder: 1 },
        ],
      },
      { fixtures: presentationFixtures },
    );

    const response = await mutate(
      app,
      "DELETE",
      `${DASHBOARD_NAVIGATION_PATH}/groups/presentation`,
    );
    const layout = await layoutOf(app);

    expect(response.status).toBe(204);
    expect(layout.groups).toEqual([]);
    expect(layout.ungrouped.map((module) => [module.id, module.state])).toEqual([
      ["media", "running"],
      ["people", "running"],
      ["signage", "running"],
      ["announcements", "running"],
    ]);
  });
});

describe("Dashboard navigation groups (ADR 0067) — arranging", () => {
  const seeded: DashboardSeed = {
    groups: [
      { id: "presentation", label: "Presentation", sortOrder: 0 },
      { id: "people", label: "People & Ministry", sortOrder: 1 },
    ],
    placements: [
      { groupId: "presentation", moduleId: "signage", sortOrder: 0 },
      { groupId: "presentation", moduleId: "announcements", sortOrder: 1 },
      { groupId: "people", moduleId: "people", sortOrder: 0 },
    ],
  };

  it("applies one whole arrangement — groups, members, and order — and answers with it", async () => {
    const { app, dashboard } = await administrator(seeded, { fixtures: presentationFixtures });
    const writes = dashboard.writes();

    const response = await mutate(app, "PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, {
      groups: [
        { id: "people", modules: ["people", "announcements"] },
        { id: "presentation", modules: ["media", "signage"] },
      ],
      ungrouped: [],
    });
    const answered = (await response.json()) as LayoutBody;

    expect(response.status).toBe(200);
    expect(arrangement(answered)).toEqual({
      groups: [
        { id: "people", modules: ["people", "announcements"] },
        { id: "presentation", modules: ["media", "signage"] },
      ],
      ungrouped: [],
    });
    expect(arrangement(await layoutOf(app))).toEqual(arrangement(answered));
    // One completed move is one write, never one per item or per pointer movement.
    expect(dashboard.writes()).toBe(writes + 1);
  });

  it("moves a module back to Ungrouped and reorders the ungrouped modules", async () => {
    const { app } = await administrator(seeded, { fixtures: presentationFixtures });

    await mutate(app, "PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, {
      groups: [
        { id: "presentation", modules: ["signage"] },
        { id: "people", modules: ["people"] },
      ],
      ungrouped: ["media", "announcements"],
    });
    const navigation = await navigationOf(app);

    expect(navigation.ungrouped.map((entry) => entry.module.id)).toEqual([
      "media",
      "announcements",
    ]);
    await mutate(app, "PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, {
      groups: [
        { id: "presentation", modules: ["signage"] },
        { id: "people", modules: ["people"] },
      ],
      ungrouped: ["announcements", "media"],
    });
    expect((await navigationOf(app)).ungrouped.map((entry) => entry.module.id)).toEqual([
      "announcements",
      "media",
    ]);
  });

  it("never changes what a module is or where it lives when it moves", async () => {
    const { app } = await administrator(seeded, { fixtures: presentationFixtures });
    const find = (navigation: NavigationBody) =>
      [...navigation.groups.flatMap((group) => group.modules), ...navigation.ungrouped].find(
        (entry) => entry.module.id === "signage",
      );
    const before = find(await navigationOf(app));

    await mutate(app, "PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, {
      groups: [
        { id: "presentation", modules: [] },
        { id: "people", modules: ["signage"] },
      ],
      ungrouped: [],
    });
    const after = find(await navigationOf(app));

    expect(after).toEqual(before);
  });

  it("keeps a turned-off module's place, so it returns there when turned back on", async () => {
    const { app } = await administrator(seeded, {
      disabled: ["announcements"],
      fixtures: presentationFixtures,
    });

    // The everyday navigation does not show it…
    expect(JSON.stringify(await navigationOf(app))).not.toContain("announcements");
    // …the editor does, in its place, and can still move it.
    const response = await mutate(app, "PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, {
      groups: [
        { id: "presentation", modules: ["signage"] },
        { id: "people", modules: ["announcements", "people"] },
      ],
      ungrouped: [],
    });
    expect(response.status).toBe(200);
    const kept = await layoutOf(app);
    expect(kept.groups[1]?.modules.map((module) => [module.id, module.state])).toEqual([
      ["announcements", "disabled"],
      ["people", "running"],
    ]);
  });

  it("refuses an arrangement that is stale: a group created or deleted since it was read", async () => {
    const { app } = await administrator(seeded, { fixtures: presentationFixtures });

    for (const groups of [
      [{ id: "presentation", modules: ["signage"] }],
      [
        { id: "presentation", modules: ["signage"] },
        { id: "people", modules: [] },
        { id: "invented", modules: [] },
      ],
    ]) {
      const response = await mutate(app, "PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, {
        groups,
        ungrouped: [],
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ code: "DASHBOARD_LAYOUT_STALE" });
    }
    expect(arrangement(await layoutOf(app)).groups[0]?.modules).toEqual([
      "signage",
      "announcements",
    ]);
  });

  it("refuses a module in two places, an unknown or display-only module, and any extra field", async () => {
    const { app, dashboard } = await administrator(seeded, {
      fixtures: [...presentationFixtures, { id: "roster", name: "Roster", withUi: false }],
    });
    const writes = dashboard.writes();
    const groups = (presentation: string[], people: string[] = []) => [
      { id: "presentation", modules: presentation },
      { id: "people", modules: people },
    ];

    const bodies: readonly unknown[] = [
      { groups: groups(["signage"], ["signage"]), ungrouped: [] },
      { groups: groups(["signage"]), ungrouped: ["signage"] },
      { groups: groups(["signage", "signage"]), ungrouped: [] },
      { groups: groups(["not-installed"]), ungrouped: [] },
      { groups: groups(["roster"]), ungrouped: [] },
      { groups: groups(["Signage"]), ungrouped: [] },
      { groups: [...groups([]), { id: "presentation", modules: [] }], ungrouped: [] },
      { groups: groups([]), ungrouped: [], labels: { signage: "Hacked" } },
      { groups: [{ id: "presentation", modules: [], icon: "music" }], ungrouped: [] },
      { groups: groups([]) },
      { groups: groups([]), ungrouped: "signage" },
      { groups: groups([]), ungrouped: [7] },
      { groups: "presentation", ungrouped: [] },
      [],
      null,
    ];
    for (const body of bodies) {
      const response = await mutate(app, "PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json(), JSON.stringify(body)).toEqual({ code: "INVALID_REQUEST" });
    }
    expect(dashboard.writes()).toBe(writes);
  });
});

describe("Dashboard navigation groups (ADR 0067) — authority", () => {
  const changes: ReadonlyArray<readonly ["POST" | "PATCH" | "PUT" | "DELETE", string, unknown]> = [
    ["POST", `${DASHBOARD_NAVIGATION_PATH}/groups`, { label: "Media" }],
    ["PATCH", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, { label: "Media" }],
    ["DELETE", `${DASHBOARD_NAVIGATION_PATH}/groups/media`, undefined],
    ["PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, { groups: [], ungrouped: [] }],
  ];

  it("refuses every change to a signed-in person who may only read navigation", async () => {
    const { app, dashboard } = await install({
      configuration: { groups: [{ id: "media", label: "Media", sortOrder: 0 }] },
      principal: signedIn(),
    });

    for (const [method, url, body] of changes) {
      const response = await mutate(app, method, url, body);
      expect(response.status, `${method} ${url}`).toBe(403);
      expect(await response.json()).toEqual({
        code: "AUTHORIZATION_DENIED",
        permission: "core.dashboard.navigation.manage",
      });
    }
    expect(dashboard.writes()).toBe(0);
  });

  it("refuses every change from an untrusted origin, before authorization runs", async () => {
    const { app, dashboard } = await administrator({
      groups: [{ id: "media", label: "Media", sortOrder: 0 }],
    });

    for (const [method, url, body] of changes) {
      const response = await app.request(url, {
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { "content-type": "application/json", origin: untrustedOrigin },
        method,
      });
      expect(response.status, `${method} ${url}`).toBe(403);
      expect(await response.json()).toEqual({ code: "UNTRUSTED_ORIGIN" });
    }
    expect(dashboard.writes()).toBe(0);
  });

  it("refuses an arrangement body beyond the platform's mutation limit", async () => {
    const { app } = await administrator();

    const response = await mutate(app, "PUT", DASHBOARD_NAVIGATION_LAYOUT_PATH, {
      groups: [],
      ungrouped: Array.from({ length: 4_000 }, (_, index) => `module-${index}`),
    });

    expect(response.status).toBe(413);
  });
});
