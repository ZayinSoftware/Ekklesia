import {
  createAuthenticatedPrincipal,
  MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS,
  type PermissionBaseline,
  parseEkklesiaUserId,
  parseModuleManifest,
  parsePermissionId,
} from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  CORE_ACCOUNT_SELF_MANAGE,
  CORE_ACCOUNTS_DISPLAY_NAMES_READ,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  CORE_DASHBOARD_NAVIGATION_MANAGE,
  CORE_DEVICES_MANAGE,
  CORE_MODULES_CONFIGURATION_MANAGE,
  CORE_MODULES_LIFECYCLE_MANAGE,
  CORE_MODULES_UI_READ,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationEvaluator,
  PermissionRegistryError,
} from "../src/authorization/index.js";
import type { DiscoveredModule } from "../src/modules/discovery.js";
import {
  composeObservedPermissions,
  composePlatformPermissionClassification,
  composePlatformPermissionRegistry,
  ModulePermissionCompositionError,
} from "../src/modules/permissions.js";
import { predicateAuthorizationFacts } from "./support/authorization-facts.js";

interface PermissionInput {
  readonly id: string;
  readonly baseline: PermissionBaseline;
  readonly description: string;
}

/** A minimal, in-memory `DiscoveredModule` double — no filesystem, no real discovery. The manifest
 * is still built through `parseModuleManifest`, so a fixture that would not actually pass manifest
 * validation cannot silently misrepresent what real discovery would ever produce. Only `manifest`
 * is read by `composePlatformPermissionRegistry`; the rest exist only to satisfy the type. */
function fakeModule(id: string, permissions: readonly PermissionInput[] = []): DiscoveredModule {
  const manifest = parseModuleManifest({
    manifestVersion: 8,
    id,
    name: `${id} module`,
    version: "0.1.0",
    compatibility: { platform: "^0.1.0", moduleSdk: "^0.1.0" },
    permissions,
    entrypoints: {
      // Deliberately a path nothing will ever resolve, proving composition never imports or
      // otherwise touches a module's server entrypoint.
      server: "./dist/does-not-exist/index.js",
    },
  });
  return {
    contributions: [],
    directory: `/modules/${id}`,
    entrypoints: { server: `/modules/${id}/dist/does-not-exist/index.js` },
    manifest,
    manifestPath: `/modules/${id}/ekklesia.module.json`,
    packageName: `@test/${id}`,
  };
}

describe("composePlatformPermissionRegistry", () => {
  it("composes a Core-only registry when no modules are supplied", () => {
    const registry = composePlatformPermissionRegistry([]);

    expect(registry.declarations).toEqual(CORE_PERMISSION_DECLARATIONS);
    expect(registry.has(CORE_AUTHORIZATION_GRANTS_MANAGE)).toBe(true);
  });

  it("composes Core and multiple discovered modules' declarations into one registry", () => {
    const calendar = fakeModule("calendar", [
      { id: "calendar.events.read", baseline: "restricted", description: "Read events." },
    ]);
    const people = fakeModule("people", [
      { id: "people.directory.read", baseline: "authenticated", description: "Read directory." },
    ]);

    const registry = composePlatformPermissionRegistry([calendar, people]);

    expect(registry.has(CORE_AUTHORIZATION_GRANTS_MANAGE)).toBe(true);
    expect(registry.has(CORE_MODULES_UI_READ)).toBe(true);
    expect(registry.has("calendar.events.read")).toBe(true);
    expect(registry.has("people.directory.read")).toBe(true);
    expect(registry.has(CORE_DASHBOARD_NAVIGATION_MANAGE)).toBe(true);
    expect(registry.has(CORE_MODULES_LIFECYCLE_MANAGE)).toBe(true);
    expect(registry.has(CORE_MODULES_CONFIGURATION_MANAGE)).toBe(true);
    expect(registry.has(CORE_ACCOUNT_SELF_MANAGE)).toBe(true);
    // Core's own seven declarations plus one from each module.
    expect(registry.declarations).toHaveLength(13);
  });

  it("preserves deterministic order: Core first, then modules in the supplied order, then declarations in manifest order", () => {
    const calendar = fakeModule("calendar", [
      { id: "calendar.events.read", baseline: "restricted", description: "Read events." },
      { id: "calendar.events.write", baseline: "restricted", description: "Write events." },
    ]);
    const people = fakeModule("people", [
      { id: "people.directory.read", baseline: "authenticated", description: "Read directory." },
    ]);

    const registry = composePlatformPermissionRegistry([calendar, people]);

    expect(registry.declarations.map((declaration) => declaration.id)).toEqual([
      CORE_AUTHORIZATION_GRANTS_MANAGE,
      CORE_AUTHORIZATION_ROLES_MANAGE,
      CORE_AUTHORIZATION_ROLES_ASSIGN,
      CORE_AUTHORIZATION_ACCESS_INSPECT,
      CORE_MODULES_UI_READ,
      CORE_DASHBOARD_NAVIGATION_MANAGE,
      CORE_MODULES_LIFECYCLE_MANAGE,
      CORE_MODULES_CONFIGURATION_MANAGE,
      CORE_DEVICES_MANAGE,
      CORE_ACCOUNT_SELF_MANAGE,
      CORE_ACCOUNTS_DISPLAY_NAMES_READ,
      "calendar.events.read",
      "calendar.events.write",
      "people.directory.read",
    ]);
  });

  it.each([
    "public",
    "authenticated",
    "restricted",
  ] as const)("preserves the exact %s baseline and description of a module declaration", (baseline) => {
    const calendar = fakeModule("calendar", [
      { id: "calendar.events.read", baseline, description: "Read calendar events." },
    ]);

    const registry = composePlatformPermissionRegistry([calendar]);

    expect(registry.get("calendar.events.read")).toEqual({
      id: "calendar.events.read",
      baseline,
      description: "Read calendar events.",
    });
  });

  it("still fails closed for a permission no module or Core ever declared", () => {
    const registry = composePlatformPermissionRegistry([]);

    expect(registry.has("calendar.events.read")).toBe(false);
    expect(registry.get("calendar.events.read")).toBeUndefined();
  });

  it("fails composition on an exact duplicate permission id supplied by two module entries", () => {
    // A permission id must start with its own module's id, so a genuine cross-module collision is
    // only reachable if the supplied list itself contains the same module id twice — real
    // discovery already guarantees module-id uniqueness (`MODULE_ID_DUPLICATE`), but composition
    // re-derives duplicate detection from the flat declaration list regardless, rather than
    // trusting that upstream guarantee alone.
    const first = fakeModule("calendar", [
      { id: "calendar.events.read", baseline: "restricted", description: "Read events." },
    ]);
    const second = fakeModule("calendar", [
      { id: "calendar.events.read", baseline: "public", description: "Also read events." },
    ]);

    expect(() => composePlatformPermissionRegistry([first, second])).toThrow(
      PermissionRegistryError,
    );
  });

  it("rejects a module contributing a permission in the reserved core.* namespace, without leaking a module path", () => {
    // Only a module whose own id is literally "core" can produce a "core."-prefixed permission
    // that still passes the manifest's own module-namespace check — this proves composition
    // catches that case rather than trusting the manifest's self-consistency alone.
    const impostor = fakeModule("core", [
      { id: "core.rogue.permission", baseline: "restricted", description: "Not really Core's." },
    ]);

    let captured: unknown;
    try {
      composePlatformPermissionRegistry([impostor]);
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(ModulePermissionCompositionError);
    expect(captured).toMatchObject({
      code: "MODULE_PERMISSION_RESERVED_NAMESPACE",
      moduleId: "core",
      permissionId: "core.rogue.permission",
    });
    const publicText = String(captured);
    expect(publicText).not.toContain("/modules/core");
    expect(publicText).not.toContain("ekklesia.module.json");
  });

  it("rejects a reserved-namespace collision even when it would not otherwise duplicate an existing id", () => {
    const impostor = fakeModule("core", [
      {
        id: "core.authorization.grants.manage",
        baseline: "restricted",
        description: "Attempting to shadow Core's own permission.",
      },
    ]);

    expect(() => composePlatformPermissionRegistry([impostor])).toThrow(
      ModulePermissionCompositionError,
    );
  });

  it("removes a module's permissions from the resulting registry once that module is absent from the supplied list", () => {
    const calendar = fakeModule("calendar", [
      { id: "calendar.events.read", baseline: "restricted", description: "Read events." },
    ]);

    const withCalendar = composePlatformPermissionRegistry([calendar]);
    expect(withCalendar.has("calendar.events.read")).toBe(true);

    const withoutCalendar = composePlatformPermissionRegistry([]);
    expect(withoutCalendar.has("calendar.events.read")).toBe(false);
  });

  it("performs no I/O: composition is synchronous and never imports a module's entrypoint", () => {
    const calendar = fakeModule("calendar", [
      { id: "calendar.events.read", baseline: "restricted", description: "Read events." },
    ]);

    // A synchronous return (not a Promise) from a fixture whose entrypoint deliberately resolves
    // to nothing on disk is direct evidence no filesystem or module-code operation occurred.
    const result = composePlatformPermissionRegistry([calendar]);
    expect(result).not.toBeInstanceOf(Promise);
    expect(result.has("calendar.events.read")).toBe(true);
  });

  it("does not mutate the supplied module list or Core's own declaration list", () => {
    const calendar = fakeModule("calendar", [
      { id: "calendar.events.read", baseline: "restricted", description: "Read events." },
    ]);
    const modules = Object.freeze([calendar]);
    const coreDeclarationsBefore = [...CORE_PERMISSION_DECLARATIONS];

    composePlatformPermissionRegistry(modules);

    expect(modules).toEqual([calendar]);
    expect(CORE_PERMISSION_DECLARATIONS).toEqual(coreDeclarationsBefore);
  });

  it("returns a registry and declarations that remain immutable, including module-contributed ones", () => {
    const calendar = fakeModule("calendar", [
      { id: "calendar.events.read", baseline: "restricted", description: "Read events." },
    ]);

    const registry = composePlatformPermissionRegistry([calendar]);

    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry.declarations)).toBe(true);
    for (const declaration of registry.declarations) {
      expect(Object.isFrozen(declaration)).toBe(true);
    }
  });
});

/** A `DiscoveredModule` double from any manifest the loaded schema accepts, with an optional
 * resolved display permission, as discovery would produce it. */
function discovered(input: Record<string, unknown>): DiscoveredModule {
  const manifest = parseModuleManifest(input);
  const display = (input.entrypoints as { display?: { permission: string } }).display;
  return {
    contributions: [],
    directory: `/modules/${manifest.id}`,
    entrypoints: {
      server: `/modules/${manifest.id}/dist/server/index.js`,
      ...(display
        ? {
            display: {
              artifactPath: `/modules/${manifest.id}/dist/display/index.js`,
              permission: parsePermissionId(display.permission),
            },
          }
        : {}),
    },
    manifest,
    manifestPath: `/modules/${manifest.id}/ekklesia.module.json`,
    packageName: `@test/${manifest.id}`,
  };
}

/** A module whose metadata, if anything acted on it, would widen access: `implies`, a role template,
 * scopes, and `relationshipGrantable`. Later versions also say where each permission sits. */
function classifiedPeople(manifestVersion: 10 | 11 | 12 = 10): DiscoveredModule {
  const firstPlatform = MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS[manifestVersion];
  const placed = (label: string, access: "read" | "write") =>
    manifestVersion === 10 ? {} : { access, label };
  return discovered({
    ...(manifestVersion === 10 ? {} : { dataReadableBy: [], externalConnections: [] }),
    ...(manifestVersion === 12 ? { content: [] } : {}),
    manifestVersion,
    id: "people",
    name: "People",
    version: "1.0.0",
    compatibility: {
      platform: `>=${firstPlatform} <0.3.0`,
      moduleSdk: `>=${firstPlatform} <0.3.0`,
    },
    scopeTypes: [{ id: "people.team", description: "A team." }],
    permissions: [
      {
        ...placed("Records", "read"),
        id: "people.records.read",
        baseline: "restricted",
        description: "Read records.",
        protection: "internal",
        scopes: ["people.team"],
      },
      {
        ...placed("Records", "write"),
        id: "people.records.edit",
        baseline: "restricted",
        description: "Edit records.",
        protection: "internal",
        scopes: ["people.team"],
        implies: ["people.records.read"],
        relationshipGrantable: true,
      },
      {
        ...placed("Directory", "read"),
        id: "people.directory.view",
        baseline: "authenticated",
        description: "See the directory.",
        protection: "public",
      },
    ],
    roleTemplates: [
      {
        id: "people.editor",
        name: "Editor",
        description: "Edits records.",
        permissions: ["people.records.edit"],
      },
    ],
    account: { displayNames: true },
    audit: { actions: [{ id: "people.export", description: "Exported.", protection: "internal" }] },
    entrypoints: { server: "./dist/server/index.js" },
  });
}

/** The released Signage 0.2.0 shape (manifest 9): six unclassified permissions, one of them its
 * declared display permission. */
function legacySignage(): DiscoveredModule {
  return discovered({
    manifestVersion: 9,
    id: "signage",
    name: "Signage",
    version: "0.2.0",
    compatibility: { platform: "^0.2.6", moduleSdk: "^0.2.6" },
    permissions: [
      { id: "signage.view", baseline: "restricted", description: "View signage." },
      { id: "signage.display.view", baseline: "restricted", description: "Show a display." },
    ],
    entrypoints: {
      server: "./dist/server/index.js",
      display: { artifact: "./dist/display/index.js", permission: "signage.display.view" },
    },
  });
}

describe.each([
  10, 11, 12,
] as const)("manifest version %i permissions in the platform registry (Stage 2 plan task 5)", (manifestVersion) => {
  it("registers a permission with exactly the three registered fields", () => {
    const registry = composePlatformPermissionRegistry([classifiedPeople(manifestVersion)]);

    for (const id of ["people.records.read", "people.records.edit", "people.directory.view"]) {
      const declaration = registry.get(id);
      expect(declaration).toBeDefined();
      expect(Object.keys(declaration ?? {}).sort()).toEqual(["baseline", "description", "id"]);
    }
    // Role templates, scope types, account, and audit declarations register nothing.
    expect(registry.has("people.editor")).toBe(false);
    expect(registry.has("people.export")).toBe(false);
    expect(registry.has("people.team")).toBe(false);
  });

  it("classifies Core as internal, the module's permissions by their level, and older ones as unclassified", () => {
    const classification = composePlatformPermissionClassification([
      legacySignage(),
      classifiedPeople(manifestVersion),
    ]);

    const core = classification.filter((entry) => entry.owner === "core");
    expect(core.map((entry) => entry.id)).toEqual(
      CORE_PERMISSION_DECLARATIONS.map((declaration) => declaration.id),
    );
    expect(new Set(core.map((entry) => JSON.stringify(entry.classification)))).toEqual(
      new Set([JSON.stringify({ kind: "classified", level: "internal" })]),
    );
    expect(
      classification
        .filter((entry) => entry.owner !== "core")
        .map((entry) => [entry.id, entry.classification]),
    ).toEqual([
      ["signage.view", { display: false, kind: "unclassified" }],
      ["signage.display.view", { display: true, kind: "unclassified" }],
      ["people.records.read", { kind: "classified", level: "internal" }],
      ["people.records.edit", { kind: "classified", level: "internal" }],
      ["people.directory.view", { kind: "classified", level: "public" }],
    ]);
    expect(Object.isFrozen(classification)).toBe(true);
  });
});

describe("declarations never grant authority (Stage 2 plan task 5)", () => {
  const holder = parseEkklesiaUserId("11111111-1111-4111-8111-111111111111");
  const stranger = parseEkklesiaUserId("22222222-2222-4222-8222-222222222222");

  /** Drives the real evaluator the way the API does: the baseline comes from the composed registry,
   * and grants are exact (permission, unscoped) pairs. No owner. */
  function evaluate(grants: ReadonlyArray<readonly [string, string]>) {
    const registry = composePlatformPermissionRegistry([legacySignage(), classifiedPeople()]);
    // Every registered permission has an active record whose approved declaration implies nothing:
    // a declaration's `implies` reaches a decision only through its approved record (ADR 0090 §2,
    // `authorization-evaluator.test.ts`), never from the registry.
    const evaluator = createAuthorizationEvaluator({
      facts: predicateAuthorizationFacts({
        declarations: registry.declarations,
        hasGrant: (userId, permission) =>
          grants.some(([holderId, held]) => holderId === userId && held === permission),
      }),
    });
    return async (userId: typeof holder, permission: string) => {
      const declaration = registry.get(permission);
      if (declaration === undefined) return false;
      const decision = await evaluator.authorize({
        baseline: declaration.baseline,
        permission,
        principal: createAuthenticatedPrincipal(userId),
      });
      return decision.allowed;
    };
  }

  it("does not follow implies: holding the implying permission does not yield the implied one", async () => {
    const allowed = evaluate([[holder, "people.records.edit"]]);
    expect(await allowed(holder, "people.records.edit")).toBe(true);
    expect(await allowed(holder, "people.records.read")).toBe(false);
  });

  it("gives nobody a template's permissions, and nobody anything for a relationship-grantable one", async () => {
    const allowed = evaluate([]);
    for (const permission of ["people.records.read", "people.records.edit"]) {
      expect(await allowed(stranger, permission)).toBe(false);
    }
    // The baseline is unchanged by classification: an authenticated permission stays authenticated.
    expect(await allowed(stranger, "people.directory.view")).toBe(true);
  });

  it("keeps an existing grant of an unclassified permission working", async () => {
    const allowed = evaluate([[holder, "signage.view"]]);
    expect(await allowed(holder, "signage.view")).toBe(true);
    expect(await allowed(stranger, "signage.view")).toBe(false);
  });
});

describe("what a start's registry declares, for the permission records (ADR 0087 §2)", () => {
  it("lists every registered permission with its owner, module version, and declaration", () => {
    const observed = composeObservedPermissions([legacySignage(), classifiedPeople()]);
    const registry = composePlatformPermissionRegistry([legacySignage(), classifiedPeople()]);
    expect(observed.map((entry) => entry.permissionId)).toEqual(
      registry.declarations.map((declaration) => declaration.id),
    );
    for (const core of observed.filter((entry) => entry.permissionId.startsWith("core."))) {
      expect(core.moduleId).toBeNull();
      expect(core.declaration).toMatchObject({
        implies: [],
        moduleVersion: null,
        relationshipGrantable: false,
        scopes: [],
      });
    }
    // Manifest 9 declares no scope types and no `implies`.
    expect(observed.find((entry) => entry.permissionId === "signage.view")).toEqual({
      declaration: {
        baseline: "restricted",
        description: "View signage.",
        implies: [],
        moduleVersion: "0.2.0",
        relationshipGrantable: false,
        scopes: [],
      },
      moduleId: "signage",
      permissionId: "signage.view",
    });
    // Manifest 10's are kept, sorted, so a record compares by content, with its declared
    // `relationshipGrantable`.
    expect(observed.find((entry) => entry.permissionId === "people.records.edit")).toEqual({
      declaration: {
        baseline: "restricted",
        description: "Edit records.",
        implies: ["people.records.read"],
        moduleVersion: "1.0.0",
        relationshipGrantable: true,
        scopes: ["people.team"],
      },
      moduleId: "people",
      permissionId: "people.records.edit",
    });
  });

  it.each([11, 12] as const)("records a version %i module as a version 10 one", (version) => {
    expect(composeObservedPermissions([legacySignage(), classifiedPeople(version)])).toEqual(
      composeObservedPermissions([legacySignage(), classifiedPeople(10)]),
    );
  });
});
