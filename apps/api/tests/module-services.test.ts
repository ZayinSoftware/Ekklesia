import type {
  ModuleDatabaseExecutor,
  ModuleId,
  ModuleRelationshipGrants,
} from "@ekklesia/contracts";
import type { ModuleDatabase } from "@ekklesia/core/modules";
import { describe, expect, it } from "vitest";
import { composeModuleServices } from "../src/module-services.js";

/** The production binding of `services.relationshipGrants` (ADR 0096 §2), as `server.ts` uses it. */
describe("each module's services", () => {
  it("binds an ABI module's relationship grants to its own id, and gives a legacy module none", () => {
    const legacyDatabase = Object.freeze({}) as unknown as ModuleDatabase;
    const executors = new Map<string, ModuleDatabaseExecutor>();
    const bound = new Map<string, ModuleRelationshipGrants>();
    const services = composeModuleServices(
      [
        { manifest: { database: { abi: 1 }, id: "people" } },
        { manifest: { database: { abi: 1 }, id: "roster" } },
        { manifest: { id: "legacy" } },
      ],
      {
        legacyDatabase,
        moduleExecutor: (moduleId: ModuleId) => {
          const executor = Object.freeze({ moduleId }) as unknown as ModuleDatabaseExecutor;
          executors.set(moduleId, executor);
          return executor;
        },
        relationshipGrants: (moduleId: ModuleId) => {
          const grants = Object.freeze({ moduleId }) as unknown as ModuleRelationshipGrants;
          bound.set(moduleId, grants);
          return grants;
        },
      },
    );
    for (const moduleId of ["people", "roster"]) {
      const own = services.get(moduleId) as unknown as Record<string, unknown>;
      expect(Object.keys(own).sort()).toEqual(["database", "relationshipGrants"]);
      expect(own.database).toBe(executors.get(moduleId));
      expect(own.relationshipGrants).toBe(bound.get(moduleId));
      expect(Object.isFrozen(own)).toBe(true);
    }
    expect([...bound.keys()]).toEqual(["people", "roster"]);
    expect(services.get("legacy")).toEqual({ database: legacyDatabase });
    expect(services.get("legacy")).not.toHaveProperty("relationshipGrants");
  });
});
