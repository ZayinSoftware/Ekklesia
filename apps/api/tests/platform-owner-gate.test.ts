import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  createDevicePrincipal,
  type EkklesiaPrincipal,
} from "@ekklesia/contracts";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { getAuthorizedPrincipal } from "../src/authorization-middleware.js";
import { FROM_ACCOUNT_HEADER, requirePlatformOwner } from "../src/platform-owner-gate.js";

/**
 * The one owner gate for the installation's own settings (ADR 0102 §9, §10). Every Settings route
 * that only the platform owner may use goes through it, so its answers are pinned here once.
 */

const OWNER = "u_owner";
const principals: Readonly<Record<string, EkklesiaPrincipal | "fail">> = {
  anonymous: ANONYMOUS_PRINCIPAL,
  broken: "fail",
  device: createDevicePrincipal("6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"),
  member: createAuthenticatedPrincipal("u_member"),
  owner: createAuthenticatedPrincipal(OWNER),
  unknowable: createAuthenticatedPrincipal("u_unknowable"),
};

const runtime: EkklesiaIdentityRuntime = {
  handleAuthRequest: async () => new Response(null, { status: 404 }),
  resolvePrincipal: async (headers) => {
    const who = /session=([a-z_]+)/u.exec(headers.get("cookie") ?? "")?.[1] ?? "anonymous";
    const principal = principals[who] ?? ANONYMOUS_PRINCIPAL;
    if (principal === "fail") throw new Error("session store unavailable: postgres://secret@db");
    return principal;
  },
};

function harness(onDenied?: (principal: EkklesiaPrincipal) => void) {
  const asked: string[] = [];
  const reached: EkklesiaPrincipal[] = [];
  const app = new Hono();
  app.get(
    "/owner-only",
    requirePlatformOwner(
      {
        platformOwners: {
          isActivePlatformOwner: async (userId) => {
            asked.push(userId);
            if (userId === "u_unknowable")
              throw new Error("relation does not exist: SELECT secret");
            return userId === OWNER;
          },
        },
        runtime,
      },
      onDenied === undefined ? {} : { onDenied: (_c, principal) => onDenied(principal) },
    ),
    (c) => {
      reached.push(getAuthorizedPrincipal(c));
      return c.json({ ok: true });
    },
  );
  const get = async (who: string, from?: string) => {
    const response = await app.request("/owner-only", {
      headers: {
        cookie: `session=${who}`,
        ...(from === undefined ? {} : { [FROM_ACCOUNT_HEADER]: from }),
      },
    });
    return {
      body: (await response.json()) as unknown,
      cache: response.headers.get("cache-control"),
      status: response.status,
    };
  };
  return { asked, get, reached };
}

describe("requirePlatformOwner", () => {
  it("admits the active platform owner and hands the route their principal", async () => {
    const gate = harness();
    expect(await gate.get("owner")).toEqual({ body: { ok: true }, cache: null, status: 200 });
    expect(gate.reached).toEqual([createAuthenticatedPrincipal(OWNER)]);
  });

  it.each([
    "anonymous",
    "device",
    "member",
  ])("refuses %s with 403 AUTHORIZATION_DENIED and nothing else", async (who) => {
    const gate = harness();
    expect(await gate.get(who)).toEqual({
      body: { code: "AUTHORIZATION_DENIED" },
      cache: "no-store",
      status: 403,
    });
    expect(gate.reached).toEqual([]);
  });

  it("takes a request that says whom it is from only from them", async () => {
    const denied: EkklesiaPrincipal[] = [];
    const gate = harness((principal) => denied.push(principal));
    expect((await gate.get("owner", OWNER)).status).toBe(200);
    gate.reached.length = 0;
    gate.asked.length = 0;
    // The session is another's by now: an owner's, anyone's, or nobody's.
    for (const [who, from] of [
      ["owner", "u_earlier"],
      ["owner", ""],
      ["member", OWNER],
      ["anonymous", OWNER],
    ] as const) {
      expect(await gate.get(who, from), `${who}, from ${from}`).toEqual({
        body: { code: "AUTHORIZATION_DENIED" },
        cache: "no-store",
        status: 403,
      });
    }
    expect([gate.reached, gate.asked, denied]).toEqual([[], [], []]);
    // It gives nothing: whoever isn't an owner is refused, and that is recorded.
    expect((await gate.get("member", "u_member")).status).toBe(403);
    expect(denied).toEqual([createAuthenticatedPrincipal("u_member")]);
  });

  it("asks about ownership only for a signed-in Account", async () => {
    const gate = harness();
    await gate.get("anonymous");
    await gate.get("device");
    await gate.get("member");
    expect(gate.asked).toEqual(["u_member"]);
  });

  it("answers a sanitized 503 when the principal can't be resolved or ownership can't be asked", async () => {
    const gate = harness();
    expect(await gate.get("broken")).toEqual({
      body: { code: "PRINCIPAL_RESOLUTION_FAILED" },
      cache: "no-store",
      status: 503,
    });
    expect(await gate.get("unknowable")).toEqual({
      body: { code: "AUTHORIZATION_EVALUATION_FAILED" },
      cache: "no-store",
      status: 503,
    });
    expect(gate.reached).toEqual([]);
  });

  it("reports a refused Account to onDenied, and a throwing hook never changes the refusal", async () => {
    const denied: EkklesiaPrincipal[] = [];
    const recording = harness((principal) => denied.push(principal));
    await recording.get("member");
    await recording.get("anonymous");
    expect(denied).toEqual([createAuthenticatedPrincipal("u_member")]);

    const throwing = harness(() => {
      throw new Error("audit unavailable");
    });
    expect((await throwing.get("member")).status).toBe(403);
  });
});
