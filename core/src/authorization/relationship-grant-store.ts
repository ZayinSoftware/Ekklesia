import type {
  AuthorizationScope,
  EkklesiaUserId,
  GrantId,
  ModuleId,
  PermissionId,
} from "@ekklesia/contracts";
import { parseGrantId } from "@ekklesia/contracts";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  appendSecurityAuditRecordWith,
  recordableScope,
  SECURITY_AUDIT_TEXT_MAX_LENGTH,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import { storeAcceptsScopeType } from "./scope-types.js";
import {
  PERMISSION_RECORD_LOCK_TIMEOUT_MS,
  type SuspensionTransaction,
  suspendedAmongLocked,
} from "./suspension.js";

/**
 * Core's writes of relationship grants (ADR 0076 §4, ADR 0096 §4–§6), on a connection inside a
 * transaction **the caller owns**: in production, a module's Database ABI transaction, through
 * `runCoreWorkInModuleTransaction`, so the grant, its record, and the module's relationship commit
 * together or not at all. Nothing here begins, commits, or rolls back anything; a refusal or failure
 * throws, and the caller's savepoint undoes whatever was done.
 *
 * Never reachable from the generic grants API (ADR 0013): `createGrant` refuses the relationship
 * source kind, and every relationship row here is the module's own, by its namespaced source
 * reference.
 */

/** The longest source reference a module may choose. Stored as `<moduleId>:<sourceRef>`, which then
 * fits the 256 characters a grant's source reference holds (a module id is at most 64). */
export const RELATIONSHIP_GRANT_SOURCE_REF_MAX_LENGTH = 128;

/** Why a relationship grant was not written: an expected rule, never a fault. */
export type RelationshipGrantRefusalReason =
  /** The permission, or one it implies, is dormant or waiting for review (ADR 0076 §11). */
  | "permission-suspended"
  /** Not the module's own permission, not recorded, or its approved declaration does not allow
   * relationship grants (ADR 0096 §7): missing or unapproved is not approval. */
  | "not-relationship-grantable"
  /** A scope of a type the permission's approved declaration does not accept, with no type or no
   * identifier, or longer than a grant's record holds (#253). */
  | "scope-not-accepted"
  /** No such Account (never created, or deleted). */
  | "account-not-found";

/** Thrown inside the caller's savepoint for a refusal, so everything done so far is undone. */
export class RelationshipGrantRefused extends Error {
  readonly reason: RelationshipGrantRefusalReason;

  constructor(reason: RelationshipGrantRefusalReason) {
    super("The relationship grant was refused.");
    this.name = "RelationshipGrantRefused";
    this.reason = reason;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

/** A connection in an open transaction: what the ABI's Core session, and a test's client, are. */
export interface RelationshipGrantSession {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{
    readonly rows: readonly Record<string, unknown>[];
    readonly rowCount: number | null;
  }>;
}

export interface RelationshipGrantWrite {
  readonly account: EkklesiaUserId;
  readonly permission: PermissionId;
  readonly scope?: AuthorizationScope;
  /** The module's own reference, without its namespace. Never recorded, logged, or shown. */
  readonly sourceRef: string;
  readonly audit?: SecurityAuditRequestContext;
}

export interface RelationshipGrantRevoke {
  readonly sourceRef: string;
  /** Only this permission's grants under the reference; absent, every one of them. */
  readonly permission?: PermissionId;
  readonly audit?: SecurityAuditRequestContext;
}

export interface RelationshipGrantWriterOptions {
  /** As the grant store's (ADR 0076 §2): nothing is granted at a type no installed module owns.
   * Absent: owners are not checked. */
  readonly installedScopeTypes?: ReadonlySet<string>;
  /** How long any one wait may last before the write is `unavailable`. Defaults to the record
   * table's bound (`PERMISSION_RECORD_LOCK_TIMEOUT_MS`); set only by tests. */
  readonly lockTimeoutMs?: number;
}

export interface RelationshipGrantWriter {
  /** Writes the grant and its `grant.relationship.create` record, or finds the effective equivalent
   * and writes nothing. Throws `RelationshipGrantRefused` for a refusal. */
  grant(
    session: RelationshipGrantSession,
    moduleId: ModuleId,
    input: RelationshipGrantWrite,
  ): Promise<{ readonly created: boolean; readonly grantId: GrantId }>;
  /** Revokes the module's unrevoked grants under the reference, one `grant.relationship.revoke`
   * record each, whatever their permissions' state or declarations now are. */
  revoke(
    session: RelationshipGrantSession,
    moduleId: ModuleId,
    input: RelationshipGrantRevoke,
  ): Promise<{ readonly revoked: number }>;
}

/** The stored source reference: the module's namespace, then its own reference. The capture
 * function reads the owning module back from it (migration 0023). */
export function relationshipSourceRef(moduleId: ModuleId, sourceRef: string): string {
  return `${moduleId}:${sourceRef}`;
}

const dialect = new PgDialect();

/** The shared helpers' `execute(sql)` over the session, so they run on its connection. */
function executorOf(session: RelationshipGrantSession): SuspensionTransaction {
  return Object.freeze({
    execute: async (query: SQL) => {
      const { sql: text, params } = dialect.sqlToQuery(query);
      return session.query(text, params as unknown[]);
    },
  });
}

/**
 * Every wait bounded together, as the record table's lock already is (`lockPermissionRecords`): the
 * advisory locks, the table lock, and row locks. Restored to the caller's own setting afterwards, so
 * the module's transaction keeps its `lock_timeout`.
 */
async function withBoundedWaits<T>(
  session: RelationshipGrantSession,
  lockTimeoutMs: number,
  body: () => Promise<T>,
): Promise<T> {
  const before = await session.query("SELECT current_setting('lock_timeout') AS value");
  const previous = before.rows[0]?.value;
  if (typeof previous !== "string") {
    throw new Error("lock_timeout could not be read");
  }
  await session.query("SELECT set_config('lock_timeout', $1, true)", [`${lockTimeoutMs}ms`]);
  const value = await body();
  await session.query("SELECT set_config('lock_timeout', $1, true)", [previous]);
  return value;
}

/** Serializes every write under one module's reference: a revocation waits for a grant under it,
 * and sees it. The single-key advisory space, as `lockEquivalence`, under a tag of its own. */
async function lockSource(session: RelationshipGrantSession, storedRef: string): Promise<void> {
  await session.query(
    `SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
       'ekklesia.relationship-source'::text, $1::text)::text, 0))`,
    [storedRef],
  );
}

/** The grant store's equivalence lock (`lockEquivalence`), the same key for the same tuple, so an
 * operator's revocation or expiry change of the same grant serializes with this. */
async function lockEquivalence(
  session: RelationshipGrantSession,
  tuple: {
    readonly userId: string;
    readonly permissionId: string;
    readonly scope: string | null;
    readonly sourceRef: string;
  },
): Promise<void> {
  await session.query(
    `SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
       $1::text, $2::text, $3::text, 'relationship'::text, $4::text)::text, 0))`,
    [tuple.userId, tuple.permissionId, tuple.scope, tuple.sourceRef],
  );
}

export function createRelationshipGrantWriter(
  options: RelationshipGrantWriterOptions = {},
): RelationshipGrantWriter {
  const lockTimeoutMs = options.lockTimeoutMs ?? PERMISSION_RECORD_LOCK_TIMEOUT_MS;
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1) {
    throw new TypeError("A relationship-grant writer needs a positive lock timeout.");
  }
  const writer: RelationshipGrantWriter = {
    grant: async (session, moduleId, input) => {
      if (!input.permission.startsWith(`${moduleId}.`)) {
        throw new RelationshipGrantRefused("not-relationship-grantable");
      }
      // The #253 bound, before anything is sent: a grant's record holds a 200-character scope.
      if (input.scope !== undefined && input.scope.length > SECURITY_AUDIT_TEXT_MAX_LENGTH) {
        throw new RelationshipGrantRefused("scope-not-accepted");
      }
      const storedRef = relationshipSourceRef(moduleId, input.sourceRef);
      const scope = input.scope ?? null;
      const executor = executorOf(session);
      return withBoundedWaits(session, lockTimeoutMs, async () => {
        await lockSource(session, storedRef);
        await lockEquivalence(session, {
          permissionId: input.permission,
          scope,
          sourceRef: storedRef,
          userId: input.account,
        });
        // The record table's lock, held to the end of the module's transaction, as every grant
        // holds it (`suspendedAmong`): the startup comparison and the operator's recovery wait for
        // this commit, or this reads what they committed.
        await session.query(`LOCK TABLE "ekklesia_core_permission_record" IN SHARE MODE`);
        const record = await session.query(
          `SELECT module_id, approved_scopes, approved_relationship_grantable
             FROM ekklesia_core_permission_record WHERE permission_id = $1`,
          [input.permission],
        );
        const row = record.rows[0];
        // Only the module's own, recorded permission, whose approved declaration allows them. No
        // record is no approval (unlike an explicit grant, which a recordless permission admits).
        if (
          row === undefined ||
          row.module_id !== moduleId ||
          row.approved_relationship_grantable !== true
        ) {
          throw new RelationshipGrantRefused("not-relationship-grantable");
        }
        if ((await suspendedAmongLocked(executor, [input.permission])) !== undefined) {
          throw new RelationshipGrantRefused("permission-suspended");
        }
        if (scope !== null) {
          const at = scope.indexOf(":");
          const approved = Array.isArray(row.approved_scopes)
            ? (row.approved_scopes as string[])
            : [];
          if (
            at < 1 ||
            at === scope.length - 1 ||
            !(await storeAcceptsScopeType(
              executor,
              input.permission,
              approved,
              scope.slice(0, at),
              new Set(),
              options.installedScopeTypes,
            ))
          ) {
            throw new RelationshipGrantRefused("scope-not-accepted");
          }
        }
        const account = await session.query(
          "SELECT 1 AS found FROM ekklesia_core_user WHERE id = $1",
          [input.account],
        );
        if (account.rows.length === 0) {
          throw new RelationshipGrantRefused("account-not-found");
        }
        const effective = await session.query(
          `SELECT id FROM ekklesia_core_grant
            WHERE user_id = $1 AND permission_id = $2 AND scope IS NOT DISTINCT FROM $3::text
              AND source_kind = 'relationship' AND source_ref = $4
              AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
            LIMIT 1`,
          [input.account, input.permission, scope, storedRef],
        );
        const existing = effective.rows[0]?.id;
        if (existing !== undefined) {
          return Object.freeze({ created: false, grantId: parseGrantId(existing) });
        }
        const inserted = await session.query(
          `INSERT INTO ekklesia_core_grant
             (user_id, permission_id, scope, source_kind, source_ref,
              created_by_actor_type, created_by_actor_id)
           VALUES ($1, $2, $3, 'relationship', $4, 'module', $5)
           RETURNING id`,
          [input.account, input.permission, scope, storedRef, moduleId],
        );
        const grantId = parseGrantId(inserted.rows[0]?.id);
        // In the same transaction (ADR 0080 §5): the grant and its record commit together, and a
        // record that cannot be written fails the grant. The module is the actor; its reference is
        // never recorded.
        await appendSecurityAuditRecordWith(session, {
          action: "grant.relationship.create",
          actor: { id: moduleId, kind: "module" },
          ...securityAuditContextFields(input.audit),
          permissionId: input.permission,
          scope,
          subjectAccountId: input.account,
          targetId: grantId,
        });
        return Object.freeze({ created: true, grantId });
      });
    },

    revoke: async (session, moduleId, input) => {
      if (input.permission !== undefined && !input.permission.startsWith(`${moduleId}.`)) {
        return Object.freeze({ revoked: 0 });
      }
      const storedRef = relationshipSourceRef(moduleId, input.sourceRef);
      return withBoundedWaits(session, lockTimeoutMs, async () => {
        await lockSource(session, storedRef);
        const filter = input.permission === undefined ? [storedRef] : [storedRef, input.permission];
        const where = `source_kind = 'relationship' AND source_ref = $1 AND revoked_at IS NULL${
          input.permission === undefined ? "" : " AND permission_id = $2"
        }`;
        const candidates = await session.query(
          `SELECT user_id, permission_id, scope FROM ekklesia_core_grant WHERE ${where}`,
          filter,
        );
        // Each tuple's equivalence lock, in one order, so an operator's change of the same grant
        // serializes with this and two revocations cannot deadlock on each other.
        const tuples = [
          ...new Map(
            candidates.rows.map((row) => {
              const tuple = {
                permissionId: String(row.permission_id),
                scope: row.scope === null ? null : String(row.scope),
                sourceRef: storedRef,
                userId: String(row.user_id),
              };
              return [JSON.stringify([tuple.userId, tuple.permissionId, tuple.scope]), tuple];
            }),
          ).entries(),
        ].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
        for (const [, tuple] of tuples) {
          await lockEquivalence(session, tuple);
        }
        const revoked = await session.query(
          `UPDATE ekklesia_core_grant
              SET revoked_at = now(), revoked_by_actor_type = 'module',
                  revoked_by_actor_id = $${filter.length + 1}
            WHERE ${where}
            RETURNING id, user_id, permission_id, scope`,
          [...filter, moduleId],
        );
        for (const row of revoked.rows) {
          await appendSecurityAuditRecordWith(session, {
            action: "grant.relationship.revoke",
            actor: { id: moduleId, kind: "module" },
            ...securityAuditContextFields(input.audit),
            permissionId: String(row.permission_id),
            scope: recordableScope(row.scope === null ? null : String(row.scope)),
            subjectAccountId: String(row.user_id),
            targetId: String(row.id),
          });
        }
        return Object.freeze({ revoked: revoked.rows.length });
      });
    },
  };
  return Object.freeze(writer);
}
