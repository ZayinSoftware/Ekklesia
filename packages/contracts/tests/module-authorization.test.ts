import { describe, expect, it } from "vitest";
import { ModuleAuthorizationDeniedError, ModuleAuthorizationUsageError } from "../src/index.js";

/**
 * The module-facing authorization errors (ADR 0094 §4). An installed module bundles its own copy of
 * this package (ADR 0049), so Core's instance and a module's class are different objects: `instanceof`
 * must hold across them (issue #250).
 */

/** Another copy of the package's classes, as a bundled module would have: same names and codes. */
class OtherCopyDenied extends Error {
  readonly code = "AUTHORIZATION_DENIED" as const;
  constructor() {
    super("denied");
    this.name = "ModuleAuthorizationDeniedError";
  }
}

describe("module authorization errors", () => {
  it("carry their stable codes and say nothing about the request", () => {
    const denied = new ModuleAuthorizationDeniedError();
    const misused = new ModuleAuthorizationUsageError();
    expect(denied.code).toBe("AUTHORIZATION_DENIED");
    expect(misused.code).toBe("MODULE_AUTHORIZATION_USAGE");
    expect(denied.stack).toBe(`${denied.name}: ${denied.message}`);
  });

  it("are recognised by instanceof across copies of the package, and nothing else is", () => {
    expect(new OtherCopyDenied()).toBeInstanceOf(ModuleAuthorizationDeniedError);
    expect(new ModuleAuthorizationDeniedError()).toBeInstanceOf(ModuleAuthorizationDeniedError);
    expect(new ModuleAuthorizationDeniedError()).not.toBeInstanceOf(ModuleAuthorizationUsageError);
    expect(new ModuleAuthorizationUsageError()).not.toBeInstanceOf(ModuleAuthorizationDeniedError);
    // A name without the code, or the code without the name, is not one.
    const named = Object.assign(new Error("x"), { name: "ModuleAuthorizationDeniedError" });
    const coded = Object.assign(new Error("x"), { code: "AUTHORIZATION_DENIED" });
    expect(named).not.toBeInstanceOf(ModuleAuthorizationDeniedError);
    expect(coded).not.toBeInstanceOf(ModuleAuthorizationDeniedError);
    expect({
      code: "AUTHORIZATION_DENIED",
      name: "ModuleAuthorizationDeniedError",
    }).not.toBeInstanceOf(ModuleAuthorizationDeniedError);
  });
});
