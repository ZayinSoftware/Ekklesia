import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { installationSchema } from "./schema.js";

export type InstallationDrizzleDatabase = NodePgDatabase<typeof installationSchema>;

/**
 * A typed Drizzle view over an externally owned pool, exactly like `createAccountDrizzleView`: it
 * never constructs, registers an error listener on, or closes a pool.
 */
export function createInstallationDrizzleView(pool: Pool): InstallationDrizzleDatabase {
  return drizzle(pool, { schema: installationSchema });
}
