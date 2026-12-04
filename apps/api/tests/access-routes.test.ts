import { createAuthenticatedPrincipal, parseEkklesiaUserId } from "@ekklesia/contracts";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "@ekklesia/core/audit";
import {
  type AccessInspection,
  AccessInspectionError,
  AuthorizationEvaluationError,
  type AuthorizeRequest,
  CORE_ACCOUNT_SELF_MANAGE,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
  CORE_PERMISSION_REGISTRY,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createAccessRoutes } from "../src/access-routes.js";
import { evaluatorFrom } from "./support/authorization-facts.js";

/**
 * Effective access and explanations over HTTP (ADR 0076 §8, ADR 0092), with a fake inspection:
 * these prove who may ask, whose access each route reads, what reaches the service, and how its
 * failures answer. The shaping and the record are `access-inspection.integration.ts`.
 */

const viewer = createAuthenticatedPrincipal("viewer_1");
const subject = parseEkklesiaUserId("subject_1");
const access = Object.freeze({ deactivated: false, permissions: [], userId: subject });
const explanation = Object.freeze({ allowed: false, outcome: "no-source" });

function build(
  options: { readonly holds?: readonly string[]; inspection?: AccessInspection } = {},
) {
  const holds = new Set(
    options.holds ?? [CORE_ACCOUNT_SELF_MANAGE, CORE_AUTHORIZATION_ACCESS_INSPECT],
  );
  const authorize = vi.fn(async (request: AuthorizeRequest) => ({
    allowed: holds.has(request.permission as string),
  }));
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: vi.fn(),
    resolvePrincipal: vi.fn().mockResolvedValue(viewer),
  };
  const inspection =
    options.inspection ??
    ({
      effectiveAccess: vi.fn().mockResolvedValue(access),
      explain: vi.fn().mockResolvedValue(explanation),
    } as unknown as AccessInspection);
  // Every refusal must be a record the writer accepts.
  const recorder = {
    flush: vi.fn(),
    record: vi.fn((record: { readonly input: SecurityAuditRecordInput }) => {
      buildSecurityAuditEnvelope(record.input);
    }),
    stop: vi.fn(),
  };
  const app = new Hono();
  app.route(
    "/",
    createAccessRoutes({
      audit: { recorder },
      evaluator: evaluatorFrom({ authorize }),
      inspection,
      registry: CORE_PERMISSION_REGISTRY,
      runtime,
    }),
  );
  return { app, authorize, inspection, recorder };
}

describe("your own access", () => {
  it("reads the session's own Account, unrecorded and never cached", async () => {
    const { app, inspection, recorder } = build({ holds: [CORE_ACCOUNT_SELF_MANAGE] });

    const response = await app.request("/api/v1/account/access");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ access });
    expect(inspection.effectiveAccess).toHaveBeenCalledWith({
      subject: viewer.userId,
      viewer: viewer.userId,
    });
    expect(recorder.record).not.toHaveBeenCalled();
  });

  it("explains a permission at a scope for the session's own Account", async () => {
    const { app, inspection } = build({ holds: [CORE_ACCOUNT_SELF_MANAGE] });

    const response = await app.request(
      "/api/v1/account/access/explain?permission=people.read&scope=people.team:youth",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ explanation });
    expect(inspection.explain).toHaveBeenCalledWith({
      permission: "people.read",
      scope: "people.team:youth",
      subject: viewer.userId,
      viewer: viewer.userId,
    });
  });

  it.each([
    ["no permission", ""],
    ["a malformed permission", "?permission=Not%20One"],
    ["an empty scope", "?permission=people.read&scope="],
    ["an overlong scope", `?permission=people.read&scope=${"x".repeat(257)}`],
    ["an unknown key", "?permission=people.read&userId=subject_1"],
    ["a repeated key", "?permission=people.read&permission=people.write"],
  ])("rejects %s with 400 before asking", async (_label, query) => {
    const { app, inspection } = build();
    const response = await app.request(`/api/v1/account/access/explain${query}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "INVALID_REQUEST" });
    expect(inspection.explain).not.toHaveBeenCalled();
  });

  it("never takes another Account from the query", async () => {
    const { app, inspection } = build();
    expect((await app.request(`/api/v1/account/access?userId=${subject}`)).status).toBe(400);
    expect(inspection.effectiveAccess).not.toHaveBeenCalled();
  });

  it("denies a caller without core.account.self.manage", async () => {
    const { app, inspection } = build({ holds: [] });
    expect((await app.request("/api/v1/account/access")).status).toBe(403);
    expect(inspection.effectiveAccess).not.toHaveBeenCalled();
  });
});

describe("another Account's access", () => {
  it("passes the inspector, the subject, and the request's audit context to the service", async () => {
    const { app, inspection } = build({ holds: [CORE_AUTHORIZATION_ACCESS_INSPECT] });

    const listed = await app.request(`/api/v1/accounts/${subject}/access`);
    const explained = await app.request(
      `/api/v1/accounts/${subject}/access/explain?permission=people.read`,
    );

    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ access });
    expect(explained.status).toBe(200);
    expect(inspection.effectiveAccess).toHaveBeenCalledWith(
      expect.objectContaining({ audit: expect.any(Object), subject, viewer: viewer.userId }),
    );
    expect(inspection.explain).toHaveBeenCalledWith(
      expect.objectContaining({ permission: "people.read", subject, viewer: viewer.userId }),
    );
  });

  it("inspects exactly the Account named: plain as itself, any other only encoded (ADR 0100 §8, step 273c)", async () => {
    const { app, inspection } = build({ holds: [CORE_AUTHORIZATION_ACCESS_INSPECT] });
    const nbspSubject = `${String.fromCodePoint(0xa0)}${subject}`;
    const subjectNbsp = `${subject}${String.fromCodePoint(0xa0)}`;
    const encoded = (value: string) => Buffer.from(value, "utf8").toString("base64url");
    const access = await app.request(`/api/v1/encoded-accounts/${encoded(nbspSubject)}/access`);
    const explained = await app.request(
      `/api/v1/encoded-accounts/${encoded(subjectNbsp)}/access/explain?permission=people.read`,
    );
    expect(access.status).toBe(200);
    expect(explained.status).toBe(200);
    expect(inspection.effectiveAccess).toHaveBeenCalledWith(
      expect.objectContaining({ subject: nbspSubject }),
    );
    expect(inspection.explain).toHaveBeenCalledWith(
      expect.objectContaining({ subject: subjectNbsp }),
    );
    // An older, non-plain reference is refused unread, with a fixed code, in both views.
    for (const path of [
      `/api/v1/accounts/%C2%A0${subject}/access`,
      `/api/v1/accounts/${subject}%C2%A0/access/explain?permission=people.read`,
    ]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(400);
      expect(await response.json(), path).toEqual({ code: "ACCOUNT_REFERENCE_NOT_PLAIN" });
    }
    // A plain identifier has only its plain URL.
    const twice = await app.request(`/api/v1/encoded-accounts/${encoded(subject)}/access`);
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({ code: "INVALID_REQUEST" });
    expect(inspection.effectiveAccess).toHaveBeenCalledTimes(1);
    expect(inspection.explain).toHaveBeenCalledTimes(1);
    for (const call of [
      ...vi.mocked(inspection.effectiveAccess).mock.calls,
      ...vi.mocked(inspection.explain).mock.calls,
    ]) {
      expect((call[0] as { subject: string }).subject).not.toBe(subject);
    }
  });

  it("refuses an encoded inspector's scope as an inspector's, and lets a viewer explain themselves encoded (ADR 0100 §8)", async () => {
    const { app } = build({ holds: [CORE_AUTHORIZATION_ACCESS_INSPECT] });
    const response = await app.request(
      "/api/v1/encoded-accounts/Lg/access/explain?permission=people.read&scope=people.team:youth",
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "ACCESS_INSPECTION_SCOPE_NOT_ALLOWED" });
  });

  it("refuses a path value outside the contract or not valid UTF-8, before the service (ADR 0100)", async () => {
    const { app, inspection } = build({ holds: [CORE_AUTHORIZATION_ACCESS_INSPECT] });
    for (const path of [
      `/api/v1/accounts/${subject}%FF/access`,
      `/api/v1/accounts/a%00b/access`,
      `/api/v1/accounts/a%ED%A0%80/access/explain?permission=people.read`,
      `/api/v1/accounts/${"a".repeat(129)}/access`,
    ]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(400);
    }
    expect(inspection.effectiveAccess).not.toHaveBeenCalled();
    expect(inspection.explain).not.toHaveBeenCalled();
  });

  it("records a refused inspection with exactly the subject named, read from either form (ADR 0100, steps 273b and 273c)", async () => {
    // Recorded as named, by the Account identifier's own contract (#267, ADR 0099): never another
    // Account, and never the encoded form.
    const { app, recorder } = build({ holds: [CORE_ACCOUNT_SELF_MANAGE] });
    const nbspSubject = `${String.fromCodePoint(0xa0)}${subject}`;
    const encodedNbsp = Buffer.from(nbspSubject, "utf8").toString("base64url");
    const response = await app.request(`/api/v1/encoded-accounts/${encodedNbsp}/access`);
    expect(response.status).toBe(403);
    const call = recorder.record.mock.calls[0]?.[0];
    expect(call?.input).toMatchObject({ subjectAccountId: nbspSubject });
    // Before #267 the writer refused this record. It now records exactly the subject named.
    expect(buildSecurityAuditEnvelope(call?.input as SecurityAuditRecordInput)).toMatchObject({
      action: "access.inspect",
      outcome: "refused",
      subjectAccountId: nbspSubject,
    });
    expect(
      JSON.stringify(buildSecurityAuditEnvelope(call?.input as SecurityAuditRecordInput)),
    ).not.toContain(encodedNbsp);
    // An ASCII identifier that isn't plain is recorded exactly, never as its encoded form.
    const dot = await app.request(
      "/api/v1/encoded-accounts/Lg/access/explain?permission=people.read",
    );
    expect(dot.status).toBe(403);
    const dotCall = recorder.record.mock.calls[1]?.[0];
    expect(dotCall?.input).toMatchObject({ subjectAccountId: "." });
    expect(() =>
      buildSecurityAuditEnvelope(dotCall?.input as SecurityAuditRecordInput),
    ).not.toThrow();
    // An older reference names no subject: it was refused, unread.
    await app.request(`/api/v1/accounts/%C2%A0${subject}/access`);
    expect(recorder.record.mock.calls[2]?.[0].input).not.toHaveProperty("subjectAccountId");
  });

  it("refuses a caller without access.inspect, recording the refused attempt", async () => {
    const { app, inspection, recorder } = build({ holds: [CORE_ACCOUNT_SELF_MANAGE] });

    for (const path of [
      `/api/v1/accounts/${subject}/access`,
      `/api/v1/accounts/${subject}/access/explain?permission=people.read`,
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(403);
      // The gate's one permission, for a signed-in Account (ADR 0097 §10).
      expect(await response.json()).toEqual({
        code: "AUTHORIZATION_DENIED",
        permission: "core.authorization.access.inspect",
      });
    }
    expect(inspection.effectiveAccess).not.toHaveBeenCalled();
    expect(inspection.explain).not.toHaveBeenCalled();
    // Refused at the gate: whether the Account named in the path exists is not established, so it
    // is not recorded as the target; it stays the subject the attempt named.
    for (const [call] of recorder.record.mock.calls) {
      expect(call.input).not.toHaveProperty("targetId");
      expect(call.input).toMatchObject({ subjectAccountId: subject });
      // A record the writer accepts: the route would swallow a rejection, losing the record.
      expect(() => buildSecurityAuditEnvelope(call.input)).not.toThrow();
    }
    expect(recorder.record.mock.calls.map(([call]) => call.input)).toEqual([
      expect.objectContaining({
        action: "access.inspect",
        metadata: { view: "effective-access" },
        outcome: "refused",
        reasonCode: "not-permitted",
      }),
      expect.objectContaining({
        action: "access.inspect",
        metadata: { view: "explanation" },
        outcome: "refused",
      }),
    ]);
  });

  it("refuses an inspector's scope with its own 400, until task 18", async () => {
    const { app, inspection } = build();
    const response = await app.request(
      `/api/v1/accounts/${subject}/access/explain?permission=people.read&scope=people.team:youth`,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "ACCESS_INSPECTION_SCOPE_NOT_ALLOWED" });
    expect(inspection.explain).not.toHaveBeenCalled();
  });

  it("lets an inspector name a scope when the Account inspected is their own", async () => {
    const { app, inspection } = build();
    const response = await app.request(
      `/api/v1/accounts/${viewer.userId}/access/explain?permission=people.read&scope=people.team:youth`,
    );
    expect(response.status).toBe(200);
    expect(inspection.explain).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "people.team:youth", subject: viewer.userId }),
    );
  });

  it.each([
    ["an unknown Account", new AccessInspectionError("ACCESS_INSPECTION_ACCOUNT_NOT_FOUND"), 404],
    [
      "an inspection that cannot be recorded",
      new AccessInspectionError("ACCESS_INSPECTION_NOT_RECORDED"),
      503,
    ],
    ["an evaluation failure", new AuthorizationEvaluationError(), 503],
  ])("answers %s with a sanitized %s and no access data", async (_label, error, status) => {
    const failing = () => vi.fn().mockRejectedValue(error);
    const { app } = build({
      inspection: { effectiveAccess: failing(), explain: failing() } as unknown as AccessInspection,
    });

    for (const path of [
      `/api/v1/accounts/${subject}/access`,
      `/api/v1/accounts/${subject}/access/explain?permission=people.read`,
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ code: (error as { code: string }).code });
    }
  });

  it("answers anything else with a sanitized 503", async () => {
    const leaky = new Error("connection to 10.0.0.1 refused");
    const { app } = build({
      inspection: {
        effectiveAccess: vi.fn().mockRejectedValue(leaky),
        explain: vi.fn(),
      } as unknown as AccessInspection,
    });
    const response = await app.request(`/api/v1/accounts/${subject}/access`);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("10.0.0.1");
  });

  it.each([
    ["the listing", `/api/v1/accounts/${subject}/access`],
    ["an explanation", `/api/v1/accounts/${subject}/access/explain?permission=people.read`],
  ])("refuses a cross-site request for %s before anything, so nothing is recorded", async (_label, path) => {
    const { app, authorize, inspection, recorder } = build();

    const response = await app.request(path, {
      headers: { "sec-fetch-mode": "navigate", "sec-fetch-site": "cross-site" },
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "CROSS_SITE_REQUEST_REFUSED" });
    expect(authorize).not.toHaveBeenCalled();
    expect(inspection.effectiveAccess).not.toHaveBeenCalled();
    expect(inspection.explain).not.toHaveBeenCalled();
    expect(recorder.record).not.toHaveBeenCalled();
  });

  it("answers same-origin, same-site, and metadata-free requests", async () => {
    const { app } = build();
    for (const site of ["same-origin", "same-site", undefined]) {
      const response = await app.request(`/api/v1/accounts/${subject}/access`, {
        headers: site === undefined ? {} : { "sec-fetch-site": site },
      });
      expect(response.status, String(site)).toBe(200);
    }
  });

  it("rejects a malformed Account id or any query on the listing", async () => {
    const { app, inspection } = build();
    expect((await app.request("/api/v1/accounts/a%00b/access")).status).toBe(400);
    expect((await app.request(`/api/v1/accounts/${subject}/access?x=1`)).status).toBe(400);
    expect(inspection.effectiveAccess).not.toHaveBeenCalled();
  });
});
