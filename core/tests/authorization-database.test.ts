import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";

const poolConstructor = vi.hoisted(() => vi.fn());

vi.mock("pg", () => ({ Pool: poolConstructor }));

import {
  AuthorizationDatabaseError,
  createAuthorizationDrizzleDatabase,
  createAuthorizationDrizzleView,
} from "../src/authorization/database.js";

describe("Core authorization Drizzle database composition", () => {
  it("does not construct a pool merely because the module is imported", () => {
    expect(poolConstructor).not.toHaveBeenCalled();
  });

  it.each([
    "",
    "   ",
    "not-a-database-url",
    "https://admin:do-not-log@db.example.test/database",
  ])("rejects an invalid connection string without exposing it (%s)", (connectionString) => {
    let captured: unknown;
    try {
      createAuthorizationDrizzleDatabase(connectionString);
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(AuthorizationDatabaseError);
    expect(captured).toMatchObject({ code: "AUTHORIZATION_DATABASE_CONFIGURATION_INVALID" });
    const publicText = `${String(captured)}\n${
      captured instanceof Error ? (captured.stack ?? "") : ""
    }`;
    if (connectionString) {
      expect(publicText).not.toContain(connectionString);
    }
    expect(poolConstructor).not.toHaveBeenCalled();
  });

  it("explicitly constructs the pool only when called, with the authorization schema attached", () => {
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on: vi.fn() };
    });

    const handle = createAuthorizationDrizzleDatabase(
      "postgresql://operator:do-not-log@example.test/ekklesia",
    );

    expect(poolConstructor).toHaveBeenCalledTimes(1);
    expect(handle.db).toBeDefined();
    expect(typeof handle.close).toBe("function");
    expect(Object.isFrozen(handle)).toBe(true);
  });

  it("passes the connection timeout through to the pool configuration", () => {
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on: vi.fn() };
    });
    poolConstructor.mockClear();

    createAuthorizationDrizzleDatabase("postgresql://example.test/ekklesia", {
      connectionTimeoutMs: 5_000,
    });

    expect(poolConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ connectionTimeoutMillis: 5_000 }),
    );
  });

  it("passes the operation timeout through to the pool configuration as both query_timeout and statement_timeout", () => {
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on: vi.fn() };
    });
    poolConstructor.mockClear();

    createAuthorizationDrizzleDatabase("postgresql://example.test/ekklesia", {
      operationTimeoutMs: 7_500,
    });

    expect(poolConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ query_timeout: 7_500, statement_timeout: 7_500 }),
    );
  });

  it("does not set query_timeout, statement_timeout, or connectionTimeoutMillis when no timeout is configured", () => {
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on: vi.fn() };
    });
    poolConstructor.mockClear();

    createAuthorizationDrizzleDatabase("postgresql://example.test/ekklesia");

    const [poolConfig] = poolConstructor.mock.calls[0] as [Record<string, unknown>];
    expect(poolConfig).not.toHaveProperty("query_timeout");
    expect(poolConfig).not.toHaveProperty("statement_timeout");
    expect(poolConfig).not.toHaveProperty("connectionTimeoutMillis");
  });

  it.each([
    ["operationTimeoutMs", 0],
    ["operationTimeoutMs", -1],
    ["operationTimeoutMs", Number.NaN],
    ["operationTimeoutMs", 1.5],
    ["operationTimeoutMs", 2_147_483_648],
    ["connectionTimeoutMs", 0],
    ["connectionTimeoutMs", -1],
    ["connectionTimeoutMs", Number.NaN],
  ] as const)("rejects an invalid %s (%s) without constructing a pool and without leaking the value", (optionName, value) => {
    poolConstructor.mockClear();

    let captured: unknown;
    try {
      createAuthorizationDrizzleDatabase("postgresql://example.test/ekklesia", {
        [optionName]: value,
      });
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(AuthorizationDatabaseError);
    expect(captured).toMatchObject({ code: "AUTHORIZATION_DATABASE_CONFIGURATION_INVALID" });
    const publicText = `${String(captured)}\n${
      captured instanceof Error ? (captured.stack ?? "") : ""
    }`;
    expect(publicText).not.toContain(String(value));
    expect(poolConstructor).not.toHaveBeenCalled();
  });

  it("listens for errors on the pool and on every client it hands out, so a connection the server ends never becomes an uncaught exception (#229)", () => {
    const on = vi.fn();
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on };
    });

    createAuthorizationDrizzleDatabase("postgresql://example.test/ekklesia");

    expect(on).toHaveBeenCalledWith("error", expect.any(Function));
    const handler = on.mock.calls.find((call) => call[0] === "error")?.[1] as
      | ((error: unknown) => void)
      | undefined;
    expect(() =>
      handler?.(new Error("terminating connection due to administrator command")),
    ).not.toThrow();

    // The pool listens only on its idle clients: a client held by a caller, inside a transaction
    // when the database restarts, needs a listener of its own from when it connects.
    const connected = on.mock.calls.find((call) => call[0] === "connect")?.[1] as
      | ((client: { on: (event: string, listener: (error: unknown) => void) => void }) => void)
      | undefined;
    expect(connected).toBeTypeOf("function");
    const clientOn = vi.fn();
    connected?.({ on: clientOn });
    expect(clientOn).toHaveBeenCalledWith("error", expect.any(Function));
    const clientHandler = clientOn.mock.calls[0]?.[1] as ((error: unknown) => void) | undefined;
    expect(() => clientHandler?.(new Error("Connection terminated unexpectedly"))).not.toThrow();
  });
});

describe("createAuthorizationDrizzleView", () => {
  it("wraps an externally owned pool without constructing, registering an error listener on, or closing one itself", () => {
    poolConstructor.mockClear();
    const fakePool = { end: vi.fn(), on: vi.fn(), query: vi.fn() };

    // A minimal fake pg.Pool double is sufficient — this test proves
    // createAuthorizationDrizzleView never touches the pool beyond wrapping it.
    const db = createAuthorizationDrizzleView(fakePool as unknown as Pool);

    expect(db).toBeDefined();
    expect(poolConstructor).not.toHaveBeenCalled();
    expect(fakePool.on).not.toHaveBeenCalled();
    expect(fakePool.end).not.toHaveBeenCalled();
  });
});
