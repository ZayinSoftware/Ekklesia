import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  moduleTablesRoleName,
  readDatabaseRoleDiagnosis,
  sqlIdentifier,
} from "@ekklesia/core/database";
import { databaseRoleChecks } from "@ekklesia/core/diagnostics";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  databaseUrl,
  dropRestrictedDatabase,
  migrationPrivileges,
  moduleUrlFor,
  provisionDatabaseRoles,
  type RestrictedDatabase,
} from "./support/restricted-database.js";
import {
  type LoadedUpgradeFixture,
  loadUpgradeFixture,
  restoreUpgradeFixture,
} from "./support/upgrade-fixture.js";

/**
 * An existing installation converted to ADR 0084's roles, at the database level (phase P1a): the
 * frozen 0.2.8 fixture, which holds Signage 0.2.0's tables and content, is restored exactly as that
 * release left it (one superuser owning everything), provisioned, which converts it, and migrated as
 * the owner role. Signage's data, sign-in capture, the owner path, and the imported audit then work
 * as the runtime role, and Doctor passes.
 *
 * Running the whole upgrade through the API under the roles, and the deploy smokes, is phase P1b.
 * Signage's package is not installed here (its history is retained), so the grant plan names its
 * prefix explicitly, as an installation with Signage installed derives it.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const signagePrefixes = ["signage_"];
let loaded: LoadedUpgradeFixture;
let database: RestrictedDatabase;
let modules: string;

async function query<T = Record<string, unknown>>(url: string, text: string): Promise<T[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function sqlState(url: string, statement: string): Promise<string | undefined> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query(statement);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

async function doctor(url: string) {
  return databaseRoleChecks(
    await readDatabaseRoleDiagnosis(url, {
      connectionTimeoutMs: 10_000,
      operationTimeoutMs: 30_000,
    }),
    { migrationCredentialInEnvironment: false, modulePrefixes: signagePrefixes },
  );
}

const name = `ekk_convert_${randomBytes(4).toString("hex")}`;

beforeAll(async () => {
  loaded = await loadUpgradeFixture("0.2.8");
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${sqlIdentifier(name)} TEMPLATE template0`);
  } finally {
    await admin.end();
  }
  // Exactly as 0.2.8 left it: one superuser for everything.
  await restoreUpgradeFixture(databaseUrl(name), loaded);
  modules = await mkdtemp(path.join(tmpdir(), "ekklesia-convert-modules-"));
});

afterAll(async () => {
  await dropRestrictedDatabase(name).catch(() => undefined);
  await rm(modules, { force: true, recursive: true });
}, 120_000);

describe("converting a 0.2.8 installation to the owner and runtime roles (ADR 0084 §7)", () => {
  it("starts in single-role mode, which Doctor warns about", async () => {
    const [roles, modules, privileges] = await doctor(databaseUrl(name));
    expect(roles?.status).toBe("warning");
    expect(modules?.status).toBe("skipped");
    expect(privileges?.status).toBe("skipped");
  });

  it("provisions, converts ownership, and migrates the rest as the owner role", async () => {
    database = await provisionDatabaseRoles(name, signagePrefixes);
    // Core's objects to the owner role, and Signage's to the owner of Signage's tables (ADR 0153 §1).
    const owned = await query<{ owner: string; signage: boolean }>(
      database.adminUrl,
      `SELECT DISTINCT pg_get_userbyid(relowner)::text AS owner, starts_with(relname, 'signage_') AS signage
         FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'v', 'S')
        ORDER BY signage`,
    );
    expect(owned).toEqual([
      { owner: database.roles.owner, signage: false },
      { owner: moduleTablesRoleName(name, "signage"), signage: true },
    ]);

    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory: path.join(repositoryRoot, "core", "drizzle"),
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    const result = await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(database.ownerUrl),
      privileges: migrationPrivileges(database, signagePrefixes),
    });
    expect(result.applied.map((entry) => entry.identity)).toEqual([
      "core:0011_security_audit",
      "core:0012_security_audit_capture",
      "core:0013_event_log",
      "core:0014_event_delivery",

      "core:0015_security_audit_checkpoints",
      "core:0016_security_audit_strict_privileges",
      "core:0017_device_module_audit",
      "core:0018_roles_permission_records",
      "core:0019_account_status",
      "core:0020_permission_reactivation",
      "core:0021_grant_expiry_change",
      "core:0022_permission_declaration_accept",
      "core:0023_relationship_grants",
      "core:0024_account_identifier_alignment",
      "core:0025_installation_identity_branding",
      "core:0026_security_audit_mail_applied",
      "core:0027_password_reset_stored_hashed",
      "core:0028_encryption_keys",
      "core:0029_installation_time_zone",
      "core:0030_module_transaction_functions",
      "core:0031_session_client_reduced",
      "core:0032_rooms_and_device_names",
    ]);
    expect(result.retained).toEqual([{ appliedCount: 1, moduleId: "signage" }]);
    await assertRestrictedRuntime(database.runtimeUrl);
    expect((await doctor(database.runtimeUrl)).map((check) => [check.id, check.status])).toEqual([
      ["database.roles", "pass"],
      ["database.modules", "pass"],
      ["database.privileges", "pass"],
      ["database.owner-rights", "pass"],
    ]);
  });

  it("keeps Signage's 0.2.0 content readable and writable by Signage's own login, and nobody else's (ADR 0153)", async () => {
    const signage = moduleUrlFor(database.runtimeUrl, "signage");
    for (const [table, count] of Object.entries(loaded.fixture.tables)) {
      if (!table.startsWith("public.signage_")) continue;
      const rows = await query<{ n: number }>(signage, `SELECT count(*)::int AS n FROM ${table}`);
      expect(rows, table).toEqual([{ n: count }]);
      expect(await sqlState(database.runtimeUrl, `SELECT 1 FROM ${table}`), table).toBe("42501");
    }
    expect(
      await sqlState(
        signage,
        "UPDATE signage_timelines SET description = 'converted', revision = revision + 1",
      ),
    ).toBeUndefined();
    // They belong to another role than its login, which cannot change their shape.
    expect(await sqlState(signage, "ALTER TABLE signage_timelines ADD COLUMN x int")).toBe("42501");
  });

  it("captures a sign-in, reads the owner path, and cannot touch the imported audit", async () => {
    const owner = loaded.fixture.accounts.owner;
    if (owner === undefined) {
      throw new Error("The 0.2.8 fixture has no owner account.");
    }
    const client = new Client({ connectionString: database.runtimeUrl });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET CONSTRAINTS ALL IMMEDIATE");
      await client.query(
        `INSERT INTO ekklesia_core_session (id, user_id, token, expires_at, created_at, updated_at)
         VALUES ('converted-session', $1, 'converted-token', now() + interval '1 day', now(), now())`,
        [owner.userId],
      );
      const signins = await client.query(
        "SELECT count(*)::int AS n FROM ekklesia_core_security_audit WHERE action = 'auth.signin' AND actor_id = $1",
        [owner.userId],
      );
      expect(signins.rows).toEqual([{ n: 1 }]);
      const owners = await client.query(
        "SELECT count(*)::int AS n FROM ekklesia_core_platform_owner WHERE user_id = $1 AND revoked_at IS NULL",
        [owner.userId],
      );
      expect(owners.rows).toEqual([{ n: 1 }]);
      await client.query("ROLLBACK");
    } finally {
      await client.end().catch(() => undefined);
    }
    expect(
      await sqlState(
        database.runtimeUrl,
        "DELETE FROM ekklesia_core_security_audit WHERE imported",
      ),
    ).toBe("42501");
    expect(
      await sqlState(database.runtimeUrl, "DELETE FROM ekklesia_core_authorization_audit"),
    ).toBe("42501");
  });

  it("can still be served by the superuser, which no step altered: the recovery-mode path", async () => {
    const rows = await query<{ n: number }>(
      databaseUrl(name),
      "SELECT count(*)::int AS n FROM signage_timelines",
    );
    expect(rows).toEqual([{ n: 1 }]);
  });
});
