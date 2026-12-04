import type {
  AuthorizationActor,
  AuthorizationScope,
  EkklesiaUserId,
  GrantId,
  GrantSourceKind,
  GrantSourceRef,
  PermissionId,
} from "@ekklesia/contracts";
import {
  isUserActor,
  parseAuthorizationScope,
  parseGrantId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import {
  appendSecurityAuditRecord,
  recordableScope,
  SECURITY_AUDIT_TEXT_MAX_LENGTH,
  type SecurityAuditActor,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import { requireExactAccountId } from "../identity/account-identifier.js";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import { extendsAccess } from "./delegation.js";
import { NO_DECLARED_SCOPE_TYPES } from "./holders.js";
import type {
  ActiveGrantQuery,
  AuthorizationGrantPort,
  AuthorizationPlatformOwnerPort,
} from "./ports.js";
import { ekklesiaCoreGrant, ekklesiaCorePlatformOwner } from "./schema.js";
import { storeAcceptsScopeType } from "./scope-types.js";
import { suspendedAmong } from "./suspension.js";

export type AuthorizationStoreErrorCode =
  | "AUTHORIZATION_GRANT_ALREADY_EXISTS"
  | "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED"
  /** A scoped grant at a scope type the permission does not accept, or at a scope with no type or
   * no identifier (ADR 0076 §2, ADR 0095 §6). */
  | "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED"
  /** A scope longer than its security audit record holds (#253): refused before anything is
   * written. The grammar allows 256 characters; a record holds 200. */
  | "AUTHORIZATION_GRANT_SCOPE_INVALID"
  /** A relationship grant: only its module creates one, in its own transaction, and nothing
   * changes its expiry (ADR 0096 §4). */
  | "AUTHORIZATION_GRANT_SOURCE_KIND_INVALID"
  | "AUTHORIZATION_GRANT_CHANGE_FAILED"
  | "AUTHORIZATION_GRANT_CREATE_FAILED"
  | "AUTHORIZATION_GRANT_EXPIRATION_INVALID"
  | "AUTHORIZATION_GRANT_LIMIT_INVALID"
  | "AUTHORIZATION_GRANT_LIST_FAILED"
  | "AUTHORIZATION_FACTS_READ_FAILED"
  | "AUTHORIZATION_GRANT_LOOKUP_FAILED"
  | "AUTHORIZATION_GRANT_NOT_FOUND"
  | "AUTHORIZATION_GRANT_REVOKE_FAILED"
  | "AUTHORIZATION_PLATFORM_OWNER_LOOKUP_FAILED"
  | "AUTHORIZATION_PLATFORM_OWNER_MUTATION_FAILED"
  | "AUTHORIZATION_PLATFORM_OWNER_NOT_FOUND";

const storeErrorMessages: Readonly<Record<AuthorizationStoreErrorCode, string>> = Object.freeze({
  AUTHORIZATION_GRANT_ALREADY_EXISTS:
    "An equivalent authorization grant is already effective for this user.",
  AUTHORIZATION_GRANT_CHANGE_FAILED: "The authorization grant's expiry could not be changed.",
  AUTHORIZATION_GRANT_CREATE_FAILED: "The authorization grant could not be created.",
  AUTHORIZATION_GRANT_PERMISSION_SUSPENDED:
    "The permission, or one it implies, is dormant or waiting for review, so it cannot be granted or extended until an administrator reviews it.",
  AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED: "The permission cannot be granted at that scope.",
  AUTHORIZATION_GRANT_SCOPE_INVALID: "The scope is longer than a grant's record can hold.",
  AUTHORIZATION_GRANT_SOURCE_KIND_INVALID:
    "A relationship grant is created and ended only by its module, in that module's own transaction.",
  AUTHORIZATION_GRANT_EXPIRATION_INVALID:
    "The authorization grant expiration must be a valid instant in the future.",
  AUTHORIZATION_GRANT_LIMIT_INVALID: "The authorization grant page size is invalid.",
  AUTHORIZATION_GRANT_LIST_FAILED: "The authorization grant list could not be retrieved.",
  AUTHORIZATION_FACTS_READ_FAILED: "The authorization facts could not be read.",
  AUTHORIZATION_GRANT_LOOKUP_FAILED: "The authorization grant lookup could not be completed.",
  AUTHORIZATION_GRANT_NOT_FOUND: "The authorization grant was not found or is already revoked.",
  AUTHORIZATION_GRANT_REVOKE_FAILED: "The authorization grant could not be revoked.",
  AUTHORIZATION_PLATFORM_OWNER_LOOKUP_FAILED: "The platform-owner lookup could not be completed.",
  AUTHORIZATION_PLATFORM_OWNER_MUTATION_FAILED: "The platform-owner change could not be recorded.",
  AUTHORIZATION_PLATFORM_OWNER_NOT_FOUND:
    "The platform-owner record was not found or is already revoked.",
});

/** The largest page any caller may request from `listGrantsForUser`, enforced identically by the
 * store and by the HTTP surface so there is exactly one bound, not two that could drift. */
export const AUTHORIZATION_GRANT_LIST_MAX_LIMIT = 100;

/** Never carries the underlying database error, SQL text, host, port, path, or stack. */
export class AuthorizationStoreError extends Error {
  readonly code: AuthorizationStoreErrorCode;
  /** For `AUTHORIZATION_GRANT_PERMISSION_SUSPENDED`: the permission that is suspended (the granted
   * one, or one it implies), so an administrator knows what to review. */
  readonly permission?: PermissionId;

  constructor(code: AuthorizationStoreErrorCode, permission?: PermissionId) {
    super(storeErrorMessages[code]);
    this.name = "AuthorizationStoreError";
    this.code = code;
    if (permission !== undefined) {
      this.permission = permission;
    }
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

function isAuthorizationStoreError(error: unknown): error is AuthorizationStoreError {
  return error instanceof AuthorizationStoreError;
}

export interface CreateGrantInput {
  readonly userId: EkklesiaUserId;
  readonly permission: PermissionId;
  readonly scope?: AuthorizationScope;
  readonly sourceKind: GrantSourceKind;
  readonly sourceRef?: GrantSourceRef;
  readonly actor: AuthorizationActor;
  /** Absent means the grant never expires. */
  readonly expiresAt?: Date;
  /** The request this came from, for its security audit record (ADR 0080 §2). */
  readonly audit?: SecurityAuditRequestContext;
}

export interface GrantRecord {
  readonly id: GrantId;
  readonly userId: EkklesiaUserId;
  readonly permission: PermissionId;
  readonly scope?: AuthorizationScope;
  readonly sourceKind: GrantSourceKind;
  readonly sourceRef?: GrantSourceRef;
  readonly createdAt: Date;
  readonly expiresAt?: Date;
  readonly revokedAt?: Date;
}

export interface RevokeGrantInput {
  readonly grantId: GrantId;
  readonly actor: AuthorizationActor;
  /** When provided, the revoke only matches a grant whose `sourceKind` equals this value — a
   * grant of a different source kind is treated exactly like a nonexistent one
   * (`AUTHORIZATION_GRANT_NOT_FOUND`). The generic explicit-grant HTTP API always passes
   * `"explicit"` here, so it can never revoke a relationship-derived grant regardless of caller
   * intent; internal Core callers that omit this may revoke any grant, matching pass 1's
   * original, unconstrained behavior. */
  readonly sourceKind?: GrantSourceKind;
  /** The request this came from, for its security audit record (ADR 0080 §2). */
  readonly audit?: SecurityAuditRequestContext;
}

/** One row's position in the `created_at DESC, id DESC` ordering, used as a strict keyset
 * boundary. Both values are required: comparing on the timestamp alone would skip or repeat rows
 * whenever two grants share a `created_at`, which concurrent creation makes routine. */
export interface GrantPageBoundary {
  readonly createdAt: Date;
  readonly id: GrantId;
}

export interface ListGrantsForUserOptions {
  /** Required. The maximum number of rows to return, 1 through
   * `AUTHORIZATION_GRANT_LIST_MAX_LIMIT`. There is deliberately no default and no unbounded
   * fallback anywhere: an unbounded listing returned a user's entire authorization history in one
   * response, and a bound a caller may simply omit is not a bound. */
  readonly limit: number;
  /** When provided, only grants strictly *after* this position in the ordering are returned. */
  readonly after?: GrantPageBoundary;
  /** When provided, only grants with this exact `sourceKind` are returned. */
  readonly sourceKind?: GrantSourceKind;
  /**
   * When provided, only grants at one of these scopes, and never an unscoped one: a scoped delegate's
   * coverage (ADR 0095 §5), applied in the query so a page, its size, and its cursor hold only those.
   * An empty list returns nothing.
   */
  readonly scopes?: readonly string[];
}

export interface GrantPage {
  readonly grants: readonly GrantRecord[];
  /** The last returned row's position when more rows exist, otherwise `undefined`. */
  readonly nextBoundary?: GrantPageBoundary;
}

export interface CreateAuthorizationStoreOptions {
  /** Injected only so expiration validation is deterministic under test. Production composition
   * leaves this unset and the store reads real time. */
  readonly now?: () => Date;
  /** The scope types the running modules declare (ADR 0095 §3): the two management permissions may
   * be granted at any of them. Empty by default. */
  readonly declaredScopeTypes?: ReadonlySet<string>;
  /** The scope types the installed modules declare (ADR 0076 §2): nothing is granted at a type no
   * installed module owns. Absent: owners are not checked. */
  readonly installedScopeTypes?: ReadonlySet<string>;
}

/**
 * Core's Postgres-backed authorization persistence: grants, platform-owner status, and the
 * append-only audit log, all behind one explicit factory — no environment reads, no connection
 * attempt, and no query merely from importing this module or calling this factory; every method
 * call is the only thing that ever touches PostgreSQL. Implements the narrow read ports
 * `createAuthorizationEvaluator` depends on directly, so the same store instance is both Core's
 * write API and the evaluator's read dependency.
 */
export interface ChangeGrantExpiryInput {
  readonly grantId: GrantId;
  /** The new expiry, strictly in the future, or null for never. */
  readonly expiresAt: Date | null;
  readonly actor: AuthorizationActor;
  /** As for `RevokeGrantInput`: the generic HTTP API passes `"explicit"`. */
  readonly sourceKind?: GrantSourceKind;
  readonly audit?: SecurityAuditRequestContext;
}

export interface AuthorizationStore extends AuthorizationGrantPort, AuthorizationPlatformOwnerPort {
  createGrant(input: CreateGrantInput): Promise<GrantRecord>;
  revokeGrant(input: RevokeGrantInput): Promise<void>;
  /** One grant by id, revoked or not, or undefined. */
  getGrant(grantId: GrantId): Promise<GrantRecord | undefined>;
  /** Changes one unrevoked grant's expiry (ADR 0076 §4, `grant.expiry.change`). Refused if it would
   * make the grant effective while an equivalent already is. */
  changeGrantExpiry(input: ChangeGrantExpiryInput): Promise<GrantRecord>;
  /** One bounded page of the user's grants, active or revoked, ordered `created_at DESC, id DESC`.
   * Never includes another user's grants. */
  listGrantsForUser(userId: EkklesiaUserId, options: ListGrantsForUserOptions): Promise<GrantPage>;
  grantPlatformOwner(userId: EkklesiaUserId, actor: AuthorizationActor): Promise<void>;
  revokePlatformOwner(userId: EkklesiaUserId, actor: AuthorizationActor): Promise<void>;
}

function actorId(actor: AuthorizationActor): string | null {
  return isUserActor(actor) ? actor.userId : null;
}

/** A signed-in person is an `account` actor; Core acting on its own is `system` (ADR 0080 §2). */
function auditActor(actor: AuthorizationActor): SecurityAuditActor {
  return isUserActor(actor) ? { kind: "account", id: actor.userId } : { kind: "system" };
}

interface GrantRow {
  readonly id: string;
  readonly userId: string;
  readonly permissionId: string;
  readonly scope: string | null;
  readonly sourceKind: string;
  readonly sourceRef: string | null;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
}

/** Re-validates a row this same store just wrote, rather than trusting raw column values by
 * construction — defense in depth against a future schema/migration drift, matching the
 * paranoid-by-default posture the rest of Core's persistence code already follows.
 *
 * The row's Account is its stored identifier exactly (ADR 0100 §2, step 273a): one Core can't handle
 * exactly yet makes the read fail, so the record is never reported as another Account's. */
function toGrantRecord(row: GrantRow): GrantRecord {
  return Object.freeze({
    createdAt: row.createdAt,
    id: parseGrantId(row.id),
    permission: parsePermissionId(row.permissionId),
    ...(row.scope === null ? {} : { scope: parseAuthorizationScope(row.scope) }),
    ...(row.expiresAt === null ? {} : { expiresAt: row.expiresAt }),
    ...(row.revokedAt === null ? {} : { revokedAt: row.revokedAt }),
    sourceKind: row.sourceKind as GrantSourceKind,
    ...(row.sourceRef === null ? {} : { sourceRef: row.sourceRef }),
    userId: requireExactAccountId(row.userId),
  });
}

/**
 * The five values that make two grant issuances the *same authorization source*: subject,
 * permission, scope, source kind, and source reference — with `NULL` equal only to `NULL`.
 * `expires_at`, creation metadata, actor metadata, and the grant id deliberately do **not**
 * distinguish them: re-issuing the identical authority with a different expiry or by a different
 * administrator is the same grant, not a second one.
 */
interface GrantEquivalence {
  readonly userId: string;
  readonly permissionId: string;
  readonly scope: string | null;
  readonly sourceKind: string;
  readonly sourceRef: string | null;
}

function equivalenceOf(input: CreateGrantInput): GrantEquivalence {
  return {
    permissionId: input.permission,
    scope: input.scope ?? null,
    sourceKind: input.sourceKind,
    sourceRef: input.sourceRef ?? null,
    userId: input.userId,
  };
}

/**
 * Serializes every create/revoke touching one equivalence tuple against a transaction-scoped
 * PostgreSQL advisory lock, so concurrent callers cannot both observe "no effective equivalent"
 * and both insert. A process-local mutex would not do this — nothing constrains the number of API
 * processes — and neither would an unlocked check-then-insert.
 *
 * The key is a 64-bit hash of the tuple encoded as a JSON array, which keeps `NULL` and the empty
 * string distinct and makes separator forgery through a crafted scope or source reference
 * impossible. A hash collision is harmless by construction: it can only make two unrelated tuples
 * serialize against each other, never make a real conflict go unnoticed, because the authoritative
 * decision is always the exact SQL predicate below and never the hash.
 *
 * `pg_advisory_xact_lock(bigint)` uses PostgreSQL's *single-key* advisory-lock space, which is
 * verified to be disjoint from the two-key space used by the migration runner
 * (`core/src/migrations/postgres-database.ts`) and by platform-owner bootstrap. Grant serialization
 * therefore can never block, or be blocked by, migration or bootstrap locking. Being
 * transaction-scoped, it is released on COMMIT or ROLLBACK with no manual unlock.
 */
async function lockEquivalence(
  tx: Parameters<Parameters<AuthorizationDrizzleDatabase["transaction"]>[0]>[0],
  equivalence: GrantEquivalence,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(jsonb_build_array(
      ${equivalence.userId}::text,
      ${equivalence.permissionId}::text,
      ${equivalence.scope}::text,
      ${equivalence.sourceKind}::text,
      ${equivalence.sourceRef}::text
    )::text, 0))`,
  );
}

/** Matches exactly the rows sharing an equivalence tuple. `is not distinct from` is what gives
 * `NULL = NULL` for the two nullable members; plain `=` would silently match nothing. */
function equivalenceCondition(equivalence: GrantEquivalence) {
  return and(
    eq(ekklesiaCoreGrant.userId, equivalence.userId),
    eq(ekklesiaCoreGrant.permissionId, equivalence.permissionId),
    sql`${ekklesiaCoreGrant.scope} is not distinct from ${equivalence.scope}::text`,
    eq(ekklesiaCoreGrant.sourceKind, equivalence.sourceKind),
    sql`${ekklesiaCoreGrant.sourceRef} is not distinct from ${equivalence.sourceRef}::text`,
  );
}

/** A supplied expiration must be a real instant strictly later than the acceptance clock. A past
 * or equal-to-now expiration produces a grant that is dead the moment it is written, which is
 * never what a caller meant; rejecting it here means trusted internal callers get the same
 * guarantee the HTTP surface enforces, rather than each validating separately. */
function assertValidExpiration(expiresAt: Date | undefined, now: Date): void {
  if (expiresAt === undefined) {
    return;
  }
  if (
    !(expiresAt instanceof Date) ||
    Number.isNaN(expiresAt.getTime()) ||
    expiresAt.getTime() <= now.getTime()
  ) {
    throw new AuthorizationStoreError("AUTHORIZATION_GRANT_EXPIRATION_INVALID");
  }
}

function assertValidLimit(limit: number): number {
  if (
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > AUTHORIZATION_GRANT_LIST_MAX_LIMIT
  ) {
    throw new AuthorizationStoreError("AUTHORIZATION_GRANT_LIMIT_INVALID");
  }
  return limit;
}

export function createAuthorizationStore(
  db: AuthorizationDrizzleDatabase,
  options: CreateAuthorizationStoreOptions = {},
): AuthorizationStore {
  const now = options.now ?? ((): Date => new Date());
  const declaredScopeTypes = options.declaredScopeTypes ?? NO_DECLARED_SCOPE_TYPES;

  /** A typed scope with a non-empty identifier, of a type the permission's approved declaration
   * accepts, or, for a management permission, a declared and reviewed one (ADR 0095 §3). A
   * permission with no record accepts none. */
  const assertScopeAccepted = async (
    tx: Parameters<Parameters<AuthorizationDrizzleDatabase["transaction"]>[0]>[0],
    permission: PermissionId,
    scope: string,
  ): Promise<void> => {
    const at = scope.indexOf(":");
    const result = await tx.execute(
      sql`SELECT approved_scopes FROM ekklesia_core_permission_record WHERE permission_id = ${permission}`,
    );
    const approved = (result.rows[0]?.approved_scopes as string[] | null | undefined) ?? undefined;
    if (
      at < 1 ||
      at === scope.length - 1 ||
      approved === undefined ||
      !(await storeAcceptsScopeType(
        tx,
        permission,
        approved,
        scope.slice(0, at),
        declaredScopeTypes,
        options.installedScopeTypes,
      ))
    ) {
      throw new AuthorizationStoreError("AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED");
    }
  };

  return Object.freeze({
    createGrant: async (input: CreateGrantInput): Promise<GrantRecord> => {
      // Validated before any transaction opens, so a rejected expiration performs no database work
      // at all and can never leave a grant or an audit row behind.
      assertValidExpiration(input.expiresAt, now());
      // A relationship grant is its module's, created in the module's transaction with the
      // relationship that justifies it, and recorded with the module as actor (ADR 0096 §4, §6).
      // Created here, it would have no module, no relationship, and no record the capture accepts.
      if (input.sourceKind !== "explicit") {
        throw new AuthorizationStoreError("AUTHORIZATION_GRANT_SOURCE_KIND_INVALID");
      }
      // The grant's record holds a scope of at most 200 characters (#253). A longer one, which the
      // scope grammar still allows, is refused here, clearly, rather than by the record's failure
      // inside the transaction.
      if (input.scope !== undefined && input.scope.length > SECURITY_AUDIT_TEXT_MAX_LENGTH) {
        throw new AuthorizationStoreError("AUTHORIZATION_GRANT_SCOPE_INVALID");
      }
      const equivalence = equivalenceOf(input);
      try {
        return await db.transaction(async (tx) => {
          await lockEquivalence(tx, equivalence);

          // A permission that is dormant or waiting for review, or that implies one, cannot be newly
          // granted (ADR 0076 §11, ADR 0091 §5): the grant would take effect at its recovery
          // without a review. Under the record table's lock, so a concurrent comparison or
          // recovery waits for this grant or is seen by it. A permission with no record yet is not
          // refused: the evaluator ignores it until a start records it.
          const suspended = await suspendedAmong(tx, [input.permission]);
          if (suspended !== undefined) {
            throw new AuthorizationStoreError(
              "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
              suspended,
            );
          }
          // A scoped grant only at a scope type the permission accepts, judged by its approved
          // declaration under the same lock, as the role store judges a role (ADR 0095 §6).
          if (input.scope !== undefined) {
            await assertScopeAccepted(tx, input.permission, input.scope);
          }

          // Under the lock, "currently effective" is authoritative: an equivalent that is revoked,
          // or whose expiry has already passed, does not block a fresh issuance.
          const effective = await tx
            .select({ id: ekklesiaCoreGrant.id })
            .from(ekklesiaCoreGrant)
            .where(
              and(
                equivalenceCondition(equivalence),
                isNull(ekklesiaCoreGrant.revokedAt),
                or(
                  isNull(ekklesiaCoreGrant.expiresAt),
                  gt(ekklesiaCoreGrant.expiresAt, sql`now()`),
                ),
              ),
            )
            .limit(1);
          if (effective.length > 0) {
            throw new AuthorizationStoreError("AUTHORIZATION_GRANT_ALREADY_EXISTS");
          }

          const [row] = await tx
            .insert(ekklesiaCoreGrant)
            .values({
              createdByActorId: actorId(input.actor),
              createdByActorType: input.actor.type,
              expiresAt: input.expiresAt ?? null,
              permissionId: input.permission,
              scope: input.scope ?? null,
              sourceKind: input.sourceKind,
              sourceRef: input.sourceRef ?? null,
              userId: input.userId,
            })
            .returning();
          if (!row) {
            throw new Error("grant insert returned no row");
          }

          // The service record (ADR 0080 §5): in this transaction, so the grant and its record
          // commit together, and a record that cannot be written fails the grant.
          await appendSecurityAuditRecord(tx, {
            action: "grant.create",
            actor: auditActor(input.actor),
            ...securityAuditContextFields(input.audit),
            permissionId: input.permission,
            scope: input.scope ?? null,
            subjectAccountId: input.userId,
            targetId: row.id,
          });

          return toGrantRecord(row);
        });
      } catch (error) {
        if (isAuthorizationStoreError(error)) {
          throw error;
        }
        throw new AuthorizationStoreError("AUTHORIZATION_GRANT_CREATE_FAILED");
      }
    },

    getGrant: async (grantId: GrantId): Promise<GrantRecord | undefined> => {
      try {
        const [row] = await db
          .select()
          .from(ekklesiaCoreGrant)
          .where(eq(ekklesiaCoreGrant.id, grantId));
        return row === undefined ? undefined : toGrantRecord(row);
      } catch {
        throw new AuthorizationStoreError("AUTHORIZATION_GRANT_LOOKUP_FAILED");
      }
    },

    changeGrantExpiry: async (input: ChangeGrantExpiryInput): Promise<GrantRecord> => {
      assertValidExpiration(input.expiresAt ?? undefined, now());
      try {
        return await db.transaction(async (tx) => {
          const [target] = await tx
            .select()
            .from(ekklesiaCoreGrant)
            .where(
              and(
                eq(ekklesiaCoreGrant.id, input.grantId),
                isNull(ekklesiaCoreGrant.revokedAt),
                ...(input.sourceKind === undefined
                  ? []
                  : [eq(ekklesiaCoreGrant.sourceKind, input.sourceKind)]),
              ),
            );
          if (target === undefined) {
            throw new AuthorizationStoreError("AUTHORIZATION_GRANT_NOT_FOUND");
          }
          // A relationship grant lasts as long as its relationship: its module revokes it, and
          // nothing changes its expiry (ADR 0096 §4). No record describes such a change.
          if (target.sourceKind !== "explicit") {
            throw new AuthorizationStoreError("AUTHORIZATION_GRANT_SOURCE_KIND_INVALID");
          }
          const equivalence: GrantEquivalence = {
            permissionId: target.permissionId,
            scope: target.scope,
            sourceKind: target.sourceKind,
            sourceRef: target.sourceRef,
            userId: target.userId,
          };
          await lockEquivalence(tx, equivalence);
          const [addressed] = await tx
            .select()
            .from(ekklesiaCoreGrant)
            .where(and(eq(ekklesiaCoreGrant.id, target.id), isNull(ekklesiaCoreGrant.revokedAt)));
          if (addressed === undefined) {
            throw new AuthorizationStoreError("AUTHORIZATION_GRANT_NOT_FOUND");
          }
          // Extending an expired grant makes it effective again: refused if another equivalent
          // already is, as creating a second one would be.
          const [other] = await tx
            .select({ id: ekklesiaCoreGrant.id })
            .from(ekklesiaCoreGrant)
            .where(
              and(
                equivalenceCondition(equivalence),
                isNull(ekklesiaCoreGrant.revokedAt),
                or(
                  isNull(ekklesiaCoreGrant.expiresAt),
                  gt(ekklesiaCoreGrant.expiresAt, sql`now()`),
                ),
                sql`${ekklesiaCoreGrant.id} <> ${addressed.id}::uuid`,
              ),
            )
            .limit(1);
          if (other !== undefined) {
            throw new AuthorizationStoreError("AUTHORIZATION_GRANT_ALREADY_EXISTS");
          }
          const from = addressed.expiresAt;
          const to = input.expiresAt;
          if ((from?.getTime() ?? null) === (to?.getTime() ?? null)) {
            return toGrantRecord(addressed);
          }
          // Extending or reviving is granting (ADR 0091 §5): refused while the permission, or
          // anything it implies, is suspended. Shortening only takes access away.
          if (extendsAccess(from, to, now())) {
            const suspended = await suspendedAmong(tx, [addressed.permissionId]);
            if (suspended !== undefined) {
              throw new AuthorizationStoreError(
                "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
                suspended,
              );
            }
            // And never at a scope type it no longer accepts: a management grant at a returned
            // module's scope waits for that module's review (ADR 0095 §3).
            if (addressed.scope !== null) {
              await assertScopeAccepted(
                tx,
                addressed.permissionId as PermissionId,
                addressed.scope,
              );
            }
          }
          const [row] = await tx
            .update(ekklesiaCoreGrant)
            .set({ expiresAt: to })
            .where(eq(ekklesiaCoreGrant.id, addressed.id))
            .returning();
          if (row === undefined) {
            throw new Error("grant update returned no row");
          }
          await appendSecurityAuditRecord(tx, {
            action: "grant.expiry.change",
            actor: auditActor(input.actor),
            ...securityAuditContextFields(input.audit),
            metadata: {
              ...(from === null ? {} : { fromExpiresAt: from.toISOString() }),
              ...(to === null ? {} : { toExpiresAt: to.toISOString() }),
            },
            permissionId: addressed.permissionId as PermissionId,
            scope: recordableScope(addressed.scope),
            subjectAccountId: addressed.userId,
            targetId: addressed.id,
          });
          return toGrantRecord(row);
        });
      } catch (error) {
        if (isAuthorizationStoreError(error)) {
          throw error;
        }
        throw new AuthorizationStoreError("AUTHORIZATION_GRANT_CHANGE_FAILED");
      }
    },

    /**
     * Revoking one grant revokes *every* currently unrevoked issuance sharing its equivalence
     * tuple, in one transaction, with one `grant.revoke` audit row per grant actually changed.
     *
     * Addressing a single id and revoking only that row was actively misleading: an operator who
     * revoked a grant received `success` while an equivalent duplicate kept authorizing the same
     * user. Expired-but-unrevoked equivalents are included deliberately — they are already
     * ineffective, but leaving them unrevoked would keep the history in two states for what is one
     * authorization source. Grants with a different subject, permission, scope, source kind, or
     * source reference are untouched.
     */
    revokeGrant: async (input: RevokeGrantInput): Promise<void> => {
      try {
        await db.transaction(async (tx) => {
          // This first read exists only to discover the equivalence tuple, which is safe to read
          // before the lock because those columns are immutable once written. It deliberately does
          // *not* settle whether the revocation may proceed: everything it observed can change
          // while this transaction waits for the lock below.
          const [target] = await tx
            .select({
              permissionId: ekklesiaCoreGrant.permissionId,
              scope: ekklesiaCoreGrant.scope,
              sourceKind: ekklesiaCoreGrant.sourceKind,
              sourceRef: ekklesiaCoreGrant.sourceRef,
              userId: ekklesiaCoreGrant.userId,
            })
            .from(ekklesiaCoreGrant)
            .where(
              and(
                eq(ekklesiaCoreGrant.id, input.grantId),
                isNull(ekklesiaCoreGrant.revokedAt),
                ...(input.sourceKind === undefined
                  ? []
                  : [eq(ekklesiaCoreGrant.sourceKind, input.sourceKind)]),
              ),
            )
            .limit(1);
          if (!target) {
            throw new AuthorizationStoreError("AUTHORIZATION_GRANT_NOT_FOUND");
          }

          await lockEquivalence(tx, target);

          // Revalidate the *addressed* grant now that the lock is held. Without this, a revocation
          // that paused between the read above and the lock could wake after its target was
          // revoked and a fresh equivalent created, and the tuple-matching update below would
          // silently revoke that replacement — reporting success for a grant the caller never
          // addressed, in an order no serial execution could produce, and losing the not-found
          // result an already-revoked target must return.
          //
          // The check is deliberately narrow and re-asserts every condition the pre-lock read
          // relied on: the exact addressed id, still unrevoked, still satisfying the caller's
          // explicit/relationship source guard, and still carrying the same equivalence tuple the
          // lock was taken for. It is a plain read, not `for update`: the tuple advisory lock
          // remains the one create/revoke serialization order, so no second lock ordering — and no
          // deadlock path — is introduced.
          const [addressed] = await tx
            .select({ id: ekklesiaCoreGrant.id })
            .from(ekklesiaCoreGrant)
            .where(
              and(
                eq(ekklesiaCoreGrant.id, input.grantId),
                isNull(ekklesiaCoreGrant.revokedAt),
                ...(input.sourceKind === undefined
                  ? []
                  : [eq(ekklesiaCoreGrant.sourceKind, input.sourceKind)]),
                equivalenceCondition(target),
              ),
            )
            .limit(1);
          if (!addressed) {
            throw new AuthorizationStoreError("AUTHORIZATION_GRANT_NOT_FOUND");
          }

          // Only now is the whole equivalence class cleared, which is what still removes genuine
          // legacy duplicates — including expired-but-unrevoked ones. Narrowing this update to the
          // addressed id instead would not have been a fix; it would have dropped that behavior.
          const rows = await tx
            .update(ekklesiaCoreGrant)
            .set({
              revokedAt: sql`now()`,
              revokedByActorId: actorId(input.actor),
              revokedByActorType: input.actor.type,
            })
            .where(and(equivalenceCondition(target), isNull(ekklesiaCoreGrant.revokedAt)))
            .returning();
          if (rows.length === 0) {
            // Unreachable while the lock is held, since the row confirmed above satisfies this
            // same predicate — kept as a fail-closed guard against a writer that bypasses the
            // lock, rather than silently auditing nothing.
            throw new AuthorizationStoreError("AUTHORIZATION_GRANT_NOT_FOUND");
          }

          // One record per grant actually revoked, in this transaction (ADR 0080 §5).
          for (const row of rows) {
            await appendSecurityAuditRecord(tx, {
              action: "grant.revoke",
              actor: auditActor(input.actor),
              ...securityAuditContextFields(input.audit),
              permissionId: row.permissionId,
              scope: recordableScope(row.scope),
              subjectAccountId: row.userId,
              targetId: row.id,
            });
          }
        });
      } catch (error) {
        if (isAuthorizationStoreError(error)) {
          throw error;
        }
        throw new AuthorizationStoreError("AUTHORIZATION_GRANT_REVOKE_FAILED");
      }
    },

    hasActiveGrant: async (query: ActiveGrantQuery): Promise<boolean> => {
      try {
        const scopeCondition =
          query.scope === undefined
            ? isNull(ekklesiaCoreGrant.scope)
            : or(isNull(ekklesiaCoreGrant.scope), eq(ekklesiaCoreGrant.scope, query.scope));
        const rows = await db
          .select({ id: ekklesiaCoreGrant.id })
          .from(ekklesiaCoreGrant)
          .where(
            and(
              eq(ekklesiaCoreGrant.userId, query.userId),
              eq(ekklesiaCoreGrant.permissionId, query.permission),
              scopeCondition,
              isNull(ekklesiaCoreGrant.revokedAt),
              or(isNull(ekklesiaCoreGrant.expiresAt), gt(ekklesiaCoreGrant.expiresAt, query.now)),
            ),
          )
          .limit(1);
        return rows.length > 0;
      } catch {
        throw new AuthorizationStoreError("AUTHORIZATION_GRANT_LOOKUP_FAILED");
      }
    },

    /**
     * Deterministic keyset pagination over `created_at DESC, id DESC`. The boundary is a strict
     * row-value comparison on *both* columns, so grants sharing a `created_at` — which concurrent
     * creation makes routine — can neither be skipped nor repeated across pages. Offset pagination
     * would do exactly that under concurrent writes, which is why it is not used.
     *
     * At most `limit + 1` rows are read: the extra row only answers "is there another page" and is
     * never returned.
     */
    listGrantsForUser: async (
      userId: EkklesiaUserId,
      listOptions: ListGrantsForUserOptions,
    ): Promise<GrantPage> => {
      const limit = assertValidLimit(listOptions.limit);
      const after = listOptions.after;
      if (listOptions.scopes !== undefined && listOptions.scopes.length === 0) {
        return Object.freeze({ grants: Object.freeze([]) });
      }
      try {
        const rows = await db
          .select()
          .from(ekklesiaCoreGrant)
          .where(
            and(
              eq(ekklesiaCoreGrant.userId, userId),
              ...(listOptions.sourceKind === undefined
                ? []
                : [eq(ekklesiaCoreGrant.sourceKind, listOptions.sourceKind)]),
              ...(listOptions.scopes === undefined
                ? []
                : [inArray(ekklesiaCoreGrant.scope, [...listOptions.scopes])]),
              ...(after === undefined
                ? []
                : [
                    sql`(${ekklesiaCoreGrant.createdAt}, ${ekklesiaCoreGrant.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
                  ]),
            ),
          )
          .orderBy(desc(ekklesiaCoreGrant.createdAt), desc(ekklesiaCoreGrant.id))
          .limit(limit + 1);

        const page = rows.slice(0, limit).map(toGrantRecord);
        const last = page.at(-1);
        return Object.freeze({
          grants: Object.freeze(page),
          ...(rows.length > limit && last !== undefined
            ? { nextBoundary: Object.freeze({ createdAt: last.createdAt, id: last.id }) }
            : {}),
        });
      } catch (error) {
        if (isAuthorizationStoreError(error)) {
          throw error;
        }
        throw new AuthorizationStoreError("AUTHORIZATION_GRANT_LIST_FAILED");
      }
    },

    grantPlatformOwner: async (
      userId: EkklesiaUserId,
      actor: AuthorizationActor,
    ): Promise<void> => {
      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(ekklesiaCorePlatformOwner)
            .values({
              grantedByActorId: actorId(actor),
              grantedByActorType: actor.type,
              userId,
            })
            .onConflictDoUpdate({
              set: {
                grantedAt: sql`now()`,
                grantedByActorId: actorId(actor),
                grantedByActorType: actor.type,
                revokedAt: null,
                revokedByActorId: null,
                revokedByActorType: null,
              },
              target: ekklesiaCorePlatformOwner.userId,
            });

          await appendSecurityAuditRecord(tx, {
            action: "platform_owner.grant",
            actor: auditActor(actor),
            subjectAccountId: userId,
            targetId: userId,
          });
        });
      } catch {
        throw new AuthorizationStoreError("AUTHORIZATION_PLATFORM_OWNER_MUTATION_FAILED");
      }
    },

    revokePlatformOwner: async (
      userId: EkklesiaUserId,
      actor: AuthorizationActor,
    ): Promise<void> => {
      try {
        await db.transaction(async (tx) => {
          const [row] = await tx
            .update(ekklesiaCorePlatformOwner)
            .set({
              revokedAt: sql`now()`,
              revokedByActorId: actorId(actor),
              revokedByActorType: actor.type,
            })
            .where(
              and(
                eq(ekklesiaCorePlatformOwner.userId, userId),
                isNull(ekklesiaCorePlatformOwner.revokedAt),
              ),
            )
            .returning();
          if (!row) {
            throw new AuthorizationStoreError("AUTHORIZATION_PLATFORM_OWNER_NOT_FOUND");
          }

          await appendSecurityAuditRecord(tx, {
            action: "platform_owner.revoke",
            actor: auditActor(actor),
            subjectAccountId: userId,
            targetId: userId,
          });
        });
      } catch (error) {
        if (isAuthorizationStoreError(error)) {
          throw error;
        }
        throw new AuthorizationStoreError("AUTHORIZATION_PLATFORM_OWNER_MUTATION_FAILED");
      }
    },

    isActivePlatformOwner: async (userId: EkklesiaUserId): Promise<boolean> => {
      try {
        // An unrevoked owner record is history; authority is that record for an Account that isn't
        // deactivated (ADR 0100 §2, step 273a), as the evaluator already decides (ADR 0088 §4).
        const rows = await db
          .select({ userId: ekklesiaCorePlatformOwner.userId })
          .from(ekklesiaCorePlatformOwner)
          .where(
            and(
              eq(ekklesiaCorePlatformOwner.userId, userId),
              isNull(ekklesiaCorePlatformOwner.revokedAt),
              sql`NOT EXISTS (SELECT 1 FROM "ekklesia_core_account_status" AS "status" WHERE "status"."user_id" = ${ekklesiaCorePlatformOwner.userId})`,
            ),
          )
          .limit(1);
        return rows.length > 0;
      } catch {
        throw new AuthorizationStoreError("AUTHORIZATION_PLATFORM_OWNER_LOOKUP_FAILED");
      }
    },
  });
}
