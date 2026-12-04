import {
  createAuthenticatedPrincipal,
  parseEkklesiaUserId,
  parseGrantId,
  parsePermissionId,
} from "@ekklesia/contracts";
import {
  AuthorizationEvaluationError,
  type AuthorizationEvaluator,
  type AuthorizationStore,
  AuthorizationStoreError,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_PERMISSION_REGISTRY,
  type DelegationAuthority,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { CORE_MUTATION_MAX_BODY_BYTES } from "../src/body-limits.js";
import { createGrantsRoutes } from "../src/grants-routes.js";
import {
  allowingDelegation,
  evaluatorFrom,
  reachingByEvaluator,
} from "./support/authorization-facts.js";
import { bodyBytes, sendRawBody } from "./support/raw-request.js";

const trustedOrigin = "https://dashboard.example.test";
const untrustedOrigin = "https://evil.example.test";
const manager = createAuthenticatedPrincipal("manager_1");
const subjectUserId = parseEkklesiaUserId("subject_1");
// Well-formed but never declared in `CORE_PERMISSION_REGISTRY` — used to prove the routes reject
// (or, for listing, still return) an unregistered permission id rather than assuming registration.
const permission = parsePermissionId("calendar.events.read");
// A permission `CORE_PERMISSION_REGISTRY` actually declares, so tests that must reach
// `store.createGrant`/`store.revokeGrant` can do so. This suite exercises `createGrantsRoutes` in
// isolation and intentionally injects `CORE_PERMISSION_REGISTRY` directly rather than a composed
// platform registry — the routes have no notion of "Core" versus "module" permissions, they only
// ever consult whichever registry they are given. Coverage proving a module-declared permission
// works through the exact same route code lives in
// `apps/api/tests/authorization-middleware.test.ts` (unit) and the "installed module permission
// end-to-end" scenario in `apps/api/tests/api-http.integration.ts` (live).
const registeredPermission = CORE_AUTHORIZATION_GRANTS_MANAGE;
const grantId = parseGrantId("11111111-1111-1111-1111-111111111111");
// The grant the revoke and expiry routes look up first: explicit and unrevoked, so they go on to the
// §6 decision and the store.
const explicitGrant = Object.freeze({
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  id: grantId,
  permission: registeredPermission,
  sourceKind: "explicit" as const,
  userId: subjectUserId,
});

function fakeRuntime(overrides: Partial<EkklesiaIdentityRuntime> = {}): EkklesiaIdentityRuntime {
  return {
    handleAuthRequest: vi.fn(),
    resolvePrincipal: vi.fn().mockResolvedValue(manager),
    ...overrides,
  };
}

function fakeStore(overrides: Partial<AuthorizationStore> = {}): AuthorizationStore {
  return {
    createGrant: vi.fn(),
    changeGrantExpiry: vi.fn(),
    getGrant: vi.fn().mockResolvedValue(explicitGrant),
    grantPlatformOwner: vi.fn(),
    hasActiveGrant: vi.fn().mockResolvedValue(false),
    isActivePlatformOwner: vi.fn().mockResolvedValue(false),
    listGrantsForUser: vi.fn().mockResolvedValue({ grants: [] }),
    revokeGrant: vi.fn(),
    revokePlatformOwner: vi.fn(),
    ...overrides,
  };
}

function buildApp(options: {
  readonly allowed?: boolean;
  readonly now?: () => Date;
  readonly runtime?: EkklesiaIdentityRuntime;
  readonly store?: AuthorizationStore;
  /** The §6 decision for every change (ADR 0091); every change is allowed unless a test says. The
   * gate's reach follows the evaluator. */
  readonly delegation?: Omit<DelegationAuthority, "reach">;
}) {
  const evaluator: AuthorizationEvaluator = evaluatorFrom({
    authorize: vi.fn().mockResolvedValue({ allowed: options.allowed ?? true }),
  });
  const runtime = options.runtime ?? fakeRuntime();
  const store = options.store ?? fakeStore();
  const app = new Hono();
  app.route(
    "/",
    createGrantsRoutes({
      delegation: reachingByEvaluator(options.delegation ?? allowingDelegation(), evaluator),
      evaluator,
      ...(options.now === undefined ? {} : { now: options.now }),
      registry: CORE_PERMISSION_REGISTRY,
      runtime,
      store,
      trustedOrigins: new Set([trustedOrigin]),
    }),
  );
  return { app, evaluator, runtime, store };
}

describe("GET /api/v1/grants", () => {
  it("denies an anonymous or non-manager authenticated caller (evaluator says no)", async () => {
    const { app, evaluator } = buildApp({ allowed: false });

    const response = await app.request(`/api/v1/grants?userId=${subjectUserId}`);

    expect(response.status).toBe(403);
    expect(evaluator.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ baseline: "restricted" }),
    );
  });

  it("allows a caller the evaluator authorizes — whether by platform ownership or a delegated grants.manage grant, the route cannot tell and does not need to (see core/tests/authorization-evaluator.test.ts for that distinction)", async () => {
    const grants = [
      {
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        id: grantId,
        permission,
        sourceKind: "explicit" as const,
        userId: subjectUserId,
      },
    ];
    const store = fakeStore({ listGrantsForUser: vi.fn().mockResolvedValue({ grants }) });
    const { app } = buildApp({ store });

    const response = await app.request(`/api/v1/grants?userId=${subjectUserId}`);
    const body = (await response.json()) as { grants: unknown[]; nextCursor: string | null };

    expect(response.status).toBe(200);
    expect(body.grants).toHaveLength(1);
    expect(body.nextCursor).toBeNull();
    // The default page size is applied server-side; `sourceKind` filtering stays server-side too.
    expect(store.listGrantsForUser).toHaveBeenCalledWith(subjectUserId, {
      limit: 50,
      sourceKind: "explicit",
    });
  });

  it("rejects a missing or malformed userId query parameter", async () => {
    const { app, store } = buildApp({});

    const response = await app.request("/api/v1/grants?userId=");

    expect(response.status).toBe(400);
    expect(store.listGrantsForUser).not.toHaveBeenCalled();
  });

  it("lists exactly the Account named, plain as itself or any other encoded (ADR 0100 §8, step 273c)", async () => {
    // The regressions (#273): `%C2%A0` before an identifier listed the trimmed Account's grants,
    // and an invalid byte was read as U+FFFD, naming another Account. 273b listed exactly the
    // Account named; 273c moves every identifier that isn't plain to `encodedUserId`.
    for (const [query, exact] of [
      ["userId=u_x", "u_x"],
      ["encodedUserId=wqB1X3g", `${String.fromCodePoint(0xa0)}u_x`],
      ["encodedUserId=dV94wqA", `u_x${String.fromCodePoint(0xa0)}`],
      ["encodedUserId=YS9i", "a/b"],
      ["encodedUserId=Lg", "."],
      ["limit=5&encodedUserId=77u_dV94", `${String.fromCodePoint(0xfeff)}u_x`],
    ] as const) {
      const store = fakeStore({ listGrantsForUser: vi.fn().mockResolvedValue({ grants: [] }) });
      const { app } = buildApp({ store });
      const response = await app.request(`/api/v1/grants?${query}`);
      expect(response.status, query).toBe(200);
      expect(store.listGrantsForUser).toHaveBeenCalledWith(exact, expect.anything());
      expect(store.listGrantsForUser).toHaveBeenCalledTimes(1);
    }
    // An older, non-plain reference is refused with a fixed code, never read as any Account.
    for (const query of ["userId=%C2%A0u_x", "userId=a%2Fb", "userId=a%FFb", "userId=a+b"]) {
      const { app, store } = buildApp({});
      const response = await app.request(`/api/v1/grants?${query}`);
      expect(response.status, query).toBe(400);
      expect(await response.json(), query).toEqual({ code: "ACCOUNT_REFERENCE_NOT_PLAIN" });
      expect(store.listGrantsForUser).not.toHaveBeenCalled();
    }
    for (const query of [
      "",
      "limit=5",
      "userId=a&userId=b",
      "userId=a&encodedUserId=Lg",
      "encodedUserId=Lg&encodedUserId=Lg",
      "user%49d=a",
      "encodedUserId=TGc",
      "encodedUserId=Lh",
      "encodedUserId=AA",
      "userId=a&other=1",
    ]) {
      const { app, store } = buildApp({});
      const response = await app.request(`/api/v1/grants?${query}`);
      expect(response.status, query).toBe(400);
      expect(await response.json(), query).toEqual({ code: "INVALID_REQUEST" });
      expect(store.listGrantsForUser).not.toHaveBeenCalled();
    }
  });

  it("pages an encoded Account's grants with a cursor bound to the identifier itself (ADR 0100 §8)", async () => {
    const subject = `${String.fromCodePoint(0xa0)}u_x`;
    const grant = {
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      expiresAt: null,
      id: "11111111-1111-4111-8111-111111111111",
      permission: "core.accounts.read",
      revokedAt: null,
      scope: null,
      sourceKind: "explicit",
      userId: subject,
    };
    const store = fakeStore({
      listGrantsForUser: vi.fn().mockResolvedValue({
        grants: [grant],
        nextBoundary: { createdAt: grant.createdAt, id: grant.id },
      }),
    });
    const { app } = buildApp({ store });
    const first = await app.request("/api/v1/grants?encodedUserId=wqB1X3g&limit=1");
    expect(first.status).toBe(200);
    const body = (await first.json()) as { grants: { userId: string }[]; nextCursor: string };
    // The response carries the identifier itself, never its encoded form.
    expect(body.grants[0]?.userId).toBe(subject);
    const cursor = encodeURIComponent(body.nextCursor);
    const next = await app.request(`/api/v1/grants?encodedUserId=wqB1X3g&cursor=${cursor}`);
    expect(next.status).toBe(200);
    // The cursor is bound to the identifier itself, so it pages no other Account, a lookalike
    // included.
    const other = await app.request(`/api/v1/grants?userId=u_x&cursor=${cursor}`);
    expect(other.status).toBe(400);
  });

  it("maps a store infrastructure failure to a sanitized 503", async () => {
    const store = fakeStore({
      listGrantsForUser: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_LIST_FAILED")),
    });
    const { app } = buildApp({ store });

    const response = await app.request(`/api/v1/grants?userId=${subjectUserId}`);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_LIST_FAILED" });
  });
});

describe("POST /api/v1/grants", () => {
  it("rejects a request with no trusted Origin header before ever checking permission", async () => {
    const { app, evaluator } = buildApp({});

    const response = await app.request("/api/v1/grants", {
      body: JSON.stringify({ permission, subjectUserId }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "UNTRUSTED_ORIGIN" });
    expect(evaluator.authorize).not.toHaveBeenCalled();
  });

  it("rejects an untrusted Origin header the same way", async () => {
    const { app } = buildApp({});

    const response = await app.request("/api/v1/grants", {
      body: JSON.stringify({ permission, subjectUserId }),
      headers: { "content-type": "application/json", origin: untrustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "UNTRUSTED_ORIGIN" });
  });

  it("denies a caller the evaluator does not authorize", async () => {
    const { app, store } = buildApp({ allowed: false });

    const response = await app.request("/api/v1/grants", {
      body: JSON.stringify({ permission, subjectUserId }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("creates an explicit grant, deriving sourceKind and actor server-side from the authenticated principal, never from the request body", async () => {
    const createdGrant = {
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      id: grantId,
      permission: registeredPermission,
      sourceKind: "explicit" as const,
      userId: subjectUserId,
    };
    const store = fakeStore({ createGrant: vi.fn().mockResolvedValue(createdGrant) });
    const { app } = buildApp({ store });

    const response = await app.request("/api/v1/grants", {
      body: JSON.stringify({ permission: registeredPermission, subjectUserId }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });
    const body = (await response.json()) as { grant: { id: string } };

    expect(response.status).toBe(201);
    expect(body.grant.id).toBe(grantId);
    expect(store.createGrant).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { type: "user", userId: manager.userId },
        permission: registeredPermission,
        sourceKind: "explicit",
        userId: subjectUserId,
      }),
    );
    // The generic HTTP surface creates unscoped explicit grants only.
    expect(store.createGrant).toHaveBeenCalledWith(
      expect.not.objectContaining({ scope: expect.anything() }),
    );
  });

  it("rejects a well-formed but unregistered permission with the same sanitized denial as an unauthorized caller, and never calls the store", async () => {
    const { app, store } = buildApp({});

    const response = await app.request("/api/v1/grants", {
      body: JSON.stringify({ permission, subjectUserId }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_DENIED" });
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it.each([
    "actor",
    "owner",
    "isOwner",
    "sourceKind",
    "sourceRef",
    "id",
    "grantId",
    "createdAt",
    "revokedAt",
    "createdByActorId",
    "effectivePermissions",
  ])("rejects a request body carrying a disallowed field (%s), even alongside otherwise-valid fields", async (field) => {
    const { app, store } = buildApp({});

    const response = await app.request("/api/v1/grants", {
      body: JSON.stringify({ [field]: "hostile-value", permission, subjectUserId }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(400);
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("rejects a malformed permission, subject id, scope, or expiresAt", async () => {
    const { app, store } = buildApp({});

    const responses = await Promise.all(
      [
        { permission: "not-namespaced", subjectUserId },
        { permission, subjectUserId: "" },
        { permission, scope: "", subjectUserId },
        { expiresAt: "not-a-date", permission, subjectUserId },
      ].map((body) =>
        app.request("/api/v1/grants", {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json", origin: trustedOrigin },
          method: "POST",
        }),
      ),
    );

    for (const response of responses) {
      expect(response.status).toBe(400);
    }
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("creates a grant for exactly the Account named, an identifier the old contract trimmed included (ADR 0100, step 273b)", async () => {
    // #273's original report: a grant requested for U+00A0 followed by an Account's identifier was
    // created, with a 201, for that Account. 273a refused it; 273b grants exactly the Account named.
    for (const subject of [
      `${String.fromCodePoint(0xa0)}${subjectUserId}`,
      `${subjectUserId}${String.fromCodePoint(0xa0)}`,
    ]) {
      const store = fakeStore({
        createGrant: vi.fn(async (input: { readonly userId: string }) => ({
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          id: grantId,
          permission: registeredPermission,
          sourceKind: "explicit" as const,
          userId: input.userId,
        })) as never,
      });
      const { app } = buildApp({ store });
      const response = await app.request("/api/v1/grants", {
        body: JSON.stringify({ permission: registeredPermission, subjectUserId: subject }),
        headers: { "content-type": "application/json", origin: trustedOrigin },
        method: "POST",
      });
      expect(response.status).toBe(201);
      expect(store.createGrant).toHaveBeenCalledWith(expect.objectContaining({ userId: subject }));
      expect(store.createGrant).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: subjectUserId }),
      );
    }
  });

  it("refuses to create a grant for a value outside the contract, before the store (ADR 0100)", async () => {
    const { app, store } = buildApp({});
    for (const subject of [
      `${subjectUserId}${String.fromCharCode(0xd800)}`,
      `${subjectUserId}${String.fromCharCode(0)}`,
      "",
      "a".repeat(129),
    ]) {
      const response = await app.request("/api/v1/grants", {
        body: JSON.stringify({ permission: registeredPermission, subjectUserId: subject }),
        headers: { "content-type": "application/json", origin: trustedOrigin },
        method: "POST",
      });
      expect(response.status).toBe(400);
    }
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("maps a store infrastructure failure to a sanitized 503", async () => {
    const store = fakeStore({
      createGrant: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_CREATE_FAILED")),
    });
    const { app } = buildApp({ store });

    const response = await app.request("/api/v1/grants", {
      body: JSON.stringify({ permission: registeredPermission, subjectUserId }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_CREATE_FAILED" });
  });
});

describe("POST /api/v1/grants/:grantId/revoke", () => {
  it("rejects a request with no trusted Origin header before ever checking permission", async () => {
    const { app, evaluator } = buildApp({});

    const response = await app.request(`/api/v1/grants/${grantId}/revoke`, { method: "POST" });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "UNTRUSTED_ORIGIN" });
    expect(evaluator.authorize).not.toHaveBeenCalled();
  });

  it("revokes an explicit grant, deriving the actor server-side from the authenticated principal", async () => {
    const store = fakeStore({ revokeGrant: vi.fn().mockResolvedValue(undefined) });
    const { app } = buildApp({ store });

    const response = await app.request(`/api/v1/grants/${grantId}/revoke`, {
      headers: { origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(store.revokeGrant).toHaveBeenCalledWith({
      actor: { type: "user", userId: manager.userId },
      // The request's audit context (ADR 0080 §2). Mounted without the app's request-id middleware
      // here, so it has no correlation id; the app-level and PostgreSQL tests cover that.
      audit: { client: { address: undefined, userAgent: undefined } },
      grantId,
      sourceKind: "explicit",
    });
  });

  it("always constrains revocation to sourceKind explicit, so a relationship-derived grant can never be targeted by id", async () => {
    // The store itself enforces this by treating a sourceKind mismatch exactly like a missing
    // grant; this test proves the route always asks for that constraint, and correctly surfaces
    // the resulting "not found" as 404 rather than leaking that the grant exists but is the wrong
    // kind.
    const store = fakeStore({
      revokeGrant: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_NOT_FOUND")),
    });
    const { app } = buildApp({ store });

    const response = await app.request(`/api/v1/grants/${grantId}/revoke`, {
      headers: { origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });
    expect(store.revokeGrant).toHaveBeenCalledWith(
      expect.objectContaining({ sourceKind: "explicit" }),
    );
  });

  it("rejects a malformed grant id", async () => {
    const { app, store } = buildApp({});

    const response = await app.request("/api/v1/grants/%20/revoke", {
      headers: { origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(400);
    expect(store.revokeGrant).not.toHaveBeenCalled();
  });

  it("maps a store infrastructure failure to a sanitized 503", async () => {
    const store = fakeStore({
      revokeGrant: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_REVOKE_FAILED")),
    });
    const { app } = buildApp({ store });

    const response = await app.request(`/api/v1/grants/${grantId}/revoke`, {
      headers: { origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_REVOKE_FAILED" });
  });
});

describe("Core grant mutation request body limit", () => {
  it("accepts a comfortably-under-limit grant-creation body and rejects one byte over the exact limit", async () => {
    const store = fakeStore();
    const { app } = buildApp({ store });

    const overSizedBody = "a".repeat(CORE_MUTATION_MAX_BODY_BYTES + 1);
    const overResponse = await app.request("/api/v1/grants", {
      body: overSizedBody,
      headers: {
        "content-length": String(overSizedBody.length),
        "content-type": "application/json",
        origin: trustedOrigin,
      },
      method: "POST",
    });
    expect(overResponse.status).toBe(413);
    expect(await overResponse.json()).toEqual({ code: "REQUEST_BODY_TOO_LARGE" });
    expect(store.createGrant).not.toHaveBeenCalled();

    // A well-formed, comfortably-under-limit payload still succeeds through the same route.
    const underResponse = await app.request("/api/v1/grants", {
      body: JSON.stringify({ permission: registeredPermission, subjectUserId }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });
    expect(underResponse.status).not.toBe(413);
  });

  it("rejects an oversized declared Content-Length on grant creation without invoking permission evaluation", async () => {
    const evaluatorAuthorize = vi.fn().mockResolvedValue({ allowed: true });
    const evaluator: AuthorizationEvaluator = evaluatorFrom({ authorize: evaluatorAuthorize });
    const store = fakeStore();
    const app = new Hono();
    app.route(
      "/",
      createGrantsRoutes({
        delegation: allowingDelegation(),
        evaluator,
        registry: CORE_PERMISSION_REGISTRY,
        runtime: fakeRuntime(),
        store,
        trustedOrigins: new Set([trustedOrigin]),
      }),
    );

    const response = await app.request("/api/v1/grants", {
      body: "a",
      headers: {
        "content-length": String(CORE_MUTATION_MAX_BODY_BYTES * 10),
        "content-type": "application/json",
        origin: trustedOrigin,
      },
      method: "POST",
    });

    expect(response.status).toBe(413);
    expect(evaluatorAuthorize).not.toHaveBeenCalled();
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("rejects an oversized streamed grant-creation body with no declared Content-Length", async () => {
    const store = fakeStore();
    const { app } = buildApp({ store });
    const chunk = new Uint8Array(1024).fill(97);
    let enqueued = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (enqueued > CORE_MUTATION_MAX_BODY_BYTES) {
          controller.close();
          return;
        }
        enqueued += chunk.length;
        controller.enqueue(chunk);
      },
    });

    const response = await app.request("/api/v1/grants", {
      body: stream,
      duplex: "half",
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    } as RequestInit);

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ code: "REQUEST_BODY_TOO_LARGE" });
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("does not read an oversized body from an untrusted Origin: the trusted-origin rejection wins first", async () => {
    const store = fakeStore();
    const { app } = buildApp({ store });
    const chunk = new Uint8Array(1024).fill(97);
    let pullCount = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCount += 1;
        if (pullCount > 3) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
      },
    });

    const response = await app.request("/api/v1/grants", {
      body: stream,
      duplex: "half",
      headers: { "content-type": "application/json", origin: untrustedOrigin },
      method: "POST",
    } as RequestInit);

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "UNTRUSTED_ORIGIN" });
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("also bounds the revoke mutation body", async () => {
    const store = fakeStore();
    const { app } = buildApp({ store });

    const response = await app.request(`/api/v1/grants/${grantId}/revoke`, {
      body: "a".repeat(CORE_MUTATION_MAX_BODY_BYTES + 1),
      headers: {
        "content-length": String(CORE_MUTATION_MAX_BODY_BYTES + 1),
        origin: trustedOrigin,
      },
      method: "POST",
    });

    expect(response.status).toBe(413);
    expect(store.revokeGrant).not.toHaveBeenCalled();
  });
});

/**
 * Pass 3 request-contract regressions. Every case here asserts both the sanitized public response
 * *and* that the store was never reached, because the point of each fix is that a malformed or
 * unsupported request is decided at the request boundary rather than turning into database work or
 * an indistinguishable infrastructure failure.
 */
describe("explicit-grant request invariants", () => {
  const validExpiry = "2099-01-01T00:00:00.000Z";

  async function post(app: Hono, body: unknown) {
    return await app.request("/api/v1/grants", {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });
  }

  it("rejects a scope that is not exactly a valid resource scope, before any store mutation (ADR 0095 §6)", async () => {
    for (const scope of [
      "",
      "   ",
      " calendar-event:123",
      "calendar-event:123 ",
      "calendar-event:",
      ":123",
      "calendar-event",
      `calendar-event:${"x".repeat(200)}`,
      null,
      42,
      {},
      [],
    ]) {
      const { app, store } = buildApp({});
      const response = await post(app, { permission: registeredPermission, scope, subjectUserId });

      expect(response.status, `scope ${JSON.stringify(scope)}`).toBe(400);
      expect(await response.json()).toEqual({ code: "INVALID_REQUEST" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(store.createGrant).not.toHaveBeenCalled();
    }
  });

  it("creates a grant at a scope, deciding it at that scope (ADR 0095 §6)", async () => {
    const scope = `calendar-event:${"x".repeat(185)}`;
    const createdGrant = {
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      id: grantId,
      permission: registeredPermission,
      scope,
      sourceKind: "explicit" as const,
      userId: subjectUserId,
    };
    const store = fakeStore({ createGrant: vi.fn().mockResolvedValue(createdGrant) });
    const delegation = allowingDelegation();
    const grant = vi.spyOn(delegation, "grant");
    const { app } = buildApp({ delegation, store });

    const response = await post(app, { permission: registeredPermission, scope, subjectUserId });

    expect(scope).toHaveLength(200);
    expect(response.status).toBe(201);
    expect(((await response.json()) as { grant: { scope: string } }).grant.scope).toBe(scope);
    expect(grant).toHaveBeenCalledWith(expect.objectContaining({ scope }));
    expect(store.createGrant).toHaveBeenCalledWith(expect.objectContaining({ scope }));
  });

  it("answers a scope type the permission does not accept with 400, naming it", async () => {
    const store = fakeStore({
      createGrant: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED")),
    });
    const { app } = buildApp({ store });
    const response = await post(app, {
      permission: registeredPermission,
      scope: "calendar-event:1",
      subjectUserId,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED" });
  });

  it("answers a scope the store finds too long for its record as any malformed request (#253)", async () => {
    const store = fakeStore({
      createGrant: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_SCOPE_INVALID")),
    });
    const { app } = buildApp({ store });
    const response = await post(app, {
      permission: registeredPermission,
      scope: "calendar-event:1",
      subjectUserId,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "INVALID_REQUEST" });
  });

  it("accepts exactly one canonical expiration representation", async () => {
    const createdGrant = {
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      expiresAt: new Date(validExpiry),
      id: grantId,
      permission: registeredPermission,
      sourceKind: "explicit" as const,
      userId: subjectUserId,
    };
    const store = fakeStore({ createGrant: vi.fn().mockResolvedValue(createdGrant) });
    const { app } = buildApp({ store });

    const response = await post(app, {
      expiresAt: validExpiry,
      permission: registeredPermission,
      subjectUserId,
    });

    expect(response.status).toBe(201);
    expect(store.createGrant).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: new Date(validExpiry) }),
    );
  });

  it("rejects normalized-impossible, locale, offset, imprecise, padded, and past expirations", async () => {
    const now = new Date("2026-07-26T12:00:00.000Z");
    for (const expiresAt of [
      // Normalized impossible date: `new Date` silently rewrote this to March 3rd.
      "2026-02-31T00:00:00.000Z",
      "2026-13-01T00:00:00.000Z",
      // Locale-shaped and date-only forms.
      "March 5, 2027",
      "2027-01-01",
      // Missing milliseconds, excess fractional precision, offsets, lowercase separators.
      "2027-01-01T00:00:00Z",
      "2027-01-01T00:00:00.123456Z",
      "2027-01-01T00:00:00.000+02:00",
      "2027-01-01t00:00:00.000z",
      "2027-01-01T00:00:00.000+00:00",
      // Whitespace padding and trailing text.
      " 2027-01-01T00:00:00.000Z",
      "2027-01-01T00:00:00.000Z ",
      "2027-01-01T00:00:00.000Z extra",
      // Past and exactly-now are both dead on arrival.
      "2020-01-01T00:00:00.000Z",
      "2026-07-26T12:00:00.000Z",
      // Non-strings.
      42,
      null,
      true,
    ]) {
      const { app, store } = buildApp({ now: () => now });
      const response = await post(app, {
        expiresAt,
        permission: registeredPermission,
        subjectUserId,
      });

      expect(response.status, `expiresAt ${JSON.stringify(expiresAt)}`).toBe(400);
      expect(await response.json()).toEqual({ code: "INVALID_REQUEST" });
      expect(store.createGrant).not.toHaveBeenCalled();
    }
  });

  it("returns a sanitized 409 for an equivalent grant that is already effective", async () => {
    const store = fakeStore({
      createGrant: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_ALREADY_EXISTS")),
    });
    const { app } = buildApp({ store });

    const response = await post(app, { permission: registeredPermission, subjectUserId });
    const raw = await response.text();

    expect(response.status).toBe(409);
    expect(JSON.parse(raw)).toEqual({ code: "AUTHORIZATION_GRANT_ALREADY_EXISTS" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    // The body is the stable code and nothing else — no existing grant id, actor, scope, source
    // reference, expiry, SQL, constraint name, or driver text.
    expect(Object.keys(JSON.parse(raw))).toEqual(["code"]);
    for (const leaked of [
      grantId,
      manager.userId,
      subjectUserId,
      "calendar-event",
      "constraint",
      "select ",
      "insert ",
      "ekklesia_core_grant",
      "Error",
      "at ",
    ]) {
      expect(raw, `must not leak ${leaked}`).not.toContain(leaked);
    }
  });

  it("rejects a non-canonical grant id on revoke without ever calling the store", async () => {
    for (const raw of [
      "not-a-uuid",
      "0B36B1B6-9A29-4C4E-9E2D-4C0E4C5E6F70",
      "%200b36b1b6-9a29-4c4e-9e2d-4c0e4c5e6f70",
      "0b36b1b6-9a29-4c4e-9e2d-4c0e4c5e6f7",
      "0b36b1b6-9a29-4c4e-9e2d-4c0e4c5e6f700",
      "0b36b1b69a294c4e9e2d4c0e4c5e6f70",
    ]) {
      const { app, store } = buildApp({});
      const response = await app.request(`/api/v1/grants/${raw}/revoke`, {
        headers: { origin: trustedOrigin },
        method: "POST",
      });

      expect(response.status, `grantId ${raw}`).toBe(400);
      expect(await response.json()).toEqual({ code: "INVALID_REQUEST" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(store.revokeGrant).not.toHaveBeenCalled();
    }
  });

  it("still returns the sanitized 404 for a canonical but unknown grant id", async () => {
    const store = fakeStore({
      revokeGrant: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_NOT_FOUND")),
    });
    const { app } = buildApp({ store });

    const response = await app.request(`/api/v1/grants/${grantId}/revoke`, {
      headers: { origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });
    expect(store.revokeGrant).toHaveBeenCalled();
  });
});

describe("explicit-grant listing pagination", () => {
  function grantAt(index: number, iso: string) {
    return {
      createdAt: new Date(iso),
      id: parseGrantId(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
      permission: registeredPermission,
      sourceKind: "explicit" as const,
      userId: subjectUserId,
    };
  }

  it("applies the default limit of 50 and accepts the 1 and 100 boundaries", async () => {
    for (const [query, expected] of [
      ["", 50],
      ["&limit=1", 1],
      ["&limit=50", 50],
      ["&limit=100", 100],
    ] as const) {
      const { app, store } = buildApp({});
      const response = await app.request(`/api/v1/grants?userId=${subjectUserId}${query}`);

      expect(response.status, query).toBe(200);
      expect(store.listGrantsForUser).toHaveBeenCalledWith(subjectUserId, {
        limit: expected,
        sourceKind: "explicit",
      });
    }
  });

  it("rejects every non-canonical or out-of-range limit before any store work", async () => {
    for (const limit of [
      "0",
      "101",
      "-1",
      "+5",
      "1.0",
      "1.5",
      "01",
      "005",
      " 5",
      "5 ",
      "1e2",
      "",
      "abc",
      "0x10",
      "Infinity",
      "NaN",
    ]) {
      const { app, store } = buildApp({});
      const response = await app.request(
        `/api/v1/grants?userId=${subjectUserId}&limit=${encodeURIComponent(limit)}`,
      );

      expect(response.status, `limit ${JSON.stringify(limit)}`).toBe(400);
      expect(await response.json()).toEqual({ code: "INVALID_REQUEST" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(store.listGrantsForUser).not.toHaveBeenCalled();
    }
  });

  it("rejects unknown and duplicated query keys", async () => {
    for (const query of [
      `userId=${subjectUserId}&sort=asc`,
      `userId=${subjectUserId}&offset=10`,
      `userId=${subjectUserId}&sourceKind=relationship`,
      `userId=${subjectUserId}&userId=${subjectUserId}`,
      `userId=${subjectUserId}&limit=5&limit=6`,
      `userId=${subjectUserId}&cursor=a&cursor=b`,
      `userId=${subjectUserId}&cursor=`,
    ]) {
      const { app, store } = buildApp({});
      const response = await app.request(`/api/v1/grants?${query}`);

      expect(response.status, query).toBe(400);
      expect(store.listGrantsForUser).not.toHaveBeenCalled();
    }
  });

  it("emits a cursor only when another page exists, and traverses without duplicates or omissions", async () => {
    // Three rows sharing one `created_at`, which is exactly the case a timestamp-only keyset
    // boundary would skip or repeat.
    const sameInstant = "2026-01-01T00:00:00.000Z";
    const all = [grantAt(3, sameInstant), grantAt(2, sameInstant), grantAt(1, sameInstant)];

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const store = fakeStore({
        listGrantsForUser: vi.fn().mockImplementation((_userId, listOptions) => {
          const startIndex =
            listOptions.after === undefined
              ? 0
              : all.findIndex((grant) => grant.id === listOptions.after.id) + 1;
          const slice = all.slice(startIndex, startIndex + listOptions.limit);
          const more = startIndex + listOptions.limit < all.length;
          const last = slice.at(-1);
          return Promise.resolve({
            grants: slice,
            ...(more && last ? { nextBoundary: { createdAt: last.createdAt, id: last.id } } : {}),
          });
        }),
      });
      const { app } = buildApp({ store });
      const url: string = `/api/v1/grants?userId=${subjectUserId}&limit=1${
        cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`
      }`;
      const response = await app.request(url);
      const body = (await response.json()) as {
        grants: { id: string }[];
        nextCursor: string | null;
      };

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(body.grants).toHaveLength(1);
      seen.push(body.grants[0]?.id as string);
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);

    expect(pages).toBe(3);
    expect(seen).toEqual(all.map((grant) => grant.id));
    expect(new Set(seen).size).toBe(3);
    // The final page ends the traversal explicitly.
    expect(cursor).toBeNull();
  });

  it("refuses a cursor issued for a different subject, and every malformed encoding", async () => {
    const boundary = { createdAt: new Date("2026-01-01T00:00:00.000Z"), id: grantId };
    const store = fakeStore({
      listGrantsForUser: vi.fn().mockResolvedValue({
        grants: [grantAt(1, boundary.createdAt.toISOString())],
        nextBoundary: boundary,
      }),
    });
    const { app: issuingApp } = buildApp({ store });
    const issued = (await (
      await issuingApp.request(`/api/v1/grants?userId=${subjectUserId}&limit=1`)
    ).json()) as { nextCursor: string };
    expect(issued.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/u);

    const encode = (payload: unknown) =>
      Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const canonical = {
      g: grantId,
      t: "2026-01-01T00:00:00.000Z",
      u: subjectUserId,
      v: 1,
    };

    for (const [label, cursor] of [
      // A cursor minted for a different subject must not be replayable against this one.
      ["other subject", encode({ ...canonical, u: "someone_else_1" })],
      ["wrong version", encode({ ...canonical, v: 2 })],
      ["extra field", encode({ ...canonical, extra: "x" })],
      ["missing field", encode({ g: canonical.g, t: canonical.t, u: canonical.u })],
      ["invalid timestamp", encode({ ...canonical, t: "2026-01-01" })],
      ["non-canonical timestamp", encode({ ...canonical, t: "2026-01-01T00:00:00Z" })],
      ["invalid grant id", encode({ ...canonical, g: "not-a-uuid" })],
      ["array payload", encode([canonical])],
      ["not json", Buffer.from("nonsense", "utf8").toString("base64url")],
      ["padded base64", `${Buffer.from(JSON.stringify(canonical), "utf8").toString("base64")}`],
      ["malformed base64url", "!!!not-base64!!!"],
      ["trailing data", `${encode(canonical)}AA`],
    ] as const) {
      const { app, store: pagedStore } = buildApp({});
      const response = await app.request(
        `/api/v1/grants?userId=${subjectUserId}&cursor=${encodeURIComponent(cursor)}`,
      );
      const raw = await response.text();

      expect(response.status, label).toBe(400);
      expect(JSON.parse(raw)).toEqual({ code: "INVALID_REQUEST" });
      // A rejected cursor reveals nothing it decoded, and does zero store/database work.
      expect(raw).not.toContain(grantId);
      expect(raw).not.toContain("someone_else_1");
      expect(pagedStore.listGrantsForUser).not.toHaveBeenCalled();
    }

    // The cursor the API itself issued is accepted.
    const { app: acceptingApp, store: acceptingStore } = buildApp({});
    const accepted = await acceptingApp.request(
      `/api/v1/grants?userId=${subjectUserId}&cursor=${encodeURIComponent(issued.nextCursor)}`,
    );
    expect(accepted.status).toBe(200);
    expect(acceptingStore.listGrantsForUser).toHaveBeenCalledWith(subjectUserId, {
      after: boundary,
      limit: 50,
      sourceKind: "explicit",
    });
  });
});

describe("ADR 0076 §6 in the grant routes (ADR 0091)", () => {
  const refusing = (
    reason:
      | "not-permitted"
      | "not-held"
      | "held-too-briefly"
      | "administrative-scoped"
      | "not-peer",
    permission?: string,
  ): Omit<DelegationAuthority, "reach"> => {
    const decision = Object.freeze({
      allowed: false as const,
      reason,
      ...(permission === undefined ? {} : { permission: parsePermissionId(permission) }),
    });
    return {
      expandRole: vi.fn().mockResolvedValue(decision),
      grant: vi.fn().mockResolvedValue(decision),
      revoke: vi.fn().mockResolvedValue(decision),
    };
  };
  const allowing = (): Omit<DelegationAuthority, "reach"> => ({
    expandRole: vi.fn().mockResolvedValue({ allowed: true }),
    grant: vi.fn().mockResolvedValue({ allowed: true }),
    revoke: vi.fn().mockResolvedValue({ allowed: true }),
  });
  const createBody = (expiresAt?: string) =>
    JSON.stringify({
      permission: registeredPermission,
      subjectUserId,
      ...(expiresAt === undefined ? {} : { expiresAt }),
    });

  it("asks the granting rule with grants.manage, the permission, unscoped, until the grant's expiry", async () => {
    const delegation = allowing();
    const store = fakeStore({ createGrant: vi.fn().mockResolvedValue(explicitGrant) });
    const { app } = buildApp({ delegation, store });

    const response = await app.request("/api/v1/grants", {
      body: createBody("2099-01-01T00:00:00.000Z"),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(201);
    expect(delegation.grant).toHaveBeenCalledWith(
      expect.objectContaining({
        management: CORE_AUTHORIZATION_GRANTS_MANAGE,
        permissions: [registeredPermission],
        principal: manager,
        scope: null,
        until: new Date("2099-01-01T00:00:00.000Z"),
      }),
    );
  });

  it("refuses a grant the delegator may not give with 403, the reason and permission, and never writes", async () => {
    const delegation = refusing("not-held", registeredPermission);
    const store = fakeStore();
    const { app } = buildApp({ delegation, store });

    const response = await app.request("/api/v1/grants", {
      body: createBody(),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "AUTHORIZATION_DELEGATION_REFUSED",
      permission: registeredPermission,
      reason: "not-held",
    });
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("maps a suspended permission record to 409", async () => {
    const store = fakeStore({
      createGrant: vi
        .fn()
        .mockRejectedValue(new AuthorizationStoreError("AUTHORIZATION_GRANT_PERMISSION_SUSPENDED")),
    });
    const { app } = buildApp({ store });

    const response = await app.request("/api/v1/grants", {
      body: createBody(),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED" });
  });

  it.each([
    ["missing", undefined],
    ["already revoked", { ...explicitGrant, revokedAt: new Date("2026-02-01T00:00:00.000Z") }],
    ["relationship-derived", { ...explicitGrant, sourceKind: "relationship" as const }],
  ])("answers a revoke of a %s grant with the same 404 and never decides or writes", async (_label, grant) => {
    const delegation = allowing();
    const store = fakeStore({ getGrant: vi.fn().mockResolvedValue(grant) });
    const { app } = buildApp({ delegation, store });

    const response = await app.request(`/api/v1/grants/${grantId}/revoke`, {
      headers: { origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });
    expect(delegation.revoke).not.toHaveBeenCalled();
    expect(store.revokeGrant).not.toHaveBeenCalled();
  });

  it("asks the revoking rule with the grant's permission, and refuses a non-peer with 403", async () => {
    const delegation = refusing("not-peer", registeredPermission);
    const store = fakeStore();
    const { app } = buildApp({ delegation, store });

    const response = await app.request(`/api/v1/grants/${grantId}/revoke`, {
      headers: { origin: trustedOrigin },
      method: "POST",
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "AUTHORIZATION_DELEGATION_REFUSED",
      permission: registeredPermission,
      reason: "not-peer",
    });
    expect(delegation.revoke).toHaveBeenCalledWith(
      expect.objectContaining({
        management: CORE_AUTHORIZATION_GRANTS_MANAGE,
        permissions: [registeredPermission],
      }),
    );
    expect(store.revokeGrant).not.toHaveBeenCalled();
  });

  describe("PUT /api/v1/grants/:grantId/expiry", () => {
    const now = () => new Date("2030-01-01T00:00:00.000Z");
    const put = (app: Hono, body: unknown) =>
      app.request(`/api/v1/grants/${grantId}/expiry`, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json", origin: trustedOrigin },
        method: "PUT",
      });
    const bounded = { ...explicitGrant, expiresAt: new Date("2030-06-01T00:00:00.000Z") };

    it.each([
      ["to never", null],
      ["to a later bound", "2031-01-01T00:00:00.000Z"],
    ])("treats an extension %s as granting, until the new expiry", async (_label, expiresAt) => {
      const delegation = allowing();
      const changed = {
        ...bounded,
        ...(expiresAt === null ? { expiresAt: undefined } : { expiresAt: new Date(expiresAt) }),
      };
      const store = fakeStore({
        changeGrantExpiry: vi.fn().mockResolvedValue(changed),
        getGrant: vi.fn().mockResolvedValue(bounded),
      });
      const { app } = buildApp({ delegation, now, store });

      const response = await put(app, { expiresAt });

      expect(response.status).toBe(200);
      expect(delegation.grant).toHaveBeenCalledWith(
        expect.objectContaining({
          management: CORE_AUTHORIZATION_GRANTS_MANAGE,
          permissions: [registeredPermission],
          scope: null,
          until: expiresAt === null ? null : new Date(expiresAt),
        }),
      );
      expect(delegation.revoke).not.toHaveBeenCalled();
      expect(store.changeGrantExpiry).toHaveBeenCalledWith(
        expect.objectContaining({
          actor: { type: "user", userId: manager.userId },
          expiresAt: expiresAt === null ? null : new Date(expiresAt),
          grantId,
          sourceKind: "explicit",
        }),
      );
    });

    it("treats a shortening as revoking", async () => {
      const delegation = allowing();
      const store = fakeStore({
        changeGrantExpiry: vi.fn().mockResolvedValue(bounded),
        getGrant: vi.fn().mockResolvedValue(bounded),
      });
      const { app } = buildApp({ delegation, now, store });

      const response = await put(app, { expiresAt: "2030-03-01T00:00:00.000Z" });

      expect(response.status).toBe(200);
      expect(delegation.revoke).toHaveBeenCalled();
      expect(delegation.grant).not.toHaveBeenCalled();
    });

    it("refuses an extension the delegator holds too briefly, and never writes", async () => {
      const delegation = refusing("held-too-briefly", registeredPermission);
      const store = fakeStore({ getGrant: vi.fn().mockResolvedValue(bounded) });
      const { app } = buildApp({ delegation, now, store });

      const response = await put(app, { expiresAt: null });

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        permission: registeredPermission,
        reason: "held-too-briefly",
      });
      expect(store.changeGrantExpiry).not.toHaveBeenCalled();
    });

    it.each([
      ["a past instant", { expiresAt: "2029-01-01T00:00:00.000Z" }],
      ["a non-canonical instant", { expiresAt: "2031-01-01" }],
      ["an extra field", { expiresAt: null, scope: "x" }],
      ["no field", {}],
    ])("rejects %s with 400 before any lookup", async (_label, body) => {
      const store = fakeStore();
      const { app } = buildApp({ now, store });

      const response = await put(app, body);

      expect(response.status).toBe(400);
      expect(store.getGrant).not.toHaveBeenCalled();
    });

    it("denies a caller without grants.manage before reading the body", async () => {
      const store = fakeStore();
      const { app } = buildApp({ allowed: false, now, store });

      const response = await put(app, { expiresAt: null });

      expect(response.status).toBe(403);
      expect(store.getGrant).not.toHaveBeenCalled();
    });
  });
});

describe("a §6 decision that cannot read access (ADR 0091 §2)", () => {
  it.each([
    ["creating", "POST", "/api/v1/grants", { permission: registeredPermission, subjectUserId }],
    ["revoking", "POST", `/api/v1/grants/${grantId}/revoke`, undefined],
    ["changing an expiry", "PUT", `/api/v1/grants/${grantId}/expiry`, { expiresAt: null }],
  ])("answers %s with a sanitized 503, never a refusal, and writes nothing", async (_label, method, path, body) => {
    const failing = (): Promise<never> => Promise.reject(new AuthorizationEvaluationError());
    const store = fakeStore();
    const { app } = buildApp({
      delegation: { expandRole: failing, grant: failing, revoke: failing },
      store,
    });

    const response = await app.request(path, {
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method,
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_EVALUATION_FAILED" });
    expect(store.createGrant).not.toHaveBeenCalled();
    expect(store.revokeGrant).not.toHaveBeenCalled();
    expect(store.changeGrantExpiry).not.toHaveBeenCalled();
  });
});

describe("a suspended permission (ADR 0091 §5)", () => {
  const suspended = (): Omit<DelegationAuthority, "reach"> => {
    const decision = Object.freeze({
      allowed: false as const,
      permission: registeredPermission,
      reason: "suspended" as const,
    });
    return {
      expandRole: vi.fn().mockResolvedValue(decision),
      grant: vi.fn().mockResolvedValue(decision),
      revoke: vi.fn().mockResolvedValue(decision),
    };
  };

  it("answers a §6 decision about a suspended permission with 409, naming it, and writes nothing", async () => {
    const store = fakeStore();
    const { app } = buildApp({ delegation: suspended(), store });

    const created = await app.request("/api/v1/grants", {
      body: JSON.stringify({ permission: registeredPermission, subjectUserId }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "POST",
    });
    const extended = await app.request(`/api/v1/grants/${grantId}/expiry`, {
      body: JSON.stringify({ expiresAt: null }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "PUT",
    });

    for (const response of [created, extended]) {
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
        permission: registeredPermission,
      });
    }
    expect(store.createGrant).not.toHaveBeenCalled();
    expect(store.changeGrantExpiry).not.toHaveBeenCalled();
  });

  it("answers the store's own refusal, which an owner reaches, with the same 409", async () => {
    const refusal = new AuthorizationStoreError(
      "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
      registeredPermission,
    );
    const store = fakeStore({ changeGrantExpiry: vi.fn().mockRejectedValue(refusal) });
    const { app } = buildApp({ store });

    const response = await app.request(`/api/v1/grants/${grantId}/expiry`, {
      body: JSON.stringify({ expiresAt: null }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method: "PUT",
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      code: "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
      permission: registeredPermission,
    });
  });
});

describe("a grant's subject, read from the body's own bytes through the Node server (ADR 0100, step 273a)", () => {
  // `c.req.json()` put U+FFFD in place of an invalid byte, so a body naming `a<0xFF>b` created a
  // grant for the Account `a<U+FFFD>b`. Each body is sent as exact bytes; nothing re-encodes it.
  const send = (store: AuthorizationStore, ...subject: (string | readonly number[])[]) =>
    sendRawBody(buildApp({ store }).app.fetch, {
      body: bodyBytes(
        `{"permission":"${registeredPermission}","subjectUserId":"`,
        ...subject,
        '"}',
      ),
      headers: { origin: trustedOrigin },
      path: "/api/v1/grants",
    });
  const creatingStore = () =>
    fakeStore({
      createGrant: vi.fn(async (input: { readonly userId: string }) => ({
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        id: grantId,
        permission: registeredPermission,
        sourceKind: "explicit" as const,
        userId: input.userId,
      })) as never,
    });

  it("refuses a body that isn't valid UTF-8, with the existing sanitized 400, before any store call", async () => {
    for (const invalid of [
      [0xff], // never valid
      [0xc3], // a truncated sequence (the closing quote follows)
      [0xc0, 0xaf], // an overlong "/"
      [0xed, 0xa0, 0x80], // an encoded surrogate
      [0xf4, 0x90, 0x80, 0x80], // above U+10FFFF
    ]) {
      const store = creatingStore();
      const response = await send(store, "a", invalid, "b");
      expect(response.status, JSON.stringify(invalid)).toBe(400);
      expect(JSON.parse(response.text)).toEqual({ code: "INVALID_REQUEST" });
      expect(store.createGrant).not.toHaveBeenCalled();
    }
  });

  it("keeps legitimately encoded Unicode exactly, U+FFFD typed or escaped included", async () => {
    for (const [subject, expected] of [
      ["caf\u00e9", "café"],
      ["café", "café"],
      [[0xf0, 0x9f, 0x98, 0x80], String.fromCodePoint(0x1f600)],
      [[0x61, 0xef, 0xbf, 0xbd, 0x62], `a${String.fromCharCode(0xfffd)}b`],
      ["a\ufffdb", `a${String.fromCharCode(0xfffd)}b`],
    ] as const) {
      const store = creatingStore();
      const response = await send(store, subject);
      expect(response.status, expected).toBe(201);
      expect(store.createGrant).toHaveBeenCalledWith(expect.objectContaining({ userId: expected }));
    }
  });

  it("still drops one leading byte-order mark, as before, and still refuses a body over the limit", async () => {
    const store = creatingStore();
    const marked = await sendRawBody(buildApp({ store }).app.fetch, {
      body: bodyBytes(
        [0xef, 0xbb, 0xbf],
        JSON.stringify({ permission: registeredPermission, subjectUserId }),
      ),
      headers: { origin: trustedOrigin },
      path: "/api/v1/grants",
    });
    expect(marked.status).toBe(201);
    expect(store.createGrant).toHaveBeenCalledWith(
      expect.objectContaining({ userId: subjectUserId }),
    );

    const over = await sendRawBody(buildApp({ store: creatingStore() }).app.fetch, {
      body: bodyBytes(
        `{"permission":"${registeredPermission}","subjectUserId":"${subjectUserId}","pad":"`,
        "x".repeat(CORE_MUTATION_MAX_BODY_BYTES),
        '"}',
      ),
      headers: { origin: trustedOrigin },
      path: "/api/v1/grants",
    });
    expect(over.status).toBe(413);
  });

  it("still checks the origin first: an untrusted origin is refused before the body is read", async () => {
    const store = creatingStore();
    const response = await sendRawBody(buildApp({ store }).app.fetch, {
      body: bodyBytes(`{"permission":"${registeredPermission}","subjectUserId":"a`, [0xff], '"}'),
      headers: { origin: untrustedOrigin },
      path: "/api/v1/grants",
    });
    expect(response.status).toBe(403);
    expect(JSON.parse(response.text)).toEqual({ code: "UNTRUSTED_ORIGIN" });
  });
});
