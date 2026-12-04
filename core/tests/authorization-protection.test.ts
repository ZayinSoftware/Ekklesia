import { isProtectedLevel, PROTECTION_LEVELS } from "@ekklesia/contracts";
import { describe, expect, it } from "vitest";
import {
  CORE_PERMISSION_DECLARATIONS,
  CORE_PERMISSION_PROTECTION,
  OWNER_BYPASS_IN_FORCE,
  PROTECTED_LEVEL_REFUSAL_MESSAGES,
  protectedLevelRefusal,
  protectedLevelRefusalFor,
} from "../src/authorization/index.js";
import { encryptionActivation } from "../src/encryption/index.js";

describe("Core's own permission classification (ADR 0078 §1)", () => {
  it("classifies exactly Core's declared permissions, every one internal, none protected", () => {
    expect([...CORE_PERMISSION_PROTECTION.keys()].sort()).toEqual(
      CORE_PERMISSION_DECLARATIONS.map((declaration) => declaration.id).sort(),
    );
    for (const level of CORE_PERMISSION_PROTECTION.values()) {
      expect(level).toBe("internal");
      expect(isProtectedLevel(level)).toBe(false);
    }
  });
});

describe("the encryption activation check (Stage 2 plan decision D5)", () => {
  it("reports inactive in this release, and cannot be changed by a caller", () => {
    const activation = encryptionActivation();
    expect(activation).toEqual({ active: false, reason: "not-built" });
    expect(Object.isFrozen(activation)).toBe(true);
    expect(encryptionActivation()).toBe(activation);
  });
});

describe("protected levels (ADR 0078 step 1, decision D5)", () => {
  it("refuses them while the owner bypass exists, whatever the environment or encryption", () => {
    for (const environment of ["development", "production"] as const) {
      for (const encryptionActive of [true, false]) {
        expect(protectedLevelRefusalFor({ encryptionActive, environment, ownerBypass: true })).toBe(
          "owner-bypass",
        );
      }
    }
  });

  it("refuses them in production until encryption is active, once the bypass is gone", () => {
    expect(
      protectedLevelRefusalFor({
        encryptionActive: false,
        environment: "production",
        ownerBypass: false,
      }),
    ).toBe("encryption-inactive");
    expect(
      protectedLevelRefusalFor({
        encryptionActive: true,
        environment: "production",
        ownerBypass: false,
      }),
    ).toBeUndefined();
    expect(
      protectedLevelRefusalFor({
        encryptionActive: false,
        environment: "development",
        ownerBypass: false,
      }),
    ).toBeUndefined();
  });

  it("refuses them on this platform today, in every environment and by default", () => {
    expect(OWNER_BYPASS_IN_FORCE).toBe(true);
    expect(protectedLevelRefusal()).toBe("owner-bypass");
    expect(protectedLevelRefusal("production")).toBe("owner-bypass");
    expect(protectedLevelRefusal("development")).toBe("owner-bypass");
  });

  it("explains each refusal in fixed wording that names the levels and no manifest value", () => {
    for (const message of Object.values(PROTECTED_LEVEL_REFUSAL_MESSAGES)) {
      expect(message).toContain("sensitive, safeguarding");
    }
    // Only the two protected levels exist to be refused.
    expect(PROTECTION_LEVELS.filter(isProtectedLevel)).toEqual(["sensitive", "safeguarding"]);
  });
});
