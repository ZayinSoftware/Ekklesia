import { sql } from "drizzle-orm";
import { scopeTypeOwner } from "./holders.js";
import { CORE_ANY_SCOPE_TYPE_PERMISSIONS } from "./permissions.js";
import type { SuspensionTransaction } from "./suspension.js";

/**
 * The stores' form of ADR 0095 §3, read in the caller's transaction, which already holds the
 * permission record table's lock (`suspendedAmong`, `lockPermissionRecords`): so the startup
 * comparison and the operator's recovery cannot change a record between this check and the commit.
 */

type Executor = SuspensionTransaction;

/** Whether an `active` record of the type's owning module approves it: the type has been reviewed. */
async function reviewed(tx: Executor, scopeType: string): Promise<boolean> {
  const owner = scopeTypeOwner(scopeType);
  if (owner === "") return false;
  const result = await tx.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM ekklesia_core_permission_record
       WHERE state = 'active' AND module_id = ${owner} AND ${scopeType} = ANY (approved_scopes)
    ) AS reviewed`);
  return (result.rows[0] as { readonly reviewed?: unknown } | undefined)?.reviewed === true;
}

/**
 * Whether a store may hold `permission` at `scopeType`: its approved declaration names the type and
 * an installed module owns it, or it is one of the two management permissions and the type is
 * declared by a running module **and** reviewed. Accepting a type gives nobody anything.
 */
export async function storeAcceptsScopeType(
  tx: Executor,
  permission: string,
  approvedScopes: readonly string[],
  scopeType: string,
  declaredScopeTypes: ReadonlySet<string>,
  /** The scope types the installed modules declare (ADR 0076 §2): a type none declares has no owner,
   * and nothing is given at it. Absent: owners are not checked. */
  installedScopeTypes?: ReadonlySet<string>,
): Promise<boolean> {
  const owned = installedScopeTypes === undefined || installedScopeTypes.has(scopeType);
  if (owned && approvedScopes.includes(scopeType)) return true;
  if (!CORE_ANY_SCOPE_TYPE_PERMISSIONS.has(permission) || !declaredScopeTypes.has(scopeType)) {
    return false;
  }
  return reviewed(tx, scopeType);
}
