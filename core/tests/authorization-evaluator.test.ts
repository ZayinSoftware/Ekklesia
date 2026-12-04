import {
  ANONYMOUS_PRINCIPAL,
  type AuthorizationScope,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  type EkklesiaUserId,
  type PermissionBaseline,
  type PermissionId,
  parseEkklesiaUserId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  AUTHORIZATION_MAX_CANDIDATE_SCOPES,
  AuthorizationEvaluationError,
  type AuthorizationHolding,
  createAuthorizationEvaluator,
  OWNER_BYPASS_IN_FORCE,
} from "../src/authorization/evaluator.js";
import { reviewedScopeTypesOf } from "../src/authorization/holders.js";
import type {
  AuthorizationAssignmentFact,
  AuthorizationFacts,
  AuthorizationFactsQuery,
  AuthorizationGrantFact,
  AuthorizationPermissionRecordFact,
} from "../src/authorization/ports.js";
import { activeRecord } from "./support/authorization-facts.js";

/**
 * ADR 0076 §5 and ADR 0090: Core's one decision procedure, with every fact from an in-memory port.
 * The database side of the port is `authorization-facts.integration.ts`.
 */

const NOW = new Date("2026-11-23T12:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const DAY = 24 * 60 * 60 * 1000;

const sam = parseEkklesiaUserId("u_sam");
const lee = parseEkklesiaUserId("u_lee");
const P = (id: string): PermissionId => parsePermissionId(id);
const S = (scope: string) => scope as AuthorizationScope;

interface Account {
  readonly grants?: readonly AuthorizationGrantFact[];
  readonly assignments?: readonly AuthorizationAssignmentFact[];
  readonly owner?: boolean;
  readonly deactivated?: boolean;
}

interface World {
  readonly records: readonly AuthorizationPermissionRecordFact[];
  readonly accounts?: Readonly<Record<string, Account>>;
}

/** An in-memory facts port over a world, reading as the database does: the requested permissions'
 * owners' records, and only the Account's own sources. */
function factsOf(world: World) {
  const read = vi.fn(async (query: AuthorizationFactsQuery): Promise<AuthorizationFacts> => {
    const owners = new Set(
      world.records
        .filter((record) => query.permissions.includes(record.permissionId))
        .map((record) => record.moduleId),
    );
    const records = world.records.filter((record) => owners.has(record.moduleId));
    const ids = new Set(records.map((record) => record.permissionId as string));
    const account = query.userId === null ? {} : (world.accounts?.[query.userId] ?? {});
    return {
      assignments: (account.assignments ?? []).map((assignment) => ({
        ...assignment,
        permissionIds: assignment.permissionIds.filter((id) => ids.has(id)),
      })),
      deactivated: account.deactivated ?? false,
      grants: (account.grants ?? []).filter((grant) => ids.has(grant.permissionId)),
      platformOwner: account.owner ?? false,
      records,
      // As the facts reader's statement does: from every record, not only the requested owners'.
      reviewedScopeTypes: [...reviewedScopeTypesOf(world.records)],
    };
  });
  return { read, port: { readAuthorizationFacts: read } };
}

function evaluatorOf(world: World) {
  const facts = factsOf(world);
  return {
    evaluator: createAuthorizationEvaluator({ facts: facts.port, now: () => NOW }),
    read: facts.read,
  };
}

let ids = 0;
function grant(
  permissionId: string,
  overrides: Partial<AuthorizationGrantFact> = {},
): AuthorizationGrantFact {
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
}

function assignment(
  roleName: string,
  permissionIds: readonly string[],
  overrides: Partial<AuthorizationAssignmentFact> = {},
): AuthorizationAssignmentFact {
  ids += 1;
  return {
    expiresAt: null,
    id: `a${ids}`,
    permissionIds: [...permissionIds].sort().map(P),
    revokedAt: null,
    roleArchivedAt: null,
    roleId: `role-${roleName}`,
    roleName,
    scope: null,
    ...overrides,
  };
}

const record = (
  id: string,
  baseline: PermissionBaseline = "restricted",
  overrides: Partial<AuthorizationPermissionRecordFact> = {},
) => activeRecord(id, baseline, overrides);

const as = (userId: EkklesiaUserId): EkklesiaPrincipal => createAuthenticatedPrincipal(userId);

describe("the decision procedure (ADR 0076 §5, ADR 0090)", () => {
  describe("requests", () => {
    it("denies a malformed permission, baseline, or scope, under every baseline, without reading anything", async () => {
      const { evaluator, read } = evaluatorOf({ records: [record("people.read", "public")] });
      const bad: Parameters<typeof evaluator.authorize>[0][] = [
        { baseline: "public", permission: "Not A Permission", principal: ANONYMOUS_PRINCIPAL },
        { baseline: "authenticated", permission: "people.*", principal: as(sam) },
        { baseline: "restricted", permission: 42, principal: as(sam) },
        { baseline: "restricted", permission: null, principal: as(sam) },
        { baseline: "owner", permission: "people.read", principal: as(sam) },
        { baseline: "public", permission: "people.read", principal: as(sam), scopes: [""] },
        {
          baseline: "restricted",
          permission: "people.read",
          principal: as(sam),
          scopes: ["people.team:".padEnd(257, "x")],
        },
        { baseline: "restricted", permission: "people.read", principal: as(sam), scopes: [7] },
        {
          baseline: "restricted",
          permission: "people.read",
          principal: as(sam),
          scopes: Array.from(
            { length: AUTHORIZATION_MAX_CANDIDATE_SCOPES + 1 },
            (_, index) => `people.team:${index}`,
          ),
        },
        {
          baseline: "restricted",
          permission: "people.read",
          principal: as(sam),
          scopes: "people.team:1" as never,
        },
      ];
      for (const request of bad) {
        await expect(evaluator.authorize(request)).resolves.toEqual({ allowed: false });
        expect((await evaluator.explain(request)).outcome).toBe("invalid-request");
      }
      expect(read).not.toHaveBeenCalled();
    });

    it("accepts sixteen candidate scopes, and ignores fields a caller has no business sending", async () => {
      const { evaluator } = evaluatorOf({
        accounts: { [sam]: { grants: [grant("people.read", { scope: S("people.team:15") })] } },
        records: [record("people.read", "restricted", { approvedScopes: ["people.team"] })],
      });
      const scopes = Array.from({ length: 16 }, (_, index) => `people.team:${index}`);
      await expect(
        evaluator.authorize({
          baseline: "restricted",
          hasGrant: true,
          isOwner: true,
          permission: "people.read",
          principal: as(lee),
          scopes,
        } as never),
      ).resolves.toEqual({ allowed: false });
      await expect(
        evaluator.authorize({
          baseline: "restricted",
          permission: "people.read",
          principal: as(sam),
          scopes,
        }),
      ).resolves.toEqual({ allowed: true });
    });

    it("returns frozen, minimal decisions", async () => {
      const { evaluator } = evaluatorOf({ records: [record("people.read", "public")] });
      const decision = await evaluator.authorize({
        baseline: "public",
        permission: "people.read",
        principal: ANONYMOUS_PRINCIPAL,
      });
      expect(decision).toEqual({ allowed: true });
      expect(Object.isFrozen(decision)).toBe(true);
      expect(Object.keys(decision)).toEqual(["allowed"]);
    });
  });

  describe("baselines, decided by the record (ADR 0090 §1)", () => {
    it("allows anyone a public permission whose record is active and approved public", async () => {
      const { evaluator } = evaluatorOf({ records: [record("people.directory", "public")] });
      for (const principal of [ANONYMOUS_PRINCIPAL, as(sam)]) {
        await expect(
          evaluator.authorize({ baseline: "public", permission: "people.directory", principal }),
        ).resolves.toEqual({ allowed: true });
      }
    });

    it("allows a signed-in person an authenticated permission, and denies nobody-signed-in without reading", async () => {
      const { evaluator, read } = evaluatorOf({
        records: [record("people.profile", "authenticated")],
      });
      await expect(
        evaluator.authorize({
          baseline: "authenticated",
          permission: "people.profile",
          principal: as(sam),
        }),
      ).resolves.toEqual({ allowed: true });
      read.mockClear();
      await expect(
        evaluator.authorize({
          baseline: "authenticated",
          permission: "people.profile",
          principal: ANONYMOUS_PRINCIPAL,
        }),
      ).resolves.toEqual({ allowed: false });
      await expect(
        evaluator.authorize({
          baseline: "restricted",
          permission: "people.profile",
          principal: ANONYMOUS_PRINCIPAL,
        }),
      ).resolves.toEqual({ allowed: false });
      expect(read).not.toHaveBeenCalled();
    });

    it("applies the stricter approved baseline: a looser baseline pending review never takes effect", async () => {
      // The module now declares `public`; what was approved is `restricted`.
      const { evaluator } = evaluatorOf({
        accounts: { [sam]: { grants: [grant("people.directory")] } },
        records: [record("people.directory", "restricted")],
      });
      await expect(
        evaluator.authorize({
          baseline: "public",
          permission: "people.directory",
          principal: ANONYMOUS_PRINCIPAL,
        }),
      ).resolves.toEqual({ allowed: false });
      await expect(
        evaluator.authorize({
          baseline: "public",
          permission: "people.directory",
          principal: as(lee),
        }),
      ).resolves.toEqual({ allowed: false });
      const explained = await evaluator.explain({
        baseline: "authenticated",
        permission: "people.directory",
        principal: as(sam),
      });
      expect(explained).toMatchObject({ allowed: true, baseline: "restricted" });
    });

    it("lets no record, a dormant one, or one pending review authorize anybody, by any baseline or source", async () => {
      for (const state of ["dormant", "pending_review", undefined] as const) {
        const { evaluator } = evaluatorOf({
          accounts: { [sam]: { grants: [grant("people.read")] } },
          records:
            state === undefined
              ? [record("people.other", "public")]
              : [record("people.read", "public", { state })],
        });
        for (const [baseline, principal] of [
          ["public", ANONYMOUS_PRINCIPAL],
          ["public", as(sam)],
          ["authenticated", as(sam)],
          ["restricted", as(sam)],
        ] as const) {
          const explained = await evaluator.explain({
            baseline,
            permission: "people.read",
            principal,
          });
          expect(explained.allowed, `${state} ${baseline}`).toBe(false);
          expect(explained.outcome).toBe(
            state === undefined ? "no-record" : state === "dormant" ? "dormant" : "pending-review",
          );
        }
      }
    });
  });

  describe("a suspended permission's preserved sources (ADR 0092)", () => {
    it.each([
      "dormant",
      "pending_review",
    ] as const)("lists what a %s permission's holder would hold again as near misses, and still denies", async (state) => {
      const { evaluator } = evaluatorOf({
        accounts: {
          [sam]: {
            assignments: [
              assignment("Editors", ["people.write"]),
              assignment("Readers", ["people.read"], { scope: S("people.team:youth") }),
            ],
            grants: [
              grant("people.read", { id: "g-live", expiresAt: later(DAY) }),
              grant("people.read", { id: "g-gone", revokedAt: later(-DAY) }),
            ],
          },
        },
        records: [
          record("people.read", "restricted", { approvedScopes: ["people.team"], state }),
          record("people.write", "restricted", { approvedImplies: ["people.read"] }),
        ],
      });
      const explained = await evaluator.explain({
        baseline: "restricted",
        permission: "people.read",
        principal: as(sam),
      });

      expect(explained.allowed).toBe(false);
      expect(explained.outcome).toBe(state === "dormant" ? "dormant" : "pending-review");
      expect(explained.sources).toEqual([]);
      expect(
        explained.nearMisses.map((entry) => [
          entry.kind,
          entry.grantId ?? entry.roleName,
          entry.scope,
          entry.includedBy ?? null,
          entry.why,
        ]),
      ).toEqual([
        // What would count for this (unscoped) request once recovered, first.
        ["grant", "g-live", null, null, "permission-suspended"],
        ["role", "Editors", null, "people.write", "permission-suspended"],
        // The rest, each with the reason a decision would give it.
        ["grant", "g-gone", null, null, "revoked"],
        ["role", "Readers", "people.team:youth", null, "other-scope"],
      ]);
      await expect(
        evaluator.authorize({
          baseline: "restricted",
          permission: "people.read",
          principal: as(sam),
        }),
      ).resolves.toEqual({ allowed: false });
    });

    describe.each([
      "dormant",
      "pending_review",
    ] as const)("judged by the approved scope types, as a decision is (review of #247): %s", (state) => {
      const TEAM = S("people.team:youth");
      const reasonsFor = async (
        records: AuthorizationPermissionRecordFact[],
        account: Account,
        scopes: AuthorizationScope[] = [TEAM],
      ) => {
        const { evaluator } = evaluatorOf({ accounts: { [sam]: account }, records });
        const explained = await evaluator.explain({
          baseline: "restricted",
          permission: "people.read",
          principal: as(sam),
          scopes,
        });
        expect(explained.allowed).toBe(false);
        expect(explained.sources).toEqual([]);
        return explained.nearMisses.map((entry) => [
          entry.grantId ?? entry.roleName,
          entry.includedBy ?? null,
          entry.why,
        ]);
      };
      const read = (approvedScopes: string[]) =>
        record("people.read", "restricted", { approvedScopes, state });

      it("a direct grant at a still-approved scope type would count again", async () => {
        expect(
          await reasonsFor([read(["people.team"])], {
            grants: [grant("people.read", { id: "g-team", scope: TEAM })],
          }),
        ).toEqual([["g-team", null, "permission-suspended"]]);
      });

      it("a direct grant or role whose scope type the permission no longer accepts would not", async () => {
        expect(
          await reasonsFor([read([])], {
            assignments: [assignment("Team", ["people.read"], { scope: TEAM })],
            grants: [grant("people.read", { id: "g-team", scope: TEAM })],
          }),
        ).toEqual([
          ["g-team", null, "scope-type-not-accepted"],
          ["Team", null, "scope-type-not-accepted"],
        ]);
      });

      it("an implication whose path no longer accepts the scope type would not", async () => {
        expect(
          await reasonsFor(
            [
              read(["people.team"]),
              record("people.write", "restricted", { approvedImplies: ["people.read"] }),
            ],
            { grants: [grant("people.write", { id: "g-write", scope: TEAM })] },
          ),
        ).toEqual([["g-write", "people.write", "scope-type-not-accepted"]]);
      });

      it("an implication through a suspended link would not, whatever the scope", async () => {
        expect(
          await reasonsFor(
            [
              read([]),
              record("people.write", "restricted", {
                approvedImplies: ["people.read"],
                state: "dormant",
              }),
            ],
            { grants: [grant("people.write", { id: "g-write" })] },
            [],
          ),
        ).toEqual([]);
      });

      it("an unscoped source would count again; an ended one keeps its reason, ahead of other-scope", async () => {
        expect(
          await reasonsFor(
            [read(["people.team"])],
            {
              assignments: [
                assignment("Old", ["people.read"], { roleArchivedAt: later(-DAY) }),
                assignment("Elsewhere", ["people.read"], { scope: S("people.team:adults") }),
              ],
              grants: [
                grant("people.read", { id: "g-live" }),
                grant("people.read", { expiresAt: later(-DAY), id: "g-expired" }),
                grant("people.read", { id: "g-revoked", revokedAt: later(-DAY) }),
                grant("people.read", {
                  expiresAt: later(-DAY),
                  id: "g-expired-elsewhere",
                  scope: S("people.team:adults"),
                }),
              ],
            },
            [TEAM],
          ),
        ).toEqual([
          ["g-live", null, "permission-suspended"],
          ["g-expired", null, "expired"],
          ["g-revoked", null, "revoked"],
          ["g-expired-elsewhere", null, "expired"],
          ["Old", null, "role-archived"],
          ["Elsewhere", null, "other-scope"],
        ]);
      });
    });

    it("lists nothing for an Account that holds nothing of it, and the owner still passes by the bypass", async () => {
      const { evaluator } = evaluatorOf({
        accounts: { [lee]: { owner: true } },
        records: [record("people.read", "restricted", { state: "dormant" })],
      });
      const nobody = await evaluator.explain({
        baseline: "restricted",
        permission: "people.read",
        principal: as(sam),
      });
      expect(nobody.nearMisses).toEqual([]);
      const owner = await evaluator.explain({
        baseline: "restricted",
        permission: "people.read",
        principal: as(lee),
      });
      expect(owner.outcome).toBe("allowed");
      expect(owner.sources.map((entry) => entry.kind)).toEqual(["platform-owner"]);
    });
  });

  describe("sources (§5 steps 4 and 5)", () => {
    const world = (account: Account): World => ({
      accounts: { [sam]: account },
      records: [
        record("people.read", "restricted", {
          approvedRelationshipGrantable: true,
          approvedScopes: ["people.team"],
        }),
        record("people.readers", "restricted"),
      ],
    });
    const check = async (account: Account, scopes?: readonly string[], userId = sam) =>
      (
        await evaluatorOf(world(account)).evaluator.authorize({
          baseline: "restricted",
          permission: "people.read",
          principal: as(userId),
          ...(scopes === undefined ? {} : { scopes }),
        })
      ).allowed;

    it("allows an explicit grant and a relationship grant, and only to their own Account", async () => {
      expect(await check({ grants: [grant("people.read")] })).toBe(true);
      expect(await check({ grants: [grant("people.read", { sourceKind: "relationship" })] })).toBe(
        true,
      );
      expect(await check({ grants: [grant("people.read")] }, undefined, lee)).toBe(false);
      expect(await check({})).toBe(false);
    });

    it("counts a relationship grant only while its permission's approved declaration allows them (ADR 0096 §7)", async () => {
      const relationship = { grants: [grant("people.read", { sourceKind: "relationship" })] };
      const decide = async (overrides: Partial<AuthorizationPermissionRecordFact>) =>
        evaluatorOf({
          accounts: { [sam]: relationship },
          records: [record("people.read", "restricted", overrides)],
        }).evaluator.explain({
          baseline: "restricted",
          permission: "people.read",
          principal: as(sam),
        });
      // Not approved, or no value at all: fail closed, a near miss that names why.
      for (const overrides of [{ approvedRelationshipGrantable: false }, {}]) {
        const denied = await decide(overrides);
        expect(denied.outcome).toBe("no-source");
        expect(denied.nearMisses.map((entry) => entry.why)).toEqual(["relationship-not-approved"]);
      }
      expect((await decide({ approvedRelationshipGrantable: true })).outcome).toBe("allowed");
      // An explicit grant of the same permission does not need the flag.
      expect(
        (
          await evaluatorOf({
            accounts: { [sam]: { grants: [grant("people.read")] } },
            records: [record("people.read", "restricted")],
          }).evaluator.authorize({
            baseline: "restricted",
            permission: "people.read",
            principal: as(sam),
          })
        ).allowed,
      ).toBe(true);
    });

    it("judges a relationship grant by its own permission's flag, not the implied one's", async () => {
      const decide = async (heldFlag: boolean, impliedFlag: boolean) =>
        (
          await evaluatorOf({
            accounts: {
              [sam]: { grants: [grant("people.edit", { sourceKind: "relationship" })] },
            },
            records: [
              record("people.read", "restricted", { approvedRelationshipGrantable: impliedFlag }),
              record("people.edit", "restricted", {
                approvedImplies: ["people.read"],
                approvedRelationshipGrantable: heldFlag,
              }),
            ],
          }).evaluator.authorize({
            baseline: "restricted",
            permission: "people.read",
            principal: as(sam),
          })
        ).allowed;
      expect(await decide(true, false)).toBe(true);
      expect(await decide(false, true)).toBe(false);
    });

    it("matches the permission exactly: a namespace prefix or a sibling is no authority", async () => {
      expect(await check({ grants: [grant("people.readers")] })).toBe(false);
    });

    it("matches scopes: unscoped covers every scope; a scoped source only its own, and never an unscoped check", async () => {
      const unscoped = { grants: [grant("people.read")] };
      const scoped = { grants: [grant("people.read", { scope: S("people.team:youth") })] };
      expect(await check(unscoped, ["people.team:youth"])).toBe(true);
      expect(await check(scoped, ["people.team:youth"])).toBe(true);
      expect(await check(scoped, ["people.team:worship", "people.team:youth"])).toBe(true);
      expect(await check(scoped, ["people.team:worship"])).toBe(false);
      expect(await check(scoped)).toBe(false);
      expect(await check(scoped, [])).toBe(false);
    });

    it("ends a source at its expiry, exactly, and at its revocation, with no background job", async () => {
      expect(await check({ grants: [grant("people.read", { expiresAt: later(1) })] })).toBe(true);
      expect(await check({ grants: [grant("people.read", { expiresAt: NOW })] })).toBe(false);
      expect(await check({ grants: [grant("people.read", { expiresAt: later(-DAY) })] })).toBe(
        false,
      );
      expect(
        await check({
          grants: [grant("people.read", { expiresAt: later(DAY), revokedAt: later(-1) })],
        }),
      ).toBe(false);
    });

    it("allows through a role assignment, and not through an archived role, or a revoked or expired assignment", async () => {
      expect(await check({ assignments: [assignment("Readers", ["people.read"])] })).toBe(true);
      expect(
        await check({
          assignments: [assignment("Readers", ["people.read"], { roleArchivedAt: later(-1) })],
        }),
      ).toBe(false);
      expect(
        await check({
          assignments: [assignment("Readers", ["people.read"], { revokedAt: later(-1) })],
        }),
      ).toBe(false);
      expect(
        await check({ assignments: [assignment("Readers", ["people.read"], { expiresAt: NOW })] }),
      ).toBe(false);
      expect(await check({ assignments: [assignment("Others", ["people.readers"])] })).toBe(false);
    });

    it("matches a scoped assignment against the candidate scopes", async () => {
      const scoped = {
        assignments: [assignment("Team", ["people.read"], { scope: S("people.team:youth") })],
      };
      expect(await check(scoped, ["people.team:youth"])).toBe(true);
      expect(await check(scoped, ["people.team:worship"])).toBe(false);
    });

    it("honours a scoped source only at a scope type the approved declaration accepts", async () => {
      // `people.read` was approved for `people.team` only; a grant at `people.site` (once accepted,
      // since narrowed away, or never accepted) does not count.
      const site = { grants: [grant("people.read", { scope: S("people.site:north") })] };
      expect(await check(site, ["people.site:north"])).toBe(false);
      const explained = await evaluatorOf(world(site)).evaluator.explain({
        baseline: "restricted",
        permission: "people.read",
        principal: as(sam),
        scopes: ["people.site:north"],
      });
      expect(explained.nearMisses.map((miss) => miss.why)).toEqual(["scope-type-not-accepted"]);
    });

    it("treats a permission with no approved scope types as unscoped only: a scoped grant or assignment never counts", async () => {
      const { evaluator } = evaluatorOf({
        accounts: {
          [sam]: {
            assignments: [
              assignment("Hall", ["signage.view"], { scope: S("channel-group:main-hall") }),
            ],
            grants: [grant("signage.view", { scope: S("channel-group:main-hall") })],
          },
        },
        records: [record("signage.view")],
      });
      const explained = await evaluator.explain({
        baseline: "restricted",
        permission: "signage.view",
        principal: as(sam),
        scopes: ["channel-group:main-hall"],
      });
      expect(explained).toMatchObject({ allowed: false, outcome: "no-source" });
      expect(explained.nearMisses.map((miss) => [miss.kind, miss.why]).sort()).toEqual([
        ["grant", "scope-type-not-accepted"],
        ["role", "scope-type-not-accepted"],
      ]);
    });

    it("removes scoped access at once when the approved declaration narrows to no scope types (review of #245)", async () => {
      // The permission accepted `people.team`; an administrator granted it, and assigned a role
      // holding it, at `people.team:youth`. A newer module drops every scope type, and the start's
      // comparison narrows the approved declaration to none.
      const account: Account = {
        assignments: [assignment("Youth", ["people.read"], { scope: S("people.team:youth") })],
        grants: [grant("people.read", { scope: S("people.team:youth") })],
      };
      for (const [approvedScopes, allowed] of [
        [["people.team"], true],
        [[], false],
      ] as const) {
        for (const only of ["grants", "assignments"] as const) {
          const { evaluator } = evaluatorOf({
            accounts: { [sam]: { [only]: account[only] } },
            records: [record("people.read", "restricted", { approvedScopes: [...approvedScopes] })],
          });
          await expect(
            evaluator.authorize({
              baseline: "restricted",
              permission: "people.read",
              principal: as(sam),
              scopes: ["people.team:youth"],
            }),
            `${only} with ${JSON.stringify(approvedScopes)}`,
          ).resolves.toEqual({ allowed });
        }
      }
    });
  });

  describe("implication, by approved declarations only (ADR 0076 §2, §11)", () => {
    const edit = record("people.edit", "restricted", {
      approvedImplies: ["people.read"],
      approvedScopes: ["people.team"],
    });
    const read = record("people.read", "restricted", { approvedScopes: ["people.team"] });

    it("yields what a held permission implies, transitively, saying what it was included by", async () => {
      const admin = record("people.admin", "restricted", { approvedImplies: ["people.edit"] });
      const { evaluator } = evaluatorOf({
        accounts: { [sam]: { grants: [grant("people.admin")] } },
        records: [admin, edit, read],
      });
      const explained = await evaluator.explain({
        baseline: "restricted",
        permission: "people.read",
        principal: as(sam),
      });
      expect(explained).toMatchObject({ allowed: true, outcome: "allowed" });
      expect(explained.sources).toEqual([
        expect.objectContaining({ includedBy: "people.admin", kind: "grant" }),
      ]);
    });

    it("carries a scope through the implication, only where the implied permission accepts it", async () => {
      const narrowRead = record("people.read", "restricted", { approvedScopes: [] });
      for (const [target, allowed] of [
        [read, true],
        [narrowRead, false],
      ] as const) {
        const { evaluator } = evaluatorOf({
          accounts: {
            [sam]: { grants: [grant("people.edit", { scope: S("people.team:youth") })] },
          },
          records: [edit, target],
        });
        await expect(
          evaluator.authorize({
            baseline: "restricted",
            permission: "people.read",
            principal: as(sam),
            scopes: ["people.team:youth"],
          }),
        ).resolves.toEqual({ allowed });
      }
    });

    it("ignores an implication the approved declaration does not have, a suspended link, another owner's, and a cycle", async () => {
      const holding = { accounts: { [sam]: { grants: [grant("people.edit")] } } };
      const decide = async (records: readonly AuthorizationPermissionRecordFact[]) =>
        (
          await evaluatorOf({ ...holding, records }).evaluator.authorize({
            baseline: "restricted",
            permission: "people.read",
            principal: as(sam),
          })
        ).allowed;
      // An expansion pending review: the module now declares the implication, but nobody approved it.
      expect(await decide([record("people.edit"), read])).toBe(false);
      // The implying permission is itself suspended.
      expect(await decide([{ ...edit, state: "pending_review" }, read])).toBe(false);
      // A chain through a dormant link.
      expect(
        await decide([
          record("people.edit", "restricted", { approvedImplies: ["people.mid"] }),
          record("people.mid", "restricted", {
            approvedImplies: ["people.read"],
            state: "dormant",
          }),
          read,
        ]),
      ).toBe(false);
      // A record of another owner naming the same target does not reach it.
      expect(await decide([{ ...edit, moduleId: "elsewhere" }, read])).toBe(false);
      // A cycle terminates, and still yields what it should.
      expect(
        await decide([
          record("people.edit", "restricted", { approvedImplies: ["people.read"] }),
          record("people.read", "restricted", { approvedImplies: ["people.edit"] }),
        ]),
      ).toBe(true);
    });
  });

  describe("account state and the owner bypass (§5 steps 3 and 6)", () => {
    it("denies a deactivated Account everything but public, owner or not", async () => {
      const { evaluator } = evaluatorOf({
        accounts: { [sam]: { deactivated: true, grants: [grant("people.read")], owner: true } },
        records: [
          record("people.read"),
          record("people.profile", "authenticated"),
          record("people.directory", "public"),
        ],
      });
      const decide = (permission: string, baseline: PermissionBaseline) =>
        evaluator.explain({ baseline, permission, principal: as(sam) });
      expect(await decide("people.read", "restricted")).toMatchObject({
        allowed: false,
        outcome: "deactivated",
      });
      expect((await decide("people.profile", "authenticated")).allowed).toBe(false);
      expect((await decide("people.directory", "public")).allowed).toBe(true);
    });

    it("lets an active platform owner pass every registered permission, whatever its record says, until task 27b", async () => {
      expect(OWNER_BYPASS_IN_FORCE).toBe(true);
      const { evaluator } = evaluatorOf({
        accounts: { [sam]: { owner: true } },
        records: [
          record("people.read"),
          record("people.dormant", "restricted", { state: "dormant" }),
          record("people.pending", "restricted", { state: "pending_review" }),
        ],
      });
      for (const permission of ["people.read", "people.dormant", "people.pending", "people.none"]) {
        const explained = await evaluator.explain({
          baseline: "restricted",
          permission,
          principal: as(sam),
          scopes: ["people.team:any"],
        });
        expect(explained.allowed, permission).toBe(true);
        expect(explained.sources).toEqual([expect.objectContaining({ kind: "platform-owner" })]);
      }
      await expect(
        evaluator.authorize({
          baseline: "restricted",
          permission: "people.read",
          principal: as(lee),
        }),
      ).resolves.toEqual({ allowed: false });
    });
  });

  describe("failures and batching", () => {
    it("propagates a facts failure as a sanitized error, never a decision", async () => {
      const evaluator = createAuthorizationEvaluator({
        facts: {
          readAuthorizationFacts: async () => {
            // A driver message with a connection string in it, built at run time.
            const url = new URL("postgresql://db.internal/x");
            url.username = "admin";
            url.password = "secret";
            throw new Error(`${url.toString()} relation does not exist`);
          },
        },
      });
      for (const [baseline, principal] of [
        ["public", ANONYMOUS_PRINCIPAL],
        ["authenticated", as(sam)],
        ["restricted", as(sam)],
      ] as const) {
        const failure = await evaluator
          .authorize({ baseline, permission: "people.read", principal })
          .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(AuthorizationEvaluationError);
        const text = `${String(failure)}\n${(failure as Error).stack ?? ""}`;
        expect(text).not.toMatch(/secret|db\.internal|relation/u);
      }
    });

    it("decides many permissions for one principal from one read, in request order", async () => {
      const { evaluator, read } = evaluatorOf({
        accounts: { [sam]: { grants: [grant("people.read")] } },
        records: [
          record("people.read"),
          record("people.edit"),
          record("people.profile", "authenticated"),
        ],
      });
      const decisions = await evaluator.authorizeMany(as(sam), [
        { baseline: "restricted", permission: "people.edit" },
        { baseline: "restricted", permission: "people.read" },
        { baseline: "authenticated", permission: "people.profile" },
        { baseline: "restricted", permission: "Not A Permission" },
      ]);
      expect(decisions.map((decision) => decision.allowed)).toEqual([false, true, true, false]);
      expect(read).toHaveBeenCalledTimes(1);
      expect(read.mock.calls[0]?.[0]).toMatchObject({
        endedSince: later(-30 * DAY),
        now: NOW,
        permissions: ["people.edit", "people.read", "people.profile"],
        userId: sam,
      });
    });
  });

  describe("explanations (ADR 0076 §8)", () => {
    it("names each source and the near misses: ended within 30 days, at another scope", async () => {
      const { evaluator } = evaluatorOf({
        accounts: {
          [sam]: {
            assignments: [
              assignment("Volunteers", ["people.read"], { scope: S("people.team:youth") }),
              assignment("Coordinators", ["people.read"], { expiresAt: later(-DAY) }),
            ],
            grants: [grant("people.read", { revokedAt: later(-2 * DAY) })],
          },
        },
        records: [record("people.read", "restricted", { approvedScopes: ["people.team"] })],
      });
      const explained = await evaluator.explain({
        baseline: "restricted",
        permission: "people.read",
        principal: as(sam),
        scopes: ["people.team:worship"],
      });
      expect(explained).toMatchObject({ allowed: false, outcome: "no-source", sources: [] });
      expect(
        explained.nearMisses.map((miss) => [miss.kind, miss.roleName ?? null, miss.why]).sort(),
      ).toEqual([
        ["grant", null, "revoked"],
        ["role", "Coordinators", "expired"],
        ["role", "Volunteers", "other-scope"],
      ]);
    });
  });
});

describe("the management permissions accept every declared scope type (ADR 0095 §3)", () => {
  const ASSIGN = "core.authorization.roles.assign";
  const MANAGE = "core.authorization.roles.manage";
  const world: World = {
    accounts: {
      [sam]: {
        assignments: [
          assignment("Team managers", [ASSIGN], { scope: S("m.team:1") }),
          assignment("Team admins", [MANAGE], { scope: S("m.team:1") }),
        ],
      },
    },
    records: [
      activeRecord(ASSIGN, "restricted"),
      activeRecord(MANAGE, "restricted"),
      // Module m's own permission approves m.team: the type is reviewed.
      activeRecord("m.read", "restricted", { approvedScopes: ["m.team"] }),
    ],
  };
  const ask = (
    evaluator: ReturnType<typeof createAuthorizationEvaluator>,
    permission: string,
    scopes: string[],
  ) =>
    evaluator
      .authorize({ baseline: "restricted", permission, principal: as(sam), scopes })
      .then((decision) => decision.allowed);

  it("counts a scoped roles.assign or grants.manage source only at a scope type a running module declares", async () => {
    const facts = factsOf(world).port;
    const declared = createAuthorizationEvaluator({
      declaredScopeTypes: new Set(["m.team"]),
      facts,
      now: () => NOW,
    });
    expect(await ask(declared, ASSIGN, ["m.team:1"])).toBe(true);
    expect(await ask(declared, ASSIGN, ["m.team:2"])).toBe(false);
    // Not declared by any running module (its module removed or disabled): inert.
    const other = createAuthorizationEvaluator({
      declaredScopeTypes: new Set(["m.site"]),
      facts,
      now: () => NOW,
    });
    expect(await ask(other, ASSIGN, ["m.team:1"])).toBe(false);
    const none = createAuthorizationEvaluator({ facts, now: () => NOW });
    expect(await ask(none, ASSIGN, ["m.team:1"])).toBe(false);
    const explained = await none.explain({
      baseline: "restricted",
      permission: ASSIGN,
      principal: as(sam),
      scopes: ["m.team:1"],
    });
    expect(explained.nearMisses.map((entry) => entry.why)).toEqual(["scope-type-not-accepted"]);
  });

  it("counts it only once the owning module's records have been reviewed", async () => {
    const declaredTeam = new Set(["m.team"]);
    const at = async (records: World["records"]) =>
      ask(
        createAuthorizationEvaluator({
          declaredScopeTypes: declaredTeam,
          facts: factsOf({ ...world, records }).port,
          now: () => NOW,
        }),
        ASSIGN,
        ["m.team:1"],
      );
    const core = [activeRecord(ASSIGN, "restricted"), activeRecord(MANAGE, "restricted")];
    // Removed (dormant), returned (waiting for review), or never approving the type: inert.
    for (const state of ["dormant", "pending_review"] as const) {
      expect(
        await at([
          ...core,
          activeRecord("m.read", "restricted", { approvedScopes: ["m.team"], state }),
        ]),
        state,
      ).toBe(false);
    }
    expect(await at([...core, activeRecord("m.read", "restricted")])).toBe(false);
    // Another module approving m.team does not review it for its owner.
    expect(
      await at([...core, activeRecord("x.read", "restricted", { approvedScopes: ["m.team"] })]),
    ).toBe(false);
    // Reviewed: active and approving it.
    expect(
      await at([...core, activeRecord("m.read", "restricted", { approvedScopes: ["m.team"] })]),
    ).toBe(true);
  });

  it("counts no source at a scope type no installed module owns (ADR 0076 §2), for any permission", async () => {
    const crossModule: World = {
      accounts: {
        [sam]: {
          assignments: [
            assignment("Campus readers", ["r.read"], { scope: S("s.campus:main") }),
            assignment("Campus managers", [ASSIGN], { scope: S("s.campus:main") }),
          ],
        },
      },
      records: [
        activeRecord(ASSIGN, "restricted"),
        activeRecord("r.read", "restricted", { approvedScopes: ["s.campus"] }),
        activeRecord("s.read", "restricted", { approvedScopes: ["s.campus"] }),
      ],
    };
    const at = async (installed: readonly string[] | undefined, permission: string) =>
      ask(
        createAuthorizationEvaluator({
          declaredScopeTypes: new Set(["s.campus"]),
          facts: factsOf(crossModule).port,
          ...(installed === undefined ? {} : { installedScopeTypes: new Set(installed) }),
          now: () => NOW,
        }),
        permission,
        ["s.campus:main"],
      );
    expect(await at(["s.campus"], "r.read")).toBe(true);
    expect(await at(undefined, "r.read")).toBe(true);
    // The owner is gone: another module's permission at its type is inert.
    expect(await at([], "r.read")).toBe(false);
  });

  it("gives no other permission a scope type it does not name, roles.manage included", async () => {
    const declared = createAuthorizationEvaluator({
      declaredScopeTypes: new Set(["m.team"]),
      facts: factsOf(world).port,
      now: () => NOW,
    });
    expect(await ask(declared, MANAGE, ["m.team:1"])).toBe(false);
  });
});

describe("holdings: where a principal holds each permission (ADR 0094 §3)", () => {
  const world = (account: Account): World => ({
    accounts: { [sam]: account },
    records: [
      activeRecord("m.a", "restricted", { approvedScopes: ["m.team"] }),
      activeRecord("m.b", "restricted", { approvedImplies: ["m.a"], approvedScopes: ["m.team"] }),
      activeRecord("m.c", "restricted"),
      activeRecord("m.d", "authenticated"),
      activeRecord("m.e", "restricted", { approvedScopes: ["m.team"], state: "dormant" }),
    ],
  });
  const sources: Account = {
    assignments: [assignment("Team", ["m.b"], { scope: S("m.team:1") })],
    grants: [
      grant("m.a", { scope: S("m.team:2") }),
      // A scope type m.a does not accept, an ended grant, and a suspended permission's grant.
      grant("m.a", { scope: S("x.other:1") }),
      grant("m.a", { revokedAt: later(-DAY), scope: S("m.team:3") }),
      grant("m.c"),
      grant("m.e", { scope: S("m.team:1") }),
    ],
  };
  // Each asked under its declared baseline; m.d is declared, and approved, `authenticated`.
  const requests = ["m.a", "m.b", "m.c", "m.d", "m.e"].map((permission) => ({
    baseline: permission === "m.d" ? ("authenticated" as const) : ("restricted" as const),
    permission: P(permission),
  }));

  it("reads every permission's holding from one read of the facts", async () => {
    const { evaluator, read } = evaluatorOf(world(sources));
    expect(await evaluator.holdingsMany(as(sam), requests)).toEqual([
      // Through the role at m.team:1, by implication, and directly at m.team:2.
      { kind: "scopes", scopes: ["m.team:1", "m.team:2"] },
      { kind: "scopes", scopes: ["m.team:1"] },
      { kind: "all" },
      // An `authenticated` baseline: every signed-in Account, everywhere.
      { kind: "all" },
      // Dormant: a scoped source of it is preserved, but holds nothing.
      { kind: "none" },
    ]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("is everything for an owner, nothing for a deactivated Account, and the baseline for nobody signed in", async () => {
    const owner = evaluatorOf(world({ ...sources, owner: true })).evaluator;
    expect((await owner.holdingsMany(as(sam), requests)).map((holding) => holding.kind)).toEqual([
      "all",
      "all",
      "all",
      "all",
      "all",
    ]);
    const deactivated = evaluatorOf(world({ ...sources, deactivated: true })).evaluator;
    expect(
      (await deactivated.holdingsMany(as(sam), requests)).map((holding) => holding.kind),
    ).toEqual(["none", "none", "none", "none", "none"]);
    const anonymous = evaluatorOf(world(sources)).evaluator;
    expect(
      await anonymous.holdingsMany(ANONYMOUS_PRINCIPAL, [
        { baseline: "public", permission: P("m.c") },
        { baseline: "authenticated", permission: P("m.d") },
      ]),
    ).toEqual([{ kind: "none" }, { kind: "none" }]);
  });

  it("denies a malformed request without reading", async () => {
    const { evaluator, read } = evaluatorOf(world(sources));
    expect(
      await evaluator.holdingsMany(as(sam), [{ baseline: "nope", permission: "Not A Permission" }]),
    ).toEqual([{ kind: "none" }]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("ADR 0076's scenarios, at the evaluator", () => {
  it("1. a volunteer in two ministries: allowed at each, denied at a third, and one revocation is one scope", async () => {
    const records = [
      record("scheduling.roster.view", "restricted", { approvedScopes: ["people.ministry"] }),
    ];
    const at = (scope: string) => ({ scope: S(`people.ministry:${scope}`) });
    const decide = async (assignments: AuthorizationAssignmentFact[], ministry: string) =>
      (
        await evaluatorOf({ accounts: { [sam]: { assignments } }, records }).evaluator.authorize({
          baseline: "restricted",
          permission: "scheduling.roster.view",
          principal: as(sam),
          scopes: [`people.ministry:${ministry}`],
        })
      ).allowed;
    const both = [
      assignment("Ministry Volunteer", ["scheduling.roster.view"], at("youth")),
      assignment("Ministry Volunteer", ["scheduling.roster.view"], at("worship")),
    ];
    expect(await decide(both, "youth")).toBe(true);
    expect(await decide(both, "worship")).toBe(true);
    expect(await decide(both, "children")).toBe(false);
    const revoked = [
      both[0] as AuthorizationAssignmentFact,
      { ...(both[1] as AuthorizationAssignmentFact), revokedAt: later(-1) },
    ];
    expect(await decide(revoked, "youth")).toBe(true);
    expect(await decide(revoked, "worship")).toBe(false);
  });

  it("2. a role that expires: denied after, and explained as expired", async () => {
    const { evaluator } = evaluatorOf({
      accounts: {
        [lee]: {
          assignments: [
            assignment("Event Coordinator", ["events.manage"], { expiresAt: later(-60_000) }),
          ],
        },
      },
      records: [record("events.manage")],
    });
    const explained = await evaluator.explain({
      baseline: "restricted",
      permission: "events.manage",
      principal: as(lee),
    });
    expect(explained.allowed).toBe(false);
    expect(explained.nearMisses).toEqual([
      expect.objectContaining({ roleName: "Event Coordinator", why: "expired" }),
    ]);
  });

  it("3. a temporary grant includes what it implies, and both end together", async () => {
    const records = [
      record("media.livestream.schedule", "restricted", {
        approvedImplies: ["media.livestream.view"],
      }),
      record("media.livestream.view"),
    ];
    const decide = async (expiresAt: Date, permission: string) =>
      (
        await evaluatorOf({
          accounts: { [sam]: { grants: [grant("media.livestream.schedule", { expiresAt })] } },
          records,
        }).evaluator.authorize({ baseline: "restricted", permission, principal: as(sam) })
      ).allowed;
    expect(await decide(later(DAY), "media.livestream.view")).toBe(true);
    expect(await decide(later(-DAY), "media.livestream.schedule")).toBe(false);
    expect(await decide(later(-DAY), "media.livestream.view")).toBe(false);
  });

  it("4. a revoked administrator's role stops authorizing at the next check, but a platform owner keeps the bypass", async () => {
    const records = [record("core.modules.lifecycle.manage")];
    const revokedRole = assignment("Administrators", ["core.modules.lifecycle.manage"], {
      revokedAt: later(-1),
    });
    for (const [owner, allowed] of [
      [false, false],
      [true, true],
    ] as const) {
      const { evaluator } = evaluatorOf({
        accounts: { [sam]: { assignments: [revokedRole], owner } },
        records,
      });
      await expect(
        evaluator.authorize({
          baseline: "restricted",
          permission: "core.modules.lifecycle.manage",
          principal: as(sam),
        }),
      ).resolves.toEqual({ allowed });
    }
  });

  it("5. a module checks one resource against its group and ministry", async () => {
    const records = [
      record("calendar.events.edit", "restricted", {
        approvedScopes: ["groups.group", "people.ministry"],
      }),
    ];
    const candidates = ["groups.group:G", "people.ministry:youth"];
    const decide = async (scope: string) =>
      (
        await evaluatorOf({
          accounts: { [sam]: { grants: [grant("calendar.events.edit", { scope: S(scope) })] } },
          records,
        }).evaluator.authorize({
          baseline: "restricted",
          permission: "calendar.events.edit",
          principal: as(sam),
          scopes: candidates,
        })
      ).allowed;
    expect(await decide("people.ministry:youth")).toBe(true);
    expect(await decide("groups.group:G")).toBe(true);
    expect(await decide("groups.group:H")).toBe(false);
  });

  it("6. Signage: a custom role works; removal suspends it; reinstalling waits for review; reactivation restores it", async () => {
    const permissions = ["signage.view", "signage.timelines.manage", "signage.assets.manage"];
    const editor = assignment("Signage editor", permissions);
    const decide = async (state: AuthorizationPermissionRecordFact["state"]) =>
      (
        await evaluatorOf({
          accounts: { [sam]: { assignments: [editor] } },
          records: permissions.map((id) => record(id, "restricted", { state })),
        }).evaluator.authorizeMany(
          as(sam),
          permissions.map((permission) => ({ baseline: "restricted", permission })),
        )
      ).map((decision) => decision.allowed);
    expect(await decide("active")).toEqual([true, true, true]);
    expect(await decide("dormant")).toEqual([false, false, false]);
    expect(await decide("pending_review")).toEqual([false, false, false]);
    expect(await decide("active")).toEqual([true, true, true]);
  });
});

/** A seeded generator, so a failing case can be replayed from its seed. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PERMS = ["m.a", "m.b", "m.c", "m.d", "o.a"] as const;
const TYPES = ["m.team", "m.site"] as const;
// A typeless scope, which the contracts allow, among the typed ones.
const SCOPES = ["m.team:1", "m.team:2", "m.site:1", "x.other:1", "legacy-1"] as const;

function generate(seed: number): {
  world: World;
  request: { baseline: PermissionBaseline; permission: string; scopes: string[] };
  principal: EkklesiaPrincipal;
} {
  const r = random(seed);
  const pick = <T>(values: readonly T[]) => values[Math.floor(r() * values.length)] as T;
  const some = <T>(values: readonly T[]) => values.filter(() => r() < 0.4);
  const baselines: PermissionBaseline[] = ["public", "authenticated", "restricted"];
  const records = PERMS.filter(() => r() < 0.9).map((id) =>
    record(id, r() < 0.7 ? "restricted" : pick(baselines), {
      approvedImplies: some(PERMS.filter((other) => other !== id)),
      approvedRelationshipGrantable: r() < 0.6,
      approvedScopes: some(TYPES),
      state: r() < 0.75 ? "active" : pick(["dormant", "pending_review"] as const),
    }),
  );
  const when = () => (r() < 0.6 ? null : later((r() - 0.5) * 4 * DAY));
  const scope = () => (r() < 0.5 ? null : S(pick(SCOPES)));
  const grants = Array.from({ length: Math.floor(r() * 4) }, () =>
    grant(pick(PERMS), {
      expiresAt: when(),
      revokedAt: r() < 0.15 ? later(-r() * DAY) : null,
      scope: scope(),
      sourceKind: r() < 0.3 ? "relationship" : "explicit",
    }),
  );
  const assignments = Array.from({ length: Math.floor(r() * 3) }, () =>
    assignment(pick(["A", "B"]), some(PERMS), {
      expiresAt: when(),
      revokedAt: r() < 0.15 ? later(-r() * DAY) : null,
      roleArchivedAt: r() < 0.15 ? later(-r() * DAY) : null,
      scope: scope(),
    }),
  );
  const principal = r() < 0.1 ? ANONYMOUS_PRINCIPAL : as(sam);
  return {
    principal,
    request: {
      baseline: r() < 0.8 ? "restricted" : pick(baselines),
      permission: pick(PERMS),
      scopes: some(SCOPES),
    },
    world: {
      accounts: {
        [sam]: { assignments, deactivated: r() < 0.1, grants, owner: r() < 0.1 },
      },
      records,
    },
  };
}

/**
 * ADR 0076 §5 written again, independently and plainly, from the facts, for the property tests: a
 * fixed-point closure instead of a queue, and every rule spelled out once.
 */
function reference(
  world: World,
  request: { baseline: PermissionBaseline; permission: string; scopes: readonly string[] },
  principal: EkklesiaPrincipal,
): boolean {
  const rank = { authenticated: 1, public: 0, restricted: 2 } as const;
  const target = world.records.find((row) => row.permissionId === request.permission);
  const account =
    principal.kind === "authenticated" ? world.accounts?.[principal.userId] : undefined;
  const effective =
    target === undefined
      ? request.baseline
      : rank[target.approvedBaseline] > rank[request.baseline]
        ? target.approvedBaseline
        : request.baseline;
  if (principal.kind !== "authenticated") {
    return target?.state === "active" && effective === "public";
  }
  if (account?.deactivated) {
    return target?.state === "active" && effective === "public";
  }
  if (account?.owner) {
    return true;
  }
  if (target === undefined || target.state !== "active") {
    return false;
  }
  if (effective !== "restricted") {
    return true;
  }
  const same = world.records.filter(
    (row) => row.moduleId === target.moduleId && row.state === "active",
  );
  // Which permissions yield the target at scope type `type` (undefined: unscoped).
  const yields = (type: string | undefined): Set<string> => {
    const ok = (row: AuthorizationPermissionRecordFact) =>
      type === undefined || row.approvedScopes.includes(type);
    const result = new Set<string>(ok(target) ? [target.permissionId] : []);
    let grew = result.size > 0;
    while (grew) {
      grew = false;
      for (const row of same) {
        if (
          !result.has(row.permissionId) &&
          ok(row) &&
          row.approvedImplies.some((id) => result.has(id))
        ) {
          result.add(row.permissionId);
          grew = true;
        }
      }
    }
    return result;
  };
  const live = (expiresAt: Date | null, revokedAt: Date | null) =>
    revokedAt === null && (expiresAt === null || expiresAt.getTime() > NOW.getTime());
  const counts = (permissionId: string, scope: AuthorizationScope | null) => {
    if (scope === null) {
      return yields(undefined).has(permissionId);
    }
    if (!request.scopes.includes(scope)) {
      return false;
    }
    return yields(scope.includes(":") ? scope.split(":")[0] : "").has(permissionId);
  };
  // A relationship grant counts only while its own permission's approved declaration allows them.
  const approved = (permissionId: string) =>
    world.records.find((row) => row.permissionId === permissionId)
      ?.approvedRelationshipGrantable === true;
  for (const held of account?.grants ?? []) {
    if (held.sourceKind === "relationship" && !approved(held.permissionId)) continue;
    if (live(held.expiresAt, held.revokedAt) && counts(held.permissionId, held.scope)) return true;
  }
  for (const held of account?.assignments ?? []) {
    if (!live(held.expiresAt, held.revokedAt) || held.roleArchivedAt !== null) continue;
    if (held.permissionIds.some((id) => counts(id, held.scope))) return true;
  }
  return false;
}

describe("properties (ADR 0076 §5's invariants)", () => {
  const SEEDS = 600;

  it("agrees with an independent reference of §5, and explain agrees with authorize, for every generated case", async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const { world, request, principal } = generate(seed);
      const { evaluator } = evaluatorOf(world);
      const decision = await evaluator.authorize({ ...request, principal });
      const explained = await evaluator.explain({ ...request, principal });
      const [batched] = await evaluator.authorizeMany(principal, [request]);
      const expected = reference(world, request, principal);
      expect(decision.allowed, `seed ${seed}`).toBe(expected);
      expect(explained.allowed, `seed ${seed}`).toBe(expected);
      expect(batched?.allowed, `seed ${seed}`).toBe(expected);
      expect(explained.sources.length > 0, `seed ${seed}`).toBe(expected);
    }
  });

  it("lists only sources that are live and match the candidate scopes", async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const { world, request, principal } = generate(seed);
      const explained = await evaluatorOf(world).evaluator.explain({ ...request, principal });
      for (const source of explained.sources) {
        expect(source.scope === null || request.scopes.includes(source.scope), `seed ${seed}`).toBe(
          true,
        );
        expect(
          source.expiresAt === null || new Date(source.expiresAt).getTime() > NOW.getTime(),
          `seed ${seed}`,
        ).toBe(true);
      }
    }
  });

  it("holds where it authorizes: for every generated case, authorize at any candidate scopes agrees with the holding (ADR 0094 §3)", async () => {
    const allows = (holding: AuthorizationHolding, scopes: readonly string[]) =>
      holding.kind === "all" ||
      (holding.kind === "unscoped" && scopes.length === 0) ||
      (holding.kind === "scopes" && scopes.some((scope) => holding.scopes.includes(S(scope))));
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const { world, request, principal } = generate(seed);
      const { evaluator } = evaluatorOf(world);
      const [holding] = await evaluator.holdingsMany(principal, [
        { baseline: request.baseline, permission: request.permission },
      ]);
      if (holding === undefined) throw new Error(`seed ${seed}: no holding`);
      // The request's own candidates, none, and each scope alone.
      for (const scopes of [request.scopes, [], ...SCOPES.map((scope) => [scope])]) {
        const { allowed } = await evaluator.authorize({ ...request, principal, scopes });
        expect(allows(holding, scopes), `seed ${seed} at ${JSON.stringify(scopes)}`).toBe(allowed);
      }
      if (holding.kind === "scopes") {
        expect(holding.scopes.length, `seed ${seed}`).toBeGreaterThan(0);
        expect([...holding.scopes].sort(), `seed ${seed}`).toEqual(holding.scopes);
      }
    }
  });

  it("is monotone: adding a live source never removes access, and removing one never adds it", async () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const { world, request, principal } = generate(seed);
      const account = world.accounts?.[sam] ?? {};
      const extra = grant(PERMS[seed % PERMS.length] as string, {
        scope: seed % 3 === 0 ? S(SCOPES[seed % SCOPES.length] as string) : null,
      });
      const decide = async (next: Account) =>
        (
          await evaluatorOf({ ...world, accounts: { [sam]: next } }).evaluator.authorize({
            ...request,
            principal,
          })
        ).allowed;
      const before = await decide(account);
      const added = await decide({ ...account, grants: [...(account.grants ?? []), extra] });
      const removed = await decide({ ...account, grants: (account.grants ?? []).slice(1) });
      expect(!before || added, `seed ${seed}: adding removed access`).toBe(true);
      expect(before || !removed, `seed ${seed}: removing added access`).toBe(true);
    }
  });
});
