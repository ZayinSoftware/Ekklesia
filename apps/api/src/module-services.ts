import type {
  ModuleDatabaseExecutor,
  ModuleId,
  ModuleRelationshipGrants,
} from "@ekklesia/contracts";
import type {
  AnyModuleRuntimeServices,
  ModuleDatabase,
  ModuleRuntimeServicesLookup,
} from "@ekklesia/core/modules";

/** What `composeModuleServices` needs of one eligible module: its id and its database ABI. */
export interface ModuleServicesInput {
  readonly manifest: {
    readonly id: string;
    readonly database?: { readonly abi?: number } | undefined;
  };
}

export interface ModuleServicesFactories {
  /** The module's own ABI executor (ADR 0050). */
  readonly moduleExecutor: (moduleId: ModuleId) => ModuleDatabaseExecutor;
  /** The legacy Drizzle facade, shared by every legacy module. */
  readonly legacyDatabase: ModuleDatabase;
  /** The relationship-grant service bound to this module (ADR 0096 §2). */
  readonly relationshipGrants: (moduleId: ModuleId) => ModuleRelationshipGrants;
}

/**
 * The frozen services each eligible module's hooks and handlers receive. A module on the Database
 * ABI gets its own executor and the relationship-grant service bound to **its own** id; a legacy
 * module, which has no ABI transaction for that service to join, gets the facade alone.
 */
export function composeModuleServices(
  modules: readonly ModuleServicesInput[],
  factories: ModuleServicesFactories,
): ModuleRuntimeServicesLookup {
  return new Map<string, AnyModuleRuntimeServices>(
    modules.map((module) => {
      const moduleId = module.manifest.id as ModuleId;
      return [
        moduleId,
        module.manifest.database?.abi === 1
          ? Object.freeze({
              database: factories.moduleExecutor(moduleId),
              relationshipGrants: factories.relationshipGrants(moduleId),
            })
          : Object.freeze({ database: factories.legacyDatabase }),
      ];
    }),
  );
}
