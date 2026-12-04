import {
  type AuthorizationScope,
  createAuthenticatedPrincipal,
  type EkklesiaUserId,
  type GrantId,
  type PermissionId,
  parseEkklesiaUserId,
  parsePermissionId,
} from "@ekklesia/contracts";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "@ekklesia/core/audit";
import {
  type AuthorizationFacts,
  type AuthorizationGrantFact,
  type AuthorizationPermissionRecordFact,
  type AuthorizationStore,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationEvaluator,
  createDelegationAuthority,
  createPermissionRegistry,
  type GrantRecord,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createGrantsRoutes } from "../src/grants-routes.js";
import {
  NO_SCOPE_DIRECTORY_ACCESS,
  type ScopeDirectoryAccess,
  type ScopeDirectorySession,
  type ScopeLabelOutcome,
} from "../src/scope-directory-access.js";
import { activeRecord } from "./support/authorization-facts.js";

/**
 * A scoped delegate over HTTP (ADR 0095 §4–§6), against the real evaluator and delegation authority
 * over in-memory facts, a directory that says what lies within what, and an in-memory grant store:
 * what a delegate lists is exactly what they may change by id; outside their coverage a grant answers
 * exactly as a missing one, and the attempt is recorded; nothing they do reaches past what they hold.
 */

const trustedOrigin = "https://dashboard.example.test";
const lead = parseEkklesiaUserId("u_lead");
const sam = parseEkklesiaUserId("u_sam");
const P = (id: string): PermissionId => parsePermissionId(id);
const S = (scope: string) => scope as AuthorizationScope;
const NOTES = P("people.notes");
const youth = S("people.team:youth");

const registry = createPermissionRegistry([
  ...CORE_PERMISSION_DECLARATIONS,
  { baseline: "restricted", description: "Notes.", id: NOTES },
]);

/** The youth team holds the girls' and boys' teams. */
const within: Readonly<Record<string, readonly string[]>> = {
  "people.team:boys": [youth],
  "people.team:girls": [youth],
};

/**
 * A hierarchical directory: it confirms containment by the table above, and lists exactly what it
 * confirms (`within`). `unavailable` stands for one that cannot list it all.
 */
function directory(
  confirm = vi.fn(),
  options: {
    readonly unavailable?: boolean;
    readonly labels?: ScopeDirectorySession["labels"];
  } = {},
): ScopeDirectoryAccess {
  confirm.mockImplementation(async (child: string, parents: readonly string[]) =>
    parents.filter((parent) => (within[child] ?? []).includes(parent)),
  );
  return {
    begin: () => ({
      confirm,
      covering: async (parents) =>
        options.unavailable === true
          ? { available: false as const }
          : {
              available: true as const,
              scopes: Object.keys(within)
                .filter((child) =>
                  (within[child] ?? []).some((parent) => parents.includes(S(parent))),
                )
                .sort(),
            },
      labels: options.labels ?? (async () => new Map()),
      mayClaim: (child, parent) => child === "people.team" && parent === "people.team",
    }),
  };
}

let ids = 0;
function fact(
  permission: PermissionId,
  scope: AuthorizationScope | null,
  overrides: Partial<AuthorizationGrantFact> = {},
): AuthorizationGrantFact {
  ids += 1;
  return {
    expiresAt: null,
    id: `fact-${ids}`,
    permissionId: permission,
    revokedAt: null,
    scope,
    sourceKind: "explicit",
    ...overrides,
  };
}

function grantRecord(
  id: string,
  permission: PermissionId,
  scope?: AuthorizationScope,
  expiresAt?: Date,
): GrantRecord {
  return Object.freeze({
    createdAt: new Date(`2026-01-0${(Number(id.slice(-1)) % 9) + 1}T00:00:00.000Z`),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    id: id as GrantId,
    permission,
    ...(scope === undefined ? {} : { scope }),
    sourceKind: "explicit" as const,
    userId: sam,
  });
}

const ending = new Date("2098-01-01T00:00:00.000Z");
const subjectGrants = [
  grantRecord("00000000-0000-4000-8000-000000000001", NOTES, S("people.team:girls"), ending),
  grantRecord("00000000-0000-4000-8000-000000000002", NOTES, S("people.team:adults"), ending),
  grantRecord("00000000-0000-4000-8000-000000000003", NOTES),
  grantRecord("00000000-0000-4000-8000-000000000004", NOTES, youth),
  grantRecord("00000000-0000-4000-8000-000000000005", CORE_AUTHORIZATION_GRANTS_MANAGE, youth),
];
const missing = "00000000-0000-4000-8000-0000000000ff";

function build(
  options: {
    /** The delegate's own sources. */
    readonly holds?: readonly AuthorizationGrantFact[];
    /** The scope types the running modules declare; a removed module's are gone. */
    readonly declared?: ReadonlySet<string>;
    readonly notesState?: AuthorizationPermissionRecordFact["state"];
    readonly scopes?: ScopeDirectoryAccess;
  } = {},
) {
  const holds = options.holds ?? [
    fact(CORE_AUTHORIZATION_GRANTS_MANAGE, youth),
    fact(NOTES, youth),
  ];
  const records = [
    ...CORE_PERMISSION_DECLARATIONS.map((declaration) =>
      activeRecord(declaration.id, declaration.baseline),
    ),
    activeRecord(NOTES, "restricted", {
      approvedScopes: ["people.team"],
      ...(options.notesState === undefined ? {} : { state: options.notesState }),
    }),
    // Another of the module's permissions, approving its scope type: the type stays reviewed while
    // notes is suspended (ADR 0095 §3).
    activeRecord(P("people.roster"), "restricted", { approvedScopes: ["people.team"] }),
  ];
  const facts = {
    readAuthorizationFacts: async (query: { readonly userId: string | null }) =>
      ({
        assignments: [],
        deactivated: false,
        grants: query.userId === lead ? [...holds] : [],
        platformOwner: false,
        records,
      }) satisfies AuthorizationFacts,
  };
  const evaluator = createAuthorizationEvaluator({
    declaredScopeTypes: options.declared ?? new Set(["people.team"]),
    facts,
  });
  const delegation = createDelegationAuthority({ evaluator, facts, registry });
  const store = {
    changeGrantExpiry: vi.fn(async (input: { readonly grantId: string }) =>
      subjectGrants.find((grant) => grant.id === input.grantId),
    ),
    createGrant: vi.fn(async (input: { readonly scope?: AuthorizationScope }) =>
      grantRecord("00000000-0000-4000-8000-000000000009", NOTES, input.scope),
    ),
    getGrant: vi.fn(async (id: string) => subjectGrants.find((grant) => grant.id === id)),
    grantPlatformOwner: vi.fn(),
    hasActiveGrant: vi.fn(),
    isActivePlatformOwner: vi.fn(),
    listGrantsForUser: vi.fn(
      async (_userId: EkklesiaUserId, list: { readonly scopes?: readonly string[] }) => ({
        grants: subjectGrants.filter(
          (grant) =>
            list.scopes === undefined ||
            (grant.scope !== undefined && list.scopes.includes(grant.scope)),
        ),
      }),
    ),
    revokeGrant: vi.fn(async () => undefined),
    revokePlatformOwner: vi.fn(),
  } as unknown as AuthorizationStore;
  const recorder = {
    flush: vi.fn(),
    record: vi.fn((record: { readonly input: SecurityAuditRecordInput }) => {
      buildSecurityAuditEnvelope(record.input);
    }),
    stop: vi.fn(),
  };
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: vi.fn(),
    resolvePrincipal: vi.fn().mockResolvedValue(createAuthenticatedPrincipal(lead)),
  };
  const app = new Hono();
  app.route(
    "/",
    createGrantsRoutes({
      audit: { recorder },
      delegation,
      evaluator,
      registry,
      runtime,
      scopes: options.scopes ?? directory(),
      store,
      trustedOrigins: new Set([trustedOrigin]),
    }),
  );
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      headers: { "content-type": "application/json", origin: trustedOrigin },
      method,
    });
  const listed = async () => {
    const response = await app.request(`/api/v1/grants?userId=${sam}`);
    expect(response.status).toBe(200);
    return ((await response.json()) as { grants: { id: string }[] }).grants.map(
      (grant) => grant.id,
    );
  };
  return { app, listed, recorder, send, store };
}

describe("a scoped delegate's listing (ADR 0095 §5)", () => {
  it("shows only the grants at scopes they cover, filtered in the query", async () => {
    const { listed, store } = build();
    expect(await listed()).toEqual([
      subjectGrants[0]?.id,
      subjectGrants[3]?.id,
      subjectGrants[4]?.id,
    ]);
    // Everything that lies within Youth, whatever Sam holds there.
    expect(store.listGrantsForUser).toHaveBeenCalledWith(
      sam,
      expect.objectContaining({
        scopes: ["people.team:boys", "people.team:girls", "people.team:youth"],
      }),
    );
  });

  it("shows everything to an unscoped delegate, unfiltered", async () => {
    const { listed, store } = build({
      holds: [fact(CORE_AUTHORIZATION_GRANTS_MANAGE, null), fact(NOTES, null)],
    });
    expect(await listed()).toHaveLength(subjectGrants.length);
    expect(store.listGrantsForUser).toHaveBeenCalledWith(
      sam,
      expect.not.objectContaining({ scopes: expect.anything() }),
    );
  });

  it("covers only equal scopes when nothing lies within", async () => {
    const { listed } = build({ scopes: NO_SCOPE_DIRECTORY_ACCESS });
    expect(await listed()).toEqual([subjectGrants[3]?.id, subjectGrants[4]?.id]);
  });

  it("answers that coverage is unavailable, the same whoever is listed, reading nothing about them", async () => {
    const { app, store } = build({ scopes: directory(vi.fn(), { unavailable: true }) });
    const answers = [];
    for (const userId of [sam, "u_nobody", missing]) {
      const response = await app.request(`/api/v1/grants?userId=${userId}`);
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
    expect(store.listGrantsForUser).not.toHaveBeenCalled();
  });
});

describe("scope labels on a listing's rows (ADR 0097 §8)", () => {
  const shownTo = (shown: Readonly<Record<string, string>>) =>
    vi.fn(
      async (_viewer: unknown, asked: readonly AuthorizationScope[]) =>
        new Map<string, ScopeLabelOutcome>(
          asked.map((scope) => [
            scope,
            shown[scope] === undefined
              ? { kind: "hidden" as const }
              : { kind: "shown" as const, label: shown[scope] as string },
          ]),
        ),
    );

  it("labels the page's own rows for the viewer, after coverage filtering, asking about nothing else", async () => {
    const labels = shownTo({ "people.team:girls": "Girls", [youth]: "Youth" });
    const { app } = build({ scopes: directory(vi.fn(), { labels }) });
    const response = await app.request(`/api/v1/grants?userId=${sam}`);
    const body = (await response.json()) as {
      grants: { id: string; scope: string | null; scopeLabel?: string }[];
    };
    expect(body.grants.map((grant) => [grant.scope, grant.scopeLabel])).toEqual([
      ["people.team:girls", "Girls"],
      [youth, "Youth"],
      [youth, "Youth"],
    ]);
    // Asked once, for the viewer, about exactly the page's scopes: never the boys' team (covered,
    // but no row on this page), nor the adults' (outside coverage, never listed).
    expect(labels).toHaveBeenCalledTimes(1);
    const [viewer, asked] = labels.mock.calls[0] ?? [];
    expect(viewer).toEqual(createAuthenticatedPrincipal(lead));
    expect([...(asked ?? [])].sort()).toEqual(["people.team:girls", youth]);
  });

  it("leaves out a label the module hides, keeping the row exactly as before", async () => {
    const { app: plain } = build();
    const before = (await (await plain.request(`/api/v1/grants?userId=${sam}`)).json()) as {
      grants: unknown[];
    };
    const { app } = build({ scopes: directory(vi.fn(), { labels: shownTo({}) }) });
    const after = (await (await app.request(`/api/v1/grants?userId=${sam}`)).json()) as {
      grants: unknown[];
    };
    expect(after).toEqual(before);
  });

  it("never fails a listing when labels fail", async () => {
    const failing = vi.fn(async () => {
      throw new Error("directory down");
    });
    const { app } = build({ scopes: directory(vi.fn(), { labels: failing as never }) });
    const response = await app.request(`/api/v1/grants?userId=${sam}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { grants: Record<string, unknown>[] };
    expect(body.grants).toHaveLength(3);
    for (const grant of body.grants) expect(grant).not.toHaveProperty("scopeLabel");
  });
});

describe("a scoped delegate's changes by id (ADR 0095 §5)", () => {
  it("can change exactly what it can list", async () => {
    const { listed, send } = build();
    const shown = new Set(await listed());
    for (const grant of subjectGrants) {
      const response = await send("POST", `/api/v1/grants/${grant.id}/revoke`);
      expect(response.status !== 404, `${grant.scope ?? "unscoped"} ${grant.permission}`).toBe(
        shown.has(grant.id),
      );
    }
  });

  it("answers outside coverage exactly as a missing grant, recording both attempts without claiming a missing one exists", async () => {
    const { recorder, send, store } = build();
    for (const [path, body] of [
      ["revoke", undefined],
      ["expiry", { expiresAt: null }],
    ] as const) {
      const method = path === "revoke" ? "POST" : "PUT";
      const outside = await send(method, `/api/v1/grants/${subjectGrants[1]?.id}/${path}`, body);
      const unscoped = await send(method, `/api/v1/grants/${subjectGrants[2]?.id}/${path}`, body);
      const absent = await send(method, `/api/v1/grants/${missing}/${path}`, body);
      for (const response of [outside, unscoped]) {
        expect(response.status).toBe(absent.status);
        expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });
        expect([...response.headers.entries()]).toEqual([...absent.headers.entries()]);
      }
      expect(await absent.json()).toEqual({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });
    }
    expect(store.revokeGrant).not.toHaveBeenCalled();
    expect(store.changeGrantExpiry).not.toHaveBeenCalled();
    const recorded = recorder.record.mock.calls.map(([record]) => record.input);
    const missingAttempt = (action: string) => ({
      action,
      actor: { id: lead, kind: "account" },
      client: expect.anything(),
      outcome: "refused",
      reasonCode: "target-not-found",
    });
    expect(recorded).toEqual([
      expect.objectContaining({
        action: "grant.revoke",
        outcome: "refused",
        reasonCode: "not-permitted",
        subjectAccountId: sam,
        targetId: subjectGrants[1]?.id,
      }),
      expect.objectContaining({ action: "grant.revoke", targetId: subjectGrants[2]?.id }),
      // A missing grant: refused, with no target, subject, or permission.
      missingAttempt("grant.revoke"),
      expect.objectContaining({
        action: "grant.expiry.change",
        reasonCode: "not-permitted",
        targetId: subjectGrants[1]?.id,
      }),
      expect.objectContaining({ action: "grant.expiry.change", targetId: subjectGrants[2]?.id }),
      missingAttempt("grant.expiry.change"),
    ]);
    // Nothing the delegate does not cover is named in what they see, or in the record's scope.
    expect(recorded.every((input) => input.scope === undefined)).toBe(true);
  });

  it("answers the same when the refusal cannot be recorded", async () => {
    const failing = build();
    failing.recorder.record.mockImplementation(() => {
      throw new Error("audit store down");
    });
    for (const id of [subjectGrants[1]?.id, missing]) {
      const response = await failing.send("POST", `/api/v1/grants/${id}/revoke`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ code: "AUTHORIZATION_GRANT_NOT_FOUND" });
    }
    expect(failing.recorder.record).toHaveBeenCalledTimes(2);
  });

  it("decides coverage before a suspended permission's conflict", async () => {
    const { send } = build({ notesState: "dormant" });
    // Extending a grant (to a later bound) is granting, which asks whether the permission is active.
    const later = { expiresAt: "2099-01-01T00:00:00.000Z" };
    const inside = await send("PUT", `/api/v1/grants/${subjectGrants[0]?.id}/expiry`, later);
    expect(inside.status).toBe(409);
    const outside = await send("PUT", `/api/v1/grants/${subjectGrants[1]?.id}/expiry`, later);
    expect(outside.status).toBe(404);
  });

  it("never revokes administrative access as a scoped delegate (peer or higher)", async () => {
    const { send, store } = build();
    const response = await send("POST", `/api/v1/grants/${subjectGrants[4]?.id}/revoke`);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "AUTHORIZATION_DELEGATION_REFUSED",
      permission: CORE_AUTHORIZATION_GRANTS_MANAGE,
      reason: "not-peer",
    });
    expect(store.revokeGrant).not.toHaveBeenCalled();
  });
});

describe("a scoped delegate's grants (ADR 0095 §4, §6)", () => {
  const create = (scope: string | undefined, permission: string = NOTES) => ({
    permission,
    ...(scope === undefined ? {} : { scope }),
    subjectUserId: sam,
  });

  it("grants at their scope, and within it when the directory confirms", async () => {
    for (const scope of ["people.team:youth", "people.team:girls"]) {
      const { send, store } = build();
      expect((await send("POST", "/api/v1/grants", create(scope))).status).toBe(201);
      expect(store.createGrant).toHaveBeenCalledWith(expect.objectContaining({ scope }));
    }
  });

  it("refuses outside their scope, unscoped, and at a parent of their scope", async () => {
    const { send, store } = build({
      holds: [fact(CORE_AUTHORIZATION_GRANTS_MANAGE, S("people.team:girls")), fact(NOTES, youth)],
    });
    for (const scope of ["people.team:adults", undefined, "people.team:youth"]) {
      const response = await send("POST", "/api/v1/grants", create(scope));
      expect(response.status, String(scope)).toBe(403);
      expect(await response.json()).toEqual({
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        reason: "not-permitted",
      });
    }
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("never hands on management or any administrative permission", async () => {
    const { send, store } = build();
    for (const permission of [CORE_AUTHORIZATION_GRANTS_MANAGE, CORE_AUTHORIZATION_ROLES_ASSIGN]) {
      const response = await send(
        "POST",
        "/api/v1/grants",
        create("people.team:girls", permission),
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        reason: expect.stringMatching(/^(administrative-scoped|not-held)$/u),
      });
    }
    expect(store.createGrant).not.toHaveBeenCalled();
  });

  it("takes no containment from the request", async () => {
    const { send, store } = build();
    for (const body of [
      { ...create("people.team:adults"), parent: "people.team:youth" },
      { ...create("people.team:adults"), within: ["people.team:youth"] },
      { ...create(undefined), scopes: ["people.team:youth"] },
    ]) {
      expect((await send("POST", "/api/v1/grants", body)).status).toBe(400);
    }
    expect(store.createGrant).not.toHaveBeenCalled();
  });
});

describe("admission (ADR 0095 §3, §5)", () => {
  it("admits management held at a scope, and refuses it held only by relationship", async () => {
    const related = build({
      holds: [fact(CORE_AUTHORIZATION_GRANTS_MANAGE, youth, { sourceKind: "relationship" })],
    });
    expect((await related.send("GET", `/api/v1/grants?userId=${sam}`)).status).toBe(403);
  });

  it("refuses a scoped delegate whose module no longer runs: its scope type is not declared", async () => {
    const removed = build({ declared: new Set() });
    expect((await removed.send("GET", `/api/v1/grants?userId=${sam}`)).status).toBe(403);
    const response = await removed.send("POST", "/api/v1/grants", {
      permission: NOTES,
      scope: "people.team:girls",
      subjectUserId: sam,
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "AUTHORIZATION_DENIED",
      permission: "core.authorization.grants.manage",
    });
  });
});
