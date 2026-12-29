import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { verifySecurityAudit } from "../src/audit/index.js";
import { createValidatedPostgresPool } from "../src/database/index.js";
import type { IdentityDrizzleDatabase } from "../src/identity/database.js";
import {
  findOwnerForPasswordReset,
  type OwnerPasswordResetInput,
  resetOwnerPassword,
} from "../src/identity/owner-password-reset.js";
import { isOwnerSignIn, isPasswordOf } from "../src/identity/owner-sign-in-check.js";
import type { PasswordInstallationContext } from "../src/identity/password-policy.js";
import { identityAdapterSchema } from "../src/identity/schema.js";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "../src/migrations/index.js";
import {
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * The host operator's reset of a platform owner's password (ADR 0117) against real PostgreSQL, as
 * the runtime role the command connects as. Every row of the ADR's traceability table that the
 * library holds is proved here: the owner rule before and inside the transaction, Better Auth's own
 * reset through the seam, every session and reset token of the owner ended and nobody else's, exactly
 * the operator's three records, nothing else changed, no session made, and no service but the
 * database. The command itself, at a terminal, with the API signing in afterwards, is
 * `apps/api/tests/owner-password-reset.integration.ts`.
 */

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const tracked = new Set<string>();
let counter = 0;

const oldPassword = "correct horse battery staple";
const newPassword = "tangerine bicycle lantern harbor";
const NONE: PasswordInstallationContext = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
};

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function rows<Row extends QueryResultRow>(
  client: Client,
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  return (await client.query<Row>(text, values)).rows;
}

async function migrate(url: string): Promise<void> {
  const modules = await mkdtemp(path.join(tmpdir(), "ekklesia-owner-reset-"));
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
  readonly name: string;
  /** The identity database on a pool of **one** connection: a statement that escaped the reset's
   * transaction would wait for that connection forever, and fail the test rather than pass. */
  readonly db: IdentityDrizzleDatabase;
  /** The runtime role, as the API is. */
  readonly runtime: Client;
  /** The owner role, as `accounts:deactivate` is. */
  readonly owner: Client;
  close(): Promise<void>;
}

async function installation(label: string): Promise<Installation> {
  counter += 1;
  const name = `ekk_owner_reset_${process.pid}_${counter}_${label}_${randomBytes(3).toString("hex")}`;
  tracked.add(name);
  const restricted = await createRestrictedDatabase(name);
  const url = restricted.runtimeUrl;
  await migrate(url);
  await assertRestrictedRuntime(url);
  const pool = new Pool({ connectionString: url, max: 1 });
  pool.on("error", () => undefined);
  const runtime = await connect(url);
  const owner = await connect(ownerUrlFor(url));
  return {
    close: async () => {
      await runtime.end().catch(() => undefined);
      await owner.end().catch(() => undefined);
      await pool.end().catch(() => undefined);
      await dropRestrictedDatabase(name);
      tracked.delete(name);
    },
    db: drizzle(pool, { schema: identityAdapterSchema }) as unknown as IdentityDrizzleDatabase,
    name,
    owner,
    runtime,
    url,
  };
}

async function seedUser(client: Client, id: string, verified = true): Promise<string> {
  await client.query(
    `INSERT INTO ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
       VALUES ($1, $2, $3, $4, now(), now())`,
    [id, `Name of ${id}`, `${id}@example.test`, verified],
  );
  return id;
}

async function seedCredential(
  client: Client,
  userId: string,
  providerId = "credential",
  password: string | null = null,
): Promise<void> {
  await client.query(
    `INSERT INTO ekklesia_core_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
       VALUES ($1, $2, $3, $2, $4, now(), now())`,
    [
      `a_${providerId}_${userId}`,
      userId,
      providerId,
      providerId === "credential" ? (password ?? (await hashPassword(oldPassword))) : password,
    ],
  );
}

async function seedOwner(client: Client, userId: string): Promise<void> {
  await client.query(
    "INSERT INTO ekklesia_core_platform_owner (user_id, granted_by_actor_type) VALUES ($1, 'system')",
    [userId],
  );
}

async function seedSession(client: Client, userId: string, token: string): Promise<void> {
  await client.query(
    `INSERT INTO ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
       VALUES ($1, now() + interval '1 day', $2, now(), now(), $3)`,
    [`s_${token}`, token, userId],
  );
}

async function seedToken(
  client: Client,
  identifier: string,
  value: string,
  expires = "now() + interval '1 hour'",
): Promise<void> {
  await client.query(
    `INSERT INTO ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, ${expires}, now(), now())`,
    [`v_${randomBytes(4).toString("hex")}`, identifier, value],
  );
}

/** An owner with a password, two sessions, three reset tokens and another sign-in method; a second
 * Account, not an owner, with a session and three reset tokens of its own. Of each Account's three,
 * one is stored hashed as Better Auth stores one now (ADR 0121), one as it was stored before that,
 * and one, stored that way, has expired. */
async function seedInstallation(client: Client): Promise<void> {
  await seedUser(client, "u_ada");
  await seedCredential(client, "u_ada");
  await seedCredential(client, "u_ada", "example-provider");
  await seedOwner(client, "u_ada");
  await seedSession(client, "u_ada", "ada1");
  await seedSession(client, "u_ada", "ada2");
  await seedToken(
    client,
    `reset-password-sha256:${randomBytes(32).toString("base64url")}`,
    "u_ada",
  );
  await seedToken(client, `reset-password:${randomBytes(8).toString("hex")}`, "u_ada");
  await seedToken(
    client,
    `reset-password:${randomBytes(8).toString("hex")}`,
    "u_ada",
    "now() - interval '1 hour'",
  );
  await seedToken(client, `email-verification-${randomBytes(8).toString("hex")}`, "u_ada");
  await seedUser(client, "u_bo");
  await seedCredential(client, "u_bo");
  await seedSession(client, "u_bo", "bo1");
  await seedToken(client, `reset-password-sha256:${randomBytes(32).toString("base64url")}`, "u_bo");
  await seedToken(client, `reset-password:${randomBytes(8).toString("hex")}`, "u_bo");
  await seedToken(
    client,
    `reset-password:${randomBytes(8).toString("hex")}`,
    "u_bo",
    "now() - interval '1 hour'",
  );
}

/**
 * Every row the reset may not touch, and the two it may: the owner's password and its time. An
 * expired verification row is left out: Better Auth's own reset lookup deletes every expired one, as
 * it does on every reset (they are no longer valid), which the first test shows.
 */
async function snapshot(client: Client): Promise<Record<string, unknown>> {
  const all = async (table: string, order: string) =>
    rows(client, `SELECT * FROM ${table} ORDER BY ${order}`);
  return {
    accounts: (await all("ekklesia_core_account", "id")).map((row) =>
      row.id === "a_credential_u_ada" ? { ...row, password: "-", updated_at: "-" } : row,
    ),
    owners: await all("ekklesia_core_platform_owner", "user_id"),
    sessions: (await all("ekklesia_core_session", "id")).filter((row) => row.user_id !== "u_ada"),
    status: await all("ekklesia_core_account_status", "user_id"),
    users: await all("ekklesia_core_user", "id"),
    verifications: (await all("ekklesia_core_verification", "id")).filter(
      (row) =>
        (row.expires_at as Date) > new Date() &&
        !(row.value === "u_ada" && /^reset-password(?:-sha256)?:/u.test(String(row.identifier))),
    ),
  };
}

async function storedPassword(client: Client, userId: string): Promise<string> {
  const [row] = await rows<{ password: string }>(
    client,
    "SELECT password FROM ekklesia_core_account WHERE user_id = $1 AND provider_id = 'credential'",
    [userId],
  );
  return row?.password ?? "";
}

async function countOf(client: Client, text: string, values: unknown[] = []): Promise<number> {
  const [row] = await rows<{ n: string }>(
    client,
    `SELECT count(*)::text AS n FROM ${text}`,
    values,
  );
  return Number(row?.n);
}

interface AuditRecord {
  readonly action: string;
  readonly actor_kind: string;
  readonly authority: string | null;
  readonly operator_label: string | null;
  readonly operator_system_user: string | null;
  readonly subject_account_id: string | null;
  readonly target_kind: string | null;
  readonly target_id: string | null;
  readonly correlation_id: string | null;
  readonly metadata: Readonly<Record<string, unknown>>;
}

async function records(client: Client, after: number): Promise<AuditRecord[]> {
  return rows<AuditRecord>(
    client,
    `SELECT action, actor_kind, authority, operator_label, operator_system_user, subject_account_id,
            target_kind, target_id, correlation_id, metadata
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

function input(overrides: Partial<OwnerPasswordResetInput> = {}): OwnerPasswordResetInput {
  return {
    correlationId: "cli-reset-1",
    email: "u_ada@example.test",
    installation: NONE,
    operator: { label: "Pat at the server", systemUser: "pat" },
    password: newPassword,
    reason: "lost-access",
    ...overrides,
  };
}

/** Bounds a step that would hang if a statement escaped the transaction (the pool holds one). */
function within<T>(promise: Promise<T>, milliseconds = 20_000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("the reset did not finish")), milliseconds),
    ),
  ]);
}

async function outcome(promise: Promise<unknown>): Promise<unknown> {
  return within(promise).catch((error: unknown) => error);
}

describe.sequential("the operator's reset of a platform owner's password (ADR 0117)", () => {
  it("resets through Better Auth's own reset, ends the owner's sessions and reset tokens, records the operator, and changes nothing else", async () => {
    const audit = await installation("reset");
    try {
      await seedInstallation(audit.runtime);
      const before = await snapshot(audit.owner);
      const start = await head(audit.owner);

      // The address is matched as Better Auth matches a reset request's: case aside.
      const result = await within(
        resetOwnerPassword(audit.db, input({ email: "U_Ada@Example.test" })),
      );
      expect(result).toEqual({
        accountId: "u_ada",
        email: "u_ada@example.test",
        emailVerified: true,
        // The two outstanding, stored either way (ADR 0121 §4): the expired one went with Better
        // Auth's own cleanup, below.
        resetTokensDeleted: 2,
        sessionsEnded: 2,
      });

      // §4: Better Auth's hash of the new password; the old one no longer verifies.
      const stored = await storedPassword(audit.owner, "u_ada");
      expect(await verifyPassword({ hash: stored, password: newPassword })).toBe(true);
      expect(await verifyPassword({ hash: stored, password: oldPassword })).toBe(false);
      // §6 and §9: no session of the owner's is left, and none was made.
      expect(await countOf(audit.owner, "ekklesia_core_session WHERE user_id = 'u_ada'")).toBe(0);
      expect(
        await countOf(
          audit.owner,
          "ekklesia_core_verification WHERE value = 'u_ada' AND (identifier LIKE 'reset-password:%' OR identifier LIKE 'reset-password-sha256:%')",
        ),
      ).toBe(0);
      // Better Auth's reset lookup removes every expired verification row, any Account's, as each
      // reset over HTTP does: an expired token was already unusable.
      expect(
        await countOf(audit.owner, "ekklesia_core_verification WHERE expires_at <= now()"),
      ).toBe(0);
      // §8: nothing else changed: the Account, its other sign-in method, ownership, status, other
      // Accounts' sessions and tokens, and the owner's email-verification token.
      expect(await snapshot(audit.owner)).toEqual(before);

      // §7: exactly the operator's three records, in one correlation; no trigger record, so nothing
      // names the owner, an anonymous requester, or the database as the actor.
      const operator = {
        actor_kind: "operator",
        authority: "operator",
        correlation_id: "cli-reset-1",
        operator_label: "Pat at the server",
        operator_system_user: "pat",
        subject_account_id: "u_ada",
        target_id: "u_ada",
        target_kind: "account",
      };
      expect(await records(audit.owner, start)).toEqual([
        { ...operator, action: "auth.password.reset.request", metadata: {} },
        { ...operator, action: "auth.password.changed", metadata: {} },
        {
          ...operator,
          action: "account.password.operator-reset",
          metadata: { reason: "lost-access", resetTokens: 2, sessions: 2 },
        },
      ]);
      const { pool, close } = createValidatedPostgresPool(audit.url);
      try {
        expect((await verifySecurityAudit(pool)).findings).toEqual([]);
      } finally {
        await close();
      }
    } finally {
      await audit.close();
    }
  });

  it("resets only a platform owner, refusing before a password is asked for and again inside the transaction, with nothing changed", async () => {
    const audit = await installation("owner-only");
    try {
      await seedInstallation(audit.runtime);
      // A revoked owner, a deactivated owner, and owners with no password sign-in.
      await seedUser(audit.runtime, "u_cy");
      await seedCredential(audit.runtime, "u_cy");
      await seedOwner(audit.runtime, "u_cy");
      await audit.owner.query(
        "UPDATE ekklesia_core_platform_owner SET revoked_at = now(), revoked_by_actor_type = 'system' WHERE user_id = 'u_cy'",
      );
      await seedUser(audit.runtime, "u_di");
      await seedCredential(audit.runtime, "u_di");
      await seedOwner(audit.runtime, "u_di");
      await audit.owner.query("INSERT INTO ekklesia_core_account_status (user_id) VALUES ('u_di')");
      await seedUser(audit.runtime, "u_ed");
      await seedCredential(audit.runtime, "u_ed", "example-provider");
      await seedOwner(audit.runtime, "u_ed");
      // Credential records that hold no usable password: Better Auth signs in with neither, and its
      // reset would give each one, adding a sign-in method.
      for (const [id, password] of [
        ["u_fy", null],
        ["u_gu", ""],
      ] as const) {
        await seedUser(audit.runtime, id);
        await seedCredential(audit.runtime, id);
        await audit.owner.query(
          "UPDATE ekklesia_core_account SET password = $2 WHERE user_id = $1",
          [id, password],
        );
        await seedOwner(audit.runtime, id);
      }
      const before = await snapshot(audit.owner);
      const passwords = await rows(audit.owner, "SELECT id, password FROM ekklesia_core_account");
      const start = await head(audit.owner);

      for (const [email, code] of [
        ["nobody@example.test", "OWNER_PASSWORD_RESET_ACCOUNT_NOT_FOUND"],
        ["u_bo@example.test", "OWNER_PASSWORD_RESET_NOT_OWNER"],
        ["u_cy@example.test", "OWNER_PASSWORD_RESET_NOT_OWNER"],
        ["u_di@example.test", "OWNER_PASSWORD_RESET_DEACTIVATED"],
        ["u_ed@example.test", "OWNER_PASSWORD_RESET_NO_PASSWORD_SIGN_IN"],
        ["u_fy@example.test", "OWNER_PASSWORD_RESET_NO_PASSWORD_SIGN_IN"],
        ["u_gu@example.test", "OWNER_PASSWORD_RESET_NO_PASSWORD_SIGN_IN"],
      ] as const) {
        expect(await outcome(findOwnerForPasswordReset(audit.db, email)), email).toMatchObject({
          code,
        });
        expect(await outcome(resetOwnerPassword(audit.db, input({ email }))), email).toMatchObject({
          code,
        });
      }
      expect(await findOwnerForPasswordReset(audit.db, "u_ada@example.test")).toEqual({
        accountId: "u_ada",
        email: "u_ada@example.test",
        emailVerified: true,
        name: "Name of u_ada",
      });

      expect(await snapshot(audit.owner)).toEqual(before);
      expect(await rows(audit.owner, "SELECT id, password FROM ekklesia_core_account")).toEqual(
        passwords,
      );
      expect(await countOf(audit.owner, "ekklesia_core_session")).toBe(3);
      expect(await records(audit.owner, start)).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("lets the seam refuse a password inside the transaction, rolling back Better Auth's token and everything else", async () => {
    const audit = await installation("seam");
    try {
      await seedInstallation(audit.runtime);
      const before = await rows(
        audit.owner,
        "SELECT * FROM ekklesia_core_verification ORDER BY id",
      );
      const password = await storedPassword(audit.owner, "u_ada");
      const start = await head(audit.owner);
      const grace: PasswordInstallationContext = {
        churchName: { state: "present", value: "Grace Church" },
        domains: { state: "not-configured" },
      };

      // ADR 0101 §5's predictable rule, which only the seam applies here: the early check is the
      // command's, and this call skips it.
      expect(
        await outcome(
          resetOwnerPassword(
            audit.db,
            input({ installation: grace, password: "GraceChurch2015!" }),
          ),
        ),
      ).toMatchObject({ code: "OWNER_PASSWORD_RESET_PASSWORD_PREDICTABLE" });
      expect(
        await outcome(resetOwnerPassword(audit.db, input({ password: "too short" }))),
      ).toMatchObject({ code: "OWNER_PASSWORD_RESET_PASSWORD_TOO_SHORT" });

      expect(await storedPassword(audit.owner, "u_ada")).toBe(password);
      expect(await countOf(audit.owner, "ekklesia_core_session WHERE user_id = 'u_ada'")).toBe(2);
      expect(
        await rows(audit.owner, "SELECT * FROM ekklesia_core_verification ORDER BY id"),
      ).toEqual(before);
      expect(await records(audit.owner, start)).toEqual([]);
    } finally {
      await audit.close();
    }
  });

  it("needs no service but the database: a breach check that can't be reached degrades to the local rules", async () => {
    const audit = await installation("offline");
    try {
      await seedInstallation(audit.runtime);
      let asked = 0;
      const unreachable = {
        check: async () => {
          asked += 1;
          return { cause: "unavailable", kind: "degraded" } as const;
        },
      };
      const result = await within(
        resetOwnerPassword(audit.db, input({ breachChecker: unreachable, reason: "compromise" })),
      );
      expect(result.sessionsEnded).toBe(2);
      expect(asked).toBeGreaterThan(0);
      const stored = await storedPassword(audit.owner, "u_ada");
      expect(await verifyPassword({ hash: stored, password: newPassword })).toBe(true);
      const [summary] = await rows<{ metadata: Record<string, unknown> }>(
        audit.owner,
        "SELECT metadata FROM ekklesia_core_security_audit WHERE action = 'account.password.operator-reset'",
      );
      expect(summary?.metadata).toEqual({ reason: "compromise", resetTokens: 2, sessions: 2 });
    } finally {
      await audit.close();
    }
  });

  it("waits for a deactivation already holding the owner's row, then sees it and refuses (§11)", async () => {
    const audit = await installation("concurrent");
    try {
      await seedInstallation(audit.runtime);
      const password = await storedPassword(audit.owner, "u_ada");
      const deactivation = await connect(ownerUrlFor(audit.url));
      try {
        await deactivation.query("BEGIN");
        await deactivation.query("SELECT id FROM ekklesia_core_user WHERE id = 'u_ada' FOR UPDATE");
        await deactivation.query(
          "INSERT INTO ekklesia_core_account_status (user_id) VALUES ('u_ada')",
        );

        const reset = outcome(resetOwnerPassword(audit.db, input()));
        // Deterministic, not timed: the reset's connection is waiting on the row lock. Another role's
        // wait state is visible only to a superuser, so the harness's administrative role looks.
        const observer = await connect(adminUrlFor(audit.url));
        let waiting = false;
        try {
          for (let tries = 0; tries < 400 && !waiting; tries += 1) {
            waiting =
              (await countOf(
                observer,
                "pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'",
                [audit.name],
              )) > 0;
            if (!waiting) {
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
          }
        } finally {
          await observer.end().catch(() => undefined);
        }
        expect(waiting).toBe(true);
        await deactivation.query("COMMIT");

        expect(await reset).toMatchObject({ code: "OWNER_PASSWORD_RESET_DEACTIVATED" });
        expect(await storedPassword(audit.owner, "u_ada")).toBe(password);
      } finally {
        await deactivation.end().catch(() => undefined);
      }
    } finally {
      await audit.close();
    }
  });
});

describe.sequential("whether a sign-in is a platform owner's (ADR 0135 §8)", () => {
  it("takes an owner's own password alone, tells nobody why not, and writes nothing", async () => {
    const place = await installation("sign-in");
    try {
      await seedInstallation(place.runtime);
      await seedUser(place.runtime, "u_cy");
      await seedCredential(place.runtime, "u_cy", "credential", "");
      await seedOwner(place.runtime, "u_cy");
      const before = await snapshot(place.owner);
      const start = await head(place.owner);
      const is = (email: string, password: string) =>
        within(isOwnerSignIn(place.db, { email, password }));

      expect(await is("u_ada@example.test", oldPassword)).toBe(true);
      expect(await is(" U_Ada@Example.test", oldPassword)).toBe(true);
      expect(await is("u_ada@example.test", newPassword)).toBe(false);
      // An Account that owns nothing, one without a password, and nobody's address.
      expect(await is("u_bo@example.test", oldPassword)).toBe(false);
      expect(await is("u_cy@example.test", oldPassword)).toBe(false);
      expect(await is("nobody@example.test", oldPassword)).toBe(false);
      // An owner who is signed in already is asked for the password alone, and it is their own.
      const isOf = (accountId: string | undefined, password: string) =>
        within(isPasswordOf(place.db, accountId, password));
      expect(await isOf("u_ada", oldPassword)).toBe(true);
      expect(await isOf("u_ada", newPassword)).toBe(false);
      for (const account of ["u_cy", "u_nobody", undefined]) {
        expect(await isOf(account, oldPassword)).toBe(false);
      }
      expect(await snapshot(place.owner)).toEqual(before);
      expect(await head(place.owner)).toBe(start);

      await place.owner.query(
        "INSERT INTO ekklesia_core_account_status (user_id) VALUES ('u_ada')",
      );
      expect(await is("u_ada@example.test", oldPassword)).toBe(false);
    } finally {
      await place.close();
    }
  });

  it("says so by the command's exit status alone, and never what it was given", async () => {
    const place = await installation("sign-in-command");
    const command = path.join(repositoryRoot, "core/dist/cli/verify-owner-sign-in.js");
    const run = (input: string, databaseUrl = place.url) => {
      const { status, stderr, stdout } = spawnSync(process.execPath, [command], {
        encoding: "utf8",
        env: { DATABASE_URL: databaseUrl, NODE_ENV: "development", PATH: process.env.PATH ?? "" },
        input,
      });
      return { said: `${stdout}${stderr}`, status };
    };
    const said = "The owner's sign-in could not be checked.\n";
    try {
      await seedInstallation(place.runtime);
      expect(run(`u_ada@example.test\0${oldPassword}\0`)).toEqual({ said: "", status: 0 });
      expect(run(`u_ada@example.test\0${newPassword}\0`)).toEqual({ said: "", status: 3 });
      expect(run(`u_ada@example.test\0${oldPassword}`)).toEqual({ said, status: 1 });
      const nowhere = new URL(place.url);
      nowhere.port = "1";
      expect(run(`u_ada@example.test\0${oldPassword}\0`, nowhere.href)).toEqual({
        said,
        status: 1,
      });
    } finally {
      await place.close();
    }
  });

  it("fails when it can't look, and never says no instead", async () => {
    const place = await installation("sign-in-away");
    try {
      await seedInstallation(place.runtime);
      await place.owner.query("ALTER TABLE ekklesia_core_platform_owner RENAME TO away");
      await expect(
        isOwnerSignIn(place.db, { email: "u_ada@example.test", password: oldPassword }),
      ).rejects.toMatchObject({ code: "OWNER_PASSWORD_RESET_FAILED" });
    } finally {
      await place.close();
    }
  });
});
