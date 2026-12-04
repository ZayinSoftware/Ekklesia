import type { AuthorizationScope, PermissionId } from "@ekklesia/contracts";
import { acceptsScopeType, type ScopeTypeAcceptance } from "./permissions.js";
import type { AuthorizationPermissionRecordFact } from "./ports.js";

/** No declared scope types: the default, under which no permission accepts one it does not name. */
export const NO_DECLARED_SCOPE_TYPES: ReadonlySet<string> = Object.freeze(new Set<string>());

/** The default acceptance: no management scope type, and no inventory to check owners against. */
export const NO_SCOPE_TYPE_ACCEPTANCE: ScopeTypeAcceptance = Object.freeze({
  management: NO_DECLARED_SCOPE_TYPES,
});

/** A scope type's owner: its namespace, the module id before its first `.` (module ids have none). */
export function scopeTypeOwner(scopeType: string): string {
  const at = scopeType.indexOf(".");
  return at < 0 ? "" : scopeType.slice(0, at);
}

/**
 * The scope types that have been **reviewed** (ADR 0095 §3): approved by an `active` permission record
 * of the module that owns them. A removed module's records are `dormant`, and a returned one's wait
 * for review, so neither's scope types are here until an administrator's review makes a record active
 * again. Pure.
 */
export function reviewedScopeTypesOf(
  records: Iterable<AuthorizationPermissionRecordFact>,
): ReadonlySet<string> {
  const reviewed = new Set<string>();
  for (const record of records) {
    if (record.state !== "active" || record.moduleId === null) continue;
    for (const type of record.approvedScopes) {
      if (scopeTypeOwner(type) === record.moduleId) reviewed.add(type);
    }
  }
  return reviewed;
}

/**
 * The scope types the two management permissions accept **now** (ADR 0095 §3): declared by a running
 * module, and reviewed. Accepting a type confers nothing: a source at a scope of it is still needed.
 */
export function managementScopeTypes(
  declared: ReadonlySet<string>,
  reviewed: Iterable<string>,
): ReadonlySet<string> {
  if (declared.size === 0) return NO_DECLARED_SCOPE_TYPES;
  const accepted = new Set<string>();
  for (const type of reviewed) {
    if (declared.has(type)) accepted.add(type);
  }
  return accepted;
}

/**
 * Implication as the evaluator reads it (ADR 0076 §2, §11; ADR 0090), shared with the administrator's
 * review (ADR 0093), so the review's counts and a decision cannot disagree about who holds what.
 * Internal: not part of the package's public surface.
 */

/** A scope's type: what precedes its first `:` (ADR 0076 §1). A scope with no `:`, which the
 * contracts allow, has no type, so no declaration accepts it and it never matches (ADR 0090 §2). */
export function scopeType(scope: AuthorizationScope): string {
  const at = scope.indexOf(":");
  return at < 0 ? "" : scope.slice(0, at);
}

/**
 * The permissions whose holding yields `target` at scopes of type `type` (or at any scope when
 * `type` is undefined), each with the permission it is held through: `target` itself, and every
 * active record that implies it, directly or through other active records, by their **approved**
 * declarations only (ADR 0076 §2, §11). For a scope type, every permission on the path must accept
 * it (`acceptsScopeType`): by its approved declaration while an installed module owns the type, or,
 * for the two management permissions, as `acceptance.management` says (ADR 0095 §3). Only the
 * target's owner's records are read, so implication never leaves a namespace. Cycle-safe and
 * bounded by the records read.
 */
export function holdersOf(
  target: AuthorizationPermissionRecordFact,
  records: ReadonlyMap<string, AuthorizationPermissionRecordFact>,
  type: string | undefined,
  /** Explanation of a suspended target (ADR 0092): only its own **state** is set aside. Its
   * approved scope types still apply, and every record on the path to it must be active and accept
   * the scope type, exactly as for a decision. */
  targetSuspended = false,
  /** The review's question of what is preserved (ADR 0093): every record's state is set aside, so
   * a path through a suspended permission is found too. Never for a decision. */
  everyState = false,
  /** The scope types that count (`ScopeTypeAcceptance`). Every caller passes the same sets; by
   * default the management permissions accept none, and owners are not checked. */
  acceptance: ScopeTypeAcceptance = NO_SCOPE_TYPE_ACCEPTANCE,
): ReadonlyMap<string, PermissionId | undefined> {
  const accepts = (record: AuthorizationPermissionRecordFact, isTarget = false) =>
    (everyState || record.state === "active" || (isTarget && targetSuspended)) &&
    (type === undefined ||
      acceptsScopeType(record.permissionId, record.approvedScopes, type, acceptance));
  const holders = new Map<string, PermissionId | undefined>();
  if (!accepts(target, true)) {
    return holders;
  }
  holders.set(target.permissionId, undefined);
  const queue: string[] = [target.permissionId];
  while (queue.length > 0) {
    const implied = queue.shift() as string;
    for (const record of records.values()) {
      if (
        !holders.has(record.permissionId) &&
        record.moduleId === target.moduleId &&
        accepts(record) &&
        record.approvedImplies.includes(implied)
      ) {
        holders.set(record.permissionId, record.permissionId);
        queue.push(record.permissionId);
      }
    }
  }
  return holders;
}
