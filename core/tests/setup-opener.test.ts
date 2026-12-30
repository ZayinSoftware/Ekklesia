import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSetupOpener } from "../src/setup/index.js";

/**
 * The API's side of having this server open the guided setup (ADR 0135 §8): it leaves an empty file, and
 * reads what it was told. The server's side is `deploy/ekklesia-setup`'s, in tests/installer-setup.test.ts.
 */

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ekklesia-setup-"));
  await mkdir(path.join(directory, "asked"));
  await mkdir(path.join(directory, "told"));
});
afterEach(() => rm(directory, { force: true, recursive: true }));

const SETUP = {
  address: "https://zayinsoftware.github.io/Ekklesia/#192.168.1.5",
  code: "ABCD2345",
};

describe("having the server open the guided setup", () => {
  it("leaves a request with an id for its name and nothing in it", async () => {
    const opener = createSetupOpener(directory);
    const [first, second] = [await opener.ask(), await opener.ask()];
    expect(first).toMatch(/^[0-9a-f]{32}$/u);
    expect(await readdir(path.join(directory, "asked"))).toEqual([first, second].sort());
    const file = path.join(directory, "asked", first);
    expect(await readFile(file, "utf8")).toBe("");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("knows whether the server listens", async () => {
    expect(await createSetupOpener(undefined).listens()).toBe(false);
    expect(await createSetupOpener("setup").listens()).toBe(false);
    const opener = createSetupOpener(directory);
    expect(await opener.listens()).toBe(false);
    await writeFile(path.join(directory, "told", "ready"), "yes\n");
    expect(await opener.listens()).toBe(true);
  });

  it("reads what it was told, and takes nothing else for it", async () => {
    const opener = createSetupOpener(directory);
    const id = await opener.ask();
    expect(await opener.told(id)).toEqual({ state: "waiting" });
    const file = path.join(directory, "told", id);
    await writeFile(file, `${JSON.stringify(SETUP)}\n`);
    expect(await opener.told(id)).toEqual({ setup: SETUP, state: "opened" });
    for (const told of [
      '{"problem":"server"}',
      "null",
      "{",
      JSON.stringify({ ...SETUP, code: "ABCD-234" }),
      JSON.stringify({ ...SETUP, address: "http://zayinsoftware.github.io/Ekklesia/#192.168.1.5" }),
      JSON.stringify({ ...SETUP, address: "javascript:alert(1)//#192.168.1.5" }),
    ]) {
      await writeFile(file, told);
      expect(await opener.told(id), told).toEqual({ state: "failed" });
    }
    await writeFile(path.join(directory, "secret"), JSON.stringify(SETUP));
    expect(await opener.told("../secret")).toEqual({ state: "waiting" });
  });

  it("fails when it can't ask", async () => {
    await rm(path.join(directory, "asked"), { recursive: true });
    await expect(createSetupOpener(directory).ask()).rejects.toThrow();
  });
});
