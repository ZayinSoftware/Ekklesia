import { moduleIdSchema, permissionIdSchema, scopeTypeIdSchema } from "@ekklesia/contracts";
import { isModuleId, isPermissionId, isScopeTypeId } from "@ekklesia/shell";
import { describe, expect, it } from "vitest";

/**
 * The shell may not import `@ekklesia/contracts` (ADR 0024), so it keeps its own copy of the
 * namespaced identifier grammar (`surfaces/shell/src/namespaced-identifier.ts`). Its review routes
 * and the host commands it offers to copy rest on that copy (ADR 0097 design §3.17, task 19d): a
 * permission id it accepts is placed in a command after `--permission`, unquoted. This holds the two
 * equal, so the shell can never accept an id the contract refuses, or refuse one the contract
 * accepts.
 */

const ALPHABET = "abcz09-.A_ :/;$`'\"\\\n\t%é‏";

/** A seeded generator, so a failure reproduces exactly. */
function generator(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

function corpus(): string[] {
  const fixed = [
    "",
    "a",
    "a.",
    ".a",
    "a.b",
    "ab",
    "a.b.c",
    "core.authorization.roles.manage",
    "example.boards.edit",
    "example-x.boards-y.edit-z",
    "example.boards-.edit",
    "example.-boards",
    "example..boards",
    "example.boards.",
    "Example.boards",
    "example.Boards",
    "1example.boards",
    "example.1boards",
    "example.b1",
    "example.b-1",
    "-example.boards",
    "--permission",
    "example.boards edit",
    "example.boards\n",
    "example.boards;rm",
    "example.boards$x",
    "exämple.boards",
    "example.boards‏",
    "example%2Eboards",
    `a.${"b".repeat(92)}`,
    `a.${"b".repeat(93)}`,
    `a.${"b".repeat(94)}`,
    `a.${"b".repeat(157)}`,
    `a.${"b".repeat(158)}`,
    `a.${"b".repeat(159)}`,
    // Module ids (the local grammar): none of the above that holds a dot is one.
    "example",
    "my-module",
    "m2",
    "2module",
    "-example",
    "example-",
    "my--module",
    "Example",
    ":platform",
    "exam\u200bple",
    "exam\u0007ple",
    `a${"b".repeat(63)}`,
    `a${"b".repeat(64)}`,
  ];
  const random = generator(19);
  const generated: string[] = [];
  for (let index = 0; index < 4000; index += 1) {
    const length = 1 + Math.floor(random() * 24);
    let value = "";
    for (let position = 0; position < length; position += 1) {
      value += ALPHABET[Math.floor(random() * ALPHABET.length)];
    }
    generated.push(value);
  }
  return [...fixed, ...generated];
}

describe("the shell's identifier grammar", () => {
  it("accepts exactly the permission ids the contract accepts", () => {
    for (const value of corpus()) {
      expect(isPermissionId(value), JSON.stringify(value)).toBe(
        permissionIdSchema.safeParse(value).success,
      );
    }
  });

  it("accepts exactly the scope-type ids the contract accepts", () => {
    for (const value of corpus()) {
      expect(isScopeTypeId(value), JSON.stringify(value)).toBe(
        scopeTypeIdSchema.safeParse(value).success,
      );
    }
  });

  it("accepts exactly the module ids the contract accepts", () => {
    for (const value of corpus()) {
      expect(isModuleId(value), JSON.stringify(value)).toBe(
        moduleIdSchema.safeParse(value).success,
      );
    }
  });

  it("refuses anything that isn't text", () => {
    for (const value of [undefined, null, 1, true, {}, ["a.b"]]) {
      expect(isPermissionId(value)).toBe(false);
      expect(isScopeTypeId(value)).toBe(false);
      expect(isModuleId(value)).toBe(false);
    }
  });

  it("is tested on a corpus that holds both answers", () => {
    const values = corpus();
    expect(
      values.filter((value) => permissionIdSchema.safeParse(value).success).length,
    ).toBeGreaterThan(10);
    expect(
      values.filter((value) => !permissionIdSchema.safeParse(value).success).length,
    ).toBeGreaterThan(10);
    expect(
      values.filter((value) => moduleIdSchema.safeParse(value).success).length,
    ).toBeGreaterThan(10);
  });
});
