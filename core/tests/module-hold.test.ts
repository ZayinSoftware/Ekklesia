import { describe, expect, it, vi } from "vitest";
import {
  createModuleHold,
  ModuleHeldStartError,
  type ModuleHoldOptions,
} from "../src/modules/index.js";

/** What modules do beyond their own tables while a change of modules is not decided (ADR 0143 §6). */

const hold = (options: Partial<ModuleHoldOptions> = {}) =>
  createModuleHold({ held: true, log: () => undefined, startTimeoutMs: 20, ...options });
const soon = () => new Promise((resolve) => setTimeout(resolve, 40));

describe("what modules do beyond their own tables (ADR 0143 §6)", () => {
  it("waits while the change isn't decided, and goes on in its order once it is", async () => {
    const held = hold();
    const done: string[] = [];
    void held.untilOpen("calendar").then(() => done.push("file"));
    held.whenOpen("calendar", () => void done.push("schedule"));
    void held.untilOpen("signage").then(() => done.push("access"));
    await soon();
    expect(done).toEqual([]);
    held.open();
    await soon();
    expect(done.toSorted()).toEqual(["access", "file", "schedule"]);
    // From then on nothing waits.
    await held.untilOpen("calendar");
    held.whenOpen("calendar", () => void done.push("later"));
    await soon();
    expect(done).toHaveLength(4);
  });

  it("isn't held on any other start; a module's own work still waits for every module", async () => {
    const free = hold({ held: false });
    const work = vi.fn();
    await free.untilOpen("calendar");
    free.whenOpen("calendar", work);
    await soon();
    expect(work).not.toHaveBeenCalled();
    free.open();
    await soon();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("logs work that failed without its error, and carries on with the rest", async () => {
    const log = vi.fn();
    const held = hold({ log });
    const work = vi.fn();
    held.whenOpen("calendar", () => {
      throw new Error("postgres://secret");
    });
    held.whenOpen("calendar", async () => {
      throw new Error("postgres://secret");
    });
    held.whenOpen("signage", work);
    held.open();
    await soon();
    expect(work).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual([
      ["[modules] Work that module calendar began by itself failed."],
      ["[modules] Work that module calendar began by itself failed."],
    ]);
  });

  it("gives up a start() that waits for what is held, which would be for ever", async () => {
    const held = hold();
    await expect(held.start("calendar", () => held.untilOpen("calendar"))).rejects.toBeInstanceOf(
      ModuleHeldStartError,
    );
  });

  it("lets a start() take its time that waits for nothing, or left something waiting", async () => {
    const held = hold();
    await held.start("calendar", soon);
    // Left for later, and the start is over.
    await held.start("calendar", () => void held.untilOpen("calendar"));
    // Another module's call is no reason to give up on this one.
    await held.start("signage", async () => {
      void held.untilOpen("calendar");
      await soon();
    });
  });

  it("passes on what a start() throws", async () => {
    const failure = new Error("not today");
    await expect(
      hold().start("calendar", () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });
});
