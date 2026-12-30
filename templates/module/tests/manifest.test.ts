import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import {
  AccountLookupError,
  ANONYMOUS_PRINCIPAL,
  type CapabilityId,
  createModuleAuthorizationRecorder,
  EMPTY_MODULE_CONFIGURATION,
  EMPTY_MODULE_STORAGE,
  type ModuleConfiguration,
  type ModuleRouteDefinitionInput,
  type ModuleRouteHandlerContext,
  type ModuleRuntimeServices,
  parseDrizzleMigrationJournal,
  parseModuleManifest,
  parseModuleMigrationPolicy,
  type RegisteredCapability,
} from "@ekklesia/module-sdk";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import moduleSchema, { records } from "../src/schema/index.js";
import moduleRuntime, { recordsCapability } from "../src/server/index.js";

/** A small ABI-v1 executor — no PostgreSQL required for this unit test, which proves the template's
 * module-side Drizzle adapter compiles its query to SQL and shapes the positional result. */
function fakeModuleDatabase(
  rows: readonly { id: string; value: string }[],
): ModuleDatabaseExecutor {
  return Object.freeze({
    abiVersion: 1,
    query: async () => ({
      command: "SELECT",
      fields: [
        { name: "id", typeOid: 2950 },
        { name: "value", typeOid: 25 },
      ],
      rowCount: rows.length,
      rows: rows.map((row) => [row.id, row.value]),
    }),
    transaction: async () => {
      throw new Error("The example read does not start a transaction.");
    },
  }) as unknown as ModuleDatabaseExecutor;
}

async function registerAndCaptureRoutes(): Promise<{
  provided: Map<CapabilityId, unknown>;
  routes: ModuleRouteDefinitionInput<ModuleDatabaseExecutor>[];
}> {
  const provided = new Map<CapabilityId, unknown>();
  const routes: ModuleRouteDefinitionInput<ModuleDatabaseExecutor>[] = [];
  await moduleRuntime.register?.({
    // The template declares no configuration, so it receives an empty snapshot — proof that a
    // backend module needing no settings stays exactly as simple as it was (ADR 0029).
    config: EMPTY_MODULE_CONFIGURATION,
    capabilities: {
      provide(capabilityId, implementation) {
        provided.set(capabilityId, implementation);
      },
      resolve(_capabilityId: CapabilityId): RegisteredCapability | undefined {
        return undefined;
      },
    },
    http: {
      route(definition) {
        routes.push(definition);
      },
    },
    moduleId: "example",
    // The template deliberately declares no realtime channel, proving modules opt in rather than
    // receiving a mandatory feature-specific scaffold.
    realtime: { channel: () => undefined },
  });
  return { provided, routes };
}

describe("module template", () => {
  it("ships a valid product manifest with independently declared primary and display UI", async () => {
    const manifestUrl = new URL("../ekklesia.module.json", import.meta.url);
    const manifestInput = JSON.parse(await readFile(manifestUrl, "utf8")) as unknown;
    const manifest = parseModuleManifest(manifestInput);

    expect(manifest.id).toBe("example");
    expect(manifest.database).toEqual({ abi: 1 });
    expect(manifest.capabilities).toEqual([{ id: "example.records", version: "1.0.0" }]);
    // Manifest version 12: every permission is classified, and has its row and box in the matrix a
    // role is edited as (ADR 0128). All are `internal`, the level of ordinary church data; a
    // protected level would be refused by Core today (ADR 0078).
    expect(manifest.manifestVersion).toBe(12);
    expect(manifest.permissions).toEqual([
      {
        id: "example.records.read",
        label: "Records",
        access: "read",
        baseline: "restricted",
        description: "Read example records.",
        implies: [],
        protection: "internal",
        relationshipGrantable: false,
        scopes: [],
      },
      {
        id: "example.display.view",
        label: "Display",
        access: "read",
        baseline: "restricted",
        description: "View the example full-screen display.",
        implies: [],
        protection: "internal",
        relationshipGrantable: false,
        scopes: [],
      },
      // The scoped-authorization worked example (ADR 0094): held unscoped, or for one board. Also
      // the relationship-grant worked example's (ADR 0096): a board's members hold it there.
      {
        id: "example.notes.read",
        label: "Notes",
        access: "read",
        baseline: "restricted",
        description: "Read the notes on example boards.",
        implies: [],
        protection: "internal",
        relationshipGrantable: true,
        scopes: ["example.board"],
      },
      {
        id: "example.boards.members.manage",
        label: "Board members",
        access: "write",
        baseline: "restricted",
        description: "Add and remove the members of example boards.",
        implies: [],
        protection: "internal",
        relationshipGrantable: false,
        scopes: ["example.board"],
      },
    ]);
    expect(manifest.manifestVersion === 12 ? manifest.scopeTypes : []).toEqual([
      { id: "example.board", description: "One board of example notes." },
    ]);
    // It talks to no outside service, and no earlier version is proven to read this one's data.
    expect(manifest.manifestVersion === 12 ? manifest.externalConnections : null).toEqual([]);
    expect(manifest.manifestVersion === 12 ? manifest.dataReadableBy : null).toEqual([]);
    // It keeps nothing about people, and nobody writes anything here that could name somebody (ADR 0156 §7).
    expect(manifest.manifestVersion === 12 ? manifest.content : null).toEqual([]);
    expect(manifest.manifestVersion === 12 ? manifest.data.kinds : null).toEqual([]);
    // The template declares **no** logical storage bucket, deliberately. Since ADR 0030 a declared
    // bucket is a real requirement: a module that declares one is blocked on an installation with no
    // object-storage provider. A starting point that could not run without S3 configured would be a
    // poor starting point, so storage is something a module author opts into.
    expect(manifest.storage.buckets).toEqual([]);
    expect(manifest.entrypoints.schema).toBe("./dist/schema/index.js");
    expect(manifest.entrypoints.migrations).toBe("./drizzle");
    expect(manifest.entrypoints.ui).toBe("./dist/ui/index.js");
    expect(manifest.entrypoints.display).toEqual({
      artifact: "./dist/display/index.js",
      permission: "example.display.view",
    });
  });

  it("packages a generated stable Drizzle migration and matching policy", async () => {
    const [journalInput, policyInput, packageInput, sql] = await Promise.all([
      readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"),
      readFile(new URL("../drizzle/meta/_ekklesia.json", import.meta.url), "utf8"),
      readFile(new URL("../package.json", import.meta.url), "utf8"),
      readFile(new URL("../drizzle/0000_initial.sql", import.meta.url)),
    ]);
    const journal = parseDrizzleMigrationJournal(JSON.parse(journalInput) as unknown);
    const policy = parseModuleMigrationPolicy(JSON.parse(policyInput) as unknown);
    const packageJson = JSON.parse(packageInput) as {
      devDependencies?: Record<string, string>;
      files?: string[];
    };

    expect(journal.entries.map((entry) => entry.tag)).toEqual([
      "0000_initial",
      "0001_account_links",
      "0002_board_notes",
      "0003_boards",
      "0004_board_members",
    ]);
    expect(policy).toMatchObject({
      moduleId: "example",
      entries: [
        { tag: "0000_initial", destructive: { mode: "none" } },
        { tag: "0001_account_links", destructive: { mode: "none" } },
        { tag: "0002_board_notes", destructive: { mode: "none" } },
        { tag: "0003_boards", destructive: { mode: "none" } },
        { tag: "0004_board_members", destructive: { mode: "none" } },
      ],
    });
    expect(packageJson.devDependencies?.["drizzle-kit"]).toBe("0.31.10");
    expect(packageJson.files).toContain("drizzle");
    expect(createHash("sha256").update(sql).digest("hex")).toBe(
      "e09d6c9995fa2c4bd59b815afc9bb6ded6a2d4e1b3e1d97c10457a94a6a4f2a4",
    );
    expect(sql.toString("utf8")).toContain('CREATE TABLE "example_records"');
    // The account events worked example's tables (ADR 0075 §3, ADR 0085 §6).
    const accountLinks = await readFile(
      new URL("../drizzle/0001_account_links.sql", import.meta.url),
    );
    expect(createHash("sha256").update(accountLinks).digest("hex")).toBe(
      "d2baa34433aebd83cca2834ede445c8a9a53877793f2d5a0665e90ca24a5911c",
    );
    // The scoped-authorization worked example's table (ADR 0094).
    const boardNotes = await readFile(new URL("../drizzle/0002_board_notes.sql", import.meta.url));
    expect(createHash("sha256").update(boardNotes).digest("hex")).toBe(
      "0c0f97c7a1305604ea5f9064311a1ee9a43ba94468710b9c155693b53e531b6f",
    );
    // The scope directory worked example's table (ADR 0095 §8).
    const boards = await readFile(new URL("../drizzle/0003_boards.sql", import.meta.url));
    expect(createHash("sha256").update(boards).digest("hex")).toBe(
      "6d5944fb91c3020a70961d5d58868ae2772df6ddc929f923f1000ab59e361dc3",
    );
    // The relationship-grant worked example's table (ADR 0096).
    const members = await readFile(new URL("../drizzle/0004_board_members.sql", import.meta.url));
    expect(createHash("sha256").update(members).digest("hex")).toBe(
      "8c2704faa02b9e8b9fa64ca79a8332d7a29b04cf1e061ec92b037f05758ca122",
    );
  });

  it("exports the typed runtime definition used by the compiled server entrypoint, registering its example routes database-free", async () => {
    const { provided, routes } = await registerAndCaptureRoutes();

    expect(moduleRuntime).toMatchObject({
      database: { abi: 1 },
      id: "example",
      version: "0.1.0",
    });
    expect(provided.get("example.records")).toBe(recordsCapability);
    // Two unscoped routes, then the three scoped ones (`./scoped-notes.test.ts`), then the two
    // board-member ones (`./board-members.test.ts`).
    expect(routes).toHaveLength(7);
    expect(routes[0]).toMatchObject({
      method: "GET",
      path: "/records",
      permission: "example.records.read",
      // The template's example route demonstrates the explicit no-body contract: a GET route
      // accepts no request body at all.
      maxBodyBytes: 0,
    });
    // ADR 0075 §2's display names (ADR 0088 §8): the worked example of slice 4.
    expect(routes[1]).toMatchObject({
      maxBodyBytes: 0,
      method: "GET",
      path: "/account-links",
      permission: "example.records.read",
    });
  });

  it("shows display names only through the request's resolver, and identifiers alone when it is refused or absent (ADR 0075 §2)", async () => {
    const { routes } = await registerAndCaptureRoutes();
    const route = routes[1];
    if (!route) {
      throw new Error("Expected the display-name example route to be registered.");
    }
    const database: ModuleDatabaseExecutor = Object.freeze({
      abiVersion: 1,
      query: async () => ({
        fields: [{ name: "account_id" }],
        rowCount: 2,
        rows: [{ account_id: "ada" }, { account_id: "grace" }],
      }),
    }) as unknown as ModuleDatabaseExecutor;
    const base = {
      // These routes are unscoped: they never ask, and an unscoped route needs no answer.
      authorization: createModuleAuthorizationRecorder({}).authorization,
      config: EMPTY_MODULE_CONFIGURATION,
      moduleId: "example",
      params: Object.freeze({}),
      principal: ANONYMOUS_PRINCIPAL,
      realtime: { publish: () => undefined },
      services: Object.freeze({ database }),
      storage: EMPTY_MODULE_STORAGE,
    };
    const call = async (accounts: ModuleRouteHandlerContext["accounts"]) =>
      (
        await route.handler(
          new Request("http://localhost/account-links"),
          Object.freeze({ ...base, ...(accounts === undefined ? {} : { accounts }) }),
        )
      ).json();

    const asked: string[][] = [];
    expect(
      await call({
        displayNames: async (ids) => {
          asked.push([...ids]);
          return ids.map((accountId) => ({ accountId, displayName: `Name of ${accountId}` }));
        },
      }),
    ).toEqual({
      links: [
        { accountId: "ada", displayName: "Name of ada" },
        { accountId: "grace", displayName: "Name of grace" },
      ],
      names: true,
    });
    expect(asked).toEqual([["ada", "grace"]]);
    const withoutNames = {
      links: [
        { accountId: "ada", displayName: null },
        { accountId: "grace", displayName: null },
      ],
      names: false,
    };
    expect(
      await call({
        displayNames: async () => {
          throw new AccountLookupError("ACCOUNT_DISPLAY_NAMES_DENIED");
        },
      }),
    ).toEqual(withoutNames);
    expect(await call(undefined)).toEqual(withoutNames);
  });

  it("queries the module's own table through context.services.database in the example route handler", async () => {
    const { routes } = await registerAndCaptureRoutes();
    const route = routes[0];
    if (!route) {
      throw new Error("Expected the example route to be registered.");
    }

    const fakeRows = [{ id: "9d3f9f7e-3b1a-4c9a-8b8e-2b6b1e6f9a11", value: "hello" }];
    const services: ModuleRuntimeServices<ModuleDatabaseExecutor> = Object.freeze({
      database: fakeModuleDatabase(fakeRows),
    });
    const context: ModuleRouteHandlerContext<ModuleDatabaseExecutor> = Object.freeze({
      authorization: createModuleAuthorizationRecorder({}).authorization,
      config: EMPTY_MODULE_CONFIGURATION,
      moduleId: "example",
      params: Object.freeze({}),
      principal: ANONYMOUS_PRINCIPAL,
      realtime: { publish: () => undefined },
      services,
      // The template declares no logical bucket, so it receives storage that refuses every one —
      // present rather than `undefined`, so module code never branches on whether the host has it.
      storage: EMPTY_MODULE_STORAGE,
    });

    const response = await route.handler(new Request("http://localhost/records"), context);

    expect(response).toBeInstanceOf(Response);
    // With no configuration supplied, the handler falls back to the same default the manifest
    // declares. In a real Ekklesia deployment that fallback is unreachable — the platform resolves
    // the declared default before any module code runs — but the accessor is typed `T | undefined`
    // for undeclared keys, so module code still writes it.
    expect(await response.json()).toEqual([{ ...fakeRows[0], value: "Hello, hello" }]);
  });

  it("reads its own declared configuration through context.config, never the environment", async () => {
    const { routes } = await registerAndCaptureRoutes();
    const route = routes[0];
    if (!route) {
      throw new Error("Expected the example route to be registered.");
    }

    const fakeRows = [{ id: "9d3f9f7e-3b1a-4c9a-8b8e-2b6b1e6f9a11", value: "hello" }];
    // A hand-rolled `ModuleConfiguration`: it is a `@ekklesia/contracts` interface, and a module may
    // never import Core, so this is what a module-layer test can legitimately construct. It also
    // demonstrates the portability claim directly — the host that produces this object could be
    // Ekklesia, or a future standalone host reading YAML, and this module cannot tell.
    const config: ModuleConfiguration = Object.freeze({
      get: (key: string) => (key === "greeting" ? "Welcome" : undefined),
      getBoolean: () => undefined,
      getEnum: () => undefined,
      getInteger: () => undefined,
      getSecret: () => undefined,
      getString: (key: string) => (key === "greeting" ? "Welcome" : undefined),
      getUrl: () => undefined,
      has: (key: string) => key === "greeting",
      keys: () => Object.freeze(["greeting"]),
    });
    const context: ModuleRouteHandlerContext<ModuleDatabaseExecutor> = Object.freeze({
      authorization: createModuleAuthorizationRecorder({}).authorization,
      config,
      moduleId: "example",
      params: Object.freeze({}),
      principal: ANONYMOUS_PRINCIPAL,
      realtime: { publish: () => undefined },
      services: Object.freeze({ database: fakeModuleDatabase(fakeRows) }),
      storage: EMPTY_MODULE_STORAGE,
    });

    const response = await route.handler(new Request("http://localhost/records"), context);

    expect(await response.json()).toEqual([{ ...fakeRows[0], value: "Welcome, hello" }]);
  });

  it("declares exactly one configuration key, with a default, and no secret", async () => {
    const manifestUrl = new URL("../ekklesia.module.json", import.meta.url);
    const manifest = parseModuleManifest(
      JSON.parse(await readFile(manifestUrl, "utf8")) as unknown,
    );

    // The template stays the smallest thing that demonstrates the contract: one ordinary key with a
    // safe default. A backend module needing no settings omits `configuration` entirely and remains
    // valid, which the manifest schema's own default proves.
    expect(manifest.configuration).toEqual([
      {
        default: "Hello",
        description: "Prefix this module puts in front of a record value.",
        key: "greeting",
        maxLength: 120,
        required: false,
        type: "string",
      },
    ]);
    expect(manifest.configuration.some((entry) => entry.type === "secret")).toBe(false);
  });

  it("exports plain schema metadata derived from its namespaced module-owned Drizzle schema", () => {
    expect(moduleSchema.moduleId).toBe("example");
    expect(moduleSchema.tables).toEqual([
      { name: "example_account_links", foreignKeys: [] },
      { name: "example_board_notes", foreignKeys: [] },
      { name: "example_boards", foreignKeys: [] },
      { name: "example_handled_account_events", foreignKeys: [] },
      { name: "example_records", foreignKeys: [] },
    ]);
    expect(JSON.parse(JSON.stringify(moduleSchema))).toEqual(moduleSchema);
    expect(getTableConfig(records)).toMatchObject({ name: "example_records", schema: undefined });
  });
});
