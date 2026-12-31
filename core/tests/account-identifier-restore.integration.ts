import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { readAccountIdentifierDiagnosis } from "../src/account/identifier-diagnosis.js";
import {
  checkSecurityAuditIntegrity,
  EXPECTED_EVENT_LOG_FUNCTIONS,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
  verifySecurityAudit,
} from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import { securityAuditVerificationFailed } from "../src/cli/audit-report.js";
import {
  createDatabaseProvisioningSql,
  createValidatedPostgresClient,
  createValidatedPostgresPool,
  databaseRoleNames,
} from "../src/database/index.js";
import { readDatabaseRoleDiagnosis } from "../src/database/role-diagnosis.js";
import { databaseRoleChecks } from "../src/diagnostics/database-role-checks.js";
import { claimSnapshotReader } from "../src/events/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import { ciDockerLabel } from "./support/ci-docker-label.js";
import { assertRestrictedRuntime } from "./support/restricted-database.js";

/**
 * Migration 0024 (ADR 0100 §8; #273, step 273e) through the **supported full backup and restore**
 * (`deploy/README.md`, *Backups*; `docs/architecture/database-trust-boundaries.md` §10.3), on real,
 * separate clusters, each initialised by initdb with its own locale: provision the roles, restore as
 * the owner role with `pg_restore --no-owner --no-privileges`, provision again, verify the audit.
 * Nothing is simulated, and no protection is disabled.
 *
 * The source runs libc `en_US.utf8`, whose class admits U+00A0, U+2007, and U+202F at an end; the
 * builtin `C.UTF-8` target's refuses them, so the restore itself makes Accounts the released capture
 * refuses there. Two paths, each onto libc `C`, libc `en_US.utf8`, and builtin `C.UTF-8`:
 *
 * 1. an earlier installation (through 0023) restored, then upgraded by this release;
 * 2. an installation already at 0024, backed up and restored: its legacy rows load before the
 *    creation trigger exists, because the restore creates triggers after the data.
 *
 * This suite starts its own disposable PostgreSQL containers, as `event-restore.integration.ts` does,
 * with their own bootstrap superusers, used only to provision, dump, and restore.
 */

const run = promisify(execFile);
const image = "postgres:18.4-alpine3.24";
const instance = randomBytes(4).toString("hex");
const network = `ekklesia-identifier-restore-net-${instance}`;
const jobContainer = (process.env.EKKLESIA_TEST_JOB_CONTAINER ?? "").trim();
const containerized = jobContainer !== "";
const adminUser = "ekk_restore_admin";
const adminPassword = `restore-${randomBytes(12).toString("hex")}`;
const databaseName = `ekk_idrestore_${instance}`;
const roles = databaseRoleNames(databaseName);
const ownerPassword = `owner-${randomBytes(12).toString("hex")}`;
const runtimePassword = `runtime-${randomBytes(12).toString("hex")}`;
const sealerPassword = `sealer-${randomBytes(12).toString("hex")}`;
const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);

const INITDB = {
  "builtin-c-utf8": "--encoding=UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8",
  "libc-c": "--encoding=UTF8 --locale-provider=libc --locale=C",
  "libc-en-us": "--encoding=UTF8 --locale-provider=libc --locale=en_US.utf8",
} as const;
type Locale = keyof typeof INITDB;

const cp = (...points: number[]) => String.fromCodePoint(...points);
/** Created on the libc `en_US.utf8` source through the capture, which permits each there. */
const LEGACY: Readonly<Record<string, string>> = {
  dashLead: "-legacy",
  dot: ".",
  dotted: "a.b@c",
  figureTrail: `trail${cp(0x2007)}`,
  nbspLead: `${cp(0xa0)}lead`,
  nnbspTrail: `trail${cp(0x202f)}`,
};
/** Deactivated on the source: its reactivation is what the builtin target's class refused. */
const INACTIVE = `${cp(0xa0)}inactive`;
/** Outside the contract, from before the audit (0011). */
const INVALID = ["", cp(0x1f464).repeat(129)] as const;
/** What builtin `C.UTF-8` adds to libc `en_US.utf8`'s class, as ADR 0100's investigation measured. */
const BUILTIN_ONLY = new Set([0xa0, 0x1680, 0x2007, 0x202f]);
const refusedBeforeOn = (locale: Locale, id: string) => {
  if (locale !== "builtin-c-utf8") return false;
  const points = [...id].map((c) => c.codePointAt(0) as number);
  return BUILTIN_ONLY.has(points[0] as number) || BUILTIN_ONLY.has(points.at(-1) as number);
};

const containers: string[] = [];
let networkCreated = false;
let jobAttached = false;
let scratch: string | undefined;

async function docker(args: readonly string[]): Promise<string> {
  const { stdout } = await run("docker", [...args], { maxBuffer: 64 * 1024 * 1024 });
  return stdout.trim();
}

interface Cluster {
  readonly container: string;
  readonly locale: Locale;
  url(user: string, password: string): string;
}

async function startCluster(locale: Locale, label: string): Promise<Cluster> {
  const container = `ekklesia-identifier-restore-${label}-${instance}`;
  await docker([
    "run",
    "-d",
    ...ciDockerLabel(),
    "--name",
    container,
    ...(containerized ? ["--network", network] : ["-p", "127.0.0.1::5432"]),
    "-e",
    `POSTGRES_USER=${adminUser}`,
    "-e",
    `POSTGRES_PASSWORD=${adminPassword}`,
    "-e",
    `POSTGRES_DB=${databaseName}`,
    "-e",
    `POSTGRES_INITDB_ARGS=${INITDB[locale]}`,
    image,
  ]);
  containers.push(container);
  let host = container;
  let port = 5432;
  if (!containerized) {
    const published = await docker(["port", container, "5432"]);
    const match = /^127\.0\.0\.1:(\d+)$/u.exec(published.split("\n")[0]?.trim() ?? "");
    if (!match) throw new Error("The disposable cluster's port is not bound to loopback.");
    host = "127.0.0.1";
    port = Number(match[1]);
  }
  const cluster: Cluster = {
    container,
    locale,
    url: (user, password) =>
      `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${databaseName}`,
  };
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      for (let confirmations = 0; confirmations < 2; confirmations += 1) {
        const client = new Client({ connectionString: cluster.url(adminUser, adminPassword) });
        client.on("error", () => undefined);
        await client.connect();
        await client.query("SELECT 1");
        await client.end();
        // The entrypoint restarts the server once after initialization: confirm it stays up.
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      return cluster;
    } catch {
      if (Date.now() > deadline) throw new Error("The disposable cluster did not become ready.");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

const admin = (cluster: Cluster) => cluster.url(adminUser, adminPassword);
const ownerUrl = (cluster: Cluster) => cluster.url(roles.owner, ownerPassword);
const runtimeUrl = (cluster: Cluster) => cluster.url(roles.runtime, runtimePassword);
const sealerUrl = (cluster: Cluster) => cluster.url(roles.sealer, sealerPassword);

async function query<T>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function attempt(url: string, text: string, values: unknown[]) {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query(text, values);
    return { ok: true } as const;
  } catch (error) {
    return { message: (error as Error).message, ok: false } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** `pnpm database:provision`'s SQL, as the bootstrap superuser: idempotent, and after a restore it
 * hands every restored object to the owner role. */
async function provision(cluster: Cluster): Promise<void> {
  await query(
    admin(cluster),
    createDatabaseProvisioningSql({
      databaseName,
      moduleDatabaseSecret: "0123456789abcdef".repeat(4),
      modulePrefixes: [],
      ownerPassword,
      runtimePassword,
      sealerPassword,
    }),
  );
}

async function migrate(cluster: Cluster, through?: string) {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-idrestore-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    const end =
      through === undefined
        ? aggregate.migrations.length
        : aggregate.migrations.findIndex((m) => m.moduleId === "core" && m.tag === through) + 1;
    expect(end, through).toBeGreaterThan(0);
    return await applyModuleMigrations({
      aggregate: { ...aggregate, migrations: aggregate.migrations.slice(0, end) },
      database: createPostgresMigrationDatabase(ownerUrl(cluster)),
      operatorRun: { correlationId: `cli-idrestore-${randomBytes(3).toString("hex")}` },
      privileges: {
        databaseName,
        modulePrefixes: [],
        ownerRole: roles.owner,
        runtimeRole: roles.runtime,
        sealerRole: roles.sealer,
      },
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

const insert = (url: string, id: string, tag: string) =>
  attempt(url, "INSERT INTO ekklesia_core_user (id, name, email) VALUES ($1, $2, $3)", [
    id,
    `Legacy ${tag}`,
    `${tag.toLowerCase()}-${randomBytes(2).toString("hex")}@example.org`,
  ]);

/** pg_dump as the owner role, a non-superuser, as the backup role will be (ADR 0084 §7). */
async function dump(cluster: Cluster, to: string): Promise<void> {
  await docker([
    "exec",
    "-e",
    `PGPASSWORD=${ownerPassword}`,
    cluster.container,
    "pg_dump",
    "-h",
    "127.0.0.1",
    "-U",
    roles.owner,
    "-d",
    databaseName,
    "-Fc",
    "-f",
    "/tmp/identifier-restore.dump",
  ]);
  await docker(["cp", `${cluster.container}:/tmp/identifier-restore.dump`, to]);
}

/** `deploy/README.md`, *Backups*, steps 1 to 3, onto an empty database of the cluster's locale. */
async function restore(cluster: Cluster, from: string): Promise<void> {
  const postgres = cluster.url(adminUser, adminPassword).replace(`/${databaseName}`, "/postgres");
  await query(postgres, `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await query(postgres, `CREATE DATABASE "${databaseName}" TEMPLATE template0`);
  await provision(cluster);
  await docker(["cp", from, `${cluster.container}:/tmp/identifier-restore.dump`]);
  await docker([
    "exec",
    "-e",
    `PGPASSWORD=${ownerPassword}`,
    cluster.container,
    "pg_restore",
    "-h",
    "127.0.0.1",
    "-U",
    roles.owner,
    "--no-owner",
    "--no-privileges",
    "--exit-on-error",
    "-d",
    databaseName,
    "/tmp/identifier-restore.dump",
  ]);
  await provision(cluster);
  // The provisioning also handed every restored object to the owner: the API's role is restricted.
  await assertRestrictedRuntime(runtimeUrl(cluster));
}

/** Seals, pass after pass, as the audit worker runs, until idle; after a restore onto another
 * cluster the first pass re-baselines (deploy/README.md). A refused pass fails the test. */
async function seal(cluster: Cluster): Promise<void> {
  const { pool, close } = createValidatedPostgresPool(runtimeUrl(cluster));
  try {
    const store = await resolveSecurityAuditStore(pool);
    if (store === undefined) throw new Error("The audit store is not installed.");
    const claim = await claimSnapshotReader({
      connect: async () => {
        const client = createValidatedPostgresClient(sealerUrl(cluster));
        await client.connect();
        return client;
      },
      cursor: store.cursor,
      identity: SECURITY_AUDIT_SEALER_IDENTITY,
      key: SECURITY_AUDIT_SEALER_LOCK_KEY,
      kind: "audit-sealer",
    });
    expect(claim).toBeDefined();
    const held = claim as NonNullable<typeof claim>;
    const sealer = createValidatedPostgresPool(sealerUrl(cluster));
    const passes: string[] = [];
    try {
      for (let pass = 0; pass < 10; pass += 1) {
        const result = await sealSecurityAudit({ claim: held, pool: sealer.pool, store });
        passes.push(result.status);
        if (result.status === "idle" || result.status === "integrity-failed") break;
      }
      expect(passes.at(-1), passes.join(", ")).toBe("idle");
    } finally {
      await sealer.close();
      await held.release();
    }
  } finally {
    await close();
  }
}

/** Every check this release's operator runs before reopening. */
async function checks(cluster: Cluster) {
  const { pool, close } = createValidatedPostgresPool(runtimeUrl(cluster));
  try {
    const integrity = await checkSecurityAuditIntegrity(pool);
    const verification = await verifySecurityAudit(pool);
    const roleChecks = databaseRoleChecks(
      await readDatabaseRoleDiagnosis(runtimeUrl(cluster), {}),
      {
        migrationCredentialInEnvironment: false,
        modulePrefixes: [],
        sealerCredentialInEnvironment: false,
      },
    )
      .filter((check) => ["database.privileges", "database.owner-rights"].includes(check.id))
      .map((check) => [check.id, check.status]);
    const diagnosis = await readAccountIdentifierDiagnosis(pool);
    return {
      auditVerifyFailed: securityAuditVerificationFailed(verification),
      capture: (diagnosis as { capture: unknown }).capture,
      findings: verification.findings,
      integrity: integrity.problems,
      outsideContract: (diagnosis as { outsideContract: number }).outsideContract,
      roleChecks,
    };
  } finally {
    await close();
  }
}

/** The 0024 objects as PostgreSQL holds them: digests, owners, grants, definer state, triggers. */
async function objects(cluster: Cluster) {
  const functions = await query<Record<string, unknown>>(
    ownerUrl(cluster),
    `SELECT p.proname, ${SECURITY_AUDIT_FUNCTION_DIGEST_SQL} AS digest, r.definition_sha256 AS recorded,
            pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl, p.prosecdef, p.proconfig
       FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
       LEFT JOIN ekklesia_core_security_audit_function AS r
         ON r.name = p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('ekklesia_core_event_capture_user', 'ekklesia_core_event_capture_account_status',
                          'ekklesia_core_account_identifier_creation_rule')
      ORDER BY p.proname`,
  );
  const triggers = await query<{ tgname: string; tgenabled: string }>(
    ownerUrl(cluster),
    `SELECT t.tgname, t.tgenabled FROM pg_trigger AS t
      WHERE t.tgrelid IN ('ekklesia_core_user'::regclass, 'ekklesia_core_account_status'::regclass)
        AND NOT t.tgisinternal ORDER BY t.tgname`,
  );
  return { functions, triggers };
}

const expectedDigest = (name: string) =>
  EXPECTED_EVENT_LOG_FUNCTIONS.find((f) => f.signature === `${name}()`)?.sha256;

function expectReleasedObjects(found: Awaited<ReturnType<typeof objects>>): void {
  expect(found.functions.map((f) => f.proname)).toEqual([
    "ekklesia_core_account_identifier_creation_rule",
    "ekklesia_core_event_capture_account_status",
    "ekklesia_core_event_capture_user",
  ]);
  for (const f of found.functions) {
    const name = f.proname as string;
    expect(f.digest, name).toBe(expectedDigest(name));
    expect(f.recorded, name).toBe(expectedDigest(name));
    expect(f.owner, name).toBe(roles.owner);
    expect(f.acl, name).toBe(`{${roles.owner}=X/${roles.owner}}`);
    expect(f.prosecdef, name).toBe(name !== "ekklesia_core_account_identifier_creation_rule");
  }
  expect(found.triggers.every((t) => t.tgenabled === "A")).toBe(true);
  expect(found.triggers.map((t) => t.tgname)).toContain(
    "ekklesia_core_user_identifier_creation_rule",
  );
}

/** Every legacy Account: changed, deactivated, reactivated, and deleted, each with its event; the
 * deactivated one reactivated; the invalid ones still refused; and the creation rule in force. */
async function exerciseLegacy(cluster: Cluster): Promise<void> {
  const runtime = runtimeUrl(cluster);
  const owner = ownerUrl(cluster);
  const latest = async (id: string) =>
    (
      await query<{ type: string; payload: unknown }>(
        owner,
        "SELECT type, payload FROM ekklesia_core_event WHERE stream = $1 ORDER BY stream_version DESC LIMIT 1",
        [`account:${id}`],
      )
    )[0];
  expect(
    await attempt(owner, "DELETE FROM ekklesia_core_account_status WHERE user_id = $1", [INACTIVE]),
  ).toEqual({ ok: true });
  expect(await latest(INACTIVE)).toEqual({
    payload: { accountId: INACTIVE },
    type: "core.account.reactivated",
  });
  for (const [tag, id] of Object.entries(LEGACY)) {
    expect(
      await query(runtime, "SELECT 1 FROM ekklesia_core_user WHERE id = $1", [id]),
      tag,
    ).toHaveLength(1);
    expect(
      await attempt(runtime, "UPDATE ekklesia_core_user SET name = 'After restore' WHERE id = $1", [
        id,
      ]),
      tag,
    ).toEqual({ ok: true });
    expect(await latest(id), tag).toEqual({
      payload: { accountId: id, changed: ["display-name"] },
      type: "core.account.identity-changed",
    });
    expect(
      await attempt(owner, "INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)", [id]),
      tag,
    ).toEqual({ ok: true });
    expect(await latest(id), tag).toEqual({
      payload: { accountId: id },
      type: "core.account.deactivated",
    });
    expect(
      await attempt(owner, "DELETE FROM ekklesia_core_account_status WHERE user_id = $1", [id]),
      tag,
    ).toEqual({ ok: true });
    expect(await latest(id), tag).toEqual({
      payload: { accountId: id },
      type: "core.account.reactivated",
    });
    expect(
      await attempt(runtime, "DELETE FROM ekklesia_core_user WHERE id = $1", [id]),
      tag,
    ).toEqual({ ok: true });
    expect(await latest(id), tag).toEqual({
      payload: { accountId: id },
      type: "core.account.deleted",
    });
  }
  for (const id of INVALID) {
    expect(
      await attempt(runtime, "UPDATE ekklesia_core_user SET name = 'x' WHERE id = $1", [id]),
    ).toEqual({
      message: "ekklesia event log: an Account identifier is not a valid account reference",
      ok: false,
    });
  }
  expect(await insert(runtime, "-new", "new")).toEqual({
    message:
      "ekklesia accounts: a new Account identifier must be a letter or digit, then up to 127 letters, digits, underscores, or hyphens",
    ok: false,
  });
  expect(await insert(runtime, "Conforming-1", "conforming")).toEqual({ ok: true });
}

afterAll(async () => {
  for (const container of containers) {
    await docker(["rm", "-f", "-v", container]).catch(() => undefined);
  }
  if (jobAttached)
    await docker(["network", "disconnect", network, jobContainer]).catch(() => undefined);
  if (networkCreated) await docker(["network", "rm", network]).catch(() => undefined);
  if (scratch !== undefined) await rm(scratch, { force: true, recursive: true });
});

describe.sequential("migration 0024 through the supported full backup and restore (ADR 0100 §8)", () => {
  let earlierDump: string;
  let currentDump: string;
  let sourceUsers: { digest: string; rows: number };
  const targets: Partial<Record<Locale, Cluster>> = {};

  it("prepares an earlier installation with legacy Accounts on libc en_US.utf8, and dumps it at 0023 and at 0024", async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-idrestore-"));
    earlierDump = path.join(scratch, "earlier.dump");
    currentDump = path.join(scratch, "current.dump");
    if (containerized) {
      await docker(["network", "create", ...ciDockerLabel(), network]);
      networkCreated = true;
      await docker(["network", "connect", network, jobContainer]);
      jobAttached = true;
    }
    const [source, ...rest] = await Promise.all([
      startCluster("libc-en-us", "source"),
      startCluster("libc-c", "c"),
      startCluster("libc-en-us", "en-us"),
      startCluster("builtin-c-utf8", "builtin"),
    ]);
    for (const cluster of rest) targets[cluster.locale] = cluster;
    const facts = await query<{ encoding: string; provider: string; ctype: string }>(
      admin(source),
      "SELECT pg_encoding_to_char(encoding) AS encoding, datlocprovider AS provider, datctype AS ctype FROM pg_database WHERE datname = current_database()",
    );
    expect(facts).toEqual([{ ctype: "en_US.utf8", encoding: "UTF8", provider: "c" }]);
    await provision(source);
    await migrate(source, "0010_dashboard_group_icon");
    for (const [index, id] of INVALID.entries()) {
      expect(await insert(runtimeUrl(source), id, `invalid${index}`)).toEqual({ ok: true });
    }
    await migrate(source, "0023_relationship_grants");
    for (const [tag, id] of [...Object.entries(LEGACY), ["inactive", INACTIVE] as const]) {
      expect(await insert(runtimeUrl(source), id, tag), tag).toEqual({ ok: true });
    }
    expect(
      await attempt(
        ownerUrl(source),
        "INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)",
        [INACTIVE],
      ),
    ).toEqual({ ok: true });
    // Not sealed before 0024: this release's sealer refuses a database without it (#189).
    [sourceUsers] = (await query<{ digest: string; rows: number }>(
      ownerUrl(source),
      `SELECT count(*)::int AS rows, md5(string_agg(row_to_json(u)::text, E'\\n' ORDER BY u.id COLLATE "C")) AS digest
         FROM ekklesia_core_user AS u`,
    )) as [{ digest: string; rows: number }];
    await dump(source, earlierDump);
    // The same installation upgraded in place, then dumped again.
    expect((await migrate(source)).applied.map((m) => m.identity)).toEqual([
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
    await seal(source);
    expectReleasedObjects(await objects(source));
    await dump(source, currentDump);
  }, 600_000);

  for (const locale of ["libc-c", "libc-en-us", "builtin-c-utf8"] as const) {
    it(`restores the earlier installation onto ${locale}, reproduces what its class refuses, and upgrades it`, async () => {
      const target = targets[locale] as Cluster;
      await restore(target, earlierDump);
      const facts = await query<{ encoding: string; provider: string }>(
        admin(target),
        "SELECT pg_encoding_to_char(encoding) AS encoding, datlocprovider AS provider FROM pg_database WHERE datname = current_database()",
      );
      expect(facts).toEqual([
        { encoding: "UTF8", provider: locale === "builtin-c-utf8" ? "b" : "c" },
      ]);
      // Every legacy row loaded, exactly; nothing was refused by the load.
      const [users] = await query<{ digest: string; rows: number }>(
        ownerUrl(target),
        `SELECT count(*)::int AS rows, md5(string_agg(row_to_json(u)::text, E'\\n' ORDER BY u.id COLLATE "C")) AS digest
           FROM ekklesia_core_user AS u`,
      );
      expect(users).toEqual(sourceUsers);
      // The restriction, reproduced on this cluster before 0024.
      for (const [tag, id] of Object.entries(LEGACY)) {
        const renamed = await attempt(
          runtimeUrl(target),
          "UPDATE ekklesia_core_user SET name = 'Before' WHERE id = $1",
          [id],
        );
        expect(renamed.ok, `${tag} before 0024`).toBe(!refusedBeforeOn(locale, id));
      }
      const reactivated = await attempt(
        ownerUrl(target),
        "DELETE FROM ekklesia_core_account_status WHERE user_id = $1",
        [INACTIVE],
      );
      expect(reactivated.ok).toBe(!refusedBeforeOn(locale, INACTIVE));
      if (reactivated.ok) {
        // Put it back as the backup had it (the source's class permitted it, and so does this one).
        expect(
          await attempt(
            ownerUrl(target),
            "INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)",
            [INACTIVE],
          ),
        ).toEqual({ ok: true });
      }
      const before = await checks(target);
      expect(before.capture).toMatchObject({
        refused: locale === "builtin-c-utf8" ? 4 : 0,
        state: "counted",
      });
      // Upgraded by this release.
      expect((await migrate(target)).applied.map((m) => m.identity)).toEqual([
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
      expectReleasedObjects(await objects(target));
      await seal(target);
      const after = await checks(target);
      expect(after).toEqual({
        auditVerifyFailed: false,
        capture: { state: "not-applicable" },
        findings: [],
        integrity: [],
        outsideContract: 2,
        roleChecks: [
          ["database.privileges", "pass"],
          ["database.owner-rights", "pass"],
        ],
      });
      await exerciseLegacy(target);
    }, 300_000);
  }

  for (const locale of ["libc-c", "libc-en-us", "builtin-c-utf8"] as const) {
    it(`restores an installation already at 0024 onto ${locale}: legacy rows load before the creation trigger, and every definition, owner, grant, and digest is as released`, async () => {
      const target = targets[locale] as Cluster;
      await restore(target, currentDump);
      const [users] = await query<{ rows: number }>(
        ownerUrl(target),
        "SELECT count(*)::int AS rows FROM ekklesia_core_user",
      );
      expect(users?.rows).toBe(sourceUsers.rows);
      // Nothing to apply, and every object as the release defines it.
      expect((await migrate(target)).applied).toEqual([]);
      expectReleasedObjects(await objects(target));
      await seal(target);
      expect(await checks(target)).toEqual({
        auditVerifyFailed: false,
        capture: { state: "not-applicable" },
        findings: [],
        integrity: [],
        outsideContract: 2,
        roleChecks: [
          ["database.privileges", "pass"],
          ["database.owner-rights", "pass"],
        ],
      });
      await exerciseLegacy(target);
    }, 300_000);
  }
});
