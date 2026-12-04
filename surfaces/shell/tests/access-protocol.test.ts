import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_DIRECTORY_PAGE_SIZE,
  accountSearchText,
  assignRole,
  explainInspectedAccess,
  HostAccessError,
  inspectAccess,
  isPermissionId,
  keepPermissionDormant,
  listAccountDirectory,
  listGrants,
  listPermissionReviews,
  listRoleAssignments,
  listRoles,
  loadAccountDetails,
  loadDisplayNames,
  loadPermissionCatalog,
  loadPermissionReview,
  loadScopeChoices,
  lookupAccount,
  removeRolePermission,
  revokeGrant,
} from "../src/access-protocol.js";

/**
 * The access pages' transport (ADR 0097, task 19b): every request's shape, the answers it accepts,
 * and the few fields a failure carries (design §8 P1, P13).
 */

const apiBaseUrl = "https://ekklesia.example.test";

function fake(response: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImplementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ init: init ?? {}, url: String(input) });
    return response();
  }) as unknown as typeof fetch;
  return { calls, config: { apiBaseUrl, fetch: fetchImplementation } };
}

const ROLE = {
  archivedAt: null,
  createdAt: "2026-11-01T10:00:00.000Z",
  description: "Runs the screens.",
  id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  name: "Media team",
  permissions: ["signage.content.edit"],
  scopeType: null,
  updatedAt: "2026-11-01T10:00:00.000Z",
};

describe("requests", () => {
  it("send credentials, never cache, and never follow a redirect", async () => {
    const { calls, config } = fake(() => Response.json({ roles: [ROLE] }));
    await listRoles(config, { includeArchived: true });
    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/roles?includeArchived=true`);
    expect(calls[0]?.init).toMatchObject({
      cache: "no-store",
      credentials: "include",
      method: "GET",
      redirect: "error",
    });
  });

  it("put the looked-up address only in the body, never in the URL", async () => {
    const { calls, config } = fake(() =>
      Response.json({ match: { id: "u_sam", status: "active" } }),
    );
    const match = await lookupAccount(config, "sam@example.org");
    expect(match).toEqual({ id: "u_sam", status: "active" });
    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/accounts/lookup`);
    expect(calls[0]?.url).not.toContain("@");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ email: "sam@example.org" });
  });

  it("name a listing's Account in the query, and an inspected one in the path, plain or encoded (ADR 0100 §8)", async () => {
    const listing = fake(() => Response.json({ assignments: [], nextCursor: null }));
    await listRoleAssignments(listing.config, "u_sam", { cursor: "abc" });
    expect(listing.calls[0]?.url).toBe(
      `${apiBaseUrl}/api/v1/role-assignments?userId=u_sam&cursor=abc`,
    );
    await listRoleAssignments(listing.config, ".");
    expect(listing.calls[1]?.url).toBe(`${apiBaseUrl}/api/v1/role-assignments?encodedUserId=Lg`);
    const grants = fake(() => Response.json({ grants: [], nextCursor: null }));
    await listGrants(grants.config, "\u00a0a", { cursor: "x+y/z" });
    expect(grants.calls[0]?.url).toBe(
      `${apiBaseUrl}/api/v1/grants?encodedUserId=wqBh&cursor=x%2By%2Fz`,
    );
    await listGrants(grants.config, "Lg");
    expect(grants.calls[1]?.url).toBe(`${apiBaseUrl}/api/v1/grants?userId=Lg`);
    const inspection = fake(() =>
      Response.json({ access: { deactivated: false, permissions: [], userId: "u/x" } }),
    );
    await inspectAccess(inspection.config, "u/x");
    expect(inspection.calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/encoded-accounts/dS94/access`);
    const plain = fake(() =>
      Response.json({ access: { deactivated: false, permissions: [], userId: "u_x" } }),
    );
    await inspectAccess(plain.config, "u_x");
    expect(plain.calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/accounts/u_x/access`);
  });

  it("send an end as the API's canonical instant, and leave it out for none", async () => {
    const { calls, config } = fake(() =>
      Response.json(
        {
          assignment: {
            createdAt: "2026-11-26T10:00:00.000Z",
            expiresAt: null,
            id: "9b2c1e9a-1111-4a5b-8c9d-123456789abc",
            revokedAt: null,
            roleId: ROLE.id,
            scope: null,
            userId: "u_sam",
          },
        },
        { status: 201 },
      ),
    );
    await assignRole(config, {
      expiresAt: new Date("2026-11-30T05:59:59.000Z"),
      roleId: ROLE.id,
      scope: "example.board:youth",
      userId: "u_sam",
    });
    await assignRole(config, { expiresAt: null, roleId: ROLE.id, scope: null, userId: "u_sam" });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      expiresAt: "2026-11-30T05:59:59.000Z",
      roleId: ROLE.id,
      scope: "example.board:youth",
      userId: "u_sam",
    });
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ roleId: ROLE.id, userId: "u_sam" });
  });

  it("send no body on a delete, and an empty one on a revoke", async () => {
    const roles = fake(() => Response.json({ role: ROLE }));
    await removeRolePermission(roles.config, ROLE.id, "signage.content.edit");
    expect(roles.calls[0]?.init).toMatchObject({ method: "DELETE" });
    expect(roles.calls[0]?.init.body).toBeUndefined();
    expect(roles.calls[0]?.url).toBe(
      `${apiBaseUrl}/api/v1/roles/${ROLE.id}/permissions/signage.content.edit`,
    );
    const grants = fake(() => Response.json({ success: true }));
    await revokeGrant(grants.config, "9b2c1e9a-1111-4a5b-8c9d-123456789abc");
    expect(grants.calls[0]?.init.body).toBe("{}");
  });

  it("asks scope choices for exactly the named management permission", async () => {
    const { calls, config } = fake(() => Response.json({ everywhere: false, scopes: [] }));
    await loadScopeChoices(config, "core.authorization.grants.manage", "example.board");
    await loadScopeChoices(config, "core.authorization.roles.assign", undefined);
    expect(calls.map((call) => call.url)).toEqual([
      `${apiBaseUrl}/api/v1/scope-choices?management=core.authorization.grants.manage&type=example.board`,
      `${apiBaseUrl}/api/v1/scope-choices?management=core.authorization.roles.assign`,
    ]);
  });
});

describe("failures carry only what a page may show (design §8 P13)", () => {
  it("keeps the code, reason, a well-formed permission, the request id, and Retry-After", async () => {
    const { config } = fake(
      () =>
        new Response(
          JSON.stringify({
            code: "AUTHORIZATION_DELEGATION_REFUSED",
            permission: "signage.content.edit",
            reason: "not-held",
            secret: "never shown",
          }),
          {
            headers: {
              "content-type": "application/json",
              "retry-after": "360",
              "x-request-id": "00000000-0000-4000-8000-000000000001",
            },
            status: 403,
          },
        ),
    );
    const error = await listGrants(config, "u_sam").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HostAccessError);
    expect((error as HostAccessError).failure).toEqual({
      code: "AUTHORIZATION_DELEGATION_REFUSED",
      permission: "signage.content.edit",
      reason: "not-held",
      requestId: "00000000-0000-4000-8000-000000000001",
      retryAfterSeconds: 360,
      status: 403,
    });
    expect(JSON.stringify((error as HostAccessError).failure)).not.toContain("never shown");
  });

  it("drops a malformed permission, reason, code, or header, and survives a body that isn't JSON", async () => {
    const { config } = fake(
      () =>
        new Response(
          JSON.stringify({
            code: "<script>",
            permission: "Not An Id",
            reason: "made-up",
          }),
          { headers: { "retry-after": "soon", "x-request-id": "hello" }, status: 403 },
        ),
    );
    const error = (await listGrants(config, "u_sam").catch((caught: unknown) => caught)) as
      | HostAccessError
      | undefined;
    expect(error?.failure).toEqual({ code: "HOST_REQUEST_FAILED", status: 403 });
    const broken = fake(() => new Response("<html>", { status: 502 }));
    const failure = (
      (await listGrants(broken.config, "u_sam").catch(
        (caught: unknown) => caught,
      )) as HostAccessError
    ).failure;
    expect(failure).toEqual({ code: "HOST_REQUEST_FAILED", status: 502 });
  });

  it("reports an unreachable server as status 0, and lets a page's own cancellation through", async () => {
    const offline = {
      apiBaseUrl,
      fetch: vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch,
    };
    const failure = (
      (await listGrants(offline, "u_sam").catch((caught: unknown) => caught)) as HostAccessError
    ).failure;
    expect(failure).toEqual({ code: "HOST_REQUEST_FAILED", status: 0 });
    const aborting = {
      apiBaseUrl,
      fetch: vi.fn(async () => {
        throw new DOMException("aborted", "AbortError");
      }) as unknown as typeof fetch,
    };
    await expect(listGrants(aborting, "u_sam")).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("answers are parsed, and anything else refused", () => {
  it("reads the catalog's approved and accepted scope types apart", async () => {
    const { config } = fake(() =>
      Response.json({
        permissions: [
          {
            acceptedScopeTypes: ["example.board"],
            administrative: true,
            approved: {
              baseline: "restricted",
              description: "Assign roles",
              implies: [],
              scopeTypes: [],
            },
            awaitingReview: false,
            id: "core.authorization.roles.assign",
            module: null,
            registered: true,
            state: "active",
          },
        ],
      }),
    );
    const [entry] = await loadPermissionCatalog(config);
    expect(entry).toMatchObject({
      acceptedScopeTypes: ["example.board"],
      administrative: true,
      approvedScopeTypes: [],
      module: null,
    });
  });

  it("refuses a malformed answer rather than guess", async () => {
    for (const body of [
      { roles: [{ ...ROLE, id: "not-a-uuid" }] },
      { roles: [{ ...ROLE, permissions: ["Bad Id"] }] },
      { roles: "none" },
    ]) {
      const { config } = fake(() => Response.json(body));
      await expect(listRoles(config, { includeArchived: false })).rejects.toMatchObject({
        failure: { code: "HOST_RESPONSE_INVALID" },
      });
    }
  });

  it("reads names for the asked identifiers only", async () => {
    const { config } = fake(() =>
      Response.json({ names: { __proto__: "x", u_jo: null, u_sam: "Sam Rivera" } }),
    );
    const names = await loadDisplayNames(config, ["u_sam", "u_jo"]);
    expect([...names.entries()]).toEqual([
      ["u_sam", "Sam Rivera"],
      ["u_jo", null],
    ]);
  });

  it("refuses to explain a permission that is not an id, before asking anything", async () => {
    const { calls, config } = fake(() => Response.json({}));
    await expect(explainInspectedAccess(config, "u_sam", "../roles")).rejects.toBeInstanceOf(
      HostAccessError,
    );
    expect(calls).toEqual([]);
    expect(isPermissionId("signage.content.edit")).toBe(true);
    expect(isPermissionId("signage")).toBe(false);
  });
});

describe("the Accounts directory and an Account's details (task 19c)", () => {
  const ROW = {
    createdAt: "2026-03-12T09:30:00.000Z",
    displayName: "Sam Rivera",
    email: "sam@example.org",
    emailVerified: true,
    id: "u_sam",
    platformOwner: false,
    status: "active",
  };

  it("sends the search only in the body, and leaves out every field that isn't set", async () => {
    const { calls, config } = fake(() => Response.json({ accounts: [ROW], nextCursor: "c.1" }));
    const page = await listAccountDirectory(config);
    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/accounts/directory`);
    expect(calls[0]?.init).toMatchObject({
      cache: "no-store",
      credentials: "include",
      method: "POST",
      redirect: "error",
    });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ limit: 50 });
    expect(page).toEqual({
      items: [{ ...ROW, createdAt: new Date(ROW.createdAt) }],
      nextCursor: "c.1",
    });
    await listAccountDirectory(config, {
      cursor: "opaque/+=cursor",
      query: "sam@example.org",
      status: "deactivated",
    });
    expect(calls[1]?.url).toBe(`${apiBaseUrl}/api/v1/accounts/directory`);
    // The cursor goes back exactly as the server gave it.
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
      cursor: "opaque/+=cursor",
      limit: 50,
      query: "sam@example.org",
      status: "deactivated",
    });
  });

  it("accepts a directory search of 2 to 100 characters once trimmed", () => {
    expect(accountSearchText("  sam ")).toBe("sam");
    expect(accountSearchText(" s ")).toBeUndefined();
    expect(accountSearchText("")).toBeUndefined();
    expect(accountSearchText("x".repeat(100))).toBe("x".repeat(100));
    expect(accountSearchText(` ${"x".repeat(101)} `)).toBeUndefined();
    expect(ACCOUNT_DIRECTORY_PAGE_SIZE).toBe(50);
  });

  it.each([
    ["no accounts list", { nextCursor: null }],
    ["a row without an email", { accounts: [{ ...ROW, email: undefined }], nextCursor: null }],
    ["an unknown status", { accounts: [{ ...ROW, status: "suspended" }], nextCursor: null }],
    ["a stringly owner flag", { accounts: [{ ...ROW, platformOwner: "no" }], nextCursor: null }],
    ["a bad date", { accounts: [{ ...ROW, createdAt: "yesterday" }], nextCursor: null }],
    ["an id with U+0000", { accounts: [{ ...ROW, id: "u\u0000sam" }], nextCursor: null }],
    ["an empty id", { accounts: [{ ...ROW, id: "" }], nextCursor: null }],
    ["an id of 129 characters", { accounts: [{ ...ROW, id: "x".repeat(129) }], nextCursor: null }],
    ["a null name", { accounts: [{ ...ROW, displayName: null }], nextCursor: null }],
    ["an empty cursor", { accounts: [ROW], nextCursor: "" }],
    ["a numeric cursor", { accounts: [ROW], nextCursor: 2 }],
  ])("refuses a directory page with %s", async (_what, body) => {
    const { config } = fake(() => Response.json(body));
    const failure = await listAccountDirectory(config).then(
      () => undefined,
      (error: unknown) => (error as HostAccessError).failure,
    );
    expect(failure).toEqual({ code: "HOST_RESPONSE_INVALID", status: 200 });
  });

  it("lists every Account the contract accepts, a legacy identifier among them (#280)", async () => {
    // One such row used to fail the whole page: whitespace at an end, or 65 to 128 astral characters.
    const legacy = ["\u00a0a", "a ", "\ufeffa", "\u{1F464}".repeat(128), ".", "a\u202eb"];
    const { config } = fake(() =>
      Response.json({ accounts: [ROW, ...legacy.map((id) => ({ ...ROW, id }))], nextCursor: null }),
    );
    const page = await listAccountDirectory(config);
    expect(page.items.map((row) => row.id)).toEqual([ROW.id, ...legacy]);
    const lookup = fake(() => Response.json({ match: { id: "\u00a0a", status: "active" } }));
    expect(await lookupAccount(lookup.config, "sam@example.org")).toEqual({
      id: "\u00a0a",
      status: "active",
    });
  });

  it("reads one Account by its plain or encoded id, and refuses an answer about any other", async () => {
    const detail = { ...ROW, id: "u/x", onlyActivePlatformOwner: true };
    const { calls, config } = fake(() => Response.json({ account: detail }));
    expect(await loadAccountDetails(config, "u/x")).toEqual({
      ...detail,
      createdAt: new Date(ROW.createdAt),
    });
    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/encoded-accounts/dS94`);
    const lookalike = fake(() => Response.json({ account: { ...detail, id: "a" } }));
    await expect(loadAccountDetails(lookalike.config, "\u00a0a")).rejects.toMatchObject({
      failure: { code: "HOST_RESPONSE_INVALID" },
    });
    expect(lookalike.calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/encoded-accounts/wqBh`);
    expect(calls[0]?.init.method).toBe("GET");
    const other = fake(() => Response.json({ account: { ...detail, id: "u_ann" } }));
    await expect(loadAccountDetails(other.config, "u/x")).rejects.toMatchObject({
      failure: { code: "HOST_RESPONSE_INVALID" },
    });
    const flagless = fake(() => Response.json({ account: ROW }));
    await expect(loadAccountDetails(flagless.config, "u_sam")).rejects.toMatchObject({
      failure: { code: "HOST_RESPONSE_INVALID" },
    });
  });

  it("asks nothing for an id outside the contract's bounds", async () => {
    const { calls, config } = fake(() => Response.json({}));
    for (const id of ["", "u\u0000sam", "x".repeat(129), "a\ud800"]) {
      await expect(loadAccountDetails(config, id)).rejects.toMatchObject({
        failure: { code: "ACCOUNT_NOT_FOUND", status: 404 },
      });
      await expect(inspectAccess(config, id)).rejects.toMatchObject({
        failure: { code: "ACCESS_INSPECTION_ACCOUNT_NOT_FOUND", status: 404 },
      });
      await expect(listGrants(config, id)).rejects.toMatchObject({
        failure: { code: "INVALID_REQUEST" },
      });
    }
    expect(calls).toEqual([]);
  });

  it("keeps a limit's wait and request id, and nothing of its body", async () => {
    const { config } = fake(
      () =>
        new Response(
          JSON.stringify({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED", query: "sam@example.org" }),
          {
            headers: {
              "retry-after": "90",
              "x-request-id": "3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f",
            },
            status: 429,
          },
        ),
    );
    const failure = await listAccountDirectory(config, { query: "sam" }).then(
      () => undefined,
      (error: unknown) => (error as HostAccessError).failure,
    );
    expect(failure).toEqual({
      code: "ACCOUNT_DIRECTORY_RATE_LIMITED",
      requestId: "3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f",
      retryAfterSeconds: 90,
      status: 429,
    });
  });
});

describe("the permission review (task 19d)", () => {
  const declaration = {
    baseline: "restricted",
    description: "Edit boards",
    implies: ["example.boards.view"],
    moduleVersion: "1.2.0",
    relationshipGrantable: false,
    scopeTypes: ["example.board"],
  };
  const counts = { accounts: 1, assignments: 2, grants: 3, relationshipGrants: 4 };
  const ITEM = {
    affects: {
      accounts: 5,
      baseline: "restricted",
      direct: counts,
      indirect: counts,
      ineffective: {
        archivedRoleAssignments: 1,
        deactivatedAccounts: 2,
        relationshipNotApproved: 3,
        scopeTypeNotAccepted: 4,
        throughSuspended: 5,
      },
      references: { assignments: 1, grants: 2, relationshipGrants: 3 },
      roles: { direct: 1, indirect: 2 },
      untypedScopes: 0,
    },
    approved: declaration,
    changes: {
      baseline: "looser",
      descriptionChanged: true,
      impliesAdded: [],
      impliesRemoved: ["example.boards.view"],
      relationshipGrantable: "added",
      scopeTypesAdded: [],
      scopeTypesRemoved: [],
    },
    current: { ...declaration, baseline: "authenticated", relationshipGrantable: true },
    hostActions: ["reactivate", "start-fresh"],
    impliedBy: [],
    kind: "returned",
    managementRestored: {
      accounts: 0,
      grantsManage: { assignments: 0, grants: 0 },
      ineffective: { archivedRoleAssignments: 0, deactivatedAccounts: 0 },
      relationshipOnly: { accounts: 0, grants: 0 },
      rolesAssign: { assignments: 0, grants: 0 },
      scopeTypes: 0,
    },
    moduleId: "example",
    pending: null,
    permission: "example.boards.edit",
    registered: true,
    scopeTypesWithoutOwner: [],
    state: "pending_review",
  };

  it("reads the list, and one item by its id in the path", async () => {
    const list = fake(() => Response.json({ items: [ITEM] }));
    expect(await listPermissionReviews(list.config)).toEqual([ITEM]);
    expect(list.calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/permission-reviews`);
    expect(list.calls[0]?.init).toMatchObject({ cache: "no-store", method: "GET" });
    const one = fake(() => Response.json({ item: ITEM }));
    expect(await loadPermissionReview(one.config, "example.boards.edit")).toEqual(ITEM);
    expect(one.calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/permission-reviews/example.boards.edit`);
  });

  it("keeps a permission switched off with one POST and an empty body", async () => {
    const { calls, config } = fake(() => Response.json({ item: ITEM }));
    expect(await keepPermissionDormant(config, "example.boards.edit")).toEqual(ITEM);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `${apiBaseUrl}/api/v1/permission-reviews/example.boards.edit/keep-dormant`,
    );
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({});
  });

  it("asks nothing for an id that isn't a permission id", async () => {
    const { calls, config } = fake(() => Response.json({ item: ITEM }));
    for (const id of ["example", "../x.y", "a.b/c", "Example.boards", "a.b?x=1"]) {
      await expect(loadPermissionReview(config, id)).rejects.toBeInstanceOf(HostAccessError);
      await expect(keepPermissionDormant(config, id)).rejects.toBeInstanceOf(HostAccessError);
    }
    expect(calls).toEqual([]);
  });

  it("keeps only the fields an item carries, so nothing else an answer holds reaches a page", async () => {
    const leaky = {
      ...ITEM,
      affects: { ...ITEM.affects, userId: "u_secret" },
      holders: [{ scope: "example.board:secret", userId: "u_secret" }],
      scope: "example.board:secret",
      userId: "u_secret",
    };
    const [parsed] = await listPermissionReviews(
      fake(() => Response.json({ items: [leaky] })).config,
    );
    expect(parsed).toEqual(ITEM);
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });

  it.each([
    ["an unknown kind", { kind: "removed" }],
    ["an unknown state", { state: "archived" }],
    ["an unknown host action", { hostActions: ["reactivate", "delete"] }],
    ["an unknown baseline", { approved: { ...declaration, baseline: "everyone" } }],
    ["a negative count", { affects: { ...ITEM.affects, accounts: -1 } }],
    ["a fractional count", { affects: { ...ITEM.affects, untypedScopes: 1.5 } }],
    ["a count as text", { affects: { ...ITEM.affects, accounts: "5" } }],
    [
      "a missing count",
      { managementRestored: { ...ITEM.managementRestored, accounts: undefined } },
    ],
    ["a malformed implied id", { approved: { ...declaration, implies: ["not an id"] } }],
    ["a malformed scope type", { scopeTypesWithoutOwner: ["Example.Room"] }],
    ["a malformed permission id", { permission: "-rf.x" }],
    ["an unknown change", { changes: { ...ITEM.changes, baseline: "wider" } }],
  ])("refuses an answer with %s, rather than show something it can't read", async (_what, change) => {
    const { config } = fake(() => Response.json({ items: [{ ...ITEM, ...change }] }));
    await expect(listPermissionReviews(config)).rejects.toMatchObject({
      failure: { code: "HOST_RESPONSE_INVALID" },
    });
  });

  it("accepts a module id by the contract's grammar, and null for Platform", async () => {
    for (const moduleId of ["example", "a", "my-module", "m2", `a${"b".repeat(63)}`, null]) {
      const [parsed] = await listPermissionReviews(
        fake(() => Response.json({ items: [{ ...ITEM, moduleId }] })).config,
      );
      expect(parsed?.moduleId, String(moduleId)).toBe(moduleId);
    }
  });

  it.each([
    ["empty", ""],
    ["upper-case", "Example"],
    ["a leading digit", "2module"],
    ["a leading hyphen", "-example"],
    ["a trailing hyphen", "example-"],
    ["a dot", "example.boards"],
    ["a colon", ":platform"],
    ["a space", "ex ample"],
    ["a zero-width space", "exam\u200bple"],
    ["a right-to-left mark", "exam\u200fple"],
    ["a control character", "exam\u0007ple"],
    ["a newline", "example\n"],
    ["too long", `a${"b".repeat(64)}`],
    ["a number", 7],
    ["missing", undefined],
  ])("refuses a module id that is %s, in a list, a detail, and a decision's answer alike", async (_what, moduleId) => {
    const item = { ...ITEM, moduleId };
    for (const call of [
      () => listPermissionReviews(fake(() => Response.json({ items: [ITEM, item] })).config),
      () => loadPermissionReview(fake(() => Response.json({ item })).config, ITEM.permission),
      () => keepPermissionDormant(fake(() => Response.json({ item })).config, ITEM.permission),
    ]) {
      // The whole answer is refused: no part of it reaches a page.
      await expect(call()).rejects.toMatchObject({ failure: { code: "HOST_RESPONSE_INVALID" } });
    }
  });

  it("refuses an item answered for another permission", async () => {
    const { config } = fake(() => Response.json({ item: ITEM }));
    await expect(loadPermissionReview(config, "example.boards.view")).rejects.toMatchObject({
      failure: { code: "HOST_RESPONSE_INVALID" },
    });
    await expect(keepPermissionDormant(config, "example.boards.view")).rejects.toMatchObject({
      failure: { code: "HOST_RESPONSE_INVALID" },
    });
  });

  it("carries a refusal's code and status, and a denial's permission", async () => {
    const stale = fake(() =>
      Response.json({ code: "PERMISSION_REVIEW_NOT_SUSPENDED" }, { status: 409 }),
    );
    await expect(keepPermissionDormant(stale.config, "example.boards.edit")).rejects.toMatchObject({
      failure: { code: "PERMISSION_REVIEW_NOT_SUSPENDED", status: 409 },
    });
    const denied = fake(() =>
      Response.json(
        { code: "AUTHORIZATION_DENIED", permission: "core.authorization.roles.manage" },
        { status: 403 },
      ),
    );
    await expect(listPermissionReviews(denied.config)).rejects.toMatchObject({
      failure: {
        code: "AUTHORIZATION_DENIED",
        permission: "core.authorization.roles.manage",
        status: 403,
      },
    });
  });
});
