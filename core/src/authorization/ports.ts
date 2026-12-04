import type {
  AuthorizationScope,
  EkklesiaDeviceId,
  EkklesiaUserId,
  PermissionId,
} from "@ekklesia/contracts";

export interface ActiveGrantQuery {
  readonly userId: EkklesiaUserId;
  readonly permission: PermissionId;
  /** Absent means an unscoped check. An unscoped grant satisfies either an unscoped or scoped
   * check for the same permission; a scoped grant satisfies only the exact matching scope and
   * never satisfies an unscoped check. */
  readonly scope?: AuthorizationScope;
  /** The instant to evaluate expiration against — injected so evaluation is deterministic and
   * testable rather than reading the wall clock inside the lookup itself. */
  readonly now: Date;
}

/**
 * The only read dependency `createAuthorizationEvaluator` has for grant state. Narrow and
 * Postgres-independent by design: a test can supply a fake implementation, and the evaluator
 * itself never knows whether it is backed by `core/src/authorization/store.ts` or a test double.
 */
export interface AuthorizationGrantPort {
  hasActiveGrant(query: ActiveGrantQuery): Promise<boolean>;
}

/**
 * Platform-owner authority for the direct owner checks outside the evaluator: the Account directory's
 * gate, and which owner-only Settings sections are listed. Deliberately a separate, narrower port
 * from grants, since owner authority is not represented as a grant.
 *
 * It answers whether the Account holds that authority **now** (ADR 0100 §2, step 273a): an unrevoked
 * owner record, for an Account that is not deactivated. A record alone is history, not authority, so
 * a deactivated Account's owner record grants nothing here, exactly as in the evaluator (ADR 0088 §4).
 */
export interface AuthorizationPlatformOwnerPort {
  isActivePlatformOwner(userId: EkklesiaUserId): Promise<boolean>;
}

/**
 * The evaluator's only read dependency for **device** authority.
 *
 * Separate from `AuthorizationGrantPort` because the two answer questions about different kinds of
 * subject, not because devices are a special case in the decision: `authorize` consults exactly one
 * of them per call, by principal kind, and neither can be reached without going through it.
 *
 * There is deliberately no device counterpart to `AuthorizationPlatformOwnerPort`. A device is
 * never a platform owner, so there is no port that could accidentally say it was.
 */
export interface AuthorizationDevicePort {
  hasActivePermission(deviceId: EkklesiaDeviceId, permission: PermissionId): Promise<boolean>;
}

/**
 * One permission record as the evaluator reads it (ADR 0087 §1, ADR 0090): its state and its last
 * **approved** declaration. A pending declaration is never read for a decision.
 */
export interface AuthorizationPermissionRecordFact {
  readonly permissionId: PermissionId;
  /** The declaring module, or null for Core. Implication never leaves an owner's records. */
  readonly moduleId: string | null;
  readonly state: "active" | "dormant" | "pending_review";
  readonly approvedBaseline: "public" | "authenticated" | "restricted";
  /** Sorted and unique. */
  readonly approvedScopes: readonly string[];
  /** Sorted and unique. */
  readonly approvedImplies: readonly string[];
  /** Whether the approved declaration lets its module create relationship grants of it (ADR 0096
   * §7). Only `true` lets one count: missing is false. */
  readonly approvedRelationshipGrantable?: boolean;
}

/** One direct or relationship grant of the Account, live or recently ended. */
export interface AuthorizationGrantFact {
  readonly id: string;
  readonly permissionId: PermissionId;
  readonly scope: AuthorizationScope | null;
  readonly sourceKind: "explicit" | "relationship";
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
}

/** One role assignment of the Account, live or recently ended, with its role. */
export interface AuthorizationAssignmentFact {
  readonly id: string;
  readonly roleId: string;
  readonly roleName: string;
  readonly roleArchivedAt: Date | null;
  readonly scope: AuthorizationScope | null;
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
  /** The role's permissions among the records read. Sorted and unique. */
  readonly permissionIds: readonly PermissionId[];
}

export interface AuthorizationFactsQuery {
  /** The signed-in Account, or null for nobody (a `public` check): then only records are read. */
  readonly userId: EkklesiaUserId | null;
  /** The permissions to decide. Their owners' records are read whole, for the implication closure. */
  readonly permissions: readonly PermissionId[];
  readonly now: Date;
  /** Sources that ended (expired, revoked) at or after this instant are read too, for explanations
   * only; they never authorize. */
  readonly endedSince: Date;
}

/** Everything one decision reads, from one snapshot. */
export interface AuthorizationFacts {
  /** The requested permissions' records and every other record of the same owners. */
  readonly records: readonly AuthorizationPermissionRecordFact[];
  readonly grants: readonly AuthorizationGrantFact[];
  readonly assignments: readonly AuthorizationAssignmentFact[];
  /** Whether the Account has an `ekklesia_core_account_status` row (ADR 0088). */
  readonly deactivated: boolean;
  /** Whether the Account holds an unrevoked platform-owner row (the transitional bypass). */
  readonly platformOwner: boolean;
  /**
   * Every scope type approved by an `active` record of its owning module, from every record, not only
   * the requested owners' (ADR 0095 §3): the two management permissions accept a running module's
   * scope type only once it is reviewed. Absent from a port that does not read it: then it is derived
   * from `records`, which can only be fewer.
   */
  readonly reviewedScopeTypes?: readonly string[];
}

/**
 * The evaluator's one read dependency for an Account's decisions (ADR 0076 §5, ADR 0090): the
 * permission records, the Account's sources, its status, and its owner row, **read in one
 * snapshot**, so a decision never mixes states across a concurrent startup comparison, recovery,
 * or revocation. Batched: one call serves every permission a request decides. A failure throws; it
 * is never an answer.
 */
export interface AuthorizationFactsPort {
  readAuthorizationFacts(query: AuthorizationFactsQuery): Promise<AuthorizationFacts>;
}
