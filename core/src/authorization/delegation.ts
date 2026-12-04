import type { AuthorizationScope, EkklesiaPrincipal, PermissionId } from "@ekklesia/contracts";
import {
  AuthorizationEvaluationError,
  type AuthorizationEvaluator,
  type AuthorizationExplainedSource,
  type AuthorizationExplanation,
} from "./evaluator.js";
import { scopeType } from "./holders.js";
import {
  CORE_AUTHORIZATION_ROLES_MANAGE,
  isAdministrativePermission,
  type PermissionRegistry,
} from "./permissions.js";
import type { AuthorizationFactsPort, AuthorizationPermissionRecordFact } from "./ports.js";

/**
 * Who may change access (ADR 0076 §6, ADR 0091): granting, revoking, and editing roles follow
 * separate rules. The rules are pure decisions over the evaluator's own explanations, so they can
 * never disagree with what the evaluator decides, and over the `implies` closure of the permission
 * records' approved declarations.
 *
 * **Delegable sources** are the delegator's own role assignments and explicit grants, and the
 * transitional platform-owner bypass. A relationship grant is never authority to hand on.
 *
 * **Coverage** (ADR 0095 §4): a delegator's source at scope `P` covers a target at scope `S` when it
 * is unscoped, when `P` equals `S`, or when the module that owns `S`'s type confirms `S` lies within
 * `P`. An unscoped target is covered only by an unscoped source. One procedure decides every use of
 * it: admission to the management routes, their listings, a change by id, granting, and revoking.
 */

export type DelegationRefusal =
  /** The delegator lacks the management permission (`roles.assign`, `grants.manage`, or
   * `roles.manage`) from a delegable source covering the change's scope (unscoped, for an unscoped
   * change and for `roles.manage`). */
  | "not-permitted"
  /** The delegator does not hold a permission the change gives, at a scope covering it. */
  | "not-held"
  /** The delegator holds it only from sources that end before the change would. */
  | "held-too-briefly"
  /** An administrative permission the delegator holds only from a scoped source. */
  | "administrative-scoped"
  /** A change that removes or narrows administrative access, by someone who does not hold that
   * access unscoped themselves (peer or higher). */
  | "not-peer"
  /** A permission the change gives is dormant or waiting for review (ADR 0091 §5). Not about who
   * asks: the change is refused for everyone, the owner included (the stores refuse it again), so
   * the routes answer it as the stores' `409` conflict, never as a `403`. */
  | "suspended";

export type DelegationDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: DelegationRefusal;
      /** The permission the refusal is about, when it is about one. */
      readonly permission?: PermissionId;
    };

const ALLOWED: DelegationDecision = Object.freeze({ allowed: true });

function refused(reason: DelegationRefusal, permission?: PermissionId): DelegationDecision {
  return Object.freeze({
    allowed: false,
    reason,
    ...(permission === undefined ? {} : { permission }),
  });
}

/**
 * A source that counts as authority to hand on, or to judge another person's access by: a role
 * assignment, an explicit grant, the bypass, and a `public` or `authenticated` baseline, which
 * everyone signed in holds (handing it on changes nothing). A management or administrative
 * permission is `restricted`, so a baseline never stands in for one.
 */
export function isDelegableSource(source: AuthorizationExplainedSource): boolean {
  return (
    source.kind === "role" ||
    source.kind === "grant" ||
    source.kind === "platform-owner" ||
    source.kind === "baseline"
  );
}

function delegable(explanation: AuthorizationExplanation): readonly AuthorizationExplainedSource[] {
  return explanation.allowed ? explanation.sources.filter(isDelegableSource) : [];
}

/**
 * Whether the explanation shows the management permission held from a delegable source. The
 * explanation is asked at the change's scope and its confirmed parents only (or unscoped), so every
 * source it counts covers the change (ADR 0095 §4).
 */
function manages(explanation: AuthorizationExplanation): boolean {
  return delegable(explanation).length > 0;
}

/**
 * At most this many candidate parents are asked about one target scope (ADR 0095 §4). With more, only
 * equal and unscoped sources cover: never more than they give, never less. The evaluator takes at
 * most 16 candidate scopes: the target's own, and 15 parents.
 */
export const SCOPE_COVERAGE_MAX_PARENTS = 15;

/**
 * Containment for one request (ADR 0095 §1, §2): answered by the module that owns the child's scope
 * type, from its own data. Core decides which questions may be asked (`mayClaim`, the cap), and
 * trusts only a confirmation it asked for. `confirm` never decides alone: it only widens the scopes
 * at which the evaluator explains the delegator's sources. An implementation bounds and contains the
 * module's calls; anything but a confirmation confirms nothing.
 */
export interface ScopeContainment {
  /** Whether the owner of `childType` may confirm a parent of `parentType`: one of its own scope
   * types, or one a module it depends on declares (§2). */
  mayClaim(childType: string, parentType: string): boolean;
  /** The parents, among these, that `child` lies within. */
  confirm(
    child: AuthorizationScope,
    parents: readonly AuthorizationScope[],
  ): Promise<readonly AuthorizationScope[]>;
}

/** No directory: only equal and unscoped sources cover. */
export const NO_SCOPE_CONTAINMENT: ScopeContainment = Object.freeze({
  confirm: async () => Object.freeze([]),
  mayClaim: () => false,
});

/**
 * Where a delegator holds a management permission from delegable sources (ADR 0095 §4): `all` from an
 * unscoped one, `scopes` from scoped ones only, `none` otherwise. Admission to the management routes
 * and the scopes their listings may show are read off it.
 */
export type ManagementReach =
  | { readonly kind: "all" }
  | { readonly kind: "scopes"; readonly scopes: readonly AuthorizationScope[] }
  | { readonly kind: "none" };

const REACH_ALL: ManagementReach = Object.freeze({ kind: "all" });
const REACH_NONE: ManagementReach = Object.freeze({ kind: "none" });

/** A reach, read off an explanation asked at every scope the delegator's sources carry. Pure. */
export function reachOf(explanation: AuthorizationExplanation): ManagementReach {
  const sources = delegable(explanation);
  if (sources.length === 0) return REACH_NONE;
  if (sources.some((source) => source.scope === null)) return REACH_ALL;
  return Object.freeze({
    kind: "scopes" as const,
    scopes: Object.freeze(
      [...new Set(sources.map((source) => source.scope as AuthorizationScope))].sort(),
    ),
  });
}

/**
 * The parents worth asking about `child` (ADR 0095 §2, §4): the delegator's other scopes of a type the
 * child's owner may claim, sorted; none when there are more than {@link SCOPE_COVERAGE_MAX_PARENTS}.
 * Pure.
 */
export function candidateParents(
  child: AuthorizationScope,
  scopes: readonly AuthorizationScope[],
  containment: Pick<ScopeContainment, "mayClaim">,
): readonly AuthorizationScope[] {
  const childType = scopeType(child);
  const candidates = [...new Set(scopes)]
    .filter((scope) => scope !== child && containment.mayClaim(childType, scopeType(scope)))
    .sort();
  return candidates.length > SCOPE_COVERAGE_MAX_PARENTS ? [] : candidates;
}

/** The candidates the child's owner confirms. Only what was asked counts; a failure confirms none. */
async function confirmedParents(
  child: AuthorizationScope,
  scopes: readonly AuthorizationScope[],
  containment: ScopeContainment,
): Promise<readonly AuthorizationScope[]> {
  const candidates = candidateParents(child, scopes, containment);
  if (candidates.length === 0) return [];
  let confirmed: readonly AuthorizationScope[];
  try {
    confirmed = await containment.confirm(child, candidates);
  } catch {
    return [];
  }
  if (!Array.isArray(confirmed)) return [];
  return candidates.filter((candidate) => confirmed.includes(candidate));
}

/**
 * Which targets a reach covers, in order (ADR 0095 §4): every target for `all`; for `scopes`, a scoped
 * target at one of them, or within one the target's owner confirms; never an unscoped target.
 */
export async function coveredBy(
  reach: ManagementReach,
  targets: readonly (AuthorizationScope | null)[],
  containment: ScopeContainment,
): Promise<readonly boolean[]> {
  if (reach.kind === "all") return Object.freeze(targets.map(() => true));
  if (reach.kind === "none") return Object.freeze(targets.map(() => false));
  return Object.freeze(
    await Promise.all(
      targets.map(async (target) => {
        if (target === null) return false;
        if (reach.scopes.includes(target)) return true;
        return (await confirmedParents(target, reach.scopes, containment)).length > 0;
      }),
    ),
  );
}

function lastsUntil(source: AuthorizationExplainedSource, until: Date | null): boolean {
  if (source.expiresAt === null) {
    return true;
  }
  return until !== null && new Date(source.expiresAt).getTime() >= until.getTime();
}

/**
 * Granting (ADR 0076 §6): assigning a role, creating a grant, or extending an expiry. `yielded` are
 * the explanations of every permission the change gives (the whole `implies` closure), each asked at
 * the target scope; `until` is when the change ends, or null for never. `unscopedForever` is the
 * stronger form an expanding role edit needs: every yielded permission held unscoped and without
 * expiry.
 */
export function decideGranting(input: {
  readonly management: AuthorizationExplanation;
  readonly yielded: readonly AuthorizationExplanation[];
  readonly until: Date | null;
  readonly unscopedForever?: boolean;
}): DelegationDecision {
  if (!manages(input.management)) {
    return refused("not-permitted");
  }
  // The record's state before whose access: a suspended permission holds for nobody but the
  // owner, so "not held" would hide the actual reason.
  const suspended = input.yielded.find(
    (explanation) => explanation.outcome === "dormant" || explanation.outcome === "pending-review",
  );
  if (suspended !== undefined) {
    return refused("suspended", suspended.permission ?? undefined);
  }
  for (const explanation of input.yielded) {
    const permission = explanation.permission ?? undefined;
    let sources = delegable(explanation);
    if (sources.length === 0) {
      return refused("not-held", permission);
    }
    if (input.unscopedForever === true) {
      sources = sources.filter((source) => source.scope === null);
      if (sources.length === 0) {
        return refused("not-held", permission);
      }
    } else if (permission !== undefined && isAdministrativePermission(permission)) {
      sources = sources.filter((source) => source.scope === null);
      if (sources.length === 0) {
        return refused("administrative-scoped", permission);
      }
    }
    const until = input.unscopedForever === true ? null : input.until;
    if (!sources.some((source) => lastsUntil(source, until))) {
      return refused("held-too-briefly", permission);
    }
  }
  return ALLOWED;
}

/**
 * Revoking (ADR 0076 §6): revoking an assignment or a grant, shortening an expiry, and narrowing a
 * role (removing a permission, archiving). The management permission, and, for every administrative
 * permission the target yields, that permission held unscoped (peer or higher). Content permissions
 * are never needed: taking access away must never require holding what it guards.
 */
export function decideRevoking(input: {
  readonly management: AuthorizationExplanation;
  /** Unscoped explanations of every administrative permission the target yields. */
  readonly administrative: readonly AuthorizationExplanation[];
}): DelegationDecision {
  if (!manages(input.management)) {
    return refused("not-permitted");
  }
  for (const explanation of input.administrative) {
    if (!delegable(explanation).some((source) => source.scope === null)) {
      return refused("not-peer", explanation.permission ?? undefined);
    }
  }
  return ALLOWED;
}

/**
 * What a set of permissions yields (ADR 0076 §2): each of them, and everything their **approved**
 * `implies` reach, transitively, through active records of the same owner. A permission in the set
 * whose record is suspended is still yielded (it is in the grant or role), so only someone who holds
 * it can hand it on, and it implies nothing while suspended.
 */
export function yieldClosure(
  permissions: readonly PermissionId[],
  records: readonly AuthorizationPermissionRecordFact[],
): readonly PermissionId[] {
  const byId = new Map(records.map((record) => [record.permissionId as string, record]));
  const yielded = new Set<string>(permissions);
  const queue = [...permissions] as string[];
  while (queue.length > 0) {
    const current = byId.get(queue.shift() as string);
    if (current === undefined || current.state !== "active") {
      continue;
    }
    for (const implied of current.approvedImplies) {
      const target = byId.get(implied);
      if (target !== undefined && target.moduleId === current.moduleId && !yielded.has(implied)) {
        yielded.add(implied);
        queue.push(implied);
      }
    }
  }
  return Object.freeze([...yielded].sort() as PermissionId[]);
}

/**
 * Whether changing an expiry from `from` to `to` gives access for longer (ADR 0076 §6): to never
 * from a bound, to a later bound, or out of an expiry already past. A shorter or equal bound
 * is a revocation.
 */
export function extendsAccess(from: Date | null, to: Date | null, now: Date): boolean {
  if (to === null) return from !== null;
  if (from === null) return false;
  return to.getTime() > from.getTime() || from.getTime() <= now.getTime();
}

export interface DelegationAuthority {
  /**
   * Assigning a role, creating a grant, or extending an expiry, at `scope` (null for unscoped). The
   * management permission and every yielded permission count at the scope and at the parents
   * `containment` confirms (ADR 0095 §4); without it, only equal and unscoped sources cover.
   */
  grant(input: {
    readonly principal: EkklesiaPrincipal;
    readonly management: PermissionId;
    readonly permissions: readonly PermissionId[];
    readonly scope: string | null;
    readonly until: Date | null;
    readonly containment?: ScopeContainment;
  }): Promise<DelegationDecision>;
  /**
   * Revoking, shortening an expiry, or narrowing a role, of a target at `scope` (null for unscoped,
   * and for a role edit). The management permission counts at the scope and its confirmed parents;
   * administrative access is always judged unscoped.
   */
  revoke(input: {
    readonly principal: EkklesiaPrincipal;
    readonly management: PermissionId;
    readonly permissions: readonly PermissionId[];
    readonly scope: string | null;
    readonly containment?: ScopeContainment;
  }): Promise<DelegationDecision>;
  /** Where the principal holds a management permission from delegable sources (ADR 0095 §4). */
  reach(principal: EkklesiaPrincipal, management: PermissionId): Promise<ManagementReach>;
  /** An expanding role edit: adding a permission, unarchiving. `added` are the permissions the
   * edit adds; `existing` what the role already gives. Only what is newly yielded is checked. */
  expandRole(input: {
    readonly principal: EkklesiaPrincipal;
    readonly existing: readonly PermissionId[];
    readonly added: readonly PermissionId[];
  }): Promise<DelegationDecision>;
}

export interface CreateDelegationAuthorityOptions {
  readonly evaluator: Pick<AuthorizationEvaluator, "explainMany" | "explainEveryScopeMany">;
  /** The permission records, for the `implies` closure (`createAuthorizationFactsReader`). */
  readonly facts: AuthorizationFactsPort;
  /** The composed registry, for each permission's declared baseline. */
  readonly registry: PermissionRegistry;
  readonly now?: () => Date;
}

/**
 * The §6 rules with their reads: the records for the closure, then one explanation per permission
 * from the evaluator, from one read of the delegator's facts. A read failure throws a sanitized
 * `AuthorizationEvaluationError`, exactly as a failed check does; it is never a decision.
 */
export function createDelegationAuthority(
  options: CreateDelegationAuthorityOptions,
): DelegationAuthority {
  const clock = options.now ?? (() => new Date());

  async function closure(permissions: readonly PermissionId[]): Promise<readonly PermissionId[]> {
    if (permissions.length === 0) {
      return [];
    }
    const now = clock();
    const facts = await reading(() =>
      options.facts.readAuthorizationFacts({
        endedSince: now,
        now,
        permissions,
        userId: null,
      }),
    );
    return yieldClosure(permissions, facts.records);
  }

  // An unregistered permission keeps the strictest baseline: only the bypass can hold it.
  const baselineOf = (permission: PermissionId) =>
    options.registry.get(permission)?.baseline ?? "restricted";
  const request = (permission: PermissionId, scopes: readonly string[]) => ({
    baseline: baselineOf(permission),
    permission,
    ...(scopes.length === 0 ? {} : { scopes }),
  });

  /**
   * The scopes each permission of a change at `scope` is judged at, in order: none for an unscoped
   * change; for a scoped one, the scope and the parents its owner confirms among the delegator's own
   * delegable sources **of that permission**. So management is covered exactly as the reach that
   * admitted the delegator and filtered their listings, and each yielded permission by its own
   * sources. Asked only with a directory to ask; a repeated question is answered once per request.
   */
  async function coveringScopes(
    principal: EkklesiaPrincipal,
    permissions: readonly PermissionId[],
    scope: string | null,
    containment: ScopeContainment | undefined,
  ): Promise<readonly (readonly string[])[]> {
    if (scope === null) return permissions.map(() => []);
    if (containment === undefined) return permissions.map(() => [scope]);
    const everywhere = await reading(() =>
      options.evaluator.explainEveryScopeMany(
        principal,
        permissions.map((permission) => ({ baseline: baselineOf(permission), permission })),
      ),
    );
    return Promise.all(
      permissions.map(async (_permission, index) => {
        const explanation = everywhere[index];
        const scopes =
          explanation === undefined
            ? []
            : delegable(explanation).flatMap((source) =>
                source.scope === null ? [] : [source.scope as AuthorizationScope],
              );
        return [
          scope,
          ...(await confirmedParents(scope as AuthorizationScope, scopes, containment)),
        ];
      }),
    );
  }

  async function explain(
    principal: EkklesiaPrincipal,
    requests: readonly ReturnType<typeof request>[],
  ): Promise<readonly AuthorizationExplanation[]> {
    return reading(() => options.evaluator.explainMany(principal, requests));
  }

  /** Any failure to read is the evaluator's sanitized error: never a driver's message. */
  async function reading<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch {
      throw new AuthorizationEvaluationError();
    }
  }

  const authority: DelegationAuthority = {
    grant: async (input) => {
      const yielded = await closure(input.permissions);
      const permissions = [input.management, ...yielded];
      const scopes = await coveringScopes(
        input.principal,
        permissions,
        input.scope,
        input.containment,
      );
      const [management, ...rest] = await explain(
        input.principal,
        permissions.map((permission, index) => request(permission, scopes[index] ?? [])),
      );
      return decideGranting({
        management: management as AuthorizationExplanation,
        until: input.until,
        yielded: rest,
      });
    },
    revoke: async (input) => {
      const administrative = (await closure(input.permissions)).filter(isAdministrativePermission);
      const [scopes = []] = await coveringScopes(
        input.principal,
        [input.management],
        input.scope,
        input.containment,
      );
      const [management, ...rest] = await explain(input.principal, [
        request(input.management, scopes),
        ...administrative.map((permission) => request(permission, [])),
      ]);
      return decideRevoking({
        administrative: rest,
        management: management as AuthorizationExplanation,
      });
    },
    expandRole: async (input) => {
      const before = new Set<string>(await closure(input.existing));
      const after = await closure([...input.existing, ...input.added]);
      const added = after.filter((permission) => !before.has(permission));
      const [management, ...rest] = await explain(input.principal, [
        request(CORE_AUTHORIZATION_ROLES_MANAGE, []),
        ...added.map((permission) => request(permission, [])),
      ]);
      return decideGranting({
        management: management as AuthorizationExplanation,
        unscopedForever: true,
        until: null,
        yielded: rest,
      });
    },
    reach: async (principal, management) => {
      const [explanation] = await reading(() =>
        options.evaluator.explainEveryScopeMany(principal, [
          { baseline: baselineOf(management), permission: management },
        ]),
      );
      return explanation === undefined ? REACH_NONE : reachOf(explanation);
    },
  };
  return Object.freeze(authority);
}
