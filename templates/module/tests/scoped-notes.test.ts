import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import {
  ANONYMOUS_PRINCIPAL,
  createModuleAuthorizationRecorder,
  EMPTY_MODULE_CONFIGURATION,
  EMPTY_MODULE_STORAGE,
  type ModuleRegistrationContext,
  type ModuleRequestAuthorization,
  type ModuleRouteDefinitionInput,
  type ModuleRouteHandlerContext,
} from "@ekklesia/module-sdk";
import { describe, expect, it } from "vitest";
import moduleRuntime from "../src/server/index.js";

/**
 * The template's scoped-authorization worked example (ADR 0076 §7; ADR 0094), without a database or
 * Core: each route's declared scope, and each `in-handler` handler narrowing access before it answers
 * with success, which Core requires of it. The same routes through Core's gate and evaluator, on real
 * PostgreSQL, are `apps/api/tests/module-scoped-routes.integration.ts`.
 */

const NOTES = [
  { body: "Alpha one", board_id: "alpha", id: "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a01" },
  { body: "Beta one", board_id: "beta", id: "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a02" },
  { body: "Alpha two", board_id: "alpha", id: "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a03" },
] as const;

async function routes(): Promise<ModuleRouteDefinitionInput<ModuleDatabaseExecutor>[]> {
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
  return registered;
}

/** A database that answers the notes queries from `NOTES`, recording each statement. */
function notesDatabase(asked: { text: string; values: readonly unknown[] }[]) {
  return Object.freeze({
    query: async (statement: { text: string; values?: readonly unknown[] }) => {
      const values = statement.values ?? [];
      asked.push({ text: statement.text, values });
      const rows = statement.text.includes("WHERE board_id = $1")
        ? NOTES.filter((note) => note.board_id === values[0]).map(({ body, id }) => ({ body, id }))
        : statement.text.includes("WHERE id::text = $1")
          ? NOTES.filter((note) => note.id === values[0])
          : NOTES;
      return { rowCount: rows.length, rows };
    },
  }) as unknown as ModuleDatabaseExecutor;
}

function contextFor(
  authorization: ModuleRequestAuthorization,
  params: Record<string, string>,
  asked: { text: string; values: readonly unknown[] }[] = [],
): ModuleRouteHandlerContext<ModuleDatabaseExecutor> {
  return Object.freeze({
    authorization,
    config: EMPTY_MODULE_CONFIGURATION,
    moduleId: "example",
    params: Object.freeze(params),
    principal: ANONYMOUS_PRINCIPAL,
    realtime: { publish: () => undefined },
    services: Object.freeze({ database: notesDatabase(asked) }),
    storage: EMPTY_MODULE_STORAGE,
  });
}

async function routeAt(path: string) {
  const found = (await routes()).find((route) => route.path === path);
  if (found === undefined) throw new Error(`Expected the template to register ${path}.`);
  return found;
}

describe("the template's scoped-authorization worked example (ADR 0094)", () => {
  it("declares each route's scope against example.notes.read", async () => {
    const scoped = (await routes()).filter((route) => route.permission === "example.notes.read");
    expect(scoped.map((route) => [route.path, route.scope])).toEqual([
      ["/boards/:boardId/notes", { param: "boardId", type: "example.board" }],
      ["/notes", "in-handler"],
      ["/notes/:noteId", "in-handler"],
    ]);
  });

  it("serves exactly the board its path names, the scope the gate checked", async () => {
    const route = await routeAt("/boards/:boardId/notes");
    const asked: { text: string; values: readonly unknown[] }[] = [];
    const response = await route.handler(
      new Request("http://localhost/boards/alpha/notes"),
      contextFor(createModuleAuthorizationRecorder({}).authorization, { boardId: "alpha" }, asked),
    );
    expect(await response.json()).toEqual([
      { body: "Alpha one", id: NOTES[0].id },
      { body: "Alpha two", id: NOTES[2].id },
    ]);
    expect(asked[0]?.values[0]).toBe("alpha");
  });

  it("lists only the notes on boards the viewer holds, from one filter call", async () => {
    const route = await routeAt("/notes");
    const recorder = createModuleAuthorizationRecorder({
      "example.notes.read": ["example.board:alpha"],
    });
    const response = await route.handler(
      new Request("http://localhost/notes"),
      contextFor(recorder.authorization, {}),
    );
    expect(((await response.json()) as { body: string }[]).map((note) => note.body)).toEqual([
      "Alpha one",
      "Alpha two",
    ]);
    expect(recorder.calls).toEqual([
      {
        completed: true,
        method: "filter",
        permission: "example.notes.read",
        result: 2,
        valid: true,
      },
    ]);

    // An unscoped holder sees every board.
    const everywhere = createModuleAuthorizationRecorder({ "example.notes.read": "all" });
    const all = await route.handler(
      new Request("http://localhost/notes"),
      contextFor(everywhere.authorization, {}),
    );
    expect((await all.json()) as unknown[]).toHaveLength(3);
  });

  it("answers a note the viewer may not read exactly as one that does not exist", async () => {
    const route = await routeAt("/notes/:noteId");
    const read = async (noteId: string) => {
      const recorder = createModuleAuthorizationRecorder({
        "example.notes.read": ["example.board:alpha"],
      });
      const response = await route.handler(
        new Request(`http://localhost/notes/${noteId}`),
        contextFor(recorder.authorization, { noteId }),
      );
      return { body: await response.text(), calls: recorder.calls, status: response.status };
    };

    const readable = await read(NOTES[0].id);
    expect(readable.status).toBe(200);
    expect(JSON.parse(readable.body)).toEqual({
      boardId: "alpha",
      body: "Alpha one",
      id: NOTES[0].id,
    });
    expect(readable.calls).toEqual([
      {
        completed: true,
        method: "check",
        permission: "example.notes.read",
        result: true,
        valid: true,
      },
    ]);

    const forbidden = await read(NOTES[1].id);
    const missing = await read("6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0aff");
    expect(forbidden.status).toBe(404);
    expect(missing).toMatchObject({ body: forbidden.body, status: 404 });
  });

  it("completes a valid authorization operation before every success of an in-handler route, as Core requires", async () => {
    for (const route of (await routes()).filter((entry) => entry.scope === "in-handler")) {
      const recorder = createModuleAuthorizationRecorder({ "example.notes.read": "all" });
      const response = await route.handler(
        new Request("http://localhost/"),
        contextFor(recorder.authorization, { noteId: NOTES[0].id }),
      );
      expect(response.status).toBeLessThan(400);
      // Read straight after the handler answered, as Core's guard does: a missing `await` would
      // leave the operation incomplete here.
      expect(recorder.qualified()).toBe(true);
    }
  });
});
