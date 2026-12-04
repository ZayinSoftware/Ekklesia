import {
  createAuthenticatedPrincipal,
  parseEkklesiaUserId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "@ekklesia/core/audit";
import {
  AuthorizationEvaluationError,
  type AuthorizeRequest,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  CORE_PERMISSION_REGISTRY,
  type DelegationAuthority,
  type DelegationDecision,
  type RoleAssignmentRecord,
  type RoleRecord,
  type RoleStore,
  RoleStoreError,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createRoleRoutes } from "../src/role-routes.js";
import { NO_SCOPE_DIRECTORY_ACCESS } from "../src/scope-directory-access.js";
import { evaluatorFrom, reachingByEvaluator } from "./support/authorization-facts.js";
import { bodyBytes, sendRawBody } from "./support/raw-request.js";

/**
 * Role and assignment administration (ADR 0076 §6, ADR 0091), with a fake store and a fake §6
 * authority: these prove what each route asks the rules and what it does with the answer. The rules
 * themselves are `core/tests/authorization-delegation.test.ts`; over HTTP against PostgreSQL, the
 * "role administration" scenarios in `auth-audit.integration.ts`.
 */

const trustedOrigin = "https://dashboard.example.test";
const manager = createAuthenticatedPrincipal("manager_1");
const subject = parseEkklesiaUserId("subject_1");
const NOW = new Date("2030-01-01T00:00:00.000Z");
const roleId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const assignmentId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const peopleRead = parsePermissionId("people.read");

const ROLE: RoleRecord = Object.freeze({
  createdAt: new Date("2029-01-01T00:00:00.000Z"),
  description: "",
  id: roleId,
  name: "Youth leaders",
  permissions: [CORE_AUTHORIZATION_GRANTS_MANAGE, peopleRead],
  updatedAt: new Date("2029-01-01T00:00:00.000Z"),
});

const ASSIGNMENT: RoleAssignmentRecord = Object.freeze({
  createdAt: new Date("2029-01-01T00:00:00.000Z"),
  expiresAt: new Date("2030-06-01T00:00:00.000Z"),
  id: assignmentId,
  roleId,
  userId: subject,
});

function fakeRoles(overrides: Partial<RoleStore> = {}): RoleStore {
  return {
    addRolePermission: vi.fn().mockResolvedValue(ROLE),
    archiveRole: vi.fn().mockResolvedValue({ ...ROLE, archivedAt: NOW }),
    assignRole: vi.fn().mockResolvedValue(ASSIGNMENT),
    changeAssignmentExpiry: vi.fn().mockResolvedValue(ASSIGNMENT),
    changeRoleScopeType: vi.fn().mockResolvedValue(ROLE),
    createRole: vi.fn().mockResolvedValue(ROLE),
    describeRole: vi.fn().mockResolvedValue(ROLE),
    getAssignment: vi.fn().mockResolvedValue(ASSIGNMENT),
    getRole: vi.fn().mockResolvedValue(ROLE),
    listAssignmentsForUser: vi.fn().mockResolvedValue({ assignments: [ASSIGNMENT] }),
    listRoles: vi.fn().mockResolvedValue([ROLE]),
    removeRolePermission: vi.fn().mockResolvedValue(ROLE),
    renameRole: vi.fn().mockResolvedValue(ROLE),
    revokeAssignment: vi.fn().mockResolvedValue(undefined),
    unarchiveRole: vi.fn().mockResolvedValue(ROLE),
    ...overrides,
  } as RoleStore;
}

function delegationAnswering(decision: DelegationDecision) {
  return {
    expandRole: vi.fn().mockResolvedValue(decision),
    grant: vi.fn().mockResolvedValue(decision),
    reach: vi.fn().mockResolvedValue({ kind: "all" }),
    revoke: vi.fn().mockResolvedValue(decision),
  } satisfies DelegationAuthority;
}

function build(
  options: {
    readonly holds?: readonly string[];
    readonly roles?: RoleStore;
    readonly delegation?: Omit<DelegationAuthority, "reach">;
  } = {},
) {
  const holds = new Set(
    options.holds ?? [CORE_AUTHORIZATION_ROLES_MANAGE, CORE_AUTHORIZATION_ROLES_ASSIGN],
  );
  const authorize = vi.fn(async (request: AuthorizeRequest) => ({
    allowed: holds.has(request.permission as string),
  }));
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: vi.fn(),
    resolvePrincipal: vi.fn().mockResolvedValue(manager),
  };
  const roles = options.roles ?? fakeRoles();
  const delegation = reachingByEvaluator(
    options.delegation ?? delegationAnswering({ allowed: true }),
    { authorize },
  );
  // Every refusal must be a record the writer accepts: an invalid one would be lost after the
  // response, so it is built here exactly as the boundary recorder builds it.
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
    createRoleRoutes({
      audit: { recorder },
      delegation,
      evaluator: evaluatorFrom({ authorize }),
      now: () => NOW,
      registry: CORE_PERMISSION_REGISTRY,
      roles,
      runtime,
      trustedOrigins: new Set([trustedOrigin]),
    }),
  );
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        origin: trustedOrigin,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { app, authorize, delegation, recorder, roles, send };
}

const refusal = (reason: "not-permitted" | "not-held" | "held-too-briefly" | "not-peer") =>
  Object.freeze({ allowed: false as const, permission: peopleRead, reason });

describe("reading roles", () => {
  it.each([
    ["roles.manage", [CORE_AUTHORIZATION_ROLES_MANAGE]],
    ["roles.assign", [CORE_AUTHORIZATION_ROLES_ASSIGN]],
  ])("lets a holder of %s list and read roles", async (_label, holds) => {
    const { app, roles } = build({ holds });

    const list = await app.request("/api/v1/roles");
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("no-store");
    expect(await list.json()).toEqual({
      roles: [
        {
          archivedAt: null,
          createdAt: "2029-01-01T00:00:00.000Z",
          description: "",
          id: roleId,
          name: "Youth leaders",
          permissions: [CORE_AUTHORIZATION_GRANTS_MANAGE, peopleRead],
          scopeType: null,
          updatedAt: "2029-01-01T00:00:00.000Z",
        },
      ],
    });
    expect(roles.listRoles).toHaveBeenCalledWith({ includeArchived: false });

    const one = await app.request(`/api/v1/roles/${roleId}`);
    expect(one.status).toBe(200);
  });

  it("denies everyone else, even a grants.manage holder, without reading the store", async () => {
    const { app, roles } = build({ holds: [CORE_AUTHORIZATION_GRANTS_MANAGE] });
    expect((await app.request("/api/v1/roles")).status).toBe(403);
    expect((await app.request(`/api/v1/roles/${roleId}`)).status).toBe(403);
    expect(roles.listRoles).not.toHaveBeenCalled();
    expect(roles.getRole).not.toHaveBeenCalled();
  });

  it("validates includeArchived, and answers an unknown or malformed role id with 404", async () => {
    const { app, roles } = build({
      roles: fakeRoles({ getRole: vi.fn().mockResolvedValue(undefined) }),
    });
    expect((await app.request("/api/v1/roles?includeArchived=yes")).status).toBe(400);
    expect((await app.request("/api/v1/roles?includeArchived=true")).status).toBe(200);
    expect(roles.listRoles).toHaveBeenLastCalledWith({ includeArchived: true });
    expect((await app.request(`/api/v1/roles/${roleId}`)).status).toBe(404);
    expect((await app.request("/api/v1/roles/not-a-uuid")).status).toBe(404);
    expect(roles.getRole).toHaveBeenCalledTimes(1);
  });
});

describe("editing roles", () => {
  it("creates a role with roles.manage alone: creating gives nobody anything", async () => {
    const { delegation, roles, send } = build({ holds: [CORE_AUTHORIZATION_ROLES_MANAGE] });

    const response = await send("POST", "/api/v1/roles", {
      description: "Leads the youth group.",
      name: "Youth leaders",
      permissions: [peopleRead],
    });

    expect(response.status).toBe(201);
    expect(roles.createRole).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { type: "user", userId: manager.userId },
        description: "Leads the youth group.",
        name: "Youth leaders",
        permissions: [peopleRead],
      }),
    );
    expect(delegation.grant).not.toHaveBeenCalled();
    expect(delegation.expandRole).not.toHaveBeenCalled();
  });

  it("refuses every role edit without roles.manage, recording the refusal, and roles.assign is not enough", async () => {
    const { recorder, roles, send } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });

    const attempts = [
      send("POST", "/api/v1/roles", { name: "X" }),
      send("PATCH", `/api/v1/roles/${roleId}`, { name: "Y" }),
      send("POST", `/api/v1/roles/${roleId}/permissions`, { permission: peopleRead }),
      send("DELETE", `/api/v1/roles/${roleId}/permissions/${peopleRead}`),
      send("PUT", `/api/v1/roles/${roleId}/scope-type`, { scopeType: null }),
      send("POST", `/api/v1/roles/${roleId}/archive`),
      send("POST", `/api/v1/roles/${roleId}/unarchive`),
    ];
    for (const response of await Promise.all(attempts)) {
      expect(response.status).toBe(403);
    }
    expect(recorder.record).toHaveBeenCalledTimes(attempts.length);
    expect(recorder.record).toHaveBeenCalledWith({
      input: expect.objectContaining({
        action: "role.archive",
        outcome: "refused",
        reasonCode: "not-permitted",
      }),
    });
    // The gate has not read the role: the id the caller named is never recorded as a target.
    for (const [call] of recorder.record.mock.calls) {
      expect(call.input).not.toHaveProperty("targetId");
      expect(() => buildSecurityAuditEnvelope(call.input)).not.toThrow();
    }
    for (const method of Object.values(roles)) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it.each([
    [{}],
    [{ name: 5 }],
    [{ name: "X", extra: true }],
    [{ name: "X", permissions: "people.read" }],
    [{ name: "X", permissions: ["Not A Permission"] }],
  ])("rejects a malformed creation body %j with 400", async (body) => {
    const { roles, send } = build();
    expect((await send("POST", "/api/v1/roles", body)).status).toBe(400);
    expect(roles.createRole).not.toHaveBeenCalled();
  });

  it("renames and describes without asking the §6 rules: they change no access", async () => {
    const { delegation, roles, send } = build();

    const response = await send("PATCH", `/api/v1/roles/${roleId}`, {
      description: "New.",
      name: "Renamed",
    });

    expect(response.status).toBe(200);
    expect(roles.renameRole).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Renamed", roleId }),
    );
    expect(roles.describeRole).toHaveBeenCalledWith(
      expect.objectContaining({ description: "New.", roleId }),
    );
    expect(delegation.revoke).not.toHaveBeenCalled();
    expect(delegation.expandRole).not.toHaveBeenCalled();
  });

  it("asks the expanding rule with what the role gives and what is added", async () => {
    const { delegation, roles, send } = build();

    const response = await send("POST", `/api/v1/roles/${roleId}/permissions`, {
      permission: "people.write",
    });

    expect(response.status).toBe(200);
    expect(delegation.expandRole).toHaveBeenCalledWith({
      added: ["people.write"],
      existing: ROLE.permissions,
      principal: manager,
    });
    expect(roles.addRolePermission).toHaveBeenCalledWith(
      expect.objectContaining({ permission: "people.write", roleId }),
    );
  });

  it("treats an archived role as giving nothing yet, so the whole closure of the addition is checked", async () => {
    const archived = { ...ROLE, archivedAt: NOW };
    const { delegation, send } = build({
      roles: fakeRoles({ getRole: vi.fn().mockResolvedValue(archived) }),
    });

    await send("POST", `/api/v1/roles/${roleId}/permissions`, { permission: "people.write" });

    expect(delegation.expandRole).toHaveBeenCalledWith(
      expect.objectContaining({ added: ["people.write"], existing: [] }),
    );
  });

  it("refuses an expanding edit the editor could not grant, with 403, a record, and no write", async () => {
    const { recorder, roles, send } = build({
      delegation: delegationAnswering(refusal("held-too-briefly")),
    });

    const response = await send("POST", `/api/v1/roles/${roleId}/permissions`, {
      permission: peopleRead,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "AUTHORIZATION_DELEGATION_REFUSED",
      permission: peopleRead,
      reason: "held-too-briefly",
    });
    expect(recorder.record).toHaveBeenCalledWith({
      input: expect.objectContaining({
        action: "role.update",
        outcome: "refused",
        permissionId: peopleRead,
        reasonCode: "held-too-briefly",
        targetId: roleId,
      }),
    });
    expect(roles.addRolePermission).not.toHaveBeenCalled();
  });

  it.each([
    [
      "removing a permission",
      "DELETE",
      `/api/v1/roles/${roleId}/permissions/${peopleRead}`,
      "role.update",
    ],
    ["archiving", "POST", `/api/v1/roles/${roleId}/archive`, "role.archive"],
  ])("treats %s as narrowing: roles.manage and peer for everything the role yields", async (_label, method, path, action) => {
    const allowed = build();
    expect((await allowed.send(method, path)).status).toBe(200);
    expect(allowed.delegation.revoke).toHaveBeenCalledWith({
      management: CORE_AUTHORIZATION_ROLES_MANAGE,
      permissions: ROLE.permissions,
      principal: manager,
      // A role edit is unscoped, and asks no directory (ADR 0095 §4).
      scope: null,
    });

    const refused = build({ delegation: delegationAnswering(refusal("not-peer")) });
    const response = await refused.send(method, path);
    expect(response.status).toBe(403);
    expect(refused.recorder.record).toHaveBeenCalledWith({
      input: expect.objectContaining({ action, reasonCode: "not-peer" }),
    });
    expect(refused.roles.removeRolePermission).not.toHaveBeenCalled();
    expect(refused.roles.archiveRole).not.toHaveBeenCalled();
  });

  it("treats unarchiving as expanding over everything the role gives", async () => {
    const { delegation, roles, send } = build();
    expect((await send("POST", `/api/v1/roles/${roleId}/unarchive`)).status).toBe(200);
    expect(delegation.expandRole).toHaveBeenCalledWith({
      added: ROLE.permissions,
      existing: [],
      principal: manager,
    });
    expect(roles.unarchiveRole).toHaveBeenCalled();
  });

  it("maps the store's codes: unknown 404, conflict 409, invalid 400, anything else a sanitized 503", async () => {
    const failing = (code: string) =>
      build({
        roles: fakeRoles({
          createRole: vi.fn().mockRejectedValue(new RoleStoreError(code as never)),
        }),
      }).send("POST", "/api/v1/roles", { name: "X" });
    expect((await failing("ROLE_NOT_FOUND")).status).toBe(404);
    expect((await failing("ROLE_PERMISSION_NOT_ACTIVE")).status).toBe(409);
    expect((await failing("ROLE_NAME_INVALID")).status).toBe(400);
    const outage = build({
      roles: fakeRoles({
        createRole: vi.fn().mockRejectedValue(new Error("connection refused at 10.0.0.1")),
      }),
    });
    const response = await outage.send("POST", "/api/v1/roles", { name: "X" });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "INTERNAL_ERROR" });
  });

  it("rejects a cross-origin role change before reading anything", async () => {
    const { app, authorize, roles } = build();
    const response = await app.request("/api/v1/roles", {
      body: JSON.stringify({ name: "X" }),
      headers: { "content-type": "application/json", origin: "https://evil.example.test" },
      method: "POST",
    });
    expect(response.status).toBe(403);
    expect(authorize).not.toHaveBeenCalled();
    expect(roles.createRole).not.toHaveBeenCalled();
  });
});

describe("changes by id outside coverage, and to missing assignments (ADR 0095 §5)", () => {
  it("answers both exactly as missing, records each without naming a missing one, and answers the same when recording fails", async () => {
    for (const failing of [false, true]) {
      const outside = build({ delegation: delegationAnswering(refusal("not-permitted")) });
      const absent = build({
        roles: fakeRoles({ getAssignment: vi.fn().mockResolvedValue(undefined) }),
      });
      for (const target of [outside, absent]) {
        if (failing) {
          target.recorder.record.mockImplementation(() => {
            throw new Error("audit store down");
          });
        }
      }
      for (const [method, path, body] of [
        ["POST", `/api/v1/role-assignments/${assignmentId}/revoke`, undefined],
        ["PUT", `/api/v1/role-assignments/${assignmentId}/expiry`, { expiresAt: null }],
      ] as const) {
        const a = await outside.send(method, path, body);
        const b = await absent.send(method, path, body);
        expect(a.status).toBe(404);
        expect(await a.json()).toEqual({ code: "ROLE_ASSIGNMENT_NOT_FOUND" });
        expect(b.status).toBe(404);
        expect(await b.json()).toEqual({ code: "ROLE_ASSIGNMENT_NOT_FOUND" });
        expect([...a.headers.entries()]).toEqual([...b.headers.entries()]);
      }
      expect(outside.roles.revokeAssignment).not.toHaveBeenCalled();
      expect(outside.roles.changeAssignmentExpiry).not.toHaveBeenCalled();
      const outsideRecords = outside.recorder.record.mock.calls.map(([record]) => record.input);
      expect(outsideRecords.map((input) => [input.reasonCode, input.targetId])).toEqual([
        ["not-permitted", assignmentId],
        ["not-permitted", assignmentId],
      ]);
      const absentRecords = absent.recorder.record.mock.calls.map(([record]) => record.input);
      expect(absentRecords.map((input) => input.reasonCode)).toEqual([
        "target-not-found",
        "target-not-found",
      ]);
      for (const input of absentRecords) {
        expect(input).not.toHaveProperty("targetId");
        expect(input).not.toHaveProperty("subjectAccountId");
      }
    }
  });
});

describe("assignments", () => {
  it("labels a page's scoped rows for the viewer, after filtering, and keeps every other field (ADR 0097 §8)", async () => {
    const scoped = { ...ASSIGNMENT, scope: "people.team:youth" } as RoleAssignmentRecord;
    const roles = fakeRoles({
      listAssignmentsForUser: vi.fn().mockResolvedValue({ assignments: [scoped, ASSIGNMENT] }),
    });
    const labels = vi.fn(
      async (_viewer: unknown, asked: readonly string[]) =>
        new Map(asked.map((scope) => [scope, { kind: "shown" as const, label: "Youth" }])),
    );
    const app = new Hono();
    app.route(
      "/",
      createRoleRoutes({
        delegation: {
          ...delegationAnswering({ allowed: true }),
          reach: vi.fn().mockResolvedValue({
            kind: "scopes",
            scopes: ["people.team:youth", "people.team:boys"],
          }),
        },
        evaluator: evaluatorFrom({ authorize: vi.fn(async () => ({ allowed: true })) }),
        now: () => NOW,
        registry: CORE_PERMISSION_REGISTRY,
        roles,
        runtime: {
          handleAuthRequest: vi.fn(),
          resolvePrincipal: vi.fn().mockResolvedValue(manager),
        },
        scopes: {
          begin: () => ({
            ...NO_SCOPE_DIRECTORY_ACCESS.begin(),
            labels: labels as never,
          }),
        },
        trustedOrigins: new Set([trustedOrigin]),
      }),
    );
    const response = await app.request(`/api/v1/role-assignments?userId=${subject}&limit=10`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { assignments: Record<string, unknown>[] };
    expect(body.assignments[0]).toEqual({
      createdAt: "2029-01-01T00:00:00.000Z",
      expiresAt: "2030-06-01T00:00:00.000Z",
      id: assignmentId,
      revokedAt: null,
      roleId,
      scope: "people.team:youth",
      scopeLabel: "Youth",
      userId: subject,
    });
    // The unscoped row is unchanged, with no label.
    expect(body.assignments[1]).not.toHaveProperty("scopeLabel");
    // Only after the covered page was read: labels asked about its own scoped rows, for the viewer,
    // never the boys' team, which is covered but has no row on this page.
    expect(labels).toHaveBeenCalledTimes(1);
    expect(labels).toHaveBeenCalledWith(manager, ["people.team:youth"]);
    expect(roles.listAssignmentsForUser).toHaveBeenCalledWith(
      subject,
      expect.objectContaining({
        scopes: expect.arrayContaining(["people.team:youth", "people.team:boys"]),
      }),
    );
  });

  it("answers a scoped assigner whose coverage cannot be known with one 503, reading no assignment (ADR 0095 §5)", async () => {
    const roles = fakeRoles();
    const app = new Hono();
    app.route(
      "/",
      createRoleRoutes({
        delegation: {
          ...delegationAnswering({ allowed: true }),
          reach: vi.fn().mockResolvedValue({ kind: "scopes", scopes: ["people.team:youth"] }),
        },
        evaluator: evaluatorFrom({ authorize: vi.fn(async () => ({ allowed: true })) }),
        now: () => NOW,
        registry: CORE_PERMISSION_REGISTRY,
        roles,
        runtime: {
          handleAuthRequest: vi.fn(),
          resolvePrincipal: vi.fn().mockResolvedValue(manager),
        },
        scopes: {
          begin: () => ({
            ...NO_SCOPE_DIRECTORY_ACCESS.begin(),
            covering: async () => ({ available: false as const }),
          }),
        },
        trustedOrigins: new Set([trustedOrigin]),
      }),
    );
    const answers = [];
    for (const userId of [subject, "someone_else", "00000000-0000-4000-8000-0000000000ff"]) {
      const response = await app.request(`/api/v1/role-assignments?userId=${userId}&limit=10`);
      answers.push({
        body: await response.json(),
        headers: [...response.headers.entries()],
        status: response.status,
      });
    }
    expect(answers[0]).toEqual({
      body: { code: "SCOPE_COVERAGE_UNAVAILABLE" },
      headers: expect.arrayContaining([["cache-control", "no-store"]]),
      status: 503,
    });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(roles.listAssignmentsForUser).not.toHaveBeenCalled();
  });

  it("lists one Account's assignments with roles.assign, paged", async () => {
    const { app, roles } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });

    const response = await app.request(`/api/v1/role-assignments?userId=${subject}&limit=10`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      assignments: [
        {
          createdAt: "2029-01-01T00:00:00.000Z",
          expiresAt: "2030-06-01T00:00:00.000Z",
          id: assignmentId,
          revokedAt: null,
          roleId,
          scope: null,
          userId: subject,
        },
      ],
      nextCursor: null,
    });
    expect(roles.listAssignmentsForUser).toHaveBeenCalledWith(subject, { limit: 10 });
  });

  it("lists exactly the Account named, plain as itself or any other encoded (ADR 0100 §8, step 273c)", async () => {
    for (const [query, code] of [
      ["userId=a%FFb", "ACCOUNT_REFERENCE_NOT_PLAIN"],
      ["userId=a%2Fb", "ACCOUNT_REFERENCE_NOT_PLAIN"],
      ["userId=%C2%A0u_x", "ACCOUNT_REFERENCE_NOT_PLAIN"],
      ["userId=a&userId=b", "INVALID_REQUEST"],
      // This listing ignores other keys, but never two Account references (ADR 0100 §8).
      ["userId=a&encodedUserId=Lg", "INVALID_REQUEST"],
      ["encodedUserId=Lg&encodedUserId=Lg", "INVALID_REQUEST"],
      ["user%49d=a", "INVALID_REQUEST"],
      ["encodedUserId=TGc", "INVALID_REQUEST"],
      ["encodedUserId=Lh", "INVALID_REQUEST"],
      ["encodedUserId=AA", "INVALID_REQUEST"],
    ] as const) {
      const { app, roles } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });
      const response = await app.request(`/api/v1/role-assignments?${query}&limit=10`);
      expect(response.status, query).toBe(400);
      expect(await response.json(), query).toEqual({ code });
      expect(roles.listAssignmentsForUser).not.toHaveBeenCalled();
    }
    for (const [query, exact] of [
      ["userId=u_x", "u_x"],
      ["encodedUserId=YS9i", "a/b"],
      ["encodedUserId=wqB1X3g", `${String.fromCodePoint(0xa0)}u_x`],
      ["encodedUserId=Lg", "."],
      ["other=1&encodedUserId=Okxn", ":Lg"],
    ] as const) {
      const { app, roles } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });
      const response = await app.request(`/api/v1/role-assignments?${query}&limit=10`);
      expect(response.status, query).toBe(200);
      expect(roles.listAssignmentsForUser).toHaveBeenCalledWith(exact, { limit: 10 });
    }
  });

  it("denies listing to roles.manage alone, and rejects a bad query", async () => {
    expect(
      (
        await build({ holds: [CORE_AUTHORIZATION_ROLES_MANAGE] }).app.request(
          `/api/v1/role-assignments?userId=${subject}`,
        )
      ).status,
    ).toBe(403);
    const { app } = build();
    for (const query of ["", `?userId=${subject}&limit=0`, `?userId=${subject}&cursor=zzz`]) {
      expect((await app.request(`/api/v1/role-assignments${query}`)).status).toBe(400);
    }
  });

  it("asks the granting rule with roles.assign, the role's permissions, the scope, and the expiry", async () => {
    const { delegation, roles, send } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });

    const response = await send("POST", "/api/v1/role-assignments", {
      expiresAt: "2030-03-01T00:00:00.000Z",
      roleId,
      scope: "people.team:youth",
      userId: subject,
    });

    expect(response.status).toBe(201);
    expect(delegation.grant).toHaveBeenCalledWith({
      containment: expect.anything(),
      management: CORE_AUTHORIZATION_ROLES_ASSIGN,
      permissions: ROLE.permissions,
      principal: manager,
      scope: "people.team:youth",
      until: new Date("2030-03-01T00:00:00.000Z"),
    });
    expect(roles.assignRole).toHaveBeenCalledWith(
      expect.objectContaining({
        expiresAt: new Date("2030-03-01T00:00:00.000Z"),
        roleId,
        scope: "people.team:youth",
        userId: subject,
      }),
    );
  });

  it("assigns a role to exactly the Account named, an identifier the old contract trimmed included (ADR 0100, step 273b)", async () => {
    // #273's original report: the role landed on the trimmed Account, with a 201. 273a refused it;
    // 273b assigns exactly the Account named.
    for (const userId of [
      `${String.fromCodePoint(0xa0)}${subject}`,
      `${subject}${String.fromCodePoint(0xfeff)}`,
    ]) {
      const { roles, send } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });
      const response = await send("POST", "/api/v1/role-assignments", { roleId, userId });
      expect(response.status).toBe(201);
      expect(roles.assignRole).toHaveBeenCalledWith(expect.objectContaining({ userId }));
      expect(roles.assignRole).not.toHaveBeenCalledWith(
        expect.objectContaining({ userId: subject }),
      );
    }
  });

  it("refuses to assign a role to a value outside the contract, before the granting rule (ADR 0100)", async () => {
    const { delegation, roles, send } = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });
    for (const userId of [
      `${subject}${String.fromCharCode(0xd800)}`,
      `${subject}${String.fromCharCode(0)}`,
      "",
    ]) {
      const response = await send("POST", "/api/v1/role-assignments", { roleId, userId });
      expect(response.status).toBe(400);
    }
    expect(delegation.grant).not.toHaveBeenCalled();
    expect(roles.assignRole).not.toHaveBeenCalled();
  });

  it("refuses an assignment the assigner could not grant, recording who it was for", async () => {
    const { recorder, roles, send } = build({
      delegation: delegationAnswering(refusal("not-held")),
    });

    const response = await send("POST", "/api/v1/role-assignments", { roleId, userId: subject });

    expect(response.status).toBe(403);
    expect(recorder.record).toHaveBeenCalledWith({
      input: expect.objectContaining({
        action: "role.assign",
        permissionId: peopleRead,
        reasonCode: "not-held",
        subjectAccountId: subject,
      }),
    });
    expect(roles.assignRole).not.toHaveBeenCalled();
  });

  it.each([
    [{ roleId, userId: subject, expiresAt: null }],
    [{ roleId, userId: subject, expiresAt: "2029-01-01T00:00:00.000Z" }],
    [{ roleId: "nope", userId: subject }],
    [{ roleId, userId: subject, extra: 1 }],
    [{ roleId }],
  ])("rejects a malformed assignment %j with 400", async (body) => {
    const { roles, send } = build();
    expect((await send("POST", "/api/v1/role-assignments", body)).status).toBe(400);
    expect(roles.assignRole).not.toHaveBeenCalled();
  });

  it("revokes under the revoking rule, and answers a missing or revoked assignment with 404", async () => {
    const { delegation, roles, send } = build();
    expect((await send("POST", `/api/v1/role-assignments/${assignmentId}/revoke`)).status).toBe(
      200,
    );
    expect(delegation.revoke).toHaveBeenCalledWith({
      containment: expect.anything(),
      management: CORE_AUTHORIZATION_ROLES_ASSIGN,
      permissions: ROLE.permissions,
      principal: manager,
      scope: null,
    });
    expect(roles.revokeAssignment).toHaveBeenCalledWith(expect.objectContaining({ assignmentId }));

    for (const found of [undefined, { ...ASSIGNMENT, revokedAt: NOW }]) {
      const gone = build({ roles: fakeRoles({ getAssignment: vi.fn().mockResolvedValue(found) }) });
      const response = await gone.send("POST", `/api/v1/role-assignments/${assignmentId}/revoke`);
      expect(response.status).toBe(404);
      expect(gone.delegation.revoke).not.toHaveBeenCalled();
    }
  });

  it("refuses a non-peer revocation of administrative access", async () => {
    const { roles, send } = build({ delegation: delegationAnswering(refusal("not-peer")) });
    const response = await send("POST", `/api/v1/role-assignments/${assignmentId}/revoke`);
    expect(response.status).toBe(403);
    expect(roles.revokeAssignment).not.toHaveBeenCalled();
  });

  it.each([
    ["extending to a later bound", "2030-09-01T00:00:00.000Z", "grant"],
    ["extending to never", null, "grant"],
    ["shortening", "2030-02-01T00:00:00.000Z", "revoke"],
  ] as const)("treats %s as %s", async (_label, expiresAt, rule) => {
    const { delegation, roles, send } = build();

    const response = await send("PUT", `/api/v1/role-assignments/${assignmentId}/expiry`, {
      expiresAt,
    });

    expect(response.status).toBe(200);
    if (rule === "grant") {
      expect(delegation.grant).toHaveBeenCalledWith({
        containment: expect.anything(),
        management: CORE_AUTHORIZATION_ROLES_ASSIGN,
        permissions: ROLE.permissions,
        principal: manager,
        scope: null,
        until: expiresAt === null ? null : new Date(expiresAt),
      });
      expect(delegation.revoke).not.toHaveBeenCalled();
    } else {
      expect(delegation.revoke).toHaveBeenCalled();
      expect(delegation.grant).not.toHaveBeenCalled();
    }
    expect(roles.changeAssignmentExpiry).toHaveBeenCalledWith(
      expect.objectContaining({
        assignmentId,
        expiresAt: expiresAt === null ? null : new Date(expiresAt),
      }),
    );
  });

  it("refuses an expiry change the assigner may not make, and never writes", async () => {
    const { recorder, roles, send } = build({
      delegation: delegationAnswering(refusal("held-too-briefly")),
    });
    const response = await send("PUT", `/api/v1/role-assignments/${assignmentId}/expiry`, {
      expiresAt: null,
    });
    expect(response.status).toBe(403);
    expect(recorder.record).toHaveBeenCalledWith({
      input: expect.objectContaining({
        action: "role.assignment.expiry.change",
        reasonCode: "held-too-briefly",
        targetId: assignmentId,
      }),
    });
    expect(roles.changeAssignmentExpiry).not.toHaveBeenCalled();
  });

  it("refuses every assignment change without roles.assign, and roles.manage is not enough", async () => {
    const { recorder, roles, send } = build({ holds: [CORE_AUTHORIZATION_ROLES_MANAGE] });
    for (const response of await Promise.all([
      send("POST", "/api/v1/role-assignments", { roleId, userId: subject }),
      send("POST", `/api/v1/role-assignments/${assignmentId}/revoke`),
      send("PUT", `/api/v1/role-assignments/${assignmentId}/expiry`, { expiresAt: null }),
    ])) {
      expect(response.status).toBe(403);
    }
    expect(roles.getAssignment).not.toHaveBeenCalled();
    expect(roles.assignRole).not.toHaveBeenCalled();
    // Refused at the gate, before the assignment is read: no target is claimed.
    expect(recorder.record).toHaveBeenCalledTimes(3);
    for (const [call] of recorder.record.mock.calls) {
      expect(call.input).toMatchObject({ outcome: "refused", reasonCode: "not-permitted" });
      expect(call.input).not.toHaveProperty("targetId");
      expect(() => buildSecurityAuditEnvelope(call.input)).not.toThrow();
    }
  });
});

describe("a §6 decision that cannot read access (ADR 0091 §2)", () => {
  it("answers with a sanitized 503, never a refusal, records nothing, and writes nothing", async () => {
    const failing = (): Promise<never> => Promise.reject(new AuthorizationEvaluationError());
    const { recorder, roles, send } = build({
      delegation: { expandRole: failing, grant: failing, revoke: failing },
    });

    for (const response of await Promise.all([
      send("POST", `/api/v1/roles/${roleId}/permissions`, { permission: peopleRead }),
      send("POST", `/api/v1/roles/${roleId}/archive`),
      send("POST", "/api/v1/role-assignments", { roleId, userId: subject }),
      send("POST", `/api/v1/role-assignments/${assignmentId}/revoke`),
      send("PUT", `/api/v1/role-assignments/${assignmentId}/expiry`, { expiresAt: null }),
    ])) {
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ code: "AUTHORIZATION_EVALUATION_FAILED" });
    }
    expect(recorder.record).not.toHaveBeenCalled();
    expect(roles.addRolePermission).not.toHaveBeenCalled();
    expect(roles.archiveRole).not.toHaveBeenCalled();
    expect(roles.assignRole).not.toHaveBeenCalled();
    expect(roles.revokeAssignment).not.toHaveBeenCalled();
    expect(roles.changeAssignmentExpiry).not.toHaveBeenCalled();
  });
});

describe("a suspended permission (ADR 0091 §5)", () => {
  const suspended = Object.freeze({
    allowed: false as const,
    permission: peopleRead,
    reason: "suspended" as const,
  });

  it("answers a §6 decision about a suspended permission with the store's 409, unrecorded, and writes nothing", async () => {
    const { recorder, roles, send } = build({ delegation: delegationAnswering(suspended) });

    for (const response of await Promise.all([
      send("POST", "/api/v1/role-assignments", { roleId, userId: subject }),
      send("PUT", `/api/v1/role-assignments/${assignmentId}/expiry`, { expiresAt: null }),
      send("POST", `/api/v1/roles/${roleId}/permissions`, { permission: peopleRead }),
      send("POST", `/api/v1/roles/${roleId}/unarchive`),
    ])) {
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "ROLE_PERMISSION_NOT_ACTIVE",
        permission: peopleRead,
      });
    }
    expect(recorder.record).not.toHaveBeenCalled();
    expect(roles.assignRole).not.toHaveBeenCalled();
    expect(roles.changeAssignmentExpiry).not.toHaveBeenCalled();
    expect(roles.addRolePermission).not.toHaveBeenCalled();
    expect(roles.unarchiveRole).not.toHaveBeenCalled();
  });

  it("answers the store's own refusal, which an owner reaches, with the same 409 naming the permission", async () => {
    const refusing = () =>
      vi.fn().mockRejectedValue(new RoleStoreError("ROLE_PERMISSION_NOT_ACTIVE", peopleRead));
    const { send } = build({
      roles: fakeRoles({
        assignRole: refusing(),
        changeAssignmentExpiry: refusing(),
        unarchiveRole: refusing(),
      }),
    });

    for (const response of await Promise.all([
      send("POST", "/api/v1/role-assignments", { roleId, userId: subject }),
      send("PUT", `/api/v1/role-assignments/${assignmentId}/expiry`, { expiresAt: null }),
      send("POST", `/api/v1/roles/${roleId}/unarchive`),
    ])) {
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "ROLE_PERMISSION_NOT_ACTIVE",
        permission: peopleRead,
      });
    }
  });
});

describe("an assignment's Account, read from the body's own bytes through the Node server (ADR 0100, step 273a)", () => {
  const assignTo = (built: ReturnType<typeof build>, ...userId: (string | readonly number[])[]) =>
    sendRawBody(built.app.fetch, {
      body: bodyBytes(`{"roleId":"${roleId}","userId":"`, ...userId, '"}'),
      headers: { origin: trustedOrigin },
      path: "/api/v1/role-assignments",
    });

  it("refuses an invalid byte, with the existing sanitized 400, before the granting rule or the store", async () => {
    const built = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });
    for (const invalid of [[0xff], [0xc3], [0xed, 0xa0, 0x80]]) {
      const response = await assignTo(built, "a", invalid, "b");
      expect(response.status, JSON.stringify(invalid)).toBe(400);
      expect(JSON.parse(response.text)).toEqual({ code: "INVALID_REQUEST" });
    }
    expect(built.delegation.grant).not.toHaveBeenCalled();
    expect(built.roles.assignRole).not.toHaveBeenCalled();
  });

  it("assigns to exactly the Account the bytes name, U+FFFD typed as itself included", async () => {
    for (const [userId, expected] of [
      ["café", "café"],
      [[0x61, 0xef, 0xbf, 0xbd, 0x62], `a${String.fromCharCode(0xfffd)}b`],
    ] as const) {
      const built = build({ holds: [CORE_AUTHORIZATION_ROLES_ASSIGN] });
      const response = await assignTo(built, userId);
      expect(response.status, expected).toBe(201);
      expect(built.roles.assignRole).toHaveBeenCalledWith(
        expect.objectContaining({ userId: expected }),
      );
    }
  });
});
