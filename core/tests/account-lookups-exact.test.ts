import { createAuthenticatedPrincipal, type EkklesiaUserId } from "@ekklesia/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  createAccountDisplayNameResolver,
  type DisplayNameQueryable,
} from "../src/account/display-names.js";
import type { AuthorizationEvaluator } from "../src/authorization/evaluator.js";
import {
  type AccountStatusQueryable,
  createAccountStatusLookup,
} from "../src/events/account-status.js";

const cp = (...points: number[]) => String.fromCodePoint(...points);
const NBSP_A = `${cp(0xa0)}a`;
const ASTRAL_65 = cp(0x1f464).repeat(65);
const LONE_SURROGATE = `a${String.fromCharCode(0xd800)}b`;
const WITH_NUL = `a${String.fromCharCode(0)}b`;
const ids = (...values: string[]) => values as EkklesiaUserId[];

/** A database holding these Accounts, which records every value it was asked about. */
function accounts(rows: readonly { id: string; name?: string; deactivated?: boolean }[]) {
  const asked: string[][] = [];
  const query = vi.fn(async (_text: string, values?: unknown[]) => {
    const wanted = (values?.[0] ?? []) as string[];
    asked.push([...wanted]);
    return {
      rows: rows
        .filter((row) => wanted.includes(row.id))
        .map((row) => ({
          deactivated: row.deactivated === true,
          id: row.id,
          name: row.name ?? "",
        })),
    };
  });
  return {
    asked,
    queryable: { query } as unknown as AccountStatusQueryable & DisplayNameQueryable,
  };
}

const allowAll = {
  authorize: vi.fn(async () => ({ allowed: true })),
} as unknown as AuthorizationEvaluator;

describe("the Account status lookup is exact (ADR 0100, step 273a)", () => {
  it("answers an Account 273a can't handle yet with its real status, never `absent`", async () => {
    // The regression: `[U+00A0]a` and 65 astral characters were skipped, and so answered `absent`,
    // which ADR 0085 treats as final: a module would remove or unlink an Account that exists.
    const db = accounts([{ id: NBSP_A }, { deactivated: true, id: ASTRAL_65 }, { id: "a" }]);
    const results = await createAccountStatusLookup(db.queryable).status(
      ids(NBSP_A, ASTRAL_65, "a", "missing"),
    );
    expect(results).toEqual([
      { accountId: NBSP_A, status: "active" },
      { accountId: ASTRAL_65, status: "deactivated" },
      { accountId: "a", status: "active" },
      { accountId: "missing", status: "absent" },
    ]);
    // Each value was asked about exactly, as itself.
    expect(db.asked).toEqual([[NBSP_A, ASTRAL_65, "a", "missing"]]);
  });

  it("never reports `[U+00A0]a` with `a`'s status", async () => {
    const db = accounts([{ deactivated: true, id: "a" }]);
    const [result] = await createAccountStatusLookup(db.queryable).status(ids(NBSP_A));
    expect(result).toEqual({ accountId: NBSP_A, status: "absent" });
  });

  it.each([
    ["a lone surrogate", LONE_SURROGATE],
    ["U+0000", WITH_NUL],
    ["an empty string", ""],
  ])("refuses %s before any query, rather than answer `absent`", async (_label, value) => {
    const db = accounts([]);
    await expect(createAccountStatusLookup(db.queryable).status(ids("a", value))).rejects.toThrow(
      TypeError,
    );
    expect(db.asked).toEqual([]);
  });
});

describe("display names are exact (ADR 0100, step 273a)", () => {
  const principal = createAuthenticatedPrincipal("viewer");

  it("names an Account 273a can't handle yet, rather than answering no name", async () => {
    const db = accounts([
      { id: NBSP_A, name: "Ada" },
      { id: "a", name: "Bea" },
    ]);
    const resolver = createAccountDisplayNameResolver({
      declared: true,
      evaluator: allowAll,
      principal,
      queryable: db.queryable,
    });
    expect(await resolver.displayNames(ids(NBSP_A, "a"))).toEqual([
      { accountId: NBSP_A, displayName: "Ada" },
      { accountId: "a", displayName: "Bea" },
    ]);
  });

  it.each([
    ["a lone surrogate", LONE_SURROGATE],
    ["U+0000", WITH_NUL],
  ])("refuses %s before any query", async (_label, value) => {
    const db = accounts([]);
    const resolver = createAccountDisplayNameResolver({
      declared: true,
      evaluator: allowAll,
      principal,
      queryable: db.queryable,
    });
    await expect(resolver.displayNames(ids(value))).rejects.toThrow(TypeError);
    expect(db.asked).toEqual([]);
  });
});
