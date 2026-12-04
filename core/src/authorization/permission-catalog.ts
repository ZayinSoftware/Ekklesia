import type { PermissionBaseline, PermissionId } from "@ekklesia/contracts";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import { AuthorizationEvaluationError } from "./evaluator.js";
import { managementScopeTypes, reviewedScopeTypesOf } from "./holders.js";
import {
  type PermissionRecord,
  type PermissionRecordState,
  readPermissionRecords,
} from "./permission-records.js";
import {
  acceptsScopeType,
  isAdministrativePermission,
  type PermissionRegistry,
  type ScopeTypeAcceptance,
} from "./permissions.js";
import type { AuthorizationPermissionRecordFact } from "./ports.js";

/**
 * The permission catalog (ADR 0097 §7): authorization metadata for choosing permissions, read from the
 * permission records and the running registry. Informational only: nothing in it is authority to
 * grant anything, and every change is still decided by ADR 0091's rules.
 *
 * Two scope-type facts are kept apart:
 * - `approved.scopeTypes`: what the approved declaration records;
 * - `acceptedScopeTypes`: what Core accepts for the permission **now**, by its one existing rule,
 *   `acceptsScopeType`, over the same `ScopeTypeAcceptance` the evaluator and the stores receive
 *   (`managementScopeTypes` of the running modules' declared types and the reviewed types, and the
 *   installed modules' types). For `roles.assign` and `grants.manage` that includes the running,
 *   reviewed types never written into their declarations (ADR 0095 §3).
 *
 * Never a pending declaration as approved, a holder, an Account, a count, or a scope.
 */

export interface PermissionCatalogEntry {
  readonly id: string;
  /** The approved declaration, exactly as recorded. */
  readonly approved: {
    readonly description: string;
    readonly baseline: PermissionBaseline;
    readonly scopeTypes: readonly string[];
    readonly implies: readonly string[];
  };
  /** The scope types Core accepts for it now (sorted). Can differ from `approved.scopeTypes`. */
  readonly acceptedScopeTypes: readonly string[];
  /** Its module, with the running registry's name (`null` while that module is not running), or
   * `null` for Core. */
  readonly module: { readonly id: string; readonly name: string | null } | null;
  readonly state: PermissionRecordState;
  /** Whether the running registry declares it. */
  readonly registered: boolean;
  /** Pending review, or active with an expansion waiting to be accepted. */
  readonly awaitingReview: boolean;
  /** Under the current model, every `core.authorization.*` permission. */
  readonly administrative: boolean;
}

export interface PermissionCatalog {
  /** Every recorded permission, in permission-id order. Throws the sanitized
   * `AuthorizationEvaluationError` when the records cannot be read. */
  list(): Promise<readonly PermissionCatalogEntry[]>;
}

export interface CreatePermissionCatalogOptions {
  readonly db: Pick<AuthorizationDrizzleDatabase, "select">;
  readonly registry: PermissionRegistry;
  /** The scope types the running modules declare: the same set the evaluator receives. */
  readonly declaredScopeTypes: ReadonlySet<string>;
  /** The scope types the installed modules declare, enabled or not: the same set the evaluator
   * receives. Absent: owners are not checked, as for an evaluator given none. */
  readonly installedScopeTypes?: ReadonlySet<string>;
  /** Each running module's name, by id. */
  readonly runningModuleNames: ReadonlyMap<string, string>;
}

function factOf(record: PermissionRecord): AuthorizationPermissionRecordFact {
  return {
    approvedBaseline: record.approved.baseline,
    approvedImplies: record.approved.implies,
    approvedScopes: record.approved.scopes,
    moduleId: record.moduleId,
    permissionId: record.permissionId as PermissionId,
    state: record.state,
  };
}

/** The scope acceptance one catalog answer uses: built exactly as the evaluator builds its own. */
export function catalogScopeTypeAcceptance(
  records: readonly PermissionRecord[],
  declaredScopeTypes: ReadonlySet<string>,
  installedScopeTypes?: ReadonlySet<string>,
): ScopeTypeAcceptance {
  return Object.freeze({
    management: managementScopeTypes(declaredScopeTypes, reviewedScopeTypesOf(records.map(factOf))),
    ...(installedScopeTypes === undefined ? {} : { installed: installedScopeTypes }),
  });
}

/** The scope types Core accepts for one permission now: every candidate (its approved types, and the
 * management types) that the shared `acceptsScopeType` accepts. Pure. */
export function acceptedScopeTypesOf(
  permissionId: string,
  approvedScopes: readonly string[],
  acceptance: ScopeTypeAcceptance,
): readonly string[] {
  const candidates = new Set<string>([...approvedScopes, ...acceptance.management]);
  return Object.freeze(
    [...candidates]
      .filter((type) => acceptsScopeType(permissionId, approvedScopes, type, acceptance))
      .sort(),
  );
}

export function createPermissionCatalog(
  options: CreatePermissionCatalogOptions,
): PermissionCatalog {
  return Object.freeze({
    async list(): Promise<readonly PermissionCatalogEntry[]> {
      let records: readonly PermissionRecord[];
      try {
        records = await readPermissionRecords(options.db);
      } catch {
        throw new AuthorizationEvaluationError();
      }
      const acceptance = catalogScopeTypeAcceptance(
        records,
        options.declaredScopeTypes,
        options.installedScopeTypes,
      );
      return Object.freeze(
        records.map((record) =>
          Object.freeze({
            acceptedScopeTypes: acceptedScopeTypesOf(
              record.permissionId,
              record.approved.scopes,
              acceptance,
            ),
            administrative: isAdministrativePermission(record.permissionId),
            approved: Object.freeze({
              baseline: record.approved.baseline,
              description: record.approved.description,
              implies: Object.freeze([...record.approved.implies]),
              scopeTypes: Object.freeze([...record.approved.scopes]),
            }),
            awaitingReview: record.state === "pending_review" || record.pending !== null,
            id: record.permissionId,
            module:
              record.moduleId === null
                ? null
                : Object.freeze({
                    id: record.moduleId,
                    name: options.runningModuleNames.get(record.moduleId) ?? null,
                  }),
            registered: options.registry.get(record.permissionId as PermissionId) !== undefined,
            state: record.state,
          }),
        ),
      );
    },
  });
}
