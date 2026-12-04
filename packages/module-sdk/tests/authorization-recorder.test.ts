import { describe, expect, it } from "vitest";
import {
  createModuleAuthorizationRecorder,
  ModuleAuthorizationDeniedError,
  ModuleAuthorizationUsageError,
} from "../src/index.js";

/**
 * The recorder a module's own tests use (ADR 0094 §5): it counts a **completed, valid** operation,
 * as Core's `in-handler` guard does, so a missing `await` and a malformed call show in the module's
 * own tests.
 */

const BOARD = "notes.board:1";

describe("createModuleAuthorizationRecorder", () => {
  it("qualifies once an awaited, valid call has completed", async () => {
    const recorder = createModuleAuthorizationRecorder({ "notes.read": [BOARD] });
    expect(recorder.qualified()).toBe(false);
    expect(await recorder.authorization.check("notes.read", { scopes: [BOARD] })).toBe(true);
    expect(recorder.qualified()).toBe(true);
    expect(recorder.calls).toEqual([
      { completed: true, method: "check", permission: "notes.read", result: true, valid: true },
    ]);
  });

  it("does not qualify a call the handler did not await before answering", async () => {
    const recorder = createModuleAuthorizationRecorder({ "notes.read": "all" });
    const handler = async () => {
      void recorder.authorization.check("notes.read");
      return new Response(null, { status: 204 });
    };
    await handler();
    // Read as Core reads it: straight after the handler answered.
    expect(recorder.qualified()).toBe(false);
    expect(recorder.calls[0]).toMatchObject({ completed: false, valid: true });
  });

  it("counts a completed denial and a completed filter that kept nothing", async () => {
    const denied = createModuleAuthorizationRecorder({});
    await expect(
      denied.authorization.require("notes.read", { scopes: [BOARD] }),
    ).rejects.toBeInstanceOf(ModuleAuthorizationDeniedError);
    expect(denied.qualified()).toBe(true);
    const none = createModuleAuthorizationRecorder({ "notes.read": [BOARD] });
    expect(await none.authorization.filter("notes.read", ["x"], () => ["notes.board:2"])).toEqual(
      [],
    );
    expect(none.qualified()).toBe(true);
  });

  it.each([
    ["null", null],
    ["an array", [BOARD]],
    ["a misspelt key", { scope: [BOARD] }],
    ["scopes that are not a list", { scopes: BOARD }],
    ["a scope with no identifier", { scopes: ["notes.board:"] }],
    ["a scope with no type", { scopes: ["board-1"] }],
    ["too many scopes", { scopes: Array.from({ length: 17 }, (_, i) => `notes.board:${i}`) }],
  ])("refuses %s as Core does, and never qualifies it", async (_label, options) => {
    const recorder = createModuleAuthorizationRecorder({ "notes.read": "all" });
    expect(await recorder.authorization.check("notes.read", options as never)).toBe(false);
    await expect(
      recorder.authorization.require("notes.read", options as never),
    ).rejects.toBeInstanceOf(ModuleAuthorizationUsageError);
    expect(recorder.qualified()).toBe(false);
    expect(recorder.calls.every((call) => !call.valid && !call.completed)).toBe(true);
  });

  it("contains a detached call, as Core does: a denial never awaited is not an unhandled rejection", async () => {
    const seen: unknown[] = [];
    const listener = (reason: unknown) => {
      seen.push(reason);
    };
    process.on("unhandledRejection", listener);
    try {
      const recorder = createModuleAuthorizationRecorder({});
      recorder.authorization.require("notes.read", { scopes: [BOARD] });
      recorder.authorization.require("notes.read", null as never);
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off("unhandledRejection", listener);
    }
    expect(seen).toEqual([]);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", BOARD],
  ])("refuses a filter callback that returns %s", async (_label, value) => {
    const recorder = createModuleAuthorizationRecorder({ "notes.read": "all" });
    await expect(
      recorder.authorization.filter("notes.read", ["x"], () => value as never),
    ).rejects.toBeInstanceOf(ModuleAuthorizationUsageError);
    expect(recorder.qualified()).toBe(false);
  });

  it("keeps opaque identifiers, and an explicitly empty list as an unscoped question", async () => {
    const recorder = createModuleAuthorizationRecorder({
      "notes.read": ["notes.board:a b", "notes.board:a:b"],
    });
    expect(await recorder.authorization.check("notes.read", { scopes: ["notes.board:a b"] })).toBe(
      true,
    );
    expect(await recorder.authorization.check("notes.read", { scopes: ["notes.board:a:b"] })).toBe(
      true,
    );
    expect(await recorder.authorization.check("notes.read", { scopes: [] })).toBe(false);
    expect(recorder.calls.every((call) => call.valid && call.completed)).toBe(true);
  });
});
