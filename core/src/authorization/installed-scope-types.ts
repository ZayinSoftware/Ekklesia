import { sql } from "drizzle-orm";
import type { AuthorizationDrizzleDatabase } from "./database.js";

/**
 * Writes down the scope types that installed modules declare, enabled or not (ADR 0076 §2, ADR 0153
 * §4), replacing what the last start wrote. A module's relationship grant is checked by a database
 * function, which can't read a manifest: nothing is given at a type that no installed module owns.
 *
 * A start writes them with the permission records (`reconcilePermissionRecords`), which the same check
 * reads. One statement, so nobody sees half of a change, and nothing is written when nothing changed.
 */
export async function recordInstalledScopeTypes(
  db: Pick<AuthorizationDrizzleDatabase, "execute">,
  installedScopeTypes: ReadonlySet<string>,
): Promise<void> {
  const types = JSON.stringify([...installedScopeTypes].sort());
  await db.execute(sql`
    WITH installed AS (
      SELECT scope_type FROM jsonb_array_elements_text(${types}::jsonb) AS t(scope_type)
    ), removed AS (
      DELETE FROM ekklesia_core_installed_scope_type AS known
       WHERE NOT EXISTS (SELECT 1 FROM installed WHERE installed.scope_type = known.scope_type)
    )
    INSERT INTO ekklesia_core_installed_scope_type (scope_type)
    SELECT scope_type FROM installed
    ON CONFLICT (scope_type) DO NOTHING`);
}
