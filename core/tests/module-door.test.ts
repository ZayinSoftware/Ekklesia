import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createModuleDoor } from "../src/modules/index.js";

/**
 * How the API waits while this server changes a module (ADR 0143 §5). `deploy/ekklesia-install` is the
 * other side (tests/installer-modules.test.ts); both together run in scripts/test-installer.sh.
 */

let directory: string;
const closed = () => path.join(directory, "told", "closed");
const started = () => path.join(directory, "asked", "started");
const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

/** Whether it is still waiting after a few looks. */
async function stillWaits(open: Promise<void>): Promise<boolean> {
  return Promise.race([
    open.then(() => false),
    new Promise<true>((resolve) => setTimeout(() => resolve(true), 60)),
  ]);
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ekklesia-module-door-"));
  await Promise.all(["asked", "told"].map((part) => mkdir(path.join(directory, part))));
});
afterEach(() => rm(directory, { force: true, recursive: true }));

describe("the door while a module is changed (ADR 0143 §5)", () => {
  it("is open when nothing is being changed, and says nothing", async () => {
    const waiting = vi.fn();
    expect(await createModuleDoor(directory).isClosed()).toBe(false);
    await createModuleDoor(directory).untilOpen(waiting);
    expect(waiting).not.toHaveBeenCalled();
    expect(await exists(started())).toBe(false);
  });

  it.each([
    ["no directory is given", undefined],
    ["the path is relative", "module-requests"],
    ["the installer never made one", "/nonexistent/module-requests"],
  ])("is open when %s", async (_label, given) => {
    const waiting = vi.fn();
    expect(await createModuleDoor(given).isClosed()).toBe(false);
    await createModuleDoor(given).untilOpen(waiting);
    expect(waiting).not.toHaveBeenCalled();
  });

  it("says that every module has started, and waits until it is opened", async () => {
    await writeFile(closed(), "closed\n");
    const waiting = vi.fn();
    // Asked first, before a module starts: that says nothing to the installer yet.
    expect(await createModuleDoor(directory).isClosed()).toBe(true);
    expect(await exists(started())).toBe(false);
    const open = createModuleDoor(directory, { againMs: 5 }).untilOpen(waiting);
    expect(await stillWaits(open)).toBe(true);
    expect(await exists(started())).toBe(true);
    // The installer takes away what an earlier start said before it waits for this one.
    await rm(started());
    expect(await stillWaits(open)).toBe(true);
    expect(await exists(started())).toBe(true);
    await rm(closed());
    await open;
    expect(waiting).toHaveBeenCalledTimes(1);
  });

  it("waits, too, when it can't say so", async () => {
    await writeFile(closed(), "closed\n");
    await rm(path.join(directory, "asked"), { recursive: true });
    const open = createModuleDoor(directory, { againMs: 5 }).untilOpen(() => undefined);
    expect(await stillWaits(open)).toBe(true);
    await rm(closed());
    await open;
  });
});
