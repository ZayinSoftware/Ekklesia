import { describe, expect, it } from "vitest";
import { ModuleContributionError, ModuleUiNavigationError } from "../src/index.js";

/**
 * Errors the host throws into module UI code. A module's browser artifact bundles its own copy of
 * this package, so the host's instance and the module's class are different objects, and `instanceof`
 * must hold across them (issue #30).
 */

/** The same error from another copy of the package: the same name and code, another class. */
function fromAnotherCopy(name: string, code: unknown): Error {
  return Object.assign(new Error("another copy's message"), { code, name });
}

describe.each([
  ["ModuleContributionError", ModuleContributionError, "MODULE_CONTRIBUTION_NOT_UPDATABLE"],
  ["ModuleUiNavigationError", ModuleUiNavigationError, "MODULE_NAVIGATION_PATH_UNKNOWN"],
] as const)("%s", (name, ErrorClass, code) => {
  it("is recognised by instanceof whichever copy of the package made it", () => {
    expect(new (ErrorClass as new (code: string) => Error)(code)).toBeInstanceOf(ErrorClass);
    expect(fromAnotherCopy(name, code)).toBeInstanceOf(ErrorClass);
  });

  it("is nothing else", () => {
    // The name without one of its codes (an inherited property is not a code either), a code without
    // the name, and a value that is no Error.
    expect(fromAnotherCopy(name, "toString")).not.toBeInstanceOf(ErrorClass);
    expect(fromAnotherCopy(name, undefined)).not.toBeInstanceOf(ErrorClass);
    expect(fromAnotherCopy("Error", code)).not.toBeInstanceOf(ErrorClass);
    expect({ code, name }).not.toBeInstanceOf(ErrorClass);
    expect(undefined).not.toBeInstanceOf(ErrorClass);
  });
});
