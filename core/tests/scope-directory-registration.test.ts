import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS,
  type ModuleDatabaseExecutor,
} from "@ekklesia/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ModuleRuntimeError,
  type ModuleRuntimeServicesLookup,
  startModuleRuntime,
} from "../src/modules/index.js";

/**
 * Scope directories in the module runtime (ADR 0095 §1): the registrar exists only during `register`
 * of a module whose manifest declares scope types; one directory per declared type, at most once,
 * with a `labels` function, an optional `contains` function, and an optional `within` only beside
 * `contains`; the functions as registered; and a module whose registration fails publishes none.
 */

const directories: string[] = [];
const recorders: symbol[] = [];

afterEach(async () => {
  for (const symbol of recorders.splice(0)) {
    delete (globalThis as unknown as Record<PropertyKey, unknown>)[symbol];
  }
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

function recorder(): { values: string[]; expression: string } {
  const key = `ekklesia.scope-directories.test.${recorders.length}.${Math.random()}`;
  const symbol = Symbol.for(key);
  const values: string[] = [];
  (globalThis as unknown as Record<PropertyKey, unknown>)[symbol] = values;
  recorders.push(symbol);
  return { values, expression: `globalThis[Symbol.for(${JSON.stringify(key)})]` };
}

async function moduleWith(
  id: string,
  scopeTypes: readonly string[],
  register: string,
  start = "",
  manifestVersion: 10 | 11 | 12 = 10,
): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-scope-directories-"));
  directories.push(directory);
  const moduleDirectory = path.join(directory, id);
  await mkdir(path.join(moduleDirectory, "dist/server"), { recursive: true });
  await writeFile(
    path.join(moduleDirectory, "package.json"),
    JSON.stringify({
      name: `@test/${id}`,
      version: "0.1.0",
      type: "module",
      ekklesia: { layer: "module" },
    }),
  );
  await writeFile(
    path.join(moduleDirectory, "ekklesia.module.json"),
    JSON.stringify({
      ...(manifestVersion === 10 ? {} : { dataReadableBy: [], externalConnections: [] }),
      ...(manifestVersion === 12 ? { content: [] } : {}),
      manifestVersion,
      id,
      name: id,
      version: "0.1.0",
      compatibility: {
        moduleSdk: ">=0.2.0 <0.3.0",
        platform: `>=${MODULE_MANIFEST_FIRST_PLATFORM_VERSIONS[manifestVersion]} <0.3.0`,
      },
      database: { abi: 1 },
      capabilities: [],
      permissions: [],
      scopeTypes: scopeTypes.map((type) => ({ id: type, description: `The ${type} scope.` })),
      entrypoints: { server: "./dist/server/index.js" },
    }),
  );
  await writeFile(
    path.join(moduleDirectory, "dist/server/index.js"),
    `export default { database: { abi: 1 }, id: ${JSON.stringify(id)}, version: "0.1.0",
       register(context) { ${register} }, start(context) { ${start} } };`,
  );
  return directory;
}

function services(id: string): ModuleRuntimeServicesLookup {
  const executor = Object.freeze({
    abiVersion: 1,
    query: vi.fn(),
    transaction: vi.fn(),
  }) as unknown as ModuleDatabaseExecutor;
  return new Map([[id, Object.freeze({ database: executor })]]);
}

async function start(directory: string, id: string) {
  return startModuleRuntime({
    moduleSdkVersion: "0.2.17",
    modulesDirectory: directory,
    platformVersion: "0.2.17",
    services: services(id),
  });
}

async function issuesOf(directory: string, id: string): Promise<string[]> {
  try {
    const runtime = await start(directory, id);
    await runtime.stop();
  } catch (error) {
    if (error instanceof ModuleRuntimeError) {
      return error.issues.map((issue) => issue.code);
    }
    throw error;
  }
  return [];
}

describe("scope directory registration (ADR 0095 §1)", () => {
  it.each([
    10, 11, 12,
  ] as const)("gives a declaring module (manifest version %i) the registrar during register only, and publishes its directories", async (manifestVersion) => {
    const seen = recorder();
    const directory = await moduleWith(
      "people",
      ["people.team", "people.site"],
      `${seen.expression}.push("register:" + Object.keys(context).sort().join(",") + ":" + Object.keys(context.scopes).sort().join(","));
       context.scopes.directory("people.team", {
         labels: () => [{ label: "Team" }],
         contains: () => true,
       });
       context.scopes.directory("people.site", { labels: () => [] });`,
      `${seen.expression}.push("start:" + Object.keys(context).sort().join(","));`,
      manifestVersion,
    );
    const runtime = await start(directory, "people");
    try {
      expect(seen.values).toEqual([
        "register:capabilities,config,http,moduleId,realtime,scopes:directory",
        "start:capabilities,config,moduleId,realtime,services,storage,whenOpen",
      ]);
      expect([...runtime.scopeDirectories.keys()].sort()).toEqual(["people.site", "people.team"]);
      const team = runtime.scopeDirectories.get("people.team");
      expect(team?.moduleId).toBe("people");
      expect(team?.scopeType).toBe("people.team");
      expect(Object.isFrozen(team)).toBe(true);
      expect(typeof team?.directory.contains).toBe("function");
      expect(runtime.scopeDirectories.get("people.site")?.directory.contains).toBeUndefined();
    } finally {
      await runtime.stop();
    }
  });

  it("gives a module that declares no scope type no registrar, and publishes nothing", async () => {
    const seen = recorder();
    const directory = await moduleWith(
      "notes",
      [],
      `${seen.expression}.push(String("scopes" in context));`,
    );
    const runtime = await start(directory, "notes");
    try {
      expect(seen.values).toEqual(["false"]);
      expect(runtime.scopeDirectories.size).toBe(0);
    } finally {
      await runtime.stop();
    }
  });

  it("lets a module provide no directory for a declared type: its labels stay hidden", async () => {
    const directory = await moduleWith("people", ["people.team"], "");
    const runtime = await start(directory, "people");
    try {
      expect(runtime.scopeDirectories.size).toBe(0);
    } finally {
      await runtime.stop();
    }
  });

  it.each([
    [
      "a type its manifest does not declare",
      `context.scopes.directory("people.site", { labels: () => [] });`,
      "MODULE_SCOPE_DIRECTORY_UNDECLARED",
    ],
    [
      "another module's type",
      `context.scopes.directory("other.team", { labels: () => [] });`,
      "MODULE_SCOPE_DIRECTORY_UNDECLARED",
    ],
    [
      "a type that is not a string",
      `context.scopes.directory(42, { labels: () => [] });`,
      "MODULE_SCOPE_DIRECTORY_UNDECLARED",
    ],
    [
      "a second directory for one type",
      `context.scopes.directory("people.team", { labels: () => [] });
       context.scopes.directory("people.team", { labels: () => [] });`,
      "MODULE_SCOPE_DIRECTORY_DUPLICATE",
    ],
    [
      "a directory without labels",
      `context.scopes.directory("people.team", { contains: () => true });`,
      "MODULE_SCOPE_DIRECTORY_INVALID",
    ],
    [
      "a contains that is not a function",
      `context.scopes.directory("people.team", { labels: () => [], contains: true });`,
      "MODULE_SCOPE_DIRECTORY_INVALID",
    ],
    [
      "a within that is not a function",
      `context.scopes.directory("people.team", { labels: () => [], within: [] });`,
      "MODULE_SCOPE_DIRECTORY_INVALID",
    ],
    [
      "a within without contains, which would list what every decision refuses",
      `context.scopes.directory("people.team", { labels: () => [], within: () => ({ scopes: [], more: false }) });`,
      "MODULE_SCOPE_DIRECTORY_INVALID",
    ],
    [
      "no directory object",
      `context.scopes.directory("people.team", null);`,
      "MODULE_SCOPE_DIRECTORY_INVALID",
    ],
  ])("fails registration for %s", async (_name, register, code) => {
    const directory = await moduleWith("people", ["people.team"], register);
    expect(await issuesOf(directory, "people")).toEqual([code]);
  });

  it("keeps the functions as registered, whatever the module does to its object afterwards", async () => {
    const directory = await moduleWith(
      "people",
      ["people.team"],
      `const team = { labels: () => [], contains: () => false, within: () => ({ scopes: [], more: false }) };
       context.scopes.directory("people.team", team);
       team.contains = () => true;
       delete team.within;`,
    );
    const runtime = await start(directory, "people");
    try {
      const registered = runtime.scopeDirectories.get("people.team")?.directory;
      expect(Object.isFrozen(registered)).toBe(true);
      expect(
        await registered?.contains?.({
          child: "people.team:a",
          parent: "people.team:b",
          services: {} as never,
        }),
      ).toBe(false);
      expect(typeof registered?.within).toBe("function");
    } finally {
      await runtime.stop();
    }
  });

  it("publishes no directory for a module whose registration fails afterwards", async () => {
    const directory = await moduleWith(
      "people",
      ["people.team"],
      `context.scopes.directory("people.team", { labels: () => [] });
       throw new Error("later failure");`,
    );
    expect(await issuesOf(directory, "people")).toEqual(["MODULE_REGISTER_FAILED"]);
  });

  it("freezes the registrar", async () => {
    const seen = recorder();
    const directory = await moduleWith(
      "people",
      ["people.team"],
      `${seen.expression}.push(String(Object.isFrozen(context.scopes)));`,
    );
    const runtime = await start(directory, "people");
    try {
      expect(seen.values).toEqual(["true"]);
    } finally {
      await runtime.stop();
    }
  });
});
