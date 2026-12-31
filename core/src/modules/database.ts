import type { ModuleDatabaseAbiRuntimeServices, ModuleInstallation } from "@ekklesia/contracts";

/** The services of a module that declares no database: it has no tables, and gets nothing to reach any
 * with (ADR 0153 §7). It can still read the church's time zone (ADR 0142). */
export interface ModuleServicesWithoutDatabase {
  readonly database?: never;
  readonly installation?: ModuleInstallation;
  readonly relationshipGrants?: never;
}

/** The services Core hands any started module. */
export type AnyModuleRuntimeServices =
  | ModuleDatabaseAbiRuntimeServices
  | ModuleServicesWithoutDatabase;
