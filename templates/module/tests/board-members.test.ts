import type { ModuleDatabaseExecutor, ModuleDatabaseTransaction } from "@ekklesia/module-database";
import {
  ANONYMOUS_PRINCIPAL,
  createModuleAuthorizationRecorder,
  EMPTY_MODULE_CONFIGURATION,
  EMPTY_MODULE_STORAGE,
  type ModuleRegistrationContext,
  type ModuleRelationshipGrantResult,
  type ModuleRelationshipGrants,
  type ModuleRelationshipRevokeResult,
  type ModuleRouteDefinitionInput,
  type ModuleRouteHandlerContext,
} from "@ekklesia/module-sdk";
import { describe, expect, it } from "vitest";
import moduleRuntime from "../src/server/index.js";

/**
 * The template's relationship-grant worked example (ADR 0076 §4, ADR 0096), without a database or
 * Core: a board's membership and its grant change in one transaction, and the membership change is
 * rolled back unless Core granted or revoked. The same routes through Core's runtime, gate, and
 * relationship-grant service, on real PostgreSQL, are
 * `apps/api/tests/module-relationship-grants.integration.ts`.
 */

const MEMBER_ID = "8d0c3f8e-2f0a-4c69-9a59-0d5b7f9c1a01";

async function routeAt(method: string, path: string) {
  const registered: ModuleRouteDefinitionInput<ModuleDatabaseExecutor>[] = [];
  await moduleRuntime.register?.({
    capabilities: { provide: () => undefined, resolve: () => undefined },
    config: EMPTY_MODULE_CONFIGURATION,
    http: {
      route(definition: ModuleRouteDefinitionInput<ModuleDatabaseExecutor>) {
        registered.push(definition);
      },
    },
    moduleId: "example",
    realtime: { channel: () => undefined },
  } as unknown as ModuleRegistrationContext<ModuleDatabaseExecutor>);
  const found = registered.find((route) => route.method === method && route.path === path);
  if (found === undefined) throw new Error(`Expected the template to register ${method} ${path}.`);
  return found;
}

/**
 * A database whose one transaction commits its statements when the callback resolves and discards
 * them when it rejects; `members` is what a `DELETE … RETURNING` finds.
 */
function fakeDatabase(members: boolean) {
  const committed: string[] = [];
  const transactions: ModuleDatabaseTransaction[] = [];
  const database = Object.freeze({
    abiVersion: 1,
    query: async () => {
      throw new Error("The example's member routes use only a transaction.");
    },
    transaction: async <T>(callback: (tx: ModuleDatabaseTransaction) => Promise<T>) => {
      const pending: string[] = [];
      const tx = Object.freeze({
        abiVersion: 1,
        query: async (statement: { text: string }) => {
          pending.push(statement.text.split(" ")[0] ?? "");
          const found = statement.text.startsWith("INSERT") || members;
          return { rowCount: found ? 1 : 0, rows: found ? [{ id: MEMBER_ID }] : [] };
        },
        savepoint: async () => {
          throw new Error("unused");
        },
      }) as unknown as ModuleDatabaseTransaction;
      transactions.push(tx);
      const value = await callback(tx);
      committed.push(...pending);
      return value;
    },
  }) as unknown as ModuleDatabaseExecutor;
  return { committed, database, transactions };
}

function fakeGrants(
  grantResult: ModuleRelationshipGrantResult,
  revokeResult: ModuleRelationshipRevokeResult,
) {
  const calls: { method: string; transaction: unknown; request: unknown }[] = [];
  const grants: ModuleRelationshipGrants = Object.freeze({
    grant: async (transaction: unknown, request: unknown) => {
      calls.push({ method: "grant", request, transaction });
      return grantResult;
    },
    revoke: async (transaction: unknown, request: unknown) => {
      calls.push({ method: "revoke", request, transaction });
      return revokeResult;
    },
  });
  return { calls, grants };
}

function contextFor(
  database: ModuleDatabaseExecutor,
  relationshipGrants: ModuleRelationshipGrants | undefined,
  params: Record<string, string>,
): ModuleRouteHandlerContext<ModuleDatabaseExecutor> {
  return Object.freeze({
    authorization: createModuleAuthorizationRecorder({}).authorization,
    config: EMPTY_MODULE_CONFIGURATION,
    moduleId: "example",
    params: Object.freeze(params),
    principal: ANONYMOUS_PRINCIPAL,
    realtime: { publish: () => undefined },
    services: Object.freeze({
      database,
      ...(relationshipGrants === undefined ? {} : { relationshipGrants }),
    }),
    storage: EMPTY_MODULE_STORAGE,
  });
}

const PARAMS = { accountId: "u_ada", boardId: "alpha" };
const request = (method: string) =>
  new Request("http://localhost/boards/alpha/members/u_ada", { method });

describe("the template's relationship-grant worked example (ADR 0096)", () => {
  it("guards adding and removing a member by its own permission, at the board", async () => {
    for (const method of ["PUT", "DELETE"]) {
      expect(await routeAt(method, "/boards/:boardId/members/:accountId")).toMatchObject({
        maxBodyBytes: 0,
        permission: "example.boards.members.manage",
        scope: { param: "boardId", type: "example.board" },
      });
    }
  });

  it("adds the membership and its grant in one transaction: the board's notes, keyed by the row", async () => {
    const route = await routeAt("PUT", "/boards/:boardId/members/:accountId");
    const { committed, database, transactions } = fakeDatabase(false);
    const { calls, grants } = fakeGrants(
      { created: true, outcome: "granted" },
      { outcome: "revoked", revoked: 0 },
    );
    const response = await route.handler(request("PUT"), contextFor(database, grants, PARAMS));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ created: true });
    expect(calls).toEqual([
      {
        method: "grant",
        request: {
          account: "u_ada",
          permission: "example.notes.read",
          scope: "example.board:alpha",
          sourceRef: `member:${MEMBER_ID}`,
        },
        transaction: transactions[0],
      },
    ]);
    expect(committed).toEqual(["INSERT"]);
  });

  it("rolls the membership back unless Core granted it, answering why", async () => {
    const route = await routeAt("PUT", "/boards/:boardId/members/:accountId");
    for (const [result, status, body] of [
      [
        { outcome: "refused", reason: "not-relationship-grantable" },
        409,
        { code: "MEMBER_ACCESS_REFUSED", reason: "not-relationship-grantable" },
      ],
      [
        { outcome: "refused", reason: "permission-suspended" },
        409,
        { code: "MEMBER_ACCESS_REFUSED", reason: "permission-suspended" },
      ],
      [{ outcome: "refused", reason: "account-not-found" }, 404, { code: "ACCOUNT_NOT_FOUND" }],
      [{ outcome: "unavailable" }, 503, { code: "TRY_AGAIN" }],
    ] as const) {
      const { committed, database } = fakeDatabase(false);
      const { grants } = fakeGrants(result, { outcome: "revoked", revoked: 0 });
      const response = await route.handler(request("PUT"), contextFor(database, grants, PARAMS));
      expect([response.status, await response.json()]).toEqual([status, body]);
      expect(committed).toEqual([]);
    }
  });

  it("removes the membership with its grant, and rolls the removal back when the revocation cannot complete", async () => {
    const route = await routeAt("DELETE", "/boards/:boardId/members/:accountId");
    {
      const { committed, database, transactions } = fakeDatabase(true);
      const { calls, grants } = fakeGrants(
        { created: true, outcome: "granted" },
        { outcome: "revoked", revoked: 1 },
      );
      const response = await route.handler(request("DELETE"), contextFor(database, grants, PARAMS));
      expect(response.status).toBe(204);
      expect(calls).toEqual([
        {
          method: "revoke",
          request: { sourceRef: `member:${MEMBER_ID}` },
          transaction: transactions[0],
        },
      ]);
      expect(committed).toEqual(["DELETE"]);
    }
    {
      // The access never outlives the membership: the removal is not committed.
      const { committed, database } = fakeDatabase(true);
      const { grants } = fakeGrants(
        { created: true, outcome: "granted" },
        { outcome: "unavailable" },
      );
      const response = await route.handler(request("DELETE"), contextFor(database, grants, PARAMS));
      expect([response.status, await response.json()]).toEqual([503, { code: "TRY_AGAIN" }]);
      expect(committed).toEqual([]);
    }
    {
      // No such membership: nothing to revoke.
      const { committed, database } = fakeDatabase(false);
      const { calls, grants } = fakeGrants(
        { created: true, outcome: "granted" },
        { outcome: "revoked", revoked: 0 },
      );
      const response = await route.handler(request("DELETE"), contextFor(database, grants, PARAMS));
      expect(response.status).toBe(404);
      expect(calls).toEqual([]);
      expect(committed).toEqual(["DELETE"]);
    }
  });

  it("changes nothing on a Core without relationship grants, or for a malformed path", async () => {
    for (const method of ["PUT", "DELETE"]) {
      const route = await routeAt(method, "/boards/:boardId/members/:accountId");
      const { committed, database } = fakeDatabase(true);
      const missing = await route.handler(request(method), contextFor(database, undefined, PARAMS));
      expect([missing.status, await missing.json()]).toEqual([
        501,
        { code: "RELATIONSHIP_GRANTS_UNSUPPORTED" },
      ]);
      const { grants } = fakeGrants(
        { created: true, outcome: "granted" },
        { outcome: "revoked", revoked: 1 },
      );
      // Not an Account identifier (ADR 0100): U+0000 can't be one. A leading space can: " u_ada"
      // is its own Account since 273b, never u_ada (below).
      const malformed = await route.handler(
        request(method),
        contextFor(database, grants, {
          accountId: `u${String.fromCharCode(0)}ada`,
          boardId: "alpha",
        }),
      );
      expect(malformed.status).toBe(400);
      expect(committed).toEqual([]);
    }
  });

  it("takes the path's Account exactly as given, never trimmed (ADR 0100, step 273b)", async () => {
    const route = await routeAt("PUT", "/boards/:boardId/members/:accountId");
    const { database } = fakeDatabase(true);
    const { calls, grants } = fakeGrants(
      { created: true, outcome: "granted" },
      { outcome: "revoked", revoked: 1 },
    );
    const response = await route.handler(
      request("PUT"),
      contextFor(database, grants, { accountId: " u_ada", boardId: "alpha" }),
    );
    expect(response.status).toBe(201);
    expect(calls.map((call) => (call.request as { account: string }).account)).toEqual([" u_ada"]);
  });
});
