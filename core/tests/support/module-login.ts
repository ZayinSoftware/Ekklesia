import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { CORE_FUNCTION_MANIFEST, sqlIdentifier, sqlLiteral } from "../../src/database/index.js";
import { adminUrlFor, databaseUrl, restrictedDatabaseFor } from "./restricted-database.js";

/**
 * A database login with every right a module's own login has on Core's functions (ADR 0153 §4) but a
 * marker of the test's choosing: provisioning never makes one like it. A real module's login comes from
 * provisioning (`moduleUrlFor`).
 */

export interface MarkedLogin {
  readonly url: string;
  /** Drops the login. The database must be gone first. */
  drop(): Promise<void>;
}

export async function createMarkedLogin(runtimeUrl: string, marker: string): Promise<MarkedLogin> {
  const { name } = restrictedDatabaseFor(runtimeUrl);
  const role = `ekk_marked_${randomBytes(6).toString("hex")}`;
  const password = `test-${randomBytes(18).toString("base64url")}`;
  const login = sqlIdentifier(role);
  const admin = new Client({ connectionString: adminUrlFor(runtimeUrl) });
  await admin.connect();
  try {
    await admin.query(
      [
        `CREATE ROLE ${login} LOGIN PASSWORD ${sqlLiteral(password)}`,
        `COMMENT ON ROLE ${login} IS ${sqlLiteral(marker)}`,
        `GRANT CONNECT ON DATABASE ${sqlIdentifier(name)} TO ${login}`,
        `GRANT USAGE ON SCHEMA public TO ${login}`,
        ...Object.entries(CORE_FUNCTION_MANIFEST)
          .filter(([, entry]) => entry.moduleExecute)
          .map(([signature]) => `GRANT EXECUTE ON FUNCTION ${signature} TO ${login}`),
      ].join(";\n"),
    );
  } finally {
    await admin.end();
  }
  return Object.freeze({
    drop: async () => {
      const cluster = new Client({ connectionString: databaseUrl("postgres") });
      await cluster.connect();
      try {
        await cluster.query(`DROP ROLE IF EXISTS ${login}`);
      } finally {
        await cluster.end();
      }
    },
    url: databaseUrl(name, { password, user: role }),
  });
}
