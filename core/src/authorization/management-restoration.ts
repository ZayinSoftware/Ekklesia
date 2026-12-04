import type { PermissionId } from "@ekklesia/contracts";
import { sql } from "drizzle-orm";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import { managementScopeTypes, reviewedScopeTypesOf } from "./holders.js";
import type { PermissionRecord } from "./permission-records.js";
import {
  CORE_ANY_SCOPE_TYPE_PERMISSIONS,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
} from "./permissions.js";
import type { AuthorizationPermissionRecordFact } from "./ports.js";

/**
 * The Core management authority a decision restores (ADR 0095 §3, review of #254): approving a
 * module's scope type (reactivating, starting fresh, or accepting an expansion of one of its
 * permissions) makes the type acceptable to `roles.assign` and `grants.manage`, and every preserved
 * source of them at it counts again. That is separate from the reviewed permission's own holders, and
 * shown apart: in the review's facts, in the host command's preview, and in one audit record per
 * operation.
 *
 * Counted, never shown: no Account, no scope, and no scope type leaves this module.
 */

export interface ManagementSourceCounts {
  /** Explicit grants of the permission at a restored type. */
  readonly grants: number;
  /** Live assignments of roles listing it, at a restored type. */
  readonly assignments: number;
}

export interface ManagementRestoration {
  /** Scope types the decision newly makes acceptable to the management permissions. */
  readonly scopeTypes: number;
  readonly rolesAssign: ManagementSourceCounts;
  readonly grantsManage: ManagementSourceCounts;
  /** Distinct Accounts that regain delegable management (a role assignment or an explicit grant). */
  readonly accounts: number;
  /** Relationship grants, which hold management but never delegate it (ADR 0091 §4); `accounts`
   * are those that regain it only so. */
  readonly relationshipOnly: { readonly grants: number; readonly accounts: number };
  /** Preserved, but not restored: assignments of archived roles, and deactivated Accounts. */
  readonly ineffective: {
    readonly archivedRoleAssignments: number;
    readonly deactivatedAccounts: number;
  };
}

export const NO_MANAGEMENT_RESTORATION: ManagementRestoration = Object.freeze({
  accounts: 0,
  grantsManage: Object.freeze({ assignments: 0, grants: 0 }),
  ineffective: Object.freeze({ archivedRoleAssignments: 0, deactivatedAccounts: 0 }),
  relationshipOnly: Object.freeze({ accounts: 0, grants: 0 }),
  rolesAssign: Object.freeze({ assignments: 0, grants: 0 }),
  scopeTypes: 0,
});

function factOf(record: PermissionRecord): AuthorizationPermissionRecordFact {
  return {
    approvedBaseline: record.approved.baseline,
    approvedImplies: [...record.approved.implies] as PermissionId[],
    approvedScopes: [...record.approved.scopes],
    moduleId: record.moduleId,
    permissionId: record.permissionId as PermissionId,
    state: record.state,
  };
}

/**
 * The scope types `after` makes acceptable to the management permissions that `before` does not:
 * declared by an installed module (`installed`, enabled or not: a disabled one's management takes
 * effect once it is enabled, with no further review) and reviewed. Sorted. Pure.
 */
export function restoredManagementScopeTypes(
  before: readonly PermissionRecord[],
  after: readonly PermissionRecord[],
  installed: ReadonlySet<string>,
): readonly string[] {
  const was = managementScopeTypes(installed, reviewedScopeTypesOf(before.map(factOf)));
  const now = managementScopeTypes(installed, reviewedScopeTypesOf(after.map(factOf)));
  return Object.freeze([...now].filter((type) => !was.has(type)).sort());
}

/** `records`, each replaced by its planned record where `planned` has one. */
export function withPlannedRecords(
  records: readonly PermissionRecord[],
  planned: readonly PermissionRecord[],
): readonly PermissionRecord[] {
  const byId = new Map(planned.map((record) => [record.permissionId, record]));
  return records.map((record) => byId.get(record.permissionId) ?? record);
}

/**
 * The live management sources at the given scope types: explicit and relationship grants, and live
 * assignments of roles listing a management permission, each with what decides whether it counts.
 * Ended ones (revoked or expired) are left out, as ADR 0093's counts leave them. The scope is cut to
 * its type in the database: the rest is never read. `$1` is the types, a JSON array.
 */
const sourcesBody = `,
       management AS (
         SELECT unnest(ARRAY['${CORE_AUTHORIZATION_ROLES_ASSIGN}', '${CORE_AUTHORIZATION_GRANTS_MANAGE}'])
           AS permission_id
       )
  SELECT 'grant' AS kind, g.user_id, split_part(g.scope, ':', 1) AS scope_type, g.source_kind,
         ARRAY[g.permission_id] AS permissions,
         false AS archived,
         EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = g.user_id)
           AS deactivated
    FROM ekklesia_core_grant AS g
   WHERE g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
     AND g.permission_id IN (SELECT permission_id FROM management)
     -- A relationship grant counts only while its permission's approved declaration allows it
     -- (ADR 0096 §7); Core's management permissions never do, so it restores nothing.
     AND (g.source_kind = 'explicit' OR EXISTS (
           SELECT 1 FROM ekklesia_core_permission_record AS pr
            WHERE pr.permission_id = g.permission_id AND pr.approved_relationship_grantable))
     AND strpos(g.scope, ':') > 0
     AND split_part(g.scope, ':', 1) IN (SELECT scope_type FROM types)
  UNION ALL
  SELECT 'assignment', a.user_id, split_part(a.scope, ':', 1), NULL,
         ARRAY(SELECT rp.permission_id FROM ekklesia_core_role_permission AS rp
                WHERE rp.role_id = a.role_id
                  AND rp.permission_id IN (SELECT permission_id FROM management)
                ORDER BY rp.permission_id),
         ro.archived_at IS NOT NULL,
         EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = a.user_id)
    FROM ekklesia_core_role_assignment AS a
    JOIN ekklesia_core_role AS ro ON ro.id = a.role_id
   WHERE a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())
     AND strpos(a.scope, ':') > 0
     AND split_part(a.scope, ':', 1) IN (SELECT scope_type FROM types)
     AND EXISTS (SELECT 1 FROM ekklesia_core_role_permission AS rp
                  WHERE rp.role_id = a.role_id
                    AND rp.permission_id IN (SELECT permission_id FROM management))`;

export const managementSourcesSql = `
  WITH types AS (SELECT jsonb_array_elements_text($1::jsonb) AS scope_type)${sourcesBody}`;

/** One row of `managementSourcesSql`. */
export interface ManagementSourceRow {
  readonly kind: string;
  readonly user_id: string;
  readonly scope_type: string;
  readonly source_kind: string | null;
  readonly permissions: readonly string[] | null;
  readonly archived: boolean;
  readonly deactivated: boolean;
}

/**
 * The counts, from the sources at the restored types, deduplicated across types, permissions, and
 * the permissions one operation changes. Pure.
 */
export function managementRestorationOf(
  scopeTypes: readonly string[],
  rows: readonly ManagementSourceRow[],
): ManagementRestoration {
  if (scopeTypes.length === 0) return NO_MANAGEMENT_RESTORATION;
  const delegable = new Set<string>();
  const related = new Set<string>();
  const deactivated = new Set<string>();
  const counts = {
    [CORE_AUTHORIZATION_GRANTS_MANAGE as string]: { assignments: 0, grants: 0 },
    [CORE_AUTHORIZATION_ROLES_ASSIGN as string]: { assignments: 0, grants: 0 },
  };
  let archived = 0;
  let relationshipGrants = 0;
  const restored = new Set(scopeTypes);
  for (const row of rows) {
    // Rows read for several decisions at once: only those at this decision's types.
    if (!restored.has(row.scope_type)) continue;
    if (row.deactivated) {
      deactivated.add(row.user_id);
      continue;
    }
    if (row.kind === "assignment" && row.archived) {
      archived += 1;
      continue;
    }
    if (row.kind === "grant" && row.source_kind !== "explicit") {
      relationshipGrants += 1;
      related.add(row.user_id);
      continue;
    }
    delegable.add(row.user_id);
    for (const permission of row.permissions ?? []) {
      const entry = CORE_ANY_SCOPE_TYPE_PERMISSIONS.has(permission)
        ? counts[permission]
        : undefined;
      if (entry === undefined) continue;
      if (row.kind === "grant") entry.grants += 1;
      else entry.assignments += 1;
    }
  }
  const freeze = (entry: { assignments: number; grants: number }) =>
    Object.freeze({ assignments: entry.assignments, grants: entry.grants });
  return Object.freeze({
    accounts: delegable.size,
    grantsManage: freeze(counts[CORE_AUTHORIZATION_GRANTS_MANAGE as string] as never),
    ineffective: Object.freeze({
      archivedRoleAssignments: archived,
      deactivatedAccounts: deactivated.size,
    }),
    relationshipOnly: Object.freeze({
      accounts: [...related].filter((user) => !delegable.has(user)).length,
      grants: relationshipGrants,
    }),
    rolesAssign: freeze(counts[CORE_AUTHORIZATION_ROLES_ASSIGN as string] as never),
    scopeTypes: scopeTypes.length,
  });
}

/** The management sources at these scope types, through the API's Drizzle view (the review's
 * path), in one statement. */
export async function readManagementSources(
  db: Pick<AuthorizationDrizzleDatabase, "execute">,
  scopeTypes: readonly string[],
): Promise<readonly ManagementSourceRow[]> {
  if (scopeTypes.length === 0) return [];
  const result = await db.execute(sql`
    WITH types AS (SELECT jsonb_array_elements_text(${JSON.stringify([...scopeTypes])}::jsonb) AS scope_type)
    ${sql.raw(sourcesBody)}`);
  return result.rows as unknown as ManagementSourceRow[];
}

/** The audit record's metadata (`permission.management.restored`): counts only. */
export function managementRestorationMetadata(restoration: ManagementRestoration) {
  return {
    accounts: restoration.accounts,
    archivedRoleAssignments: restoration.ineffective.archivedRoleAssignments,
    deactivatedAccounts: restoration.ineffective.deactivatedAccounts,
    grantsManageAssignments: restoration.grantsManage.assignments,
    grantsManageGrants: restoration.grantsManage.grants,
    relationshipAccounts: restoration.relationshipOnly.accounts,
    relationshipGrants: restoration.relationshipOnly.grants,
    rolesAssignAssignments: restoration.rolesAssign.assignments,
    rolesAssignGrants: restoration.rolesAssign.grants,
    scopeTypes: restoration.scopeTypes,
  };
}
