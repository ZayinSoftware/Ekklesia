import { NO_DECLARED_SCOPE_TYPES, scopeTypeOwner } from "./holders.js";
import {
  type PermissionImpact,
  type PermissionImpactSource,
  permissionImpact,
} from "./permission-impact.js";
import {
  diffPermissionRecords,
  type ObservedPermission,
  type PermissionDeclarationSnapshot,
  type PermissionRecord,
  planPermissionReactivation,
} from "./permission-records.js";

/**
 * Who can use a module, as the Dashboard's installer says it (ADR 0143 §8): an installed one now, and a
 * removed one once it is installed again. Nothing here decides access. Both answers apply the rules that
 * do: the startup comparison, the reactivation the installer asks for, and a record's impact. Pure.
 */

export interface ModuleHolders {
  /** Somebody besides the platform owners can use it. */
  readonly given: boolean;
  /** Permission review has a decision about it that concerns somebody. */
  readonly waits: boolean;
}

/** A removed module, and the release of it that would be installed. */
export interface ReturningModule {
  /** The permissions that were active when it was removed: what is given back, by name. */
  readonly returns: readonly string[];
  readonly declares: readonly ObservedPermission[];
}

export interface ReturningHolders {
  /** What everyone besides the platform owners who could use it when it was removed has again: `all` of
   * it, or not all (`part`, also when it is nothing). `none`: nobody could. Judged with the roles and
   * grants there are now. */
  readonly returns: "all" | "part" | "none";
  /** As in `ModuleHolders`, once it is installed. */
  readonly waits: boolean;
}

/** The records there are, the sources that name them, and the scope types the evaluator accepts. */
export interface HolderFacts {
  readonly records: readonly PermissionRecord[];
  readonly sources: readonly PermissionImpactSource[];
  /** The platform owners' Account ids: they can use everything, whatever a source gives them. */
  readonly owners: ReadonlySet<string>;
  readonly declaredScopeTypes?: ReadonlySet<string> | undefined;
  /** Absent, a type's owner is not checked. */
  readonly installedScopeTypes?: ReadonlySet<string> | undefined;
}

/** The declaration that the decision a record waits for would leave approved: the wider one that is
 * pending, or what a reactivation would approve; else the one that is. */
export function declarationUnderReview(
  record: PermissionRecord,
  observed: ObservedPermission | undefined,
): PermissionDeclarationSnapshot {
  if (record.state === "active") {
    return record.pending ?? record.approved;
  }
  const plan = planPermissionReactivation(record.permissionId, record, observed);
  return plan.kind === "reactivate" ? plan.after.approved : record.approved;
}

/** Whether a permission with this impact gives anybody anything, or would once something else changes. */
export function concernsAnybody(impact: PermissionImpact): boolean {
  return (
    impact.baseline !== "restricted" ||
    [impact.roles.direct, impact.roles.indirect, impact.accounts].some((n) => n > 0) ||
    Object.values(impact.references).some((n) => n > 0) ||
    Object.values(impact.ineffective).some((n) => n > 0)
  );
}

function impactOf(
  record: PermissionRecord,
  declaration: PermissionDeclarationSnapshot,
  facts: HolderFacts,
): PermissionImpact {
  return permissionImpact(
    record,
    declaration,
    facts.records,
    facts.sources,
    facts.declaredScopeTypes ?? NO_DECLARED_SCOPE_TYPES,
    facts.installedScopeTypes,
  ).impact;
}

/** Without what the platform owners were given, which gives them nothing: who else can use it. Never for
 * `waits`, which is Permission review's own question, and that counts every source. */
function besideOwners(facts: HolderFacts): HolderFacts {
  return {
    ...facts,
    sources: facts.sources.filter(({ userId }) => userId === null || !facts.owners.has(userId)),
  };
}

const givesSomebody = (impact: PermissionImpact): boolean =>
  impact.baseline !== "restricted" || impact.accounts > 0;

/** Who has a permission now, besides the platform owners. */
export interface PermissionHolders {
  /** By its baseline: everyone who is signed in, or anyone at all. */
  readonly everyone: boolean;
  /** How many people have it through a role or a grant. */
  readonly people: number;
}

/** Of each active permission of these modules. Any other one gives nobody anything now. */
export function permissionHolders(
  moduleIds: readonly string[],
  facts: HolderFacts,
): ReadonlyMap<string, PermissionHolders> {
  const others = besideOwners(facts);
  return new Map(
    facts.records
      .filter(({ moduleId, state }) => state === "active" && moduleIds.includes(moduleId ?? ""))
      .map((record) => {
        const { accounts, baseline } = impactOf(record, record.approved, others);
        return [record.permissionId, { everyone: baseline !== "restricted", people: accounts }];
      }),
  );
}

/** Who can use an installed module; `undefined` when no permission of it is on record. */
export function moduleHolders(
  moduleId: string,
  observed: ReadonlyMap<string, ObservedPermission>,
  facts: HolderFacts,
): ModuleHolders | undefined {
  const own = facts.records.filter((record) => record.moduleId === moduleId);
  const others = besideOwners(facts);
  return own.length === 0
    ? undefined
    : Object.freeze({
        given: own.some(
          (record) =>
            record.state === "active" && givesSomebody(impactOf(record, record.approved, others)),
        ),
        waits: own.some(
          (record) =>
            (record.state !== "active" || record.pending !== null) &&
            concernsAnybody(
              impactOf(
                record,
                declarationUnderReview(record, observed.get(record.permissionId)),
                facts,
              ),
            ),
        ),
      });
}

/** Whether somebody has less by `after` than by `before`, which it only ever narrows. */
function takesAway(before: PermissionImpact, after: PermissionImpact | undefined): boolean {
  if (after === undefined) {
    return givesSomebody(before);
  }
  const sources = (
    { direct, indirect }: PermissionImpact,
    kind: keyof PermissionImpact["direct"],
  ) => direct[kind] + indirect[kind];
  return (
    before.baseline !== after.baseline ||
    (["assignments", "grants", "relationshipGrants"] as const).some(
      (kind) => sources(after, kind) < sources(before, kind),
    )
  );
}

/**
 * Who can use a removed module once this release of it is installed; `undefined` when none of its
 * permissions is suspended. The release may declare less than the one that was removed, or more: so its
 * records are first made what the next start makes them, then what the installer's reactivation does.
 */
export function returningHolders(
  moduleId: string,
  module: ReturningModule,
  facts: HolderFacts,
  managedScopeTypes: ReadonlySet<string>,
): ReturningHolders | undefined {
  const own = facts.records.filter((record) => record.moduleId === moduleId);
  if (own.every((record) => record.state === "active")) {
    return undefined;
  }
  const others = facts.records.filter((record) => record.moduleId !== moduleId);
  const observed = new Map(module.declares.map((entry) => [entry.permissionId, entry]));
  const returns = new Set(module.returns);

  const compared = new Map(own.map((record) => [record.permissionId, record]));
  for (const change of diffPermissionRecords(own, module.declares, { managedScopeTypes })) {
    compared.set(change.permissionId, change.record);
  }
  const settled = [...compared.values()].map((record) => {
    const { permissionId } = record;
    const plan = returns.has(permissionId)
      ? planPermissionReactivation(permissionId, record, observed.get(permissionId))
      : undefined;
    return plan?.kind === "reactivate" ? plan.after : record;
  });
  const after: HolderFacts = {
    ...facts,
    // A module declares every type of its own that its permissions accept.
    installedScopeTypes: new Set([
      ...(facts.installedScopeTypes ?? []),
      ...module.declares
        .flatMap(({ declaration }) => declaration.scopes)
        .filter((type) => scopeTypeOwner(type) === moduleId),
    ]),
    records: [...others, ...settled],
  };

  // Which scope types were installed then isn't known, so none is said to have been missing.
  const had = own.flatMap((record): readonly PermissionRecord[] =>
    returns.has(record.permissionId) ? [{ ...record, pending: null, state: "active" }] : [],
  );
  const before: HolderFacts = {
    ...facts,
    installedScopeTypes: undefined,
    records: [...others, ...own.filter(({ permissionId }) => !returns.has(permissionId)), ...had],
  };
  const [hadThen, haveNow] = [besideOwners(before), besideOwners(after)];
  const has = new Map(
    settled
      .filter((record) => record.state === "active")
      .map((record) => [record.permissionId, impactOf(record, record.approved, haveNow)]),
  );
  const held = had
    .map((record) => ({
      before: impactOf(record, record.approved, hadThen),
      now: has.get(record.permissionId),
    }))
    .filter((permission) => givesSomebody(permission.before));
  return Object.freeze({
    returns:
      held.length === 0
        ? "none"
        : held.some((permission) => takesAway(permission.before, permission.now))
          ? "part"
          : "all",
    waits: moduleHolders(moduleId, observed, after)?.waits === true,
  });
}
