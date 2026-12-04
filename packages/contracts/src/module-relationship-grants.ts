import type { ModuleDatabaseQueryable } from "./module-database-abi.js";

/**
 * Relationship grants (ADR 0076 §4, ADR 0096): direct grants a module creates and removes because of
 * a relationship it owns, such as a roster membership, **in the same database transaction** as that
 * relationship, so the two commit together or not at all.
 *
 * Present as `services.relationshipGrants` for a module on the Module Database ABI v1 when the
 * running Core provides it; absent on an earlier Core, so a module detects it rather than assuming
 * it. Bound to the module Core started: the module never names itself, and it reaches only its own
 * grants, of its own permissions.
 *
 * `transaction` is the module's own open transaction (or a savepoint in it): what
 * `database.transaction(…)` hands its callback, or the transaction an account event handler
 * receives. It must be `read committed` and read-write as it actually is when called (Core reads its
 * settings, so one changed in SQL after `BEGIN` counts as changed), and idle: no statement or
 * savepoint of the module's in flight through it while the call runs. Anything else (the executor itself, another
 * module's transaction, one that has finished, or any other object) is a programming error.
 *
 * **What a result means.**
 * - `granted`: the grant and its security audit record were written in `transaction`, or an
 *   equivalent effective one already existed (`created: false`), and nothing was written. Either way
 *   they commit only if `transaction` commits.
 * - `refused`: a rule refused it, `reason` says which, and nothing was written. The module chooses
 *   whether to commit its other work.
 * - `unavailable`: a lock could not be had in time (another change holds it); nothing was written.
 *   Retrying the whole transaction later may succeed.
 *
 * Anything else throws a `ModuleRelationshipGrantError`, and nothing of Core's was kept.
 *
 * **The source reference** (`sourceRef`) is the module's own key for the relationship, chosen so it
 * can revoke exactly what it granted. Core stores it under the module's namespace, never records,
 * logs, or shows it, and never returns it. 1 to 128 characters, with no control characters and no
 * surrounding whitespace.
 */

/** Why a relationship grant was refused. */
export const MODULE_RELATIONSHIP_GRANT_REFUSAL_REASONS = Object.freeze([
  /** The permission, or one it implies, is dormant or waiting for an administrator's review. */
  "permission-suspended",
  /** Not recorded, or its approved declaration does not allow relationship grants: declared
   * `relationshipGrantable`, and that declaration accepted by an administrator. */
  "not-relationship-grantable",
  /** A scope of a type the permission's approved declaration does not accept, or longer than a
   * grant's record holds (200 UTF-16 code units). */
  "scope-not-accepted",
  /** No such Account. */
  "account-not-found",
] as const);

export type ModuleRelationshipGrantRefusalReason =
  (typeof MODULE_RELATIONSHIP_GRANT_REFUSAL_REASONS)[number];

export interface ModuleRelationshipGrantRequest {
  /** The Account's id (`EkklesiaUserId`), as Core's account contracts give it. */
  readonly account: string;
  /** One of the module's own permissions. */
  readonly permission: string;
  /** Absent: unscoped. A scope of a type the permission declares (`<type>:<identifier>`). */
  readonly scope?: string;
  readonly sourceRef: string;
}

export type ModuleRelationshipGrantResult =
  | { readonly outcome: "granted"; readonly created: boolean }
  | { readonly outcome: "refused"; readonly reason: ModuleRelationshipGrantRefusalReason }
  | { readonly outcome: "unavailable" };

export interface ModuleRelationshipRevokeRequest {
  readonly sourceRef: string;
  /** Only this permission's grants under the reference. Absent: every one of them. */
  readonly permission?: string;
}

/**
 * `revoked`: how many grants were revoked, each with its record, in `transaction` (0 when none was
 * unrevoked). A revocation is never refused: it succeeds whatever the permission's state or
 * declaration now is.
 */
export type ModuleRelationshipRevokeResult =
  | { readonly outcome: "revoked"; readonly revoked: number }
  | { readonly outcome: "unavailable" };

export interface ModuleRelationshipGrants {
  grant(
    transaction: ModuleDatabaseQueryable,
    request: ModuleRelationshipGrantRequest,
  ): Promise<ModuleRelationshipGrantResult>;
  /**
   * Removing a relationship must not commit while its access stays: unless this returns `revoked`,
   * roll the removal back too (throw from the transaction's callback).
   */
  revoke(
    transaction: ModuleDatabaseQueryable,
    request: ModuleRelationshipRevokeRequest,
  ): Promise<ModuleRelationshipRevokeResult>;
}

export const MODULE_RELATIONSHIP_GRANT_ERROR_CODES = Object.freeze([
  /** The request is malformed: an account, permission, scope, or source reference that is not
   * valid, or a permission outside the module's namespace. */
  "MODULE_RELATIONSHIP_GRANT_REQUEST_INVALID",
  /** `transaction` is not an open, idle, `read committed` read-write transaction of this module's. */
  "MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID",
  /** The grant or its record could not be written, for any reason but a refusal or a lock wait.
   * Nothing of Core's was kept; if that could not be ensured, the transaction can no longer commit. */
  "MODULE_RELATIONSHIP_GRANT_FAILED",
] as const);

export type ModuleRelationshipGrantErrorCode =
  (typeof MODULE_RELATIONSHIP_GRANT_ERROR_CODES)[number];

const relationshipGrantErrorMessages: Readonly<Record<ModuleRelationshipGrantErrorCode, string>> =
  Object.freeze({
    MODULE_RELATIONSHIP_GRANT_FAILED: "The relationship grant could not be completed.",
    MODULE_RELATIONSHIP_GRANT_REQUEST_INVALID: "The relationship grant request is not valid.",
    MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID:
      "The relationship grant needs the module's own open read-committed transaction.",
  });

/**
 * The one error the relationship-grant service throws, sanitized by construction: a stable `code`
 * and a static message, never SQL, a value, a source reference, a cause, or a driver object.
 * Recognize it with `isModuleRelationshipGrantError`, never `instanceof` (ADR 0049).
 */
export class ModuleRelationshipGrantError extends Error {
  readonly code: ModuleRelationshipGrantErrorCode;

  constructor(code: ModuleRelationshipGrantErrorCode) {
    super(relationshipGrantErrorMessages[code]);
    this.name = "ModuleRelationshipGrantError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export function isModuleRelationshipGrantError(
  value: unknown,
): value is Pick<ModuleRelationshipGrantError, "code" | "message" | "name"> {
  if (!(value instanceof Error) || value.name !== "ModuleRelationshipGrantError") {
    return false;
  }
  const { code } = value as { code?: unknown };
  return (
    typeof code === "string" &&
    (MODULE_RELATIONSHIP_GRANT_ERROR_CODES as readonly string[]).includes(code)
  );
}
