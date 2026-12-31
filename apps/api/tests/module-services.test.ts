import type {
  ModuleDatabaseExecutor,
  ModuleId,
  ModuleInstallation,
  ModuleRelationshipGrants,
} from "@ekklesia/contracts";
import { isModuleDatabaseError } from "@ekklesia/contracts";
import type { ModuleDatabase } from "@ekklesia/core/modules";
import { describe, expect, it } from "vitest";
import { composeModuleServices, createModuleInstallation } from "../src/module-services.js";

/** The production binding of `services.relationshipGrants` (ADR 0096 §2), as `server.ts` uses it. */
describe("each module's services", () => {
  it("binds an ABI module's relationship grants to its own id, and gives a legacy module none", () => {
    const legacyDatabase = Object.freeze({}) as unknown as ModuleDatabase;
    const installation: ModuleInstallation = Object.freeze({ timeZone: async () => null });
    const executors = new Map<string, ModuleDatabaseExecutor>();
    const bound = new Map<string, ModuleRelationshipGrants>();
    const services = composeModuleServices(
      [
        { manifest: { database: { abi: 1 }, id: "people" } },
        { manifest: { database: { abi: 1 }, id: "roster" } },
        { manifest: { id: "legacy" } },
      ],
      {
        installation,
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
      expect(Object.keys(own).sort()).toEqual(["database", "installation", "relationshipGrants"]);
      expect(own.database).toBe(executors.get(moduleId));
      expect(own.installation).toBe(installation);
      expect(own.relationshipGrants).toBe(bound.get(moduleId));
      expect(Object.isFrozen(own)).toBe(true);
    }
    expect([...bound.keys()]).toEqual(["people", "roster"]);
    expect(services.get("legacy")).toEqual({ database: legacyDatabase, installation });
    expect(services.get("legacy")).not.toHaveProperty("relationshipGrants");
  });

  it("gives a module the church's time zone as it is on each call, and nothing else of Core's (ADR 0142)", async () => {
    let timeZone: string | null = null;
    const installation = createModuleInstallation({
      readTimeZone: async () => ({ revision: 7, timeZone }),
    });
    expect(Object.keys(installation)).toEqual(["timeZone"]);
    expect(Object.isFrozen(installation)).toBe(true);
    expect(await installation.timeZone()).toBeNull();
    timeZone = "America/Denver";
    expect(await installation.timeZone()).toBe("America/Denver");
  });

  it("reports a failed read as the module's own failed query, with nothing of Core's in it", async () => {
    const installation = createModuleInstallation({
      readTimeZone: async () => {
        throw new Error("relation ekklesia_core_installation_identity at db.internal");
      },
    });
    const error = await installation.timeZone().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(isModuleDatabaseError(error) && error.code).toBe("MODULE_DATABASE_QUERY_FAILED");
    expect(`${String(error)} ${(error as Error).stack} ${JSON.stringify(error)}`).not.toMatch(
      /ekklesia_core|db\.internal/u,
    );
  });
});
