import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEkklesiaUserId } from "@ekklesia/contracts";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readAccountIdentifierDiagnosis } from "../src/account/identifier-diagnosis.js";
import { deactivateAccount, reactivateAccount } from "../src/account/status.js";
import {
  checkSecurityAuditIntegrity,
  EXPECTED_EVENT_LOG_FUNCTIONS,
  isEventLogIntegrityProblem,
  readSecurityAuditDiagnosis,
  SECURITY_AUDIT_FUNCTION_DIGEST_SQL,
  verifySecurityAudit,
} from "../src/audit/index.js";
import {
  resolveSecurityAuditStore,
  SECURITY_AUDIT_SEALER_IDENTITY,
  SECURITY_AUDIT_SEALER_LOCK_KEY,
  sealSecurityAudit,
} from "../src/audit/sealer.js";
import {
  createAuthorizationDrizzleView,
  createAuthorizationStore,
} from "../src/authorization/index.js";
import { securityAuditVerificationFailed } from "../src/cli/audit-report.js";
import {
  CORE_TABLE_MANIFEST,
  createValidatedPostgresClient,
  createValidatedPostgresPool,
} from "../src/database/index.js";
import { readDatabaseRoleDiagnosis } from "../src/database/role-diagnosis.js";
import { accountIdentifierChecks } from "../src/diagnostics/account-identifier-checks.js";
import { databaseRoleChecks } from "../src/diagnostics/database-role-checks.js";
import { eventLogChecks } from "../src/diagnostics/event-log-checks.js";
import { releaseMigrationState } from "../src/diagnostics/release-migrations.js";
import { securityAuditChecks } from "../src/diagnostics/security-audit-checks.js";
import { claimSnapshotReader } from "../src/events/index.js";
import { readEventLogDiagnosis } from "../src/events/log.js";
import { meetsAccountIdCreationRule } from "../src/identity/account-identifier.js";
import {
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
} from "../src/identity/index.js";
import { NEWEST_CORE_MIGRATION_TAG } from "../src/migrations/core-source.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
  planModuleMigrations,
} from "../src/migrations/index.js";
import {
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  type DatabaseLocale,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  sealerUrlFor,
} from "./support/restricted-database.js";

/** The password policy's installation context (ADR 0101 §10), stated explicitly: none configured. */
const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

/**
 * Migration 0024 (ADR 0100 §8; #273, step 273e) against real PostgreSQL, on each of the three locale
 * configurations ADR 0100's investigation measured, under the owner and runtime roles. Every legacy
 * Account is created **before** the migration, at the point of the release history where such a row
 * could have been created, through the migrations of that point: an invalid identifier before the
 * audit (0011), a valid one this locale's class refuses before the event capture (0013), and the rest
 * through the capture, at 0023. Then the restriction is reproduced, the migration applied, and every
 * operation proven. The restore onto another locale is `account-identifier-restore.integration.ts`.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const coreMigrationsDirectory = path.join(here, "..", "drizzle");
const cp = (...points: number[]) => String.fromCodePoint(...points);
const tracked = new Set<string>();

type UtfLocale = Exclude<DatabaseLocale, "cluster-default" | "sql-ascii">;
const LOCALES: readonly UtfLocale[] = ["libc-c", "libc-en-us", "builtin-c-utf8"];

/** `[[:space:]]` in each configuration, as ADR 0100's investigation measured it (design §2). */
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const LIBC_C_SPACE = [...range(0x09, 0x0d), 0x20];
const LIBC_EN_US_SPACE = [
  ...LIBC_C_SPACE,
  0x85,
  ...range(0x2000, 0x2006),
  ...range(0x2008, 0x200a),
  0x2028,
  0x2029,
  0x205f,
  0x3000,
];
const SPACE: Readonly<Record<UtfLocale, ReadonlySet<number>>> = {
  "builtin-c-utf8": new Set([...LIBC_EN_US_SPACE, 0xa0, 0x1680, 0x2007, 0x202f]),
  "libc-c": new Set(LIBC_C_SPACE),
  "libc-en-us": new Set(LIBC_EN_US_SPACE),
};
/** Whether the released capture checks refuse `id` on `locale`: a class member at an end. */
function releasedCaptureRefuses(id: string, locale: UtfLocale): boolean {
  const points = [...id].map((c) => c.codePointAt(0) as number);
  return SPACE[locale].has(points[0] as number) || SPACE[locale].has(points.at(-1) as number);
}

/** Valid identifiers outside the creation rule, the brief's list and more. */
const VALID_LEGACY: Readonly<Record<string, string>> = {
  astral128: cp(0x1f464).repeat(128),
  bomLead: `${cp(0xfeff)}lead`,
  dashLead: "-legacy",
  dot: ".",
  dots: "..",
  dotted: "a.b@c",
  figureTrail: `trail${cp(0x2007)}`,
  ideographicLead: `${cp(0x3000)}ideo`,
  nbspLead: `${cp(0xa0)}lead`,
  nelLead: `${cp(0x85)}next`,
  spaceTrail: "space ",
  underscoreLead: "_under",
};
/** Outside the contract, which only a row from before migration 0013 can be (its capture refuses
 * both). Seeded before the audit, 0011, because 0012's audit capture already refuses an empty one,
 * whose record would have no subject. */
const INVALID: Readonly<Record<string, string>> = {
  empty: "",
  long129: cp(0x1f464).repeat(129),
};
/** A legacy Account deactivated before 0024, reactivated after it. */
const INACTIVE_LEGACY = "-inactive";
/** Tables that must hold rows before the invariants are compared, so no comparison is vacuous. */
const POPULATED = [
  "ekklesia_core_account",
  "ekklesia_core_account_status",
  "ekklesia_core_event",
  "ekklesia_core_event_consumer",
  "ekklesia_core_event_stream",
  "ekklesia_core_migrations",
  "ekklesia_core_platform_owner",
  "ekklesia_core_security_audit",
  "ekklesia_core_security_audit_function",
  "ekklesia_core_session",
  "ekklesia_core_user",
  "ekklesia_core_verification",
] as const;

async function coreAggregate() {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-273e-no-modules-"));
  try {
    return await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

/** Core's migrations through `tag`, or all of them, as `pnpm migrations:apply` applies them: as the
 * owner role, with the manifest's grants, recorded as an operator's run when `operator` is set. */
async function migrate(url: string, tag?: string, operator = false) {
  const aggregate = await coreAggregate();
  const end =
    tag === undefined
      ? aggregate.migrations.length
      : aggregate.migrations.findIndex((m) => m.moduleId === "core" && m.tag === tag) + 1;
  expect(end, tag).toBeGreaterThan(0);
  return applyModuleMigrations({
    aggregate: { ...aggregate, migrations: aggregate.migrations.slice(0, end) },
    database: createPostgresMigrationDatabase(ownerUrlFor(url)),
    ...(operator
      ? { operatorRun: { correlationId: `cli-273e-${randomBytes(3).toString("hex")}` } }
      : {}),
    privileges: privilegesFor(url),
  });
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function query<T>(url: string, text: string, values: unknown[] = []): Promise<T[]> {
  const client = await connect(url);
  try {
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** One statement in its own transaction, kept (`commit`) or rolled back. */
async function attempt(
  url: string,
  text: string,
  values: unknown[],
  commit: boolean,
): Promise<{ ok: true } | { ok: false; code: string | undefined; message: string }> {
  const client = await connect(url);
  try {
    await client.query("BEGIN");
    await client.query(text, values);
    await client.query(commit ? "COMMIT" : "ROLLBACK");
    return { ok: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const failure = error as { code?: string; message: string };
    return { code: failure.code, message: failure.message, ok: false };
  } finally {
    await client.end().catch(() => undefined);
  }
}

const insertAccount = (url: string, id: string, tag: string) =>
  attempt(
    url,
    "INSERT INTO ekklesia_core_user (id, name, email) VALUES ($1, $2, $3)",
    [id, `Legacy ${tag}`, `${tag.toLowerCase()}-${randomBytes(2).toString("hex")}@example.org`],
    true,
  );

/** Every Core table's rows, as a count and a digest, read as the owner, in one snapshot. */
async function tableState(url: string): Promise<Record<string, { rows: number; digest: string }>> {
  const tables = Object.keys(CORE_TABLE_MANIFEST).sort();
  const client = await connect(ownerUrlFor(url));
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const state: Record<string, { rows: number; digest: string }> = {};
    for (const table of tables) {
      const exists = await client.query("SELECT to_regclass($1) IS NOT NULL AS present", [table]);
      if (!exists.rows[0]?.present) continue;
      const result = await client.query(
        `SELECT count(*)::int AS rows,
                md5(coalesce(string_agg(row_to_json(t)::text, E'\\n' ORDER BY row_to_json(t)::text COLLATE "C"), '')) AS digest
           FROM "${table}" AS t`,
      );
      state[table] = result.rows[0] as { rows: number; digest: string };
    }
    await client.query("COMMIT");
    return state;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The two capture functions and every Account-table trigger, as PostgreSQL holds them. */
async function definitions(url: string) {
  const functions = await query<Record<string, unknown>>(
    ownerUrlFor(url),
    `SELECT p.proname, p.prosrc, p.prosecdef, p.proconfig, p.provolatile, p.proisstrict,
            pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl,
            ${SECURITY_AUDIT_FUNCTION_DIGEST_SQL} AS digest
       FROM pg_proc AS p JOIN pg_language AS l ON l.oid = p.prolang
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('ekklesia_core_event_capture_user', 'ekklesia_core_event_capture_account_status',
                          'ekklesia_core_account_identifier_creation_rule')
      ORDER BY p.proname`,
  );
  const triggers = await query<Record<string, unknown>>(
    ownerUrlFor(url),
    `SELECT c.relname, t.tgname, t.tgenabled, t.tgtype, pg_get_triggerdef(t.oid) AS def
       FROM pg_trigger AS t JOIN pg_class AS c ON c.oid = t.tgrelid
      WHERE c.relname IN ('ekklesia_core_user', 'ekklesia_core_account_status') AND NOT t.tgisinternal
      ORDER BY c.relname, t.tgname`,
  );
  return { functions, triggers };
}

async function latestEvent(url: string, id: string) {
  const [row] = await query<{
    type: string;
    payload: Record<string, unknown>;
    version: string;
    schema: number;
  }>(
    ownerUrlFor(url),
    `SELECT type, payload, stream_version::text AS version, version AS schema FROM ekklesia_core_event
      WHERE stream = $1 ORDER BY stream_version DESC LIMIT 1`,
    [`account:${id}`],
  );
  return row;
}

/** Seals every committed audit record, as the audit worker does, so the chain has links to keep. */
async function seal(url: string, pool: Pool): Promise<readonly string[]> {
  const store = await resolveSecurityAuditStore(pool);
  if (store === undefined) throw new Error("The audit store is not installed.");
  const claim = await claimSnapshotReader({
    connect: async () => {
      const client = createValidatedPostgresClient(sealerUrlFor(url));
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
  const sealer = createValidatedPostgresPool(sealerUrlFor(url));
  const passes: string[] = [];
  try {
    // Pass after pass, as the audit worker runs, until nothing is left to seal.
    for (let pass = 0; pass < 10; pass += 1) {
      const result = await sealSecurityAudit({ claim: held, pool: sealer.pool, store });
      passes.push(`${result.status}${"sealed" in result ? ` ${result.sealed}` : ""}`);
      if (result.status === "idle" || result.status === "integrity-failed") break;
    }
  } finally {
    await sealer.close();
    await held.release();
  }
  return passes;
}

const OLD_CONDITION =
  "  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128\n" +
  "     OR account_id ~ '^[[:space:]]' OR account_id ~ '[[:space:]]$' THEN\n";
const NEW_CONDITION = "  IF account_id IS NULL OR length(account_id) NOT BETWEEN 1 AND 128 THEN\n";

async function roleChecks(url: string) {
  return databaseRoleChecks(await readDatabaseRoleDiagnosis(url, {}), {
    migrationCredentialInEnvironment: false,
    modulePrefixes: [],
    sealerCredentialInEnvironment: false,
  }).map((check) => [check.id, check.status]);
}

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

async function newDatabase(label: string, locale: DatabaseLocale): Promise<string> {
  const name = `ekk_273e_${label}_${process.pid}_${randomBytes(3).toString("hex")}`.replaceAll(
    "-",
    "_",
  );
  tracked.add(name);
  return (await createRestrictedDatabase(name, [], locale)).runtimeUrl;
}

describe.each(
  LOCALES,
)("migration 0024 on %s, with legacy Accounts created before it (ADR 0100 §8)", (locale) => {
  let url: string;
  let pool: Pool;
  let closePool: () => Promise<void>;
  let generated: string;
  let before: Awaited<ReturnType<typeof tableState>>;
  let definitionsBefore: Awaited<ReturnType<typeof definitions>>;
  const refusedHere = Object.entries(VALID_LEGACY).filter(([, id]) =>
    releasedCaptureRefuses(id, locale),
  );
  const permittedHere = Object.entries(VALID_LEGACY).filter(
    ([, id]) => !releasedCaptureRefuses(id, locale),
  );

  beforeAll(async () => {
    url = await newDatabase(`legacy_${locale}`, locale);
    const facts = await query<{
      encoding: string;
      provider: string;
      ctype: string;
      locale: string | null;
    }>(
      ownerUrlFor(url),
      `SELECT pg_encoding_to_char(encoding) AS encoding, datlocprovider AS provider, datctype AS ctype,
              datlocale AS locale FROM pg_database WHERE datname = current_database()`,
    );
    expect(facts[0]).toEqual(
      {
        "builtin-c-utf8": {
          ctype: expect.any(String),
          encoding: "UTF8",
          locale: "C.UTF-8",
          provider: "b",
        },
        "libc-c": { ctype: "C", encoding: "UTF8", locale: null, provider: "c" },
        "libc-en-us": { ctype: "en_US.utf8", encoding: "UTF8", locale: null, provider: "c" },
      }[locale],
    );

    // Before the audit (0011): identifiers outside the contract, which only such a row can hold.
    await migrate(url, "0010_dashboard_group_icon");
    for (const [tag, id] of Object.entries(INVALID)) {
      expect(await insertAccount(url, id, tag), tag).toEqual({ ok: true });
    }
    // Before the event capture (0013): the valid identifiers this locale's class refuses, as a direct
    // import by the table's owner (this release's grants give the runtime role no INSERT on the audit,
    // which 0012's capture writes to as the inserting role; from 0016 it appends through a definer).
    await migrate(url, "0012_security_audit_capture");
    for (const [tag, id] of refusedHere) {
      expect(await insertAccount(ownerUrlFor(url), id, tag), tag).toEqual({ ok: true });
    }
    // The release before 0024: the rest, through the capture, and a Better Auth Account with its
    // credential, a session, and a verification row, so every kind of record is present.
    await migrate(url, "0023_relationship_grants", true);
    await assertRestrictedRuntime(url);
    for (const [tag, id] of permittedHere) {
      expect(await insertAccount(url, id, tag), tag).toEqual({ ok: true });
    }
    const identity = createIdentityDrizzleDatabase(url, {});
    await createBootstrapIdentityCreator(
      identity.db,
      NO_INSTALLATION_CONTEXT,
    )({
      email: `generated-${locale}@example.test`,
      name: "Generated",
      password: `pw-${randomBytes(12).toString("hex")}`,
    });
    await identity.close();
    const created = await query<{ id: string }>(
      url,
      "SELECT id FROM ekklesia_core_user WHERE email = $1",
      [`generated-${locale}@example.test`],
    );
    generated = created[0]?.id ?? "";
    expect(generated).not.toBe("");
    await query(
      url,
      "INSERT INTO ekklesia_core_session (id, expires_at, token, updated_at, user_id) VALUES ($1, now() + interval '1 day', $2, now(), $3)",
      [`session-${locale}`, randomBytes(16).toString("hex"), generated],
    );
    await query(
      url,
      "INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at) VALUES ($1, 'email-verification', $2, now() + interval '1 day')",
      [`verification-${locale}`, randomBytes(8).toString("hex")],
    );
    // A deactivated legacy Account, a platform owner naming a legacy Account, and a consumer with
    // undelivered events on legacy streams: every kind of record the migration must leave alone.
    expect(await insertAccount(url, INACTIVE_LEGACY, "inactive")).toEqual({ ok: true });
    expect(
      await attempt(
        ownerUrlFor(url),
        "INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)",
        [INACTIVE_LEGACY],
        true,
      ),
    ).toEqual({ ok: true });
    const reads = new Pool({ connectionString: url });
    try {
      const store = createAuthorizationStore(createAuthorizationDrizzleView(reads));
      // Two owners, so the legacy one can still be deactivated afterwards (ADR 0088 §7).
      await store.grantPlatformOwner(parseEkklesiaUserId(generated), { type: "system" });
      await store.grantPlatformOwner(parseEkklesiaUserId(VALID_LEGACY.dotted as string), {
        type: "system",
      });
    } finally {
      await reads.end();
    }
    await query(url, "SELECT ekklesia_core_event_register_consumer('example', 'account-events')");
    for (const [, id] of permittedHere) {
      expect(
        await attempt(
          url,
          "UPDATE ekklesia_core_user SET name = name || '.' WHERE id = $1",
          [id],
          true,
        ),
      ).toEqual({ ok: true });
    }
    // Not sealed here: this release's sealer checks the database against this release, so it refuses
    // a database without 0024 (#189). A history sealed before 0024 by the release that wrote it, then
    // migrated, is `earlier-release-0024.integration.ts`; here the records written before 0024 are
    // sealed after it, and verified.
    ({ pool, close: closePool } = createValidatedPostgresPool(url));
    expect(await seal(url, pool)).toEqual(["integrity-failed"]);
  }, 300_000);
  afterAll(async () => closePool?.());

  it("reproduces the restriction first: before 0024, exactly the identifiers this locale's class refuses can't be changed, deleted, or deactivated, and nothing is left behind", async () => {
    const operations: readonly (readonly [string, "runtime" | "owner", string])[] = [
      ["name", "runtime", "UPDATE ekklesia_core_user SET name = name || ' renamed' WHERE id = $1"],
      [
        "email",
        "runtime",
        "UPDATE ekklesia_core_user SET email = 'changed-' || email WHERE id = $1",
      ],
      [
        "verification",
        "runtime",
        "UPDATE ekklesia_core_user SET email_verified = true WHERE id = $1",
      ],
      ["deletion", "runtime", "DELETE FROM ekklesia_core_user WHERE id = $1"],
      ["deactivation", "owner", "INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)"],
    ];
    const start = await tableState(url);
    for (const [tag, id] of Object.entries(VALID_LEGACY)) {
      for (const [operation, role, sql] of operations) {
        const result = await attempt(role === "owner" ? ownerUrlFor(url) : url, sql, [id], false);
        if (releasedCaptureRefuses(id, locale)) {
          expect(result, `${tag} ${operation}`).toEqual({
            code: "P0001",
            message: "ekklesia event log: an Account identifier is not a valid account reference",
            ok: false,
          });
        } else {
          expect(result, `${tag} ${operation}`).toEqual({ ok: true });
        }
      }
    }
    // Refused or rolled back: every table exactly as it was.
    expect(await tableState(url)).toEqual(start);
    expect(refusedHere.length).toBeGreaterThan(0);

    const diagnosis = await readAccountIdentifierDiagnosis(pool);
    expect(diagnosis).toMatchObject({
      capture: { functions: ["status", "account"], refused: refusedHere.length, state: "counted" },
      outsideContract: 2,
    });
    const identifiers = accountIdentifierChecks(diagnosis)[1];
    expect(identifiers?.status).toBe("failure");
    const counted =
      refusedHere.length === 1
        ? "1 Account has a valid identifier"
        : `${refusedHere.length} Accounts have valid identifiers`;
    expect(identifiers?.details.join("\n")).toMatch(
      new RegExp(
        `^${counted} that this database's capture checks refuse.*Migration 0024 replaces them\\.$`,
        "mu",
      ),
    );
  });

  it("has Doctor say this database is behind this release before 0024, still failing and naming every object (#285, GitHub #44)", async () => {
    // What Doctor reads between pulling the new image and applying its migrations.
    const release = releaseMigrationState(
      await planModuleMigrations({
        aggregate: await coreAggregate(),
        database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      }),
    );
    expect(release.pendingCoreMigrations).toBeGreaterThan(0);
    const behindLine = new RegExp(
      `^This database is behind this release: ${release.pendingCoreMigrations} Core migrations? (is|are) not applied yet \\(postgresql\\.plan\\)\\.`,
      "u",
    );
    const replaced = [
      "Function ekklesia_core_account_identifier_creation_rule() is missing.",
      "Trigger ekklesia_core_user_identifier_creation_rule is missing.",
    ];

    const events = eventLogChecks(await readEventLogDiagnosis(pool), release)[0];
    expect(events).toMatchObject({
      status: "failure",
      summary: "Event log protections differ from this release: migrations pending",
    });
    expect(events?.details).toEqual(expect.arrayContaining(replaced));
    expect(events?.details.some((line) => behindLine.test(line))).toBe(true);

    const audit = securityAuditChecks(await readSecurityAuditDiagnosis(pool), release);
    const capture = audit.find((check) => check.id === "audit.capture");
    expect(capture).toMatchObject({
      status: "failure",
      summary: "Audit protections differ from this release: migrations pending",
    });
    expect(capture?.details).toEqual(expect.arrayContaining(replaced));
    expect(capture?.details.some((line) => behindLine.test(line))).toBe(true);

    // The same database read without the plan is the tampering report it always was.
    expect(eventLogChecks(await readEventLogDiagnosis(pool))[0]?.summary).toBe(
      "Event log protections changed",
    );
  });

  it("applies 0024 changing no Account, credential, session, authorization, event, delivery, or audit record, nor the chain; only the digests and the run's own record", async () => {
    before = await tableState(url);
    for (const table of POPULATED) {
      expect(before[table]?.rows, table).toBeGreaterThan(0);
    }
    definitionsBefore = await definitions(url);
    const auditBefore = await query<{ position: string }>(
      ownerUrlFor(url),
      "SELECT coalesce(max(position), 0)::text AS position FROM ekklesia_core_security_audit",
    );
    const auditPrefix = () =>
      query<{ digest: string; rows: number }>(
        ownerUrlFor(url),
        `SELECT md5(string_agg(row_to_json(a)::text, E'\\n' ORDER BY a.position)) AS digest, count(*)::int AS rows
           FROM ekklesia_core_security_audit AS a WHERE a.position <= $1`,
        [auditBefore[0]?.position],
      );
    const prefixBefore = await auditPrefix();
    // Through 0024 alone: what this test measures is that migration's own effect.
    const result = await migrate(url, "0024_account_identifier_alignment", true);
    expect(result.applied.map((m) => m.identity)).toEqual([
      "core:0024_account_identifier_alignment",
    ]);
    const after = await tableState(url);
    const changed = Object.keys(after).filter(
      (table) => JSON.stringify(after[table]) !== JSON.stringify(before[table]),
    );
    // The digest table (one insert, two updates); the migration history (0024's row); and the audit,
    // by the run's own `migrations.apply` record. Nothing else.
    expect(changed.sort()).toEqual([
      "ekklesia_core_migrations",
      "ekklesia_core_security_audit",
      "ekklesia_core_security_audit_function",
    ]);
    expect(after.ekklesia_core_migrations?.rows).toBe(
      (before.ekklesia_core_migrations?.rows ?? 0) + 1,
    );
    const added = await query<{ action: string }>(
      ownerUrlFor(url),
      "SELECT action FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position",
      [auditBefore[0]?.position],
    );
    expect(added.map((row) => row.action)).toEqual(["migrations.apply"]);
    // Every record written before the run is exactly as it was; the chain's links are a table above.
    expect(await auditPrefix()).toEqual(prefixBefore);
    expect(prefixBefore[0]?.rows).toBeGreaterThan(0);
    const digests = await query<{ name: string; definition_sha256: string }>(
      ownerUrlFor(url),
      `SELECT name, definition_sha256 FROM ekklesia_core_security_audit_function
        WHERE name IN ('ekklesia_core_event_capture_user()', 'ekklesia_core_event_capture_account_status()',
                       'ekklesia_core_account_identifier_creation_rule()') ORDER BY name`,
    );
    const expected = (signature: string) =>
      EXPECTED_EVENT_LOG_FUNCTIONS.find((f) => f.signature === signature)?.sha256;
    expect(digests).toEqual(
      digests.map((row) => ({ definition_sha256: expected(row.name), name: row.name })),
    );
    expect(digests).toHaveLength(3);
    // The digest table's refusal is back: even its owner can't write a digest now.
    for (const sql of [
      "UPDATE ekklesia_core_security_audit_function SET definition_sha256 = repeat('0', 64) WHERE name = 'ekklesia_core_event_capture_user()'",
      "INSERT INTO ekklesia_core_security_audit_function (name, definition_sha256) VALUES ('x()', repeat('0', 64))",
      "DELETE FROM ekklesia_core_security_audit_function WHERE name = 'ekklesia_core_account_identifier_creation_rule()'",
    ]) {
      const refused = await attempt(ownerUrlFor(url), sql, [], true);
      expect(refused.ok, sql).toBe(false);
    }
    expect(
      await query<{ mode: string }>(
        ownerUrlFor(url),
        `SELECT tgenabled AS mode FROM pg_trigger
          WHERE tgname = 'ekklesia_core_security_audit_function_refuse_change'`,
      ),
    ).toEqual([{ mode: "A" }]);
  });

  it("replaced each capture function with only its condition changed, and kept its definer state, search path, owner, grants, and triggers", async () => {
    const after = await definitions(url);
    const byName = (rows: Record<string, unknown>[], name: string) =>
      rows.find((row) => row.proname === name) as Record<string, unknown>;
    for (const name of [
      "ekklesia_core_event_capture_user",
      "ekklesia_core_event_capture_account_status",
    ]) {
      const old = byName(definitionsBefore.functions, name);
      const now = byName(after.functions, name);
      expect((old.prosrc as string).split(OLD_CONDITION)).toHaveLength(2);
      expect(now.prosrc).toBe((old.prosrc as string).replace(OLD_CONDITION, NEW_CONDITION));
      for (const property of [
        "prosecdef",
        "proconfig",
        "provolatile",
        "proisstrict",
        "owner",
        "acl",
      ]) {
        expect(now[property], `${name} ${property}`).toEqual(old[property]);
      }
      expect(now.digest).toBe(
        EXPECTED_EVENT_LOG_FUNCTIONS.find((f) => f.signature === `${name}()`)?.sha256,
      );
    }
    // Every trigger as it was, and one more: the creation rule, ENABLE ALWAYS.
    const added = after.triggers.filter(
      (t) => !definitionsBefore.triggers.some((o) => JSON.stringify(o) === JSON.stringify(t)),
    );
    expect(added).toEqual([
      {
        def: "CREATE TRIGGER ekklesia_core_user_identifier_creation_rule BEFORE INSERT ON public.ekklesia_core_user FOR EACH ROW EXECUTE FUNCTION ekklesia_core_account_identifier_creation_rule()",
        relname: "ekklesia_core_user",
        tgenabled: "A",
        tgname: "ekklesia_core_user_identifier_creation_rule",
        tgtype: 7,
      },
    ]);
    expect(after.triggers).toHaveLength(definitionsBefore.triggers.length + 1);
    const rule = byName(after.functions, "ekklesia_core_account_identifier_creation_rule");
    expect(rule).toMatchObject({
      acl: expect.not.stringMatching(/(^|[{,])=|runtime|sealer/u),
      prosecdef: false,
    });
  });

  it("then takes the rest of this release's migrations, as an upgrade does, since the checks below describe this release", async () => {
    // What 0024 itself changed is measured above. The integrity check expects this release's
    // definitions, and a later migration changes one of them: 0027's reset-request capture (ADR 0121).
    const result = await migrate(url, undefined, true);
    expect(result.applied.length).toBeGreaterThan(0);
    expect(result.applied.every((m) => m.moduleId === "core")).toBe(true);
    expect(result.applied.at(-1)?.identity).toBe(`core:${NEWEST_CORE_MIGRATION_TAG}`);
  });

  it("keeps every check passing: integrity, the event log, the database roles' privileges and owner rights, and the audit's verification", async () => {
    const integrity = await checkSecurityAuditIntegrity(pool);
    expect(integrity.problems).toEqual([]);
    expect(integrity.ok).toBe(true);
    const events = eventLogChecks(await readEventLogDiagnosis(pool));
    expect(events.filter((check) => check.status === "failure")).toEqual([]);
    expect(await roleChecks(url)).toEqual(
      expect.arrayContaining([
        ["database.privileges", "pass"],
        ["database.owner-rights", "pass"],
      ]),
    );
    const passes = await seal(url, pool);
    expect(passes.at(-1), passes.join(", ")).toBe("idle 0");
    expect(
      passes.some((pass) => /^sealed [1-9]/u.test(pass)),
      passes.join(", "),
    ).toBe(true);
    const [links] = await query<{ n: number }>(
      ownerUrlFor(url),
      "SELECT count(*)::int AS n FROM ekklesia_core_security_audit_link",
    );
    expect(links?.n).toBeGreaterThan(0);
    const verification = await verifySecurityAudit(pool);
    expect(securityAuditVerificationFailed(verification)).toBe(false);
    expect(verification.findings).toEqual([]);
  });

  it("makes every valid legacy Account changeable, deactivatable, reactivatable, and deletable again, each with its exact event, and never renameable", async () => {
    const owner = ownerUrlFor(url);
    // The Account deactivated before 0024, reactivated by the host command.
    {
      const client = await connect(owner);
      try {
        expect(
          await reactivateAccount(client, {
            accountId: INACTIVE_LEGACY,
            actor: { kind: "operator" },
          }),
        ).toEqual({ changed: true, sessionsEnded: 0 });
      } finally {
        await client.end();
      }
      expect(await latestEvent(url, INACTIVE_LEGACY)).toMatchObject({
        payload: { accountId: INACTIVE_LEGACY },
        schema: 1,
        type: "core.account.reactivated",
      });
    }
    for (const [tag, id] of Object.entries(VALID_LEGACY)) {
      // Unchanged and exactly addressable.
      const found = await query<{ id: string }>(
        url,
        "SELECT id FROM ekklesia_core_user WHERE id = $1",
        [id],
      );
      expect(found, tag).toEqual([{ id }]);
      const expectEvent = async (type: string, payload: Record<string, unknown>) => {
        const event = await latestEvent(url, id);
        expect(event?.type, `${tag} ${type}`).toBe(type);
        expect(event?.payload, `${tag} ${type}`).toEqual({ accountId: id, ...payload });
        // The event schemas' version stays 1 (ADR 0100 design §10).
        expect(event?.schema, `${tag} ${type}`).toBe(1);
      };
      expect(
        await attempt(
          url,
          "UPDATE ekklesia_core_user SET name = 'Renamed' WHERE id = $1",
          [id],
          true,
        ),
        tag,
      ).toEqual({ ok: true });
      await expectEvent("core.account.identity-changed", { changed: ["display-name"] });
      expect(
        await attempt(
          url,
          "UPDATE ekklesia_core_user SET email = 'new-' || email WHERE id = $1",
          [id],
          true,
        ),
        tag,
      ).toEqual({ ok: true });
      await expectEvent("core.account.identity-changed", { changed: ["sign-in-email"] });
      expect(
        await attempt(
          url,
          "UPDATE ekklesia_core_user SET email_verified = true WHERE id = $1",
          [id],
          true,
        ),
        tag,
      ).toEqual({ ok: true });
      await expectEvent("core.account.identity-changed", { changed: ["email-verification"] });
      // Its identifier never changes.
      expect(
        await attempt(
          url,
          "UPDATE ekklesia_core_user SET id = id || 'x' WHERE id = $1",
          [id],
          false,
        ),
        tag,
      ).toEqual({
        code: "P0001",
        message: "ekklesia event log: an Account's identifier never changes",
        ok: false,
      });
      // Deactivated and reactivated through the host command, whatever the identifier: since #267
      // the audit writer records every Account the contract accepts, exactly.
      {
        const client = await connect(owner);
        try {
          expect(
            await deactivateAccount(client, { accountId: id, actor: { kind: "operator" } }),
            tag,
          ).toEqual({
            changed: true,
            sessionsEnded: 0,
          });
        } finally {
          await client.end();
        }
      }
      await expectEvent("core.account.deactivated", {});
      {
        const client = await connect(owner);
        try {
          expect(
            await reactivateAccount(client, { accountId: id, actor: { kind: "operator" } }),
            tag,
          ).toEqual({
            changed: true,
            sessionsEnded: 0,
          });
        } finally {
          await client.end();
        }
      }
      await expectEvent("core.account.reactivated", {});
      expect(
        await attempt(url, "DELETE FROM ekklesia_core_user WHERE id = $1", [id], true),
        tag,
      ).toEqual({ ok: true });
      await expectEvent("core.account.deleted", {});
    }
  });

  it("still refuses every change of an identifier outside the contract, which stays a fault Doctor reports, and repairs nothing", async () => {
    const owner = ownerUrlFor(url);
    const start = await tableState(url);
    for (const [tag, id] of Object.entries(INVALID)) {
      for (const [sql, connection] of [
        ["UPDATE ekklesia_core_user SET name = 'x' WHERE id = $1", url],
        ["DELETE FROM ekklesia_core_user WHERE id = $1", url],
        ["INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)", owner],
      ] as const) {
        expect(await attempt(connection, sql, [id], true), `${tag} ${sql}`).toEqual({
          code: "P0001",
          message: "ekklesia event log: an Account identifier is not a valid account reference",
          ok: false,
        });
      }
      expect(
        await query(url, "SELECT 1 FROM ekklesia_core_user WHERE id = $1", [id]),
        tag,
      ).toHaveLength(1);
    }
    expect(await tableState(url)).toEqual(start);
    const diagnosis = await readAccountIdentifierDiagnosis(pool);
    // The capture finding has retired; the fault stays.
    expect(diagnosis).toMatchObject({ capture: { state: "not-applicable" }, outsideContract: 2 });
    const [encoding, identifiers] = accountIdentifierChecks(diagnosis);
    expect(encoding?.status).toBe("pass");
    expect(identifiers?.status).toBe("failure");
    expect(identifiers?.details.join("\n")).not.toMatch(/capture checks refuse/u);
  });

  it("applies the creation rule to new identifiers only, the same on this locale as the application's predicate, on every boundary and on generated cases", async () => {
    const boundaries: readonly (readonly [string, string | null])[] = [
      ["one letter", "a"],
      ["one digit", "7"],
      ["128", `a${"b".repeat(127)}`],
      ["129", `a${"b".repeat(128)}`],
      ["leading digit", "9abc"],
      ["leading _", "_abc"],
      ["leading -", "-abc"],
      ["letters and digits", "Ab12Cd34"],
      ["interior _ and -", "a_b-c"],
      ["trailing _ and -", "ab_-"],
      ["whitespace", "a b"],
      ["trailing newline", "abc\n"],
      ["tab", "a\tb"],
      ["punctuation", "a.b"],
      ["at", "a@b"],
      ["slash", "a/b"],
      ["non-ASCII letter", `caf${cp(0xe9)}`],
      ["fullwidth letter", `${cp(0xff21)}bc`],
      ["Kelvin sign", `${cp(0x212a)}elvin`],
      ["dotless i", `${cp(0x131)}d`],
      ["astral", `a${cp(0x1f464)}`],
      ["NBSP", `a${cp(0xa0)}b`],
      ["empty", ""],
      ["NULL", null],
    ];
    // A deterministic generator over the characters that matter: every kind in the rule, around it,
    // and lookalikes, at lengths 0 to 130.
    const alphabet = [
      ..."aZ09_-",
      ...". @/:+%~",
      cp(0xa0),
      cp(0x85),
      cp(0x3000),
      cp(0xff21),
      cp(0x212a),
      cp(0x131),
      cp(0x1f464),
      "\n",
      "\t",
    ];
    let seed = 0x273e;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed;
    };
    // A third conforming, a third conforming but for one character anywhere, a third from the whole
    // alphabet; lengths around every boundary.
    const ruleFirst = [..."aZ09"];
    const ruleRest = [..."aZ09_-"];
    const pick = (from: readonly string[]) => from[next() % from.length] as string;
    const generatedCases = Array.from({ length: 600 }, (_, n) => {
      const length = n < 20 ? n : ([0, 1, 2, 3, 64, 127, 128, 129, 130][next() % 9] as number);
      const conforming = Array.from({ length }, (_, i) => pick(i === 0 ? ruleFirst : ruleRest));
      if (n % 3 === 0) return conforming.join("");
      if (n % 3 === 1 && length > 0) {
        conforming[next() % length] = pick(alphabet);
        return conforming.join("");
      }
      return Array.from({ length }, () => pick(alphabet)).join("");
    });
    const client = await connect(url);
    try {
      await client.query("BEGIN");
      const run = async (label: string, id: string | null) => {
        await client.query("SAVEPOINT c");
        try {
          await client.query(
            "INSERT INTO ekklesia_core_user (id, name, email) VALUES ($1, 'n', $2)",
            [id, `c${randomBytes(6).toString("hex")}@example.org`],
          );
          // Undone at once, so no case depends on another (a generated identifier can repeat).
          await client.query("ROLLBACK TO SAVEPOINT c");
          return { accepted: true, label };
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT c");
          const failure = error as { message: string };
          expect(failure.message, label).toBe(
            "ekklesia accounts: a new Account identifier must be a letter or digit, then up to 127 letters, digits, underscores, or hyphens",
          );
          return { accepted: false, label };
        }
      };
      for (const [label, id] of boundaries) {
        expect(await run(label, id), label).toEqual({
          accepted: id !== null && meetsAccountIdCreationRule(id),
          label,
        });
      }
      let accepted = 0;
      for (const [index, id] of generatedCases.entries()) {
        const outcome = await run(`generated ${index}`, id);
        expect(outcome.accepted, `generated ${index}`).toBe(meetsAccountIdCreationRule(id));
        if (outcome.accepted) accepted += 1;
      }
      // Both outcomes are exercised.
      expect(accepted).toBeGreaterThan(20);
      expect(accepted).toBeLessThan(generatedCases.length - 20);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      await client.end();
    }
    // Better Auth's own identifiers meet it.
    expect(meetsAccountIdCreationRule(generated)).toBe(true);
  });

  it("can't be avoided through the runtime role, which modules share, nor by a direct-SQL import as the owner; disabling it as the owner is detected", async () => {
    const owner = ownerUrlFor(url);
    const refusal = {
      code: "P0001",
      message:
        "ekklesia accounts: a new Account identifier must be a letter or digit, then up to 127 letters, digits, underscores, or hyphens",
      ok: false,
    };
    for (const [sql, code] of [
      [
        "ALTER TABLE ekklesia_core_user DISABLE TRIGGER ekklesia_core_user_identifier_creation_rule",
        "42501",
      ],
      ["DROP TRIGGER ekklesia_core_user_identifier_creation_rule ON ekklesia_core_user", "42501"],
      ["SET session_replication_role = replica", "42501"],
      [
        `CREATE OR REPLACE FUNCTION ekklesia_core_account_identifier_creation_rule() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$`,
        "42501",
      ],
    ] as const) {
      const result = await attempt(url, sql, [], false);
      expect(result.ok, sql).toBe(false);
      expect((result as { code?: string }).code, sql).toBe(code);
    }
    // Even in a session that asks for replica mode where it may: ENABLE ALWAYS fires anyway.
    const superuser = await connect(adminUrlFor(url));
    try {
      await superuser.query("BEGIN");
      await superuser.query("SET LOCAL session_replication_role = replica");
      const failure = await superuser
        .query(
          "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('-import', 'n', 'import@example.org')",
        )
        .catch((error: { message: string }) => error);
      expect((failure as { message?: string }).message).toBe(refusal.message);
    } finally {
      await superuser.query("ROLLBACK").catch(() => undefined);
      await superuser.end();
    }
    expect(
      await attempt(
        url,
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('a.b', 'n', 'rt@example.org')",
        [],
        false,
      ),
    ).toEqual(refusal);
    expect(
      await attempt(
        owner,
        "INSERT INTO ekklesia_core_user (id, name, email) VALUES ('a.b', 'n', 'ow@example.org')",
        [],
        false,
      ),
    ).toEqual(refusal);
    expect(
      await attempt(
        owner,
        "INSERT INTO ekklesia_core_user (id, name, email) SELECT v, 'n', v || '@example.org' FROM unnest(ARRAY['ok1', ' bad']) AS v",
        [],
        false,
      ),
    ).toEqual(refusal);
    // The owner can disable it, as it can any Core protection (a module migration runs as the owner
    // until runner safety, ADR 0084 P3): the integrity check names it, so sealing stops and Doctor's
    // events.log fails, until it is restored.
    const owned = await connect(owner);
    try {
      await owned.query(
        "ALTER TABLE ekklesia_core_user DISABLE TRIGGER ekklesia_core_user_identifier_creation_rule",
      );
      const disabled = await checkSecurityAuditIntegrity(pool);
      expect(disabled.problems).toEqual([
        { kind: "trigger-not-always", trigger: "ekklesia_core_user_identifier_creation_rule" },
      ]);
      expect(disabled.problems.every(isEventLogIntegrityProblem)).toBe(true);
    } finally {
      await owned.query(
        "ALTER TABLE ekklesia_core_user ENABLE ALWAYS TRIGGER ekklesia_core_user_identifier_creation_rule",
      );
      await owned.end();
    }
    expect((await checkSecurityAuditIntegrity(pool)).problems).toEqual([]);
  });
});

describe("migration 0024 refuses a database that isn't UTF-8 (ADR 0100 §8)", () => {
  it("refuses on a real SQL_ASCII database after 0023, changing nothing, and never converts it", async () => {
    const url = await newDatabase("sqlascii_upgrade", "sql-ascii");
    expect(
      await query<{ encoding: string }>(
        ownerUrlFor(url),
        "SELECT pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = current_database()",
      ),
    ).toEqual([{ encoding: "SQL_ASCII" }]);
    await migrate(url, "0023_relationship_grants");
    const before = await tableState(url);
    const definitionsBefore = await definitions(url);
    const failure = await migrate(url).catch(
      (error: { code?: string; migrationIdentity?: string; message: string }) => error,
    );
    // What the operator's command reports: sanitized, naming the migration.
    expect(failure).toMatchObject({
      code: "MIGRATION_EXECUTION_FAILED",
      message: "Migration execution failed. Migration: core:0024_account_identifier_alignment.",
      migrationIdentity: "core:0024_account_identifier_alignment",
    });
    // Nothing changed: no table, no function, no trigger, and 0024 isn't recorded.
    expect(await tableState(url)).toEqual(before);
    expect(await definitions(url)).toEqual(definitionsBefore);
    expect(definitionsBefore.functions.map((f) => f.digest)).toEqual([
      "e59a3ffb7649f2a1441aad33cf6c429fa153813ebdb40b3a8db376fa03b28a3c",
      "a9b5a91cb6969ffda0ac39646dc196d392682910803532b49fe6fc3a6189aac3",
    ]);
    expect(
      await query(
        ownerUrlFor(url),
        "SELECT 1 FROM ekklesia_core_migrations WHERE migration_tag = '0024_account_identifier_alignment'",
      ),
    ).toEqual([]);
    expect(
      await query<{ encoding: string }>(
        ownerUrlFor(url),
        "SELECT pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = current_database()",
      ),
    ).toEqual([{ encoding: "SQL_ASCII" }]);
    // The refusal's own words, which the migration command reports only as a failed migration: run as
    // its first statement, directly.
    const sql = await readFile(
      path.join(coreMigrationsDirectory, "0024_account_identifier_alignment.sql"),
      "utf8",
    );
    const guard = sql.split("--> statement-breakpoint")[0] as string;
    const direct = await attempt(ownerUrlFor(url), guard, [], false);
    expect(direct).toMatchObject({
      message:
        "ekklesia accounts: this database's encoding is SQL_ASCII, not UTF8, so migration 0024 changes nothing. Core never converts an encoding: move the data into a new database created as UTF8, with a reviewed backup and restore, then apply the migrations there.",
      ok: false,
    });
  }, 300_000);

  it("refuses a fresh SQL_ASCII installation as one run: nothing at all is applied", async () => {
    const url = await newDatabase("sqlascii_fresh", "sql-ascii");
    const failure = await migrate(url).catch((error: { code?: string }) => error);
    expect(failure).toMatchObject({
      code: "MIGRATION_EXECUTION_FAILED",
      migrationIdentity: "core:0024_account_identifier_alignment",
    });
    expect(
      await query(
        ownerUrlFor(url),
        "SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'ekklesia_core_%' AND relname <> 'ekklesia_core_migrations'",
      ),
    ).toEqual([]);
  }, 300_000);
});

describe("Doctor reads migration 0024's transition exactly (ADR 0100 §8, design §7)", () => {
  let url: string;
  let pool: Pool;
  let closePool: () => Promise<void>;
  const releasedBody = async (file: string, name: string) => {
    const sql = await readFile(path.join(coreMigrationsDirectory, file), "utf8");
    const start = sql.indexOf(`CREATE FUNCTION "${name}"()`);
    return sql
      .slice(start, sql.indexOf("\n$$;\n", start) + 4)
      .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION");
  };
  const state = async () => {
    const diagnosis = await readAccountIdentifierDiagnosis(pool);
    const integrity = await checkSecurityAuditIntegrity(pool);
    return {
      capture: (diagnosis as { capture: unknown }).capture,
      events: eventLogChecks(await readEventLogDiagnosis(pool))
        .filter((check) => check.id === "events.log")
        .map((check) => check.status),
      problems: integrity.problems
        .filter(isEventLogIntegrityProblem)
        .map((p) => `${"function" in p ? p.function : "trigger" in p ? p.trigger : ""} ${p.kind}`)
        .sort(),
    };
  };

  beforeAll(async () => {
    url = await newDatabase("transition", "libc-c");
    // One valid identifier the released checks refuse on every locale (U+0020 at its end), created
    // before the capture (0013), and one they accept, through it.
    await migrate(url, "0012_security_audit_capture");
    expect(await insertAccount(ownerUrlFor(url), "trailing ", "trailing"), "trailing").toEqual({
      ok: true,
    });
    await migrate(url, "0023_relationship_grants");
    expect(await insertAccount(url, "a.b", "plain"), "plain").toEqual({ ok: true });
    ({ pool, close: closePool } = createValidatedPostgresPool(url));
  }, 300_000);
  afterAll(async () => closePool?.());

  it("both released (before 0024), both corrected, one of each, an unexpected function, and a missing one", async () => {
    // Both released: the current release expects the corrected ones, so integrity names both.
    expect(await state()).toEqual({
      capture: { functions: ["status", "account"], refused: 1, state: "counted" },
      events: ["failure"],
      problems: [
        "ekklesia_core_account_identifier_creation_rule() function-missing",
        "ekklesia_core_event_capture_account_status() digest-changed",
        "ekklesia_core_event_capture_account_status() function-changed",
        "ekklesia_core_event_capture_user() digest-changed",
        "ekklesia_core_event_capture_user() function-changed",
        "ekklesia_core_user_identifier_creation_rule trigger-missing",
      ].sort(),
    });
    // Both corrected: the finding retires and every protection is as released.
    await migrate(url);
    expect(await state()).toEqual({
      capture: { state: "not-applicable" },
      events: ["pass"],
      problems: [],
    });
    const owner = await connect(ownerUrlFor(url));
    try {
      // One of each: only the remaining released one's operations, and integrity names it.
      await owner.query(
        await releasedBody("0019_account_status.sql", "ekklesia_core_event_capture_account_status"),
      );
      expect(await state()).toEqual({
        capture: { functions: ["status"], refused: 1, state: "counted" },
        events: ["failure"],
        problems: ["ekklesia_core_event_capture_account_status() function-changed"],
      });
      // An unexpected function: unknown, never zero.
      await owner.query(
        (
          await releasedBody(
            "0019_account_status.sql",
            "ekklesia_core_event_capture_account_status",
          )
        ).replace("-- Restore check A", "-- Changed. Restore check A"),
      );
      expect(await state()).toMatchObject({
        capture: { state: "not-established" },
        events: ["failure"],
        problems: ["ekklesia_core_event_capture_account_status() function-changed"],
      });
      // A missing function: it refuses nothing, and integrity reports it and its trigger missing.
      await owner.query("DROP FUNCTION ekklesia_core_event_capture_account_status() CASCADE");
      expect(await state()).toEqual({
        capture: { state: "not-applicable" },
        events: ["failure"],
        problems: [
          "ekklesia_core_account_status_event_capture trigger-missing",
          "ekklesia_core_event_capture_account_status() function-missing",
        ].sort(),
      });
    } finally {
      await owner.end();
    }
  });
});
