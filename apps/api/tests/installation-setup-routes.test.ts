import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
} from "@ekklesia/contracts";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "@ekklesia/core/audit";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import type { SetupOpener, SetupRequestState } from "@ekklesia/core/setup";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  createInstallationSetupRoutes,
  INSTALLATION_SETUP_PATH,
} from "../src/installation-setup-routes.js";

/**
 * Opening the guided setup from the Dashboard (ADR 0135 §8): a platform owner's alone, with the
 * password again, recorded before the server is asked, and told to nobody but the owner who asked.
 */

const PASSWORD = "seven quiet lanterns";
const origin = "https://church.example.test";
const ids = ["0".repeat(32), "1".repeat(32), "2".repeat(32)];
const OWNERS = ["u_owner", "u_other"];

const runtime: EkklesiaIdentityRuntime = {
  handleAuthRequest: async () => new Response(null, { status: 404 }),
  resolvePrincipal: async (headers): Promise<EkklesiaPrincipal> => {
    const who = /session=(u_[a-z]+)/u.exec(headers.get("cookie") ?? "")?.[1];
    return who === undefined ? ANONYMOUS_PRINCIPAL : createAuthenticatedPrincipal(who);
  },
};

function harness(server: { readonly listens?: boolean; readonly recordFails?: boolean } = {}) {
  /** Everything that happened, in order. */
  const happened: string[] = [];
  const told = new Map<string, SetupRequestState>();
  const clock = { now: Date.parse("2026-12-26T04:00:00Z") };
  let asked = 0;
  const opener: SetupOpener = {
    ask: async () => {
      happened.push("asked");
      return ids[asked++] ?? "";
    },
    listens: async () => server.listens ?? true,
    told: async (id) => told.get(id) ?? { state: "waiting" },
  };
  const app = new Hono();
  app.route(
    "/",
    createInstallationSetupRoutes({
      platformOwners: { isActivePlatformOwner: async (userId) => OWNERS.includes(userId) },
      runtime,
      setup: {
        isPasswordOf: async (accountId, password) =>
          OWNERS.includes(accountId) && password === PASSWORD,
        now: () => clock.now,
        opener,
        record: async (record: SecurityAuditRecordInput) => {
          if (server.recordFails) throw new Error("postgres://runtime:s3cret@db.internal");
          // The writer's own validation: an action it doesn't know, or a field, would throw here.
          const { outcome } = buildSecurityAuditEnvelope(record);
          happened.push(["recorded", record.actor.id, outcome, record.reasonCode].join(" ").trim());
        },
      },
      trustedOrigins: new Set([origin]),
    }),
  );
  const call = async (
    method: "GET" | "POST",
    path: string,
    who: string,
    body?: unknown,
    headers: Readonly<Record<string, string>> = {},
  ) => {
    const response = await app.request(path, {
      headers: {
        cookie: `session=${who}`,
        ...(method === "GET" ? {} : { "content-type": "application/json", origin }),
        ...headers,
      },
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    return { body: (await response.json()) as unknown, status: response.status };
  };
  return {
    ask: (who = "u_owner", body: unknown = { password: PASSWORD }, headers = {}) =>
      call("POST", INSTALLATION_SETUP_PATH, who, body, headers),
    clock,
    happened,
    look: (id: string, who = "u_owner") => call("GET", `${INSTALLATION_SETUP_PATH}/${id}`, who),
    told,
  };
}

describe("opening the guided setup from the Dashboard", () => {
  it("asks the server once it is recorded, and tells the owner who asked", async () => {
    const { ask, happened, look, told } = harness();
    const id = ids[0] ?? "";
    expect(await ask()).toEqual({ body: { id }, status: 202 });
    expect(happened).toEqual(["recorded u_owner succeeded", "asked"]);
    expect(await look(id)).toEqual({ body: { state: "waiting" }, status: 200 });

    told.set(id, {
      setup: { address: "https://setup.example.test/page/#192.168.1.5", code: "ABCDEFGH" },
      state: "opened",
    });
    expect(await look(id)).toEqual({
      body: {
        code: "ABCDEFGH",
        link: "https://setup.example.test/page/#192.168.1.5/ABCDEFGH",
        state: "opened",
      },
      status: 200,
    });
    // Nobody else: not another owner, and not whoever has the id.
    expect(await look(id, "u_other")).toEqual({ body: { code: "NOT_FOUND" }, status: 404 });
    expect((await look(id, "u_member")).status).toBe(403);
    // A newer one ends it.
    expect((await ask("u_other")).status).toBe(202);
    expect((await look(id)).status).toBe(404);
  });

  it("says so when the server couldn't", async () => {
    const { ask, look, told } = harness();
    await ask();
    told.set(ids[0] ?? "", { state: "failed" });
    expect((await look(ids[0] ?? "")).body).toEqual({ state: "failed" });
  });

  it("is a platform owner's alone, from the Dashboard itself", async () => {
    const { ask, happened } = harness();
    for (const who of ["", "u_member"]) {
      expect(await ask(who)).toEqual({ body: { code: "AUTHORIZATION_DENIED" }, status: 403 });
    }
    expect((await ask("u_owner", undefined, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await ask("u_owner", undefined, { origin: "https://else.example.test" })).status).toBe(
      403,
    );
    expect(happened).toEqual([]);
  });

  it("takes the password and nothing beside it", async () => {
    const { ask, happened } = harness();
    for (const body of [
      {},
      [],
      { password: "" },
      { password: 7 },
      { password: "x".repeat(1025) },
      { password: PASSWORD, server: "192.168.1.5" },
    ]) {
      expect(await ask("u_owner", body)).toEqual({
        body: { code: "INVALID_REQUEST" },
        status: 400,
      });
    }
    expect(happened).toEqual([]);
  });

  it("makes whoever guesses wait, and records it", async () => {
    const { ask, clock, happened } = harness();
    const wrong = { body: { code: "PASSWORD_WRONG" }, status: 403 };
    // Several at once are several.
    expect(
      await Promise.all(Array.from({ length: 5 }, () => ask("u_owner", { password: "a guess" }))),
    ).toEqual(Array.from({ length: 5 }, () => wrong));
    expect(await ask()).toEqual({ body: { code: "TOO_MANY_TRIES" }, status: 429 });
    expect(happened).toEqual([
      ...Array.from({ length: 5 }, () => "recorded u_owner failed password"),
      "recorded u_owner failed too-many-tries",
    ]);
    // Another owner doesn't wait for that.
    expect((await ask("u_other")).status).toBe(202);
    clock.now += 15 * 60_000 + 1;
    expect((await ask()).status).toBe(202);
    // The right one forgets the wrong ones before it.
    for (let round = 0; round < 6; round += 1) {
      expect(await ask("u_owner", { password: "a guess" })).toEqual(wrong);
      expect((await ask()).status).toBe(202);
    }
  });

  it("asks nothing that can't be recorded, and says nothing about why", async () => {
    const { ask, happened } = harness({ recordFails: true });
    expect(await ask()).toEqual({ body: { code: "SETUP_REQUEST_FAILED" }, status: 503 });
    expect(happened).toEqual([]);
  });

  it("is refused where no server listens", async () => {
    const { ask, happened } = harness({ listens: false });
    expect(await ask()).toEqual({ body: { code: "SETUP_UNAVAILABLE" }, status: 409 });
    expect(happened).toEqual([]);
  });
});
