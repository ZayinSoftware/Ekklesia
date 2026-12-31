import { randomBytes } from "node:crypto";
import { Client } from "pg";
import {
  CORE_FUNCTION_MANIFEST,
  DATABASE_ROLE_MARKER_PREFIX,
  sqlIdentifier,
  sqlLiteral,
} from "../../src/database/index.js";
import { adminUrlFor, databaseUrl, restrictedDatabaseFor } from "./restricted-database.js";

/**
 * A module's own database login, as ADR 0153 §1 describes it, for tests of the functions that modules'
 * logins will call. Provisioning doesn't make these yet, so this does, by hand: it may use the module's
 * own tables and the functions below, and nothing else.
 */

/** The functions of ADR 0153 §4 that are for a module's own login. */
export const MODULE_LOGIN_FUNCTIONS: readonly string[] = Object.freeze(
  Object.entries(CORE_FUNCTION_MANIFEST)
    .filter(
      ([signature, entry]) =>
        signature.startsWith("ekklesia_core_module_") &&
        entry.securityDefiner &&
        !entry.runtimeExecute,
    )
    .map(([signature]) => signature),
);

export interface ModuleLogin {
  readonly role: string;
  readonly url: string;
  /** Drops the login. The database must be gone first. */
  drop(): Promise<void>;
}

export async function createModuleLogin(
  runtimeUrl: string,
  moduleId: string,
  options: {
    /** The module's own tables. */
    readonly tables?: readonly string[];
    /** Another marker than the one that names this module and this database. */
    readonly marker?: string;
  } = {},
): Promise<ModuleLogin> {
  const { name } = restrictedDatabaseFor(runtimeUrl);
  const suffix = randomBytes(4).toString("hex");
  const role = `ekk_module_${moduleId}_${suffix}`;
  const password = `test-${randomBytes(18).toString("base64url")}`;
  const marker =
    options.marker ??
    `${DATABASE_ROLE_MARKER_PREFIX}purpose=module; module=${moduleId}; database=${name}`;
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
        ...MODULE_LOGIN_FUNCTIONS.map(
          (signature) => `GRANT EXECUTE ON FUNCTION ${signature} TO ${login}`,
        ),
        ...(options.tables ?? []).map(
          (table) =>
            `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${sqlIdentifier(table)} TO ${login}`,
        ),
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
    role,
    url: databaseUrl(name, { password, user: role }),
  });
}
