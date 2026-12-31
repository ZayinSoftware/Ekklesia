import { describe, expect, it, vi } from "vitest";

const poolConstructor = vi.hoisted(() => vi.fn());

vi.mock("pg", () => ({ Pool: poolConstructor }));

import { createValidatedPostgresPool, PostgresPoolError } from "../src/database/pool.js";

describe("createValidatedPostgresPool", () => {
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
      createValidatedPostgresPool(connectionString);
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(PostgresPoolError);
    expect(captured).toMatchObject({ code: "POSTGRES_POOL_CONFIGURATION_INVALID" });
    const publicText = `${String(captured)}\n${
      captured instanceof Error ? (captured.stack ?? "") : ""
    }`;
    if (connectionString) {
      expect(publicText).not.toContain(connectionString);
    }
    expect(poolConstructor).not.toHaveBeenCalled();
  });

  it("explicitly constructs the pool only when called", () => {
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on: vi.fn() };
    });

    const handle = createValidatedPostgresPool(
      "postgresql://operator:do-not-log@example.test/ekklesia",
    );

    expect(poolConstructor).toHaveBeenCalledTimes(1);
    expect(handle.pool).toBeDefined();
    expect(typeof handle.close).toBe("function");
    expect(Object.isFrozen(handle)).toBe(true);
  });

  it("passes the connection timeout through to the pool configuration", () => {
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on: vi.fn() };
    });
    poolConstructor.mockClear();

    createValidatedPostgresPool("postgresql://example.test/ekklesia", {
      connectionTimeoutMs: 5_000,
    });

    expect(poolConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ connectionTimeoutMillis: 5_000 }),
    );
  });

  it("passes the operation timeout through as both query_timeout and statement_timeout", () => {
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on: vi.fn() };
    });
    poolConstructor.mockClear();

    createValidatedPostgresPool("postgresql://example.test/ekklesia", {
      operationTimeoutMs: 7_500,
    });

    expect(poolConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ query_timeout: 7_500, statement_timeout: 7_500 }),
    );
  });

  it("bounds the pool only when asked to (ADR 0153 §3)", () => {
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on: vi.fn() };
    });
    poolConstructor.mockClear();

    createValidatedPostgresPool("postgresql://example.test/ekklesia", { maxConnections: 5 });
    createValidatedPostgresPool("postgresql://example.test/ekklesia");

    expect(poolConstructor.mock.calls[0]?.[0]).toMatchObject({ max: 5 });
    expect(poolConstructor.mock.calls[1]?.[0]).not.toHaveProperty("max");
  });

  it.each([
    ["maxConnections", 0],
    ["maxConnections", 2.5],
    ["operationTimeoutMs", 0],
    ["operationTimeoutMs", -1],
    ["operationTimeoutMs", Number.NaN],
    ["connectionTimeoutMs", 0],
    ["connectionTimeoutMs", -1],
  ] as const)("rejects an invalid %s (%s) without constructing a pool and without leaking the value", (optionName, value) => {
    poolConstructor.mockClear();

    let captured: unknown;
    try {
      createValidatedPostgresPool("postgresql://example.test/ekklesia", {
        [optionName]: value,
      });
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(PostgresPoolError);
    expect(captured).toMatchObject({ code: "POSTGRES_POOL_CONFIGURATION_INVALID" });
    expect(poolConstructor).not.toHaveBeenCalled();
  });

  it("listens for errors on the pool and on every client it hands out, so a connection the server ends never becomes an uncaught exception (#229)", () => {
    const on = vi.fn();
    poolConstructor.mockImplementation(function fakePool() {
      return { end: async () => undefined, on };
    });

    createValidatedPostgresPool("postgresql://example.test/ekklesia");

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
