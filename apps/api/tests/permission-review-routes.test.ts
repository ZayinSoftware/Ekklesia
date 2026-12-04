import { createAuthenticatedPrincipal } from "@ekklesia/contracts";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "@ekklesia/core/audit";
import {
  type AuthorizeRequest,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  CORE_PERMISSION_REGISTRY,
  type PermissionReview,
  PermissionReviewError,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createPermissionReviewRoutes } from "../src/permission-review-routes.js";
import { evaluatorFrom } from "./support/authorization-facts.js";

/**
 * The administrator's review over HTTP (ADR 0076 §11, ADR 0093), with a fake review: who may read
 * and decide, what reaches the service, and how its failures answer. The facts and the record are
 * `permission-review.integration.ts`.
 */

const trustedOrigin = "https://dashboard.example.test";
const reviewer = createAuthenticatedPrincipal("reviewer_1");
const item = Object.freeze({ kind: "dormant", permission: "people.read", state: "dormant" });

function build(options: { readonly holds?: readonly string[]; review?: PermissionReview } = {}) {
  const holds = new Set(options.holds ?? [CORE_AUTHORIZATION_ROLES_MANAGE]);
  const authorize = vi.fn(async (request: AuthorizeRequest) => ({
    allowed: holds.has(request.permission as string),
  }));
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: vi.fn(),
    resolvePrincipal: vi.fn().mockResolvedValue(reviewer),
  };
  const review =
    options.review ??
    ({
      get: vi.fn().mockResolvedValue(item),
      keepDormant: vi.fn().mockResolvedValue(item),
      list: vi.fn().mockResolvedValue([item]),
    } as unknown as PermissionReview);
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
    createPermissionReviewRoutes({
      audit: { recorder },
      evaluator: evaluatorFrom({ authorize }),
      registry: CORE_PERMISSION_REGISTRY,
      review,
      runtime,
      trustedOrigins: new Set([trustedOrigin]),
    }),
  );
  const keep = (permission = "people.read", body?: string, origin = trustedOrigin) =>
    app.request(`/api/v1/permission-reviews/${permission}/keep-dormant`, {
      ...(body === undefined ? {} : { body }),
      headers: { "content-type": "application/json", origin },
      method: "POST",
    });
  return { app, authorize, keep, recorder, review };
}

describe("reading the review", () => {
  it("lists and reads items for roles.manage, never cached", async () => {
    const { app, review } = build();

    const listed = await app.request("/api/v1/permission-reviews");
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(await listed.json()).toEqual({ items: [item] });

    const one = await app.request("/api/v1/permission-reviews/people.read");
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({ item });
    expect(review.get).toHaveBeenCalledWith("people.read");
  });

  it("denies roles.assign alone and anyone else, without reading", async () => {
    const { app, review } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });
    expect((await app.request("/api/v1/permission-reviews")).status).toBe(403);
    expect((await app.request("/api/v1/permission-reviews/people.read")).status).toBe(403);
    expect(review.list).not.toHaveBeenCalled();
  });

  it("answers an item that does not wait with 404, and a malformed id or a query with 400", async () => {
    const { app } = build({
      review: {
        get: vi.fn().mockResolvedValue(undefined),
        keepDormant: vi.fn(),
        list: vi.fn(),
      } as unknown as PermissionReview,
    });
    expect((await app.request("/api/v1/permission-reviews/people.read")).status).toBe(404);
    expect((await app.request("/api/v1/permission-reviews/Not%20One")).status).toBe(400);
    expect((await app.request("/api/v1/permission-reviews?all=1")).status).toBe(400);
  });

  it("answers a read failure with a sanitized 503", async () => {
    const { app } = build({
      review: {
        get: vi.fn(),
        keepDormant: vi.fn(),
        list: vi.fn().mockRejectedValue(new Error("connection to 10.0.0.1 refused")),
      } as unknown as PermissionReview,
    });
    const response = await app.request("/api/v1/permission-reviews");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("10.0.0.1");
  });
});

describe("keeping a permission dormant", () => {
  it.each([
    [undefined],
    ["{}"],
    ["  "],
  ])("records it for the reviewer, with body %j", async (body) => {
    const { keep, review } = build();
    const response = await keep("people.read", body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ item });
    expect(review.keepDormant).toHaveBeenCalledWith(
      expect.objectContaining({ permission: "people.read", reviewer: reviewer.userId }),
    );
  });

  it.each([
    ['{"reason":"because"}'],
    ["[]"],
    ["not json"],
  ])("takes no free text: refuses body %j with 400", async (body) => {
    const { keep, review } = build();
    expect((await keep("people.read", body)).status).toBe(400);
    expect(review.keepDormant).not.toHaveBeenCalled();
  });

  it.each([
    ["PERMISSION_REVIEW_NOT_FOUND", 404],
    ["PERMISSION_REVIEW_NOT_SUSPENDED", 409],
    ["PERMISSION_REVIEW_FAILED", 503],
  ] as const)("answers %s with %s", async (code, status) => {
    const { keep } = build({
      review: {
        get: vi.fn(),
        keepDormant: vi.fn().mockRejectedValue(new PermissionReviewError(code)),
        list: vi.fn(),
      } as unknown as PermissionReview,
    });
    const response = await keep();
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ code });
  });

  it("refuses a caller without roles.manage, recording the refused attempt", async () => {
    const { keep, recorder, review } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });
    expect((await keep()).status).toBe(403);
    expect(review.keepDormant).not.toHaveBeenCalled();
    expect(recorder.record).toHaveBeenCalledWith({
      input: expect.objectContaining({
        action: "permission.dormant.keep",
        outcome: "refused",
        reasonCode: "not-permitted",
      }),
    });
    // Refused at the gate: the permission named in the path is not read, so it is not the target.
    const call = recorder.record.mock.calls[0]?.[0];
    expect(call?.input).not.toHaveProperty("targetId");
    expect(call?.input).toMatchObject({ permissionId: "people.read" });
    // A record the writer accepts: the route would swallow a rejection, losing the record.
    expect(() => buildSecurityAuditEnvelope(call?.input as SecurityAuditRecordInput)).not.toThrow();
  });

  it("refuses an untrusted origin before anything else", async () => {
    const { authorize, keep, review } = build();
    expect((await keep("people.read", undefined, "https://evil.example.test")).status).toBe(403);
    expect(authorize).not.toHaveBeenCalled();
    expect(review.keepDormant).not.toHaveBeenCalled();
  });
});
