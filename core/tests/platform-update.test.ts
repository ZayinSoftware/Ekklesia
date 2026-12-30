import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "../src/audit/index.js";
import { createModuleRequests } from "../src/modules/index.js";
import {
  createPlatformUpdateRequests,
  createPlatformUpdateResults,
  newPlatformUpdateRequestId,
  type PlatformUpdate,
  type PlatformUpdateEnd,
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
  ended: [],
  format: 1,
  installed: "0.2.15",
  last: null,
  lookedAt: AT,
  offer: null,
  only: null,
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
/** The last one, which also says over which modules it was undone. */
const lastOne = (change: Partial<NonNullable<PlatformUpdate["last"]>> = {}) => ({
  ...ended(change),
  modules: change.modules ?? [],
});

describe("what the server tells of updating the platform", () => {
  it("is read as the installer writes it", async () => {
    const states = await fixture("states.jsonl");
    // Of what a module's newer version says of itself, only what is known here (below).
    const known = (line: string) =>
      JSON.parse(line, (key, value) =>
        key !== "to" || value?.module === undefined
          ? value
          : {
              access: value.module.access,
              icon: value.module.icon,
              name: value.module.name,
              repository: value.repository,
              sha256: value.sha256,
              version: value.module.version,
            },
      );
    for (const line of states) {
      expect(parsePlatformUpdate(`${line}\n`), line).toEqual(known(line));
    }
    // Every kind of them is among those the installer's own tests made.
    const told = states.map((line) => JSON.parse(line) as PlatformUpdate);
    expect(new Set(told.map(({ state }) => state))).toEqual(
      new Set(["current", "available", "preparing", "ready", "blocked"]),
    );
    expect(told.some(({ plan }) => plan !== null)).toBe(true);
    expect(told.some(({ only }) => only !== null)).toBe(true);
    expect(
      new Set(told.flatMap(({ offer }) => offer?.offer.modules.map(({ change }) => change) ?? [])),
    ).toEqual(new Set(["keep", "update", "without"]));
    expect(told.some(({ running }) => running !== null)).toBe(true);
    expect(new Set(told.flatMap((state) => state.ended.map(({ result }) => result)))).toEqual(
      new Set(["installed", "undone", "missed", "cancelled", "refused"]),
    );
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
      { last: lastOne({ reason: "BROKEN" as "FAILED", result: "missed" }) },
    ],
    ["was installed for a reason", { last: lastOne({ reason: "FAILED" }) }],
    ["was undone for none", { last: lastOne({ result: "undone" }) }],
    ["was undone for what only a plan has", { last: lastOne({ reason: "OFF", result: "undone" }) }],
    [
      "was installed and names a module that it was undone over",
      { last: lastOne({ modules: ["signage"] }) },
    ],
    [
      "was undone over what is no module",
      { last: lastOne({ modules: ["../signage"], reason: "NOT_STARTED", result: "undone" }) },
    ],
    ["has an end of nobody's plan", { ended: [{ ...ended(), id: null }] }],
    ["has an end nobody knows", { ended: [ended({ result: "lost" as "missed" })] }],
    ["was refused for no reason", { ended: [{ ...ended(), result: "refused", version: null }] }],
    ["was refused and names a version", { ended: [ended({ result: "refused" as "missed" })] }],
    [
      "was cancelled for a reason",
      { ended: [{ ...ended({ reason: "OFF" }), result: "cancelled" }] },
    ],
    ["says nothing of the ends there are", { ended: undefined }],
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

  /** One with a module's update, and without; and the first of its modules, which is the one that is updated. */
  const withModules = async () => {
    const line = (await fixture("states.jsonl")).find(
      (each) => !each.includes('"only":null') && each.includes('"change":"update"'),
    );
    const state = JSON.parse(line ?? "");
    const [module, ...others] = state.offer.offer.modules;
    return {
      module,
      read: (change: object, more: object = {}) =>
        parsePlatformUpdate(
          JSON.stringify({
            ...state,
            offer: {
              ...state.offer,
              offer: { ...state.offer.offer, modules: [{ ...module, ...change }, ...others] },
            },
            ...more,
          }),
        ),
      state,
    };
  };

  it("takes from a module's newer version what it knows", async () => {
    const { module, read } = await withModules();
    expect(module).toMatchObject({ change: "update", id: "calendar", version: "0.1.0" });
    const to = (change: object) =>
      read({ to: { ...module.to, ...change } })?.offer?.offer.modules[0]?.to;
    const said = to({});
    expect(said).toEqual({
      access: [{ kind: "files" }, { kind: "module", module: "signage", required: false }],
      icon: "calendar",
      name: "The calendar",
      repository: "https://github.com/example-org/calendar",
      sha256: module.to.sha256,
      version: "0.2.0",
    });
    // An icon that only newer versions have is none here, and another format of a module's offer is as good.
    const { icon: _icon, ...plain } = said ?? {};
    expect(to({ module: { ...module.to.module, icon: "telescope" } })).toEqual(plain);
    expect(to({ format: 2, returns: undefined })).toEqual(said);
    // What it can't do without is that it is this module, by a version and a package.
    for (const wrong of [
      { module: { ...module.to.module, id: "signage" } },
      { module: { ...module.to.module, name: "" } },
      { module: { ...module.to.module, version: "newest" } },
      { module: { ...module.to.module, access: [{ module: "signage" }] } },
      // Nor is there an offer of what nobody could be told: an unknown kind, or more of a known one.
      { module: { ...module.to.module, access: [{ kind: "telephone", numbers: 2 }] } },
      { module: { ...module.to.module, access: [{ kind: "names", of: "everyone" }] } },
      { module: undefined },
      { repository: "http://example.org/calendar" },
      { sha256: "5" },
    ]) {
      expect(read({ to: { ...module.to, ...wrong } }), JSON.stringify(wrong)).toBeUndefined();
    }
  });

  it("is nothing when what becomes of a module can't be so", async () => {
    const { module, read, state } = await withModules();
    expect(read({})).toBeDefined();
    for (const wrong of [
      { to: null },
      { change: "keep" },
      { change: "without" },
      { change: "remove", to: null },
    ]) {
      expect(read(wrong), JSON.stringify(wrong)).toBeUndefined();
    }
    // "Only the platform" is there to leave out updates, and never what doesn't fit; and it is the same release.
    const { only } = state;
    expect(read({}, { only: null })).toBeDefined();
    expect(read({ change: "keep", to: null })).toBeUndefined();
    expect(read({ change: "without", to: null }, { only: null })).toBeDefined();
    expect(read({ change: "without", to: null })).toBeUndefined();
    expect(read({}, { only: state.offer })).toBeUndefined();
    const other = { ...only.offer, to: { ...only.offer.to, version: "0.2.17" } };
    expect(read({}, { only: { ...only, offer: other } })).toBeUndefined();
    expect(read({}, { offer: null })).toBeUndefined();
    expect(module.to).not.toBeNull();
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

  it("says whether the server has yet to take something, but for a look", async () => {
    expect(await requests.waiting()).toBe(false);
    for (const request of ALL) {
      const id = newPlatformUpdateRequestId();
      await requests.ask(id, request);
      expect(await requests.waiting(), request.verb).toBe(request.verb !== "platform-look");
      for (const name of await readdir(path.join(directory, "asked"))) {
        await rm(path.join(directory, "asked", name));
      }
    }
  });

  it("answers that an end is recorded with a name of its own, which asks for nothing", async () => {
    await requests.recorded(PLAN);
    await requests.recorded(PLAN);
    // The installer's own test takes this one (tests/installer-platform-update.test.ts).
    expect(await readdir(path.join(directory, "asked"))).toEqual([`${PLAN}.platform-recorded`]);
    expect(await requests.waiting()).toBe(false);
    expect(await requests.told(PLAN)).toBeUndefined();
    expect(await createModuleRequests(directory).all()).toEqual([]);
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

  it("has asked when the server has it, whatever was said of writing it", async () => {
    const request = { digest: DIGEST, notice: false, verb: "platform-now" } as const;
    expect(await requests.knows(PLAN)).toBe(false);
    // It was written, and an error came back.
    await requests.ask(PLAN, request);
    await expect(requests.ask(PLAN, request)).resolves.toBeUndefined();
    expect(await readdir(path.join(directory, "asked"))).toEqual([
      `${PLAN}.platform-now.${DIGEST}.at-once`,
    ]);
    expect(await requests.knows(PLAN)).toBe(true);
    // Taken: told of, whatever that says.
    await rm(path.join(directory, "asked", `${PLAN}.platform-now.${DIGEST}.at-once`));
    await tell(PLAN, "something newer than this release");
    expect(await requests.knows(PLAN)).toBe(true);
    await rm(path.join(directory, "asked"), { recursive: true });
    await expect(requests.ask("b".repeat(32), request)).rejects.toThrow();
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
  const OTHER = "b".repeat(32);
  const end = (change: Partial<PlatformUpdateEnd> = {}): PlatformUpdateEnd => ({
    at: AT,
    id: PLAN,
    reason: null,
    result: "installed",
    version: "0.2.16",
    ...change,
  });
  const BUSY = end({ reason: "BUSY", result: "missed" });
  const OFF = end({ id: OTHER, reason: "OFF", result: "missed" });
  const RECORDED = `${PLAN}.platform-recorded`;
  const NOW = `${PLAN}.platform-now.${DIGEST}.at-once`;

  const says = async (state: Partial<PlatformUpdate>) => {
    await tell("ready", "ready\n");
    await tell("update.json", { ...NOTHING, ...state });
  };
  const asked = async () => (await readdir(path.join(directory, "asked"))).sort();
  const take = (name: string) => rm(path.join(directory, "asked", name));
  /** The audit, which has each once and can be away; and an API that records in it, as each one that starts does. */
  const audit = new Map<string, SecurityAuditRecordInput>();
  let away: (input: SecurityAuditRecordInput) => boolean;
  const record = vi.fn(async (input: SecurityAuditRecordInput): Promise<void> => {
    buildSecurityAuditEnvelope(input);
    if (away(input)) throw new Error("the database is away");
    const key = input.idempotencyKey ?? "";
    if (!audit.has(key)) audit.set(key, input);
  });
  /** Whose request the audit has, too. */
  const requested = new Set<string>();
  const open = vi.fn(async (): Promise<readonly string[]> => {
    if (away({ action: "platform.update.look", actor: { kind: "system" } })) {
      throw new Error("the database is away");
    }
    return [...requested].filter((id) => !audit.has(`platform.update.result:${id}`));
  });
  const looked = vi.fn();
  const running = new Set<{ stop(): Promise<void> }>();
  const start = () => {
    const results = createPlatformUpdateResults({
      again: 5,
      open,
      record,
      requests: {
        knows: requests.knows,
        recorded: requests.recorded,
        state: () => {
          looked();
          return requests.state();
        },
        waiting: requests.waiting,
      },
    });
    running.add(results);
    results.follow();
    return results;
  };
  const ends = () =>
    [...audit.values()].map(({ metadata, reasonCode }) => [metadata?.planId, reasonCode]);
  /** Long enough for it to look a few times more, if it did. */
  const meanwhile = () => new Promise((resolve) => setTimeout(resolve, 40));

  beforeEach(async () => {
    audit.clear();
    requested.clear();
    away = () => false;
    open.mockClear();
    record.mockClear();
    looked.mockClear();
    await says({});
  });
  afterEach(async () => {
    for (const results of running) await results.stop();
    running.clear();
  });

  it.each<[PlatformUpdateEnd, Partial<SecurityAuditRecordInput>]>([
    [end(), {}],
    [
      end({ reason: "NOT_STARTED", result: "undone" }),
      { outcome: "failed", reasonCode: "undone-not-started" },
    ],
    [end({ reason: "OFF", result: "missed" }), { outcome: "failed", reasonCode: "missed-off" }],
    [end({ result: "cancelled" }), { outcome: "failed", reasonCode: "cancelled" }],
    [
      end({ reason: "OFFER_CHANGED", result: "refused", version: null }),
      { metadata: { planId: PLAN }, outcome: "refused", reasonCode: "offer-changed" },
    ],
  ])("writes $result down once, under its plan, and answers that it has", async (one, how) => {
    await says({ ended: [one] });
    start();
    await vi.waitFor(async () => expect(await asked()).toEqual([RECORDED]));
    // Still told, until the server has read the answer: which it does in its own time.
    await meanwhile();
    expect(record).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith({
      action: "platform.update.result",
      actor: { kind: "system" },
      idempotencyKey: `platform.update.result:${PLAN}`,
      metadata: { planId: PLAN, version: "0.2.16" },
      ...how,
    });
    await says({});
    // One that is still at it may answer once more, which the server takes no notice of.
    await meanwhile();
    await take(RECORDED);
    const before = looked.mock.calls.length;
    await meanwhile();
    // Nothing is left to wait for.
    expect(looked).toHaveBeenCalledTimes(before);
    expect(await asked()).toEqual([]);
  });

  it("writes nothing down that nobody planned here, or of a server that tells nothing", async () => {
    await says({ last: lastOne({ id: null }) });
    await start().stop();
    await rm(path.join(directory, "told", "ready"));
    await start().stop();
    await createPlatformUpdateResults({
      open,
      record,
      requests: createPlatformUpdateRequests(undefined),
    }).follow();
    await meanwhile();
    expect(looked).toHaveBeenCalledTimes(2);
    expect(record).not.toHaveBeenCalled();
    expect(await asked()).toEqual([]);
  });

  it("goes on looking until the server has taken what was asked, however late, and it has ended", async () => {
    await requests.ask(PLAN, { digest: DIGEST, notice: false, verb: "platform-now" });
    start();
    // Long after the look that follows the request: the server hasn't taken it.
    await vi.waitFor(() => expect(looked.mock.calls.length).toBeGreaterThan(3));
    await says({ plan: planned("2026-12-30T09:00:00Z") });
    await take(NOW);
    await meanwhile();
    expect(record).not.toHaveBeenCalled();
    await says({ ended: [BUSY] });
    await vi.waitFor(() => expect(ends()).toEqual([[PLAN, "missed-busy"]]));
  });

  it("finds out what was asked before it was started, taken or not", async () => {
    await requests.ask(PLAN, { digest: DIGEST, notice: false, verb: "platform-now" });
    await start().stop();
    expect(record).not.toHaveBeenCalled();
    // Another API, which nobody asked anything.
    start();
    await vi.waitFor(() => expect(looked.mock.calls.length).toBeGreaterThan(3));
    await says({ ended: [end({ reason: "TIME", result: "refused", version: null })] });
    await take(NOW);
    await vi.waitFor(() => expect(ends()).toEqual([[PLAN, "time"]]));
  });

  it("waits for no look", async () => {
    await requests.ask(PLAN, { verb: "platform-look" });
    start();
    await meanwhile();
    expect(looked).toHaveBeenCalledOnce();
  });

  it("loses neither of two that ended while the audit was away, nor when it is started again meanwhile", async () => {
    away = () => true;
    await says({ ended: [BUSY] });
    const first = start();
    await vi.waitFor(() => expect(record.mock.calls.length).toBeGreaterThan(1));
    await says({
      ended: [BUSY, OFF],
      last: lastOne({ id: OTHER, reason: "OFF", result: "missed" }),
    });
    await vi.waitFor(() => expect(record.mock.calls.length).toBeGreaterThan(4));
    // Nothing is answered that isn't written down.
    expect(await asked()).toEqual([]);
    await first.stop();
    start();
    // Then only the first can't be written: that keeps the second from nothing.
    away = ({ metadata }) => metadata?.planId === PLAN;
    await vi.waitFor(async () => expect(await asked()).toEqual([`${OTHER}.platform-recorded`]));
    expect(ends()).toEqual([[OTHER, "missed-off"]]);
    away = () => false;
    await vi.waitFor(async () =>
      expect(await asked()).toEqual([RECORDED, `${OTHER}.platform-recorded`]),
    );
    expect(ends()).toEqual([
      [OTHER, "missed-off"],
      [PLAN, "missed-busy"],
    ]);
  });

  describe("that is in the audit, and that the server has nothing more to tell of", () => {
    const UNKNOWN = { outcome: "failed", reasonCode: "unknown" };
    const ask = () => requests.ask(PLAN, { digest: DIGEST, notice: false, verb: "platform-now" });
    /** What it is given, and that it is given it once: also when another API starts. */
    const isGiven = async (how: object) => {
      requested.add(PLAN);
      const first = start();
      await vi.waitFor(() => expect(audit.size).toBe(1));
      expect([...audit.values()]).toEqual([expect.objectContaining(how)]);
      await first.stop();
      start();
      await meanwhile();
      expect(record).toHaveBeenCalledOnce();
      // Nothing was asked for it, then or now.
      expect(await asked()).toEqual([]);
    };

    it.each([
      null,
      lastOne({ id: OTHER }),
      lastOne({ id: null }),
    ])("is unknown to the next API, once: the one before ended before it asked, or a restore came in between", async (last) => {
      await says({ last });
      await isGiven(UNKNOWN);
    });

    it("is unknown as well while the server still has that it took it, when a restore brought an earlier audit back", async () => {
      await tell(PLAN, "done");
      await isGiven(UNKNOWN);
    });

    it.each<["with" | "without", Parameters<typeof ended>[0], Partial<SecurityAuditRecordInput>]>([
      ["without", {}, {}],
      ["with", {}, {}],
      [
        "without",
        { reason: "NOT_STARTED", result: "undone" },
        { outcome: "failed", reasonCode: "undone-not-started" },
      ],
    ])("ends as the last update did when it was that one, %s what the server has of the request for a week: %j", async (marker, change, how) => {
      if (marker === "with") {
        await tell(PLAN, "done");
      }
      await says({ last: lastOne(change) });
      await isGiven({ ...how, metadata: { planId: PLAN, version: "0.2.16" } });
      expect([...audit.values()][0]?.outcome).toBe(how.outcome);
    });

    it("is unknown when asking failed and the server couldn't be read, or this API ended before it wrote that down", async () => {
      const first = start();
      const failing = (id: string) =>
        first.asking(id, async () => {
          requested.add(id);
          throw new Error("the disk is away");
        });
      await rm(path.join(directory, "asked"), { recursive: true });
      await expect(failing(PLAN)).rejects.toThrow("the disk is away");
      await mkdir(path.join(directory, "asked"));
      await vi.waitFor(() => expect(ends()).toEqual([[PLAN, "unknown"]]));
      away = () => true;
      await expect(failing(OTHER)).rejects.toThrow("the disk is away");
      await first.stop();
      away = () => false;
      start();
      await vi.waitFor(() =>
        expect(ends()).toEqual([
          [PLAN, "unknown"],
          [OTHER, "unknown"],
        ]),
      );
    });

    it("was never asked when asking failed, and is nothing when the audit hasn't got it", async () => {
      const results = start();
      await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
      await meanwhile();
      await expect(
        results.asking(PLAN, async () => {
          requested.add(PLAN);
          throw new Error("the disk is full");
        }),
      ).rejects.toThrow("the disk is full");
      await vi.waitFor(() => expect(ends()).toEqual([[PLAN, "not-asked"]]));
      expect([...audit.values()]).toEqual([expect.objectContaining({ outcome: "refused" })]);
      await expect(
        results.asking(OTHER, async () => {
          throw new Error("the database is away");
        }),
      ).rejects.toThrow("the database is away");
      await meanwhile();
      expect(audit.size).toBe(1);
    });

    it("isn't given up while it is being asked, nor when it was in spite of an error", async () => {
      const results = start();
      let go: () => void = () => undefined;
      const going = results.asking(PLAN, async () => {
        requested.add(PLAN);
        await new Promise<void>((resolve) => {
          go = resolve;
        });
        await ask();
        throw new Error("the answer was lost");
      });
      for (let look = 0; look < 5; look += 1) {
        results.follow();
        await meanwhile();
      }
      expect(record).not.toHaveBeenCalled();
      go();
      await expect(going).rejects.toThrow("the answer was lost");
      await meanwhile();
      expect(record).not.toHaveBeenCalled();
      // The server takes it, plans it, and it ends as any other.
      await tell(PLAN, "done");
      await says({ plan: planned("2026-12-30T09:00:00Z") });
      await take(NOW);
      await meanwhile();
      expect(record).not.toHaveBeenCalled();
      await says({ ended: [end()] });
      await vi.waitFor(async () => expect(await asked()).toEqual([RECORDED]));
      await says({});
      await take(RECORDED);
      await meanwhile();
      expect(ends()).toEqual([[PLAN, undefined]]);
      expect(record).toHaveBeenCalledOnce();
    });

    it.each<[string, () => Promise<void>]>([
      ["it tells nothing", () => rm(path.join(directory, "told", "ready"))],
      ["it has yet to take something", ask],
      [
        "an update is under way",
        () => says({ running: { since: AT, step: "finishing", version: "0.2.16" } }),
      ],
      ["it has the end of another", () => says({ ended: [{ ...OFF, id: "c".repeat(32) }] })],
      ["it is planned", () => says({ plan: planned("2026-12-30T09:00:00Z") })],
    ])("isn't given up while %s", async (_, given) => {
      requested.add(PLAN);
      away = ({ metadata }) => metadata?.planId === "c".repeat(32);
      await given();
      start();
      await vi.waitFor(() => expect(looked.mock.calls.length).toBeGreaterThan(3));
      expect(audit.size).toBe(0);
    });

    it("is found once the audit can be read, and isn't lost when it can't be written", async () => {
      requested.add(PLAN);
      away = () => true;
      start();
      await vi.waitFor(() => expect(open.mock.calls.length).toBeGreaterThan(2));
      away = ({ metadata }) => metadata?.planId === PLAN;
      await vi.waitFor(() => expect(record.mock.calls.length).toBeGreaterThan(2));
      expect(audit.size).toBe(0);
      away = () => false;
      await vi.waitFor(() => expect(ends()).toEqual([[PLAN, "unknown"]]));
    });
  });

  it("has every one of more than the server tells at once", async () => {
    let left = Array.from({ length: 150 }, (_, index) =>
      end({
        id: index.toString(16).padStart(32, "0"),
        reason: "PLANNED",
        result: "refused",
        version: null,
      }),
    );
    const all = left.map(({ id }) => [id, "planned"]);
    await says({ ended: left.slice(0, 64) });
    start();
    // The server's part: it takes the answers, and tells of the next ones.
    while (left.length > 0) {
      await vi.waitFor(async () => expect((await asked()).length).toBeGreaterThan(0));
      const answers = await asked();
      left = left.filter(({ id }) => !answers.includes(`${id}.platform-recorded`));
      await says({ ended: left.slice(0, 64) });
      for (const answer of answers) await take(answer);
    }
    await meanwhile();
    for (const answer of await asked()) await take(answer);
    expect(ends()).toEqual(all);
    expect(record).toHaveBeenCalledTimes(all.length);
    await meanwhile();
    expect(await asked()).toEqual([]);
  });

  it("answers once more after a restart, and has it in the audit once", async () => {
    await says({ ended: [BUSY] });
    const first = start();
    await vi.waitFor(async () => expect(await asked()).toEqual([RECORDED]));
    await first.stop();
    start();
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(2));
    await meanwhile();
    expect(await asked()).toEqual([RECORDED]);
    expect(audit.size).toBe(1);
  });

  it("tries again when it can't be read, and no more once it is stopped", async () => {
    await says({ ended: [BUSY] });
    await rename(path.join(directory, "told"), path.join(directory, "gone"));
    const results = start();
    await vi.waitFor(() => expect(looked.mock.calls.length).toBeGreaterThan(2));
    await rename(path.join(directory, "gone"), path.join(directory, "told"));
    await vi.waitFor(() => expect(audit.size).toBe(1));
    await results.stop();
    const before = looked.mock.calls.length;
    results.follow();
    await meanwhile();
    expect(looked).toHaveBeenCalledTimes(before);
  });

  it("waits until an hour before a plan that is far ahead", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-30T21:00:00Z") });
    try {
      const state = vi.fn(async () => ({ ...NOTHING, plan: planned(AT) }));
      const results = createPlatformUpdateResults({
        open: async () => [],
        record,
        requests: {
          knows: async () => false,
          recorded: vi.fn(),
          state,
          waiting: async () => false,
        },
      });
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
