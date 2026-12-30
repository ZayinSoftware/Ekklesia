import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecurityAuditRecordInput } from "../src/audit/index.js";
import { createModuleRequests } from "../src/modules/index.js";
import {
  createPlatformUpdateRequests,
  createPlatformUpdateResults,
  newPlatformUpdateRequestId,
  type PlatformUpdate,
  type PlatformUpdateRequests,
  parsePlatformUpdate,
  parsePlatformUpdateRequestStatus,
} from "../src/platform-update/index.js";

/**
 * Updating the platform from the Dashboard (ADR 0152 §2), Core's side: what the server tells, one empty file for each
 * thing asked, and the record of how each update ended. The other side is `deploy/ekklesia-install`, whose own words
 * these fixtures are (`tests/installer-platform-update.test.ts`).
 */

const DIGEST = "d".repeat(64);
const PLAN = "a".repeat(32);
const AT = "2026-12-31T09:00:00Z";
let directory: string;
let requests: PlatformUpdateRequests;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ekklesia-platform-update-"));
  await mkdir(path.join(directory, "asked"));
  await mkdir(path.join(directory, "told"));
  requests = createPlatformUpdateRequests(directory);
});
afterEach(() => rm(directory, { force: true, recursive: true }));

const fixture = async (name: string) =>
  (await readFile(new URL(`fixtures/platform-update/${name}`, import.meta.url), "utf8"))
    .trim()
    .split("\n");

/** Whole at once, as the installer writes it: it is read while it is being told. */
const tell = async (name: string, content: unknown) => {
  await writeFile(
    path.join(directory, "next"),
    typeof content === "string" ? content : JSON.stringify(content),
  );
  await rename(path.join(directory, "next"), path.join(directory, "told", name));
};

const NOTHING: PlatformUpdate = {
  blockedBy: [],
  completeAt: AT,
  format: 1,
  installed: "0.2.15",
  last: null,
  lookedAt: AT,
  offer: null,
  plan: null,
  running: null,
  state: "current",
  version: null,
};
const planned = (at: string) => ({ at, digest: DIGEST, id: PLAN, version: "0.2.16" });
const ended = (change: Partial<NonNullable<PlatformUpdate["last"]>> = {}) => ({
  at: AT,
  id: PLAN,
  reason: null,
  result: "installed" as const,
  version: "0.2.16",
  ...change,
});

describe("what the server tells of updating the platform", () => {
  it("is read as the installer writes it", async () => {
    const states = await fixture("states.jsonl");
    for (const line of states) {
      expect(parsePlatformUpdate(`${line}\n`), line).toEqual(JSON.parse(line));
    }
    // Every kind of them is among those the installer's own tests made.
    const told = states.map((line) => JSON.parse(line) as PlatformUpdate);
    expect(new Set(told.map(({ state }) => state))).toEqual(
      new Set(["current", "available", "preparing", "ready", "blocked"]),
    );
    expect(told.some(({ plan }) => plan !== null)).toBe(true);
    expect(told.some(({ running }) => running !== null)).toBe(true);
    for (const line of await fixture("statuses.jsonl")) {
      expect(parsePlatformUpdateRequestStatus(line), line).toEqual(JSON.parse(line));
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ["is of another format", { format: 2 }],
    ["has more in it", { log: "/var/log" }],
    ["names no version that is installed", { installed: "latest" }],
    ["is ready without an offer", { state: "ready", version: "0.2.16" }],
    ["is blocked by nothing", { state: "blocked", version: "0.2.16" }],
    ["is available and names no version", { state: "available" }],
    ["is current and names a version", { version: "0.2.16" }],
    [
      "says what blocks it while it is available",
      { blockedBy: [{ modules: [], reason: "BACKUP" }] },
    ],
    [
      "has a reason nobody knows",
      { last: ended({ reason: "BROKEN" as "FAILED", result: "missed" }) },
    ],
    ["was installed for a reason", { last: ended({ reason: "FAILED" }) }],
    ["was undone for none", { last: ended({ result: "undone" }) }],
    ["was undone for what only a plan has", { last: ended({ reason: "OFF", result: "undone" }) }],
    ["has a plan whose id is none", { plan: { ...planned(AT), id: "../../etc" } }],
    ["has a plan for no moment", { plan: planned("tonight") }],
    ["is at a step nobody knows", { running: { since: AT, step: "rm -rf /", version: "0.2.16" } }],
  ])("is nothing when it %s", (_, change) => {
    expect(parsePlatformUpdate(JSON.stringify(NOTHING))).toEqual(NOTHING);
    expect(parsePlatformUpdate(JSON.stringify({ ...NOTHING, ...change }))).toBeUndefined();
  });

  it("is nothing when its offer isn't of the version that it says, or isn't whole", async () => {
    const line = (await fixture("states.jsonl")).find((each) => each.includes('"state":"ready"'));
    const ready = JSON.parse(line ?? "") as {
      version: string;
      offer: { digest: string; offer: Record<string, unknown> };
    };
    const { offer } = ready;
    expect(parsePlatformUpdate(JSON.stringify(ready))).toBeDefined();
    for (const wrong of [
      { ...ready, version: "0.9.9" },
      { ...ready, state: "preparing" },
      { ...ready, offer: { ...offer, digest: "0" } },
      { ...ready, offer: { ...offer, offer: { ...offer.offer, images: ["node:24"] } } },
      { ...ready, offer: { ...offer, offer: { ...offer.offer, command: "id" } } },
      { ...ready, offer: { ...offer, offer: { ...offer.offer, migrations: undefined } } },
    ]) {
      expect(parsePlatformUpdate(JSON.stringify(wrong)), JSON.stringify(wrong)).toBeUndefined();
    }
  });

  it("is there only where the server listens", async () => {
    expect(await requests.state()).toBeUndefined();
    await tell("update.json", NOTHING);
    expect(await requests.state()).toBeUndefined();
    await tell("ready", "ready\n");
    expect(await requests.state()).toEqual(NOTHING);
    await tell("update.json", "{");
    expect(await requests.state()).toBeUndefined();
    for (const nowhere of [undefined, "", "relative/path"]) {
      const none = createPlatformUpdateRequests(nowhere);
      expect(await none.state()).toBeUndefined();
      expect(await none.told(PLAN)).toBeUndefined();
      await expect(none.ask(PLAN, { verb: "platform-look" })).rejects.toThrow();
    }
  });
});

describe("asking the server", () => {
  const ALL = [
    { verb: "platform-look" },
    { digest: DIGEST, notice: true, verb: "platform-now" },
    { digest: DIGEST, notice: false, verb: "platform-now" },
    { at: new Date(AT), digest: DIGEST, verb: "platform-at" },
    { plan: PLAN, verb: "platform-cancel" },
  ] as const;

  it("leaves one empty file whose name is the whole request, as the installer knows it", async () => {
    const ids = ALL.map((_, index) => index.toString(16).padStart(32, "0"));
    for (const [index, request] of ALL.entries()) await requests.ask(ids[index] ?? "", request);
    const names = (await readdir(path.join(directory, "asked"))).sort();
    // The installer's own test holds each of these to what it takes (tests/installer-platform-update.test.ts).
    expect(names).toEqual(await fixture("asked.txt"));
    for (const name of names) {
      const file = await stat(path.join(directory, "asked", name));
      expect([file.size, file.mode & 0o777]).toEqual([0, 0o600]);
    }
    for (const [index, { verb }] of ALL.entries()) {
      expect(await requests.told(ids[index] ?? "")).toMatchObject({ state: "waiting", verb });
    }
  });

  it("takes what the server tells before what was asked, and knows nothing of others", async () => {
    const id = newPlatformUpdateRequestId();
    expect(id).toMatch(/^[0-9a-f]{32}$/u);
    await requests.ask(id, { plan: PLAN, verb: "platform-cancel" });
    const status = {
      at: AT,
      format: 1,
      reason: "NOT_PLANNED",
      state: "failed",
      verb: "platform-cancel",
    };
    await tell(id, status);
    expect(await requests.told(id)).toEqual(status);
    await tell("update.json", NOTHING);
    await writeFile(path.join(directory, "asked", `${"b".repeat(32)}.look`), "");
    for (const other of [
      "b".repeat(32),
      "c".repeat(32),
      "update.json",
      "../told/update.json",
      "",
    ]) {
      expect(await requests.told(other), other).toBeUndefined();
    }
  });

  it("isn't a request about a module", async () => {
    const modules = createModuleRequests(directory);
    const [asked, told] = [newPlatformUpdateRequestId(), newPlatformUpdateRequestId()];
    await requests.ask(asked, { verb: "platform-look" });
    await tell(told, { at: AT, format: 1, reason: null, state: "done", verb: "platform-look" });
    await tell("update.json", NOTHING);
    expect(await modules.all()).toEqual([]);
    expect(await modules.told(asked)).toBeUndefined();
    expect(await modules.told(told)).toBeUndefined();
  });

  it("answers an error when what is told can't be read", async () => {
    const kept = path.join(directory, "kept");
    await rename(path.join(directory, "told"), kept);
    await expect(requests.state()).rejects.toThrow();
    await expect(requests.told(PLAN)).rejects.toThrow();
  });
});

describe("recording how an update ended", () => {
  const recording = (
    state: () => Promise<PlatformUpdate | undefined>,
    record = vi.fn(async (_: SecurityAuditRecordInput): Promise<unknown> => undefined),
  ) => {
    const looked = vi.fn(state);
    return {
      looked,
      record,
      results: createPlatformUpdateResults({ again: 5, record, requests: { state: looked } }),
    };
  };

  it.each([
    [ended(), {}],
    [
      ended({ reason: "NOT_STARTED", result: "undone" }),
      { outcome: "failed", reasonCode: "undone-not-started" },
    ],
    [ended({ reason: "OFF", result: "missed" }), { outcome: "failed", reasonCode: "missed-off" }],
  ])("writes it down once, under its plan", async (last, how) => {
    const { looked, record, results } = recording(async () => ({ ...NOTHING, last }));
    results.follow();
    await vi.waitFor(() => expect(record).toHaveBeenCalledOnce());
    expect(record).toHaveBeenCalledWith({
      action: "platform.update.result",
      actor: { kind: "system" },
      idempotencyKey: `platform.update.result:${PLAN}`,
      metadata: { planId: PLAN, version: "0.2.16" },
      ...how,
    });
    results.follow();
    await vi.waitFor(() => expect(looked).toHaveBeenCalledTimes(2));
    await results.stop();
    expect(record).toHaveBeenCalledOnce();
  });

  it("writes nothing down that nobody planned here, or of a server that tells nothing", async () => {
    for (const state of [{ ...NOTHING, last: ended({ id: null }) }, NOTHING, undefined]) {
      const { looked, record, results } = recording(async () => state);
      results.follow();
      await vi.waitFor(() => expect(looked).toHaveBeenCalled());
      await results.stop();
      expect(record).not.toHaveBeenCalled();
      // Nothing is planned: there is nothing to wait for.
      expect(looked).toHaveBeenCalledOnce();
    }
  });

  it("goes on looking for as long as one is planned or under way", async () => {
    let state: PlatformUpdate = { ...NOTHING, plan: planned(AT) };
    const { looked, record, results } = recording(async () => state);
    results.follow();
    await vi.waitFor(() => expect(looked.mock.calls.length).toBeGreaterThan(2));
    expect(record).not.toHaveBeenCalled();
    state = { ...NOTHING, last: ended({ reason: "BUSY", result: "missed" }) };
    await vi.waitFor(() => expect(record).toHaveBeenCalledOnce());
    await results.stop();
  });

  it("tries again when it can't be read or written, and no more once it is stopped", async () => {
    let refusals = 2;
    const { looked, record, results } = recording(
      async () => {
        if (looked.mock.calls.length === 1) throw new Error("it is away");
        return { ...NOTHING, last: ended() };
      },
      vi.fn(async () => {
        if (refusals > 0) {
          refusals -= 1;
          throw new Error("the database is away");
        }
      }),
    );
    results.follow();
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(3));
    await results.stop();
    const before = looked.mock.calls.length;
    results.follow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(looked).toHaveBeenCalledTimes(before);
  });

  it("waits until an hour before a plan that is far ahead", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-30T21:00:00Z") });
    try {
      const state = vi.fn(async () => ({ ...NOTHING, plan: planned(AT) }));
      const results = createPlatformUpdateResults({ record: vi.fn(), requests: { state } });
      results.follow();
      await vi.advanceTimersByTimeAsync(10 * 60 * 60 * 1000);
      expect(state).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(63 * 60 * 1000);
      expect(state.mock.calls.length).toBeGreaterThan(2);
      await results.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
