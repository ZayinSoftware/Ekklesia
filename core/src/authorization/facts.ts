import type { AuthorizationScope, PermissionId } from "@ekklesia/contracts";
import { sql } from "drizzle-orm";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import type {
  AuthorizationAssignmentFact,
  AuthorizationFacts,
  AuthorizationFactsPort,
  AuthorizationFactsQuery,
  AuthorizationGrantFact,
  AuthorizationPermissionRecordFact,
} from "./ports.js";
import { AuthorizationStoreError } from "./store.js";

/**
 * The evaluator's facts (ADR 0076 §5, ADR 0090 §6), read by **one statement**, so every part comes
 * from the same snapshot: the requested permissions' records with every other record of the same
 * owners (implication never leaves an owner, ADR 0076 §2), the Account's grants and role
 * assignments of those permissions that are live or ended since `endedSince`, its status row, and
 * its unrevoked owner row. Read as the runtime role, which holds `SELECT` on every table read.
 */

interface FactsRow {
  readonly records: unknown;
  readonly grants: unknown;
  readonly assignments: unknown;
  readonly deactivated: unknown;
  readonly platform_owner: unknown;
  readonly reviewed_scope_types: unknown;
}

const states = new Set(["active", "dormant", "pending_review"]);
const baselines = new Set(["public", "authenticated", "restricted"]);

function fail(): never {
  throw new AuthorizationStoreError("AUTHORIZATION_FACTS_READ_FAILED");
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : fail();
}

function text(value: unknown): string {
  return typeof value === "string" ? value : fail();
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function instant(value: unknown): Date | null {
  if (value === null) {
    return null;
  }
  const parsed = new Date(text(value));
  return Number.isNaN(parsed.getTime()) ? fail() : parsed;
}

function texts(value: unknown): readonly string[] {
  return Object.freeze([...new Set(list(value).map((entry) => text(entry)))].sort());
}

function record(row: Record<string, unknown>): AuthorizationPermissionRecordFact {
  const state = text(row.state);
  const baseline = text(row.approved_baseline);
  if (!states.has(state) || !baselines.has(baseline)) {
    fail();
  }
  return Object.freeze({
    approvedBaseline: baseline as AuthorizationPermissionRecordFact["approvedBaseline"],
    approvedImplies: texts(row.approved_implies),
    // Fail closed: anything but exactly true is not approved (ADR 0096 §7).
    approvedRelationshipGrantable: row.approved_relationship_grantable === true,
    approvedScopes: texts(row.approved_scopes),
    moduleId: nullableText(row.module_id),
    permissionId: text(row.permission_id) as PermissionId,
    state: state as AuthorizationPermissionRecordFact["state"],
  });
}

function grant(row: Record<string, unknown>): AuthorizationGrantFact {
  const sourceKind = text(row.source_kind);
  if (sourceKind !== "explicit" && sourceKind !== "relationship") {
    fail();
  }
  return Object.freeze({
    expiresAt: instant(row.expires_at),
    id: text(row.id),
    permissionId: text(row.permission_id) as PermissionId,
    revokedAt: instant(row.revoked_at),
    scope: nullableText(row.scope) as AuthorizationScope | null,
    sourceKind,
  });
}

function assignment(row: Record<string, unknown>): AuthorizationAssignmentFact {
  return Object.freeze({
    expiresAt: instant(row.expires_at),
    id: text(row.id),
    permissionIds: texts(row.permission_ids) as readonly PermissionId[],
    revokedAt: instant(row.revoked_at),
    roleArchivedAt: instant(row.role_archived_at),
    roleId: text(row.role_id),
    roleName: text(row.role_name),
    scope: nullableText(row.scope) as AuthorizationScope | null,
  });
}

export function createAuthorizationFactsReader(
  db: AuthorizationDrizzleDatabase,
): AuthorizationFactsPort {
  return Object.freeze({
    readAuthorizationFacts: async (query: AuthorizationFactsQuery): Promise<AuthorizationFacts> => {
      let row: FactsRow | undefined;
      try {
        const result = await db.execute(sql`
          WITH owners AS (
            SELECT DISTINCT r.module_id FROM ekklesia_core_permission_record AS r
             WHERE r.permission_id IN (
               SELECT jsonb_array_elements_text(${JSON.stringify(query.permissions)}::jsonb))
          ), records AS (
            SELECT r.permission_id, r.module_id, r.state, r.approved_baseline, r.approved_scopes,
                   r.approved_implies, r.approved_relationship_grantable
              FROM ekklesia_core_permission_record AS r
             WHERE EXISTS (SELECT 1 FROM owners AS o WHERE o.module_id IS NOT DISTINCT FROM r.module_id)
          )
          SELECT
            (SELECT coalesce(json_agg(json_build_object(
                      'permission_id', r.permission_id, 'module_id', r.module_id, 'state', r.state,
                      'approved_baseline', r.approved_baseline,
                      'approved_scopes', to_json(r.approved_scopes),
                      'approved_implies', to_json(r.approved_implies),
                      'approved_relationship_grantable', r.approved_relationship_grantable)
                    ORDER BY r.permission_id), '[]'::json)
               FROM records AS r) AS records,
            (SELECT coalesce(json_agg(json_build_object(
                      'id', g.id, 'permission_id', g.permission_id, 'scope', g.scope,
                      'source_kind', g.source_kind, 'expires_at', g.expires_at,
                      'revoked_at', g.revoked_at) ORDER BY g.id), '[]'::json)
               FROM ekklesia_core_grant AS g
              WHERE g.user_id = ${query.userId}::text
                AND g.permission_id IN (SELECT permission_id FROM records)
                AND (g.revoked_at IS NULL OR g.revoked_at >= ${query.endedSince})
                AND (g.expires_at IS NULL OR g.expires_at >= ${query.endedSince})) AS grants,
            (SELECT coalesce(json_agg(json_build_object(
                      'id', a.id, 'role_id', a.role_id, 'role_name', ro.name,
                      'role_archived_at', ro.archived_at, 'scope', a.scope,
                      'expires_at', a.expires_at, 'revoked_at', a.revoked_at,
                      'permission_ids', (SELECT coalesce(json_agg(rp.permission_id ORDER BY rp.permission_id), '[]'::json)
                                           FROM ekklesia_core_role_permission AS rp
                                          WHERE rp.role_id = a.role_id
                                            AND rp.permission_id IN (SELECT permission_id FROM records)))
                      ORDER BY a.id), '[]'::json)
               FROM ekklesia_core_role_assignment AS a
               JOIN ekklesia_core_role AS ro ON ro.id = a.role_id
              WHERE a.user_id = ${query.userId}::text
                AND (a.revoked_at IS NULL OR a.revoked_at >= ${query.endedSince})
                AND (a.expires_at IS NULL OR a.expires_at >= ${query.endedSince})
                AND (ro.archived_at IS NULL OR ro.archived_at >= ${query.endedSince})
                AND EXISTS (SELECT 1 FROM ekklesia_core_role_permission AS rp
                             WHERE rp.role_id = a.role_id
                               AND rp.permission_id IN (SELECT permission_id FROM records))) AS assignments,
            EXISTS (SELECT 1 FROM ekklesia_core_account_status AS s
                     WHERE s.user_id = ${query.userId}::text) AS deactivated,
            EXISTS (SELECT 1 FROM ekklesia_core_platform_owner AS p
                     WHERE p.user_id = ${query.userId}::text AND p.revoked_at IS NULL) AS platform_owner,
            (SELECT coalesce(json_agg(DISTINCT t.scope_type ORDER BY t.scope_type), '[]'::json)
               FROM ekklesia_core_permission_record AS r,
                    unnest(r.approved_scopes) AS t(scope_type)
              WHERE r.state = 'active'
                AND r.module_id = split_part(t.scope_type, '.', 1)) AS reviewed_scope_types
        `);
        row = result.rows[0] as FactsRow | undefined;
      } catch {
        fail();
      }
      if (
        row === undefined ||
        typeof row.deactivated !== "boolean" ||
        typeof row.platform_owner !== "boolean"
      ) {
        fail();
      }
      return Object.freeze({
        assignments: Object.freeze(list(row.assignments).map(assignment)),
        deactivated: row.deactivated,
        grants: Object.freeze(list(row.grants).map(grant)),
        platformOwner: row.platform_owner,
        records: Object.freeze(list(row.records).map(record)),
        reviewedScopeTypes: texts(row.reviewed_scope_types),
      });
    },
  });
}
