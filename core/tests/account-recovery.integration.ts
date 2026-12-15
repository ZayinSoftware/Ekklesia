import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { Client, type Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  AccountRecoveryError,
  endEverySession,
  invalidateEveryPassword,
} from "../src/account/index.js";
import { verifySecurityAudit } from "../src/audit/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * Compromise recovery's credential commands (ADR 0102 §15, slice S12) against real PostgreSQL:
 * ending every session and outstanding token, and invalidating every password, as the owner role the
 * operator's command connects as. The runtime role stands for the API: its sessions, tokens, and
 * credentials are what the commands end. The API's own proof (a cookie refused, a reset that still
 * works) is `apps/api/tests/recovery-credentials.integration.ts`.
 */

const execFileAsync = promisify(execFile);
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const cliPath = path.join(repositoryRoot, "core", "dist", "cli", "account-recovery.js");
const tracked = new Set<string>();
let counter = 0;

const operator = { kind: "operator" } as const;
const recovery = { actor: operator, reason: "recovery" } as const;
const known = "correct horse battery staple";

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function rows<Row extends QueryResultRow>(
  client: Client | Pool,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

async function migrate(url: string): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-account-recovery-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: modules,
        platformVersion: "0.1.0",
      },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(modules, { force: true, recursive: true });
  }
}

afterAll(async () => {
  for (const name of tracked) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

interface Installation {
  readonly url: string;
  readonly pool: Pool;
  /** The runtime role, as the API is. */
  readonly runtime: Client;
  /** The owner role, as the operator's command is. */
  readonly owner: Client;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  counter += 1;
  const name = `ekk_recovery_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const restricted = await createRestrictedDatabase(name);
  const url = restricted.runtimeUrl;
  await migrate(url);
  await assertRestrictedRuntime(url);
  const { pool, close } = createValidatedPostgresPool(url);
  const runtime = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  return {
    close: async () => {
      await runtime.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await close();
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    owner,
    pool,
    runtime,
    url,
  };
}

async function seedUser(client: Client, id: string): Promise<string> {
  await client.query(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, $2, $3, true, now(), now())`,
    [id, `Name of ${id}`, `${id}@example.test`],
  );
  return id;
}

async function seedSession(client: Client, userId: string, token: string): Promise<void> {
  await client.query(
    `INSERT INTO ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
       VALUES ($1, now() + interval '1 day', $2, now(), now(), $3)`,
    [`s_${token}`, token, userId],
  );
}

async function seedToken(client: Client, identifier: string, value: string): Promise<void> {
  await client.query(
    `INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, now() + interval '1 hour', now(), now())`,
    [`v_${randomBytes(4).toString("hex")}`, identifier, value],
  );
}

async function seedCredential(
  client: Client,
  userId: string,
  providerId: string,
  password: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO ekklesia_core_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
       VALUES ($1, $2, $3, $2, $4, now(), now())`,
    [`a_${providerId}_${userId}`, userId, providerId, password],
  );
}

async function count(client: Client, table: string): Promise<number> {
  const [row] = await rows<{ n: string }>(client, `SELECT count(*)::text AS n FROM ${table}`);
  return Number(row?.n);
}

async function passwords(client: Client): Promise<Map<string, string | null>> {
  return new Map(
    (
      await rows<{ id: string; password: string | null }>(
        client,
        "SELECT id, password FROM ekklesia_core_account ORDER BY id",
      )
    ).map((row) => [row.id, row.password]),
  );
}

interface AuditRecord {
  readonly action: string;
  readonly actor_kind: string;
  readonly subject_account_id: string | null;
  readonly target_kind: string | null;
  readonly target_id: string | null;
  readonly correlation_id: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

async function records(client: Client, after: number): Promise<AuditRecord[]> {
  return rows<AuditRecord>(
    client,
    `SELECT action, actor_kind, subject_account_id, target_kind, target_id, correlation_id, metadata
       FROM ekklesia_core_security_audit WHERE position > $1 ORDER BY position`,
    [after],
  );
}

async function head(client: Client): Promise<number> {
  const [row] = await rows<{ head: string | null }>(
    client,
    "SELECT max(position)::text AS head FROM ekklesia_core_security_audit",
  );
  return Number(row?.head ?? "0");
}

/** Waits until `pid` is blocked on a lock: the deterministic step of a race (no timing). */
async function waitUntilBlocked(observer: Client, pid: number): Promise<void> {
  for (let tries = 0; tries < 400; tries += 1) {
    const [row] = await rows<{ waiting: boolean }>(
      observer,
      "SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1",
      [pid],
    );
    if (row?.waiting === true) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the transaction never blocked");
}

async function pidOf(client: Client): Promise<number> {
  const [row] = await rows<{ pid: number }>(client, "SELECT pg_backend_pid() AS pid");
  return Number(row?.pid);
}

describe.sequential("compromise recovery's credential commands (ADR 0102 §15)", () => {
  it("ends every session and every outstanding token, with one record, and records each run", async () => {
    const audit = await installation("sessions");
    try {
      const ada = await seedUser(audit.runtime, "u_ada");
      const bo = await seedUser(audit.runtime, "u_bo");
      await seedUser(audit.runtime, "u_cy");
      await seedSession(audit.runtime, ada, "t1");
      await seedSession(audit.runtime, ada, "t2");
      await seedSession(audit.runtime, bo, "t3");
      await seedToken(audit.runtime, `reset-password:${randomBytes(8).toString("hex")}`, bo);
      await seedToken(audit.runtime, `email-verification-${randomBytes(8).toString("hex")}`, ada);
      await seedCredential(audit.runtime, ada, "credential", await hashPassword(known));
      const before = await passwords(audit.owner);
      const start = await head(audit.owner);

      expect(await endEverySession(audit.owner, { ...recovery, correlationId: "cli-1" })).toEqual({
        accounts: 2,
        sessions: 3,
        verifications: 2,
      });
      expect(await count(audit.runtime, "ekklesia_core_session")).toBe(0);
      expect(await count(audit.runtime, "ekklesia_core_verification")).toBe(0);
      // Every Account, sign-in method, and password stays.
      expect(await count(audit.runtime, "ekklesia_core_user")).toBe(3);
      expect(await passwords(audit.owner)).toEqual(before);

      // Run again, it ends nothing, and still records that it ran.
      expect(await endEverySession(audit.owner, { ...recovery, correlationId: "cli-2" })).toEqual({
        accounts: 0,
        sessions: 0,
        verifications: 0,
      });
      expect(
        (await records(audit.owner, start)).map((record) => [
          record.action,
          record.actor_kind,
          record.subject_account_id,
          record.target_kind,
          record.target_id,
          record.correlation_id,
          record.metadata,
        ]),
      ).toEqual([
        [
          "account.sessions.end-all",
          "operator",
          null,
          "installation",
          null,
          "cli-1",
          { accounts: 2, reason: "recovery", sessions: 3, verifications: 2 },
        ],
        [
          "account.sessions.end-all",
          "operator",
          null,
          "installation",
          null,
          "cli-2",
          { accounts: 0, reason: "recovery", sessions: 0, verifications: 0 },
        ],
      ]);
      expect((await verifySecurityAudit(audit.pool)).findings).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("replaces every password with one nobody knows, a different one for each, and ends every session", async () => {
    const audit = await installation("passwords");
    try {
      const ada = await seedUser(audit.runtime, "u_ada");
      const bo = await seedUser(audit.runtime, "u_bo");
      const cy = await seedUser(audit.runtime, "u_cy");
      const shared = await hashPassword(known);
      await seedCredential(audit.runtime, ada, "credential", shared);
      await seedCredential(audit.runtime, bo, "credential", shared);
      // Another sign-in method holds no password, and is left as it is.
      await seedCredential(audit.runtime, cy, "example-provider", null);
      // So is a credential row with no password sign-in, null or empty (review of #171): never given
      // one, never counted.
      const dee = await seedUser(audit.runtime, "u_dee");
      const eve = await seedUser(audit.runtime, "u_eve");
      await seedCredential(audit.runtime, dee, "credential", null);
      await seedCredential(audit.runtime, eve, "credential", "");
      await seedSession(audit.runtime, ada, "t1");
      await seedSession(audit.runtime, cy, "t2");
      // A reset link stored hashed, as Better Auth stores one now (ADR 0121): it goes too.
      await seedToken(
        audit.runtime,
        `reset-password-sha256:${randomBytes(32).toString("base64url")}`,
        ada,
      );
      const start = await head(audit.owner);

      expect(
        await invalidateEveryPassword(audit.owner, { ...recovery, correlationId: "cli-3" }),
      ).toEqual({ accounts: 2, credentials: 2, sessions: 2, verifications: 1 });
      const after = await passwords(audit.owner);
      const adaHash = after.get(`a_credential_${ada}`);
      const boHash = after.get(`a_credential_${bo}`);
      expect(adaHash).toEqual(expect.any(String));
      expect(boHash).toEqual(expect.any(String));
      expect(new Set([adaHash, boHash, shared]).size).toBe(3);
      for (const hash of [adaHash, boHash]) {
        expect(await verifyPassword({ hash: hash ?? "", password: known })).toBe(false);
      }
      expect(after.get(`a_example-provider_${cy}`)).toBeNull();
      expect(after.get(`a_credential_${dee}`)).toBeNull();
      expect(after.get(`a_credential_${eve}`)).toBe("");
      expect(await count(audit.runtime, "ekklesia_core_session")).toBe(0);
      expect(await count(audit.runtime, "ekklesia_core_verification")).toBe(0);
      expect(await count(audit.runtime, "ekklesia_core_account")).toBe(5);

      const written = await records(audit.owner, start);
      // The operator's two records, in the transaction, and then each Account's password change, as
      // the account table's capture records it at commit: never a hash.
      expect(
        written.map((record) => [
          record.action,
          record.actor_kind,
          record.subject_account_id,
          record.correlation_id,
          record.metadata,
        ]),
      ).toEqual([
        [
          "account.password.invalidate-all",
          "operator",
          null,
          "cli-3",
          { accounts: 2, credentials: 2, reason: "recovery" },
        ],
        [
          "account.sessions.end-all",
          "operator",
          null,
          "cli-3",
          { accounts: 2, reason: "recovery", sessions: 2, verifications: 1 },
        ],
        ["auth.password.changed", "database", ada, null, {}],
        ["auth.password.changed", "database", bo, null, {}],
      ]);
      expect(JSON.stringify(written)).not.toContain("scrypt");
      expect(JSON.stringify(written)).not.toContain(adaHash?.slice(0, 16) ?? "-");
      expect((await verifySecurityAudit(audit.pool)).findings).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("changes nothing and records nothing when it fails part way", async () => {
    const audit = await installation("failure");
    try {
      const ada = await seedUser(audit.runtime, "u_ada");
      const bo = await seedUser(audit.runtime, "u_bo");
      await seedCredential(audit.runtime, ada, "credential", await hashPassword(known));
      await seedCredential(audit.runtime, bo, "credential", await hashPassword(known));
      await seedSession(audit.runtime, ada, "t1");
      const before = await passwords(audit.owner);
      const start = await head(audit.owner);
      let calls = 0;
      const failing = async (value: string) => {
        calls += 1;
        if (calls === 2) {
          throw new Error(`hash failed for ${value} with SELECT secrets`);
        }
        return await hashPassword(value);
      };

      const error = await invalidateEveryPassword(audit.owner, recovery, { hash: failing }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(AccountRecoveryError);
      expect((error as AccountRecoveryError).code).toBe("ACCOUNT_RECOVERY_FAILED");
      expect(String((error as Error).stack)).not.toMatch(/SELECT|secrets|hash failed/u);
      expect(await passwords(audit.owner)).toEqual(before);
      expect(await count(audit.runtime, "ekklesia_core_session")).toBe(1);
      expect(await head(audit.owner)).toBe(start);
    } finally {
      await audit.close();
    }
  });

  it("ends a session a sign-in in flight is creating: the sign-in commits first, then is ended", async () => {
    const audit = await installation("race");
    const observer = await connect(ownerUrlFor(audit.url));
    try {
      const ada = await seedUser(audit.runtime, "u_ada");
      // The sign-in's transaction inserts its session, so the refusal trigger holds the user row
      // FOR KEY SHARE until it commits.
      await audit.runtime.query("BEGIN");
      await seedSession(audit.runtime, ada, "in-flight");
      const ending = endEverySession(audit.owner, recovery);
      await waitUntilBlocked(observer, await pidOf(audit.owner));
      await audit.runtime.query("COMMIT");
      expect(await ending).toEqual({ accounts: 1, sessions: 1, verifications: 0 });
      expect(await count(audit.runtime, "ekklesia_core_session")).toBe(0);
    } finally {
      await observer.end().catch(() => undefined);
      await audit.close();
    }
  });
});

describe.sequential("pnpm accounts:end-every-session and accounts:invalidate-passwords", () => {
  async function cli(
    args: readonly string[],
    environment: Record<string, string>,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    try {
      const result = await execFileAsync(process.execPath, [cliPath, ...args], {
        cwd: repositoryRoot,
        env: { PATH: process.env.PATH ?? "", NODE_ENV: "development", ...environment },
        timeout: 60_000,
      });
      return { code: 0, stderr: result.stderr, stdout: result.stdout };
    } catch (error) {
      const failed = error as { code?: number; stdout?: string; stderr?: string };
      return {
        code: typeof failed.code === "number" ? failed.code : 1,
        stderr: failed.stderr ?? "",
        stdout: failed.stdout ?? "",
      };
    }
  }

  it("runs as the owner role only, with --reason recovery, and prints nothing it must not", async () => {
    const audit = await installation("cli");
    try {
      const ada = await seedUser(audit.runtime, "u_ada");
      await seedCredential(audit.runtime, ada, "credential", await hashPassword(known));
      await seedSession(audit.runtime, ada, "t1");
      const ownerUrl = ownerUrlFor(audit.url);
      const env = { EKKLESIA_MIGRATION_DATABASE_URL: ownerUrl };
      const secret = new URL(ownerUrl).password;
      const start = await head(audit.owner);

      // No reason, another reason, or the reason twice: refused before any connection.
      for (const args of [
        ["--end-every-session"],
        ["--end-every-session", "--reason", "cleanup"],
        ["--end-every-session", "--reason", "recovery", "--reason", "recovery"],
        ["--end-every-session", "--invalidate-passwords", "--reason", "recovery"],
        ["--reason", "recovery"],
      ]) {
        const refused = await cli(args, env);
        expect(refused.code).toBe(1);
        expect(refused.stderr).toContain("Usage: pnpm accounts:end-every-session");
      }
      // The runtime role's credential is refused before any connection.
      const asRuntime = await cli(["--end-every-session", "--reason", "recovery"], {
        DATABASE_URL: audit.url,
      });
      expect(asRuntime.code).toBe(1);
      expect(asRuntime.stderr).toContain("never as the runtime role");
      expect(await head(audit.owner)).toBe(start);
      expect(await count(audit.runtime, "ekklesia_core_session")).toBe(1);

      const ended = await cli(["--end-every-session", "--reason", "recovery"], env);
      expect({ code: ended.code, stderr: ended.stderr }).toEqual({ code: 0, stderr: "" });
      expect(ended.stdout).toContain("Ended 1 session of 1 account");
      const invalidated = await cli(["--invalidate-passwords", "--reason", "recovery"], env);
      expect({ code: invalidated.code, stderr: invalidated.stderr }).toEqual({
        code: 0,
        stderr: "",
      });
      expect(invalidated.stdout).toContain("Replaced the passwords of 1 account");

      // An unreachable database: a fixed message, never its URL or password.
      const unreachableUrl = new URL("postgresql://127.0.0.1:1/nowhere");
      unreachableUrl.username = "someone";
      unreachableUrl.password = `pw-${randomBytes(6).toString("hex")}`;
      const unreachable = await cli(["--end-every-session", "--reason", "recovery"], {
        EKKLESIA_MIGRATION_DATABASE_URL: unreachableUrl.toString(),
      });
      expect(unreachable.code).toBe(1);
      expect(unreachable.stderr).toContain("Nothing was changed");

      for (const output of [ended, invalidated, asRuntime, unreachable]) {
        const printed = `${output.stdout}\n${output.stderr}`;
        expect(printed).not.toContain(secret);
        expect(printed).not.toContain(unreachableUrl.password);
        expect(printed).not.toMatch(/postgres(ql)?:\/\/|scrypt|select|delete|update/iu);
      }
      const actions = (await records(audit.owner, start)).map((record) => [
        record.action,
        record.actor_kind,
        String(record.correlation_id).startsWith("cli-"),
      ]);
      expect(actions).toEqual([
        ["account.sessions.end-all", "operator", true],
        ["account.password.invalidate-all", "operator", true],
        ["account.sessions.end-all", "operator", true],
        ["auth.password.changed", "database", false],
      ]);
    } finally {
      await audit.close();
    }
  });
});
