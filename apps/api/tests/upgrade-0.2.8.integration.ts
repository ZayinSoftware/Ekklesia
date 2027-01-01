import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  createDevicePrincipal,
  parseEkklesiaUserId,
} from "@ekklesia/contracts";
import {
  checkSecurityAuditIntegrity,
  clientKindOf,
  clientNetworkOf,
  verifySecurityAudit,
} from "@ekklesia/core/audit";
import {
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleDatabase,
  createAuthorizationEvaluator,
  createAuthorizationFactsReader,
  normalizedSet,
  reconcilePermissionRecords,
} from "@ekklesia/core/authorization";
import { createDeviceDrizzleView, createDeviceStore } from "@ekklesia/core/devices";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
  planModuleMigrations,
} from "@ekklesia/core/migrations";
import { composeObservedPermissions, createAccountStatusLookup } from "@ekklesia/core/modules";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  dropRestrictedDatabase,
  databaseUrl as harnessDatabaseUrl,
  migrationPrivileges,
  modulePrefixesOf,
  provisionDatabaseRoles,
  type RestrictedDatabase,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";
import {
  compareSchemas,
  DUPLICATE_SIGN_IN_METHODS_QUERY,
  type LoadedUpgradeFixture,
  loadUpgradeFixture,
  MIGRATION_HISTORY_TABLE,
  migrationHistory,
  restoreUpgradeFixture,
  reviveFixtureSessions,
  rows,
  type SchemaSnapshot,
  schemaSnapshot,
  tableDigests,
  type UpgradeFixture,
} from "./support/upgrade-fixture.js";

/**
 * The upgrade path from 0.2.8 (Stage 2 implementation plan, task 1), against real PostgreSQL.
 *
 * The database is a dump the **released 0.2.8 code** wrote (`core/tests/fixtures/upgrade-0.2.8`):
 * accounts with 0.2.8 passwords (one of the legacy 8 characters), live sessions, the platform owner and
 * a revoked one, explicit, scoped, relationship, expired, and revoked grants, a paired display and a
 * revoked one, Signage 0.2.0's installed data, module configuration and lifecycle, Dashboard groups, and
 * preferences. This file upgrades it with the code under test, through the supported migration
 * runner, and proves nobody is signed out, locked out, or given or denied anything they were not.
 *
 * What is proven where:
 *   - **directly in PostgreSQL:** the schema and every row of every 0.2.8 table (nothing dropped,
 *     changed, or lost), the migration history, and the Better Auth duplicate check;
 *   - **through the current authorization code over the upgraded rows:** every decision 0.2.8 made, for
 *     every account, display, and the anonymous principal, on every Core and Signage permission;
 *   - **through the running API:** sign-in, live sessions, the owner's Settings, a grant-gated route,
 *     the paired display's identity, and an account's own data.
 *
 * Signage itself is not installed here (no module package is): its tables and migration history
 * stay, as for any removed module. The reference-deployment smoke (`EKKLESIA_SMOKE_SCENARIO=upgrade`)
 * installs the released Signage package over the same fixture and proves the display receives content.
 */

const release = "0.2.8";
// ADR 0084, phase P1b: the test harness restores the historical installation exactly as 0.2.8 left
// it, one superuser for everything, and reads it for the schema comparison. That bootstrap authority
// is the harness's alone. The upgrade itself converts the installation (provisioning), migrates as the
// owner role, and everything the upgraded Core does, the API included, runs as the runtime role.
const coreMigrationsDirectory = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  "..",
  "..",
  "..",
  "core",
  "drizzle",
);
const dashboardOrigin = "http://dashboard.localhost:5173";
const sessionCookieName = "better-auth.session_token";
const deviceCookieName = "ekklesia_device_session";

/**
 * Changes an upgrade from 0.2.8 is **allowed** to make to a 0.2.8 table, each with why the previous
 * code still works (or the restore procedure when it does not). A Stage 2 task that changes an
 * existing table or row must list its change here, in review, with its rollback stance; anything not
 * listed fails.
 */
const EXPECTED_CHANGES_SINCE_0_2_8: Readonly<Record<string, string>> = Object.freeze({
  // Migration 0023 (ADR 0096 §5): a relationship grant is created and revoked by its module. Widened
  // only: every value 0.2.8 writes still passes, and 0.2.8 never reads the column's value, so the
  // previous image runs unchanged. Rolling back after a module wrote relationship grants is
  // `deploy/README.md`'s rollback note for 0023 (0.2.8 would honor them without the flag).
  "constraint ekklesia_core_grant_created_actor_type_check":
    "widened to admit the module actor (migration 0023)",
  "constraint ekklesia_core_grant_revoked_actor_type_check":
    "widened to admit the module actor (migration 0023)",
  // Migration 0031 (ADR 0081 §1): a stored session's address and user agent are reduced to the
  // network and browser family. No code reads either column back, 0.2.8's included. "keeps every
  // session" below holds every other column to what 0.2.8 wrote, and "stored sign-ins" what happens to
  // a session an earlier image makes after the migration.
  "rows of ekklesia_core_session":
    "address and user agent reduced to the network and browser family (migration 0031)",
});

async function reservePort(): Promise<number> {
  const { createServer } = await import("node:net");
  const server = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** `migrations:apply` in the converted installation: as the owner role, reconciling grants. */
async function migrate(restricted: RestrictedDatabase, modulesDirectory: string) {
  const aggregate = await discoverAllMigrations({
    coreMigrationsDirectory,
    moduleDiscovery: { moduleSdkVersion: "0.1.0", modulesDirectory, platformVersion: "0.1.0" },
  });
  const database = createPostgresMigrationDatabase(restricted.ownerUrl);
  return {
    applied: await applyModuleMigrations({
      aggregate,
      database,
      privileges: migrationPrivileges(restricted, modulePrefixesOf(aggregate)),
    }),
    plan: async () => await planModuleMigrations({ aggregate, database }),
  };
}

interface StoredSession {
  readonly ip_address: string | null;
  readonly user_agent: string | null;
  readonly [column: string]: unknown;
}

/** Every session row, whole. */
async function storedSessions(databaseUrl: string): Promise<StoredSession[]> {
  return (
    await rows<{ session: StoredSession }>(
      databaseUrl,
      "select to_jsonb(s) as session from ekklesia_core_session as s order by id",
    )
  ).map((row) => row.session);
}

let loaded: LoadedUpgradeFixture;
let fixture: UpgradeFixture;
/** The runtime role: what the upgraded Core, the API included, connects as. */
let url: string;
/** TEST HARNESS ONLY: the bootstrap superuser in this database, to restore and compare history. */
let adminUrl: string;
let restricted: RestrictedDatabase;
let databaseName: string;
let emptyModules: string;
let before: SchemaSnapshot;
let after: SchemaSnapshot;
let digestsBefore: Map<string, string>;
let digestsAfter: Map<string, string>;
let sessionsBefore: StoredSession[];
let sessionsAfter: StoredSession[];
let sessionsBeforeStart: StoredSession[];
const earlierImageClient = {
  address: "203.0.113.77",
  agent: "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0",
} as const;
let historyBefore: string[];
let historyAfter: string[];
let firstApply: Awaited<ReturnType<typeof migrate>>;
let secondApply: Awaited<ReturnType<typeof migrate>>;
let api: RunningApi;
let origin: string;
/** A reset link 0.2.8 sent that nobody had used when the upgrade ran (ADR 0121 §5). */
const pendingResetToken = randomBytes(12).toString("hex");

beforeAll(async () => {
  loaded = await loadUpgradeFixture(release);
  fixture = loaded.fixture;
  databaseName = `ekk_upgrade_${release.replaceAll(".", "_")}_${randomBytes(4).toString("hex")}`;
  await rows(adminDatabaseUrl(), `create database "${databaseName}"`);
  adminUrl = harnessDatabaseUrl(databaseName);
  emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-upgrade-modules-"));

  // 1. Restore what 0.2.8 wrote, and record it (harness authority). One reset link is pending, as
  //    0.2.8 stored one: `reset-password:<token>`, naming the Account (ADR 0121 §5).
  await restoreUpgradeFixture(adminUrl, loaded);
  await rows(
    adminUrl,
    `insert into ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
     values ($1, $2, $3, now() + interval '1 hour', now(), now())`,
    [
      randomBytes(16).toString("hex"),
      `reset-password:${pendingResetToken}`,
      fixture.accounts.expired?.userId,
    ],
  );
  before = await schemaSnapshot(adminUrl);
  digestsBefore = await tableDigests(adminUrl, before);
  sessionsBefore = await storedSessions(adminUrl);
  historyBefore = await migrationHistory(adminUrl);

  // 2. Convert it to the owner and runtime roles, exactly as an operator does (deploy/README.md):
  //    provisioning gives every object to the owner role and grants the runtime role its manifest.
  restricted = await provisionDatabaseRoles(databaseName);
  url = restricted.runtimeUrl;

  // 3. Upgrade through the supported runner, as the owner role, twice: the second finds nothing to do.
  firstApply = await migrate(restricted, emptyModules);
  secondApply = await migrate(restricted, emptyModules);
  await assertRestrictedRuntime(url);
  after = await schemaSnapshot(adminUrl);
  digestsAfter = await tableDigests(adminUrl, before);
  sessionsAfter = await storedSessions(adminUrl);
  historyAfter = await migrationHistory(adminUrl);

  // 4. Only now, the one documented adjustment (see `reviveFixtureSessions`, harness authority), then
  //    the current API, as the runtime role.
  await reviveFixtureSessions(adminUrl, fixture);
  // What 0.2.8 left behind and nothing ever deleted: a session and a link nobody came back for.
  await rows(
    adminUrl,
    `insert into ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
     values ('expired-session', (now() at time zone 'utc') - interval '1 minute', $1, now(), now(), $2)`,
    [randomBytes(16).toString("hex"), fixture.accounts.expired?.userId],
  );
  await rows(
    adminUrl,
    `insert into ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
     values ('expired-link', $1, $2, (now() at time zone 'utc') - interval '1 minute', now(), now())`,
    [`reset-password:${randomBytes(12).toString("hex")}`, fixture.accounts.expired?.userId],
  );
  // What an earlier image stores when it still runs, or runs again, after the migration.
  await rows(
    adminUrl,
    `insert into ekklesia_core_session
       (id, expires_at, token, created_at, updated_at, user_id, ip_address, user_agent)
     values ('earlier-image-session', (now() at time zone 'utc') + interval '7 days', $1, now(), now(), $2, $3, $4)`,
    [
      randomBytes(16).toString("hex"),
      fixture.accounts.expired?.userId,
      earlierImageClient.address,
      earlierImageClient.agent,
    ],
  );
  sessionsBeforeStart = await storedSessions(adminUrl);
  const port = await reservePort();
  origin = `http://127.0.0.1:${port}`;
  api = await startApi(
    createApiRuntimeConfig(
      {
        databaseUrl: url,
        moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
        host: "127.0.0.1",
        identity: {
          baseUrl: origin,
          dashboardOrigin,
          publicSignupEnabled: false,
          // An upgraded installation keeps its secret: the one 0.2.8 signed these cookies with.
          secret: fixture.identitySecret,
          trustedOrigins: [dashboardOrigin],
        },
        port,
      },
      { environment: "development" },
    ),
    { modulesDirectoryOverride: emptyModules, rateLimitOverride: { max: 1000, window: 1 } },
  );
}, 120_000);

afterAll(async () => {
  await api?.shutdown().catch(() => undefined);
  if (emptyModules) await rm(emptyModules, { force: true, recursive: true });
  if (databaseName) {
    await dropRestrictedDatabase(databaseName).catch(() => undefined);
  }
}, 120_000);

async function signIn(email: string, password: string): Promise<Response> {
  return await fetch(`${origin}/api/auth/sign-in/email`, {
    body: JSON.stringify({ email, password }),
    headers: { "content-type": "application/json", origin: dashboardOrigin },
    method: "POST",
  });
}

async function get(route: string, cookie?: string): Promise<Response> {
  return await fetch(`${origin}${route}`, {
    headers: { origin: dashboardOrigin, ...(cookie ? { cookie } : {}) },
  });
}

function sessionCookie(key: string): string {
  const session = fixture.sessions[key];
  if (!session) throw new Error(`No fixture session for ${key}.`);
  return `${sessionCookieName}=${session.cookieValue}`;
}

describe("the upgrade itself", () => {
  it("restores a database the 0.2.8 release wrote", () => {
    expect(fixture.provenance.release).toBe("v0.2.8");
    expect(loaded.sqlSha256).toBe(fixture.provenance.databaseSha256);
    for (const [table, count] of Object.entries(fixture.tables)) {
      expect(before.tables.has(table.replace(/^public\./u, "")), table).toBe(true);
      expect(count, table).toBeGreaterThanOrEqual(0);
    }
  });

  it("applies the current migrations through the supported runner, and a second apply does nothing", async () => {
    // Whatever Core added since 0.2.8 is applied once; nothing is applied twice.
    expect(secondApply.applied.applied).toEqual([]);
    expect(secondApply.applied.noOp).toBe(true);
    const plan = await secondApply.plan();
    expect(plan.pendingCount).toBe(0);
    expect(plan.approvalRequiredCount).toBe(0);
    // Signage is not installed here: its applied history is kept, never discarded.
    expect(plan.retained).toEqual([{ appliedCount: 1, moduleId: "signage" }]);
    expect(firstApply.applied.applied.every((entry) => entry.moduleId === "core")).toBe(true);
  });

  it("drops, changes, or loses nothing 0.2.8 had, unless it is listed as an expected change", () => {
    const { changed, removed } = compareSchemas(before, after);
    const lost = [...digestsBefore]
      .filter(([table]) => table !== MIGRATION_HISTORY_TABLE)
      .filter(([table, digest]) => digestsAfter.get(table) !== digest)
      .map(([table]) => `rows of ${table}`);
    // The history may only grow: every migration 0.2.8 recorded is still recorded, unchanged, first.
    if (
      JSON.stringify(historyAfter.slice(0, historyBefore.length)) !== JSON.stringify(historyBefore)
    ) {
      lost.push(`rows of ${MIGRATION_HISTORY_TABLE}`);
    }
    // Every schema change and every changed table at once, so a failure names all of them.
    const unexpected = [...removed, ...changed, ...lost].filter(
      (change) => !Object.hasOwn(EXPECTED_CHANGES_SINCE_0_2_8, change),
    );
    expect(unexpected).toEqual([]);
    for (const [table, count] of Object.entries(fixture.tables)) {
      expect(digestsAfter.has(table.replace(/^public\./u, "")), table).toBe(true);
      expect(count).toBeGreaterThanOrEqual(0);
    }
  });

  it("keeps every session, and reduces what each says about the client to its network and browser family (ADR 0081 §1)", () => {
    // 0.2.8 stored the address in full, so this proves something.
    expect(sessionsBefore.length).toBeGreaterThan(0);
    for (const session of sessionsBefore) {
      expect(clientNetworkOf(session.ip_address)).toBeDefined();
      expect(session.ip_address).not.toBe(clientNetworkOf(session.ip_address));
    }
    expect(sessionsAfter).toEqual(
      sessionsBefore.map((session) => ({
        ...session,
        ip_address: clientNetworkOf(session.ip_address),
        user_agent: clientKindOf(session.user_agent),
      })),
    );
  });

  it("keeps rollback to 0.2.8 safe: every schema change since 0.2.8 is additive, or a listed widening", () => {
    // The previous code ignores tables and columns it does not know, so an additive upgrade can be
    // rolled back by running the previous image (docs/development/testing.md, Upgrade path). A
    // changed constraint is allowed only as listed above, with why the previous image still runs.
    const { changed, removed } = compareSchemas(before, after);
    expect(removed).toEqual([]);
    expect(
      changed.filter((change) => !Object.hasOwn(EXPECTED_CHANGES_SINCE_0_2_8, change)),
    ).toEqual([]);
  });

  it("passes the Better Auth 1.7 predeployment check: no duplicate sign-in methods", async () => {
    expect(await rows(url, DUPLICATE_SIGN_IN_METHODS_QUERY)).toEqual([]);
  });

  it("installs every audit protection exactly as this release defines it, so Doctor and the sealer find no problem (#189)", async () => {
    // The release's own constants are the reference, not the upgraded database: a 0.2.8 database
    // upgraded through the supported runner must match them with no exception.
    const pool = new Pool({ connectionString: url });
    try {
      const integrity = await checkSecurityAuditIntegrity(pool);
      expect(integrity.problems).toEqual([]);
      expect(integrity.ok).toBe(true);
    } finally {
      await pool.end();
    }
  });

  it("keeps every 0.2.8 Account active: account status starts empty (ADR 0088 §2)", async () => {
    const pool = new Pool({ connectionString: url });
    try {
      expect((await pool.query("SELECT * FROM ekklesia_core_account_status")).rows).toEqual([]);
      const accounts = await pool.query<{ id: string }>(
        "SELECT id FROM ekklesia_core_user ORDER BY id",
      );
      expect(accounts.rows.length).toBeGreaterThan(0);
      const statuses = await createAccountStatusLookup(pool).status(
        accounts.rows.map((row) => parseEkklesiaUserId(row.id)),
      );
      expect(new Set(statuses.map((result) => result.status))).toEqual(new Set(["active"]));
    } finally {
      await pool.end();
    }
  });

  it("records every registered permission active after one start, with nothing to review (ADR 0087 §2)", async () => {
    const pool = new Pool({ connectionString: url });
    try {
      const records = await pool.query<{
        permission_id: string;
        state: string;
        module_id: string | null;
      }>(
        "SELECT permission_id, state, module_id FROM ekklesia_core_permission_record ORDER BY permission_id",
      );
      // This start discovers no module, so the registry is Core's own permissions.
      expect(records.rows).toEqual(
        CORE_PERMISSION_DECLARATIONS.map((declaration) => ({
          module_id: null,
          permission_id: declaration.id,
          state: "active",
        })).sort((left, right) => left.permission_id.localeCompare(right.permission_id)),
      );
      const registered = await pool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM ekklesia_core_security_audit WHERE action = 'permission.registered'",
      );
      expect(Number(registered.rows[0]?.count)).toBe(CORE_PERMISSION_DECLARATIONS.length);
    } finally {
      await pool.end();
    }
  });

  it("reports nothing 0.2.8 created as missing its record: that state predates the records (ADR 0086 §5)", async () => {
    // The fixture's paired displays and module decisions were made before any record could exist.
    // They are legacy, counted once at migration time, and never reported as missing.
    const pool = new Pool({ connectionString: url });
    try {
      const verification = await verifySecurityAudit(pool);
      expect(verification.inconsistent).toEqual({
        assignmentsWithoutCreation: 0,
        devicesWithoutPairing: 0,
        grantsWithoutCreation: 0,
        modulesWithoutDecision: 0,
        ownersWithoutGrant: 0,
        permissionRecordsWithoutRegistration: 0,
        rolesWithoutCreation: 0,
      });
      // The fixture's paired displays and module decisions are the baseline, and it matches its
      // sealed record.
      expect(verification.baseline.matches).toBe(true);
      expect(verification.baseline.devices).toBeGreaterThan(0);
    } finally {
      await pool.end();
    }
  });

  it("applies the event log under the roles: the runtime role can neither append nor change an event, and Account changes are recorded from the upgrade on (plan task 10)", async () => {
    const pool = new Pool({ connectionString: url, max: 1 });
    const client = await pool.connect();
    try {
      // Nothing is backfilled: 0.2.8's Accounts have no events until they change (ADR 0085 §6.6).
      expect(await client.query("SELECT 1 FROM ekklesia_core_event")).toMatchObject({
        rowCount: 0,
      });
      for (const statement of [
        `INSERT INTO ekklesia_core_event (id, stream, stream_version, xid, type, version, occurred_at, payload)
         VALUES (gen_random_uuid(), 'account:x', 1, pg_current_xact_id(), 'core.account.deleted', 1, now(), '{"accountId":"x"}')`,
        "UPDATE ekklesia_core_event SET type = 'core.account.deleted'",
        "INSERT INTO ekklesia_core_event_stream (stream, last_version) VALUES ('account:x', 1)",
        "UPDATE ekklesia_core_event_delivery SET restore_detected_at = NULL",
        "SELECT ekklesia_core_event_capture_user()",
      ]) {
        await expect(client.query(statement), statement).rejects.toMatchObject({ code: "42501" });
      }
      // A change made now is captured, in its own transaction; rolled back, so the 0.2.8 data the
      // later tests compare is untouched.
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('upgrade-probe', 'Probe', 'probe@example.invalid')",
      );
      const captured = await client.query<{ type: string; stream_version: string }>(
        "SELECT type, stream_version::text FROM ekklesia_core_event WHERE stream = 'account:upgrade-probe'",
      );
      expect(captured.rows).toEqual([{ type: "core.account.created", stream_version: "1" }]);
      await client.query("ROLLBACK");
    } finally {
      client.release();
      await pool.end();
    }
  });

  it("applies event delivery under the roles: delivery state changes only through Core's transitions, which work on the upgraded database (plan task 11)", async () => {
    const pool = new Pool({ connectionString: url, max: 1 });
    const client = await pool.connect();
    try {
      for (const statement of [
        "INSERT INTO ekklesia_core_event_consumer (module_id, subscription_id) VALUES ('forged', 'account-events')",
        "INSERT INTO ekklesia_core_event_retention_snapshot (snapshot) VALUES (pg_current_snapshot())",
        "UPDATE ekklesia_core_event_delivery SET pruned_through = NULL",
        "SELECT ekklesia_core_event_backoff(1)",
      ]) {
        await expect(client.query(statement), statement).rejects.toMatchObject({ code: "42501" });
      }
      // Rolled back, so the 0.2.8 data the later tests compare is untouched.
      await client.query("BEGIN");
      const registered = await client.query<{ id: number }>(
        "SELECT ekklesia_core_event_register_consumer('example', 'account-events') AS id",
      );
      const id = registered.rows[0]?.id;
      await client.query("SELECT pg_advisory_lock(1500000011, $1::integer)", [id]);
      const claimed = await client.query<{ generation: string }>(
        "SELECT ekklesia_core_event_claim($1)::text AS generation",
        [id],
      );
      const generation = claimed.rows[0]?.generation;
      await client.query("SELECT ekklesia_core_event_begin_reconciliation($1, $2)", [
        id,
        generation,
      ]);
      await client.query("SELECT ekklesia_core_event_finish_reconciliation($1, $2)", [
        id,
        generation,
      ]);
      const state = await client.query<{ state: string; started: boolean }>(
        "SELECT state, done_snapshot IS NOT NULL AS started FROM ekklesia_core_event_consumer WHERE id = $1",
        [id],
      );
      expect(state.rows).toEqual([{ state: "delivering", started: true }]);
      await client.query("ROLLBACK");
      await client.query("SELECT pg_advisory_unlock_all()");
    } finally {
      client.release();
      await pool.end();
    }
  });
});

describe("authorization is exactly what 0.2.8 decided", () => {
  it("decides every 0.2.8 decision the same, for every account, display, and the anonymous principal, but a scoped grant of an unscoped permission and a relationship grant of an unapproved one", async () => {
    const handle = createAuthorizationDrizzleDatabase(url);
    const pool = new Pool({ connectionString: url });
    try {
      // The first start of the upgraded installation records the permissions it discovers (ADR
      // 0087). This test's API discovers no module, so the 0.2.8 installation's Signage permissions
      // are recorded here, as a start with Signage installed records them; the decisions read the
      // records from this release on (ADR 0090).
      const signage = [
        ...new Set(
          fixture.decisions
            .map((decision) => decision.permission)
            .filter((permission) => permission.startsWith("signage.")),
        ),
      ].map((permissionId) => ({
        declaration: {
          baseline: "restricted" as const,
          description: `${permissionId}.`,
          implies: normalizedSet([]),
          moduleVersion: "0.2.8",
          scopes: normalizedSet([]),
        },
        moduleId: "signage",
        permissionId,
      }));
      await reconcilePermissionRecords(handle.db, {
        actor: { kind: "system" },
        audit: { correlationId: "startup-upgrade-signage" },
        observed: [...composeObservedPermissions([]), ...signage],
      });
      const evaluator = createAuthorizationEvaluator({
        devices: createDeviceStore(createDeviceDrizzleView(pool)),
        facts: createAuthorizationFactsReader(handle.db),
      });
      const principalFor = (key: string) => {
        if (key === "anonymous") return ANONYMOUS_PRINCIPAL;
        if (key.startsWith("device:")) {
          const device = fixture.devices[key.slice("device:".length)];
          return createDevicePrincipal(device?.deviceId);
        }
        return createAuthenticatedPrincipal(fixture.accounts[key]?.userId);
      };
      const differences: string[] = [];
      for (const decision of fixture.decisions) {
        const now = await evaluator.authorize({
          baseline: decision.baseline,
          permission: decision.permission,
          principal: principalFor(decision.principal),
          ...(decision.scope === undefined ? {} : { scopes: [decision.scope] }),
        });
        if (now.allowed !== decision.allowed) {
          differences.push(
            `${decision.principal} ${decision.permission}${decision.scope ? `@${decision.scope}` : ""}: 0.2.8 ${decision.allowed}, now ${now.allowed}`,
          );
        }
      }
      // An escalation and a lost permission both show up here, by name. These decisions change,
      // deliberately, and each was written by the fixture's seed through 0.2.8's store, "for what
      // 0.2.8 had no route for": no released version's routes could create either source.
      // - A scoped grant of a permission that accepts no scope types never counts (ADR 0090 §2,
      //   review of #245), so a narrowing to none removes scoped access.
      // - A relationship grant counts only while its permission's approved declaration allows them
      //   (ADR 0096 §7). No upgraded record is approved for it, whatever its module's manifest says,
      //   and Signage 0.2.0 declares none: fail closed. The grant is kept, giving nothing.
      expect(differences).toEqual([
        "member signage.view@channel-group:main-hall: 0.2.8 true, now false",
        "relationship signage.view: 0.2.8 true, now false",
        "relationship signage.view@channel-group:main-hall: 0.2.8 true, now false",
        "relationship signage.view@channel-group:elsewhere: 0.2.8 true, now false",
      ]);
      expect(fixture.decisions.length).toBeGreaterThan(100);
    } finally {
      await handle.close();
      await pool.end();
    }
  });
});

describe("people and displays keep working through the API", () => {
  it("signs every 0.2.8 account in with its 0.2.8 password, including the 8-character one", async () => {
    expect(fixture.accounts.member?.password).toHaveLength(8);
    for (const [key, account] of Object.entries(fixture.accounts)) {
      const response = await signIn(account.email, account.password);
      expect(response.status, key).toBe(200);
    }
    expect((await signIn(fixture.accounts.member?.email ?? "", "Pw0208aX")).status).toBe(401);
  });

  it("keeps every live 0.2.8 session signed in as its own account", async () => {
    for (const key of Object.keys(fixture.sessions)) {
      const response = await get("/api/v1/principal", sessionCookie(key));
      expect(response.status, key).toBe(200);
      const body = (await response.json()) as { kind?: string; userId?: string };
      expect(body, key).toEqual({ kind: "authenticated", userId: fixture.accounts[key]?.userId });
    }
  });

  it("shows every account every Settings section 0.2.8 showed it: the owner all of them", async () => {
    // ADR 0097 §9 only adds Accounts and Roles & Access, each by its own route's check, and the
    // `access` views, and ADR 0107 §1 adds Email, the owner's: everything 0.2.8 showed is unchanged,
    // but General, which joined Branding (ADR 0129), and Displays, which became Devices (ADR 0138
    // §1): each address opens the section that took it over.
    const added = new Set(["accounts", "access", "email"]);
    const joined = new Set(["general"]);
    const kept = (sections: readonly string[]) => sections.filter((section) => !added.has(section));
    const owner = (await (
      await get("/api/v1/dashboard/settings", sessionCookie("owner"))
    ).json()) as {
      sections: string[];
    };
    expect(fixture.settings.owner?.sections).toContain("general");
    expect(kept(owner.sections)).toEqual(
      fixture.settings.owner?.sections
        ?.filter((section) => !joined.has(section))
        .map((section) => (section === "displays" ? "devices" : section)),
    );
    expect(owner.sections).toEqual([
      "branding",
      "email",
      "accounts",
      "access",
      "devices",
      "navigation",
      "discover",
      "system",
    ]);
    for (const key of ["member", "editor"]) {
      const body = (await (await get("/api/v1/dashboard/settings", sessionCookie(key))).json()) as {
        sections: string[];
      };
      expect(kept(body.sections), key).toEqual(fixture.settings[key]?.sections ?? []);
    }
  });

  it("lets an explicit Core grant reach its route, and refuses those without it", async () => {
    const deviceManager = fixture.accounts.deviceManager;
    const signedIn = await signIn(deviceManager?.email ?? "", deviceManager?.password ?? "");
    const cookie = signedIn.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const devices = await get("/api/v1/devices", cookie);
    expect(devices.status).toBe(200);
    const listed = (await devices.json()) as { devices: { id: string; revokedAt?: unknown }[] };
    expect(listed.devices.map((device) => device.id).sort()).toEqual(
      Object.values(fixture.devices)
        .map((device) => device.deviceId)
        .sort(),
    );
    expect((await get("/api/v1/devices", sessionCookie("member"))).status).toBe(403);
  });

  it("keeps the paired display signed in as itself, and the revoked one out", async () => {
    const foyer = fixture.devices.foyer;
    const self = await get(
      "/api/v1/device-pairing/self",
      `${deviceCookieName}=${foyer?.sessionCookie}`,
    );
    expect(self.status).toBe(200);
    expect(((await self.json()) as { name: string }).name).toBe("Foyer screen");
    const lobby = fixture.devices.lobby;
    const refused = await get(
      "/api/v1/device-pairing/self",
      `${deviceCookieName}=${lobby?.sessionCookie}`,
    );
    expect(refused.status).not.toBe(200);
  });

  it("keeps an account's own preferences, and the Dashboard's group and Signage's place in it", async () => {
    const account = (await (
      await get("/api/v1/account", sessionCookie("member"))
    ).json()) as Record<string, unknown>;
    expect(account).toEqual(fixture.memberAccount);
    // The navigation API lists a group only with a running module in it, and Signage is not installed
    // in this test, so the stored layout is read directly (the deploy smoke reads it through the API).
    expect(
      await rows(
        url,
        `select g.label, p.module_id from ekklesia_core_dashboard_group g
           join ekklesia_core_dashboard_placement p on p.group_id = g.id where g.id = $1`,
        [fixture.navigationGroup.id],
      ),
    ).toEqual([{ label: "Worship", module_id: "signage" }]);
  });
});

describe("stored sign-ins, once the API runs as its own role (ADR 0081 §1)", () => {
  it("say no more than the network and browser family, also one an earlier image stored after the migration", async () => {
    const stored = (sessions: StoredSession[], id: string) =>
      sessions.find((session) => session.id === id);
    const before = stored(sessionsBeforeStart, "earlier-image-session");
    expect(before).toMatchObject({
      ip_address: earlierImageClient.address,
      user_agent: earlierImageClient.agent,
    });
    await vi.waitFor(
      async () => {
        // Nothing else about it changes: nobody is signed out.
        expect(stored(await storedSessions(url), "earlier-image-session")).toEqual({
          ...before,
          ip_address: "203.0.113.0/24",
          user_agent: "Firefox on Linux",
        });
      },
      { interval: 50, timeout: 10_000 },
    );
    // The sessions the migration had reduced say what they said.
    const now = new Map((await storedSessions(url)).map((session) => [session.id, session]));
    for (const session of sessionsAfter.filter(({ id }) => now.has(id))) {
      expect(now.get(session.id)).toMatchObject({
        ip_address: session.ip_address,
        user_agent: session.user_agent,
      });
    }
  });

  it("are deleted when they have expired, links too, and those still valid are not", async () => {
    const ids = async (table: string) =>
      (await rows<{ id: string }>(url, `select id from ${table}`)).map((row) => row.id);
    await vi.waitFor(
      async () => {
        expect(await ids("ekklesia_core_session")).not.toContain("expired-session");
        expect(await ids("ekklesia_core_verification")).not.toContain("expired-link");
      },
      { interval: 50, timeout: 10_000 },
    );
    expect(await ids("ekklesia_core_session")).toEqual(
      expect.arrayContaining(
        sessionsAfter
          .filter((session) =>
            Object.values(fixture.sessions).some(({ token }) => token === session.token),
          )
          .map((session) => session.id),
      ),
    );
    // The pending link is still here; the last test below uses it.
    expect(
      await rows(url, "select 1 from ekklesia_core_verification where identifier = $1", [
        `reset-password:${pendingResetToken}`,
      ]),
    ).toHaveLength(1);
  });
});

// Last in the file: it changes one Account's password, which the tests above sign in with.
describe("a reset link pending at the upgrade", () => {
  it("still resets its Account's password, once: the upgrade left its row as 0.2.8 stored it (ADR 0121 §5)", async () => {
    const account = fixture.accounts.expired;
    if (!account) throw new Error("No fixture account for the pending reset.");
    // Unchanged by the upgrade (the digests above say so too), and still stored as 0.2.8 stored it.
    expect(
      await rows(url, "select identifier from ekklesia_core_verification where value = $1", [
        account.userId,
      ]),
    ).toEqual([{ identifier: `reset-password:${pendingResetToken}` }]);

    const reset = async (newPassword: string) =>
      await fetch(`${origin}/api/auth/reset-password`, {
        body: JSON.stringify({ newPassword, token: pendingResetToken }),
        headers: { "content-type": "application/json", origin: dashboardOrigin },
        method: "POST",
      });
    const newPassword = "a passphrase chosen after the upgrade";
    expect((await reset(newPassword)).status).toBe(200);
    expect((await reset("another passphrase chosen after the upgrade")).status).toBe(400);
    expect((await signIn(account.email, account.password)).status).toBe(401);
    expect((await signIn(account.email, newPassword)).status).toBe(200);
  });
});
