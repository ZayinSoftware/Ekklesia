import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
} from "@ekklesia/contracts";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "@ekklesia/core/audit";
import {
  type InstallationReportReading,
  parseInstallationReport,
} from "@ekklesia/core/diagnostics";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  createPlatformUpdateRequests,
  createPlatformUpdateResults,
  type PlatformUpdate,
  type PlatformUpdateRequests,
} from "@ekklesia/core/platform-update";
import {
  askToCancelUpdate,
  askToLookForUpdate,
  askToUpdatePlatform,
  readPlatformUpdate,
  readPlatformUpdateRequest,
} from "@ekklesia/shell";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPeopleAtWork, type PeopleAtWork } from "../src/people-at-work.js";
import {
  createPlatformUpdateRoutes,
  PLATFORM_UPDATE_PATH,
  type PlatformUpdateOptions,
  type PlatformUpdateResponse,
} from "../src/platform-update-routes.js";

/**
 * Updating the platform over HTTP (ADR 0152 §2), over the real files the API and this server's installer
 * share: that only an owner may read or ask, that a request is one file and one audit record, and what is told.
 */

const ORIGIN = "https://dashboard.example.test";
const SECRET = "postgres://runtime:s3cret@db.internal/ekklesia";
const FIXTURES = new URL("../../../core/tests/fixtures/platform-update/", import.meta.url);
const NOW = Date.parse("2026-12-30T21:00:00Z");
const TONIGHT = "2026-12-31T09:00:00Z";
const PLAN = "a".repeat(32);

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

let directory: string;
let records: SecurityAuditRecordInput[];
let people: PeopleAtWork;
const follow = vi.fn();
const asking = vi.fn(async (_plan: string, ask: () => Promise<void>) => ask());

const lines = async (name: string) =>
  (await readFile(new URL(name, FIXTURES), "utf8")).trim().split("\n");
/** One of the states that the installer's own tests wrote. */
const told = async (state: string): Promise<PlatformUpdate> => {
  const line = (await lines("states.jsonl")).find(
    (each) =>
      each.includes(`"state":"${state}"`) &&
      each.includes('"plan":null,"running":null,"last":null'),
  );
  return JSON.parse(line ?? "") as PlatformUpdate;
};
/** Whole at once, as the installer writes it: it is read while it is being told. */
const tell = async (name: string, content: unknown) => {
  await writeFile(path.join(directory, "next"), JSON.stringify(content));
  await rename(path.join(directory, "next"), path.join(directory, "told", name));
};
const asked = () => readdir(path.join(directory, "asked"));
const planned = { at: TONIGHT, digest: "d".repeat(64), id: PLAN, version: "0.2.16" };

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ekklesia-platform-update-routes-"));
  await mkdir(path.join(directory, "asked"));
  await mkdir(path.join(directory, "told"));
  await writeFile(path.join(directory, "told", "ready"), "ready\n");
  await tell("update.json", await told("ready"));
  records = [];
  people = createPeopleAtWork();
  follow.mockClear();
  asking.mockClear();
});
afterEach(() => rm(directory, { force: true, recursive: true }));

function harness(
  change: {
    readonly record?: (record: SecurityAuditRecordInput) => Promise<unknown>;
    readonly report?: () => Promise<InstallationReportReading>;
    readonly requests?: PlatformUpdateRequests;
    readonly results?: PlatformUpdateOptions["results"];
  } = {},
) {
  const app = new Hono();
  app.route(
    "/",
    createPlatformUpdateRoutes({
      moduleNames: new Map([["signage", "Signage"]]),
      now: () => new Date(NOW),
      people,
      platformOwners: { isActivePlatformOwner: async (userId: string) => userId === "u_owner" },
      platformUpdate: {
        readInstallationReport: change.report ?? (async () => ({ kind: "not-configured" })),
        record:
          change.record ??
          (async (record) => {
            // Each must be a record the audit accepts.
            buildSecurityAuditEnvelope(record);
            records.push(record);
          }),
        requests: change.requests ?? createPlatformUpdateRequests(directory),
        results: change.results ?? { asking, follow },
      },
      runtime,
      trustedOrigins: new Set([ORIGIN]),
    }),
  );
  const send = async (
    method: "GET" | "POST",
    route: string,
    who: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await app.request(`${PLATFORM_UPDATE_PATH}${route}`, {
      headers: {
        cookie: `session=${who}`,
        origin: ORIGIN,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      method,
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { body: JSON.parse(text), headers: response.headers, status: response.status, text };
  };
  return {
    /** The Dashboard's own requests, as a signed-in owner's browser sends them. */
    dashboard: {
      apiBaseUrl: ORIGIN,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set("cookie", "session=owner");
        headers.set("origin", ORIGIN);
        return app.request(String(input), { ...init, headers });
      }) as typeof fetch,
    },
    get: (route = "", who = "owner") => send("GET", route, who),
    post: (route: string, body?: unknown, who = "owner", headers = {}) =>
      send("POST", route, who, body, headers),
  };
}

describe("the Dashboard's own requests (`@ekklesia/shell`)", () => {
  it("read everything that a server can tell", async () => {
    const { dashboard, get } = harness({
      report: async () =>
        parseInstallationReport({
          format: "ekklesia-installation-report",
          updates: JSON.parse((await lines("updates.jsonl")).at(-1) ?? ""),
          version: 1,
        }),
    });
    for (const line of new Set(await lines("states.jsonl"))) {
      await tell("update.json", JSON.parse(line));
      expect(await readPlatformUpdate(dashboard)).toEqual((await get()).body);
    }
  });

  it("ask for each thing there is, and read where it stands", async () => {
    const { dashboard } = harness();
    const offer = await digest();
    for (const [ask, file] of [
      [
        () => askToUpdatePlatform(dashboard, offer, { at: null, notice: true }),
        `platform-now.${offer}.notice`,
      ],
      [
        () => askToUpdatePlatform(dashboard, offer, { at: new Date(TONIGHT) }),
        `platform-at.${offer}.20261231T090000Z`,
      ],
      [() => askToLookForUpdate(dashboard), "platform-look"],
    ] as const) {
      const id = await ask();
      expect(await asked()).toEqual([`${id}.${file}`]);
      expect(await readPlatformUpdateRequest(dashboard, id)).toEqual({
        reason: null,
        state: "waiting",
      });
      await rm(path.join(directory, "asked", `${id}.${file}`));
    }
    await tell("update.json", { ...(await told("ready")), plan: planned });
    const id = await askToCancelUpdate(dashboard, PLAN);
    expect(await asked()).toEqual([`${id}.platform-cancel.${PLAN}`]);
  });
});

const digest = async () => (await told("ready")).offer?.digest ?? "";
const now = async (notice = true) => ({ at: null, digest: await digest(), notice });
const tonight = async (at = TONIGHT) => ({ at, digest: await digest(), notice: false });

describe("what there is", () => {
  it("is what this server tells, and the last updates, the newest first", async () => {
    const updates = JSON.parse(
      (await lines("updates.jsonl")).find((each) => each.includes("BUSY")) ?? "",
    );
    const report = async () =>
      parseInstallationReport({ format: "ekklesia-installation-report", updates, version: 1 });
    for (const who of ["u_owner", "u_member", "u_other"]) {
      people.seen(who);
    }
    const response = await harness({ report }).get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.body).toEqual({
      available: true,
      blockedBy: [],
      completeAt: "2026-12-30T09:00:00Z",
      history: updates.history.toReversed(),
      installed: "0.2.15",
      last: null,
      lookedAt: "2026-12-30T09:00:00Z",
      offer: {
        digest: await digest(),
        migrations: expect.any(Number),
        repository: "https://github.com/example-org/platform",
        seconds: 90,
      },
      oldProxy: updates.oldProxy,
      others: 2,
      plan: null,
      running: null,
      state: "ready",
      version: "0.2.16",
    } satisfies PlatformUpdateResponse);
    // How the server did it stays with the server.
    expect(response.text).not.toMatch(/sha256:|postgres|manifest|revision/u);
  });

  it("names the modules that are in the way", async () => {
    const blocked = {
      ...(await told("blocked")),
      blockedBy: [{ modules: ["signage", "calendar"], reason: "MODULE" }],
    };
    await tell("update.json", blocked);
    expect((await harness().get()).body).toMatchObject({
      blockedBy: [
        {
          modules: [
            { id: "signage", name: "Signage" },
            { id: "calendar", name: "calendar" },
          ],
          reason: "MODULE",
        },
      ],
      state: "blocked",
    });
  });

  it("is what is planned, under way and over", async () => {
    const running = { since: TONIGHT, step: "copying", version: "0.2.16" };
    const last = { at: TONIGHT, id: PLAN, reason: "OFF", result: "missed", version: "0.2.16" };
    await tell("update.json", { ...(await told("ready")), last, plan: planned, running });
    expect((await harness().get()).body).toMatchObject({
      last: { at: TONIGHT, reason: "OFF", result: "missed", version: "0.2.16" },
      plan: { at: TONIGHT, id: PLAN, version: "0.2.16" },
      running,
    });
  });

  it("is only the history where no server listens", async () => {
    await rm(path.join(directory, "told", "ready"));
    expect((await harness().get()).body).toEqual({
      available: false,
      blockedBy: [],
      completeAt: null,
      history: [],
      installed: null,
      last: null,
      lookedAt: null,
      offer: null,
      oldProxy: false,
      others: 0,
      plan: null,
      running: null,
      state: "current",
      version: null,
    });
  });

  it("answers a code alone when it can't be read, and has no history when only that can't be", async () => {
    const report = () => Promise.reject(new Error(`away: ${SECRET}`));
    expect((await harness({ report }).get()).body).toMatchObject({ history: [], state: "ready" });
    await rename(path.join(directory, "told"), path.join(directory, "gone"));
    const { get } = harness();
    for (const route of ["", `/requests/${PLAN}`]) {
      const response = await get(route);
      expect([response.status, response.body]).toEqual([
        503,
        { code: "PLATFORM_UPDATE_READ_FAILED" },
      ]);
    }
  });
});

describe("who may ask", () => {
  it("is an owner alone, reading included, and only from the Dashboard itself", async () => {
    const { get, post } = harness();
    for (const who of ["member", "nobody"]) {
      for (const response of [
        await get("", who),
        await get(`/requests/${PLAN}`, who),
        await post("/look", undefined, who),
        await post("/plan", await now(), who),
        await post("/cancel", { id: PLAN }, who),
      ]) {
        expect([response.status, response.body]).toEqual([403, { code: "AUTHORIZATION_DENIED" }]);
      }
    }
    const elsewhere = { origin: "https://elsewhere.example.test" };
    expect((await post("/plan", await now(), "owner", elsewhere)).status).toBe(403);
    expect(
      (await post("/plan", await now(), "owner", { "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);
    expect(await asked()).toEqual([]);
    expect(records).toEqual([]);
  });
});

describe("asking", () => {
  it("looks for a newer version", async () => {
    const { get, post } = harness();
    const { body, status } = await post("/look");
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.platform-look`]);
    expect(records).toEqual([
      expect.objectContaining({
        action: "platform.update.look",
        actor: { id: "u_owner", kind: "account" },
      }),
    ]);
    expect((await get(`/requests/${body.id}`)).body).toMatchObject({
      id: body.id,
      state: "waiting",
      verb: "platform-look",
    });
    await tell(body.id, {
      at: TONIGHT,
      format: 1,
      reason: "TOO_SOON",
      state: "failed",
      verb: "platform-look",
    });
    expect((await get(`/requests/${body.id}`)).body).toEqual({
      at: TONIGHT,
      id: body.id,
      reason: "TOO_SOON",
      state: "failed",
      verb: "platform-look",
    });
    expect((await get(`/requests/${"b".repeat(32)}`)).status).toBe(404);
  });

  it.each([
    [true, "notice"],
    [false, "at-once"],
  ])("updates now, with notice: %s", async (notice, word) => {
    // The owner's own Dashboard is no reason to wait.
    people.seen("u_owner");
    const { body, status } = await harness().post("/plan", await now(notice));
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.platform-now.${await digest()}.${word}`]);
    expect(records).toEqual([
      expect.objectContaining({
        action: "platform.update.request",
        metadata: {
          change: "now",
          offerSha256: await digest(),
          planId: body.id,
          version: "0.2.16",
        },
      }),
    ]);
    // It was recorded and asked in one, under its id. How it ends is heard of by whichever API there is then.
    expect(asking).toHaveBeenCalledExactlyOnceWith(body.id, expect.any(Function));
  });

  it("gives whoever came meanwhile their two minutes, though the owner was told that nobody is there", async () => {
    people.seen("u_member");
    const { body } = await harness().post("/plan", await now(false));
    expect(await asked()).toEqual([`${body.id}.platform-now.${await digest()}.notice`]);
  });

  it("updates at exactly the moment that was chosen", async () => {
    const { body, status } = await harness().post("/plan", await tonight());
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.platform-at.${await digest()}.20261231T090000Z`]);
    expect(records[0]).toMatchObject({
      metadata: { at: "2026-12-31T09:00:00.000Z", change: "at", planId: body.id },
    });
  });

  it("cancels the plan there is", async () => {
    await tell("update.json", { ...(await told("ready")), plan: planned });
    const { post } = harness();
    expect((await post("/cancel", { id: "f".repeat(32) })).body).toEqual({ code: "NOT_PLANNED" });
    const { body, status } = await post("/cancel", { id: PLAN });
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.platform-cancel.${PLAN}`]);
    expect(records).toEqual([
      expect.objectContaining({
        metadata: { change: "cancel", planId: PLAN, version: "0.2.16" },
      }),
    ]);
  });

  it.each<[string, () => Promise<unknown>, Partial<PlatformUpdate>, string]>([
    [
      "another offer",
      async () => ({ ...(await now()), digest: "0".repeat(64) }),
      {},
      "OFFER_CHANGED",
    ],
    ["a moment that has passed", () => tonight("2026-12-30T20:59:59Z"), {}, "TIME"],
    ["a moment too far ahead", () => tonight("2027-01-01T21:00:01Z"), {}, "TIME"],
    ["a second plan", now, { plan: planned }, "UPDATE_PLANNED"],
    [
      "one beside another that is made",
      now,
      { running: { since: TONIGHT, step: "trying", version: "0.2.16" } },
      "UPDATE_RUNNING",
    ],
  ])("refuses %s, and writes nothing", async (_, body, state, code) => {
    await tell("update.json", { ...(await told("ready")), ...state });
    const response = await harness().post("/plan", await body());
    expect([response.status, response.body]).toEqual([409, { code }]);
    expect(await asked()).toEqual([]);
    expect(records).toEqual([]);
  });

  it("refuses what isn't ready, a look while an update is planned, and anything where no server listens", async () => {
    const { post } = harness();
    await tell("update.json", await told("preparing"));
    expect((await post("/plan", await now())).body).toEqual({ code: "OFFER_CHANGED" });
    await tell("update.json", { ...(await told("ready")), plan: planned });
    expect((await post("/look")).body).toEqual({ code: "UPDATE_PLANNED" });
    await rm(path.join(directory, "told", "ready"));
    for (const [route, body] of [
      ["/look", undefined],
      ["/plan", await now()],
      ["/cancel", { id: PLAN }],
    ] as const) {
      expect((await post(route, body)).body).toEqual({ code: "PLATFORM_UPDATE_UNAVAILABLE" });
    }
    expect(await asked()).toEqual([]);
  });

  it("takes only a body of exactly these shapes", async () => {
    const { post } = harness();
    const good = await now();
    for (const body of [
      undefined,
      "not json",
      "[]",
      { digest: good.digest },
      { ...good, version: "0.2.17" },
      { ...good, digest: "../../etc" },
      { ...good, notice: "yes" },
      { ...good, at: "tonight" },
      { ...good, at: "2026-12-31T09:00:00.500Z", notice: false },
      { ...good, at: "2026-99-31T09:00:00Z", notice: false },
      // A plan for later has no notice: whoever is there then sees it coming.
      { ...good, at: TONIGHT, notice: true },
    ]) {
      const response = await post("/plan", body);
      expect([response.status, response.body], JSON.stringify(body)).toEqual([
        400,
        { code: "INVALID_REQUEST" },
      ]);
    }
    for (const body of [undefined, {}, { id: "x" }, { id: PLAN, now: true }]) {
      expect((await post("/cancel", body)).status).toBe(400);
    }
    expect(await asked()).toEqual([]);
  });

  it("asks nothing that can't be written down, and says no cause", async () => {
    const record = vi.fn().mockRejectedValue(new Error(`away: ${SECRET}`));
    const response = await harness({ record }).post("/plan", await now());
    expect([response.status, response.body]).toEqual([
      503,
      { code: "PLATFORM_UPDATE_REQUEST_FAILED" },
    ]);
    expect(await asked()).toEqual([]);
    expect(follow).not.toHaveBeenCalled();
  });

  describe("a request that was written down, when the server isn't asked in the end", () => {
    const real = () => createPlatformUpdateRequests(directory);
    const ends = () => records.filter(({ action }) => action === "platform.update.result");
    /** An API's own, over the audit that each one has. */
    const following = () =>
      createPlatformUpdateResults({
        again: 5,
        open: async () => {
          const ended = new Set(ends().map(({ metadata }) => metadata?.planId));
          return records
            .filter(({ action }) => action === "platform.update.request")
            .map(({ metadata }) => String(metadata?.planId))
            .filter((id) => !ended.has(id));
        },
        record: async (record) => {
          buildSecurityAuditEnvelope(record);
          if (!records.some(({ idempotencyKey: key }) => key && key === record.idempotencyKey)) {
            records.push(record);
          }
        },
        requests: real(),
      });
    const given = (id: unknown, outcome: string, reasonCode: string) =>
      expect.objectContaining({ metadata: { planId: id }, outcome, reasonCode });

    it("is said to have failed, and ends as never asked", async () => {
      const results = following();
      const failing = { ...real(), ask: () => Promise.reject(new Error(`full: ${SECRET}`)) };
      const { post } = harness({ requests: failing, results });
      const { body, status } = await post("/plan", await now());
      expect([status, body]).toEqual([503, { code: "PLATFORM_UPDATE_REQUEST_FAILED" }]);
      const asked = records[0]?.metadata?.planId;
      await vi.waitFor(() => expect(ends()).toEqual([given(asked, "refused", "not-asked")]));
      // The next one goes its way, and that one stays over.
      const next = await harness({ results }).post("/plan", await tonight());
      expect(next.status).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(ends()).toHaveLength(1);
      await results.stop();
    });

    it("ends as unknown by the next API, when this one ended in between", async () => {
      const killed = following();
      let recorded: () => void = () => undefined;
      const reached = new Promise<void>((resolve) => {
        recorded = resolve;
      });
      const between = {
        ...real(),
        ask: () => {
          recorded();
          return new Promise<never>(() => undefined);
        },
      };
      void harness({ requests: between, results: killed }).post("/plan", await tonight());
      await reached;
      await killed.stop();
      expect(records.map(({ action }) => action)).toEqual(["platform.update.request"]);
      expect(await asked()).toEqual([]);
      for (let start = 0; start < 2; start += 1) {
        const results = following();
        results.follow();
        await vi.waitFor(() =>
          expect(ends()).toEqual([given(records[0]?.metadata?.planId, "failed", "unknown")]),
        );
        await results.stop();
      }
      expect(await asked()).toEqual([]);
    });
  });

  it("does one thing at a time, whoever asks at the same moment", async () => {
    let writing = 0;
    let most = 0;
    const record = async () => {
      writing += 1;
      most = Math.max(most, writing);
      await new Promise((resolve) => setTimeout(resolve, 10));
      writing -= 1;
    };
    const { post } = harness({ record });
    const plan = await now();
    const answers = await Promise.all([post("/plan", plan), post("/look"), post("/plan", plan)]);
    // The server itself takes the first plan and refuses the second.
    expect(answers.map(({ status }) => status)).toEqual([202, 202, 202]);
    expect(most).toBe(1);
  });
});
