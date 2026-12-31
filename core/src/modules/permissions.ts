import {
  isClassifiedManifest,
  type PermissionBaseline,
  type PermissionId,
  type ProtectionLevel,
} from "@ekklesia/contracts";
import {
  CORE_PERMISSION_DECLARATIONS,
  CORE_PERMISSION_PROTECTION,
  createPermissionRegistry,
  type PermissionDeclaration,
  type PermissionRegistry,
} from "../authorization/index.js";
import { normalizedSet, type ObservedPermission } from "../authorization/permission-records.js";
import type { DiscoveredModule, ReadonlyModuleManifest } from "./discovery.js";

const CORE_PERMISSION_NAMESPACE_PREFIX = "core.";

export type ModulePermissionCompositionErrorCode = "MODULE_PERMISSION_RESERVED_NAMESPACE";

/** Thrown only at composition time, never per-request. Carries the offending module and
 * permission id deliberately — like `PermissionRegistryError`, this is a startup-time
 * configuration error, not a runtime response, and neither value is sensitive. Never carries a
 * module directory, manifest path, caught error, or stack detail. */
export class ModulePermissionCompositionError extends Error {
  readonly code: ModulePermissionCompositionErrorCode;
  readonly moduleId: string;
  readonly permissionId: string;

  constructor(moduleId: string, permissionId: string) {
    super(
      `Module "${moduleId}" cannot declare permission "${permissionId}": the "core." namespace is reserved for Core's own permissions.`,
    );
    this.name = "ModulePermissionCompositionError";
    this.code = "MODULE_PERMISSION_RESERVED_NAMESPACE";
    this.moduleId = moduleId;
    this.permissionId = permissionId;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/**
 * Core's module-integration-layer composition helper: builds the one platform permission
 * registry from Core's own declarations (`CORE_PERMISSION_DECLARATIONS`) plus every already
 * discovered module's manifest-declared permissions. Deliberately lives in `core/src/modules`,
 * not `core/src/authorization` — the dependency runs one way only, this layer depends on
 * authorization's `createPermissionRegistry`, and authorization never imports module discovery
 * or runtime. This is pure, synchronous, in-memory composition over already-discovered,
 * already-validated data: no filesystem, environment, database, network, or module-code
 * execution happens here, and the caller (not this function) is responsible for having already
 * produced a complete, successfully discovered module list (for example via `discoverModules`).
 *
 * Declaration order is deterministic and meaningful for duplicate detection: Core's own
 * declarations first, then each module in the exact order it appears in `modules`, and within a
 * module its declarations in manifest-array order. Duplicate exact permission ids fail via the
 * same `PermissionRegistryError` `createPermissionRegistry` already throws for any duplicate;
 * this function does not reimplement or duplicate that detection.
 *
 * `core.*` is reserved for Core's own permissions. A discovered module contributing any
 * `core.`-prefixed permission id — regardless of that module's own id, and regardless of whether
 * it happens to exactly collide with an existing declaration — fails composition with
 * `ModulePermissionCompositionError` rather than silently registering or silently colliding. This
 * check runs before a declaration is ever added to the list `createPermissionRegistry` sees, so it
 * is also what actually catches a module attempting to collide with a Core-owned id specifically:
 * every Core-owned id is itself `core.`-prefixed, module ids may never contain a dot (so only a
 * module whose own id is literally `"core"` can produce a `core.`-prefixed permission at all), and
 * a genuine module-vs-module collision is structurally unreachable through real discovery — module
 * ids are unique (discovery itself rejects a duplicate) and every permission id is namespaced by
 * its own module's id. `PermissionRegistryError` therefore never fires for a real, validly
 * discovered installed-module set; `createPermissionRegistry`'s duplicate rejection remains here as
 * a defensive, unconditional guarantee regardless, and is exercised directly with deliberately
 * conflicting test data rather than through a scenario real discovery could ever produce.
 */
export function composePlatformPermissionRegistry(
  modules: readonly DiscoveredModule[],
): PermissionRegistry {
  const declarations: PermissionDeclaration[] = [...CORE_PERMISSION_DECLARATIONS];

  for (const module of modules) {
    for (const declaration of module.manifest.permissions) {
      if (declaration.id.startsWith(CORE_PERMISSION_NAMESPACE_PREFIX)) {
        throw new ModulePermissionCompositionError(module.manifest.id, declaration.id);
      }
      // Exactly the three registered fields, whatever the manifest version. A version 10
      // declaration also carries `protection`, `scopes`, `implies`, and `relationshipGrantable`;
      // none of them reaches the registry the evaluator is driven from, so declaring them changes
      // no authorization decision. They are read only by `composePlatformPermissionClassification`.
      declarations.push({
        baseline: declaration.baseline,
        description: declaration.description,
        id: declaration.id,
      });
    }
  }

  return createPermissionRegistry(declarations);
}

/**
 * How one registered permission is classified (ADR 0078 §1):
 *
 * - `classified`: Core's own (always `internal`) or a manifest version 10 module's declared level.
 * - `unclassified`: a manifest version 8 or 9 module's. It has no level, and Core treats it as
 *   `sensitive` wherever it would otherwise widen access. `display` marks the one visible exception,
 *   a declared display permission, which keeps today's pairing behaviour and is listed as an
 *   "unclassified display permission".
 *
 * Purely descriptive: nothing here is consulted by the evaluator, and existing grants of an
 * unclassified permission keep working ("Nothing already granted is withdrawn by being
 * unclassified").
 */
export type PermissionClassification =
  | { readonly kind: "classified"; readonly level: ProtectionLevel }
  | { readonly kind: "unclassified"; readonly display: boolean };

export interface ClassifiedPermission {
  readonly id: PermissionId;
  /** `core`, or the declaring module's id. */
  readonly owner: string;
  readonly classification: PermissionClassification;
}

/**
 * The classification of every permission in the composed platform registry, in the registry's own
 * order: Core's first, then each module's in manifest order. Pure and synchronous over already
 * discovered modules, like `composePlatformPermissionRegistry`, and for diagnostics only.
 */
export function composePlatformPermissionClassification(
  modules: readonly DiscoveredModule[],
): readonly ClassifiedPermission[] {
  const entries: ClassifiedPermission[] = CORE_PERMISSION_DECLARATIONS.map((declaration) => {
    const level = CORE_PERMISSION_PROTECTION.get(declaration.id);
    if (level === undefined) {
      // A Core permission without a level is a defect in Core, never a module's doing.
      throw new TypeError("Every Core permission must be classified.");
    }
    return Object.freeze({
      classification: Object.freeze({ kind: "classified" as const, level }),
      id: declaration.id,
      owner: "core",
    });
  });

  for (const module of modules) {
    const manifest = module.manifest;
    const displayPermission = module.entrypoints.display?.permission;
    for (const declaration of manifest.permissions) {
      const classification: PermissionClassification =
        isClassifiedManifest(manifest) && "protection" in declaration
          ? { kind: "classified", level: declaration.protection }
          : { display: declaration.id === displayPermission, kind: "unclassified" };
      entries.push(
        Object.freeze({
          classification: Object.freeze(classification),
          id: declaration.id,
          owner: manifest.id,
        }),
      );
    }
  }

  return Object.freeze(entries);
}

/** One permission as its module's manifest declares it: the parts a permission record keeps. */
export interface ModulePermission {
  readonly id: string;
  readonly baseline: PermissionBaseline;
  readonly description: string;
  readonly scopes: readonly string[];
  readonly implies: readonly string[];
  readonly relationshipGrantable: boolean;
}

/** A manifest version 8 or 9 permission declares no scope types, no `implies`, and no relationship
 * grants. */
export function modulePermissions(manifest: ReadonlyModuleManifest): readonly ModulePermission[] {
  return manifest.permissions.map((declaration) => {
    const { baseline, description, id } = declaration;
    const classified = isClassifiedManifest(manifest) && "implies" in declaration;
    return {
      id,
      baseline,
      description,
      scopes: normalizedSet(classified ? declaration.scopes : []),
      implies: normalizedSet(classified ? declaration.implies : []),
      relationshipGrantable: classified && declaration.relationshipGrantable === true,
    };
  });
}

/** The same, as the permission records compare them. */
export function observeModulePermissions(module: {
  readonly id: string;
  readonly version: string;
  readonly permissions: readonly ModulePermission[];
}): readonly ObservedPermission[] {
  return module.permissions.map(({ id, ...declaration }) =>
    Object.freeze({
      declaration: Object.freeze({ ...declaration, moduleVersion: module.version }),
      moduleId: module.id,
      permissionId: id,
    }),
  );
}

/**
 * What this start's registry declares, for the permission records (ADR 0076 §11, ADR 0087 §2): every
 * registered permission, Core's first, with its owner, its module's version, and the parts of its
 * declaration a record keeps. Built from the same discovered modules the registry is composed from,
 * disabled and blocked ones included, so enablement never makes a permission go missing.
 *
 * Pure and synchronous over already discovered modules, like `composePlatformPermissionRegistry`.
 */
export function composeObservedPermissions(
  modules: readonly DiscoveredModule[],
): readonly ObservedPermission[] {
  const core = CORE_PERMISSION_DECLARATIONS.map((declaration) =>
    Object.freeze({
      declaration: Object.freeze({
        baseline: declaration.baseline,
        description: declaration.description,
        implies: normalizedSet([]),
        moduleVersion: null,
        // Core's own permissions are never a module's to grant (ADR 0076 §4).
        relationshipGrantable: false,
        scopes: normalizedSet([]),
      }),
      moduleId: null,
      permissionId: declaration.id,
    }),
  );
  return Object.freeze([
    ...core,
    ...modules.flatMap(({ manifest }) =>
      observeModulePermissions({
        id: manifest.id,
        permissions: modulePermissions(manifest),
        version: manifest.version,
      }),
    ),
  ]);
}
