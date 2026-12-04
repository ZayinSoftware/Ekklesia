import type { EkklesiaUserId, PermissionBaseline, PermissionId } from "@ekklesia/contracts";
import type {
  AccessInspection,
  AuthorizationEvaluator,
  AuthorizationFacts,
  AuthorizationFactsPort,
  AuthorizationFactsQuery,
  AuthorizationGrantFact,
  AuthorizationPermissionRecordFact,
  DelegationAuthority,
  PermissionReview,
  RoleStore,
} from "@ekklesia/core/authorization";

/**
 * A test's facts port (ADR 0090), built from predicates the way tests wrote the old grant and owner
 * ports. **Fail closed:** only the declarations named here have an `active` record, approved exactly
 * as declared; every other permission has none and authorizes nobody. A predicate that throws makes
 * the read fail, as a database outage would.
 */
export interface PredicateAuthorizationFactsOptions {
  /** The permissions with an `active` record: a registry's declarations, usually. */
  readonly declarations: readonly { readonly id: string; readonly baseline: PermissionBaseline }[];
  /** Whether the Account holds a live, unscoped direct grant of the permission. */
  readonly hasGrant?: (
    userId: EkklesiaUserId,
    permission: PermissionId,
  ) => boolean | Promise<boolean>;
  readonly isPlatformOwner?: (userId: EkklesiaUserId) => boolean | Promise<boolean>;
  readonly isDeactivated?: (userId: EkklesiaUserId) => boolean | Promise<boolean>;
  /** Called with every query, to count reads. */
  readonly onRead?: (query: AuthorizationFactsQuery) => void;
}

/** A permission's owner as its record holds it: Core's own (`core.*`) have none. */
export function ownerOf(permissionId: string): string | null {
  const namespace = permissionId.split(".")[0] ?? "";
  return namespace === "core" ? null : namespace;
}

export function activeRecord(
  permissionId: string,
  baseline: PermissionBaseline,
  overrides: Partial<AuthorizationPermissionRecordFact> = {},
): AuthorizationPermissionRecordFact {
  return {
    approvedBaseline: baseline,
    approvedImplies: [],
    approvedScopes: [],
    moduleId: ownerOf(permissionId),
    permissionId: permissionId as PermissionId,
    state: "active",
    ...overrides,
  };
}

export function predicateAuthorizationFacts(
  options: PredicateAuthorizationFactsOptions,
): AuthorizationFactsPort {
  return {
    readAuthorizationFacts: async (query): Promise<AuthorizationFacts> => {
      options.onRead?.(query);
      const owners = new Set(
        options.declarations
          .filter((declaration) => query.permissions.includes(declaration.id as PermissionId))
          .map((declaration) => ownerOf(declaration.id)),
      );
      const records = options.declarations
        .filter((declaration) => owners.has(ownerOf(declaration.id)))
        .map((declaration) => activeRecord(declaration.id, declaration.baseline));
      const userId = query.userId;
      const grants: AuthorizationGrantFact[] = [];
      if (userId !== null && options.hasGrant !== undefined) {
        for (const record of records) {
          if (await options.hasGrant(userId, record.permissionId)) {
            grants.push({
              expiresAt: null,
              id: `grant-${record.permissionId}`,
              permissionId: record.permissionId,
              revokedAt: null,
              scope: null,
              sourceKind: "explicit",
            });
          }
        }
      }
      return {
        assignments: [],
        deactivated:
          userId !== null && options.isDeactivated !== undefined
            ? await options.isDeactivated(userId)
            : false,
        grants,
        platformOwner:
          userId !== null && options.isPlatformOwner !== undefined
            ? await options.isPlatformOwner(userId)
            : false,
        records,
      };
    },
  };
}

/**
 * A hand-made evaluator for a test that decides by its own `authorize` mock: `authorizeMany` asks
 * that `authorize` once per request, `holdingsMany` reads an unscoped decision as `all` and a denial
 * as `none` (no scoped holdings), and `explain` is refused unless the test supplies one.
 */
export function evaluatorFrom(
  partial: Pick<AuthorizationEvaluator, "authorize"> & Partial<AuthorizationEvaluator>,
): AuthorizationEvaluator {
  return {
    authorizeMany: async (principal, requests) =>
      Promise.all(requests.map((request) => partial.authorize({ ...request, principal }))),
    explain: async () => {
      throw new Error("This test's evaluator does not explain.");
    },
    explainMany: async () => {
      throw new Error("This test's evaluator does not explain.");
    },
    explainEveryScopeMany: async () => {
      throw new Error("This test's evaluator does not explain.");
    },
    holdingsMany: async (principal, requests) =>
      Promise.all(
        requests.map(async (request) =>
          (await partial.authorize({ ...request, principal })).allowed
            ? ({ kind: "all" } as const)
            : ({ kind: "none" } as const),
        ),
      ),
    ...partial,
  };
}

/**
 * A delegation authority that allows every change, **for tests that exercise something other than
 * ADR 0076 §6** (wiring, transport, a module route). The §6 rules themselves are tested against the
 * real `createDelegationAuthority`. Never a production default.
 */
export function allowingDelegation(
  evaluator?: Pick<AuthorizationEvaluator, "authorize">,
): DelegationAuthority {
  const allow = async () => ({ allowed: true }) as const;
  const allowing = { expandRole: allow, grant: allow, revoke: allow };
  // With the test's evaluator, the management routes admit whom it allows; without, everyone.
  return evaluator === undefined
    ? { ...allowing, reach: async () => ({ kind: "all" }) }
    : reachingByEvaluator(allowing, evaluator);
}

/**
 * A test's delegation authority whose `reach` follows the test's own evaluator (ADR 0095 §5): an
 * unscoped decision allowed is the `all` reach, a denial `none`. For route tests that decide the
 * management gate by their evaluator, as before scoped delegation; the reach itself is tested
 * against the real `createDelegationAuthority`.
 */
export function reachingByEvaluator(
  delegation: Omit<DelegationAuthority, "reach"> & Partial<Pick<DelegationAuthority, "reach">>,
  evaluator: Pick<AuthorizationEvaluator, "authorize">,
): DelegationAuthority {
  return {
    ...delegation,
    reach: async (principal, management) =>
      (await evaluator.authorize({ baseline: "restricted", permission: management, principal }))
        .allowed
        ? { kind: "all" }
        : { kind: "none" },
  };
}

/** An inspection for a test that never reaches the access routes: any call is a test failure. */
export function unusedInspection(): AccessInspection {
  return new Proxy({} as AccessInspection, {
    get: (_target, property) => () => {
      throw new Error(`This test does not use access inspection (${String(property)}).`);
    },
  });
}

/** A review for a test that never reaches the review routes: any call is a test failure. */
export function unusedReview(): PermissionReview {
  return new Proxy({} as PermissionReview, {
    get: (_target, property) => () => {
      throw new Error(`This test does not use the permission review (${String(property)}).`);
    },
  });
}

/** A role store for a test that never reaches the role routes: any call is a test failure. */
export function unusedRoleStore(): RoleStore {
  return new Proxy({} as RoleStore, {
    get: (_target, property) => () => {
      throw new Error(`This test does not use the role store (${String(property)}).`);
    },
  });
}
