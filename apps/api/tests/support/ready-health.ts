import type { ApiHealthOptions } from "../../src/health-routes.js";

/** Readiness inputs for a composition whose tests do not exercise health: the database answers and
 * module startup has completed. Health behavior itself is tested in `../health-routes.test.ts`. */
export function readyHealth(): ApiHealthOptions {
  return {
    checkDatabase: async () => undefined,
    isModuleStartupComplete: () => true,
  };
}
