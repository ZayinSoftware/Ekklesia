import type {
  ModuleDatabaseExecutor,
  ModuleId,
  ModuleInstallation,
  ModuleRelationshipGrants,
} from "@ekklesia/contracts";
import { ModuleDatabaseError } from "@ekklesia/contracts";
import type { InstallationStore } from "@ekklesia/core/installation";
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
  /** What any module may read about the installation (ADR 0142), shared by every module. */
  readonly installation: ModuleInstallation;
  /** The relationship-grant service bound to this module (ADR 0096 §2). */
  readonly relationshipGrants: (moduleId: ModuleId) => ModuleRelationshipGrants;
}

/**
 * `services.installation` over Core's store (ADR 0142): the church's time zone, read on every call, and
 * nothing else of the installation's. A failed read is reported as a module's own failed query is, so
 * a module handles both alike and learns nothing about Core's tables.
 */
export function createModuleInstallation(
  store: Pick<InstallationStore, "readTimeZone">,
): ModuleInstallation {
  return Object.freeze({
    async timeZone(): Promise<string | null> {
      try {
        return (await store.readTimeZone()).timeZone;
      } catch {
        throw new ModuleDatabaseError("MODULE_DATABASE_QUERY_FAILED");
      }
    },
  });
}

/**
 * The frozen services each eligible module's hooks and handlers receive. Every module can read the
 * church's time zone. A module on the Database ABI gets its own executor and the relationship-grant
 * service bound to **its own** id; a legacy module, which has no ABI transaction for that service to
 * join, gets the facade and no such service.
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
              installation: factories.installation,
              relationshipGrants: factories.relationshipGrants(moduleId),
            })
          : Object.freeze({
              database: factories.legacyDatabase,
              installation: factories.installation,
            }),
      ];
    }),
  );
}
