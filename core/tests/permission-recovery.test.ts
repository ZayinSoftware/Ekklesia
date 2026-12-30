import type { PermissionBaseline } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  diffPermissionRecords,
  normalizedSet,
  type ObservedPermission,
  type PermissionDeclarationSnapshot,
  type PermissionRecord,
  type PermissionRecordState,
  planPermissionReactivation,
} from "../src/authorization/permission-records.js";
import {
  planPermissionRecovery,
  selectedPermissionIds,
} from "../src/authorization/permission-recovery.js";
import { describePlan, parsePermissionRecordsArgs } from "../src/cli/permission-records.js";

/** The host operator's recovery (ADR 0087 §8, ADR 0089), pure: the plan, the selection, the
 * command's arguments and output. The database side is `permission-recovery.integration.ts`. */

function declaration(
  overrides: Partial<{
    baseline: PermissionBaseline;
    scopes: string[];
    implies: string[];
    description: string;
    moduleVersion: string | null;
  }> = {},
): PermissionDeclarationSnapshot {
  return {
    baseline: overrides.baseline ?? "restricted",
    description: overrides.description ?? "Edit things.",
    implies: normalizedSet(overrides.implies ?? []),
    moduleVersion: overrides.moduleVersion === undefined ? "1.0.0" : overrides.moduleVersion,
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
  pending: PermissionDeclarationSnapshot | null = state === "pending_review" ? approved : null,
): PermissionRecord {
  return { approved, moduleId: permissionId.split(".")[0] ?? null, pending, permissionId, state };
}

function reactivated(plan: ReturnType<typeof planPermissionReactivation>) {
  if (plan.kind !== "reactivate") {
    throw new Error(`expected a reactivation, got ${plan.kind}`);
  }
  return plan;
}

describe("planPermissionReactivation (ADR 0087 §8)", () => {
  it("returns a dormant or pending permission to active under its approved declaration when nothing changed", () => {
    for (const state of ["dormant", "pending_review"] as const) {
      const before = recorded("people.edit", state, declaration({ scopes: ["people.team"] }));
      const plan = reactivated(
        planPermissionReactivation(
          "people.edit",
          before,
          observed("people.edit", declaration({ scopes: ["people.team"], moduleVersion: "2.0.0" })),
        ),
      );
      expect(plan.after.state).toBe("active");
      // Nothing narrowed: the approved declaration stays exactly as approved, version included.
      expect(plan.after.approved).toEqual(before.approved);
      expect(plan.after.pending).toBeNull();
      expect(plan.facts).toMatchObject({
        expansionPending: false,
        fromState: state,
        narrowed: false,
        scopesDropped: 0,
        scopesKept: 1,
        scopesPending: 0,
      });
    }
  });

  it("leaves a wider current declaration pending, and never approves any of it", () => {
    const approved = declaration({ baseline: "restricted", implies: ["people.read"] });
    const wider = declaration({
      baseline: "authenticated",
      implies: ["people.read", "people.delete"],
      scopes: ["people.team"],
    });
    const plan = reactivated(
      planPermissionReactivation(
        "people.edit",
        recorded("people.edit", "pending_review", approved, wider),
        observed("people.edit", wider),
      ),
    );
    expect(plan.after.approved).toEqual(approved);
    expect(plan.after.pending).toEqual(wider);
    expect(plan.facts).toMatchObject({
      activeBaseline: "restricted",
      approvedBaseline: "restricted",
      currentBaseline: "authenticated",
      expansionPending: true,
      impliesKept: 1,
      impliesPending: 1,
      narrowed: false,
      scopesKept: 0,
      scopesPending: 1,
    });
  });

  it("drops relationship grants the module no longer declares, and never approves new ones (ADR 0096 §7)", () => {
    const allowing = { ...declaration(), relationshipGrantable: true };
    const dropped = reactivated(
      planPermissionReactivation(
        "people.edit",
        recorded("people.edit", "dormant", allowing),
        observed("people.edit", declaration()),
      ),
    );
    expect(dropped.after.approved.relationshipGrantable).toBe(false);
    expect(dropped.after.pending).toBeNull();
    expect(dropped.facts).toMatchObject({
      expansionPending: false,
      narrowed: true,
      relationshipGrantsDropped: true,
      relationshipGrantsPending: false,
    });
    const declared = reactivated(
      planPermissionReactivation(
        "people.edit",
        recorded("people.edit", "pending_review", declaration(), allowing),
        observed("people.edit", allowing),
      ),
    );
    expect(declared.after.approved.relationshipGrantable === true).toBe(false);
    expect(declared.after.pending).toEqual(allowing);
    expect(declared.facts).toMatchObject({
      expansionPending: true,
      narrowed: false,
      relationshipGrantsDropped: false,
      relationshipGrantsPending: true,
    });
    expect(describePlan(declared)).toContain("left pending until accepted");
    expect(describePlan(declared)).toContain("relationship grants");
    expect(describePlan(dropped)).toContain("dropped: relationship grants");
  });

  it("uses the intersection for a mixed change: the common part active, the addition pending", () => {
    const approved = declaration({
      baseline: "authenticated",
      implies: ["people.read", "people.export"],
      scopes: ["people.team", "people.site"],
    });
    const current = declaration({
      baseline: "restricted",
      implies: ["people.read", "people.delete"],
      scopes: ["people.team", "people.region"],
      moduleVersion: "3.0.0",
    });
    const plan = reactivated(
      planPermissionReactivation(
        "people.edit",
        recorded("people.edit", "dormant", approved),
        observed("people.edit", current),
      ),
    );
    expect(plan.after.approved).toMatchObject({
      baseline: "restricted",
      implies: ["people.read"],
      scopes: ["people.team"],
    });
    expect(plan.after.pending).toEqual(current);
    expect(plan.facts).toMatchObject({
      activeBaseline: "restricted",
      expansionPending: true,
      impliesDropped: 1,
      impliesKept: 1,
      impliesPending: 1,
      narrowed: true,
      scopesDropped: 1,
      scopesKept: 1,
      scopesPending: 1,
    });
  });

  it("never gives the active declaration anything the approved one did not have", () => {
    const baselines: PermissionBaseline[] = ["public", "authenticated", "restricted"];
    const sets = [[], ["a"], ["a", "b"], ["b", "c"]];
    const rank = { authenticated: 1, public: 0, restricted: 2 };
    for (const ab of baselines) {
      for (const cb of baselines) {
        for (const aSet of sets) {
          for (const cSet of sets) {
            const approved = declaration({ baseline: ab, implies: aSet, scopes: aSet });
            const current = declaration({ baseline: cb, implies: cSet, scopes: cSet });
            const plan = reactivated(
              planPermissionReactivation(
                "m.p",
                recorded("m.p", "dormant", approved),
                observed("m.p", current),
              ),
            );
            const active = plan.after.approved;
            expect(rank[active.baseline]).toBeGreaterThanOrEqual(rank[ab]);
            expect(rank[active.baseline]).toBeGreaterThanOrEqual(rank[cb]);
            expect(active.scopes.every((s) => aSet.includes(s) && cSet.includes(s))).toBe(true);
            expect(active.implies.every((s) => aSet.includes(s) && cSet.includes(s))).toBe(true);
            // A fixed point of the startup comparison with the same registry: a start straight
            // afterwards writes nothing, and so approves nothing.
            expect(diffPermissionRecords([plan.after], [observed("m.p", current)])).toEqual([]);
          }
        }
      }
    }
  });

  it("changes nothing for an active, missing, unrecorded, unknown, or re-owned permission", () => {
    expect(planPermissionReactivation("m.p", recorded("m.p", "active"), observed("m.p")).kind).toBe(
      "already-active",
    );
    expect(planPermissionReactivation("m.p", recorded("m.p", "dormant"), undefined)).toEqual({
      kind: "not-registered",
      permissionId: "m.p",
      state: "dormant",
    });
    expect(planPermissionReactivation("m.p", undefined, observed("m.p")).kind).toBe("not-recorded");
    expect(planPermissionReactivation("m.p", undefined, undefined).kind).toBe("unknown");
    expect(
      planPermissionReactivation("m.p", recorded("m.p", "dormant"), {
        ...observed("m.p"),
        moduleId: "other",
      }).kind,
    ).toBe("owner-changed");
  });
});

describe("the recovery's selection", () => {
  const records = [
    recorded("core.a", "dormant"),
    recorded("core.b", "active"),
    recorded("people.edit", "pending_review"),
    recorded("people.read", "active"),
    recorded("signage.view", "dormant"),
  ].map((row) => (row.permissionId.startsWith("core.") ? { ...row, moduleId: null } : row));
  const registry = [
    { ...observed("core.a"), moduleId: null },
    { ...observed("core.b"), moduleId: null },
    observed("people.edit"),
    observed("people.read"),
    observed("people.new"),
  ];

  it("takes only what is named: a permission, a module's non-active records, or Core's", () => {
    expect(selectedPermissionIds(records, registry, { permissionIds: ["people.read"] })).toEqual([
      "people.read",
    ]);
    expect(selectedPermissionIds(records, registry, { moduleIds: ["people"] })).toEqual([
      "people.edit",
      "people.new",
    ]);
    expect(selectedPermissionIds(records, registry, { core: true })).toEqual(["core.a"]);
    expect(selectedPermissionIds(records, registry, {})).toEqual([]);
  });

  it("plans each one, and reactivates only a recorded, declared, non-active permission", () => {
    expect(
      planPermissionRecovery(records, registry, {
        moduleIds: ["people", "signage"],
        permissionIds: ["people.read"],
      }).map((plan) => [plan.permissionId, plan.kind]),
    ).toEqual([
      ["people.edit", "reactivate"],
      ["people.new", "not-recorded"],
      ["people.read", "already-active"],
      ["signage.view", "not-registered"],
    ]);
  });
});

describe("pnpm permissions:records / permissions:reactivate", () => {
  it("parses one mode and explicit selectors, and refuses anything else", () => {
    expect(parsePermissionRecordsArgs(["--list"])).toMatchObject({ mode: "list" });
    expect(
      parsePermissionRecordsArgs([
        "--reactivate",
        "--",
        "--permission",
        "people.records.edit",
        "--module",
        "people",
        "--core",
        "--dry-run",
      ]),
    ).toMatchObject({
      dryRun: true,
      mode: "reactivate",
      selection: { core: true, moduleIds: ["people"], permissionIds: ["people.records.edit"] },
    });
    for (const argv of [
      [],
      ["--reactivate"],
      ["--reactivate", "--dry-run"],
      ["--list", "--core"],
      ["--list", "--reactivate"],
      ["--reactivate", "--all"],
      ["--reactivate", "--permission"],
      ["--reactivate", "--permission", "Not A Permission"],
      ["--reactivate", "--module", "../escape"],
    ]) {
      expect(() => parsePermissionRecordsArgs(argv)).toThrow();
    }
  });

  it("says what is active of one named module, and of nothing else (ADR 0143 §8)", () => {
    expect(parsePermissionRecordsArgs(["--active", "--module", "people"])).toMatchObject({
      mode: "active",
      selection: { core: false, moduleIds: ["people"], permissionIds: [] },
    });
    for (const more of [
      [],
      ["--module", "people", "--module", "signage"],
      ["--module", "people", "--core"],
      ["--module", "people", "--permission", "people.read"],
      ["--module", "people", "--dry-run"],
      ["--module", "people", "--reactivate"],
    ]) {
      expect(() => parsePermissionRecordsArgs(["--active", ...more])).toThrow();
    }
  });

  it("takes start-fresh and accept-expansion with named permissions only (ADR 0093)", () => {
    for (const mode of ["start-fresh", "accept-expansion"] as const) {
      expect(
        parsePermissionRecordsArgs([
          `--${mode}`,
          "--",
          "--permission",
          "people.read",
          "--permission",
          "people.notes",
          "--dry-run",
        ]),
      ).toMatchObject({
        dryRun: true,
        mode,
        selection: { permissionIds: ["people.read", "people.notes"] },
      });
      for (const argv of [
        [`--${mode}`],
        [`--${mode}`, "--module", "people"],
        [`--${mode}`, "--core"],
        [`--${mode}`, "--permission", "people.read", "--core"],
        [`--${mode}`, "--reactivate", "--permission", "people.read"],
      ]) {
        expect(() => parsePermissionRecordsArgs(argv)).toThrow();
      }
    }
  });

  it("describes each plan with identifiers, states, and counts, never a description", () => {
    const secret = "A description an administrator wrote, never printed";
    const plan = planPermissionReactivation(
      "people.edit",
      recorded(
        "people.edit",
        "dormant",
        declaration({ description: secret, implies: ["people.export"], scopes: ["people.team"] }),
      ),
      observed(
        "people.edit",
        declaration({ description: secret, implies: ["people.delete"], scopes: ["people.team"] }),
      ),
    );
    const line = describePlan(plan);
    expect(line).toContain("people.edit");
    expect(line).toContain("dropped: 1 implies target");
    expect(line).toContain(
      "left pending until accepted (pnpm permissions:accept-expansion): 1 implies target",
    );
    expect(line).not.toContain(secret);
    expect(line).not.toContain("people.export");
    expect(line).not.toContain("people.delete");
  });
});
