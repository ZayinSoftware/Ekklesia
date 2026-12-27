import { describe, expect, it } from "vitest";
import { AccountLookupError, ModuleRealtimeError } from "../src/index.js";

/**
 * Errors Core throws into module code. An installed module bundles its own copy of this package (ADR
 * 0049), so Core's instance and the module's class are different objects, and `instanceof` must hold
 * across them (issue #30). `packages/module-pack/tests/template-package.test.ts` proves the same
 * through a real packaged module.
 */

/** The same error from another copy of the package: the same name and code, another class. */
function fromAnotherCopy(name: string, code: unknown): Error {
  return Object.assign(new Error("another copy's message"), { code, name });
}

describe.each([
  ["AccountLookupError", AccountLookupError, "ACCOUNT_DISPLAY_NAMES_DENIED"],
  ["ModuleRealtimeError", ModuleRealtimeError, "REALTIME_PAYLOAD_TOO_LARGE"],
] as const)("%s", (name, ErrorClass, code) => {
  it("is recognised by instanceof whichever copy of the package made it", () => {
    expect(new (ErrorClass as new (code: string) => Error)(code)).toBeInstanceOf(ErrorClass);
    expect(fromAnotherCopy(name, code)).toBeInstanceOf(ErrorClass);
  });

  it("is nothing else", () => {
    // The name without one of its codes, a code without the name, and a value that is no Error.
    expect(fromAnotherCopy(name, "SOMETHING_ELSE")).not.toBeInstanceOf(ErrorClass);
    expect(fromAnotherCopy(name, undefined)).not.toBeInstanceOf(ErrorClass);
    expect(fromAnotherCopy("Error", code)).not.toBeInstanceOf(ErrorClass);
    expect({ code, name }).not.toBeInstanceOf(ErrorClass);
    expect(undefined).not.toBeInstanceOf(ErrorClass);
  });
});
