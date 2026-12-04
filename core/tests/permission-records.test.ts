import type { PermissionBaseline } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  diffPermissionRecords,
  normalizedSet,
  noWiderThan,
  type ObservedPermission,
  type PermissionDeclarationSnapshot,
  type PermissionRecord,
  type PermissionRecordState,
} from "../src/authorization/permission-records.js";

/** ADR 0076 §11 and ADR 0087 §2's table, as the pure comparison. The database side is
 * `role-permission-records.integration.ts`. */

function declaration(
  overrides: Partial<{
    baseline: PermissionBaseline;
    scopes: string[];
    implies: string[];
    description: string;
    moduleVersion: string | null;
    relationshipGrantable: boolean | undefined;
  }> = {},
): PermissionDeclarationSnapshot {
  return {
    baseline: overrides.baseline ?? "restricted",
    description: overrides.description ?? "Edit things.",
    implies: normalizedSet(overrides.implies ?? []),
    moduleVersion: overrides.moduleVersion === undefined ? "1.0.0" : overrides.moduleVersion,
    ...(overrides.relationshipGrantable === undefined
      ? {}
      : { relationshipGrantable: overrides.relationshipGrantable }),
    scopes: normalizedSet(overrides.scopes ?? []),
  };
}

function observed(
  permissionId: string,
  decl: PermissionDeclarationSnapshot = declaration(),
): ObservedPermission {
  return { declaration: decl, moduleId: permissionId.split(".")[0] ?? null, permissionId };
}

function recorded(
  permissionId: string,
  state: PermissionRecordState,
  approved: PermissionDeclarationSnapshot = declaration(),
  pending: PermissionDeclarationSnapshot | null = null,
): PermissionRecord {
  return {
    approved,
    moduleId: permissionId.split(".")[0] ?? null,
    pending,
    permissionId,
    state,
  };
}

const actions = (changes: ReturnType<typeof diffPermissionRecords>) =>
  changes.map((change) => [
    change.permissionId,
    change.record.state,
    change.actions.map((entry) => entry.action),
  ]);

describe("the startup comparison of the registry with the permission records", () => {
  it("records every permission of a first start active, with nothing pending", () => {
    const changes = diffPermissionRecords(
      [],
      [observed("signage.view"), observed("signage.timelines.manage")],
    );
    expect(actions(changes)).toEqual([
      ["signage.timelines.manage", "active", ["permission.registered"]],
      ["signage.view", "active", ["permission.registered"]],
    ]);
    expect(changes.every((change) => change.created && change.record.pending === null)).toBe(true);
  });

  it("changes nothing on an ordinary restart, or for a new description or module version", () => {
    const records = [recorded("signage.view", "active")];
    expect(diffPermissionRecords(records, [observed("signage.view")])).toEqual([]);
    expect(
      diffPermissionRecords(records, [
        observed("signage.view", declaration({ description: "Look.", moduleVersion: "1.1.0" })),
      ]),
    ).toEqual([]);
  });

  it("makes a missing permission dormant, and leaves a dormant one alone", () => {
    const pending = declaration({ implies: ["signage.view"] });
    expect(
      actions(
        diffPermissionRecords(
          [
            recorded("signage.a", "active", declaration(), pending),
            recorded("signage.b", "pending_review", declaration(), pending),
            recorded("signage.c", "dormant"),
          ],
          [],
        ),
      ),
    ).toEqual([
      ["signage.a", "dormant", ["permission.dormant"]],
      ["signage.b", "dormant", ["permission.dormant"]],
    ]);
    // A dormant record keeps its approved declaration and holds nothing pending.
    const [change] = diffPermissionRecords(
      [recorded("signage.a", "active", declaration(), pending)],
      [],
    );
    expect(change?.record.pending).toBeNull();
    expect(change?.record.approved).toEqual(declaration());
  });

  it("holds a returning permission for review, with what returned pending", () => {
    const returned = declaration({ moduleVersion: "2.0.0" });
    const [change] = diffPermissionRecords(
      [recorded("signage.view", "dormant")],
      [observed("signage.view", returned)],
    );
    expect(change?.record).toMatchObject({ pending: returned, state: "pending_review" });
    expect(change?.actions).toEqual([{ action: "permission.returned" }]);
    // Identical or narrower, it still waits: reactivating is an administrator's decision.
    const [narrower] = diffPermissionRecords(
      [recorded("signage.view", "dormant", declaration({ baseline: "authenticated" }))],
      [observed("signage.view")],
    );
    expect(narrower?.record.state).toBe("pending_review");
  });

  it("keeps what is pending review current, without reactivating it (review of #242)", () => {
    // Returned in 2.0.0; still waiting.
    const pending = declaration({ moduleVersion: "2.0.0" });
    const records = [recorded("signage.view", "pending_review", declaration(), pending)];
    // An ordinary restart: nothing.
    expect(diffPermissionRecords(records, [observed("signage.view", pending)])).toEqual([]);
    // Version only: the pending declaration becomes 3.0.0's, recorded as a refresh, still waiting.
    const v3 = declaration({ moduleVersion: "3.0.0" });
    const [version] = diffPermissionRecords(records, [observed("signage.view", v3)]);
    expect(version?.actions).toEqual([{ action: "permission.pending.refreshed" }]);
    expect(version?.record).toMatchObject({
      approved: declaration(),
      pending: v3,
      state: "pending_review",
    });
    // Description only: the same.
    const described = declaration({ description: "Look at screens.", moduleVersion: "2.0.0" });
    const [description] = diffPermissionRecords(records, [observed("signage.view", described)]);
    expect(description?.actions).toEqual([{ action: "permission.pending.refreshed" }]);
    expect(description?.record.pending).toEqual(described);
    // A new meaning while waiting is a return of its own, still waiting.
    const wider = declaration({ implies: ["signage.view.extra"], moduleVersion: "3.0.0" });
    const [change] = diffPermissionRecords(records, [observed("signage.view", wider)]);
    expect(change?.actions).toEqual([{ action: "permission.returned" }]);
    expect(change?.record).toMatchObject({ pending: wider, state: "pending_review" });
    // Never reactivated, whatever arrives.
    for (const next of [pending, v3, described, wider, declaration()]) {
      for (const result of diffPermissionRecords(records, [observed("signage.view", next)])) {
        expect(result.record.state).toBe("pending_review");
      }
    }
  });

  it("applies a narrowing at once", () => {
    const approved = declaration({
      baseline: "authenticated",
      implies: ["signage.view"],
      scopes: ["groups.group"],
    });
    const narrower = declaration({ baseline: "restricted", moduleVersion: "1.1.0" });
    const [change] = diffPermissionRecords(
      [recorded("signage.edit", "active", approved)],
      [observed("signage.edit", narrower)],
    );
    expect(change?.actions).toEqual([
      { action: "permission.declaration.narrowed", pendingCleared: false },
    ]);
    expect(change?.record).toMatchObject({ approved: narrower, pending: null, state: "active" });
  });

  it("holds an expansion for review, keeping the approved declaration in force", () => {
    for (const wider of [
      declaration({ implies: ["signage.view"] }),
      declaration({ scopes: ["groups.group"] }),
      declaration({ baseline: "authenticated" }),
    ]) {
      const [change] = diffPermissionRecords(
        [recorded("signage.edit", "active")],
        [observed("signage.edit", wider)],
      );
      expect(change?.actions).toEqual([{ action: "permission.declaration.expanded" }]);
      expect(change?.record).toMatchObject({
        approved: declaration(),
        pending: wider,
        state: "active",
      });
    }
  });

  it("records an expansion once, keeps it current, and records it again only when it widens differently", () => {
    const wider = declaration({ implies: ["signage.view"] });
    const records = [recorded("signage.edit", "active", declaration(), wider)];
    expect(diffPermissionRecords(records, [observed("signage.edit", wider)])).toEqual([]);
    // The same expansion in another module version: a refresh; the approved one stays in force.
    const later = declaration({ implies: ["signage.view"], moduleVersion: "1.2" });
    const [refresh] = diffPermissionRecords(records, [observed("signage.edit", later)]);
    expect(refresh?.actions).toEqual([{ action: "permission.pending.refreshed" }]);
    expect(refresh?.record).toMatchObject({
      approved: declaration(),
      pending: later,
      state: "active",
    });
    const widest = declaration({ implies: ["signage.view", "signage.other"] });
    expect(actions(diffPermissionRecords(records, [observed("signage.edit", widest)]))).toEqual([
      ["signage.edit", "active", ["permission.declaration.expanded"]],
    ]);
  });

  it("leaves an active permission's approved declaration as it was approved", () => {
    // A newer version or description with the same meaning changes nothing: the approved
    // declaration records what was approved, and when (ADR 0087 §2).
    expect(
      diffPermissionRecords(
        [recorded("signage.view", "active")],
        [
          observed(
            "signage.view",
            declaration({ description: "New words.", moduleVersion: "9.0.0" }),
          ),
        ],
      ),
    ).toEqual([]);
  });

  it("clears an expansion the module withdrew", () => {
    const wider = declaration({ implies: ["signage.view"] });
    const [change] = diffPermissionRecords(
      [recorded("signage.edit", "active", declaration(), wider)],
      [observed("signage.edit")],
    );
    expect(change?.actions).toEqual([
      { action: "permission.declaration.narrowed", pendingCleared: true },
    ]);
    expect(change?.record).toMatchObject({ approved: declaration(), pending: null });
  });

  it("splits a change that narrows and widens: the common part at once, the rest for review", () => {
    // One `implies` target replaced by another: the dropped one goes at once, the new one waits.
    const approved = declaration({ implies: ["signage.a", "signage.b"] });
    const next = declaration({ implies: ["signage.b", "signage.c"], moduleVersion: "2.0.0" });
    const [change] = diffPermissionRecords(
      [recorded("signage.edit", "active", approved)],
      [observed("signage.edit", next)],
    );
    expect(change?.actions).toEqual([
      { action: "permission.declaration.narrowed", pendingCleared: false },
      { action: "permission.declaration.expanded" },
    ]);
    expect(change?.record.approved.implies).toEqual(["signage.b"]);
    expect(change?.record.pending).toEqual(next);
    // Whatever is approved never gives more than either declaration.
    expect(noWiderThan(change?.record.approved ?? approved, approved)).toBe(true);
    expect(noWiderThan(change?.record.approved ?? approved, next)).toBe(true);
  });

  describe("the relationship-grant flag (ADR 0096 §7)", () => {
    const flagged = (overrides: Parameters<typeof declaration>[0] = {}) =>
      declaration({ relationshipGrantable: true, ...overrides });

    it("holds an existing permission's new flag for review, keeping relationship grants of it ineffective", () => {
      for (const approved of [declaration(), declaration({ relationshipGrantable: false })]) {
        const [change] = diffPermissionRecords(
          [recorded("signage.edit", "active", approved)],
          [observed("signage.edit", flagged())],
        );
        expect(change?.actions).toEqual([{ action: "permission.declaration.expanded" }]);
        expect(change?.record).toMatchObject({ approved, pending: flagged(), state: "active" });
        expect(change?.record.approved.relationshipGrantable === true).toBe(false);
      }
    });

    it("applies a withdrawn flag at once, and clears a pending flag the module withdrew", () => {
      const [narrowed] = diffPermissionRecords(
        [recorded("signage.edit", "active", flagged())],
        [observed("signage.edit", declaration({ relationshipGrantable: false }))],
      );
      expect(narrowed?.actions).toEqual([
        { action: "permission.declaration.narrowed", pendingCleared: false },
      ]);
      expect(narrowed?.record.approved.relationshipGrantable).toBe(false);
      expect(narrowed?.record.pending).toBeNull();
      // Pending, then withdrawn before anyone accepted it.
      const [cleared] = diffPermissionRecords(
        [recorded("signage.edit", "active", declaration(), flagged())],
        [observed("signage.edit", declaration())],
      );
      expect(cleared?.record).toMatchObject({ approved: declaration(), pending: null });
    });

    it("keeps an approved flag across a narrowing of something else, and drops it only when the module does", () => {
      const approved = flagged({ scopes: ["signage.site", "signage.team"] });
      const [change] = diffPermissionRecords(
        [recorded("signage.edit", "active", approved)],
        [observed("signage.edit", flagged({ scopes: ["signage.team"] }))],
      );
      expect(change?.record.approved).toMatchObject({
        relationshipGrantable: true,
        scopes: ["signage.team"],
      });
      expect(change?.record.pending).toBeNull();
    });

    it("splits a narrowing from a new flag: the narrowing at once, the flag for review", () => {
      const approved = declaration({ scopes: ["signage.site", "signage.team"] });
      const next = flagged({ scopes: ["signage.team"] });
      const [change] = diffPermissionRecords(
        [recorded("signage.edit", "active", approved)],
        [observed("signage.edit", next)],
      );
      expect(change?.actions).toEqual([
        { action: "permission.declaration.narrowed", pendingCleared: false },
        { action: "permission.declaration.expanded" },
      ]);
      expect(change?.record.approved).toMatchObject({
        relationshipGrantable: false,
        scopes: ["signage.team"],
      });
      expect(change?.record.pending).toEqual(next);
    });

    it("registers a new permission's flag as held, approving the rest of its declaration at once (ADR 0076 §11)", () => {
      const next = flagged({ implies: ["signage.view"], scopes: ["signage.team"] });
      const changes = diffPermissionRecords([], [observed("signage.edit", next)]);
      expect(actions(changes)).toEqual([
        ["signage.edit", "active", ["permission.registered", "permission.declaration.expanded"]],
      ]);
      expect(changes[0]?.created).toBe(true);
      expect(changes[0]?.record.approved).toEqual({ ...next, relationshipGrantable: false });
      expect(changes[0]?.record.pending).toEqual(next);
      // Without the flag, nothing waits.
      const plain = diffPermissionRecords([], [observed("signage.view", declaration())]);
      expect(plain[0]?.record.pending).toBeNull();
    });

    it("keeps a held flag held on every later start, until it is accepted", () => {
      const [first] = diffPermissionRecords([], [observed("signage.edit", flagged())]);
      const records = first === undefined ? [] : [first.record];
      expect(diffPermissionRecords(records, [observed("signage.edit", flagged())])).toEqual([]);
    });
  });

  it("never lets access widen without review, whatever the declarations", () => {
    const baselines: PermissionBaseline[] = ["public", "authenticated", "restricted"];
    const sets = [[], ["x.a"], ["x.b"], ["x.a", "x.b"]];
    // `undefined`: a record or declaration with no value, which is not approval (ADR 0096 §7).
    const flags = [undefined, false, true] as const;
    for (const [before, after] of baselines.flatMap((b1) =>
      baselines.flatMap((b2) =>
        sets.flatMap((i1) =>
          sets.flatMap((i2) =>
            sets.flatMap((s1) =>
              flags.flatMap((f1) =>
                flags.map((f2) => [
                  declaration({ baseline: b1, implies: i1, relationshipGrantable: f1, scopes: s1 }),
                  declaration({
                    baseline: b2,
                    implies: i2,
                    relationshipGrantable: f2,
                    scopes: s1.slice(0, 1),
                  }),
                ]),
              ),
            ),
          ),
        ),
      ),
    ) as [PermissionDeclarationSnapshot, PermissionDeclarationSnapshot][]) {
      const [change] = diffPermissionRecords(
        [recorded("x.p", "active", before)],
        [observed("x.p", after)],
      );
      const approved = change?.record.approved ?? before;
      expect(noWiderThan(approved, before)).toBe(true);
      expect(noWiderThan(approved, after)).toBe(true);
      // Anything wider than what was approved is pending, never approved.
      expect(change?.record.pending === null || change === undefined).toBe(
        noWiderThan(after, before),
      );
    }
  });
});

describe("a new permission never approves, by itself, a type whose approval would revive management (ADR 0095 §3; review of #254)", () => {
  const team = declaration({ scopes: ["people.team"] });
  const held = (changes: ReturnType<typeof diffPermissionRecords>, permissionId: string) => {
    const change = changes.find((entry) => entry.permissionId === permissionId);
    return {
      actions: change?.actions.map((entry) => entry.action),
      approved: change?.record.approved.scopes,
      pending: change?.record.pending?.scopes ?? null,
      state: change?.record.state,
    };
  };

  const managed = { managedScopeTypes: new Set(["people.team"]) };
  const HELD = {
    actions: ["permission.registered", "permission.declaration.expanded"],
    approved: [],
    pending: ["people.team"],
    state: "active",
  };

  it("holds its module's type while preserved management sits at it, whether a record waits or none does", () => {
    for (const existing of [
      recorded("people.read", "dormant", team),
      recorded("people.read", "pending_review", team, team),
      recorded("people.read", "active", declaration()),
    ]) {
      const changes = diffPermissionRecords(
        [existing],
        [
          observed("people.read", existing.state === "active" ? declaration() : team),
          observed("people.extra", team),
        ],
        managed,
      );
      expect(held(changes, "people.extra"), existing.state).toEqual(HELD);
    }
  });

  it("does not hold a type no preserved management sits at, even while a waiting record approves it", () => {
    for (const state of ["dormant", "pending_review"] as const) {
      const changes = diffPermissionRecords(
        [recorded("people.read", state, team)],
        [observed("people.read", team), observed("people.extra", team)],
      );
      expect(held(changes, "people.extra"), state).toEqual({
        actions: ["permission.registered"],
        approved: ["people.team"],
        pending: null,
        state: "active",
      });
    }
  });

  it("holds it when the type's only active approver stops approving it in the same start", () => {
    // Narrowed away from the type, in the same comparison.
    expect(
      held(
        diffPermissionRecords(
          [recorded("people.read", "active", team)],
          [observed("people.read", declaration()), observed("people.extra", team)],
          managed,
        ),
        "people.extra",
      ),
    ).toEqual(HELD);
    // No longer declared, so dormant, in the same comparison.
    expect(
      held(
        diffPermissionRecords(
          [recorded("people.read", "active", team)],
          [observed("people.extra", team)],
          managed,
        ),
        "people.extra",
      ),
    ).toEqual(HELD);
  });

  it("holds every new permission in one start, whatever order they are compared in", () => {
    const one = [observed("people.aaa", team), observed("people.zzz", team)];
    for (const order of [one, [...one].reverse()]) {
      const changes = diffPermissionRecords(
        [recorded("people.read", "dormant", team)],
        order,
        managed,
      );
      expect(held(changes, "people.aaa")).toEqual(HELD);
      expect(held(changes, "people.zzz")).toEqual(HELD);
    }
  });

  it("approves it at once when an active record already approves it, for a new module, or for another module's type", () => {
    // Already reviewed: an active record of the module approves it.
    expect(
      held(
        diffPermissionRecords(
          [recorded("people.read", "active", team)],
          [observed("people.read", team), observed("people.extra", team)],
          { managedScopeTypes: new Set(["people.team"]) },
        ),
        "people.extra",
      ),
    ).toEqual({
      actions: ["permission.registered"],
      approved: ["people.team"],
      pending: null,
      state: "active",
    });
    // A new module: nothing waits, and no management is preserved.
    expect(
      held(diffPermissionRecords([], [observed("people.extra", team)]), "people.extra").pending,
    ).toBeNull();
    // Another module's type is reviewed by its own owner, never held here.
    const campus = declaration({ scopes: ["sites.campus"] });
    expect(
      held(
        diffPermissionRecords(
          [recorded("rosters.read", "dormant", campus)],
          [observed("rosters.read", campus), observed("rosters.extra", campus)],
          { managedScopeTypes: new Set(["sites.campus"]) },
        ),
        "rosters.extra",
      ).pending,
    ).toBeNull();
  });

  it("keeps the hold, unchanged, on every later start, and in permission-id order", () => {
    const first = diffPermissionRecords(
      [recorded("people.read", "pending_review", team, team)],
      [observed("people.read", team), observed("people.aaa", team)],
      managed,
    );
    expect(first.map((change) => change.permissionId)).toEqual(["people.aaa"]);
    expect(held(first, "people.aaa")).toEqual(HELD);
    let records = [
      recorded("people.read", "pending_review", team, team),
      ...first.map((change) => change.record),
    ];
    // Started again, twice, the management still preserved: nothing changes, nothing is approved.
    for (let start = 0; start < 2; start += 1) {
      expect(
        diffPermissionRecords(
          records,
          [observed("people.read", team), observed("people.aaa", team)],
          managed,
        ),
      ).toEqual([]);
    }
    // Even once the management is gone, an existing record's pending type waits for review.
    expect(
      diffPermissionRecords(records, [observed("people.read", team), observed("people.aaa", team)]),
    ).toEqual([]);
    // Its declaration changes: wider waits, whole; withdrawn, the pending part clears.
    const wider = declaration({ scopes: ["people.site", "people.team"] });
    const widened = diffPermissionRecords(
      records,
      [observed("people.read", team), observed("people.aaa", wider)],
      managed,
    );
    expect(held(widened, "people.aaa").approved).toEqual([]);
    expect(held(widened, "people.aaa").pending).toEqual(["people.site", "people.team"]);
    records = records.map((row) =>
      row.permissionId === "people.aaa" ? (widened[0]?.record ?? row) : row,
    );
    const withdrawn = diffPermissionRecords(
      records,
      [observed("people.read", team), observed("people.aaa", declaration())],
      managed,
    );
    expect(held(withdrawn, "people.aaa")).toMatchObject({ approved: [], pending: null });
  });
});
