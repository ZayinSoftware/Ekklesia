import { MODULE_BLOCKED_REASONS } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  diffModuleInventory,
  MODULE_INVENTORY_BLOCKED_REASONS,
  type ObservedModule,
  type ObservedModuleState,
  observedModuleState,
  recordedModuleVersion,
} from "../src/modules/index.js";
import { moduleInventoryCheck } from "../src/diagnostics/security-audit-checks.js";

const row = (moduleId: string, version: string, blockedReason: string | null = null) => ({
  blockedReason,
  moduleId,
  version,
});
const runnable: ObservedModuleState = { kind: "runnable" };
const disabled: ObservedModuleState = { kind: "disabled" };
const blocked = (reason: (typeof MODULE_BLOCKED_REASONS)[number]): ObservedModuleState => ({
  kind: "blocked",
  reason,
});
const seen = (moduleId: string, version: string, state: ObservedModuleState): ObservedModule => ({
  moduleId,
  state,
  version,
});

describe("the module inventory's comparison (ADR 0086 §3)", () => {
  it("states the contract's blocked reasons exactly, so the table's check cannot drift from them", () => {
    expect([...MODULE_INVENTORY_BLOCKED_REASONS]).toEqual([...MODULE_BLOCKED_REASONS]);
  });

  it("reads the three states from eligibility: disabled is not blocked, and not runnable", () => {
    expect(
      observedModuleState({ configured: { enabled: false, explicit: true }, eligible: false }),
    ).toEqual(disabled);
    expect(
      observedModuleState({ configured: { enabled: true, explicit: false }, eligible: true }),
    ).toEqual(runnable);
    expect(
      observedModuleState({
        blocked: { configurationKey: "apiKey", reason: "secret_missing" },
        configured: { enabled: true, explicit: true },
        eligible: false,
      }),
    ).toEqual(blocked("secret_missing"));
  });

  it("finds nothing when what is observed is what was recorded", () => {
    expect(
      diffModuleInventory(
        [row("signage", "0.3.0"), row("calendar", "1.0.0", "configuration_missing")],
        [
          seen("signage", "0.3.0", runnable),
          seen("calendar", "1.0.0", blocked("configuration_missing")),
        ],
      ),
    ).toEqual([]);
  });

  it("discovers a new module; a new blocked one is also recorded as blocked, a new disabled one not", () => {
    expect(
      diffModuleInventory(
        [],
        [
          seen("signage", "0.3.0", runnable),
          seen("calendar", "1.0.0", blocked("secret_missing")),
          seen("video", "2.0.0", disabled),
        ],
      ),
    ).toEqual([
      { action: "module.discovered", moduleId: "calendar", version: "1.0.0" },
      { action: "module.blocked", moduleId: "calendar", reason: "secret_missing" },
      { action: "module.discovered", moduleId: "signage", version: "0.3.0" },
      { action: "module.discovered", moduleId: "video", version: "2.0.0" },
    ]);
  });

  it("records a removal with the version that was recorded, whatever its last state", () => {
    expect(diffModuleInventory([row("signage", "0.3.0", "secret_missing")], [])).toEqual([
      { action: "module.removed", moduleId: "signage", version: "0.3.0" },
    ]);
  });

  it("records a version change, including one only in build metadata, in any state", () => {
    expect(
      diffModuleInventory(
        [row("signage", "0.3.0"), row("calendar", "1.0.0+a")],
        [seen("signage", "0.3.1", disabled), seen("calendar", "1.0.0+b", runnable)],
      ),
    ).toEqual([
      {
        action: "module.version.changed",
        fromVersion: "1.0.0+a",
        moduleId: "calendar",
        toVersion: "1.0.0+b",
      },
      {
        action: "module.version.changed",
        fromVersion: "0.3.0",
        moduleId: "signage",
        toVersion: "0.3.1",
      },
    ]);
  });

  describe("every transition between runnable, blocked, and disabled", () => {
    // The recorded row holds the state last seen *while enabled*: null for runnable (or never seen
    // enabled), a reason for blocked. Being disabled is the administrator's decision, recorded by
    // module.disable and module.enable (ADR 0080 §3); the inventory neither records it again nor
    // forgets what it last saw while enabled.
    const cases: readonly [string, string | null, ObservedModuleState, readonly unknown[]][] = [
      ["runnable → runnable", null, runnable, []],
      [
        "runnable → blocked",
        null,
        blocked("storage_unavailable"),
        [{ action: "module.blocked", moduleId: "m", reason: "storage_unavailable" }],
      ],
      ["runnable → disabled", null, disabled, []],
      ["blocked → blocked, same reason", "secret_missing", blocked("secret_missing"), []],
      [
        "blocked → blocked, new reason",
        "secret_missing",
        blocked("configuration_invalid"),
        [{ action: "module.blocked", moduleId: "m", reason: "configuration_invalid" }],
      ],
      [
        "blocked → runnable: a genuine recovery",
        "secret_missing",
        runnable,
        [{ action: "module.unblocked", moduleId: "m", reason: "secret_missing" }],
      ],
      [
        "blocked → disabled: not a recovery, and not recorded again",
        "secret_missing",
        disabled,
        [],
      ],
    ];
    for (const [name, before, now, expected] of cases) {
      it(name, () => {
        expect(diffModuleInventory([row("m", "1.0.0", before)], [seen("m", "1.0.0", now)])).toEqual(
          expected,
        );
      });
    }

    it("disabled → runnable, after being blocked before it was disabled: the recovery is recorded once", () => {
      // blocked (recorded) → disabled (nothing written) → enabled and runnable: the row still says
      // blocked, so the return to a runnable state is recorded, once.
      const recorded = [row("m", "1.0.0", "configuration_missing")];
      expect(diffModuleInventory(recorded, [seen("m", "1.0.0", disabled)])).toEqual([]);
      expect(diffModuleInventory(recorded, [seen("m", "1.0.0", runnable)])).toEqual([
        { action: "module.unblocked", moduleId: "m", reason: "configuration_missing" },
      ]);
    });

    it("disabled → runnable, when it was runnable before: nothing (module.enable says it)", () => {
      expect(diffModuleInventory([row("m", "1.0.0")], [seen("m", "1.0.0", runnable)])).toEqual([]);
    });

    it("disabled → blocked, when it was runnable before: blocked", () => {
      expect(
        diffModuleInventory([row("m", "1.0.0")], [seen("m", "1.0.0", blocked("secret_missing"))]),
      ).toEqual([{ action: "module.blocked", moduleId: "m", reason: "secret_missing" }]);
    });
  });
});

describe("a module version as a record names it (ADR 0086 §3)", () => {
  it("keeps the release and the build metadata, each as its own field", () => {
    expect(recordedModuleVersion("1.2.3")).toEqual({ version: "1.2.3" });
    expect(recordedModuleVersion("1.2.3-rc.1")).toEqual({ version: "1.2.3-rc.1" });
    expect(recordedModuleVersion("1.2.3-rc.1+build.7")).toEqual({
      build: "build.7",
      version: "1.2.3-rc.1",
    });
  });

  it("tells two builds of one release apart", () => {
    expect(recordedModuleVersion("1.0.0+buildA")).not.toEqual(
      recordedModuleVersion("1.0.0+buildB"),
    );
  });

  it("fingerprints a part too long for an audit identifier, in a field of its own", () => {
    const longBuild = `b${"x".repeat(220)}`;
    const recorded = recordedModuleVersion(`1.0.0+${longBuild}`);
    expect(recorded.version).toBe("1.0.0");
    expect(recorded.build).toBeUndefined();
    expect(recorded.buildSha256).toMatch(/^[0-9a-f]{64}$/u);
    const longRelease = `1.0.0-${"r".repeat(220)}`;
    const release = recordedModuleVersion(longRelease);
    expect(release.version).toBeUndefined();
    expect(release.versionSha256).toMatch(/^[0-9a-f]{64}$/u);
  });
});

describe("Doctor's audit.inventory (ADR 0086 §3)", () => {
  it("passes when the recorded inventory is what is installed", () => {
    expect(
      moduleInventoryCheck({
        installed: [{ moduleId: "signage", version: "0.3.0" }],
        kind: "compared",
        recorded: [{ moduleId: "signage", version: "0.3.0" }],
      }).status,
    ).toBe("pass");
  });

  it("warns, naming each difference, and says what it cannot tell", () => {
    const result = moduleInventoryCheck({
      installed: [
        { moduleId: "calendar", version: "1.0.0" },
        { moduleId: "signage", version: "0.3.1" },
      ],
      kind: "compared",
      recorded: [
        { moduleId: "signage", version: "0.3.0" },
        { moduleId: "video", version: "2.0.0" },
      ],
    });
    expect(result.status).toBe("warning");
    expect(result.details.slice(0, 3)).toEqual([
      "calendar: installed, not yet recorded",
      "signage: recorded at a different version",
      "video: recorded, no longer installed",
    ]);
    expect(result.details.join(" ")).toMatch(/cannot tell a failed reconciliation/u);
  });

  it("is skipped, and says why, before migration 0017", () => {
    expect(
      moduleInventoryCheck({ detail: "migration 0017 is not applied", kind: "skipped" }).status,
    ).toBe("skipped");
  });
});

describe("audit.inventory and blocked state (review: a blocked-only change)", () => {
  it("catches a blocked-state change the API never recorded, where Doctor can judge it", () => {
    const result = moduleInventoryCheck({
      installed: [
        {
          moduleId: "a",
          state: { kind: "blocked", reason: "configuration_missing" },
          version: "1.0.0",
        },
        { moduleId: "b", state: { kind: "runnable" }, version: "1.0.0" },
      ],
      kind: "compared",
      recorded: [
        { blockedReason: null, moduleId: "a", version: "1.0.0" },
        { blockedReason: "storage_unavailable", moduleId: "b", version: "1.0.0" },
      ],
    });
    expect(result.status).toBe("warning");
    expect(result.details.slice(0, 2)).toEqual([
      "a: recorded as runnable, blocked now (Doctor's own view)",
      "b: recorded as blocked, runnable now (Doctor's own view)",
    ]);
  });

  it("does not compare a disabled module, or one Doctor sees blocked only by a missing secret, and says so", () => {
    const result = moduleInventoryCheck({
      installed: [
        { moduleId: "a", state: { kind: "disabled" }, version: "1.0.0" },
        { moduleId: "b", state: { kind: "blocked", reason: "secret_missing" }, version: "1.0.0" },
      ],
      kind: "compared",
      recorded: [
        { blockedReason: "configuration_missing", moduleId: "a", version: "1.0.0" },
        { blockedReason: null, moduleId: "b", version: "1.0.0" },
      ],
    });
    expect(result.status).toBe("pass");
    expect(result.details.join(" ")).toMatch(/2 modules not compared/u);
  });

  it("never lets a pass claim complete history", () => {
    const result = moduleInventoryCheck({
      installed: [{ moduleId: "a", state: { kind: "runnable" }, version: "1.0.0" }],
      kind: "compared",
      recorded: [{ blockedReason: null, moduleId: "a", version: "1.0.0" }],
    });
    expect(result.status).toBe("pass");
    expect(result.details.join(" ")).toMatch(/not that every past change was recorded/u);
  });
});
