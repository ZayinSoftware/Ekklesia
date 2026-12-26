import { execFile } from "node:child_process";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SetupState } from "@ekklesia/setup-link";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDoor, type SetupDoor } from "../src/index.js";

let directory: string;
let door: SetupDoor | undefined;
let server: Server | undefined;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ekklesia-setup-door-"));
});
afterEach(async () => {
  door?.close();
  door = undefined;
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  await rm(directory, { force: true, recursive: true });
});

/** As the installer writes it: whole, under another name, and renamed. */
async function say(state: unknown): Promise<void> {
  const file = path.join(directory, "state.json");
  await writeFile(`${file}.next`, typeof state === "string" ? state : JSON.stringify(state));
  await rename(`${file}.next`, file);
}

/** The installer's socket: every request gets this answer. */
async function installer(answer: string): Promise<string[]> {
  const heard: string[] = [];
  server = createServer((socket) => {
    socket.on("data", (chunk) => {
      heard.push(chunk.toString());
      socket.end(answer);
    });
  });
  await new Promise<void>((resolve) =>
    server?.listen(path.join(directory, "requests.sock"), resolve),
  );
  return heard;
}

async function until(check: () => boolean): Promise<void> {
  for (let time = 0; time < 200 && !check(); time += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(check()).toBe(true);
}

describe("the connector's door to the installer", () => {
  it("says how far setup is, now and each time it changes", async () => {
    await say({ stage: "start" });
    door = await openDoor(directory, 10);
    const heard: SetupState[] = [];
    const stop = door.watch((state) => heard.push(state));
    expect(heard).toEqual([{ stage: "start" }]);
    await say({ job: "install", stage: "working", step: "image" });
    await until(() => heard.length === 2);
    expect(heard[1]).toEqual({ job: "install", stage: "working", step: "image" });
    // Neither what can't be read nor what is gone changes what was last known.
    await say("{");
    await rm(path.join(directory, "state.json"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(heard).toHaveLength(2);
    stop();
    await say({ stage: "account" });
    const later: SetupState[] = [];
    await until(() => {
      door?.watch((state) => later.push(state))();
      return later.at(-1)?.stage === "account";
    });
    expect(heard).toHaveLength(2);
  });

  it("is not opened before the installer has said how far setup is", async () => {
    await expect(openDoor(directory)).rejects.toThrow("how far");
  });

  it("hands on one request on one line, and brings the answer back", async () => {
    await say({ stage: "start" });
    const heard = await installer('{"ok":false,"problem":"stage"}\n');
    door = await openDoor(directory);
    expect(await door.ask({ ask: "install", reach: "trial" })).toEqual({
      ok: false,
      problem: "stage",
    });
    expect(heard).toEqual(['{"ask":"install","reach":"trial"}\n']);
  });

  it("answers for an installer that does not", async () => {
    await say({ stage: "start" });
    door = await openDoor(directory);
    expect(await door.ask({ ask: "again" })).toEqual({ ok: false, problem: "server" });
    await installer("a shell's own words\n");
    expect(await door.ask({ ask: "again" })).toEqual({ ok: false, problem: "server" });
  });
});

describe("the installer's reader of requests", () => {
  /** The program itself, as the installer runs it. */
  const read = (text: string): Promise<{ failed: boolean; said: string }> =>
    new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [fileURLToPath(new URL("../src/read-request.ts", import.meta.url))],
        (error, stdout) => resolve({ failed: error !== null, said: stdout }),
      );
      child.stdin?.end(text);
    });

  it("hands over the fields, each ended by a NUL, and says that it is all of them", async () => {
    const password = "ü = $(id)\\";
    expect(
      await read(`${JSON.stringify({ ask: "account", email: "pat@example.org", password })}\n`),
    ).toEqual({
      failed: false,
      said: `ask\0account\0email\0pat@example.org\0password\0${password}\0\0\0`,
    });
  });

  it("says nothing for what is not a request", async () => {
    for (const text of ["", "{", "null", '{"ask":"run","command":"id"}', '{"ask":"install"}']) {
      expect(await read(text), text).toEqual({ failed: true, said: "" });
    }
  });
});
