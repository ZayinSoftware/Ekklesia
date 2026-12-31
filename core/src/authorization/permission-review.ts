import type { EkklesiaUserId, PermissionBaseline, PermissionId } from "@ekklesia/contracts";
import { isNull } from "drizzle-orm";
import {
  appendSecurityAuditRecord,
  type SecurityAuditRequestContext,
  securityAuditContextFields,
} from "../audit/writer.js";
import type { AuthorizationDrizzleDatabase } from "./database.js";
import { yieldClosure } from "./delegation.js";
import {
  type ManagementRestoration,
  managementRestorationOf,
  readManagementSources,
  restoredManagementScopeTypes,
  withPlannedRecords,
} from "./management-restoration.js";
import {
  concernsAnybody,
  declarationUnderReview,
  type HolderFacts,
  type ModuleHolders,
  moduleHolders,
  type PermissionHolders,
  permissionHolders,
  type ReturningHolders,
  type ReturningModule,
  returningHolders,
} from "./module-holders.js";
import {
  type PermissionImpact,
  type PermissionImpactSource,
  permissionImpact,
  permissionImpactAsks,
  readPermissionImpactSources,
} from "./permission-impact.js";
import {
  noWiderThan,
  type ObservedPermission,
  type PermissionDeclarationSnapshot,
  type PermissionRecord,
  type PermissionRecordState,
  planPermissionReactivation,
  readManagedScopeTypes,
  readPermissionRecords,
  relationshipGrantableOf,
  sameDeclaration,
} from "./permission-records.js";
import { ekklesiaCorePlatformOwner } from "./schema.js";
import { lockPermissionRecords } from "./suspension.js";

/**
 * The administrator's review of permission records (ADR 0076 §11, ADR 0093; Stage 2 plan, task 17c).
 *
 * Over HTTP, a holder of `core.authorization.roles.manage` lists what waits for a decision, reads its
 * compatibility facts, and may keep a suspended permission dormant, which changes nothing and is
 * recorded (`permission.dormant.keep`). The decisions that widen or remove access wholesale
 * (reactivate, start fresh, accept an expansion) are the host operator's commands (ADR 0089, 0093).
 *
 * Facts are authorization metadata and counts: never an Account id, so the review is not a way
 * around `access.inspect` (ADR 0092), and never a raw scope: only valid scope-type ids
 * (`./permission-impact.ts`).
 */

const baselineRank: Readonly<Record<PermissionBaseline, number>> = {
  authenticated: 1,
  public: 0,
  restricted: 2,
};

export interface PermissionDeclarationView {
  readonly baseline: PermissionBaseline;
  readonly scopeTypes: readonly string[];
  readonly implies: readonly string[];
  readonly description: string;
  /** The declaring module's version, or null for Core's own permissions. */
  readonly moduleVersion: string | null;
  /** Whether its module may create relationship grants of it (ADR 0096 §7). */
  readonly relationshipGrantable: boolean;
}

/** How the declaration under review differs from the approved one, every difference flagged. */
export interface PermissionDeclarationChanges {
  readonly baseline: "same" | "looser" | "stricter";
  /** `added` when it would let its module create relationship grants the approved one does not;
   * `removed` the other way round (ADR 0096 §7). */
  readonly relationshipGrantable: "same" | "added" | "removed";
  readonly scopeTypesAdded: readonly string[];
  readonly scopeTypesRemoved: readonly string[];
  readonly impliesAdded: readonly string[];
  readonly impliesRemoved: readonly string[];
  readonly descriptionChanged: boolean;
}

export type PermissionReviewKind =
  /** Its module was removed, or a version no longer declares it. */
  | "dormant"
  /** It was dormant and is declared again: waiting for a decision. */
  | "returned"
  /** Active, with a wider declaration waiting to be accepted. */
  | "expansion";

export type PermissionHostAction = "reactivate" | "start-fresh" | "accept-expansion";

export interface PermissionReviewItem {
  readonly permission: PermissionId;
  /** The owning module, or null for Core. */
  readonly moduleId: string | null;
  readonly kind: PermissionReviewKind;
  readonly state: PermissionRecordState;
  /** Whether the installed software declares it now. */
  readonly registered: boolean;
  readonly approved: PermissionDeclarationView;
  /** What waits to be accepted: the recorded pending declaration, if any. */
  readonly pending: PermissionDeclarationView | null;
  /** What the installed software declares now, if it does. */
  readonly current: PermissionDeclarationView | null;
  /** The approved declaration against the one under review (pending, else current); null when there
   * is nothing to compare it with. */
  readonly changes: PermissionDeclarationChanges | null;
  /** Who would hold it once active under the declaration the decision under review leaves
   * approved: the pending one for an expansion, what reactivation would approve for a suspended
   * permission the software declares, else the approved one. Direct and implied holders, what is
   * preserved but would not count, and baseline access apart, in counts (`./permission-impact.ts`). */
  readonly affects: PermissionImpact;
  /**
   * Core management authority this decision would restore, apart from the permission's own holders
   * (ADR 0095 §3): the scope types its approval newly makes acceptable to `roles.assign` and
   * `grants.manage`, and the preserved sources of them there, in counts, judged with the installed
   * modules' types. Reactivating or starting it fresh restore the same.
   */
  readonly managementRestored: ManagementRestoration;
  /** Permissions whose approved declaration implies it: their holders hold it whenever it is
   * active, so starting it fresh is refused while there are any (ADR 0093). */
  readonly impliedBy: readonly PermissionId[];
  /** Scope types it or its holders use that no installed module declares any longer. Valid
   * scope-type ids only: a scope with no valid type is counted in `affects.untypedScopes`. */
  readonly scopeTypesWithoutOwner: readonly string[];
  /** The host operator's commands that would act on it now (ADR 0089, 0093). */
  readonly hostActions: readonly PermissionHostAction[];
}

export type PermissionReviewErrorCode =
  | "PERMISSION_REVIEW_NOT_FOUND"
  /** Keep dormant: it is not dormant or pending review. */
  | "PERMISSION_REVIEW_NOT_SUSPENDED"
  | "PERMISSION_REVIEW_FAILED";

const messages: Record<PermissionReviewErrorCode, string> = {
  PERMISSION_REVIEW_FAILED: "The permission review could not be read or recorded.",
  PERMISSION_REVIEW_NOT_FOUND: "No permission record waits for review under that id.",
  PERMISSION_REVIEW_NOT_SUSPENDED:
    "That permission is not dormant or pending review, so it cannot be kept dormant.",
};

export class PermissionReviewError extends Error {
  readonly code: PermissionReviewErrorCode;

  constructor(code: PermissionReviewErrorCode) {
    super(messages[code]);
    this.name = "PermissionReviewError";
    this.code = code;
    this.stack = `${this.name}: ${this.message}`;
    Object.freeze(this);
  }
}

export interface PermissionReview {
  /**
   * What waits for somebody, in permission-id order: every wider declaration, and a suspended
   * permission while its module is installed and it would give access to anyone (ADR 0143 §8).
   */
  list(): Promise<readonly PermissionReviewItem[]>;
  /** One record's facts; `undefined` when it does not wait for a decision. */
  get(permission: PermissionId): Promise<PermissionReviewItem | undefined>;
  /** For each installed module, by id: who can use it now (ADR 0143 §8). One without a permission on
   * record isn't in the answer. */
  moduleHolders(): Promise<ReadonlyMap<string, ModuleHolders>>;
  /** Who has each active permission of these modules now. */
  permissionHolders(moduleIds: readonly string[]): Promise<ReadonlyMap<string, PermissionHolders>>;
  /** For each of these modules that aren't installed: who can use it once it is. One that has nothing
   * suspended isn't in the answer. */
  returningHolders(
    modules: ReadonlyMap<string, ReturningModule>,
  ): Promise<ReadonlyMap<string, ReturningHolders>>;
  /** Keep a suspended permission dormant: nothing changes; the decision is recorded. */
  keepDormant(input: {
    readonly permission: PermissionId;
    readonly reviewer: EkklesiaUserId;
    readonly audit?: SecurityAuditRequestContext;
  }): Promise<PermissionReviewItem>;
}

export interface CreatePermissionReviewOptions {
  readonly db: AuthorizationDrizzleDatabase;
  /** The installed software's declarations (`composeObservedPermissions`), as the start read them. */
  readonly observed: readonly ObservedPermission[];
  /** The installed modules, enabled or not: also those that declare no permission. */
  readonly installedModules: ReadonlySet<string>;
  /** Scope types the installed modules declare (manifest version 10). */
  readonly scopeTypeOwners: ReadonlySet<string>;
  /** The scope types the **running** modules declare (ADR 0095 §3), as the evaluator is given them,
   * for the two management permissions' scoped sources. Empty by default. */
  readonly declaredScopeTypes?: ReadonlySet<string>;
}

function view(snapshot: PermissionDeclarationSnapshot): PermissionDeclarationView {
  return Object.freeze({
    baseline: snapshot.baseline,
    description: snapshot.description,
    implies: Object.freeze([...snapshot.implies]),
    moduleVersion: snapshot.moduleVersion,
    relationshipGrantable: relationshipGrantableOf(snapshot),
    scopeTypes: Object.freeze([...snapshot.scopes]),
  });
}

function minus(left: readonly string[], right: readonly string[]): readonly string[] {
  const present = new Set(right);
  return Object.freeze(left.filter((value) => !present.has(value)));
}

function changesOf(
  approved: PermissionDeclarationSnapshot,
  next: PermissionDeclarationSnapshot,
): PermissionDeclarationChanges {
  const from = baselineRank[approved.baseline];
  const to = baselineRank[next.baseline];
  return Object.freeze({
    baseline: to === from ? "same" : to < from ? "looser" : "stricter",
    descriptionChanged: next.description !== approved.description,
    impliesAdded: minus(next.implies, approved.implies),
    impliesRemoved: minus(approved.implies, next.implies),
    relationshipGrantable:
      relationshipGrantableOf(next) === relationshipGrantableOf(approved)
        ? "same"
        : relationshipGrantableOf(next)
          ? "added"
          : "removed",
    scopeTypesAdded: minus(next.scopes, approved.scopes),
    scopeTypesRemoved: minus(approved.scopes, next.scopes),
  });
}

function kindOf(record: PermissionRecord): PermissionReviewKind | undefined {
  if (record.state === "dormant") return "dormant";
  if (record.state === "pending_review") return "returned";
  return record.pending === null ? undefined : "expansion";
}

/**
 * Who may review is the routes' rule (`core.authorization.roles.manage`). Reading is plain: the
 * facts are a snapshot for a person to read. Keeping a permission dormant checks its state under the
 * record table's `SHARE` lock (ADR 0091 §5), in the transaction that writes the record, so it can
 * never be recorded for a permission a start or a recovery has just made active.
 */
export function createPermissionReview(options: CreatePermissionReviewOptions): PermissionReview {
  const declared = new Map(options.observed.map((entry) => [entry.permissionId, entry]));

  /** The record as the decision under review would leave it: what `affects` is judged against. */
  function plannedOf(record: PermissionRecord): PermissionRecord | undefined {
    const kind = kindOf(record);
    if (kind === undefined) return undefined;
    if (kind === "expansion") {
      return record.pending === null
        ? undefined
        : Object.freeze({ ...record, approved: record.pending, pending: null });
    }
    const plan = planPermissionReactivation(
      record.permissionId,
      record,
      declared.get(record.permissionId),
    );
    return plan.kind === "reactivate" ? plan.after : undefined;
  }

  function itemOf(
    record: PermissionRecord,
    records: readonly PermissionRecord[],
    sources: readonly PermissionImpactSource[],
    managementRestored: ManagementRestoration,
  ): PermissionReviewItem | undefined {
    const kind = kindOf(record);
    if (kind === undefined) {
      return undefined;
    }
    const current = declared.get(record.permissionId);
    const currentDeclaration =
      current !== undefined && current.moduleId === record.moduleId ? current.declaration : null;
    const under = record.pending ?? currentDeclaration;
    // What the host command would approve (ADR 0089): computed as the command computes it.
    const reactivation =
      kind === "expansion"
        ? undefined
        : planPermissionReactivation(record.permissionId, record, current);
    const reactivated =
      reactivation?.kind === "reactivate" ? reactivation.after.approved : undefined;
    const impliedBy = records
      .filter(
        (row) =>
          row.permissionId !== record.permissionId &&
          row.moduleId === record.moduleId &&
          row.approved.implies.includes(record.permissionId),
      )
      .map((row) => row.permissionId as PermissionId);
    const { impact, scopeTypes: holderScopeTypes } = permissionImpact(
      record,
      declarationUnderReview(record, current),
      records,
      sources,
      options.declaredScopeTypes,
      options.scopeTypeOwners,
    );
    const scopeTypes = new Set([
      ...record.approved.scopes,
      ...(record.pending?.scopes ?? []),
      ...(currentDeclaration?.scopes ?? []),
      ...holderScopeTypes,
    ]);
    const hostActions: PermissionHostAction[] = [];
    if (reactivated !== undefined) {
      hostActions.push("reactivate");
      // As the command decides it (ADR 0093 §4): implied by nothing, and left restricted.
      if (impliedBy.length === 0 && reactivated.baseline === "restricted") {
        hostActions.push("start-fresh");
      }
    }
    // As the command decides it (ADR 0093 §5): declared exactly as pending, and newly implying
    // nothing suspended or unrecorded through the closure.
    if (
      kind === "expansion" &&
      record.pending !== null &&
      currentDeclaration !== null &&
      !noWiderThan(record.pending, record.approved) &&
      sameDeclaration(currentDeclaration, record.pending)
    ) {
      const states = new Map(records.map((row) => [row.permissionId, row.state]));
      const newlyImplied = minus(record.pending.implies, record.approved.implies);
      const facts = records.map((row) => ({
        approvedBaseline: row.approved.baseline,
        approvedImplies: [...row.approved.implies],
        approvedScopes: [...row.approved.scopes],
        moduleId: row.moduleId,
        permissionId: row.permissionId as PermissionId,
        state: row.state,
      }));
      if (
        yieldClosure(newlyImplied as PermissionId[], facts).every(
          (implied) => states.get(implied) === "active",
        )
      ) {
        hostActions.push("accept-expansion");
      }
    }
    return Object.freeze({
      affects: impact,
      approved: view(record.approved),
      changes: under === null ? null : changesOf(record.approved, under),
      current: currentDeclaration === null ? null : view(currentDeclaration),
      hostActions: Object.freeze(hostActions),
      impliedBy: Object.freeze(impliedBy.sort()),
      kind,
      managementRestored,
      moduleId: record.moduleId,
      pending: record.pending === null ? null : view(record.pending),
      permission: record.permissionId as PermissionId,
      registered: currentDeclaration !== null,
      scopeTypesWithoutOwner: Object.freeze(
        [...scopeTypes].filter((type) => !options.scopeTypeOwners.has(type)).sort(),
      ),
      state: record.state,
    });
  }

  async function read(
    db: Pick<AuthorizationDrizzleDatabase, "select" | "execute">,
    only?: PermissionId,
  ): Promise<readonly PermissionReviewItem[]> {
    const records = await readPermissionRecords(db);
    const waiting = records.filter(
      (row) => kindOf(row) !== undefined && (only === undefined || row.permissionId === only),
    );
    // One statement for every item, so the counts come from one snapshot.
    const sources = await readPermissionImpactSources(db, [
      ...new Set(waiting.flatMap((row) => permissionImpactAsks(row, records))),
    ]);
    // The management each decision would restore: its planned record against the records as they
    // stand, one read for every item's types.
    const restoredTypes = new Map(
      waiting.map((row) => {
        const planned = plannedOf(row);
        return [
          row.permissionId,
          planned === undefined
            ? []
            : restoredManagementScopeTypes(
                records,
                withPlannedRecords(records, [planned]),
                options.scopeTypeOwners,
              ),
        ] as const;
      }),
    );
    const managementRows = await readManagementSources(db, [
      ...new Set([...restoredTypes.values()].flat()),
    ]);
    return Object.freeze(
      waiting
        .map((row) =>
          itemOf(
            row,
            records,
            sources,
            managementRestorationOf(restoredTypes.get(row.permissionId) ?? [], managementRows),
          ),
        )
        .filter((item): item is PermissionReviewItem => item !== undefined),
    );
  }

  /**
   * Whether an item is a question at all. A removed module's permissions come back with it, and a
   * permission that would give nobody anything needs no answer. `get` still finds both, for the
   * places that link to one permission.
   */
  function waitsForSomebody(item: PermissionReviewItem): boolean {
    if (item.kind === "expansion") return true;
    if (item.moduleId !== null && !options.installedModules.has(item.moduleId)) return false;
    return concernsAnybody(item.affects);
  }

  /** The records there are, every source of these modules' permissions, and who the owners are. */
  async function holderFacts(moduleIds: readonly string[]): Promise<HolderFacts> {
    const modules = new Set<string | null>(moduleIds);
    const records = await readPermissionRecords(options.db);
    const owners = await options.db
      .select({ userId: ekklesiaCorePlatformOwner.userId })
      .from(ekklesiaCorePlatformOwner)
      .where(isNull(ekklesiaCorePlatformOwner.revokedAt));
    return {
      declaredScopeTypes: options.declaredScopeTypes,
      installedScopeTypes: options.scopeTypeOwners,
      owners: new Set(owners.map(({ userId }) => userId)),
      records,
      // A permission is only ever implied by another one of its owner.
      sources: await readPermissionImpactSources(
        options.db,
        records.filter((row) => modules.has(row.moduleId)).map((row) => row.permissionId),
      ),
    };
  }

  const review: PermissionReview = {
    moduleHolders: async () => {
      try {
        const facts = await holderFacts([...options.installedModules]);
        return new Map(
          [...options.installedModules].flatMap((id) => {
            const holders = moduleHolders(id, declared, facts);
            return holders === undefined ? [] : [[id, holders] as const];
          }),
        );
      } catch {
        throw new PermissionReviewError("PERMISSION_REVIEW_FAILED");
      }
    },
    permissionHolders: async (moduleIds) => {
      if (moduleIds.length === 0) {
        return new Map();
      }
      try {
        return permissionHolders(moduleIds, await holderFacts(moduleIds));
      } catch {
        throw new PermissionReviewError("PERMISSION_REVIEW_FAILED");
      }
    },
    returningHolders: async (modules) => {
      if (modules.size === 0) {
        return new Map();
      }
      try {
        const facts = await holderFacts([...modules.keys()]);
        const managed = await readManagedScopeTypes(options.db);
        return new Map(
          [...modules].flatMap(([id, module]) => {
            const holders = returningHolders(id, module, facts, managed);
            return holders === undefined ? [] : [[id, holders] as const];
          }),
        );
      } catch {
        throw new PermissionReviewError("PERMISSION_REVIEW_FAILED");
      }
    },
    get: async (permission) => {
      try {
        return (await read(options.db, permission))[0];
      } catch {
        throw new PermissionReviewError("PERMISSION_REVIEW_FAILED");
      }
    },
    keepDormant: async (input) => {
      try {
        return await options.db.transaction(async (tx) => {
          await lockPermissionRecords(tx);
          const [item] = await read(tx, input.permission);
          if (item === undefined) {
            throw new PermissionReviewError("PERMISSION_REVIEW_NOT_FOUND");
          }
          if (item.state !== "dormant" && item.state !== "pending_review") {
            throw new PermissionReviewError("PERMISSION_REVIEW_NOT_SUSPENDED");
          }
          await appendSecurityAuditRecord(tx, {
            action: "permission.dormant.keep",
            actor: { id: input.reviewer, kind: "account" },
            ...securityAuditContextFields(input.audit),
            // The live references naming it, as `permission.reactivate` counts them, and who
            // would hold it, directly or through what implies it.
            metadata: {
              ...(item.moduleId === null ? {} : { moduleId: item.moduleId }),
              accounts: item.affects.accounts,
              assignments: item.affects.references.assignments,
              baseline: item.affects.baseline,
              grants: item.affects.references.grants + item.affects.references.relationshipGrants,
              indirectAccounts: item.affects.indirect.accounts,
              roles: item.affects.roles.direct,
              state: item.state,
            },
            permissionId: item.permission,
            targetId: item.permission,
          });
          return item;
        });
      } catch (error) {
        if (error instanceof PermissionReviewError) {
          throw error;
        }
        throw new PermissionReviewError("PERMISSION_REVIEW_FAILED");
      }
    },
    list: async () => {
      try {
        return Object.freeze((await read(options.db)).filter(waitsForSomebody));
      } catch {
        throw new PermissionReviewError("PERMISSION_REVIEW_FAILED");
      }
    },
  };
  return Object.freeze(review);
}
