import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecurityAuditRecordInput } from "../src/audit/index.js";
import {
  createModuleRequestResults,
  createModuleRequests,
  type ModuleRequestStatus,
  type ModuleRequests,
  newModuleRequestId,
} from "../src/modules/index.js";

/**
 * The API's side of changing modules (ADR 0143 §3): one empty file asked for each request, and what the
 * server tells of it. The other side is `deploy/ekklesia-install`, whose own words these fixtures are
 * (`tests/installer-modules.test.ts`).
 */

const DIGEST = "d".repeat(64);
let directory: string;
let requests: ModuleRequests;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ekklesia-module-requests-"));
  await mkdir(path.join(directory, "asked"));
  await mkdir(path.join(directory, "told"));
  requests = createModuleRequests(directory);
});
afterEach(() => rm(directory, { force: true, recursive: true }));

const fixture = async (name: string) =>
  (await readFile(new URL(`fixtures/module-requests/${name}.jsonl`, import.meta.url), "utf8"))
    .trim()
    .split("\n");

function statusOf(change: Partial<ModuleRequestStatus>): ModuleRequestStatus {
  return {
    at: "2026-12-27T03:10:00Z",
    blockedBy: null,
    format: 1,
    module: "calendar",
    reason: null,
    state: "done",
    step: null,
    verb: "install",
    ...change,
  };
}

/** Whole at once, as the installer writes it: it is read while it is being told. */
const tell = async (id: string, change: Partial<ModuleRequestStatus>) => {
  await writeFile(path.join(directory, "next"), JSON.stringify(statusOf(change)));
  await rename(path.join(directory, "next"), path.join(directory, "told", id));
};

/** What is at `file` can't be read, whoever runs this: a link that leads to itself is there. */
const block = async (file: string) => {
  await symlink(path.basename(file), path.join(directory, "next"));
  await rename(path.join(directory, "next"), file);
};

describe("asking the server", () => {
  it("leaves one empty file whose name is the whole request", async () => {
    const id = newModuleRequestId();
    expect(id).toMatch(/^[0-9a-f]{32}$/u);
    const other = newModuleRequestId();
    await requests.ask(id, { digest: DIGEST, module: "calendar", verb: "install" });
    await requests.ask(other, { verb: "look" });

    const names = await readdir(path.join(directory, "asked"));
    expect(new Set(names)).toEqual(new Set([`${id}.install.calendar.${DIGEST}`, `${other}.look`]));
    for (const name of names) {
      const file = await stat(path.join(directory, "asked", name));
      expect([file.size, file.mode & 0o777]).toEqual([0, 0o600]);
    }
    const update = newModuleRequestId();
    await requests.ask(update, { digest: DIGEST, module: "calendar", verb: "update" });
    const back = newModuleRequestId();
    await requests.ask(back, { digest: DIGEST, module: "calendar", verb: "back" });
    for (const verb of ["remove", "restart"] as const) {
      await requests.ask(newModuleRequestId(), { module: "calendar", verb });
    }
    expect((await readdir(path.join(directory, "asked"))).map((name) => name.slice(33))).toEqual(
      expect.arrayContaining([
        `update.calendar.${DIGEST}`,
        `back.calendar.${DIGEST}`,
        "remove.calendar",
        "restart.calendar",
      ]),
    );
    expect(await requests.told(back)).toMatchObject({
      module: "calendar",
      state: "waiting",
      verb: "back",
    });
    expect(await requests.told(update)).toMatchObject({
      module: "calendar",
      state: "waiting",
      verb: "update",
    });
  });

  it("listens only where the server says so, and asks nothing where nobody would answer", async () => {
    expect(await requests.listens()).toBe(false);
    await writeFile(path.join(directory, "told", "ready"), "ready\n");
    expect(await requests.listens()).toBe(true);

    for (const nowhere of [undefined, "", "relative/path"]) {
      const none = createModuleRequests(nowhere);
      expect(await none.listens()).toBe(false);
      expect(await none.findings()).toBeUndefined();
      expect(await none.all()).toEqual([]);
      expect(await none.told("a".repeat(32))).toBeUndefined();
      await expect(none.ask("a".repeat(32), { verb: "look" })).rejects.toThrow();
    }
  });
});

describe("what the server tells", () => {
  it("is read as the installer writes it, and as waiting before the server takes it up", async () => {
    for (const line of await fixture("statuses")) {
      const id = newModuleRequestId();
      await writeFile(path.join(directory, "told", id), line);
      expect(await requests.told(id)).toEqual(JSON.parse(line));
    }
    const id = newModuleRequestId();
    await requests.ask(id, { module: "calendar", verb: "remove" });
    expect(await requests.told(id)).toMatchObject({
      module: "calendar",
      state: "waiting",
      step: null,
      verb: "remove",
    });
    // The server tells of it before it takes it from what is asked: what it tells wins.
    await tell(id, { state: "working", step: "checking", verb: "remove" });
    expect(await requests.told(id)).toMatchObject({ state: "working", step: "checking" });
  });

  it("is nothing for a request it doesn't know, or one that is no request", async () => {
    await writeFile(path.join(directory, "told", "b".repeat(32)), "{");
    await writeFile(path.join(directory, "secret"), JSON.stringify(statusOf({})));
    for (const id of ["a".repeat(32), "b".repeat(32), "ready", "../secret", ""]) {
      expect(await requests.told(id), id).toBeUndefined();
    }
  });

  it("lists what was asked and what was told once each, the oldest first", async () => {
    const [first, second, third] = [1, 2, 3].map((n) => String(n).repeat(32)) as [
      string,
      string,
      string,
    ];
    await tell(second, { at: "2026-12-20T03:12:00Z" });
    await tell(first, { at: "2026-12-20T03:10:00Z", state: "working", step: "starting" });
    await requests.ask(first, { digest: DIGEST, module: "calendar", verb: "install" });
    await requests.ask(third, { verb: "look" });
    await writeFile(path.join(directory, "asked", "no-request"), "");
    await writeFile(path.join(directory, "told", "ready"), "ready\n");
    expect((await requests.all()).map(({ id, status }) => [id, status.state])).toEqual([
      [first, "working"],
      [second, "done"],
      [third, "waiting"],
    ]);
  });

  it("reads what the last look found", async () => {
    expect(await requests.findings()).toBeUndefined();
    const [line = ""] = await fixture("findings");
    await writeFile(path.join(directory, "told", "modules.json"), line);
    expect(await requests.findings()).toEqual(JSON.parse(line));
    await writeFile(path.join(directory, "told", "modules.json"), "{}");
    expect(await requests.findings()).toBeUndefined();
  });
});

describe("what can't be read", () => {
  it("is an error, and never told as something that isn't there", async () => {
    const id = "a".repeat(32);
    const told = path.join(directory, "told");
    await block(path.join(told, id));
    await expect(requests.told(id)).rejects.toThrow();
    await expect(requests.all()).rejects.toThrow();
    await block(path.join(told, "ready"));
    await expect(requests.listens()).rejects.toThrow();
    await block(path.join(told, "modules.json"));
    await expect(requests.findings()).rejects.toThrow();

    await tell(id, { state: "working", step: "starting" });
    for (const part of ["asked", "told"]) {
      const kept = path.join(directory, "kept");
      await rename(path.join(directory, part), kept);
      // Nor is a directory that is gone an empty one.
      await expect(requests.all(), part).rejects.toThrow();
      await block(path.join(directory, part));
      await expect(requests.all(), part).rejects.toThrow();
      await rm(path.join(directory, part));
      await rename(kept, path.join(directory, part));
    }
    expect(await requests.all()).toHaveLength(1);
    expect(await requests.told(id)).toMatchObject({ state: "working" });

    // Listed, and gone by the time it is read: the list is not whole, whatever the rest says.
    const gone = "b".repeat(32);
    await symlink("nowhere", path.join(told, gone));
    await expect(requests.all()).rejects.toThrow();
    await rm(path.join(told, gone));
    await symlink("nowhere", path.join(directory, "asked", `${gone}.look`));
    await expect(requests.all()).rejects.toThrow();
    // Taken meanwhile: it is told.
    await tell(gone, { module: null, verb: "look" });
    expect(await requests.all()).toHaveLength(2);
  });
});

describe("a configured directory that is gone for a moment", () => {
  it("is an error in every read, and what was there is there again with it", async () => {
    // The server has told of it, and taken it from what is asked.
    const id = "a".repeat(32);
    const unknown = "b".repeat(32);
    await tell(id, { state: "working", step: "starting" });
    await writeFile(path.join(directory, "told", "ready"), "ready\n");
    const reads = () =>
      Promise.allSettled([
        requests.told(id),
        requests.told(unknown),
        requests.listens(),
        requests.findings(),
        requests.all(),
      ]).then((results) => results.map(({ status }) => status));

    const kept = path.join(directory, "kept");
    await rename(path.join(directory, "told"), kept);
    expect(await reads()).toEqual(Array(5).fill("rejected"));
    await rename(kept, path.join(directory, "told"));
    expect(await reads()).toEqual(Array(5).fill("fulfilled"));
    expect(await requests.told(id)).toMatchObject({ state: "working", step: "starting" });
    expect(await requests.told(unknown)).toBeUndefined();
    expect(await requests.listens()).toBe(true);
  });

  it("is an error, too, when it goes between one look and the next", async () => {
    // Listed, and gone by the time it is read, with nothing told of it.
    const id = "a".repeat(32);
    await symlink("nowhere", path.join(directory, "asked", `${id}.look`));
    await expect(requests.told(id)).rejects.toThrow();
    await symlink("nowhere", path.join(directory, "told", id));
    await expect(requests.told(id)).rejects.toThrow();
  });
});

describe("recording what became of a change", () => {
  const failed = "f".repeat(32);
  const done = "d".repeat(32);
  const open = "a".repeat(32);

  it("records each change's end once, under its request, and never a look", async () => {
    await tell(done, {});
    await tell(failed, { reason: "NOT_STARTED", state: "failed" });
    await tell("c".repeat(32), { module: null, verb: "look" });
    await tell(open, { state: "working", step: "starting", verb: "remove" });
    const records: SecurityAuditRecordInput[] = [];
    const results = createModuleRequestResults({
      again: 5,
      record: async (record) => records.push(record),
      requests,
    });

    results.follow();
    await vi.waitFor(() => expect(records).toHaveLength(2));
    expect(records).toEqual(
      expect.arrayContaining([
        {
          action: "module.change.result",
          actor: { kind: "system" },
          idempotencyKey: `module.change.result:${done}`,
          metadata: { change: "install", requestId: done },
          targetId: "calendar",
        },
        {
          action: "module.change.result",
          actor: { kind: "system" },
          idempotencyKey: `module.change.result:${failed}`,
          metadata: { change: "install", requestId: failed },
          outcome: "failed",
          reasonCode: "not-started",
          targetId: "calendar",
        },
      ]),
    );

    // The one that was open is looked at again, by itself, until it ends.
    await tell(open, { verb: "remove" });
    await vi.waitFor(() => expect(records).toHaveLength(3));
    expect(records[2]).toMatchObject({ metadata: { change: "remove", requestId: open } });
    await results.stop();
  });

  it("keeps looking for the end of a change while what the server tells can't be read", async () => {
    for (const what of [`told/${open}`, "told", "asked"]) {
      await tell(open, { state: "working", step: "starting" });
      const all = vi.fn(requests.all);
      const record = vi.fn(async () => undefined);
      const results = createModuleRequestResults({ again: 5, record, requests: { all } });
      const looks = (more: number) => {
        const before = all.mock.calls.length;
        return vi.waitFor(() =>
          expect(all.mock.calls.length, what).toBeGreaterThanOrEqual(before + more),
        );
      };
      results.follow();
      await looks(2);

      // For a few looks it can't be read, and by then the change is over.
      const place = path.join(directory, what);
      const kept = path.join(directory, "kept");
      const isDirectory = !what.includes("/");
      if (isDirectory) {
        await rename(place, kept);
      }
      await block(place);
      await looks(4);
      expect(record, what).not.toHaveBeenCalled();
      if (isDirectory) {
        await rm(place);
        await rename(kept, place);
      }
      await tell(open, {});

      await vi.waitFor(() => expect(record, what).toHaveBeenCalledOnce());
      expect(record, what).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: `module.change.result:${open}` }),
      );
      await results.stop();
    }
  });

  it("tries again after a record that could not be written, and nothing more once stopped", async () => {
    await tell(done, {});
    let refusals = 2;
    const record = vi.fn(async () => {
      if (refusals > 0) {
        refusals -= 1;
        throw new Error("the database is away");
      }
    });
    const results = createModuleRequestResults({ again: 5, record, requests });
    results.follow();
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(3));
    await results.stop();

    await tell(failed, { reason: "FAILED", state: "failed" });
    results.follow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(record).toHaveBeenCalledTimes(3);
  });
});
