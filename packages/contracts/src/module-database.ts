import type { ModuleDatabaseExecutor } from "./module-database-abi.js";
import type { ModuleInstallation } from "./module-installation.js";
import type { ModuleRelationshipGrants } from "./module-relationship-grants.js";

/**
 * The complete set of platform-provided services a trusted module's `start`/`stop` lifecycle hooks
 * and authorized HTTP route handlers receive: `installation` (ADR 0142), and, for a module that declares
 * `database: { abi: 1 }`, `database`, its Module Database ABI v1 executor, and `relationshipGrants`
 * (ADR 0096). A module that declares no database gets neither of those (ADR 0153 §7). Frozen, and
 * never handed to a module's `register` hook (`ModuleRegistrationContext` has no `services` field):
 * registration stays declarative and database-free, exactly as before this contract existed.
 * Deliberately has no storage, jobs, configuration, secrets, or general authorization field — those
 * remain out of scope until a later phase explicitly adds them here, one at a time, the same way
 * these were added. (A request's authorization is on its handler's context, ADR 0094.)
 */
export interface ModuleRuntimeServices<Database = ModuleDatabaseExecutor> {
  readonly database: Database;
  /**
   * What the module may read about the installation: the church's time zone (ADR 0142). Present only
   * from the Core release that adds it: detect it.
   */
  readonly installation?: ModuleInstallation;
  /**
   * Relationship grants written in the module's own ABI transaction (ADR 0096). Present only for a
   * module on the Module Database ABI v1, and only from the Core release that adds it: detect it.
   */
  readonly relationshipGrants?: ModuleRelationshipGrants;
}

export type ModuleDatabaseAbiRuntimeServices = ModuleRuntimeServices<ModuleDatabaseExecutor>;
