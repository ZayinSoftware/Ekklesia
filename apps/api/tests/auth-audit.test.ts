import { ANONYMOUS_PRINCIPAL, createAuthenticatedPrincipal } from "@ekklesia/contracts";
import {
  type BoundaryRecord,
  buildSecurityAuditEnvelope,
  type SecurityAuditBoundaryRecorder,
} from "@ekklesia/core/audit";
import {
  type AuthorizationEvaluator,
  type AuthorizationStore,
  CORE_PERMISSION_REGISTRY,
} from "@ekklesia/core/authorization";
import {
  type EkklesiaIdentityRuntime,
  type IdentityAuditLookups,
  TRUSTED_CLIENT_ADDRESS_HEADER,
} from "@ekklesia/core/identity";
import {
  createModuleUiPublicationRegistry,
  EMPTY_MODULE_REALTIME_REGISTRY,
  type ModuleDatabase,
} from "@ekklesia/core/modules";
import { describe, expect, it, vi } from "vitest";
import { createApiApp } from "../src/app.js";
import { markTransportRequestId } from "../src/request-id.js";
import {
  allowingDelegation,
  evaluatorFrom,
  unusedInspection,
  unusedReview,
  unusedRoleStore,
} from "./support/authorization-facts.js";
import { testDashboardHostAssets } from "./support/dashboard-host-assets.js";
import { createInMemoryAccountStore } from "./support/in-memory-account-store.js";
import { createInMemoryDashboardStore } from "./support/in-memory-dashboard-store.js";
import { emptyModuleConfiguration } from "./support/in-memory-module-configuration.js";
import { emptyModuleLifecycle } from "./support/in-memory-module-lifecycle.js";
import { emptyModuleStorage } from "./support/in-memory-module-storage.js";
import { readyHealth } from "./support/ready-health.js";

/**
 * The API's side of the security audit (ADR 0080 §1, §2, and §5): request ids, and which Better Auth
 * exchanges and refused grant changes hand a boundary record to the recorder, with what. Better Auth
 * and PostgreSQL are faked here; `auth-audit.integration.ts` runs the same flows for real.
 */

const origin = "https://dashboard.example.test";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function fakeRecorder(): SecurityAuditBoundaryRecorder & { readonly taken: BoundaryRecord[] } {
  const taken: BoundaryRecord[] = [];
  return {
    flush: async () => undefined,
    record: (record) => {
      taken.push(record);
    },
    stop: async () => undefined,
    taken,
  };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json", ...headers },
    status,
  });
}

interface Harness {
  readonly app: ReturnType<typeof createApiApp>;
  readonly recorder: ReturnType<typeof fakeRecorder>;
  readonly lookups: IdentityAuditLookups & {
    readonly sessionOf: ReturnType<typeof vi.fn>;
    readonly accountIdForEmail: ReturnType<typeof vi.fn>;
  };
  readonly handleAuthRequest: ReturnType<typeof vi.fn>;
}

function harness(
  options: {
    readonly auth?: Response | (() => Response);
    readonly allowed?: boolean;
    readonly principal?: ReturnType<typeof createAuthenticatedPrincipal>;
  } = {},
): Harness {
  const recorder = fakeRecorder();
  const lookups = {
    accountIdForEmail: vi.fn().mockResolvedValue(undefined),
    sessionOf: vi.fn().mockResolvedValue(undefined),
  };
  const auth = options.auth ?? new Response("ok");
  const handleAuthRequest = vi
    .fn()
    .mockImplementation(async () => (typeof auth === "function" ? auth() : auth.clone()));
  const runtime: EkklesiaIdentityRuntime = {
    audit: lookups,
    handleAuthRequest,
    resolvePrincipal: vi.fn().mockResolvedValue(options.principal ?? ANONYMOUS_PRINCIPAL),
  };
  const evaluator: AuthorizationEvaluator = evaluatorFrom({
    authorize: vi.fn().mockResolvedValue({ allowed: options.allowed ?? false }),
  });
  const store = {
    createGrant: vi.fn(),
    changeGrantExpiry: vi.fn(),
    getGrant: vi.fn(),
    grantPlatformOwner: vi.fn(),
    hasActiveGrant: vi.fn().mockResolvedValue(false),
    isActivePlatformOwner: vi.fn().mockResolvedValue(false),
    listGrantsForUser: vi.fn().mockResolvedValue({ grants: [] }),
    revokeGrant: vi.fn().mockResolvedValue(undefined),
    revokePlatformOwner: vi.fn(),
  } as unknown as AuthorizationStore;
  const app = createApiApp({
    account: createInMemoryAccountStore(),
    audit: { recorder },
    authorization: {
      delegation: allowingDelegation(evaluator),
      inspection: unusedInspection(),
      review: unusedReview(),
      roles: unusedRoleStore(),
      evaluator,
      registry: CORE_PERMISSION_REGISTRY,
      store,
    },
    dashboard: createInMemoryDashboardStore(),
    dashboardHostAssets: testDashboardHostAssets(),
    health: readyHealth(),
    moduleConfiguration: emptyModuleConfiguration(),
    moduleLifecycle: emptyModuleLifecycle(),
    moduleRealtime: EMPTY_MODULE_REALTIME_REGISTRY,
    moduleRoutes: Object.freeze([]),
    moduleServices: Object.freeze({ database: {} as ModuleDatabase }),
    moduleStorage: emptyModuleStorage(),
    moduleUi: createModuleUiPublicationRegistry([]),
    runtime,
    trustedOrigins: [origin],
  });
  return { app, handleAuthRequest, lookups, recorder };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://api.example.test${path}`, {
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      origin,
      "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
      [TRUSTED_CLIENT_ADDRESS_HEADER]: "203.0.113.7",
      ...headers,
    },
    method: "POST",
  });
}

const signInBody = { email: "Someone@Example.org", password: "correct horse battery staple" };

describe("request ids (ADR 0080 §2)", () => {
  it("puts a fresh X-Request-Id on every response: auth, 404, preflight, and a refusal", async () => {
    const { app } = harness();
    const responses = await Promise.all([
      app.fetch(post("/api/auth/sign-in/email", signInBody)),
      app.fetch(new Request("https://api.example.test/api/v1/nothing-here")),
      app.fetch(
        new Request("https://api.example.test/api/v1/grants", {
          headers: { "access-control-request-method": "POST", origin },
          method: "OPTIONS",
        }),
      ),
      app.fetch(post("/api/v1/grants", {})),
    ]);
    const ids = responses.map((response) => response.headers.get("x-request-id"));
    for (const id of ids) {
      expect(id).toMatch(uuid);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("never echoes a client's X-Request-Id, and keeps only the one the transport assigned", async () => {
    const { app } = harness();
    const chosen = "11111111-1111-4111-8111-111111111111";
    const fromClient = await app.fetch(
      new Request("https://api.example.test/api/v1/nothing", {
        headers: { "x-request-id": chosen },
      }),
    );
    expect(fromClient.headers.get("x-request-id")).not.toBe(chosen);

    const fromTransport = await app.fetch(
      markTransportRequestId(
        new Request("https://api.example.test/api/v1/nothing", {
          headers: { "x-request-id": chosen },
        }),
      ),
    );
    expect(fromTransport.headers.get("x-request-id")).toBe(chosen);
  });
});

describe("failed sign-ins", () => {
  it.each([
    [401, { code: "INVALID_EMAIL_OR_PASSWORD" }, "invalid-credentials"],
    [403, { code: "EMAIL_NOT_VERIFIED" }, "email-unverified"],
    [429, { message: "Too many requests" }, "rate-limited"],
  ])("records a %i as %s, with the request's id and client, and no address", async (status, body, reason) => {
    const { app, recorder, lookups } = harness({ auth: json(status, body) });
    lookups.accountIdForEmail.mockResolvedValue("account-1");
    const response = await app.fetch(post("/api/auth/sign-in/email", signInBody));
    // The response is Better Auth's own, unchanged.
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(body);

    expect(recorder.taken).toHaveLength(1);
    const [record] = recorder.taken;
    expect(record?.input).toEqual({
      action: "auth.signin.failed",
      actor: { kind: "anonymous" },
      client: {
        address: "203.0.113.7",
        userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
      },
      correlationId: response.headers.get("x-request-id"),
      outcome: "failed",
      reasonCode: reason,
    });
    // Nothing the recorder holds carries the address or the password.
    expect(JSON.stringify(record?.input)).not.toMatch(/example\.org|horse/iu);
    // The Account is found only later, off the response path.
    expect(lookups.accountIdForEmail).not.toHaveBeenCalled();
    expect(await record?.complete?.()).toEqual({
      subjectAccountId: "account-1",
      targetId: "account-1",
    });
    expect(lookups.accountIdForEmail).toHaveBeenCalledWith("Someone@Example.org");
  });

  it("names no Account, and no form of the address, when the address has none (ADR 0083 §2)", async () => {
    const { app, recorder } = harness({ auth: json(401, { code: "INVALID_EMAIL_OR_PASSWORD" }) });
    await app.fetch(post("/api/auth/sign-in/email", signInBody));
    expect(await recorder.taken[0]?.complete?.()).toEqual({});
  });

  it.each([
    [200, { ok: true }],
    [400, { code: "VALIDATION_ERROR" }],
    [403, { code: "INVALID_ORIGIN" }],
    [500, { code: "INTERNAL" }],
  ])("records nothing for a %i that is not a failed sign-in", async (status, body) => {
    const { app, recorder } = harness({ auth: json(status, body) });
    await app.fetch(post("/api/auth/sign-in/email", signInBody));
    expect(recorder.taken).toEqual([]);
  });
});

describe("sign-out", () => {
  it("records the session it ended, read before Better Auth ends it", async () => {
    const { app, recorder, lookups, handleAuthRequest } = harness({ auth: json(200, {}) });
    lookups.sessionOf.mockImplementation(async () => {
      // Read first: by the time Better Auth answers, the session row is gone.
      expect(handleAuthRequest).not.toHaveBeenCalled();
      return { accountId: "account-1", sessionId: "session-row-1" };
    });
    const response = await app.fetch(post("/api/auth/sign-out", {}, { cookie: "s=1" }));
    expect(recorder.taken.map((record) => record.input)).toEqual([
      expect.objectContaining({
        action: "auth.signout",
        actor: { kind: "account", id: "account-1" },
        actorSessionId: "session-row-1",
        correlationId: response.headers.get("x-request-id"),
        subjectAccountId: "account-1",
        targetId: "account-1",
      }),
    ]);
  });

  it("records nothing when there was no session, or Better Auth refused", async () => {
    const none = harness({ auth: json(200, {}) });
    await none.app.fetch(post("/api/auth/sign-out", {}));
    expect(none.recorder.taken).toEqual([]);

    const refused = harness({ auth: json(403, { code: "INVALID_ORIGIN" }) });
    refused.lookups.sessionOf.mockResolvedValue({ accountId: "a", sessionId: "s" });
    await refused.app.fetch(post("/api/auth/sign-out", {}));
    expect(refused.recorder.taken).toEqual([]);
  });
});

describe("revoking sessions", () => {
  it.each([
    ["/api/auth/revoke-session", "one"],
    ["/api/auth/revoke-sessions", "all"],
    ["/api/auth/revoke-other-sessions", "others"],
  ])("records %s as which: %s, never the revoked session's token", async (pathname, which) => {
    const { app, recorder, lookups } = harness({ auth: json(200, { status: true }) });
    lookups.sessionOf.mockResolvedValue({ accountId: "account-1", sessionId: "session-row-1" });
    await app.fetch(post(pathname, { token: "OTHER-SESSION-TOKEN" }, { cookie: "s=1" }));
    expect(recorder.taken.map((record) => record.input)).toEqual([
      expect.objectContaining({
        action: "auth.sessions.revoke",
        actor: { kind: "account", id: "account-1" },
        actorSessionId: "session-row-1",
        metadata: { which },
        subjectAccountId: "account-1",
      }),
    ]);
    expect(JSON.stringify(recorder.taken)).not.toContain("OTHER-SESSION-TOKEN");
  });
});

describe("refused tokens", () => {
  const redirect = (location: string) => new Response(null, { headers: { location }, status: 302 });

  it.each([
    [
      "a reset link",
      () =>
        new Request("https://api.example.test/api/auth/reset-password/SECRET-TOKEN?callbackURL=x"),
      redirect(`${origin}/?ekklesia_auth=reset-password&error=INVALID_TOKEN`),
      "password-reset",
      "invalid",
    ],
    [
      "a reset submission",
      () => post("/api/auth/reset-password", { newPassword: "p", token: "SECRET-TOKEN" }),
      json(400, { code: "INVALID_TOKEN" }),
      "password-reset",
      "invalid",
    ],
    [
      "an expired verification link",
      () => new Request("https://api.example.test/api/auth/verify-email?token=SECRET-TOKEN"),
      json(401, { code: "TOKEN_EXPIRED" }),
      "email-verification",
      "expired",
    ],
    [
      "a verification link with a destination",
      () =>
        new Request(
          `https://api.example.test/api/auth/verify-email?token=SECRET-TOKEN&callbackURL=${encodeURIComponent(origin)}`,
        ),
      redirect(`${origin}/?error=INVALID_TOKEN`),
      "email-verification",
      "invalid",
    ],
  ])("records %s, by purpose and reason only", async (_name, request, auth, purpose, reason) => {
    const { app, recorder } = harness({ auth });
    await app.fetch(request());
    expect(recorder.taken.map((record) => record.input)).toEqual([
      expect.objectContaining({
        action: "auth.token.refused",
        actor: { kind: "anonymous" },
        metadata: { purpose },
        outcome: "refused",
        reasonCode: reason,
      }),
    ]);
    expect(JSON.stringify(recorder.taken)).not.toContain("SECRET-TOKEN");
  });

  it("records nothing for an accepted token or an unrelated refusal", async () => {
    for (const [request, auth] of [
      [
        new Request("https://api.example.test/api/auth/verify-email?token=t"),
        redirect(`${origin}/?ekklesia_auth=verify-email`),
      ],
      [
        post("/api/auth/reset-password", { newPassword: "p", token: "t" }),
        json(400, { code: "PASSWORD_TOO_SHORT" }),
      ],
      [post("/api/auth/reset-password", { newPassword: "p", token: "t" }), json(200, {})],
    ] as const) {
      const { app, recorder } = harness({ auth });
      await app.fetch(request);
      expect(recorder.taken).toEqual([]);
    }
  });
});

describe("a password-reset request that fails on the server", () => {
  const accepted = {
    message: "If this email exists in our system, check your email for the reset link",
    status: true,
  };

  it.each([
    [
      "throws",
      () => {
        throw new Error("audit store unavailable: connection to 10.0.0.5 refused");
      },
    ],
    ["answers 500", () => json(500, { code: "INTERNAL_SERVER_ERROR" })],
  ])("is answered exactly as an unknown address is, when Better Auth %s", async (_how, auth) => {
    const { app } = harness({ auth });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await app.fetch(
        post("/api/auth/request-password-reset", { email: "a@b.org" }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(accepted);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      // One fixed line with the request id, naming nothing else.
      const requestId = response.headers.get("x-request-id");
      expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
        `[auth] A password-reset request failed on the server and was answered generically; request=${requestId}`,
      ]);
    } finally {
      errors.mockRestore();
    }
  });

  it.each([
    [400, { code: "VALIDATION_ERROR" }],
    [403, { code: "INVALID_ORIGIN" }],
    [429, { message: "Too many requests" }],
  ])("keeps Better Auth's own %i, which never depends on the address", async (status, body) => {
    const { app } = harness({ auth: json(status, body) });
    const response = await app.fetch(
      post("/api/auth/request-password-reset", { email: "a@b.org" }),
    );
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(body);
  });

  it("leaves every other endpoint's server failure a sanitized 500", async () => {
    for (const pathname of ["/api/auth/sign-in/email", "/api/auth/reset-password"]) {
      const { app } = harness({
        auth: () => {
          throw new Error("boom");
        },
      });
      const response = await app.fetch(post(pathname, {}));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ code: "INTERNAL_ERROR" });
    }
  });
});

describe("refused grant changes (ADR 0080 §5)", () => {
  it("records a refused create and a refused revoke, but not a refused list", async () => {
    const principal = createAuthenticatedPrincipal("member-1");
    const { app, recorder } = harness({ allowed: false, principal });
    const created = await app.fetch(post("/api/v1/grants", { permission: "x" }));
    expect(created.status).toBe(403);
    const grantId = "22222222-2222-4222-8222-222222222222";
    await app.fetch(post(`/api/v1/grants/${grantId}/revoke`, {}));
    await app.fetch(
      new Request("https://api.example.test/api/v1/grants?subjectUserId=member-2", {
        headers: { origin },
      }),
    );

    expect(recorder.taken.map((record) => record.input)).toEqual([
      expect.objectContaining({
        action: "grant.create",
        actor: { kind: "account", id: "member-1" },
        correlationId: created.headers.get("x-request-id"),
        outcome: "refused",
        reasonCode: "not-permitted",
      }),
      expect.objectContaining({
        action: "grant.revoke",
        outcome: "refused",
        reasonCode: "not-permitted",
      }),
    ]);
    // Refused at the gate, before the grant is read: the id the caller named is not a known target.
    for (const record of recorder.taken) {
      expect(record.input).not.toHaveProperty("targetId");
      // A record the writer accepts: the route would swallow a rejection, losing the record.
      expect(() => buildSecurityAuditEnvelope(record.input)).not.toThrow();
    }
  });

  it("answers a refusal the same whether or not its record can be taken", async () => {
    const principal = createAuthenticatedPrincipal("member-1");
    const { app, recorder } = harness({ allowed: false, principal });
    vi.spyOn(recorder, "record").mockImplementation(() => {
      throw new Error("recorder broken");
    });
    const response = await app.fetch(post("/api/v1/grants", {}));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "AUTHORIZATION_DENIED",
      permission: "core.authorization.grants.manage",
    });
  });
});
