import { readFile } from "node:fs/promises";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  parseEkklesiaUserId,
  parseModuleManifest,
} from "@ekklesia/contracts";
import {
  type AuthorizationStore,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  CORE_DASHBOARD_NAVIGATION_MANAGE,
  CORE_DEVICES_MANAGE,
  CORE_MODULES_CONFIGURATION_MANAGE,
  CORE_MODULES_LIFECYCLE_MANAGE,
  createAuthorizationEvaluator,
  type ManagementReach,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  composePlatformPermissionRegistry,
  createModuleUiPublicationRegistry,
  type DiscoveredModule,
  EMPTY_MODULE_REALTIME_REGISTRY,
  type LegacyModuleRuntimeServices,
  type ModuleDatabase,
  type ModuleFindings,
  type ModuleLifecycleConfiguration,
  type ModuleRequests,
} from "@ekklesia/core/modules";
import type { PlatformUpdate } from "@ekklesia/core/platform-update";
import { describe, expect, it, vi } from "vitest";
import type { AccountDirectoryAuthority } from "../src/account-directory-gate.js";
import { createApiApp } from "../src/app.js";
import {
  DASHBOARD_SETTINGS_PATH,
  type DashboardSettingsAccessView,
  type DashboardSettingsResponse,
} from "../src/dashboard-settings-routes.js";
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
import { emptyModuleConfiguration } from "./support/in-memory-module-configuration.js";
import {
  createInMemoryModuleLifecycleStore,
  moduleLifecycleSnapshotFor,
} from "./support/in-memory-module-lifecycle.js";
import { emptyModuleStorage } from "./support/in-memory-module-storage.js";
import { readyHealth } from "./support/ready-health.js";

/**
 * `GET /api/v1/dashboard/settings` (ADR 0061): which Settings destinations the viewer may see,
 * evaluated by the server through Core's one authorization evaluator. Presentation hints, never
 * authority: every Settings data route keeps its own enforcement.
 */

const UPDATE_STATES = new URL(
  "../../../core/tests/fixtures/platform-update/states.jsonl",
  import.meta.url,
);
const viewerId = parseEkklesiaUserId("44444444-4444-4444-8444-444444444444");
const viewer = createAuthenticatedPrincipal(viewerId);

function discovered(
  id: string,
  options: { readonly name?: string; readonly settings: boolean },
): DiscoveredModule {
  const manifest = parseModuleManifest({
    capabilities: [],
    compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" },
    configuration: options.settings
      ? [
          {
            default: "Hello",
            description: "A greeting.",
            key: "greeting",
            maxLength: 40,
            type: "string",
          },
        ]
      : [],
    entrypoints: { server: "./dist/server/index.js", ui: "./dist/ui/index.js" },
    id,
    manifestVersion: 8,
    name: options.name ?? `${id} module`,
    permissions: [],
    version: "0.1.0",
  });
  return {
    contributions: [],
    directory: `/modules/${id}`,
    entrypoints: {
      server: `/modules/${id}/dist/server/index.js`,
      ui: `/modules/${id}/dist/ui/index.js`,
    },
    manifest,
    manifestPath: `/modules/${id}/ekklesia.module.json`,
    packageName: `@test/${id}`,
  };
}

interface Options {
  readonly principal?: EkklesiaPrincipal;
  readonly owner?: boolean;
  readonly grants?: readonly string[];
  readonly modules?: readonly DiscoveredModule[];
  readonly configuration?: ModuleLifecycleConfiguration;
  readonly ownerLookupFails?: boolean;
  /** A management permission's reach, overriding the evaluator's (ADR 0095 §5). */
  readonly reach?: Readonly<Record<string, ManagementReach>>;
  /** Swaps the directory's authority, as task 21 will (ADR 0097 §2). */
  readonly directoryAuthority?: AccountDirectoryAuthority;
  /** What the server found of modules' releases (ADR 0143). */
  readonly requests?: Pick<ModuleRequests, "findings" | "listens">;
  /** What the server tells of the platform's own update (ADR 0152). */
  readonly platformUpdate?: () => Promise<PlatformUpdate | undefined>;
}

/** No Roles & Access view. */
const NO_ACCESS: DashboardSettingsAccessView = {
  assignRoles: false,
  editRoles: false,
  findAccount: false,
  inspect: false,
  manageGrants: false,
  review: false,
  roles: false,
};

/** A test-only stand-in for task 21's directory permission: registered only here (ADR 0097 §2). */
const STAND_IN_DIRECTORY_PERMISSION = "standin.accounts.directory.read";

function standInModule(): DiscoveredModule {
  const module = discovered("standin", { settings: false });
  return {
    ...module,
    manifest: parseModuleManifest({
      ...module.manifest,
      permissions: [
        {
          baseline: "restricted",
          description: "Stand-in for a delegable directory permission (test only).",
          id: STAND_IN_DIRECTORY_PERMISSION,
        },
      ],
    }),
  };
}

function build(options: Options = {}) {
  const modules = options.modules ?? [
    discovered("signage", { name: "Signage", settings: true }),
    discovered("calendar", { name: "Calendar", settings: true }),
    discovered("retired", { name: "Archive", settings: true }),
    discovered("plain", { name: "Plain", settings: false }),
  ];
  const isPlatformOwner = vi.fn(async () => {
    if (options.ownerLookupFails) {
      throw new Error("database down");
    }
    return options.owner === true;
  });
  const grants = new Set(options.grants ?? []);
  const evaluator = createAuthorizationEvaluator({
    facts: predicateAuthorizationFacts({
      declarations: composePlatformPermissionRegistry(modules).declarations,
      hasGrant: (_userId, permission) => grants.has(String(permission)),
      isPlatformOwner,
    }),
  });
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: vi.fn(),
    resolvePrincipal: vi.fn().mockResolvedValue(options.principal ?? viewer),
  };
  const store = {
    createGrant: vi.fn(),
    changeGrantExpiry: vi.fn(),
    getGrant: vi.fn(),
    grantPlatformOwner: vi.fn(),
    hasActiveGrant: vi.fn(),
    isActivePlatformOwner: isPlatformOwner,
    listGrantsForUser: vi.fn(),
    revokeGrant: vi.fn(),
    revokePlatformOwner: vi.fn(),
  } as unknown as AuthorizationStore;
  const delegation = allowingDelegation(evaluator);
  const reach = options.reach;
  const app = createApiApp({
    ...(options.directoryAuthority === undefined
      ? {}
      : {
          accountDirectory: {
            auditPool: { connect: vi.fn() },
            directory: {
              findBySignInEmail: vi.fn(),
              get: vi.fn(),
              list: vi.fn(),
            },
            directoryAuthority: options.directoryAuthority,
            displayNames: { query: vi.fn() },
          },
        }),
    authorization: {
      delegation:
        reach === undefined
          ? delegation
          : {
              ...delegation,
              reach: async (principal, management) =>
                reach[String(management)] ?? delegation.reach(principal, management),
            },
      inspection: unusedInspection(),
      review: unusedReview(),
      roles: unusedRoleStore(),
      evaluator,
      registry: composePlatformPermissionRegistry(modules),
      store,
    },
    account: createInMemoryAccountStore(),
    dashboard: createInMemoryDashboardStore(),
    dashboardHostAssets: testDashboardHostAssets(),
    health: readyHealth(),
    moduleConfiguration: emptyModuleConfiguration(),
    moduleLifecycle: {
      snapshot: moduleLifecycleSnapshotFor(
        modules,
        options.configuration ?? { modules: [{ enabled: false, moduleId: "retired" }] },
      ),
      store: createInMemoryModuleLifecycleStore(),
    },
    ...(options.requests === undefined
      ? {}
      : {
          moduleInstaller: {
            record: vi.fn(),
            requests: { all: vi.fn(), ask: vi.fn(), told: vi.fn(), ...options.requests },
            results: { follow: vi.fn() },
          },
        }),
    ...(options.platformUpdate === undefined
      ? {}
      : {
          platformUpdate: {
            readInstallationReport: async () => ({ kind: "not-configured" }) as const,
            record: vi.fn(),
            requests: {
              ask: vi.fn(),
              knows: vi.fn(),
              recorded: vi.fn(),
              state: options.platformUpdate,
              told: vi.fn(),
              waiting: vi.fn(),
            },
            results: { asking: vi.fn(), follow: vi.fn() },
          },
        }),
    moduleRealtime: EMPTY_MODULE_REALTIME_REGISTRY,
    moduleRoutes: Object.freeze([]),
    moduleServices: Object.freeze({
      database: Object.freeze({}) as unknown as ModuleDatabase,
    }) as LegacyModuleRuntimeServices,
    moduleStorage: emptyModuleStorage(),
    moduleUi: createModuleUiPublicationRegistry([]),
    runtime,
    trustedOrigins: ["https://dashboard.example.test"],
  });
  return { app, isPlatformOwner };
}

async function settings(options: Options = {}) {
  const { app } = build(options);
  const response = await app.request(DASHBOARD_SETTINGS_PATH);
  const body =
    response.status === 200 ? ((await response.json()) as DashboardSettingsResponse) : undefined;
  return { body, response };
}

describe("GET /api/v1/dashboard/settings", () => {
  it("shows a signed-in person with no administrative permission nothing at all", async () => {
    const { body, response } = await settings();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({
      access: NO_ACCESS,
      modules: [],
      sections: [],
      systemUpdate: false,
      updates: 0,
    });
  });

  it("refuses an anonymous viewer, like the navigation it sits beside", async () => {
    const { response } = await settings({ principal: ANONYMOUS_PRINCIPAL });

    expect(response.status).toBe(403);
  });

  it("shows the platform owner every section, in order, and every module with settings", async () => {
    const { body } = await settings({ owner: true });

    expect(body).toEqual({
      modules: [
        { available: false, id: "retired", name: "Archive" },
        { available: true, id: "calendar", name: "Calendar" },
        { available: true, id: "signage", name: "Signage" },
      ],
      // Every section the owner may see, Accounts and Roles & Access included, in navigation order.
      // Authorization only: the Dashboard shows a section once its page ships (ADR 0097 §15).
      access: {
        assignRoles: true,
        editRoles: true,
        findAccount: true,
        inspect: true,
        manageGrants: true,
        review: true,
        roles: true,
      },
      sections: [
        "branding",
        "email",
        "accounts",
        "access",
        "displays",
        "navigation",
        "discover",
        "system",
      ],
      systemUpdate: false,
      updates: 0,
    });
  });

  it("counts the updates that wait for the owner, and tells nobody else of them", async () => {
    const offer = (id: string, replaces: string | null) => ({
      digest: "d".repeat(64),
      offer: {
        format: 1,
        migrations: [],
        module: {
          access: [],
          id,
          name: id,
          permissions: [],
          platform: "*",
          target: "any",
          version: "9.0.0",
        },
        prerelease: false,
        replaces,
        repository: `https://github.com/example-org/${id}`,
        returns: [],
        sha256: "5".repeat(64),
      },
      state: "ready" as const,
    });
    const version = discovered("signage", { name: "Signage", settings: true }).manifest.version;
    const findings = {
      completeAt: null,
      format: 1,
      lookedAt: "2026-12-27T03:10:00Z",
      modules: [
        offer("signage", version),
        // Found before Calendar was last updated, and one that isn't installed.
        offer("calendar", "0.0.1"),
        offer("announcements", null),
        // One that an update of the platform left behind waited for this.
        offer("rota", null),
      ],
      left: [
        { id: "rota", name: "Rota", version: "0.1.0" },
        { id: "songs", name: "Songs", version: "0.1.0" },
      ],
    } as unknown as ModuleFindings;
    const requests = { findings: async () => findings, listens: async () => true };
    expect((await settings({ owner: true, requests })).body?.updates).toBe(2);
    const silent = { ...requests, listens: async () => false };
    expect((await settings({ owner: true, requests: silent })).body?.updates).toBe(0);
    const grants = [String(CORE_MODULES_LIFECYCLE_MANAGE)];
    expect((await settings({ grants, requests })).body?.updates).toBe(0);
  });

  it("says to the platform owner alone that a newer platform is ready, until it is planned (ADR 0152)", async () => {
    const line = (await readFile(UPDATE_STATES, "utf8"))
      .split("\n")
      .find(
        (each) => each.includes('"state":"ready"') && each.includes('"plan":null,"running":null'),
      );
    const ready = JSON.parse(line ?? "") as PlatformUpdate;
    const at = "2026-12-31T09:00:00Z";
    const plan = { at, digest: "d".repeat(64), id: "a".repeat(32), version: "0.2.16" };
    const says = async (platformUpdate: Options["platformUpdate"], owner = true) => {
      const { body, response } = await settings({
        ...(owner ? { owner } : { grants: [String(CORE_MODULES_LIFECYCLE_MANAGE)] }),
        ...(platformUpdate === undefined ? {} : { platformUpdate }),
      });
      expect(response.status).toBe(200);
      return body?.systemUpdate;
    };
    expect(await says(async () => ready)).toBe(true);
    expect(await says(async () => ready, false)).toBe(false);
    expect(await says(async () => ({ ...ready, plan }))).toBe(false);
    const running = { since: at, step: "trying", version: "0.2.16" } as const;
    expect(await says(async () => ({ ...ready, running }))).toBe(false);
    expect(await says(async () => ({ ...ready, state: "preparing" }))).toBe(false);
    expect(await says(async () => undefined)).toBe(false);
    expect(await says(undefined)).toBe(false);
    // What can't be read is System's to say.
    expect(await says(() => Promise.reject(new Error("unreadable")))).toBe(false);
  });

  it("shows Displays exactly to whoever may manage devices", async () => {
    const { body } = await settings({ grants: [String(CORE_DEVICES_MANAGE)] });

    expect(body).toEqual({
      access: NO_ACCESS,
      modules: [],
      sections: ["displays"],
      systemUpdate: false,
      updates: 0,
    });
  });

  it("shows Navigation exactly to whoever may organize the Dashboard (ADR 0067)", async () => {
    const { body } = await settings({ grants: [String(CORE_DASHBOARD_NAVIGATION_MANAGE)] });

    expect(body).toEqual({
      access: NO_ACCESS,
      modules: [],
      sections: ["navigation"],
      systemUpdate: false,
      updates: 0,
    });
  });

  it("shows Discover — module lifecycle — exactly to whoever may manage which modules run", async () => {
    const { body } = await settings({ grants: [String(CORE_MODULES_LIFECYCLE_MANAGE)] });

    expect(body).toEqual({
      access: NO_ACCESS,
      modules: [],
      sections: ["discover"],
      systemUpdate: false,
      updates: 0,
    });
  });

  it("lists modules' settings exactly to whoever may configure modules, flagging disabled ones", async () => {
    const { body } = await settings({ grants: [String(CORE_MODULES_CONFIGURATION_MANAGE)] });

    // A module that declares no configuration has no settings page; a disabled module is listed so
    // its address can say it is unavailable, but marked so the Dashboard does not navigate to it.
    expect(body).toEqual({
      access: NO_ACCESS,
      modules: [
        { available: false, id: "retired", name: "Archive" },
        { available: true, id: "calendar", name: "Calendar" },
        { available: true, id: "signage", name: "Signage" },
      ],
      sections: [],
      systemUpdate: false,
      updates: 0,
    });
  });

  it("keeps General, Branding, and System to the platform owner until each has a permission of its own", async () => {
    const { body } = await settings({
      grants: [
        String(CORE_DEVICES_MANAGE),
        String(CORE_MODULES_LIFECYCLE_MANAGE),
        String(CORE_MODULES_CONFIGURATION_MANAGE),
      ],
    });

    expect(body?.sections).toEqual(["displays", "discover"]);
  });

  it("shows Email to the platform owner alone, whatever else a person holds (ADR 0107 §1)", async () => {
    // Every mail route is behind the platform-owner gate, so the section is shown to exactly the
    // people those routes admit: never to someone holding every Core management permission.
    const { body: manager } = await settings({
      grants: [
        String(CORE_AUTHORIZATION_ACCESS_INSPECT),
        String(CORE_AUTHORIZATION_GRANTS_MANAGE),
        String(CORE_AUTHORIZATION_ROLES_ASSIGN),
        String(CORE_AUTHORIZATION_ROLES_MANAGE),
        String(CORE_DASHBOARD_NAVIGATION_MANAGE),
        String(CORE_DEVICES_MANAGE),
        String(CORE_MODULES_CONFIGURATION_MANAGE),
        String(CORE_MODULES_LIFECYCLE_MANAGE),
      ],
    });
    expect(manager?.sections).not.toContain("email");

    const { body: owner } = await settings({ owner: true });
    // After Branding, as ADR 0107 §1 orders it; General joined Branding (ADR 0129).
    expect(owner?.sections.slice(0, 2)).toEqual(["branding", "email"]);
    expect(owner?.sections).not.toContain("general");
  });

  describe("Roles & Access and Accounts (ADR 0097 §9): each view by its route's own check", () => {
    it("shows an assigner the roles and Find an Account, and nothing that needs another permission", async () => {
      const { body } = await settings({ grants: [String(CORE_AUTHORIZATION_ROLES_ASSIGN)] });

      expect(body?.sections).toEqual(["access"]);
      expect(body?.access).toEqual({
        ...NO_ACCESS,
        assignRoles: true,
        findAccount: true,
        roles: true,
      });
    });

    it("decides by reach: a scoped assigner is shown the same views as an unscoped one", async () => {
      const { body } = await settings({
        reach: {
          [String(CORE_AUTHORIZATION_ROLES_ASSIGN)]: {
            kind: "scopes",
            scopes: ["example.board:youth" as never],
          },
        },
      });

      expect(body?.sections).toEqual(["access"]);
      expect(body?.access).toEqual({
        ...NO_ACCESS,
        assignRoles: true,
        findAccount: true,
        roles: true,
      });
    });

    it("shows a grant manager the direct-access view and Find an Account", async () => {
      const { body } = await settings({ grants: [String(CORE_AUTHORIZATION_GRANTS_MANAGE)] });

      expect(body?.sections).toEqual(["access"]);
      expect(body?.access).toEqual({ ...NO_ACCESS, findAccount: true, manageGrants: true });
    });

    it("shows an inspector inspection and Find an Account (D8), and no management view", async () => {
      const { body } = await settings({ grants: [String(CORE_AUTHORIZATION_ACCESS_INSPECT)] });

      expect(body?.sections).toEqual(["access"]);
      expect(body?.access).toEqual({ ...NO_ACCESS, findAccount: true, inspect: true });
    });

    it("shows a role editor the roles, editing, and the review, but not Find an Account", async () => {
      const { body } = await settings({ grants: [String(CORE_AUTHORIZATION_ROLES_MANAGE)] });

      expect(body?.sections).toEqual(["access"]);
      expect(body?.access).toEqual({ ...NO_ACCESS, editRoles: true, review: true, roles: true });
    });

    it("shows Accounts only through the directory's gate: never to a manager who is not the owner", async () => {
      const { body } = await settings({
        grants: [
          String(CORE_AUTHORIZATION_ROLES_MANAGE),
          String(CORE_AUTHORIZATION_ROLES_ASSIGN),
          String(CORE_AUTHORIZATION_GRANTS_MANAGE),
          String(CORE_AUTHORIZATION_ACCESS_INSPECT),
        ],
      });

      expect(body?.sections).toEqual(["access"]);
    });

    it("follows the gate when it is swapped for a permission, as task 21 will (a test-only stand-in)", async () => {
      const modules = [standInModule()];
      const holder = await settings({
        directoryAuthority: STAND_IN_DIRECTORY_PERMISSION as never,
        grants: [STAND_IN_DIRECTORY_PERMISSION],
        modules,
      });
      const owner = await settings({
        directoryAuthority: STAND_IN_DIRECTORY_PERMISSION as never,
        modules,
        owner: true,
      });
      const nobody = await settings({
        directoryAuthority: STAND_IN_DIRECTORY_PERMISSION as never,
        modules,
      });

      expect(holder.body?.sections).toEqual(["accounts"]);
      // The owner's bypass holds the stand-in too.
      expect(owner.body?.sections).toContain("accounts");
      expect(nobody.body?.sections).toEqual([]);
    });
  });

  it("is a 503, never an empty answer, when authorization cannot be evaluated", async () => {
    const { response } = await settings({ ownerLookupFails: true });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_EVALUATION_FAILED" });
  });

  it("is a hint, not authority: the data behind a section stays refused without its permission", async () => {
    const { app } = build({ grants: [] });

    for (const path of [
      "/api/v1/module-lifecycle",
      "/api/v1/module-configuration/signage",
      "/api/v1/grants",
    ]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(403);
    }
  });
});
