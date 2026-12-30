import type { PermissionBaseline } from "@ekklesia/contracts";
import { asc, eq, sql } from "drizzle-orm";
import {
  type StartupReconciliation,
  type StartupReconciliationGuard,
  startStartupReconciliation,
} from "../audit/startup-reconciliation.js";
import {
  appendSecurityAuditRecord,
  type SecurityAuditActor,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import { scopeTypeOwner } from "./holders.js";
import { recordInstalledScopeTypes } from "./installed-scope-types.js";
import { CORE_ANY_SCOPE_TYPE_PERMISSIONS } from "./permissions.js";
import { ekklesiaCorePermissionRecord } from "./schema.js";

/**
 * Permission records (ADR 0076 §11, ADR 0087 §1–§3): one per permission Core has ever registered,
 * with its state, its last approved declaration, and a pending one awaiting review. Every API start
 * compares the discovered registry with them: what is new before its modules start, and the rest once
 * they all have (ADR 0143 §6). Nothing reads them for an authorization decision yet
 * (task 16); the review actions are task 17's.
 */

export type PermissionRecordState = "active" | "dormant" | "pending_review";

/** The parts of a declaration a record keeps. Only the first three decide access. */
export interface PermissionDeclarationSnapshot {
  readonly baseline: PermissionBaseline;
  /** Sorted and unique. */
  readonly scopes: readonly string[];
  /** Sorted and unique. */
  readonly implies: readonly string[];
  readonly description: string;
  /** The declaring module's version, or null for Core's own permissions. */
  readonly moduleVersion: string | null;
  /**
   * Whether the owning module may create relationship grants of it (ADR 0076 §4, ADR 0096 §7).
   * Only `true` allows it: a missing value is false, so nothing is approved by absence.
   */
  readonly relationshipGrantable?: boolean;
}

/** A declaration's relationship-grant flag, read fail-closed: only exactly `true` is true. */
export function relationshipGrantableOf(declaration: PermissionDeclarationSnapshot): boolean {
  return declaration.relationshipGrantable === true;
}

export interface PermissionRecord {
  readonly permissionId: string;
  /** The declaring module, or null for Core's own permissions. */
  readonly moduleId: string | null;
  readonly state: PermissionRecordState;
  readonly approved: PermissionDeclarationSnapshot;
  readonly pending: PermissionDeclarationSnapshot | null;
}

/** One permission as this start's registry declares it. */
export interface ObservedPermission {
  readonly permissionId: string;
  readonly moduleId: string | null;
  readonly declaration: PermissionDeclarationSnapshot;
}

export type PermissionRecordAction =
  | "permission.registered"
  | "permission.dormant"
  | "permission.returned"
  | "permission.declaration.expanded"
  | "permission.declaration.narrowed"
  | "permission.pending.refreshed";

export interface PermissionRecordChange {
  readonly permissionId: string;
  /** The record as it must be written, or as it stays. */
  readonly record: PermissionRecord;
  /** Whether a record is created rather than updated. */
  readonly created: boolean;
  /** In the order they are written. A mixed change records a narrowing, then an expansion. */
  readonly actions: readonly {
    readonly action: PermissionRecordAction;
    readonly pendingCleared?: boolean;
  }[];
}

const baselineRank: Readonly<Record<PermissionBaseline, number>> = Object.freeze({
  authenticated: 1,
  public: 0,
  restricted: 2,
});

/** Sorted and unique, so declarations compare by content. */
export function normalizedSet(values: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(values)].sort());
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function subset(inner: readonly string[], outer: readonly string[]): boolean {
  const set = new Set(outer);
  return inner.every((value) => set.has(value));
}

/** Whether two declarations decide access the same way: baseline, scope types, and `implies`. */
export function sameDeclaration(
  left: PermissionDeclarationSnapshot,
  right: PermissionDeclarationSnapshot,
): boolean {
  return (
    left.baseline === right.baseline &&
    sameList(left.scopes, right.scopes) &&
    sameList(left.implies, right.implies) &&
    relationshipGrantableOf(left) === relationshipGrantableOf(right)
  );
}

/**
 * Whether two declarations also read the same: their description and module version. Never part of
 * an authorization decision, but a review shows them (ADR 0076 §11), so a pending declaration is
 * kept current in them (ADR 0087 §2).
 */
export function sameDescription(
  left: PermissionDeclarationSnapshot,
  right: PermissionDeclarationSnapshot,
): boolean {
  return left.description === right.description && left.moduleVersion === right.moduleVersion;
}

/** Whether `next` gives nothing `approved` does not: no looser baseline, nothing added, and no
 * relationship grants unless already approved. */
export function noWiderThan(
  next: PermissionDeclarationSnapshot,
  approved: PermissionDeclarationSnapshot,
): boolean {
  return (
    baselineRank[next.baseline] >= baselineRank[approved.baseline] &&
    subset(next.scopes, approved.scopes) &&
    subset(next.implies, approved.implies) &&
    (!relationshipGrantableOf(next) || relationshipGrantableOf(approved))
  );
}

/**
 * What two declarations have in common (ADR 0087 §2): the stricter baseline, and the scope types and
 * `implies` targets in both. Applied at once, because it only removes access.
 */
function common(
  approved: PermissionDeclarationSnapshot,
  next: PermissionDeclarationSnapshot,
): PermissionDeclarationSnapshot {
  const nextScopes = new Set(next.scopes);
  const nextImplies = new Set(next.implies);
  return Object.freeze({
    baseline:
      baselineRank[next.baseline] >= baselineRank[approved.baseline]
        ? next.baseline
        : approved.baseline,
    description: next.description,
    implies: Object.freeze(approved.implies.filter((value) => nextImplies.has(value))),
    moduleVersion: next.moduleVersion,
    relationshipGrantable: relationshipGrantableOf(approved) && relationshipGrantableOf(next),
    scopes: Object.freeze(approved.scopes.filter((value) => nextScopes.has(value))),
  });
}

function record(
  base: Pick<PermissionRecord, "permissionId" | "moduleId">,
  state: PermissionRecordState,
  approved: PermissionDeclarationSnapshot,
  pending: PermissionDeclarationSnapshot | null,
): PermissionRecord {
  return Object.freeze({
    approved,
    moduleId: base.moduleId,
    pending,
    permissionId: base.permissionId,
    state,
  });
}

export interface DiffPermissionRecordsOptions {
  /**
   * The scope types at which a live source of the two management permissions exists, revived the
   * moment a type is approved (ADR 0095 §3). A new permission never approves such a type by itself.
   */
  readonly managedScopeTypes?: ReadonlySet<string>;
}

/**
 * The scope types a **new** permission may not approve by itself (ADR 0095 §3, review of #254): types
 * its own module owns that no active record of the module approves, and at which preserved management
 * exists. Approving one would revive that management with no review. A type no preserved management
 * sits at is approved at once, as any new permission's declaration is.
 *
 * `existing` is every other record as this comparison leaves it, so the answer does not depend on the
 * order permissions are compared in, and a type whose only active approver stops approving it in this
 * same start is held (fail closed).
 */
function heldScopeTypes(
  seen: ObservedPermission,
  existing: readonly PermissionRecord[],
  managed: ReadonlySet<string>,
): readonly string[] {
  const moduleId = seen.moduleId;
  if (moduleId === null) return [];
  const approvedActive = new Set<string>();
  for (const row of existing) {
    if (row.moduleId !== moduleId || row.state !== "active") continue;
    for (const type of row.approved.scopes) approvedActive.add(type);
  }
  return seen.declaration.scopes.filter(
    (type) => scopeTypeOwner(type) === moduleId && !approvedActive.has(type) && managed.has(type),
  );
}

/**
 * The startup comparison (ADR 0087 §2's table), pure: what changes, in permission-id order. A
 * permission whose record needs no change is absent.
 *
 * A new permission is recorded `active`, as ADR 0076 §11 says, except that a scope type it would be
 * the first to approve, while approving it would revive preserved management, is held as a pending
 * expansion of it (`heldScopeTypes`): approved only by reviewing a returned permission or accepting
 * that expansion, both of which show the restored management (ADR 0095 §3).
 */
export function diffPermissionRecords(
  recorded: readonly PermissionRecord[],
  observed: readonly ObservedPermission[],
  options: DiffPermissionRecordsOptions = {},
): readonly PermissionRecordChange[] {
  const before = new Map(recorded.map((row) => [row.permissionId, row]));
  const now = new Map(observed.map((permission) => [permission.permissionId, permission]));
  const changes: PermissionRecordChange[] = [];
  const created: ObservedPermission[] = [];
  const ids = [...new Set([...before.keys(), ...now.keys()])].sort();
  for (const permissionId of ids) {
    const row = before.get(permissionId);
    const seen = now.get(permissionId);
    if (row === undefined) {
      if (seen === undefined) {
        continue;
      }
      // Decided once every existing record's change is known.
      created.push(seen);
      continue;
    }
    if (seen === undefined) {
      if (row.state === "dormant") {
        continue;
      }
      changes.push(
        Object.freeze({
          actions: Object.freeze([{ action: "permission.dormant" as const }]),
          created: false,
          permissionId,
          record: record(row, "dormant", row.approved, null),
        }),
      );
      continue;
    }
    const next = seen.declaration;
    if (row.state === "dormant") {
      changes.push(
        Object.freeze({
          actions: Object.freeze([{ action: "permission.returned" as const }]),
          created: false,
          permissionId,
          record: record(row, "pending_review", row.approved, next),
        }),
      );
      continue;
    }
    if (row.state === "pending_review") {
      // What waits for review is always what is installed now. A new meaning is a return of its
      // own; the same meaning in a new module version or description is a refresh. Neither
      // reactivates anything.
      if (row.pending !== null && sameDeclaration(row.pending, next)) {
        if (sameDescription(row.pending, next)) {
          continue;
        }
        changes.push(
          Object.freeze({
            actions: Object.freeze([{ action: "permission.pending.refreshed" as const }]),
            created: false,
            permissionId,
            record: record(row, "pending_review", row.approved, next),
          }),
        );
        continue;
      }
      changes.push(
        Object.freeze({
          actions: Object.freeze([{ action: "permission.returned" as const }]),
          created: false,
          permissionId,
          record: record(row, "pending_review", row.approved, next),
        }),
      );
      continue;
    }
    // Active: a narrowing applies at once; anything wider waits, whole, for review.
    const kept = common(row.approved, next);
    const narrowed = !sameDeclaration(kept, row.approved);
    const approved = narrowed ? kept : row.approved;
    const widened = !noWiderThan(next, row.approved);
    const pendingBefore = row.pending;
    // A pending expansion is always the declaration installed now: a new meaning is recorded as an
    // expansion; the same meaning in a new module version or description, as a refresh.
    const pendingChanged = widened
      ? pendingBefore === null || !sameDeclaration(pendingBefore, next)
      : pendingBefore !== null;
    const pendingRefreshed =
      widened && !pendingChanged && pendingBefore !== null && !sameDescription(pendingBefore, next);
    const pending = widened ? (pendingChanged || pendingRefreshed ? next : pendingBefore) : null;
    const actions: { action: PermissionRecordAction; pendingCleared?: boolean }[] = [];
    const pendingCleared = !widened && pendingBefore !== null;
    if (narrowed || pendingCleared) {
      actions.push({ action: "permission.declaration.narrowed", pendingCleared });
    }
    if (widened && pendingChanged) {
      actions.push({ action: "permission.declaration.expanded" });
    }
    if (pendingRefreshed) {
      actions.push({ action: "permission.pending.refreshed" });
    }
    if (actions.length === 0) {
      continue;
    }
    changes.push(
      Object.freeze({
        actions: Object.freeze(actions.map((entry) => Object.freeze(entry))),
        created: false,
        permissionId,
        record: record(row, "active", approved, pending),
      }),
    );
  }
  if (created.length > 0) {
    const changed = new Map(changes.map((change) => [change.permissionId, change.record]));
    const existing = recorded.map((row) => changed.get(row.permissionId) ?? row);
    const managed = options.managedScopeTypes ?? new Set<string>();
    for (const seen of created) {
      const held = new Set(heldScopeTypes(seen, existing, managed));
      // A new permission's relationship-grant flag is never approved by its registration: it waits
      // for an administrator's acceptance, which shows it first (ADR 0096 §7, the maintainer's
      // choice). The rest of its declaration is approved at once, as ADR 0076 §11 requires.
      const flagHeld = relationshipGrantableOf(seen.declaration);
      if (held.size === 0 && !flagHeld) {
        changes.push(
          Object.freeze({
            actions: Object.freeze([{ action: "permission.registered" as const }]),
            created: true,
            permissionId: seen.permissionId,
            record: record(seen, "active", seen.declaration, null),
          }),
        );
        continue;
      }
      const approved = Object.freeze({
        ...seen.declaration,
        relationshipGrantable: false,
        scopes: Object.freeze(seen.declaration.scopes.filter((type) => !held.has(type))),
      });
      changes.push(
        Object.freeze({
          actions: Object.freeze([
            { action: "permission.registered" as const },
            { action: "permission.declaration.expanded" as const },
          ]),
          created: true,
          permissionId: seen.permissionId,
          record: record(seen, "active", approved, seen.declaration),
        }),
      );
    }
    changes.sort((left, right) =>
      left.permissionId < right.permissionId ? -1 : left.permissionId > right.permissionId ? 1 : 0,
    );
  }
  return Object.freeze(changes);
}

/**
 * The scope types at which a live source of the two management permissions exists (a grant, or an
 * assignment of a role listing one), revived the moment its type is approved. Archived roles and
 * deactivated Accounts included: unarchiving or reactivating would revive them too.
 */
export async function readManagedScopeTypes(
  tx: Pick<AuthorizationDrizzleDatabase, "execute">,
): Promise<ReadonlySet<string>> {
  const management = JSON.stringify([...CORE_ANY_SCOPE_TYPE_PERMISSIONS]);
  const result = await tx.execute(sql`
    WITH management AS (
      SELECT jsonb_array_elements_text(${management}::jsonb) AS permission_id
    )
    SELECT DISTINCT split_part(g.scope, ':', 1) AS scope_type
      FROM ekklesia_core_grant AS g
     WHERE g.scope IS NOT NULL AND g.revoked_at IS NULL
       AND (g.expires_at IS NULL OR g.expires_at > now())
       AND g.permission_id IN (SELECT permission_id FROM management)
    UNION
    SELECT DISTINCT split_part(a.scope, ':', 1)
      FROM ekklesia_core_role_assignment AS a
     WHERE a.scope IS NOT NULL AND a.revoked_at IS NULL
       AND (a.expires_at IS NULL OR a.expires_at > now())
       AND EXISTS (SELECT 1 FROM ekklesia_core_role_permission AS rp
                    WHERE rp.role_id = a.role_id
                      AND rp.permission_id IN (SELECT permission_id FROM management))`);
  return new Set(
    (result.rows as { readonly scope_type?: unknown }[]).flatMap((row) =>
      typeof row.scope_type === "string" ? [row.scope_type] : [],
    ),
  );
}

/**
 * The compatibility facts of one reactivation (ADR 0076 §11): enumerations, counts, and booleans,
 * never a description or a scope type. The operator's output shows them all; the
 * `permission.reactivate` record carries those no other can be derived from (ADR 0089).
 */
export interface PermissionReactivationFacts {
  readonly fromState: "dormant" | "pending_review";
  readonly approvedBaseline: PermissionBaseline;
  readonly currentBaseline: PermissionBaseline;
  readonly activeBaseline: PermissionBaseline;
  /** Scope types approved and still declared: what the permission keeps. */
  readonly scopesKept: number;
  /** Approved, and no longer declared: dropped at once. */
  readonly scopesDropped: number;
  /** Declared now, never approved: left pending, as an expansion. */
  readonly scopesPending: number;
  readonly impliesKept: number;
  readonly impliesDropped: number;
  readonly impliesPending: number;
  /** The approved declaration allowed relationship grants, and what is declared now does not:
   * dropped at once, the grants kept and giving nothing (ADR 0096 §7). */
  readonly relationshipGrantsDropped: boolean;
  /** Declared now, never approved: left pending. A reactivation never approves it. */
  readonly relationshipGrantsPending: boolean;
  /** Whether the approved declaration narrowed. */
  readonly narrowed: boolean;
  /** Whether what is declared now still adds anything, left pending for review. */
  readonly expansionPending: boolean;
  /** Whether the description installed now differs from the approved one. */
  readonly descriptionChanged: boolean;
}

/**
 * What the host operator's recovery (ADR 0087 §8, ADR 0089) does to one permission. Only
 * `reactivate` changes anything.
 */
export type PermissionReactivationPlan =
  | {
      readonly kind: "reactivate";
      readonly permissionId: string;
      readonly before: PermissionRecord;
      readonly after: PermissionRecord;
      readonly current: PermissionDeclarationSnapshot;
      readonly facts: PermissionReactivationFacts;
    }
  /** Already active. An expansion pending on it is accepted only by the host operator's
   * `permissions:accept-expansion` (ADR 0093). */
  | {
      readonly kind: "already-active";
      readonly permissionId: string;
      readonly expansionPending: boolean;
    }
  /** Recorded, but not declared by the current registry: it stays as it is. */
  | {
      readonly kind: "not-registered";
      readonly permissionId: string;
      readonly state: PermissionRecordState;
    }
  /** Declared, with no record yet: the next API start records it `active`. */
  | { readonly kind: "not-recorded"; readonly permissionId: string }
  /** Neither recorded nor declared. */
  | { readonly kind: "unknown"; readonly permissionId: string }
  /** Declared now by another owner than its record's. Permission ids are namespaced by their
   * module, so this cannot happen through discovery; it is refused rather than reconciled. */
  | { readonly kind: "owner-changed"; readonly permissionId: string };

function missing(values: readonly string[], from: readonly string[]): number {
  const present = new Set(from);
  return values.filter((value) => !present.has(value)).length;
}

/**
 * The host operator's recovery of one permission (ADR 0087 §8), pure. A `dormant` or
 * `pending_review` record the current registry declares becomes `active` under what its approved
 * and its current declarations have in common, by the startup comparison's own rule for a mixed
 * change (§2): the approved declaration narrows to that common part, or stays exactly as approved
 * when nothing narrows. Whatever the current declaration adds stays pending, as an expansion. The
 * result is a fixed point of `diffPermissionRecords` with the same registry, so a start straight
 * afterwards writes nothing.
 */
export function planPermissionReactivation(
  permissionId: string,
  recorded: PermissionRecord | undefined,
  observed: ObservedPermission | undefined,
): PermissionReactivationPlan {
  if (recorded === undefined) {
    return Object.freeze(
      observed === undefined
        ? { kind: "unknown" as const, permissionId }
        : { kind: "not-recorded" as const, permissionId },
    );
  }
  if (observed === undefined) {
    return Object.freeze({ kind: "not-registered" as const, permissionId, state: recorded.state });
  }
  if (observed.moduleId !== recorded.moduleId) {
    return Object.freeze({ kind: "owner-changed" as const, permissionId });
  }
  if (recorded.state === "active") {
    return Object.freeze({
      expansionPending: recorded.pending !== null,
      kind: "already-active" as const,
      permissionId,
    });
  }
  const current = observed.declaration;
  const kept = common(recorded.approved, current);
  const narrowed = !sameDeclaration(kept, recorded.approved);
  const approved = narrowed ? kept : recorded.approved;
  const expansionPending = !noWiderThan(current, approved);
  const after = record(recorded, "active", approved, expansionPending ? current : null);
  return Object.freeze({
    after,
    before: recorded,
    current,
    facts: Object.freeze({
      activeBaseline: approved.baseline,
      approvedBaseline: recorded.approved.baseline,
      currentBaseline: current.baseline,
      descriptionChanged: current.description !== recorded.approved.description,
      expansionPending,
      fromState: recorded.state,
      impliesDropped: missing(recorded.approved.implies, current.implies),
      impliesKept: approved.implies.length,
      impliesPending: missing(current.implies, recorded.approved.implies),
      narrowed,
      relationshipGrantsDropped:
        relationshipGrantableOf(recorded.approved) && !relationshipGrantableOf(current),
      relationshipGrantsPending:
        relationshipGrantableOf(current) && !relationshipGrantableOf(recorded.approved),
      scopesDropped: missing(recorded.approved.scopes, current.scopes),
      scopesKept: approved.scopes.length,
      scopesPending: missing(current.scopes, recorded.approved.scopes),
    }),
    kind: "reactivate" as const,
    permissionId,
  });
}

/** Every record, in permission-id order. */
export async function readPermissionRecords(
  db: Pick<AuthorizationDrizzleDatabase, "select">,
): Promise<readonly PermissionRecord[]> {
  const rows = await db
    .select()
    .from(ekklesiaCorePermissionRecord)
    .orderBy(asc(ekklesiaCorePermissionRecord.permissionId));
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        approved: Object.freeze({
          baseline: row.approvedBaseline as PermissionBaseline,
          description: row.approvedDescription,
          implies: normalizedSet(row.approvedImplies),
          moduleVersion: row.approvedModuleVersion,
          relationshipGrantable: row.approvedRelationshipGrantable === true,
          scopes: normalizedSet(row.approvedScopes),
        }),
        moduleId: row.moduleId,
        pending:
          row.pendingBaseline === null
            ? null
            : Object.freeze({
                baseline: row.pendingBaseline as PermissionBaseline,
                description: row.pendingDescription ?? "",
                implies: normalizedSet(row.pendingImplies ?? []),
                moduleVersion: row.pendingModuleVersion,
                // An earlier release leaves it null on a pending declaration: false (ADR 0096 §7).
                relationshipGrantable: row.pendingRelationshipGrantable === true,
                scopes: normalizedSet(row.pendingScopes ?? []),
              }),
        permissionId: row.permissionId,
        state: row.state as PermissionRecordState,
      }),
    ),
  );
}

function columns(change: PermissionRecordChange) {
  const { approved, pending } = change.record;
  return {
    approvedBaseline: approved.baseline,
    approvedDescription: approved.description,
    approvedImplies: [...approved.implies],
    approvedModuleVersion: change.record.moduleId === null ? null : approved.moduleVersion,
    approvedScopes: [...approved.scopes],
    approvedRelationshipGrantable: relationshipGrantableOf(approved),
    moduleId: change.record.moduleId,
    pendingBaseline: pending?.baseline ?? null,
    pendingDescription: pending?.description ?? null,
    pendingImplies: pending === null ? null : [...pending.implies],
    pendingModuleVersion: change.record.moduleId === null ? null : (pending?.moduleVersion ?? null),
    pendingScopes: pending === null ? null : [...pending.scopes],
    pendingRelationshipGrantable: pending === null ? null : relationshipGrantableOf(pending),
    state: change.record.state,
  };
}

export interface ReconcilePermissionRecordsInput {
  readonly actor: SecurityAuditActor;
  readonly audit?: SecurityAuditRequestContext;
  readonly observed: readonly ObservedPermission[];
  /**
   * The scope types the installed modules declare, written with the records, `onlyNew` or not: a
   * module's relationship grant is checked against both in the database (ADR 0153 §4). A comparison
   * without them leaves them as they are.
   */
  readonly installedScopeTypes?: ReadonlySet<string>;
  /**
   * Writes only the permissions there was no record of. A start does this before its modules start:
   * one may need its new permission then, and what else changed takes access away, which a start that
   * fails must not do (ADR 0143 §6).
   */
  readonly onlyNew?: boolean;
}

function samePermissionRecords(
  left: readonly PermissionRecord[],
  right: readonly PermissionRecord[],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * The comparison, written: under a `SHARE ROW EXCLUSIVE` lock on the record table, read, compare,
 * write each changed record and its audit records, in one transaction (ADR 0087 §3). With
 * `guard.expected`, a record table that changed since then means another instance reconciled:
 * nothing is written.
 */
async function reconcileUnderLock(
  db: AuthorizationDrizzleDatabase,
  input: ReconcilePermissionRecordsInput,
  guard: Partial<StartupReconciliationGuard<readonly PermissionRecord[]>>,
): Promise<readonly PermissionRecordChange[] | "superseded"> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE "ekklesia_core_permission_record" IN SHARE ROW EXCLUSIVE MODE`);
    const recorded = await readPermissionRecords(tx);
    guard.onRead?.(recorded);
    if (guard.expected !== undefined && !samePermissionRecords(guard.expected, recorded)) {
      return "superseded";
    }
    if (input.installedScopeTypes !== undefined) {
      await recordInstalledScopeTypes(tx, input.installedScopeTypes);
    }
    const changes = diffPermissionRecords(recorded, input.observed, {
      managedScopeTypes: await readManagedScopeTypes(tx),
    }).filter((change) => change.created || input.onlyNew !== true);
    for (const change of changes) {
      const values = columns(change);
      const stateChanged =
        change.created ||
        recorded.find((row) => row.permissionId === change.permissionId)?.state !==
          change.record.state;
      if (change.created) {
        await tx
          .insert(ekklesiaCorePermissionRecord)
          .values({ ...values, permissionId: change.permissionId });
      } else {
        await tx
          .update(ekklesiaCorePermissionRecord)
          .set({
            ...values,
            ...(stateChanged ? { stateChangedAt: sql`now()` } : {}),
            updatedAt: sql`now()`,
          })
          .where(eq(ekklesiaCorePermissionRecord.permissionId, change.permissionId));
      }
      for (const entry of change.actions) {
        await appendSecurityAuditRecord(tx, {
          action: entry.action,
          actor: input.actor,
          ...securityAuditContextFields(input.audit),
          metadata: {
            ...(change.record.moduleId === null ? {} : { moduleId: change.record.moduleId }),
            ...(entry.pendingCleared === undefined ? {} : { pendingCleared: entry.pendingCleared }),
          },
          permissionId: change.permissionId,
          targetId: change.permissionId,
        });
      }
    }
    return changes;
  });
}

/** The comparison once, unguarded, as a start's first attempt is. For tests and tooling. */
export async function reconcilePermissionRecords(
  db: AuthorizationDrizzleDatabase,
  input: ReconcilePermissionRecordsInput,
): Promise<readonly PermissionRecordChange[]> {
  const result = await reconcileUnderLock(db, input, {});
  return result === "superseded" ? Object.freeze([]) : result;
}

export interface StartPermissionRecordReconciliationOptions {
  readonly db: AuthorizationDrizzleDatabase;
  readonly input: ReconcilePermissionRecordsInput;
  /** Sanitized lines only: no error text, no value (the platform's logging rule). */
  readonly log: (line: string) => void;
  readonly delaysMs?: readonly number[];
}

/**
 * Records this start's comparison (ADR 0087 §3), retrying while it cannot, with the startup
 * reconciliation loop the module inventory uses. A start whose records cannot be written continues:
 * safe only while nothing reads them for authorization (task 16 must deny a permission with no
 * record).
 */
export async function startPermissionRecordReconciliation(
  options: StartPermissionRecordReconciliationOptions,
): Promise<StartupReconciliation> {
  return startStartupReconciliation<readonly PermissionRecord[]>({
    attempt: async (guard) => {
      const result = await reconcileUnderLock(options.db, options.input, guard);
      return result === "superseded" ? "superseded" : "recorded";
    },
    ...(options.delaysMs === undefined ? {} : { delaysMs: options.delaysMs }),
    log: options.log,
    messages: {
      failed:
        "The permission records could not be compared with the registry; startup continues and the API retries. Until then, a permission that went missing or returned is not recorded (ADR 0087).",
      recordedAfter: (failures) =>
        `The permission records were compared with the registry after ${failures} failed attempt${failures === 1 ? "" : "s"} (ADR 0087).`,
      superseded:
        "The permission records were compared by another API instance; this instance stops retrying its own comparison (ADR 0087).",
    },
  });
}
