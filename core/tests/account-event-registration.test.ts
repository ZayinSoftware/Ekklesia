import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModuleAccountStatusLookup, ModuleDatabaseExecutor } from "@ekklesia/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ModuleRuntimeError,
  type ModuleRuntimeServicesLookup,
  startModuleRuntime,
} from "../src/modules/index.js";

/**
 * Account event subscriptions in the module runtime (ADR 0075 §3, §7; ADR 0085 §1, §6.4; plan task
 * 11): the registrar exists only for a module whose manifest declares account events; a handler for
 * each declared type and exactly one reconciler are required; the status lookup reaches the runtime
 * context of a declaring module only; and nothing a module receives carries a consumer, a
 * generation, a claim, a cursor, or a snapshot.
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
  const key = `ekklesia.account-events.test.${recorders.length}.${Math.random()}`;
  const symbol = Symbol.for(key);
  const values: string[] = [];
  (globalThis as unknown as Record<PropertyKey, unknown>)[symbol] = values;
  recorders.push(symbol);
  return { values, expression: `globalThis[Symbol.for(${JSON.stringify(key)})]` };
}

const compatibility = { moduleSdk: ">=0.2.0 <0.3.0", platform: ">=0.2.10 <0.3.0" };

async function moduleWith(
  id: string,
  events: readonly string[],
  register: string,
  start = "",
): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-account-events-"));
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
      manifestVersion: 10,
      id,
      name: id,
      version: "0.1.0",
      compatibility,
      database: { abi: 1 },
      capabilities: [],
      permissions: [],
      account: { events: events.map((type) => ({ type, version: 1 })) },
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

const lookup: ModuleAccountStatusLookup = Object.freeze({ status: vi.fn(async () => []) });

async function start(directory: string, id: string) {
  return startModuleRuntime({
    accountStatus: lookup,
    moduleSdkVersion: "0.2.10",
    modulesDirectory: directory,
    platformVersion: "0.2.10",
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

const handleBoth = `
  context.accounts.handle("core.account.created", () => {});
  context.accounts.handle("core.account.deleted", () => {});
  context.accounts.reconcile(() => {});`;

describe("account event registration (ADR 0075 §7)", () => {
  it("gives a declaring module the registrar and the status lookup, and publishes its subscription", async () => {
    const seen = recorder();
    const directory = await moduleWith(
      "people",
      ["core.account.created", "core.account.deleted"],
      `${seen.expression}.push("register:" + Object.keys(context).sort().join(",") + ":" + Object.keys(context.accounts).sort().join(","));
       ${handleBoth}`,
      `${seen.expression}.push("start:" + Object.keys(context).sort().join(",") + ":" + Object.keys(context.accounts).sort().join(","));`,
    );
    const runtime = await start(directory, "people");
    expect(seen.values).toEqual([
      "register:accounts,capabilities,config,http,moduleId,realtime:handle,reconcile",
      "start:accounts,capabilities,config,moduleId,realtime,services,storage,whenOpen:status",
    ]);
    const [subscription] = runtime.accountEventSubscriptions;
    expect(subscription?.moduleId).toBe("people");
    expect(subscription?.subscriptionId).toBe("account-events");
    expect([...(subscription?.versions ?? [])]).toEqual([
      ["core.account.created", 1],
      ["core.account.deleted", 1],
    ]);
    expect([...(subscription?.handlers.keys() ?? [])].sort()).toEqual([
      "core.account.created",
      "core.account.deleted",
    ]);
    await runtime.stop();
  });

  it("gives a module that declares no account events neither the registrar nor the lookup", async () => {
    const seen = recorder();
    const directory = await moduleWith(
      "quiet",
      [],
      `${seen.expression}.push(String("accounts" in context));`,
      `${seen.expression}.push(String("accounts" in context));`,
    );
    const runtime = await start(directory, "quiet");
    expect(seen.values).toEqual(["false", "false"]);
    expect(runtime.accountEventSubscriptions).toEqual([]);
    await runtime.stop();
  });

  it("fails registration for an undeclared type, a second handler or reconciler, or a non-function", async () => {
    const cases: [string, string][] = [
      [
        `context.accounts.handle("core.account.identity-changed", () => {}); ${handleBoth}`,
        "MODULE_ACCOUNT_EVENT_UNDECLARED",
      ],
      [
        `context.accounts.handle("core.account.created", () => {}); ${handleBoth}`,
        "MODULE_ACCOUNT_EVENT_HANDLER_DUPLICATE",
      ],
      [
        `${handleBoth} context.accounts.reconcile(() => {});`,
        "MODULE_ACCOUNT_RECONCILER_DUPLICATE",
      ],
      [
        `context.accounts.handle("core.account.created", "not a function"); ${handleBoth}`,
        "MODULE_ACCOUNT_EVENT_HANDLER_INVALID",
      ],
    ];
    for (const [register, code] of cases) {
      const directory = await moduleWith(
        "people",
        ["core.account.created", "core.account.deleted"],
        register,
      );
      expect(await issuesOf(directory, "people"), code).toEqual([code]);
    }
  });

  it("fails registration when a declared type has no handler, or no reconciler is bound", async () => {
    const missingHandler = await moduleWith(
      "people",
      ["core.account.created", "core.account.deleted"],
      `context.accounts.handle("core.account.created", () => {}); context.accounts.reconcile(() => {});`,
    );
    expect(await issuesOf(missingHandler, "people")).toEqual([
      "MODULE_ACCOUNT_EVENT_HANDLER_MISSING",
    ]);
    const missingReconciler = await moduleWith(
      "people",
      ["core.account.created"],
      `context.accounts.handle("core.account.created", () => {});`,
    );
    expect(await issuesOf(missingReconciler, "people")).toEqual([
      "MODULE_ACCOUNT_RECONCILER_MISSING",
    ]);
  });

  it("exposes no consumer, generation, claim, cursor, or snapshot to the module", async () => {
    const seen = recorder();
    const directory = await moduleWith(
      "people",
      ["core.account.created"],
      `${seen.expression}.push(JSON.stringify(Object.getOwnPropertyNames(context.accounts)));
       context.accounts.handle("core.account.created", () => {});
       context.accounts.reconcile(() => {});`,
    );
    const runtime = await start(directory, "people");
    expect(seen.values).toEqual([JSON.stringify(["handle", "reconcile"])]);
    for (const value of seen.values) {
      expect(value).not.toMatch(/consumer|generation|claim|cursor|snapshot/u);
    }
    await runtime.stop();
  });
});
