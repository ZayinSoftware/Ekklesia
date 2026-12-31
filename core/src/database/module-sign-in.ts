import type { ModuleDatabaseAccess } from "./module-roles.js";
import { createValidatedPostgresClient, type PostgresPoolOptions } from "./pool.js";

/**
 * Signs in once as each module, and says which were refused (ADR 0153 §7). The API does this before any
 * module starts, and Doctor to report it. One at a time: it is a handful of short sign-ins, and it must
 * never use up the connections of an installation that is starting. Every failure counts, a server that
 * doesn't answer included: the caller only learns the module's id.
 */
export async function checkModuleSignIns(
  access: Extract<ModuleDatabaseAccess, { readonly kind: "logins" }>,
  moduleIds: readonly string[],
  options: PostgresPoolOptions,
): Promise<readonly string[]> {
  const refused: string[] = [];
  for (const moduleId of moduleIds) {
    const client = createValidatedPostgresClient(access.urlFor(moduleId), options);
    try {
      await client.connect();
      await client.query("SELECT 1");
    } catch {
      refused.push(moduleId);
    } finally {
      await client.end().catch(() => undefined);
    }
  }
  return Object.freeze(refused);
}
