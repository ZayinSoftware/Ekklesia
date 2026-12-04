import {
  type AuthorizationScope,
  createAuthenticatedPrincipal,
  type PermissionBaseline,
  type PermissionId,
  parseEkklesiaUserId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  candidateParents,
  coveredBy,
  createDelegationAuthority,
  decideGranting,
  decideRevoking,
  extendsAccess,
  isDelegableSource,
  NO_SCOPE_CONTAINMENT,
  reachOf,
  SCOPE_COVERAGE_MAX_PARENTS,
  type ScopeContainment,
  yieldClosure,
} from "../src/authorization/delegation.js";
import {
  AuthorizationEvaluationError,
  type AuthorizationExplainedSource,
  type AuthorizationExplanation,
  createAuthorizationEvaluator,
} from "../src/authorization/evaluator.js";
import { reviewedScopeTypesOf } from "../src/authorization/holders.js";
import { createPermissionRegistry } from "../src/authorization/permissions.js";
import type {
  AuthorizationAssignmentFact,
  AuthorizationFacts,
  AuthorizationFactsQuery,
  AuthorizationGrantFact,
  AuthorizationPermissionRecordFact,
} from "../src/authorization/ports.js";
import { activeRecord } from "./support/authorization-facts.js";

/**
 * Who may change access (ADR 0076 §6, ADR 0091). The pure rules first, each on hand-made
 * explanations; then the authority over the real evaluator and an in-memory facts port, so the rules
 * are proved against the decisions the evaluator actually makes.
 */

const NOW = new Date("2026-11-23T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const later = (days: number) => new Date(NOW.getTime() + days * DAY);
const P = (id: string): PermissionId => parsePermissionId(id);
const S = (scope: string) => scope as AuthorizationScope;

const GRANTS_MANAGE = P("core.authorization.grants.manage");
const ROLES_MANAGE = P("core.authorization.roles.manage");
const ROLES_ASSIGN = P("core.authorization.roles.assign");

function source(
  kind: AuthorizationExplainedSource["kind"],
  overrides: Partial<AuthorizationExplainedSource> = {},
): AuthorizationExplainedSource {
  return { expiresAt: null, kind, scope: null, ...overrides };
}

function explanation(
  permission: string,
  sources: readonly AuthorizationExplainedSource[],
): AuthorizationExplanation {
  return {
    allowed: sources.length > 0,
    baseline: "restricted",
    nearMisses: [],
    outcome: sources.length > 0 ? "allowed" : "denied",
    permission: P(permission),
    sources,
  } as AuthorizationExplanation;
}

const managing = explanation(GRANTS_MANAGE, [source("grant")]);

describe("delegable sources (ADR 0076 §6)", () => {
  it("counts role assignments, explicit grants, the bypass, and baselines, and never a relationship grant or a device", () => {
    expect(isDelegableSource(source("role"))).toBe(true);
    expect(isDelegableSource(source("grant"))).toBe(true);
    expect(isDelegableSource(source("platform-owner"))).toBe(true);
    expect(isDelegableSource(source("baseline"))).toBe(true);
    expect(isDelegableSource(source("relationship-grant"))).toBe(false);
    expect(isDelegableSource(source("device"))).toBe(false);
  });
});

describe("the granting rule", () => {
  it("refuses without the management permission, or from a relationship grant only", () => {
    for (const management of [
      explanation(GRANTS_MANAGE, []),
      explanation(GRANTS_MANAGE, [source("relationship-grant", { scope: S("people.team:youth") })]),
    ]) {
      expect(decideGranting({ management, until: null, yielded: [] })).toEqual({
        allowed: false,
        reason: "not-permitted",
      });
    }
  });

  it("counts a scoped management source: the explanation was asked at covering scopes only (ADR 0095 §4)", () => {
    const management = explanation(GRANTS_MANAGE, [
      source("role", { scope: S("people.team:youth") }),
    ]);
    expect(decideGranting({ management, until: null, yielded: [] })).toEqual({ allowed: true });
    expect(decideRevoking({ administrative: [], management })).toEqual({ allowed: true });
  });

  it("refuses a yielded permission the delegator does not hold, or holds only by relationship", () => {
    for (const sources of [[], [source("relationship-grant")]]) {
      expect(
        decideGranting({
          management: managing,
          until: null,
          yielded: [explanation("people.read", sources)],
        }),
      ).toEqual({ allowed: false, permission: "people.read", reason: "not-held" });
    }
  });

  it("names the first yielded permission that fails, in the order given", () => {
    expect(
      decideGranting({
        management: managing,
        until: null,
        yielded: [
          explanation("people.read", [source("role")]),
          explanation("people.write", []),
          explanation("people.delete", []),
        ],
      }),
    ).toEqual({ allowed: false, permission: "people.write", reason: "not-held" });
  });

  it("refuses a change that outlasts every delegable source", () => {
    const held = explanation("people.read", [
      source("grant", { expiresAt: later(10).toISOString() }),
      source("role", { expiresAt: later(20).toISOString() }),
      // A relationship grant lasting forever is not authority to hand on.
      source("relationship-grant"),
    ]);
    const decide = (until: Date | null) =>
      decideGranting({ management: managing, until, yielded: [held] });

    expect(decide(later(5))).toEqual({ allowed: true });
    expect(decide(later(20))).toEqual({ allowed: true });
    expect(decide(later(21))).toEqual({
      allowed: false,
      permission: "people.read",
      reason: "held-too-briefly",
    });
    expect(decide(null)).toEqual({
      allowed: false,
      permission: "people.read",
      reason: "held-too-briefly",
    });
  });

  it("gives a content permission from a scoped source, and an administrative one only from an unscoped source", () => {
    const scoped = [source("role", { scope: S("people.team:youth") })];
    expect(
      decideGranting({
        management: managing,
        until: null,
        yielded: [explanation("people.read", scoped)],
      }),
    ).toEqual({ allowed: true });
    expect(
      decideGranting({
        management: managing,
        until: null,
        yielded: [explanation(ROLES_ASSIGN, scoped)],
      }),
    ).toEqual({ allowed: false, permission: ROLES_ASSIGN, reason: "administrative-scoped" });
  });

  it("checks the duration only among the sources that may give an administrative permission", () => {
    // Held unscoped until day 5, and scoped forever: the scoped source cannot give it, so a grant to
    // day 10 is held too briefly.
    const held = explanation(GRANTS_MANAGE, [
      source("grant", { expiresAt: later(5).toISOString() }),
      source("role", { scope: S("people.team:youth") }),
    ]);
    expect(decideGranting({ management: managing, until: later(10), yielded: [held] })).toEqual({
      allowed: false,
      permission: GRANTS_MANAGE,
      reason: "held-too-briefly",
    });
  });

  it("needs every yielded permission unscoped and without expiry for an expanding role edit", () => {
    const decide = (sources: readonly AuthorizationExplainedSource[]) =>
      decideGranting({
        management: managing,
        unscopedForever: true,
        until: later(1),
        yielded: [explanation("people.read", sources)],
      });

    expect(decide([source("role")])).toEqual({ allowed: true });
    expect(decide([source("baseline")])).toEqual({ allowed: true });
    expect(decide([source("role", { scope: S("people.team:youth") })])).toEqual({
      allowed: false,
      permission: "people.read",
      reason: "not-held",
    });
    // `until` is ignored: a role edit lasts until the role changes again.
    expect(decide([source("grant", { expiresAt: later(365).toISOString() })])).toEqual({
      allowed: false,
      permission: "people.read",
      reason: "held-too-briefly",
    });
  });
});

describe("a suspended permission (ADR 0091 §5)", () => {
  const suspended = (permission: string, outcome: "dormant" | "pending-review") =>
    ({ ...explanation(permission, []), outcome }) as AuthorizationExplanation;

  it.each([
    "dormant",
    "pending-review",
  ] as const)("refuses a %s permission as suspended, before whether the delegator holds the others", (outcome) => {
    expect(
      decideGranting({
        management: managing,
        until: null,
        yielded: [explanation("people.notes", []), suspended("people.read", outcome)],
      }),
    ).toEqual({ allowed: false, permission: "people.read", reason: "suspended" });
  });

  it("still refuses someone without the management permission as not permitted, telling them nothing", () => {
    expect(
      decideGranting({
        management: explanation(GRANTS_MANAGE, []),
        until: null,
        yielded: [suspended("people.read", "dormant")],
      }),
    ).toEqual({ allowed: false, reason: "not-permitted" });
  });
});

describe("the revoking rule", () => {
  it("refuses without the management permission from a delegable source", () => {
    expect(
      decideRevoking({
        administrative: [],
        management: explanation(ROLES_ASSIGN, [source("relationship-grant")]),
      }),
    ).toEqual({ allowed: false, reason: "not-permitted" });
  });

  it("never needs a content permission: taking access away must not require holding it", () => {
    expect(decideRevoking({ administrative: [], management: managing })).toEqual({ allowed: true });
  });

  it("needs each administrative permission the target yields, held unscoped (peer or higher)", () => {
    expect(
      decideRevoking({
        administrative: [explanation(GRANTS_MANAGE, [source("role")])],
        management: managing,
      }),
    ).toEqual({ allowed: true });
    for (const sources of [
      [],
      [source("relationship-grant")],
      [source("role", { scope: S("people.team:youth") })],
    ]) {
      expect(
        decideRevoking({
          administrative: [explanation(ROLES_MANAGE, sources)],
          management: managing,
        }),
      ).toEqual({ allowed: false, permission: ROLES_MANAGE, reason: "not-peer" });
    }
  });

  it("does not care how long the revoker holds the peer permission", () => {
    expect(
      decideRevoking({
        administrative: [
          explanation(ROLES_MANAGE, [source("grant", { expiresAt: later(1).toISOString() })]),
        ],
        management: managing,
      }),
    ).toEqual({ allowed: true });
  });
});

describe("the implies closure", () => {
  const record = (
    id: string,
    implies: readonly string[] = [],
    overrides: Partial<AuthorizationPermissionRecordFact> = {},
  ) => activeRecord(id, "restricted", { approvedImplies: [...implies], ...overrides });

  it("follows approved implies transitively within one owner, and includes the start set", () => {
    const records = [
      record("people.write", ["people.read"]),
      record("people.read", ["people.list"]),
      record("people.list"),
      record("calendar.read"),
    ];
    expect(yieldClosure([P("people.write")], records)).toEqual([
      "people.list",
      "people.read",
      "people.write",
    ]);
  });

  it("never crosses owners, never follows a suspended record, and keeps a permission with no record", () => {
    const records = [
      record("people.write", ["people.read", "calendar.read"]),
      record("people.read", ["people.list"], { state: "dormant" }),
      record("people.list"),
      record("calendar.read"),
    ];
    // calendar.read belongs to another owner; people.read is dormant, so it is yielded (it is in the
    // closure of an active record) but implies nothing while suspended.
    expect(yieldClosure([P("people.write"), P("people.unknown")], records)).toEqual([
      "people.read",
      "people.unknown",
      "people.write",
    ]);
  });

  it("terminates on a cycle", () => {
    const records = [record("people.a", ["people.b"]), record("people.b", ["people.a"])];
    expect(yieldClosure([P("people.a")], records)).toEqual(["people.a", "people.b"]);
  });
});

describe("whether an expiry change extends access", () => {
  it("extends to never, to a later bound, and out of an expiry already past", () => {
    expect(extendsAccess(later(5), null, NOW)).toBe(true);
    expect(extendsAccess(later(5), later(6), NOW)).toBe(true);
    expect(extendsAccess(later(-1), later(1), NOW)).toBe(true);
    expect(extendsAccess(NOW, later(1), NOW)).toBe(true);
  });

  it("shortens to an earlier or equal bound, from never to a bound, and never to never", () => {
    expect(extendsAccess(later(5), later(4), NOW)).toBe(false);
    expect(extendsAccess(later(5), later(5), NOW)).toBe(false);
    expect(extendsAccess(null, later(5), NOW)).toBe(false);
    expect(extendsAccess(null, null, NOW)).toBe(false);
  });
});

describe("coverage (ADR 0095 §4)", () => {
  const claimAll = { mayClaim: () => true };
  const scopes = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      S(`people.team:p${String(index).padStart(2, "0")}`),
    );

  it("asks about the delegator's other claimable scopes, sorted, and none past the cap", () => {
    expect(
      candidateParents(
        S("people.team:c"),
        [S("people.team:b"), S("people.team:c"), S("people.site:a"), S("people.team:a")],
        { mayClaim: (_child, parent) => parent === "people.team" },
      ),
    ).toEqual(["people.team:a", "people.team:b"]);
    expect(
      candidateParents(S("people.team:c"), scopes(SCOPE_COVERAGE_MAX_PARENTS), claimAll),
    ).toHaveLength(SCOPE_COVERAGE_MAX_PARENTS);
    expect(
      candidateParents(S("people.team:c"), scopes(SCOPE_COVERAGE_MAX_PARENTS + 1), claimAll),
    ).toEqual([]);
  });

  it("reads a reach off delegable sources", () => {
    expect(reachOf(explanation("x.y", []))).toEqual({ kind: "none" });
    expect(
      reachOf(
        explanation("x.y", [
          source("grant", { scope: S("people.team:b") }),
          source("role", { scope: S("people.team:a") }),
        ]),
      ),
    ).toEqual({ kind: "scopes", scopes: ["people.team:a", "people.team:b"] });
    expect(
      reachOf(
        explanation("x.y", [
          source("grant", { scope: S("people.team:b") }),
          source("platform-owner"),
        ]),
      ),
    ).toEqual({ kind: "all" });
    expect(
      reachOf(explanation("x.y", [source("relationship-grant", { scope: S("people.team:b") })])),
    ).toEqual({
      kind: "none",
    });
  });

  it("covers every target for an unscoped reach, and a scoped target only at or within a scoped one", async () => {
    const containment: ScopeContainment = {
      confirm: async (child, parents) =>
        child === "people.team:girls"
          ? parents.filter((parent) => parent === "people.team:youth")
          : [],
      mayClaim: () => true,
    };
    const targets = [null, S("people.team:youth"), S("people.team:girls"), S("people.team:adults")];
    await expect(coveredBy({ kind: "all" }, targets, containment)).resolves.toEqual([
      true,
      true,
      true,
      true,
    ]);
    await expect(coveredBy({ kind: "none" }, targets, containment)).resolves.toEqual([
      false,
      false,
      false,
      false,
    ]);
    await expect(
      coveredBy({ kind: "scopes", scopes: [S("people.team:youth")] }, targets, containment),
    ).resolves.toEqual([false, true, true, false]);
    await expect(
      coveredBy(
        { kind: "scopes", scopes: [S("people.team:youth")] },
        targets,
        NO_SCOPE_CONTAINMENT,
      ),
    ).resolves.toEqual([false, true, false, false]);
  });
});

describe("the delegation authority over the real evaluator", () => {
  const ada = parseEkklesiaUserId("u_ada");
  const principal = createAuthenticatedPrincipal(ada);
  let ids = 0;
  const grant = (
    permissionId: string,
    overrides: Partial<AuthorizationGrantFact> = {},
  ): AuthorizationGrantFact => {
    ids += 1;
    return {
      expiresAt: null,
      id: `g${ids}`,
      permissionId: P(permissionId),
      revokedAt: null,
      scope: null,
      sourceKind: "explicit",
      ...overrides,
    };
  };
  const assignment = (
    permissionIds: readonly string[],
    overrides: Partial<AuthorizationAssignmentFact> = {},
  ): AuthorizationAssignmentFact => {
    ids += 1;
    return {
      expiresAt: null,
      id: `a${ids}`,
      permissionIds: [...permissionIds].sort().map(P),
      revokedAt: null,
      roleArchivedAt: null,
      roleId: `r${ids}`,
      roleName: "Role",
      scope: null,
      ...overrides,
    };
  };

  interface Ada {
    readonly grants?: readonly AuthorizationGrantFact[];
    readonly assignments?: readonly AuthorizationAssignmentFact[];
    readonly owner?: boolean;
  }

  const declarations: readonly {
    readonly id: string;
    readonly baseline: PermissionBaseline;
    readonly implies?: readonly string[];
    readonly state?: AuthorizationPermissionRecordFact["state"];
    readonly scopes?: readonly string[];
  }[] = [
    { baseline: "restricted", id: GRANTS_MANAGE },
    { baseline: "restricted", id: ROLES_MANAGE },
    { baseline: "restricted", id: ROLES_ASSIGN },
    { baseline: "authenticated", id: "core.account.self.manage" },
    { baseline: "restricted", id: "people.write", implies: ["people.read"] },
    { baseline: "restricted", id: "people.read" },
    { baseline: "restricted", id: "people.export", implies: ["people.secret"] },
    { baseline: "restricted", id: "people.secret", state: "dormant" },
    { baseline: "restricted", id: "people.notes", scopes: ["people.team"] },
  ];
  const records = declarations.map((declaration) =>
    activeRecord(declaration.id, declaration.baseline, {
      approvedImplies: [...(declaration.implies ?? [])],
      approvedScopes: [...(declaration.scopes ?? [])],
      ...(declaration.state === undefined ? {} : { state: declaration.state }),
    }),
  );
  const registry = createPermissionRegistry(
    declarations.map((declaration) => ({
      baseline: declaration.baseline,
      description: "Test.",
      id: P(declaration.id),
    })),
  );

  function authorityFor(account: Ada, declaredScopeTypes?: ReadonlySet<string>) {
    const read = vi.fn(async (query: AuthorizationFactsQuery): Promise<AuthorizationFacts> => {
      const owners = new Set(
        records
          .filter((record) => query.permissions.includes(record.permissionId))
          .map((record) => record.moduleId),
      );
      const read = records.filter((record) => owners.has(record.moduleId));
      const known = new Set(read.map((record) => record.permissionId as string));
      const own = query.userId === ada ? account : {};
      return {
        assignments: (own.assignments ?? []).map((item) => ({
          ...item,
          permissionIds: item.permissionIds.filter((id) => known.has(id)),
        })),
        deactivated: false,
        grants: (own.grants ?? []).filter((item) => known.has(item.permissionId)),
        platformOwner: own.owner ?? false,
        records: read,
        reviewedScopeTypes: [...reviewedScopeTypesOf(records)],
      };
    });
    const facts = { readAuthorizationFacts: read };
    const evaluator = createAuthorizationEvaluator({
      facts,
      now: () => NOW,
      ...(declaredScopeTypes === undefined ? {} : { declaredScopeTypes }),
    });
    return {
      authority: createDelegationAuthority({ evaluator, facts, now: () => NOW, registry }),
      read,
    };
  }

  const giving = (permissions: readonly string[], until: Date | null = null, scope?: string) => ({
    management: GRANTS_MANAGE,
    permissions: permissions.map(P),
    principal,
    scope: scope ?? null,
    until,
  });

  it("lets the platform owner give anything registered and active", async () => {
    const { authority } = authorityFor({ owner: true });
    await expect(authority.grant(giving([ROLES_MANAGE, "people.write"]))).resolves.toEqual({
      allowed: true,
    });
  });

  it("refuses a grant without grants.manage, naming no permission", async () => {
    const { authority } = authorityFor({ grants: [grant("people.read")] });
    await expect(authority.grant(giving(["people.read"]))).resolves.toEqual({
      allowed: false,
      reason: "not-permitted",
    });
  });

  it("refuses grants.manage held only by relationship", async () => {
    const { authority } = authorityFor({
      grants: [grant(GRANTS_MANAGE, { sourceKind: "relationship" }), grant("people.read")],
    });
    await expect(authority.grant(giving(["people.read"]))).resolves.toEqual({
      allowed: false,
      reason: "not-permitted",
    });
  });

  it("gives what the delegator holds from a role, and refuses what they do not", async () => {
    const { authority } = authorityFor({
      assignments: [assignment(["people.read"])],
      grants: [grant(GRANTS_MANAGE)],
    });
    await expect(authority.grant(giving(["people.read"]))).resolves.toEqual({ allowed: true });
    await expect(authority.grant(giving([ROLES_ASSIGN]))).resolves.toEqual({
      allowed: false,
      permission: ROLES_ASSIGN,
      reason: "not-held",
    });
  });

  it("asks for the whole closure: holding what people.write implies is not holding people.write", async () => {
    const { authority } = authorityFor({
      grants: [grant(GRANTS_MANAGE), grant("people.read")],
    });
    await expect(authority.grant(giving(["people.write"]))).resolves.toEqual({
      allowed: false,
      permission: "people.write",
      reason: "not-held",
    });
  });

  it("refuses a grant that yields a suspended permission as suspended, not as not held", async () => {
    // people.export implies people.secret, which is dormant: no role or grant holds a dormant
    // permission, so the refusal names the record's state, which the routes answer as the stores'
    // 409 conflict. The owner passes the rules through the bypass (ADR 0090 §3); the stores then
    // refuse it for everyone (suspended-permissions.integration.ts).
    const { authority } = authorityFor({
      assignments: [assignment(["people.export", "people.secret"])],
      grants: [grant(GRANTS_MANAGE), grant(ROLES_MANAGE)],
    });
    await expect(authority.grant(giving(["people.export"]))).resolves.toEqual({
      allowed: false,
      permission: "people.secret",
      reason: "suspended",
    });
    await expect(
      authority.expandRole({ added: [P("people.export")], existing: [], principal }),
    ).resolves.toEqual({ allowed: false, permission: "people.secret", reason: "suspended" });
    const { authority: owner } = authorityFor({ owner: true });
    await expect(owner.grant(giving(["people.export"]))).resolves.toEqual({ allowed: true });
    // Revoking never asks: taking access away is not refused for a suspended permission.
    await expect(
      authority.revoke({
        management: GRANTS_MANAGE,
        permissions: [P("people.export")],
        principal,
        scope: null,
      }),
    ).resolves.toEqual({ allowed: true });
  });

  it("refuses a grant lasting longer than the delegator's own", async () => {
    const { authority } = authorityFor({
      grants: [grant(GRANTS_MANAGE), grant("people.read", { expiresAt: later(10) })],
    });
    await expect(authority.grant(giving(["people.read"], later(10)))).resolves.toEqual({
      allowed: true,
    });
    await expect(authority.grant(giving(["people.read"], later(11)))).resolves.toEqual({
      allowed: false,
      permission: "people.read",
      reason: "held-too-briefly",
    });
  });

  it("reads one closure and explains every permission from one read of the delegator's facts", async () => {
    const { authority, read } = authorityFor({ owner: true });
    await authority.grant(giving(["people.write"]));
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0]?.[0]).toMatchObject({ permissions: ["people.write"], userId: null });
    expect(read.mock.calls[1]?.[0]).toMatchObject({ userId: ada });
  });

  it("revokes content without holding it, and administrative access only as a peer", async () => {
    const { authority } = authorityFor({ grants: [grant(ROLES_ASSIGN)] });
    const revoking = (permissions: readonly string[]) =>
      authority.revoke({
        management: ROLES_ASSIGN,
        permissions: permissions.map(P),
        principal,
        scope: null,
      });

    await expect(revoking(["people.write"])).resolves.toEqual({ allowed: true });
    await expect(revoking([ROLES_ASSIGN])).resolves.toEqual({ allowed: true });
    await expect(revoking([GRANTS_MANAGE, "people.read"])).resolves.toEqual({
      allowed: false,
      permission: GRANTS_MANAGE,
      reason: "not-peer",
    });
  });

  it("checks only what an expanding role edit newly yields, unscoped and without expiry", async () => {
    const { authority } = authorityFor({
      grants: [
        grant(ROLES_MANAGE),
        grant("people.read"),
        grant("people.write", { expiresAt: later(30) }),
      ],
    });
    // The role already gives ROLES_ASSIGN (which Ada does not hold); adding people.read needs only
    // people.read.
    await expect(
      authority.expandRole({ added: [P("people.read")], existing: [ROLES_ASSIGN], principal }),
    ).resolves.toEqual({ allowed: true });
    // people.write is held, but only for 30 days.
    await expect(
      authority.expandRole({ added: [P("people.write")], existing: [], principal }),
    ).resolves.toEqual({ allowed: false, permission: "people.write", reason: "held-too-briefly" });
    // Without roles.manage nothing is allowed.
    const { authority: other } = authorityFor({ grants: [grant("people.read")] });
    await expect(
      other.expandRole({ added: [P("people.read")], existing: [], principal }),
    ).resolves.toEqual({ allowed: false, reason: "not-permitted" });
  });

  it("covers a target at the delegator's own scope without a directory (exact match)", async () => {
    const { authority } = authorityFor({
      grants: [grant(GRANTS_MANAGE), grant("people.notes", { scope: S("people.team:youth") })],
    });
    await expect(
      authority.grant(giving(["people.notes"], null, "people.team:youth")),
    ).resolves.toEqual({ allowed: true });
    for (const scope of ["people.team:adults", undefined]) {
      await expect(authority.grant(giving(["people.notes"], null, scope))).resolves.toEqual({
        allowed: false,
        permission: "people.notes",
        reason: "not-held",
      });
    }
  });

  it("never counts a scoped management permission at a scope type no running module declares", async () => {
    const { authority } = authorityFor({
      grants: [
        grant(GRANTS_MANAGE, { scope: S("people.team:youth") }),
        grant("people.notes", { scope: S("people.team:youth") }),
      ],
    });
    await expect(
      authority.grant(giving(["people.notes"], null, "people.team:youth")),
    ).resolves.toEqual({ allowed: false, reason: "not-permitted" });
  });

  it("throws, rather than deciding, when the facts cannot be read", async () => {
    const facts = { readAuthorizationFacts: vi.fn().mockRejectedValue(new Error("down")) };
    const evaluator = createAuthorizationEvaluator({ facts, now: () => NOW });
    const authority = createDelegationAuthority({ evaluator, facts, now: () => NOW, registry });
    const error = await authority.grant(giving(["people.read"])).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthorizationEvaluationError);
    expect(String((error as Error).message)).not.toContain("down");
    // The evaluator's own read failing is the same sanitized error.
    const explaining = {
      explainEveryScopeMany: vi.fn().mockRejectedValue(new Error("connection to 10.0.0.1 refused")),
      explainMany: vi.fn().mockRejectedValue(new Error("connection to 10.0.0.1 refused")),
    };
    const { read } = authorityFor({ owner: true });
    const second = createDelegationAuthority({
      evaluator: explaining,
      facts: { readAuthorizationFacts: read },
      now: () => NOW,
      registry,
    });
    const failed = await second
      .revoke({
        management: ROLES_ASSIGN,
        permissions: [P("people.read")],
        principal,
        scope: null,
      })
      .catch((caught: unknown) => caught);
    expect(failed).toBeInstanceOf(AuthorizationEvaluationError);
    expect(String((failed as Error).message)).not.toContain("10.0.0.1");
  });

  describe("at scopes, with the declared scope types and a directory (ADR 0095 §4)", () => {
    const declared = new Set(["people.team"]);
    const youth = S("people.team:youth");
    /** The youth team holds the girls' and boys' teams; nothing else holds anything. */
    const within: Readonly<Record<string, readonly string[]>> = {
      "people.team:boys": ["people.team:youth"],
      "people.team:girls": ["people.team:youth"],
    };
    function directory(overrides: Partial<ScopeContainment> = {}) {
      const confirm = vi.fn(
        async (child: AuthorizationScope, parents: readonly AuthorizationScope[]) =>
          parents.filter((parent) => (within[child] ?? []).includes(parent)),
      );
      const containment: ScopeContainment = {
        confirm,
        mayClaim: (child, parent) => child === "people.team" && parent === "people.team",
        ...overrides,
      };
      return { confirm, containment };
    }
    const youthManager = () =>
      authorityFor(
        {
          grants: [grant(GRANTS_MANAGE, { scope: youth }), grant("people.notes", { scope: youth })],
        },
        declared,
      );
    const at = (
      scope: string | undefined,
      containment?: ScopeContainment,
      until: Date | null = null,
    ) => ({
      ...giving(["people.notes"], until, scope),
      ...(containment === undefined ? {} : { containment }),
    });

    it("lets a scoped manager grant at their own scope, and within it when the directory confirms", async () => {
      const { authority } = youthManager();
      const { containment, confirm } = directory();
      await expect(authority.grant(at("people.team:youth"))).resolves.toEqual({ allowed: true });
      await expect(authority.grant(at("people.team:girls", containment))).resolves.toEqual({
        allowed: true,
      });
      expect(confirm).toHaveBeenCalledWith("people.team:girls", ["people.team:youth"]);
      // Without a directory, only equal scopes cover.
      await expect(authority.grant(at("people.team:girls"))).resolves.toEqual({
        allowed: false,
        reason: "not-permitted",
      });
    });

    it("refuses a scoped manager outside their scope, and unscoped", async () => {
      const { authority } = youthManager();
      const { containment } = directory();
      for (const scope of ["people.team:adults", undefined]) {
        await expect(authority.grant(at(scope, containment))).resolves.toEqual({
          allowed: false,
          reason: "not-permitted",
        });
      }
    });

    it("counts the management permission at a scope only when a running module declares its type", async () => {
      const { authority } = authorityFor({
        grants: [grant(GRANTS_MANAGE, { scope: youth }), grant("people.notes", { scope: youth })],
      });
      await expect(authority.grant(at("people.team:youth"))).resolves.toEqual({
        allowed: false,
        reason: "not-permitted",
      });
    });

    it("confirms nothing when the directory fails, answers what was not asked, or may not claim", async () => {
      const { authority } = youthManager();
      for (const containment of [
        directory({ confirm: vi.fn().mockRejectedValue(new Error("down")) }).containment,
        directory({ confirm: vi.fn(async () => "yes" as never) }).containment,
        directory({ confirm: vi.fn(async () => [S("people.team:girls")]) }).containment,
        directory({ mayClaim: () => false }).containment,
        NO_SCOPE_CONTAINMENT,
      ]) {
        await expect(authority.grant(at("people.team:girls", containment))).resolves.toEqual({
          allowed: false,
          reason: "not-permitted",
        });
      }
      const refusing = directory({ mayClaim: () => false });
      await authority.grant(at("people.team:girls", refusing.containment));
      expect(refusing.confirm).not.toHaveBeenCalled();
    });

    it("needs every yielded permission at a covering scope, lasting long enough", async () => {
      const { authority } = authorityFor(
        {
          grants: [
            grant(GRANTS_MANAGE, { scope: youth }),
            grant("people.notes", { expiresAt: later(5), scope: youth }),
          ],
        },
        declared,
      );
      const { containment } = directory();
      await expect(
        authority.grant(at("people.team:girls", containment, later(5))),
      ).resolves.toEqual({ allowed: true });
      await expect(
        authority.grant(at("people.team:girls", containment, later(6))),
      ).resolves.toEqual({
        allowed: false,
        permission: "people.notes",
        reason: "held-too-briefly",
      });
      // Management held at youth, the content held only elsewhere: not held.
      const { authority: elsewhere } = authorityFor(
        {
          grants: [
            grant(GRANTS_MANAGE, { scope: youth }),
            grant("people.notes", { scope: S("people.team:adults") }),
          ],
        },
        declared,
      );
      await expect(elsewhere.grant(at("people.team:girls", containment))).resolves.toEqual({
        allowed: false,
        permission: "people.notes",
        reason: "not-held",
      });
    });

    it("never hands on management, or any administrative permission, from a scoped source", async () => {
      const { authority } = youthManager();
      const { containment } = directory();
      for (const permission of [GRANTS_MANAGE, ROLES_ASSIGN]) {
        const decision = await authority.grant({
          containment,
          management: GRANTS_MANAGE,
          permissions: [permission],
          principal,
          scope: "people.team:girls",
          until: null,
        });
        expect(decision.allowed).toBe(false);
      }
      await expect(
        authority.grant({
          containment,
          management: GRANTS_MANAGE,
          permissions: [GRANTS_MANAGE],
          principal,
          scope: "people.team:youth",
          until: null,
        }),
      ).resolves.toEqual({
        allowed: false,
        permission: GRANTS_MANAGE,
        reason: "administrative-scoped",
      });
    });

    it("revokes within coverage, and administrative access only as an unscoped peer", async () => {
      const { authority } = youthManager();
      const { containment } = directory();
      const revoking = (permissions: readonly string[], scope: string | null) =>
        authority.revoke({
          containment,
          management: GRANTS_MANAGE,
          permissions: permissions.map(P),
          principal,
          scope,
        });
      await expect(revoking(["people.notes"], "people.team:youth")).resolves.toEqual({
        allowed: true,
      });
      await expect(revoking(["people.notes"], "people.team:boys")).resolves.toEqual({
        allowed: true,
      });
      for (const scope of ["people.team:adults", null]) {
        await expect(revoking(["people.notes"], scope)).resolves.toEqual({
          allowed: false,
          reason: "not-permitted",
        });
      }
      // An assignment of a role that gives grants.manage at the youth team: not-peer, since the
      // manager does not hold it unscoped. Coverage is decided first.
      await expect(revoking([GRANTS_MANAGE], "people.team:youth")).resolves.toEqual({
        allowed: false,
        permission: GRANTS_MANAGE,
        reason: "not-peer",
      });
      await expect(revoking([GRANTS_MANAGE], "people.team:adults")).resolves.toEqual({
        allowed: false,
        reason: "not-permitted",
      });
    });

    it("judges management by its own candidates, exactly as the reach, whatever else is held", async () => {
      const others = (count: number) =>
        Array.from({ length: count }, (_, index) =>
          grant("people.notes", { scope: S(`people.team:other${index}`) }),
        );
      const { containment } = directory();
      const many = authorityFor(
        {
          grants: [
            grant(GRANTS_MANAGE, { scope: youth }),
            grant("people.notes", { scope: youth }),
            ...others(16),
          ],
        },
        declared,
      ).authority;
      // Management at Youth covers Girls, for the reach and for every change.
      const reach = await many.reach(principal, GRANTS_MANAGE);
      await expect(coveredBy(reach, [S("people.team:girls")], containment)).resolves.toEqual([
        true,
      ]);
      await expect(
        many.revoke({
          containment,
          management: GRANTS_MANAGE,
          permissions: [P("people.notes")],
          principal,
          scope: "people.team:girls",
        }),
      ).resolves.toEqual({ allowed: true });
      // The content has 17 candidates of its own: none is asked, so it is held only where it is.
      await expect(many.grant(at("people.team:girls", containment))).resolves.toEqual({
        allowed: false,
        permission: "people.notes",
        reason: "not-held",
      });
      const fifteen = authorityFor(
        {
          grants: [
            grant(GRANTS_MANAGE, { scope: youth }),
            grant("people.notes", { scope: youth }),
            ...others(14),
          ],
        },
        declared,
      ).authority;
      await expect(fifteen.grant(at("people.team:girls", containment))).resolves.toEqual({
        allowed: true,
      });
    });

    it("reads a reach from delegable sources only", async () => {
      const scoped = youthManager();
      await expect(scoped.authority.reach(principal, GRANTS_MANAGE)).resolves.toEqual({
        kind: "scopes",
        scopes: ["people.team:youth"],
      });
      const unscoped = authorityFor({ grants: [grant(GRANTS_MANAGE)] }, declared);
      await expect(unscoped.authority.reach(principal, GRANTS_MANAGE)).resolves.toEqual({
        kind: "all",
      });
      const owner = authorityFor({ owner: true }, declared);
      await expect(owner.authority.reach(principal, GRANTS_MANAGE)).resolves.toEqual({
        kind: "all",
      });
      const related = authorityFor(
        { grants: [grant(GRANTS_MANAGE, { scope: youth, sourceKind: "relationship" })] },
        declared,
      );
      await expect(related.authority.reach(principal, GRANTS_MANAGE)).resolves.toEqual({
        kind: "none",
      });
      await expect(related.authority.reach(principal, ROLES_ASSIGN)).resolves.toEqual({
        kind: "none",
      });
    });
  });
});
