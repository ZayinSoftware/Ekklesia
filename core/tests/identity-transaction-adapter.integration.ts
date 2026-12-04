import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import {
  BootstrapIdentityError,
  createBootstrapIdentityCreator,
} from "../src/identity/bootstrap-identity.js";
import { passwordPolicyEmailAndPasswordOptions } from "../src/identity/password-enforcement.js";
import type { IdentityDrizzleDatabase } from "../src/identity/database.js";
import { identityAdapterSchema } from "../src/identity/schema.js";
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
 * A tripwire for ADR 0079's planned atomic enrollment, run against the Better Auth release actually
 * installed.
 *
 * ADR 0079 reads the pinned source to conclude that a Better Auth instance whose Drizzle adapter is
 * built over a **Core-owned transaction handle** (with `transaction: false`, Core's setting) puts
 * sign-up's user and credential inserts inside that transaction. This test turns that reading into
 * evidence: a forced rollback leaves nothing, a commit leaves both rows, and the whole sign-up runs
 * on a pool of **one** connection, already held by the transaction, so a statement that escaped the
 * transaction would wait forever and fail the test instead of passing silently.
 *
 * It does **not** replace ADR 0079's seven mandatory implementation-stage proofs (crash simulation,
 * concurrent redemption, partial failure, and the rest). Those belong to the enrollment code and must
 * be repeated with whatever release is installed when that code is written. This only keeps the
 * premise from silently breaking in a dependency upgrade.
 */
const coreMigrationsDirectory = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "drizzle",
);
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

class IntegrationHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

class DeliberateRollback extends Error {}

async function query<T extends QueryResultRow>(
  url: string,
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  const client = new Client({ connectionString: url });
  try {
    await client.connect();
    return (await client.query<T>(text, [...values])).rows;
  } catch {
    // Never rethrows the driver error: it can carry SQL, a connection string, and a host.
    throw new IntegrationHarnessError("An integration database statement failed.");
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function freshMigratedDatabase(): Promise<string> {
  databaseCounter += 1;
  const name = `ekk_txadapter_${databaseCounter}_${randomBytes(4).toString("hex")}`;
  trackedDatabases.add(name);
  // The runtime role (ADR 0084): Better Auth's adapter under test runs as it.
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-txadapter-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: emptyModules,
        platformVersion: "0.1.0",
      },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url),
    });
  } finally {
    await rm(emptyModules, { force: true, recursive: true });
  }
  await assertRestrictedRuntime(url);
  return url;
}

/** Fails instead of hanging when a statement waits for a second connection that cannot exist. */
async function within<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new IntegrationHarnessError(
                "Sign-up waited for a connection outside the transaction.",
              ),
            ),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Signs up inside one Core-owned transaction on a single-connection pool, then commits or rolls
 * back as asked. */
async function signUpInsideCoreTransaction(
  url: string,
  email: string,
  outcome: "commit" | "rollback",
): Promise<void> {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema: identityAdapterSchema });
  try {
    await within(
      db.transaction(async (tx) => {
        const auth = betterAuth({
          baseURL: "http://127.0.0.1:3000",
          database: drizzleAdapter(tx, { provider: "pg", schema: identityAdapterSchema }),
          emailAndPassword: { autoSignIn: false, disableSignUp: false, enabled: true },
          logger: { disabled: true },
          secret: "transaction-adapter-test-secret-0123456789abcd",
        });
        await auth.api.signUpEmail({
          body: { email, name: "Transaction Probe", password: "a passphrase long enough" },
        });
        if (outcome === "rollback") {
          throw new DeliberateRollback();
        }
      }),
      15_000,
    ).catch((error: unknown) => {
      if (!(error instanceof DeliberateRollback)) {
        throw error;
      }
    });
  } finally {
    await pool.end().catch(() => undefined);
  }
}

async function identityRows(url: string, email: string) {
  return {
    credentials: await query(
      url,
      `select 1 from ekklesia_core_account a join ekklesia_core_user u on u.id = a.user_id
       where u.email = $1 and a.provider_id = 'credential'`,
      [email],
    ),
    users: await query(url, "select 1 from ekklesia_core_user where email = $1", [email]),
  };
}

afterAll(async () => {
  for (const name of trackedDatabases) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

describe("Better Auth sign-up joins a Core-owned transaction (ADR 0079 premise)", () => {
  it("leaves no user and no credential when the Core transaction rolls back", async () => {
    const url = await freshMigratedDatabase();
    const email = "rolled-back@example.test";
    await signUpInsideCoreTransaction(url, email, "rollback");
    expect(await identityRows(url, email)).toEqual({ credentials: [], users: [] });
  });

  it("leaves both the user and its credential when the Core transaction commits", async () => {
    const url = await freshMigratedDatabase();
    const email = "committed@example.test";
    await signUpInsideCoreTransaction(url, email, "commit");
    const rows = await identityRows(url, email);
    expect(rows.users).toHaveLength(1);
    expect(rows.credentials).toHaveLength(1);
  });
});

/**
 * ADR 0101 §2, mandatory proof 2: the password policy's seam holds on a sign-up instance built over
 * a Core-owned transaction handle, the shape ADR 0079's enrollment will use. The policy runs before
 * Better Auth writes anything, so a refusal leaves nothing behind, and an accepted password commits
 * with the transaction.
 */
describe("the password policy on a transaction-bound sign-up instance (ADR 0101 §2)", () => {
  const graceChurch = {
    churchName: { state: "present", value: "Grace Church" },
    domains: { state: "not-configured" },
  } as const;

  async function createInsideTransaction(
    url: string,
    email: string,
    password: string,
  ): Promise<unknown> {
    const pool = new Pool({ connectionString: url, max: 1 });
    pool.on("error", () => undefined);
    const db = drizzle(pool, { schema: identityAdapterSchema });
    try {
      return await within(
        db.transaction(async (tx) => {
          await createBootstrapIdentityCreator(
            tx as unknown as IdentityDrizzleDatabase,
            graceChurch,
          )({ email, name: "Transaction Probe", password });
          return "created";
        }),
        15_000,
      ).catch((error: unknown) => error);
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  it("refuses a predictable password inside the transaction and writes nothing", async () => {
    const url = await freshMigratedDatabase();
    const email = "refused-in-transaction@example.test";
    const outcome = await createInsideTransaction(url, email, "GraceChurch2015!");
    expect(outcome).toBeInstanceOf(BootstrapIdentityError);
    expect((outcome as BootstrapIdentityError).code).toBe(
      "BOOTSTRAP_IDENTITY_PASSWORD_PREDICTABLE",
    );
    expect(await identityRows(url, email)).toEqual({ credentials: [], users: [] });
  });

  it("commits an accepted password with the transaction", async () => {
    const url = await freshMigratedDatabase();
    const email = "accepted-in-transaction@example.test";
    expect(await createInsideTransaction(url, email, "grace church choir sings at dawn")).toBe(
      "created",
    );
    const rows = await identityRows(url, email);
    expect(rows.users).toHaveLength(1);
    expect(rows.credentials).toHaveLength(1);
  });
});

/**
 * ADR 0101 §2's refusal of an unclassified call, on real Better Auth over PostgreSQL: the server-only
 * `setPassword` endpoint has no route path in the pinned release, so the seam refuses it, and the
 * stored password is unchanged. (A call with no endpoint at all is proved with Better Auth's real
 * context reader in `password-enforcement.test.ts`.)
 */
describe("the password seam refuses a path-less password-setting call (ADR 0101 §2)", () => {
  it("refuses Better Auth's server-only setPassword with PASSWORD_CHECK_FAILED, changing nothing", async () => {
    const url = await freshMigratedDatabase();
    const pool = new Pool({ connectionString: url, max: 2 });
    pool.on("error", () => undefined);
    try {
      const auth = betterAuth({
        baseURL: "http://127.0.0.1:3000",
        database: drizzleAdapter(drizzle(pool, { schema: identityAdapterSchema }), {
          provider: "pg",
          schema: identityAdapterSchema,
        }),
        emailAndPassword: {
          autoSignIn: false,
          disableSignUp: false,
          enabled: true,
          ...passwordPolicyEmailAndPasswordOptions({
            installation: {
              churchName: { state: "not-configured" },
              domains: { state: "not-configured" },
            },
          }),
        },
        logger: { disabled: true },
        secret: "transaction-adapter-test-secret-0123456789abcd",
      });
      const email = "set-password@example.test";
      const original = "correct horse battery staple";
      await auth.api.signUpEmail({ body: { email, name: "Set Password", password: original } });
      const signedIn = await auth.api.signInEmail({
        body: { email, password: original },
        returnHeaders: true,
      });
      const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      let refusal: unknown;
      try {
        await auth.api.setPassword({
          body: { newPassword: "tangerine bicycle lantern" },
          headers: new Headers({ cookie }),
        });
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toMatchObject({
        body: { code: "PASSWORD_CHECK_FAILED" },
        statusCode: 503,
      });
      // The stored password is the original: setPassword wrote nothing.
      expect(
        (await auth.api.signInEmail({ body: { email, password: original }, asResponse: true }))
          .status,
      ).toBe(200);
    } finally {
      await pool.end().catch(() => undefined);
    }
  });
});
