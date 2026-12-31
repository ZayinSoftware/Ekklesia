import type {
  AuthorizationScope,
  EkklesiaUserId,
  GrantId,
  ModuleId,
  PermissionId,
} from "@ekklesia/contracts";
import { parseGrantId } from "@ekklesia/contracts";
import type { ModuleAccessKind } from "../database/module-roles.js";
import { PERMISSION_RECORD_LOCK_TIMEOUT_MS } from "./suspension.js";

/**
 * Core's writes of relationship grants (ADR 0076 §4, ADR 0096 §4–§6), on a connection inside a
 * transaction **the caller owns**: in production, a module's Database ABI transaction, through
 * `runCoreWorkInModuleTransaction`, so the grant, its record, and the module's relationship commit
 * together or not at all. Nothing here begins, commits, or rolls back anything; a refusal or failure
 * throws, and the caller's savepoint undoes whatever was done, the locks it took included.
 *
 * **Each write is one database function** (ADR 0153 §4; migration 0030): every lock, check, write, and
 * record is in it, so the connection needs no right to Core's tables. A module's own login says which
 * module it is; where modules share one database role, the function is told.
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
  /** A scope of a type the permission's approved declaration does not accept or no installed module
   * owns, with no type or no identifier, or longer than a grant's record holds (#253). */
  | "scope-not-accepted"
  /** No such Account (never created, or deleted). */
  | "account-not-found";

const REFUSALS: ReadonlySet<string> = new Set<RelationshipGrantRefusalReason>([
  "permission-suspended",
  "not-relationship-grantable",
  "scope-not-accepted",
  "account-not-found",
]);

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
}

export interface RelationshipGrantRevoke {
  readonly sourceRef: string;
  /** Only this permission's grants under the reference; absent, every one of them. */
  readonly permission?: PermissionId;
}

export interface RelationshipGrantWriterOptions {
  /** How modules reach the database (`moduleDatabaseAccess`). */
  readonly access: ModuleAccessKind;
  /** How long any one wait may last before the write is `unavailable`. Defaults to the record
   * table's bound (`PERMISSION_RECORD_LOCK_TIMEOUT_MS`), which is also the longest the database
   * accepts; set only by tests. */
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

export function createRelationshipGrantWriter(
  options: RelationshipGrantWriterOptions,
): RelationshipGrantWriter {
  const lockTimeoutMs = options.lockTimeoutMs ?? PERMISSION_RECORD_LOCK_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(lockTimeoutMs) ||
    lockTimeoutMs < 1 ||
    lockTimeoutMs > PERMISSION_RECORD_LOCK_TIMEOUT_MS
  ) {
    throw new TypeError("A relationship-grant writer needs a lock timeout within Core's bound.");
  }
  const ownLogin = options.access === "logins";
  const writer: RelationshipGrantWriter = {
    grant: async (session, moduleId, input) => {
      const values = [
        input.account,
        input.permission,
        input.scope ?? null,
        input.sourceRef,
        lockTimeoutMs,
      ];
      const result = ownLogin
        ? await session.query(
            `SELECT outcome, grant_id FROM public.ekklesia_core_module_grant_create(
               $1::text, $2::text, $3::text, $4::text, $5::integer)`,
            values,
          )
        : await session.query(
            `SELECT outcome, grant_id FROM public.ekklesia_core_module_grant_create_as(
               $1::text, $2::text, $3::text, $4::text, $5::text, $6::integer)`,
            [moduleId, ...values],
          );
      const outcome = result.rows[0]?.outcome;
      if (typeof outcome === "string" && REFUSALS.has(outcome)) {
        throw new RelationshipGrantRefused(outcome as RelationshipGrantRefusalReason);
      }
      if (outcome !== "created" && outcome !== "existing") {
        throw new Error("The relationship grant's outcome could not be read.");
      }
      return Object.freeze({
        created: outcome === "created",
        grantId: parseGrantId(result.rows[0]?.grant_id),
      });
    },

    revoke: async (session, moduleId, input) => {
      const values = [input.sourceRef, input.permission ?? null, lockTimeoutMs];
      const result = ownLogin
        ? await session.query(
            `SELECT public.ekklesia_core_module_grant_revoke(
               $1::text, $2::text, $3::integer) AS revoked`,
            values,
          )
        : await session.query(
            `SELECT public.ekklesia_core_module_grant_revoke_as(
               $1::text, $2::text, $3::text, $4::integer) AS revoked`,
            [moduleId, ...values],
          );
      const revoked = result.rows[0]?.revoked;
      if (typeof revoked !== "number") {
        throw new Error("The number of revoked relationship grants could not be read.");
      }
      return Object.freeze({ revoked });
    },
  };
  return Object.freeze(writer);
}
