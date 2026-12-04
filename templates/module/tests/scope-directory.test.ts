import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import {
  createModuleAuthorizationRecorder,
  EMPTY_MODULE_CONFIGURATION,
  type ModuleRegistrationContext,
  type ModuleScopeDirectory,
} from "@ekklesia/module-sdk";
import { describe, expect, it } from "vitest";
import moduleRuntime from "../src/server/index.js";

/**
 * The template's scope directory worked example (ADR 0095 §8), without a database or Core: a board's
 * name for a viewer who may read its notes there or above it, and containment from the module's own
 * rows. The same directory through Core's delegation, on real PostgreSQL, is
 * `apps/api/tests/module-scoped-routes.integration.ts`.
 */

/** Youth holds Girls, which holds Choir; Adults stands alone; Loop and Back hold each other. */
const BOARDS: readonly {
  readonly id: string;
  readonly name: string;
  readonly parent: string | null;
}[] = [
  { id: "youth", name: "Youth", parent: null },
  { id: "girls", name: "Girls", parent: "youth" },
  { id: "choir", name: "Choir", parent: "girls" },
  { id: "adults", name: "Adults", parent: null },
  { id: "loop", name: "Loop", parent: "back" },
  { id: "back", name: "Back", parent: "loop" },
];

/** Answers the directory's one statement the way PostgreSQL would, from `BOARDS`. */
function boardsDatabase(asked: { readonly values: readonly unknown[] }[] = []) {
  return Object.freeze({
    query: async (statement: { text: string; values?: readonly unknown[] }) => {
      const values = statement.values ?? [];
      asked.push({ values });
      if (statement.text.includes("WITH RECURSIVE below")) {
        // Every board below a parent, at most `depth` levels down, after `after`, `limit` of them.
        const [parentId, depth, after, limit] = values as [string, number, string | null, number];
        const below = new Set<string>();
        let level = [parentId];
        for (let step = 1; step <= depth && level.length > 0; step += 1) {
          level = BOARDS.filter(
            (board) => board.parent !== null && level.includes(board.parent),
          ).map((board) => board.id);
          for (const id of level) below.add(id);
        }
        const rows = [...below]
          .sort()
          .filter((id) => id !== parentId && (after === null || id > after))
          .slice(0, limit)
          .map((id) => ({ id }));
        return { rowCount: rows.length, rows };
      }
      const [ids, max] = values as [readonly string[], number];
      const rows: { start_id: string; id: string; depth: number; name: string }[] = [];
      for (const id of ids) {
        const start = BOARDS.find((board) => board.id === id);
        if (start === undefined) continue;
        let current: (typeof BOARDS)[number] | undefined = start;
        for (let depth = 1; current !== undefined && depth <= max; depth += 1) {
          rows.push({ depth, id: current.id, name: start.name, start_id: id });
          const parent: string | null = current.parent;
          current = BOARDS.find((board) => board.id === parent);
        }
      }
      return { rowCount: rows.length, rows };
    },
  }) as unknown as ModuleDatabaseExecutor;
}

async function directory(): Promise<ModuleScopeDirectory<ModuleDatabaseExecutor>> {
  const provided = new Map<string, ModuleScopeDirectory<ModuleDatabaseExecutor>>();
  await moduleRuntime.register?.({
    capabilities: { provide: () => undefined, resolve: () => undefined },
    config: EMPTY_MODULE_CONFIGURATION,
    http: { route: () => undefined },
    moduleId: "example",
    realtime: { channel: () => undefined },
    scopes: {
      directory: (type: string, given: ModuleScopeDirectory<ModuleDatabaseExecutor>) => {
        provided.set(type, given);
      },
    },
  } as unknown as ModuleRegistrationContext<ModuleDatabaseExecutor>);
  expect([...provided.keys()]).toEqual(["example.board"]);
  return provided.get("example.board") as ModuleScopeDirectory<ModuleDatabaseExecutor>;
}

const services = (asked?: { readonly values: readonly unknown[] }[]) =>
  Object.freeze({ database: boardsDatabase(asked) });
const viewer = Object.freeze({ kind: "authenticated", userId: "u_viewer" }) as never;

describe("the template's scope directory (ADR 0095 §8)", () => {
  it("registers nothing more on a Core that asks no directories", async () => {
    await expect(
      Promise.resolve(
        moduleRuntime.register?.({
          capabilities: { provide: () => undefined, resolve: () => undefined },
          config: EMPTY_MODULE_CONFIGURATION,
          http: { route: () => undefined },
          moduleId: "example",
          realtime: { channel: () => undefined },
        } as unknown as ModuleRegistrationContext<ModuleDatabaseExecutor>),
      ),
    ).resolves.toBeUndefined();
  });

  it("labels a board for a viewer who may read its notes there or above it, from one evaluation", async () => {
    const labels = (await directory()).labels;
    const recorder = createModuleAuthorizationRecorder({
      "example.notes.read": ["example.board:youth"],
    });
    const answer = await labels({
      authorization: recorder.authorization,
      scopes: [
        "example.board:choir",
        "example.board:youth",
        "example.board:adults",
        "example.board:missing",
      ],
      services: services(),
      viewer,
    });
    expect(answer).toEqual([
      { label: "Choir" },
      { label: "Youth" },
      { hidden: true },
      { hidden: true },
    ]);
    expect(recorder.calls).toEqual([
      expect.objectContaining({ completed: true, method: "filter", result: 2, valid: true }),
    ]);

    const everywhere = createModuleAuthorizationRecorder({ "example.notes.read": "all" });
    expect(
      await labels({
        authorization: everywhere.authorization,
        scopes: ["example.board:adults"],
        services: services(),
        viewer,
      }),
    ).toEqual([{ label: "Adults" }]);
    const nobody = createModuleAuthorizationRecorder({});
    expect(
      await labels({
        authorization: nobody.authorization,
        scopes: ["example.board:youth"],
        services: services(),
        viewer,
      }),
    ).toEqual([{ hidden: true }]);
  });

  it("confirms a board lies within every board above it, and nothing else", async () => {
    const contains = (await directory()).contains;
    if (contains === undefined) throw new Error("Expected the template to confirm containment.");
    const within = (child: string, parent: string) =>
      contains({
        child: `example.board:${child}`,
        parent: `example.board:${parent}`,
        services: services(),
      });
    expect(await within("choir", "girls")).toBe(true);
    expect(await within("choir", "youth")).toBe(true);
    expect(await within("girls", "youth")).toBe(true);
    // Not itself, not below it, not beside it, and nothing unknown.
    expect(await within("youth", "youth")).toBe(false);
    expect(await within("youth", "choir")).toBe(false);
    expect(await within("adults", "youth")).toBe(false);
    expect(await within("missing", "youth")).toBe(false);
    // A cycle ends at the limit, and is never a way into an unrelated board.
    expect(await within("loop", "back")).toBe(true);
    expect(await within("loop", "youth")).toBe(false);
    // Another type is never a parent.
    expect(
      await contains({
        child: "example.board:choir",
        parent: "people.team:youth",
        services: services(),
      }),
    ).toBe(false);
  });

  it("walks at most 16 boards from the board itself", async () => {
    const asked: { readonly values: readonly unknown[] }[] = [];
    const contains = (await directory()).contains;
    await contains?.({
      child: "example.board:choir",
      parent: "example.board:youth",
      services: services(asked),
    });
    expect(asked[0]?.values).toEqual([["choir"], 16]);
  });

  it("lists every board within a parent, page by page, exactly as containment confirms them", async () => {
    const { contains, within } = await directory();
    if (within === undefined || contains === undefined) {
      throw new Error("Expected the template to list and confirm containment.");
    }
    const page = (parent: string, limit: number, after?: string) =>
      within({
        ...(after === undefined ? {} : { after }),
        limit,
        parent: `example.board:${parent}`,
        services: services(),
      });
    expect(await page("youth", 100)).toEqual({
      more: false,
      scopes: ["example.board:choir", "example.board:girls"],
    });
    expect(await page("youth", 1)).toEqual({ more: true, scopes: ["example.board:choir"] });
    expect(await page("youth", 1, "example.board:choir")).toEqual({
      more: false,
      scopes: ["example.board:girls"],
    });
    expect(await page("adults", 100)).toEqual({ more: false, scopes: [] });
    expect(await within({ limit: 100, parent: "people.team:youth", services: services() })).toEqual(
      { more: false, scopes: [] },
    );
    // A cycle: what lies within Loop is Back, never Loop itself.
    expect(await page("loop", 100)).toEqual({ more: false, scopes: ["example.board:back"] });
  });

  it("lists, for every parent, exactly the other boards containment confirms within it", async () => {
    const { contains, within } = await directory();
    if (within === undefined || contains === undefined) {
      throw new Error("Expected the template to list and confirm containment.");
    }
    // Every pair, the cycle and a board that does not exist included, page by page at a limit of 1.
    const ids = [...BOARDS.map((board) => board.id), "missing"];
    for (const parent of ids) {
      const listed: string[] = [];
      let after: string | undefined;
      for (let pages = 0; pages <= ids.length; pages += 1) {
        const answer = await within({
          ...(after === undefined ? {} : { after }),
          limit: 1,
          parent: `example.board:${parent}`,
          services: services(),
        });
        listed.push(...answer.scopes);
        if (!answer.more) break;
        after = answer.scopes.at(-1);
      }
      expect(new Set(listed).size, parent).toBe(listed.length);
      for (const child of ids.filter((id) => id !== parent)) {
        expect(
          await contains({
            child: `example.board:${child}`,
            parent: `example.board:${parent}`,
            services: services(),
          }),
          `${child} within ${parent}`,
        ).toBe(listed.includes(`example.board:${child}`));
      }
    }
  });
});
