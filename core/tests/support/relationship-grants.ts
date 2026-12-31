import type { EkklesiaUserId, GrantId, ModuleId, PermissionId } from "@ekklesia/contracts";
import { parseGrantId } from "@ekklesia/contracts";
import { appendSecurityAuditRecordWith } from "../../src/audit/index.js";
import {
  createRelationshipGrantWriter,
  type RelationshipGrantSession,
  type RelationshipGrantWrite,
  relationshipSourceRef,
} from "../../src/authorization/index.js";

/**
 * Relationship grants for tests that are about something else: what the evaluator, the facts, the
 * impact, recovery, and restoration make of one (ADR 0096). The module path itself, in a module's
 * ABI transaction, is `relationship-grants.integration.ts`'s.
 */

/** A connection on which this helper may run `BEGIN` and `COMMIT`. */
export interface RelationshipGrantFixtureClient extends RelationshipGrantSession {}

/**
 * Through Core's writer, as the module path writes one, in a transaction of its own: refused unless
 * the permission's approved declaration allows it, so a test approves it first (accepting the
 * expansion that declares it). `client` is the owner role's: only it may name the module itself (ADR
 * 0153 §4). Returns the grant, or throws the writer's refusal.
 */
export async function writeRelationshipGrant(
  client: RelationshipGrantFixtureClient,
  moduleId: string,
  input: RelationshipGrantWrite,
): Promise<{ readonly created: boolean; readonly grantId: GrantId }> {
  const writer = createRelationshipGrantWriter({ access: "shared" });
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  try {
    const result = await writer.grant(client, moduleId as ModuleId, input);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * Around the writer, whatever the permission's record says: the row as the module path stores it
 * (its module the actor, its reference in the module's namespace) and that module's
 * `grant.relationship.create` record, so the capture accepts it. As an earlier release, or a
 * permission whose declaration later changed, leaves one: for tests of what is made of a grant the
 * writer would refuse now.
 */
export async function seedRelationshipGrant(
  client: RelationshipGrantFixtureClient,
  input: {
    readonly moduleId: string;
    readonly account: EkklesiaUserId | string;
    readonly permission: PermissionId | string;
    readonly scope?: string;
    readonly sourceRef: string;
  },
): Promise<GrantId> {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  try {
    const inserted = await client.query(
      `INSERT INTO ekklesia_core_grant
         (user_id, permission_id, scope, source_kind, source_ref,
          created_by_actor_type, created_by_actor_id)
       VALUES ($1, $2, $3, 'relationship', $4, 'module', $5)
       RETURNING id`,
      [
        input.account,
        input.permission,
        input.scope ?? null,
        relationshipSourceRef(input.moduleId as ModuleId, input.sourceRef),
        input.moduleId,
      ],
    );
    const grantId = parseGrantId(inserted.rows[0]?.id);
    await appendSecurityAuditRecordWith(client, {
      action: "grant.relationship.create",
      actor: { id: input.moduleId, kind: "module" },
      permissionId: input.permission,
      scope: input.scope ?? null,
      subjectAccountId: input.account,
      targetId: grantId,
    });
    await client.query("COMMIT");
    return grantId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
