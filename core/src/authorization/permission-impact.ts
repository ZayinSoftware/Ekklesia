import { type PermissionBaseline, type PermissionId, scopeTypeIdSchema } from "@ekklesia/contracts";
import { sql } from "drizzle-orm";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import {
  holdersOf,
  managementScopeTypes,
  NO_DECLARED_SCOPE_TYPES,
  reviewedScopeTypesOf,
} from "./holders.js";
import {
  type PermissionDeclarationSnapshot,
  type PermissionRecord,
  relationshipGrantableOf,
} from "./permission-records.js";
import type { AuthorizationPermissionRecordFact } from "./ports.js";

/**
 * What a decision about one permission record affects (ADR 0076 §11, ADR 0093): who would hold it
 * once it is active under the declaration the decision leaves approved, judged as the evaluator
 * judges a decision (ADR 0090), in counts only. Never an Account id or a raw scope: an Account is
 * read only to be counted once, and a scope only for its type, which is reported only when it is a
 * valid scope-type id.
 *
 * - **Direct**: a live grant of the permission itself, or a live assignment of a role that lists it.
 * - **Indirect**: a live source of another permission of the same owner whose approved declaration
 *   implies it, transitively, through active records that accept the source's scope type.
 * - **Ineffective**: preserved, but it would not count: the path to it runs through a suspended
 *   permission; a permission on the path does not accept the source's scope type (or the scope has
 *   no type); the assignment's role is archived; or the Account is deactivated. Revoked and expired
 *   sources are ended, and not counted at all.
 * - **Baseline**: a permission whose baseline is not `restricted` is held by every signed-in Account
 *   (`authenticated`) or by everyone (`public`) without any source; the counts are of sources only.
 *
 * Each Account, assignment, and grant is counted once, by its strongest reason: direct, then
 * indirect, then ineffective. Platform owners hold every permission through the bypass (ADR 0090
 * §3) and paired devices are decided apart (§4): neither is counted unless a source names them.
 */

export interface PermissionHolderCounts {
  /** Distinct Accounts. */
  readonly accounts: number;
  readonly assignments: number;
  /** Explicit grants. */
  readonly grants: number;
  readonly relationshipGrants: number;
}

export interface PermissionImpact {
  /** The baseline it would have once active: held without any source unless `restricted`. */
  readonly baseline: PermissionBaseline;
  /** Distinct Accounts that would hold it through a source, directly or indirectly. */
  readonly accounts: number;
  readonly direct: PermissionHolderCounts;
  /** Through a permission that implies it; an Account holding it directly too is counted there. */
  readonly indirect: PermissionHolderCounts;
  /** Preserved, but not counted above. */
  readonly ineffective: {
    /** Live assignments whose role is archived. */
    readonly archivedRoleAssignments: number;
    /** Distinct deactivated Accounts that would otherwise hold it. */
    readonly deactivatedAccounts: number;
    /** Sources at a scope type the permission, or a permission on the path to it, does not accept. */
    readonly scopeTypeNotAccepted: number;
    /** Sources that would yield it only through a dormant or pending-review permission. */
    readonly throughSuspended: number;
    /** Relationship grants of a permission whose declaration, as it would stand, does not let its
     * module create them (ADR 0096 §7): preserved, and giving nothing. */
    readonly relationshipNotApproved: number;
  };
  /** Roles listing it, and roles that do not list it but list a permission that implies it.
   * Archived roles included: unarchiving brings them back. */
  readonly roles: { readonly direct: number; readonly indirect: number };
  /** Live sources naming the permission itself, effective or not: exactly what the host commands
   * and their records count as its references (`permission.reactivate`). */
  readonly references: {
    readonly assignments: number;
    readonly grants: number;
    readonly relationshipGrants: number;
  };
  /** Sources at a scope with no valid scope type (no `:`, or a malformed type): counted, never shown. */
  readonly untypedScopes: number;
}

/** One live source of a permission that may yield the target, as read. */
export interface PermissionImpactSource {
  readonly kind: "grant" | "assignment" | "role";
  readonly id: string;
  /** Null for a role. Read to count each Account once; never returned. */
  readonly userId: string | null;
  /** Null when unscoped; `""` when the scope has no `:`. Never the rest of the scope. */
  readonly scopeType: string | null;
  /** A grant's own kind; null for an assignment or a role. */
  readonly sourceKind: string | null;
  /** The asked permissions the source names: a grant's one, or every one its role lists. */
  readonly permissions: readonly string[];
  readonly archived: boolean;
  readonly deactivated: boolean;
}

/**
 * Live grants and assignments of the asked permissions, and the roles listing them, in one statement
 * so every part comes from one snapshot. The scope is cut to its type in the database: the rest of a
 * scope is never read. The asked permission ids are `$1`, a JSON array.
 */
const sourcesBody = `
  SELECT 'grant' AS kind, g.id::text AS id, g.user_id, ${typeOf("g.scope")} AS scope_type,
         g.source_kind, ARRAY[g.permission_id] AS permissions, false AS archived,
         EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = g.user_id)
           AS deactivated
    FROM ekklesia_core_grant AS g
   WHERE g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
     AND g.permission_id IN (SELECT permission_id FROM asked)
  UNION ALL
  SELECT 'assignment', a.id::text, a.user_id, ${typeOf("a.scope")}, NULL,
         ARRAY(SELECT rp.permission_id FROM ekklesia_core_role_permission AS rp
                WHERE rp.role_id = a.role_id AND rp.permission_id IN (SELECT permission_id FROM asked)
                ORDER BY rp.permission_id),
         ro.archived_at IS NOT NULL,
         EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s WHERE s.user_id = a.user_id)
    FROM ekklesia_core_role_assignment AS a
    JOIN ekklesia_core_role AS ro ON ro.id = a.role_id
   WHERE a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())
     AND EXISTS (SELECT 1 FROM ekklesia_core_role_permission AS rp
                  WHERE rp.role_id = a.role_id AND rp.permission_id IN (SELECT permission_id FROM asked))
  UNION ALL
  SELECT 'role', ro.id::text, NULL, NULL, NULL,
         ARRAY(SELECT rp.permission_id FROM ekklesia_core_role_permission AS rp
                WHERE rp.role_id = ro.id AND rp.permission_id IN (SELECT permission_id FROM asked)
                ORDER BY rp.permission_id),
         ro.archived_at IS NOT NULL, false
    FROM ekklesia_core_role AS ro
   WHERE EXISTS (SELECT 1 FROM ekklesia_core_role_permission AS rp
                  WHERE rp.role_id = ro.id AND rp.permission_id IN (SELECT permission_id FROM asked))`;

/** A scope's type exactly as `scopeType` (./holders.ts) reads it: what precedes its first `:`, or
 * `""` when it has none. */
function typeOf(column: string): string {
  return `CASE WHEN ${column} IS NULL THEN NULL WHEN strpos(${column}, ':') = 0 THEN ''
               ELSE split_part(${column}, ':', 1) END`;
}

/** For a pg client: `client.query(permissionImpactSourcesSql, [JSON.stringify(ids)])`. */
export const permissionImpactSourcesSql = `WITH asked AS (
  SELECT jsonb_array_elements_text($1::jsonb) AS permission_id)${sourcesBody}`;

interface SourceRow {
  readonly kind: string;
  readonly id: string;
  readonly user_id: string | null;
  readonly scope_type: string | null;
  readonly source_kind: string | null;
  readonly permissions: string[] | null;
  readonly archived: boolean;
  readonly deactivated: boolean;
}

export function permissionImpactSources(rows: readonly unknown[]): PermissionImpactSource[] {
  return (rows as SourceRow[]).map((row) =>
    Object.freeze({
      archived: row.archived === true,
      deactivated: row.deactivated === true,
      id: row.id,
      kind: row.kind as PermissionImpactSource["kind"],
      permissions: Object.freeze([...(row.permissions ?? [])]),
      scopeType: row.scope_type,
      sourceKind: row.source_kind,
      userId: row.user_id,
    }),
  );
}

/** The same statement through Drizzle. */
export async function readPermissionImpactSources(
  db: Pick<AuthorizationDrizzleDatabase, "execute">,
  permissions: readonly string[],
): Promise<PermissionImpactSource[]> {
  if (permissions.length === 0) {
    return [];
  }
  const result = await db.execute(sql`WITH asked AS (
    SELECT jsonb_array_elements_text(${JSON.stringify([...permissions])}::jsonb) AS permission_id)
    ${sql.raw(sourcesBody)}`);
  return permissionImpactSources(result.rows);
}

function factOf(
  record: PermissionRecord,
  scopes?: readonly string[],
  relationshipGrantable?: boolean,
): AuthorizationPermissionRecordFact {
  return {
    approvedBaseline: record.approved.baseline,
    approvedImplies: [...record.approved.implies],
    approvedRelationshipGrantable:
      relationshipGrantable ?? relationshipGrantableOf(record.approved),
    approvedScopes: [...(scopes ?? record.approved.scopes)],
    moduleId: record.moduleId,
    permissionId: record.permissionId as PermissionId,
    state: record.state,
  };
}

/**
 * Everything whose live source could yield `target` through any of its owner's records, whatever
 * their state or scope types: the permission ids to read sources of.
 */
export function permissionImpactAsks(
  target: PermissionRecord,
  records: readonly PermissionRecord[],
): readonly string[] {
  const facts = new Map(records.map((row) => [row.permissionId, factOf(row)]));
  return [...holdersOf(factOf(target), facts, undefined, true, true).keys()];
}

export interface PermissionImpactResult {
  readonly impact: PermissionImpact;
  /** The valid scope types its sources use (never a malformed or untyped one). */
  readonly scopeTypes: readonly string[];
}

/**
 * Judges every source for `target` once active under `declaration` (its scope types and baseline;
 * its own `implies` do not decide who holds it), with every other record as approved. Pure.
 */
export function permissionImpact(
  target: PermissionRecord,
  declaration: Pick<PermissionDeclarationSnapshot, "baseline" | "scopes" | "relationshipGrantable">,
  records: readonly PermissionRecord[],
  sources: readonly PermissionImpactSource[],
  /** The scope types the running modules declare (ADR 0095 §3), as the evaluator is given them. */
  declaredScopeTypes: ReadonlySet<string> = NO_DECLARED_SCOPE_TYPES,
  /** The scope types the installed modules declare (ADR 0076 §2), as the evaluator is given them;
   * absent, owners are not checked. */
  installedScopeTypes?: ReadonlySet<string>,
): PermissionImpactResult {
  // The management permissions accept only reviewed types, judged on the records as they stand;
  // every permission, only types an installed module owns.
  const accepted = Object.freeze({
    management: managementScopeTypes(
      declaredScopeTypes,
      reviewedScopeTypesOf(records.map((row) => factOf(row))),
    ),
    ...(installedScopeTypes === undefined ? {} : { installed: installedScopeTypes }),
  });
  const facts = new Map(
    records.map((row) => [
      row.permissionId,
      row.permissionId === target.permissionId
        ? factOf(row, declaration.scopes, declaration.relationshipGrantable === true)
        : factOf(row),
    ]),
  );
  const self =
    facts.get(target.permissionId) ??
    factOf(target, declaration.scopes, declaration.relationshipGrantable === true);
  const cache = new Map<string, ReadonlyMap<string, PermissionId | undefined>>();
  const holders = (type: string | null, everyState: boolean) => {
    const key = `${everyState ? "every" : "active"}\u0000${type ?? "\u0000"}`;
    let found = cache.get(key);
    if (found === undefined) {
      found = holdersOf(self, facts, type ?? undefined, true, everyState, accepted);
      cache.set(key, found);
    }
    return found;
  };
  const any = (permissions: readonly string[], within: ReadonlyMap<string, unknown>) =>
    permissions.some((permission) => within.has(permission));

  const direct = { accounts: new Set<string>(), assignments: 0, grants: 0, relationshipGrants: 0 };
  const indirect = {
    accounts: new Set<string>(),
    assignments: 0,
    grants: 0,
    relationshipGrants: 0,
  };
  const deactivated = new Set<string>();
  const references = { assignments: 0, grants: 0, relationshipGrants: 0 };
  const roles = { direct: 0, indirect: 0 };
  let archivedRoleAssignments = 0;
  let scopeTypeNotAccepted = 0;
  let throughSuspended = 0;
  let relationshipNotApproved = 0;
  let untypedScopes = 0;
  const scopeTypes = new Set<string>();

  for (const source of sources) {
    // Only what could yield this target at all: the statement may be shared by several targets.
    if (!any(source.permissions, holders(null, true))) {
      continue;
    }
    const names = source.permissions.includes(target.permissionId);
    if (source.kind === "role") {
      if (names) roles.direct += 1;
      else if (any(source.permissions, holders(null, false))) roles.indirect += 1;
      continue;
    }
    const explicit = source.kind === "grant" && source.sourceKind === "explicit";
    if (names) {
      if (source.kind === "assignment") references.assignments += 1;
      else if (explicit) references.grants += 1;
      else references.relationshipGrants += 1;
    }
    if (source.scopeType !== null) {
      if (scopeTypeIdSchema.safeParse(source.scopeType).success) {
        scopeTypes.add(source.scopeType);
      } else {
        untypedScopes += 1;
      }
    }
    // The evaluator's precedence (ADR 0090): the path and its scope types, then the source's
    // ending, then the Account's state.
    const effective = holders(source.scopeType, false);
    const yielding = source.permissions.filter((permission) => effective.has(permission));
    if (yielding.length === 0) {
      if (any(source.permissions, holders(source.scopeType, true))) throughSuspended += 1;
      else scopeTypeNotAccepted += 1;
      continue;
    }
    // A relationship grant gives nothing unless its own permission's declaration, as it would
    // stand, lets the module create them: the evaluator's rule (ADR 0096 §7).
    if (
      source.kind === "grant" &&
      !explicit &&
      facts.get(source.permissions[0] ?? "")?.approvedRelationshipGrantable !== true
    ) {
      relationshipNotApproved += 1;
      continue;
    }
    if (source.archived) {
      archivedRoleAssignments += 1;
      continue;
    }
    const account = source.userId ?? "";
    if (source.deactivated) {
      deactivated.add(account);
      continue;
    }
    const counted = yielding.includes(target.permissionId) ? direct : indirect;
    counted.accounts.add(account);
    if (source.kind === "assignment") counted.assignments += 1;
    else if (explicit) counted.grants += 1;
    else counted.relationshipGrants += 1;
  }
  for (const account of direct.accounts) {
    indirect.accounts.delete(account);
  }
  const counts = (from: typeof direct): PermissionHolderCounts =>
    Object.freeze({
      accounts: from.accounts.size,
      assignments: from.assignments,
      grants: from.grants,
      relationshipGrants: from.relationshipGrants,
    });
  return Object.freeze({
    impact: Object.freeze({
      accounts: direct.accounts.size + indirect.accounts.size,
      baseline: declaration.baseline,
      direct: counts(direct),
      indirect: counts(indirect),
      ineffective: Object.freeze({
        archivedRoleAssignments,
        deactivatedAccounts: deactivated.size,
        relationshipNotApproved,
        scopeTypeNotAccepted,
        throughSuspended,
      }),
      references: Object.freeze(references),
      roles: Object.freeze(roles),
      untypedScopes,
    }),
    scopeTypes: Object.freeze([...scopeTypes].sort()),
  });
}
