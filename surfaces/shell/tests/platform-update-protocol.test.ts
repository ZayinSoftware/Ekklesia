import { describe, expect, it, vi } from "vitest";
import type { EkklesiaHostConfig } from "../src/host-protocol.js";
import { HostInstallationError } from "../src/installation-protocol.js";
import {
  askToCancelUpdate,
  askToLookForUpdate,
  askToUpdatePlatform,
  parsePlatformUpdate,
  parseServerNotice,
  readPlatformUpdate,
  readPlatformUpdateRequest,
  readServerNotice,
} from "../src/platform-update-protocol.js";

/** What Settings → System and every open Dashboard ask the server about its update (ADR 0152). */

const apiBaseUrl = "https://api.example.test";
const READY = {
  available: true,
  blockedBy: [{ modules: [{ id: "calendar", name: "Calendar" }], reason: "MODULE" }],
  completeAt: "2026-12-30T09:00:00Z",
  history: [
    { at: "2026-12-20T09:00:00Z", from: "0.2.14", reason: null, result: "installed", to: "0.2.15" },
  ],
  installed: "0.2.15",
  last: { at: "2026-12-29T09:00:00Z", reason: "OFF", result: "missed", version: "0.2.16" },
  lookedAt: "2026-12-30T09:00:00Z",
  offer: {
    digest: "d".repeat(64),
    migrations: 2,
    repository: "https://github.com/example-org/platform",
    seconds: 90,
  },
  oldProxy: false,
  others: 3,
  plan: { at: "2026-12-31T09:00:00Z", id: "a".repeat(32), version: "0.2.16" },
  running: { since: "2026-12-31T09:00:00Z", step: "copying", version: "0.2.16" },
  state: "ready",
  version: "0.2.16",
};

function config(answer: () => Response) {
  const sent: { readonly method: string; readonly path: string; readonly body: unknown }[] = [];
  const send = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      method: init?.method ?? "GET",
      path: new URL(String(input)).pathname,
    });
    return answer();
  });
  return { config: { apiBaseUrl, fetch: send } as EkklesiaHostConfig, sent };
}

describe("what there is", () => {
  it("is read as the server says it, words this page doesn't know included", async () => {
    const { config: host, sent } = config(() => Response.json(READY));
    expect(await readPlatformUpdate(host)).toEqual(READY);
    expect(sent).toEqual([{ body: undefined, method: "GET", path: "/api/v1/platform-update" }]);
    const newer = {
      ...READY,
      blockedBy: [{ modules: [], reason: "MOON_PHASE" }],
      last: { ...READY.last, reason: "MOON_PHASE" },
      running: { ...READY.running, step: "polishing" },
    };
    expect(parsePlatformUpdate(newer)).toEqual(newer);
  });

  it("is nothing at all when any of it isn't what the server says", () => {
    for (const wrong of [
      null,
      [],
      { ...READY, extra: 1 },
      { ...READY, others: -1 },
      { ...READY, others: "3" },
      { ...READY, state: "exploded" },
      { ...READY, version: null },
      { ...READY, offer: null },
      { ...READY, offer: { ...READY.offer, repository: "javascript:alert(1)" } },
      { ...READY, offer: { ...READY.offer, repository: "http://example.org" } },
      { ...READY, offer: { ...READY.offer, seconds: 1.5 } },
      { ...READY, plan: { ...READY.plan, at: "tonight" } },
      { ...READY, history: [{ ...READY.history[0], result: "lost" }] },
      { ...READY, blockedBy: [{ modules: ["calendar"], reason: "MODULE" }] },
    ]) {
      expect(() => parsePlatformUpdate(wrong), JSON.stringify(wrong)).toThrow(
        HostInstallationError,
      );
    }
  });
});

describe("asking", () => {
  it("names the offer that was shown, and a moment or now", async () => {
    const { config: host, sent } = config(() => Response.json({ id: "r1" }, { status: 202 }));
    const digest = READY.offer.digest;
    expect(await askToUpdatePlatform(host, digest, { at: null, notice: true })).toBe("r1");
    await askToUpdatePlatform(host, digest, { at: null, notice: false });
    await askToUpdatePlatform(host, digest, { at: new Date("2026-12-31T09:00:00Z") });
    await askToCancelUpdate(host, READY.plan.id);
    await askToLookForUpdate(host);
    expect(sent.map(({ body, path }) => [path, body])).toEqual([
      ["/api/v1/platform-update/plan", { at: null, digest, notice: true }],
      ["/api/v1/platform-update/plan", { at: null, digest, notice: false }],
      ["/api/v1/platform-update/plan", { at: "2026-12-31T09:00:00Z", digest, notice: false }],
      ["/api/v1/platform-update/cancel", { id: READY.plan.id }],
      ["/api/v1/platform-update/look", {}],
    ]);
    expect(sent.every(({ method }) => method === "POST")).toBe(true);
  });

  it("says where a request stands", async () => {
    const told = {
      at: "2026-12-30T21:00:00Z",
      id: "r1",
      reason: "TIME",
      state: "failed",
      verb: "platform-at",
    };
    const { config: host, sent } = config(() => Response.json(told));
    expect(await readPlatformUpdateRequest(host, "r1")).toEqual({
      reason: "TIME",
      state: "failed",
    });
    expect(sent[0]?.path).toBe("/api/v1/platform-update/requests/r1");
  });
});

describe("what every open Dashboard is told", () => {
  it("is when it goes away, for how long, and which Dashboard the server has", async () => {
    const notice = { away: { at: "2026-12-31T09:00:00Z", seconds: 90 }, dashboard: "abc" };
    const { config: host, sent } = config(() => Response.json(notice));
    expect(await readServerNotice(host)).toEqual(notice);
    expect(sent[0]?.path).toBe("/api/v1/server-notice");
    expect(parseServerNotice({ away: null, dashboard: "abc" }).away).toBeNull();
    expect(
      parseServerNotice({ away: { ...notice.away, seconds: null }, dashboard: "a" }).away,
    ).toEqual({
      ...notice.away,
      seconds: null,
    });
    for (const wrong of [
      { away: null },
      { away: null, dashboard: "" },
      { away: { at: "soon", seconds: 1 }, dashboard: "a" },
      { away: { ...notice.away, version: "0.2.16" }, dashboard: "a" },
    ]) {
      expect(() => parseServerNotice(wrong)).toThrow(HostInstallationError);
    }
  });
});
