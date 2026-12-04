import { describe, expect, it } from "vitest";
import {
  acceptedScopeTypesOf,
  catalogScopeTypeAcceptance,
  createPermissionCatalog,
  type PermissionRecord,
} from "../src/authorization/index.js";

/**
 * The permission catalog's two scope-type facts (ADR 0097 §7, the maintainer's clarification A): the
 * approved declaration as recorded, and what Core accepts **now**, by its shared `acceptsScopeType`
 * over the evaluator's own acceptance. Against PostgreSQL and a real running module, with the role
 * store accepting a scoped role of both management permissions at the type the catalog lists:
 * `apps/api/tests/auth-audit.integration.ts`, "Settings contracts over live HTTP".
 */

function record(
  permissionId: string,
  moduleId: string | null,
  options: {
    readonly state?: PermissionRecord["state"];
    readonly scopes?: readonly string[];
    readonly pendingScopes?: readonly string[];
    readonly implies?: readonly string[];
  } = {},
): PermissionRecord {
  const declaration = (scopes: readonly string[]) => ({
    baseline: "restricted" as const,
    description: `${permissionId}.`,
    implies: [...(options.implies ?? [])],
    moduleVersion: moduleId === null ? null : "1.0.0",
    relationshipGrantable: false,
    scopes: [...scopes],
  });
  return {
    approved: declaration(options.scopes ?? []),
    moduleId,
    pending: options.pendingScopes === undefined ? null : declaration(options.pendingScopes),
    permissionId,
    state: options.state ?? "active",
  };
}

const ASSIGN = "core.authorization.roles.assign";
const GRANTS = "core.authorization.grants.manage";

/** A board module, running, whose active records approve its type. */
const boards = [
  record("boards.edit", "boards", { scopes: ["boards.board"] }),
  record("boards.view", "boards", { scopes: ["boards.board"] }),
];
const core = [record(ASSIGN, null), record(GRANTS, null), record("core.devices.manage", null)];

describe("acceptedScopeTypesOf: the scope types Core accepts now", () => {
  it("gives the management permissions a running module's reviewed type, never written in their declarations", () => {
    const records = [...core, ...boards];
    const acceptance = catalogScopeTypeAcceptance(
      records,
      new Set(["boards.board"]),
      new Set(["boards.board"]),
    );
    expect(acceptedScopeTypesOf(ASSIGN, [], acceptance)).toEqual(["boards.board"]);
    expect(acceptedScopeTypesOf(GRANTS, [], acceptance)).toEqual(["boards.board"]);
    // An ordinary Core permission that names none accepts none.
    expect(acceptedScopeTypesOf("core.devices.manage", [], acceptance)).toEqual([]);
    // An ordinary permission accepts its approved, owned type.
    expect(acceptedScopeTypesOf("boards.edit", ["boards.board"], acceptance)).toEqual([
      "boards.board",
    ]);
  });

  it("keeps a disabled or blocked module's types for ordinary permissions, and not for management", () => {
    // Installed, so owned; not running, so not declared.
    const acceptance = catalogScopeTypeAcceptance(
      [...core, ...boards],
      new Set<string>(),
      new Set(["boards.board"]),
    );
    expect(acceptedScopeTypesOf("boards.edit", ["boards.board"], acceptance)).toEqual([
      "boards.board",
    ]);
    expect(acceptedScopeTypesOf(ASSIGN, [], acceptance)).toEqual([]);
  });

  it("gives nobody a removed module's types", () => {
    const removed = boards.map((entry) => ({ ...entry, state: "dormant" as const }));
    const acceptance = catalogScopeTypeAcceptance(
      [...core, ...removed],
      new Set<string>(),
      new Set<string>(),
    );
    expect(acceptedScopeTypesOf("boards.edit", ["boards.board"], acceptance)).toEqual([]);
    expect(acceptedScopeTypesOf(ASSIGN, [], acceptance)).toEqual([]);
  });

  it("gives the management permissions a returned module's types only once review makes its records active", () => {
    const returned = boards.map((entry) => ({ ...entry, state: "pending_review" as const }));
    const before = catalogScopeTypeAcceptance(
      [...core, ...returned],
      new Set(["boards.board"]),
      new Set(["boards.board"]),
    );
    expect(acceptedScopeTypesOf(ASSIGN, [], before)).toEqual([]);
    const after = catalogScopeTypeAcceptance(
      [...core, ...boards],
      new Set(["boards.board"]),
      new Set(["boards.board"]),
    );
    expect(acceptedScopeTypesOf(ASSIGN, [], after)).toEqual(["boards.board"]);
  });

  it("never accepts a type only a pending declaration or a waiting expansion adds", () => {
    const expanding = record("boards.edit", "boards", {
      pendingScopes: ["boards.board", "boards.room"],
      scopes: ["boards.board"],
    });
    const acceptance = catalogScopeTypeAcceptance(
      [...core, expanding, boards[1] as PermissionRecord],
      new Set(["boards.board", "boards.room"]),
      new Set(["boards.board", "boards.room"]),
    );
    expect(acceptedScopeTypesOf("boards.edit", ["boards.board"], acceptance)).toEqual([
      "boards.board",
    ]);
    // `boards.room` is declared by the running module, but no active record approves it.
    expect(acceptedScopeTypesOf(ASSIGN, [], acceptance)).toEqual(["boards.board"]);
  });
});

describe("createPermissionCatalog", () => {
  it("lists every record with its approved declaration as recorded, the accepted types apart, and flags", async () => {
    const records = [
      ...core,
      record("boards.edit", "boards", {
        implies: ["boards.view"],
        pendingScopes: ["boards.board", "boards.room"],
        scopes: ["boards.board"],
      }),
      record("boards.view", "boards", { scopes: ["boards.board"] }),
      record("gone.read", "gone", { state: "dormant" }),
    ];
    const catalog = createPermissionCatalog({
      db: {
        select: () => ({ from: () => ({ orderBy: async () => rows(records) }) }),
      } as never,
      declaredScopeTypes: new Set(["boards.board", "boards.room"]),
      installedScopeTypes: new Set(["boards.board", "boards.room"]),
      registry: {
        get: (id: string) =>
          id.startsWith("gone.") ? undefined : ({ baseline: "restricted", id } as never),
      } as never,
      runningModuleNames: new Map([["boards", "Boards"]]),
    });
    const listed = await catalog.list();
    const byId = new Map(listed.map((entry) => [entry.id, entry]));
    expect(byId.get("boards.edit")).toEqual({
      acceptedScopeTypes: ["boards.board"],
      administrative: false,
      // Only the approved declaration: never the pending one's `boards.room`.
      approved: {
        baseline: "restricted",
        description: "boards.edit.",
        implies: ["boards.view"],
        scopeTypes: ["boards.board"],
      },
      awaitingReview: true,
      id: "boards.edit",
      module: { id: "boards", name: "Boards" },
      registered: true,
      state: "active",
    });
    expect(byId.get(ASSIGN)).toMatchObject({
      acceptedScopeTypes: ["boards.board"],
      administrative: true,
      approved: { scopeTypes: [] },
      awaitingReview: false,
      module: null,
    });
    expect(byId.get("core.devices.manage")?.administrative).toBe(false);
    // A module that is not running: its name is unknown, and its permission not registered.
    expect(byId.get("gone.read")).toMatchObject({
      module: { id: "gone", name: null },
      registered: false,
      state: "dormant",
    });
    // Metadata only: no holder, Account, count, or scope.
    for (const entry of listed) {
      expect(Object.keys(entry).sort()).toEqual([
        "acceptedScopeTypes",
        "administrative",
        "approved",
        "awaitingReview",
        "id",
        "module",
        "registered",
        "state",
      ]);
    }
  });
});

/** The rows `readPermissionRecords` reads, from records: the shape of the table. */
function rows(records: readonly PermissionRecord[]) {
  return records.map((entry) => ({
    approvedBaseline: entry.approved.baseline,
    approvedDescription: entry.approved.description,
    approvedImplies: entry.approved.implies,
    approvedModuleVersion: entry.approved.moduleVersion,
    approvedRelationshipGrantable: entry.approved.relationshipGrantable,
    approvedScopes: entry.approved.scopes,
    moduleId: entry.moduleId,
    pendingBaseline: entry.pending?.baseline ?? null,
    pendingDescription: entry.pending?.description ?? null,
    pendingImplies: entry.pending?.implies ?? null,
    pendingModuleVersion: entry.pending?.moduleVersion ?? null,
    pendingRelationshipGrantable: entry.pending?.relationshipGrantable ?? null,
    pendingScopes: entry.pending?.scopes ?? null,
    permissionId: entry.permissionId,
    state: entry.state,
  }));
}
