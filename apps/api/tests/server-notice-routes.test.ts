import { readFile } from "node:fs/promises";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
} from "@ekklesia/contracts";
import { createAuthorizationEvaluator } from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { composePlatformPermissionRegistry } from "@ekklesia/core/modules";
import type { PlatformUpdate, RunningPlatformUpdate } from "@ekklesia/core/platform-update";
import { describe, expect, it } from "vitest";
import { createDashboardHostAssets } from "../src/dashboard-host-assets.js";
import { createPeopleAtWork } from "../src/people-at-work.js";
import {
  createServerNoticeRoutes,
  SERVER_NOTICE_PATH,
  type ServerNoticeResponse,
} from "../src/server-notice-routes.js";
import { predicateAuthorizationFacts } from "./support/authorization-facts.js";
import { testDashboardHostAssets } from "./support/dashboard-host-assets.js";

/**
 * What everyone who has the Dashboard open is told about the server, and that whoever asks counts as at work
 * (ADR 0152 §10), over the states that the installer's own tests wrote.
 */

const STATES = new URL(
  "../../../core/tests/fixtures/platform-update/states.jsonl",
  import.meta.url,
);
const NOW = Date.parse("2026-12-31T08:50:00Z");
const TONIGHT = "2026-12-31T09:00:00Z";

const principals: Readonly<Record<string, EkklesiaPrincipal>> = {
  member: createAuthenticatedPrincipal("u_member"),
  owner: createAuthenticatedPrincipal("u_owner"),
};
const runtime: EkklesiaIdentityRuntime = {
  handleAuthRequest: async () => new Response(null, { status: 404 }),
  resolvePrincipal: async (headers) =>
    principals[/session=([a-z]+)/u.exec(headers.get("cookie") ?? "")?.[1] ?? ""] ??
    ANONYMOUS_PRINCIPAL,
};
const registry = composePlatformPermissionRegistry([]);
const evaluator = createAuthorizationEvaluator({
  facts: predicateAuthorizationFacts({
    declarations: registry.declarations,
    hasGrant: () => false,
    isPlatformOwner: async (userId) => userId === "u_owner",
  }),
});

const ready = JSON.parse(
  (await readFile(STATES, "utf8"))
    .split("\n")
    .find(
      (each) => each.includes('"state":"ready"') && each.includes('"plan":null,"running":null'),
    ) ?? "",
) as PlatformUpdate;
const planned = (at: string): PlatformUpdate => ({
  ...ready,
  plan: { at, digest: "d".repeat(64), id: "a".repeat(32), version: "0.2.16" },
});
const running = (step: RunningPlatformUpdate["step"]): PlatformUpdate => ({
  ...ready,
  running: { since: TONIGHT, step, version: "0.2.16" },
});

function harness(
  state?: () => Promise<PlatformUpdate | undefined>,
  assets = testDashboardHostAssets(),
  people = createPeopleAtWork(() => NOW),
) {
  const app = createServerNoticeRoutes({
    assets,
    evaluator,
    now: () => new Date(NOW),
    people,
    registry,
    ...(state === undefined ? {} : { requests: { state } }),
    runtime,
  });
  const get = async (who = "member") => {
    const response = await app.request(SERVER_NOTICE_PATH, {
      headers: { cookie: `session=${who}` },
    });
    const text = await response.text();
    return { body: JSON.parse(text) as ServerNoticeResponse, response, text };
  };
  return { get, people };
}

describe("what everyone signed in is told", () => {
  it("is when the Dashboard goes away and for how long, from fifteen minutes before", async () => {
    const at = async (state: PlatformUpdate | undefined) =>
      (await harness(async () => state).get()).body.away;
    expect(await at(planned(TONIGHT))).toEqual({ inSeconds: 600, seconds: 90 });
    expect(await at(planned("2026-12-31T09:05:00Z"))).not.toBeNull();
    expect(await at(planned("2026-12-31T09:05:01Z"))).toBeNull();
    // Its moment has come, and the server is about to begin.
    expect(await at(planned("2026-12-31T08:49:58Z"))).toEqual({ inSeconds: 0, seconds: 90 });
    // The offer is made anew just then: how long isn't known.
    expect(await at({ ...planned(TONIGHT), offer: null })).toEqual({
      inSeconds: 600,
      seconds: null,
    });
    expect(await at(ready)).toBeNull();
    expect(await at(undefined)).toBeNull();
    expect((await harness().get()).body.away).toBeNull();
  });

  it("is that it goes away while the update has only begun, and nothing once an API answers after it", async () => {
    for (const [step, away] of [
      ["backing-up", { inSeconds: 0, seconds: 90 }],
      ["trying", null],
      ["finishing", null],
      ["undoing", null],
      ["stuck", null],
    ] as const) {
      expect((await harness(async () => running(step)).get()).body.away, step).toEqual(away);
    }
  });

  it("changes with each of the Dashboard's own files, and with nothing else", async () => {
    const build = async (html = "<p>page</p>", script = "script", early = "early") => {
      const { robotoLatin: font } = testDashboardHostAssets();
      const bytes = Buffer.from(font.base64, "base64");
      const assets = createDashboardHostAssets(html, script, early, {
        robotoLatin: bytes,
        robotoLatinExt: bytes,
      });
      return (await harness(undefined, assets).get()).body.dashboard;
    };
    const same = await build();
    expect(await build()).toBe(same);
    expect(
      new Set([
        same,
        await build("b"),
        await build(undefined, "b"),
        await build(undefined, undefined, "b"),
      ]).size,
    ).toBe(4);
    expect(same).toMatch(/^[\w-]{43}\.[\w-]{43}\.[\w-]{43}$/u);
  });

  it("never says which version, who planned it, or anything else that is an owner's to know", async () => {
    const { response, text } = await harness(async () => planned(TONIGHT)).get();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toBe("Origin, Cookie");
    expect(Object.keys(JSON.parse(text))).toEqual(["away", "dashboard"]);
    expect(text).not.toMatch(/0\.2\.|aaaa|dddd|sha256|github/u);
  });

  it("is told to nobody who isn't signed in, and a failure says nothing of its cause", async () => {
    const { get, people } = harness(() => Promise.reject(new Error("/etc/ekklesia unreadable")));
    expect((await get("nobody")).response.status).toBe(403);
    expect(people.others("u_owner")).toBe(0);
    const failed = await get();
    expect(failed.response.status).toBe(503);
    expect(failed.body).toEqual({ code: "SERVER_NOTICE_READ_FAILED" });
    // They have it open all the same.
    expect(people.others("u_owner")).toBe(1);
  });
});

describe("who is at work", () => {
  it("is everyone who asked in the last two and a half minutes, each once, but not oneself", async () => {
    let now = NOW;
    const people = createPeopleAtWork(() => now);
    const { get } = harness(undefined, undefined, people);
    await get("member");
    await get("member");
    expect(people.others("u_owner")).toBe(1);
    expect(people.others("u_member")).toBe(0);
    now += 149_000;
    await get("owner");
    expect(people.others("u_owner")).toBe(1);
    now += 1_000;
    expect(people.others("u_owner")).toBe(0);
    expect(people.others("u_member")).toBe(1);
    // Asked again, one is at work from then on.
    await get("member");
    now += 149_000;
    await get("owner");
    expect(people.others("u_owner")).toBe(1);
  });
});
