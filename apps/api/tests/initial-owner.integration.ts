import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createAuthorizationDrizzleDatabase,
  createInitialPlatformOwner,
  InitialPlatformOwnerError,
} from "@ekklesia/core/authorization";
import {
  ACCOUNT_ID_CREATION_PATTERN,
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
} from "@ekklesia/core/identity";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Client, type QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import { closedPort, type RangeServer, startRangeServer } from "./support/range-server.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/** The password policy's installation context (ADR 0101 §10), stated explicitly: none configured. */
const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

/**
 * The initial platform-owner bootstrap, against a real PostgreSQL and the real HTTP transport
 * (ADR 0035).
 *
 * The point of this suite is that it does **not** stop at asserting rows. A fresh installation is
 * bootstrapped and then the resulting account is signed in through the exact browser-facing login
 * transport Phase 7B Pass 1 established, its principal is read back, and it is used to reach a
 * platform-owner-protected resource. Anything less would prove the command wrote a user, not that
 * an operator can actually get into their dashboard — which is the only thing this pass is for.
 *
 * Every scenario runs with `publicSignupEnabled: false`, the production posture, so nothing here
 * can accidentally depend on the signup route the real deployment does not have.
 */
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const bootstrapCliPath = path.join(
  repositoryRoot,
  "core",
  "dist",
  "cli",
  "create-initial-owner.js",
);
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

const identityBaseUrl = "https://identity.example.test";
const dashboardOrigin = "https://dashboard.example.test";
const ownerPassword = "correct horse battery staple";

class IntegrationHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

function baseDatabaseUrl(): string {
  return adminDatabaseUrl();
}

function makeDatabaseName(label: string): string {
  databaseCounter += 1;
  return `ekk_owner_${label}_${databaseCounter}_${randomBytes(4).toString("hex")}`.toLowerCase();
}

async function openAdministrativeClient(): Promise<Client> {
  const client = new Client({ connectionString: baseDatabaseUrl() });
  await client.connect();
  return client;
}

async function safeQuery<T extends QueryResultRow>(
  client: Client,
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  try {
    const result = await client.query<T>(text, [...values]);
    return result.rows;
  } catch {
    // Never rethrows the driver error: it can carry SQL, a connection string, and a host.
    throw new IntegrationHarnessError("An integration database statement failed.");
  }
}

async function createDisposableDatabase(label: string): Promise<string> {
  const name = makeDatabaseName(label);
  trackedDatabases.add(name);
  // The runtime role's URL (ADR 0084): the API under test connects as it.
  return (await createRestrictedDatabase(name)).runtimeUrl;
}

async function applyCoreMigrations(url: string): Promise<void> {
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-owner-no-modules-"));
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
    await assertRestrictedRuntime(url);
  } finally {
    await rm(emptyModules, { force: true, recursive: true });
  }
}

/** A fresh, migrated installation with no identity and no owner — exactly what an operator has
 * after `docker compose up` and `pnpm migrations:apply`. */
async function freshInstallation(label: string): Promise<string> {
  const url = await createDisposableDatabase(label);
  await applyCoreMigrations(url);
  return url;
}

interface BootstrapHandles {
  readonly run: (
    email: string,
    password?: string,
    name?: string,
  ) => ReturnType<typeof createInitialPlatformOwner>;
  readonly close: () => Promise<void>;
}

/** Drives the same operation the CLI drives, with the same production composition. */
function bootstrapAgainst(url: string): BootstrapHandles {
  const authorization = createAuthorizationDrizzleDatabase(url);
  const identity = createIdentityDrizzleDatabase(url, {});
  return {
    close: async () => {
      await Promise.all([
        authorization.close().catch(() => undefined),
        identity.close().catch(() => undefined),
      ]);
    },
    run: (email, password = ownerPassword, name = "Platform Owner") =>
      createInitialPlatformOwner(
        {
          authorizationDb: authorization.db,
          createIdentity: createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT),
          identityDb: identity.db,
        },
        { email, name, password },
      ),
  };
}

/**
 * The production posture: public signup disabled, exactly as a real deployment must run — and, just
 * as deliberately, **no outbound email configured at all**. A fresh installation has no relay yet,
 * which is the whole reason the initial owner is created already verified (ADR 0038).
 */
function ownerApiConfig(url: string): ReturnType<typeof createApiRuntimeConfig> {
  return createApiRuntimeConfig(
    {
      databaseUrl: url,
      moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
      host: "127.0.0.1",
      identity: {
        baseUrl: identityBaseUrl,
        publicSignupEnabled: false,
        secret: "integration-test-secret-0123456789abcdefgh",
        trustedOrigins: [identityBaseUrl, dashboardOrigin],
      },
      port: 0,
    },
    { environment: "development" },
  );
}

async function startApiWithoutSignup(url: string): Promise<RunningApi> {
  return startApi(ownerApiConfig(url), { rateLimitOverride: { max: 1000, window: 1 } });
}

function apiOrigin(running: RunningApi): string {
  const address = running.server.address();
  if (!address || typeof address !== "object") {
    throw new IntegrationHarnessError("The API integration server has no bound address.");
  }
  return `http://127.0.0.1:${address.port}`;
}

function firstCookiePair(setCookieHeader: string): string {
  return setCookieHeader.split(",")[0]?.split(";")[0]?.trim() ?? "";
}

async function signIn(
  origin: string,
  email: string,
  password: string,
): Promise<{ cookiePair?: string; response: Response }> {
  const response = await fetch(`${origin}/api/auth/sign-in/email`, {
    body: JSON.stringify({ email, password }),
    headers: { "content-type": "application/json", origin: dashboardOrigin },
    method: "POST",
  });
  const setCookie = response.headers.get("set-cookie");
  return setCookie === null ? { response } : { cookiePair: firstCookiePair(setCookie), response };
}

const execFileAsync = promisify(execFile);

interface CliOutcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs the real compiled CLI as a real child process, with the password on stdin and never in
 * `argv`. */
async function runBootstrapCli(
  databaseUrl: string | undefined,
  args: readonly string[],
  password: string | undefined,
  extraEnvironment: Readonly<Record<string, string>> = {},
): Promise<CliOutcome> {
  const environment: Record<string, string> = {
    ...(process.env as Record<string, string>),
    NODE_ENV: "development",
  };
  // The command reads the installation's origins for the password policy (ADR 0101 §10): none
  // unless a test sets them.
  for (const name of [
    "EKKLESIA_IDENTITY_BASE_URL",
    "EKKLESIA_DASHBOARD_ORIGIN",
    "EKKLESIA_IDENTITY_TRUSTED_ORIGINS",
  ]) {
    delete environment[name];
  }
  Object.assign(environment, extraEnvironment);
  if (databaseUrl === undefined) {
    delete environment.DATABASE_URL;
  } else {
    environment.DATABASE_URL = databaseUrl;
  }
  const child = execFileAsync(process.execPath, [bootstrapCliPath, ...args], {
    env: environment,
  });
  child.child.stdin?.end(password ?? "");
  try {
    const { stdout, stderr } = await child;
    return { code: 0, stderr, stdout };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failure.code === "number" ? failure.code : 1,
      stderr: failure.stderr ?? "",
      stdout: failure.stdout ?? "",
    };
  }
}

async function countRows(url: string, table: string): Promise<number> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const rows = await safeQuery<{ count: string }>(
      client,
      `select count(*)::text from "${table}"`,
    );
    return Number(rows[0]?.count ?? "0");
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Better Auth's own `emailVerified` column — the same value its `/verify-email` endpoint writes. */
async function emailVerifiedFlag(url: string, email: string): Promise<boolean | undefined> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const rows = await safeQuery<{ email_verified: boolean }>(
      client,
      'select "email_verified" from "ekklesia_core_user" where lower("email") = $1',
      [email.trim().toLowerCase()],
    );
    return rows[0]?.email_verified;
  } finally {
    await client.end().catch(() => undefined);
  }
}

afterAll(async () => {
  const admin = await openAdministrativeClient().catch(() => undefined);
  if (!admin) {
    return;
  }
  try {
    for (const name of trackedDatabases) {
      await dropRestrictedDatabase(name).catch(() => undefined);
    }
  } finally {
    await admin.end().catch(() => undefined);
  }
}, 120_000);

describe.sequential("initial platform-owner bootstrap", () => {
  it("takes a fresh installation all the way to an authenticated owner in the browser", async () => {
    const url = await freshInstallation("browserproof");
    const email = `owner-${randomBytes(4).toString("hex")}@example.test`;

    const bootstrap = bootstrapAgainst(url);
    let created: Awaited<ReturnType<typeof createInitialPlatformOwner>>;
    try {
      created = await bootstrap.run(email);
    } finally {
      await bootstrap.close();
    }
    expect(created.identity).toBe("created");
    expect(created.email).toBe(email.toLowerCase());

    const api = await startApiWithoutSignup(url);
    try {
      const origin = apiOrigin(api);

      // 1. The exact browser-facing login transport, on a deployment where signup does not exist.
      const session = await signIn(origin, email, ownerPassword);
      expect(session.response.status).toBe(200);
      expect(session.cookiePair).toBeDefined();
      const cookie = session.cookiePair as string;

      // 2. The principal the browser bootstrap reads.
      const principalResponse = await fetch(`${origin}/api/v1/principal`, { headers: { cookie } });
      expect(principalResponse.status).toBe(200);
      const principal = (await principalResponse.json()) as {
        kind: string;
        userId?: string;
      };
      expect(principal.kind).toBe("authenticated");
      expect(principal.userId).toBe(created.userId);

      // 3. A platform-owner-protected resource actually opens for them. This is the assertion that
      //    separates "a row was written" from "the operator can run their platform".
      const grants = await fetch(`${origin}/api/v1/grants?userId=${created.userId}`, {
        headers: { cookie },
      });
      expect(grants.status).toBe(200);

      // 4. And the same resource is still closed to everyone else.
      const anonymous = await fetch(`${origin}/api/v1/grants?userId=${created.userId}`);
      expect(anonymous.status).toBe(403);
    } finally {
      await api.shutdown();
    }
  });

  it("leaves public signup disabled — the owner exists without a signup route existing", async () => {
    const url = await freshInstallation("nosignup");
    const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
    const bootstrap = bootstrapAgainst(url);
    try {
      await bootstrap.run(email);
    } finally {
      await bootstrap.close();
    }

    const api = await startApiWithoutSignup(url);
    try {
      const origin = apiOrigin(api);
      const attempted = await fetch(`${origin}/api/auth/sign-up/email`, {
        body: JSON.stringify({
          email: `intruder-${randomBytes(4).toString("hex")}@example.test`,
          name: "Intruder",
          password: ownerPassword,
        }),
        headers: { "content-type": "application/json", origin: dashboardOrigin },
        method: "POST",
      });

      // The bootstrap command created an account; it did not open a door for anyone else to.
      expect(attempted.status).toBe(400);
      expect(await attempted.text()).toContain("EMAIL_PASSWORD_SIGN_UP_DISABLED");
      expect(await countRows(url, "ekklesia_core_user")).toBe(1);

      // And the owner can still sign in, so disabling signup did not disable the account.
      expect((await signIn(origin, email, ownerPassword)).response.status).toBe(200);
    } finally {
      await api.shutdown();
    }
  });

  describe("the guard", () => {
    it("refuses a second bootstrap, changes no password, and creates no second owner", async () => {
      const url = await freshInstallation("guard");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
      const bootstrap = bootstrapAgainst(url);
      try {
        await bootstrap.run(email);

        // Same address, different password: must not become a password reset.
        await expect(bootstrap.run(email, "an entirely different password")).rejects.toMatchObject({
          code: "INITIAL_OWNER_ALREADY_COMPLETED",
        });
        // A different address must not become a second owner.
        await expect(
          bootstrap.run(`second-${randomBytes(4).toString("hex")}@example.test`),
        ).rejects.toMatchObject({ code: "INITIAL_OWNER_ALREADY_COMPLETED" });
      } finally {
        await bootstrap.close();
      }

      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
      // The refused second attempt with a new address created no stray identity: the sentinel is
      // checked before anything is created, not after.
      expect(await countRows(url, "ekklesia_core_user")).toBe(1);

      const api = await startApiWithoutSignup(url);
      try {
        const origin = apiOrigin(api);
        expect((await signIn(origin, email, ownerPassword)).response.status).toBe(200);
        expect(
          (await signIn(origin, email, "an entirely different password")).response.status,
        ).not.toBe(200);
      } finally {
        await api.shutdown();
      }
    });
  });

  describe("validation reuses the identity system's own policy", () => {
    it("rejects an invalid email, and a password outside the policy's 15–128 bound (ADR 0101 §3)", async () => {
      const url = await freshInstallation("validation");
      const bootstrap = bootstrapAgainst(url);
      try {
        await expect(bootstrap.run("not-an-email-address")).rejects.toMatchObject({
          code: "INITIAL_OWNER_EMAIL_INVALID",
        });
        await expect(
          bootstrap.run(`short-${randomBytes(4).toString("hex")}@example.test`, "fourteen chars"),
        ).rejects.toMatchObject({ code: "INITIAL_OWNER_PASSWORD_TOO_SHORT" });
        const passphrase = "correct horse battery staple tangerine ".repeat(4);
        await expect(
          bootstrap.run(
            `long-${randomBytes(4).toString("hex")}@example.test`,
            passphrase.slice(0, 129),
          ),
        ).rejects.toMatchObject({ code: "INITIAL_OWNER_PASSWORD_TOO_LONG" });
        await expect(
          bootstrap.run(
            `common-${randomBytes(4).toString("hex")}@example.test`,
            "passwordpassword",
          ),
        ).rejects.toMatchObject({ code: "INITIAL_OWNER_PASSWORD_COMMON" });

        // Exactly the boundary the browser accepts, so the two can never diverge.
        await expect(
          bootstrap.run(
            `edge-${randomBytes(4).toString("hex")}@example.test`,
            passphrase.slice(0, 128),
          ),
        ).resolves.toMatchObject({ identity: "created" });
      } finally {
        await bootstrap.close();
      }

      // Every rejection happened before anything was written, and the one success is the only row.
      expect(await countRows(url, "ekklesia_core_user")).toBe(1);
    });

    it("never puts the password into an error", async () => {
      const url = await freshInstallation("nosecrets");
      const secret = "sup3rSecretBootstrapPassword!";
      const bootstrap = bootstrapAgainst(url);
      try {
        let caught: unknown;
        try {
          await bootstrap.run("not-an-email-address", secret);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(InitialPlatformOwnerError);
        const rendered = `${String(caught)} ${JSON.stringify(caught)} ${(caught as Error).stack ?? ""}`;
        expect(rendered).not.toContain(secret);
        expect(rendered).not.toContain("postgres");
        expect(rendered).not.toContain("select");
      } finally {
        await bootstrap.close();
      }
    });
  });

  describe("an identity that already exists", () => {
    it("adopts a usable account and leaves its password untouched", async () => {
      const url = await freshInstallation("adopt");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;

      // Exactly the partial failure this guards: the identity committed, the grant never ran.
      const identity = createIdentityDrizzleDatabase(url, {});
      try {
        await createBootstrapIdentityCreator(
          identity.db,
          NO_INSTALLATION_CONTEXT,
        )({
          email,
          name: "Half Finished",
          password: ownerPassword,
        });
      } finally {
        await identity.close();
      }
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(0);

      const bootstrap = bootstrapAgainst(url);
      try {
        const result = await bootstrap.run(email, "a different password than before");
        expect(result.identity).toBe("adopted");
      } finally {
        await bootstrap.close();
      }
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
      expect(await countRows(url, "ekklesia_core_user")).toBe(1);

      const api = await startApiWithoutSignup(url);
      try {
        const origin = apiOrigin(api);
        // Adoption granted ownership. It did not take the account over: the original password still
        // works and the one supplied to the rerun does not.
        expect((await signIn(origin, email, ownerPassword)).response.status).toBe(200);
        expect(
          (await signIn(origin, email, "a different password than before")).response.status,
        ).not.toBe(200);
      } finally {
        await api.shutdown();
      }
    });

    it("creates an owner whose identifier meets the creation rule (ADR 0100 decision 3)", async () => {
      const url = await freshInstallation("creation-rule");
      const bootstrap = bootstrapAgainst(url);
      try {
        const result = await bootstrap.run(`owner-${randomBytes(4).toString("hex")}@example.test`);
        expect(result.identity).toBe("created");
        expect(ACCOUNT_ID_CREATION_PATTERN.test(result.userId)).toBe(true);
      } finally {
        await bootstrap.close();
      }
    });

    it("refuses creating an identity outside the creation rule, granting nothing (ADR 0100 decision 3)", async () => {
      // A creator whose identifier doesn't meet the rule. Better Auth's never does this. The
      // identifier is one the contract accepts (a leading underscore) but the creation rule does
      // not, and the database refuses a new Account with it (273e). So creation fails: the operator
      // is told the account could not be created, never that the identity system "reported success"
      // (#337). The application's own check after creation stays, as a second boundary that a
      // current database never lets a new identifier reach.
      const url = await freshInstallation("creation-rule-refused");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
      const authorization = createAuthorizationDrizzleDatabase(url);
      const identity = createIdentityDrizzleDatabase(url, {});
      try {
        await expect(
          createInitialPlatformOwner(
            {
              authorizationDb: authorization.db,
              createIdentity: async (input) => {
                const client = new Client({ connectionString: url });
                await client.connect();
                try {
                  await safeQuery(
                    client,
                    `insert into "ekklesia_core_user" (id, name, email, email_verified, created_at, updated_at)
                     values ('_made_here', $1, $2, false, now(), now())`,
                    [input.name, input.email],
                  );
                } finally {
                  await client.end().catch(() => undefined);
                }
              },
              identityDb: identity.db,
            },
            { email, name: "Platform Owner", password: ownerPassword },
          ),
        ).rejects.toMatchObject({ code: "INITIAL_OWNER_IDENTITY_CREATION_FAILED" });
      } finally {
        await Promise.all([authorization.close(), identity.close()]);
      }
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(0);
      expect(await countRows(url, "ekklesia_core_platform_owner_bootstrap")).toBe(0);
    });

    it("adopts an existing Account outside the creation rule, which applies only to new identifiers (ADR 0100 decision 3)", async () => {
      const url = await freshInstallation("adopt-legacy");
      const email = `legacy-${randomBytes(4).toString("hex")}@example.test`;
      // A usable credential, then the same credential on an Account whose identifier predates the
      // rule: it starts with an underscore, which the contract accepts and the creation rule doesn't.
      const identity = createIdentityDrizzleDatabase(url, {});
      try {
        await createBootstrapIdentityCreator(
          identity.db,
          NO_INSTALLATION_CONTEXT,
        )({
          email: `donor-${email}`,
          name: "Donor",
          password: ownerPassword,
        });
      } finally {
        await identity.close();
      }
      // An Account an earlier release created: from migration 0024 the creation rule refuses such a
      // new identifier, so the table's owner lifts that one trigger for this insert only, as Core's
      // fixture for Accounts created before 0024 does (core/tests/support/legacy-accounts.ts).
      const owner = new Client({ connectionString: ownerUrlFor(url) });
      await owner.connect();
      try {
        await safeQuery(owner, "BEGIN");
        await safeQuery(
          owner,
          'ALTER TABLE "ekklesia_core_user" DISABLE TRIGGER "ekklesia_core_user_identifier_creation_rule"',
        );
        await safeQuery(
          owner,
          `insert into "ekklesia_core_user" (id, name, email, email_verified, created_at, updated_at)
           values ('_legacy', 'Legacy', $1, false, now(), now())`,
          [email],
        );
        // The audit's deferred capture fires now: no table is altered with trigger events pending.
        await safeQuery(owner, "SET CONSTRAINTS ALL IMMEDIATE");
        await safeQuery(
          owner,
          'ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_identifier_creation_rule"',
        );
        await safeQuery(owner, "COMMIT");
      } finally {
        await owner.end().catch(() => undefined);
      }
      const client = new Client({ connectionString: url });
      await client.connect();
      try {
        await safeQuery(
          client,
          `insert into "ekklesia_core_account" (id, account_id, provider_id, user_id, password, created_at, updated_at)
           select 'legacy-credential', '_legacy', 'credential', '_legacy', password, now(), now()
             from "ekklesia_core_account" where provider_id = 'credential' limit 1`,
        );
      } finally {
        await client.end().catch(() => undefined);
      }
      const bootstrap = bootstrapAgainst(url);
      try {
        const result = await bootstrap.run(email);
        expect(result).toMatchObject({ identity: "adopted", userId: "_legacy" });
      } finally {
        await bootstrap.close();
      }
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
    });

    it("refuses a credential-less row rather than consuming bootstrap on an unusable owner", async () => {
      const url = await freshInstallation("unusable");
      const client = new Client({ connectionString: url });
      await client.connect();
      try {
        await safeQuery(
          client,
          `insert into "ekklesia_core_user" (id, name, email, email_verified, created_at, updated_at)
           values ($1, $2, $3, false, now(), now())`,
          ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "Shell Row", "ghost@example.test"],
        );
      } finally {
        await client.end().catch(() => undefined);
      }

      const bootstrap = bootstrapAgainst(url);
      try {
        await expect(bootstrap.run("ghost@example.test")).rejects.toMatchObject({
          code: "INITIAL_OWNER_IDENTITY_UNUSABLE",
        });
      } finally {
        await bootstrap.close();
      }

      // The decisive part: bootstrap is still available. Granting ownership to a row nobody can
      // authenticate as would have consumed the single use and left the installation unusable with
      // no second chance.
      expect(await countRows(url, "ekklesia_core_platform_owner_bootstrap")).toBe(0);
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(0);
    });
  });

  describe("partial failure", () => {
    it("reports a failure the identity system does not explain as one to retry, never as reported success (#337)", async () => {
      const url = await freshInstallation("creation-failed");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
      const authorization = createAuthorizationDrizzleDatabase(url);
      const identity = createIdentityDrizzleDatabase(url, {});
      let failure: unknown;
      try {
        // What the command met while the installer's account fence held the Account table: its own
        // statement timeout, surfacing from sign-up as a driver error.
        await createInitialPlatformOwner(
          {
            authorizationDb: authorization.db,
            createIdentity: async () => {
              throw Object.assign(new Error("canceling statement due to statement timeout"), {
                code: "57014",
              });
            },
            identityDb: identity.db,
          },
          { email, name: "Platform Owner", password: ownerPassword },
        ).catch((error: unknown) => {
          failure = error;
        });
      } finally {
        await Promise.all([authorization.close(), identity.close()]);
      }
      expect(failure).toBeInstanceOf(InitialPlatformOwnerError);
      expect(failure).toMatchObject({ code: "INITIAL_OWNER_IDENTITY_CREATION_FAILED" });
      const message = (failure as Error).message;
      expect(message).not.toMatch(/reported success/u);
      expect(message).toMatch(/could not be created/u);
      expect(message).toMatch(/run this command again/u);
      // Sanitized: never the driver's message.
      expect(message).not.toMatch(/statement timeout|canceling/u);
      expect(await countRows(url, "ekklesia_core_user")).toBe(0);
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(0);
      expect(await countRows(url, "ekklesia_core_platform_owner_bootstrap")).toBe(0);

      // Bootstrap is still available, as the message says: the same command now succeeds.
      const retry = bootstrapAgainst(url);
      try {
        await expect(retry.run(email)).resolves.toMatchObject({ identity: "created" });
      } finally {
        await retry.close();
      }
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
    });

    it("says an Account it could not read back may exist, and a rerun adopts it (#337)", async () => {
      const url = await freshInstallation("unconfirmed");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
      const authorization = createAuthorizationDrizzleDatabase(url);
      const identity = createIdentityDrizzleDatabase(url, {});
      const create = createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT);
      // Reads through the real database until the Account is created, and then fail, as a lost
      // connection would: the read-back after creation proves nothing either way.
      let readsFail = false;
      const flakyIdentityDb = new Proxy(identity.db, {
        get(target, property, receiver) {
          if (property === "select" && readsFail) {
            return () => {
              throw new Error("Connection terminated unexpectedly");
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });
      try {
        await expect(
          createInitialPlatformOwner(
            {
              authorizationDb: authorization.db,
              createIdentity: async (input) => {
                await create(input);
                readsFail = true;
              },
              identityDb: flakyIdentityDb,
            },
            { email, name: "Platform Owner", password: ownerPassword },
          ),
        ).rejects.toMatchObject({ code: "INITIAL_OWNER_IDENTITY_UNCONFIRMED" });
      } finally {
        await Promise.all([authorization.close(), identity.close()]);
      }
      // The Account exists, as the message allows; nothing was granted.
      expect(await countRows(url, "ekklesia_core_user")).toBe(1);
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(0);
      expect(await countRows(url, "ekklesia_core_platform_owner_bootstrap")).toBe(0);

      const retry = bootstrapAgainst(url);
      try {
        await expect(retry.run(email)).resolves.toMatchObject({ identity: "adopted" });
      } finally {
        await retry.close();
      }
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
    });

    it("reports a failed grant honestly and stays recoverable by rerunning", async () => {
      const url = await freshInstallation("partial");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;

      const authorization = createAuthorizationDrizzleDatabase(url);
      const identity = createIdentityDrizzleDatabase(url, {});
      try {
        await expect(
          createInitialPlatformOwner(
            {
              authorizationDb: authorization.db,
              createIdentity: createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT),
              grantOwnership: () => {
                throw new Error("the grant failed after the identity committed");
              },
              identityDb: identity.db,
            },
            { email, name: "Owner", password: ownerPassword },
          ),
        ).rejects.toMatchObject({ code: "INITIAL_OWNER_OWNERSHIP_GRANT_FAILED" });
      } finally {
        await Promise.all([authorization.close(), identity.close()]);
      }

      // The identity committed; the grant did not; the single-use sentinel was never consumed.
      expect(await countRows(url, "ekklesia_core_user")).toBe(1);
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(0);
      expect(await countRows(url, "ekklesia_core_platform_owner_bootstrap")).toBe(0);

      // Rerunning the identical command finishes the job, which is the whole recovery story.
      const retry = bootstrapAgainst(url);
      try {
        await expect(retry.run(email)).resolves.toMatchObject({ identity: "adopted" });
      } finally {
        await retry.close();
      }
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
    });
  });

  describe("concurrency", () => {
    it("gives exactly one owner when several bootstraps race", async () => {
      const url = await freshInstallation("race");
      const attempts = 5;
      const handles = Array.from({ length: attempts }, () => bootstrapAgainst(url));
      try {
        const outcomes = await Promise.allSettled(
          handles.map((handle, index) =>
            handle.run(`racer-${index}-${randomBytes(3).toString("hex")}@example.test`),
          ),
        );
        const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
        expect(fulfilled).toHaveLength(1);
        for (const outcome of outcomes.filter((candidate) => candidate.status === "rejected")) {
          expect((outcome as PromiseRejectedResult).reason).toMatchObject({
            code: "INITIAL_OWNER_ALREADY_COMPLETED",
          });
        }
      } finally {
        await Promise.all(handles.map((handle) => handle.close()));
      }

      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
      expect(await countRows(url, "ekklesia_core_platform_owner_bootstrap")).toBe(1);
      // The losers created nothing at all. Serializing whole invocations — not just the grant — is
      // what keeps a race from leaving signable-in accounts that own nothing behind.
      expect(await countRows(url, "ekklesia_core_user")).toBe(1);
    });
  });

  describe("the command itself", () => {
    it("succeeds, prints something useful, and leaks nothing", async () => {
      const url = await freshInstallation("cli");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
      const result = await runBootstrapCli(url, ["--email", email], ownerPassword);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Initial platform owner created successfully.");
      expect(result.stdout).toContain(email.toLowerCase());
      const everything = `${result.stdout} ${result.stderr}`;
      expect(everything).not.toContain(ownerPassword);
      expect(everything).not.toContain("postgresql://");
      expect(everything).not.toContain("password");

      const api = await startApiWithoutSignup(url);
      try {
        // The command's real product: an operator who can now sign in.
        expect((await signIn(apiOrigin(api), email, ownerPassword)).response.status).toBe(200);
      } finally {
        await api.shutdown();
      }
    });

    it("refuses a password supplied on the command line", async () => {
      const url = await freshInstallation("argv");
      const result = await runBootstrapCli(
        url,
        ["--email", "owner@example.test", "--password", "hunter2hunter2"],
        undefined,
      );

      expect(result.code).toBe(1);
      expect(result.stderr).toContain("--password is not supported");
      expect(await countRows(url, "ekklesia_core_user")).toBe(0);
    });

    it("exits 3, changing nothing, when the Account must be created and no password is given (ADR 0102 §8)", async () => {
      // The installer leaves its owner step pending on this status alone, and a later run resumes it.
      const url = await freshInstallation("no-password");
      const result = await runBootstrapCli(url, ["--email", "owner@example.test"], "");

      expect(result.code).toBe(3);
      expect(result.stderr).toContain("A password is required. No changes were made.");
      expect(await countRows(url, "ekklesia_core_user")).toBe(0);
    });

    it("fails clearly without a database, and refuses to migrate one itself", async () => {
      const missing = await runBootstrapCli(
        undefined,
        ["--email", "owner@example.test"],
        "whatever",
      );
      expect(missing.code).toBe(1);
      expect(missing.stderr).toContain("DATABASE_URL is required.");

      // A database that exists but was never migrated is a deployment step that has not happened,
      // and this command says so rather than quietly running migrations for a production operator.
      const unmigrated = await createDisposableDatabase("unmigrated");
      const result = await runBootstrapCli(
        unmigrated,
        ["--email", "owner@example.test"],
        ownerPassword,
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("INITIAL_OWNER_SCHEMA_UNAVAILABLE");

      const client = new Client({ connectionString: unmigrated });
      await client.connect();
      try {
        const tables = await safeQuery<{ count: string }>(
          client,
          `select count(*)::text from information_schema.tables where table_schema = 'public'`,
        );
        expect(Number(tables[0]?.count ?? "0")).toBe(0);
      } finally {
        await client.end().catch(() => undefined);
      }
    });

    it("refuses a piped password the policy refuses, and changes nothing (ADR 0101 §8)", async () => {
      const url = await freshInstallation("clirefused");
      const result = await runBootstrapCli(
        url,
        ["--email", "owner@example.test"],
        "passwordpassword",
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        "This password is commonly used. Choose another. No changes were made.",
      );
      expect(result.stderr).not.toContain("passwordpassword");
      expect(await countRows(url, "ekklesia_core_user")).toBe(0);
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(0);
    });

    it("never asks for a password for an Account it adopts, so it never judges one (ADR 0101 §8)", async () => {
      const url = await freshInstallation("cliadopt");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
      const identity = createIdentityDrizzleDatabase(url, {});
      try {
        await createBootstrapIdentityCreator(
          identity.db,
          NO_INSTALLATION_CONTEXT,
        )({ email, name: "Half Finished", password: ownerPassword });
      } finally {
        await identity.close();
      }
      // A password the policy would refuse is on standard input, and is never read.
      const result = await runBootstrapCli(url, ["--email", email], "short");
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("password was left unchanged");
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
    });

    it("checks the installation's configured domains (ADR 0101 §10)", async () => {
      const url = await freshInstallation("clidomains");
      // A base URL alone is enough: the command may run before the rest is configured (ADR 0035).
      const origins = { EKKLESIA_IDENTITY_BASE_URL: "http://gracechurch.example.test" };
      const refused = await runBootstrapCli(
        url,
        ["--email", "owner@example.test"],
        "GraceChurch2015!!",
        origins,
      );
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("This password is too easy to guess");
      expect(await countRows(url, "ekklesia_core_user")).toBe(0);
      // Without the origins, the same password has no domain to match.
      expect(
        (await runBootstrapCli(url, ["--email", "owner@example.test"], "GraceChurch2015!!")).code,
      ).toBe(0);
    });

    it("stops on an invalid origin before it asks for a password (ADR 0101 §10)", async () => {
      const url = await freshInstallation("cliorigin");
      const result = await runBootstrapCli(url, ["--email", "owner@example.test"], ownerPassword, {
        EKKLESIA_IDENTITY_BASE_URL: "not a url",
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("[BASE_URL_INVALID]");
      expect(result.stderr).toContain("No changes were made.");
      expect(result.stderr).not.toContain("not a url");
      expect(await countRows(url, "ekklesia_core_user")).toBe(0);
    });

    describe("with the breach check on (ADR 0101 §6)", () => {
      let range: RangeServer;
      beforeAll(async () => {
        range = await startRangeServer();
      });
      afterAll(async () => {
        await range.close();
      });
      const breachCheck = () => ({
        EKKLESIA_PASSWORD_BREACH_CHECK: range.base,
        NODE_EXTRA_CA_CERTS: range.caFile,
      });

      it("asks the range service only in its early check, never again at creation, and sends only a prefix", async () => {
        const url = await freshInstallation("clibreach");
        range.answer("healthy");
        range.requests.length = 0;
        const result = await runBootstrapCli(
          url,
          ["--email", "owner@example.test"],
          ownerPassword,
          breachCheck(),
        );
        expect(result.code).toBe(0);
        expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
        // One variant (the password is already NFKC), so one request, by the early check; the
        // creation reused its handoff. Only a 5-character prefix left the process.
        expect(range.requests).toHaveLength(1);
        expect(range.requests[0]).toMatch(/^\/range\/[0-9A-F]{5}$/u);
        expect(range.headers[0]?.["add-padding"]).toBe("true");
        expect(`${result.stdout}${result.stderr}`).not.toContain(range.requests[0]?.slice(7));
      });

      it("prints a degraded check once, and creates the owner on the local checks", async () => {
        const url = await freshInstallation("clidegraded");
        range.answer(503);
        range.requests.length = 0;
        const result = await runBootstrapCli(
          url,
          ["--email", "owner@example.test"],
          ownerPassword,
          breachCheck(),
        );
        range.answer("healthy");
        expect(result.code).toBe(0);
        expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
        expect(range.requests).toHaveLength(1);
        const notice =
          "The breach check couldn't be completed (invalid-response), so this password was checked against the local rules only.";
        expect(result.stderr.split(notice)).toHaveLength(2);
      });

      it("refuses a compromised password from a pipe, and changes nothing", async () => {
        const url = await freshInstallation("clicompromised");
        range.compromised.add("copper candle river stone");
        const result = await runBootstrapCli(
          url,
          ["--email", "owner@example.test"],
          "copper candle river stone",
          breachCheck(),
        );
        expect(result.code).toBe(1);
        expect(result.stderr).toContain(
          "This password has appeared in a data breach. Choose another. No changes were made.",
        );
        expect(result.stderr).not.toContain("copper candle");
        expect(await countRows(url, "ekklesia_core_user")).toBe(0);
      });

      it("creates the owner while the service is down, and exits promptly", async () => {
        const url = await freshInstallation("clidown");
        const started = performance.now();
        const result = await runBootstrapCli(
          url,
          ["--email", "owner@example.test"],
          ownerPassword,
          {
            EKKLESIA_PASSWORD_BREACH_CHECK: `https://127.0.0.1:${await closedPort()}`,
          },
        );
        expect(result.code).toBe(0);
        expect(result.stderr).toContain("The breach check couldn't be completed (unavailable)");
        expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
        // Bounded by the check's 2-second deadline, with a wide margin, and no idle socket left open.
        expect(performance.now() - started).toBeLessThan(20_000);
      });

      it("stops on a malformed setting before it asks for a password, never showing the value", async () => {
        const url = await freshInstallation("clisetting");
        const result = await runBootstrapCli(
          url,
          ["--email", "owner@example.test"],
          ownerPassword,
          {
            // Built from parts, so the file holds no credential-shaped address itself.
            EKKLESIA_PASSWORD_BREACH_CHECK: [
              "http://operator",
              "secret-value@range.example.test",
            ].join(":"),
          },
        );
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("[PASSWORD_BREACH_CHECK_INVALID]");
        expect(result.stderr).toContain("No changes were made.");
        expect(result.stderr).not.toMatch(/secret-value|operator|range\.example/u);
        expect(await countRows(url, "ekklesia_core_user")).toBe(0);
      });
    });

    it("on a completed bootstrap, says so before it asks for or judges any password (ADR 0101 §8)", async () => {
      const url = await freshInstallation("clicompleted");
      const first = `owner-${randomBytes(4).toString("hex")}@example.test`;
      expect((await runBootstrapCli(url, ["--email", first], ownerPassword)).code).toBe(0);

      // A new address, and a password the policy would refuse: it is never read or judged.
      const second = await runBootstrapCli(
        url,
        ["--email", `second-${randomBytes(4).toString("hex")}@example.test`],
        "passwordpassword",
      );
      expect(second.code).toBe(1);
      expect(second.stderr).toContain("INITIAL_OWNER_ALREADY_COMPLETED");
      expect(second.stderr).not.toContain("commonly used");
      expect(await countRows(url, "ekklesia_core_user")).toBe(1);
    });

    it("refuses a second run at the command level too", async () => {
      const url = await freshInstallation("clirerun");
      const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
      expect((await runBootstrapCli(url, ["--email", email], ownerPassword)).code).toBe(0);

      const second = await runBootstrapCli(url, ["--email", email], "a different password");
      expect(second.code).toBe(1);
      expect(second.stderr).toContain("INITIAL_OWNER_ALREADY_COMPLETED");
      expect(second.stderr).not.toContain("a different password");
      expect(await countRows(url, "ekklesia_core_platform_owner")).toBe(1);
    });
  });
});

describe.sequential("initial platform-owner bootstrap and email verification", () => {
  /**
   * The trusted-bootstrap verification exception (ADR 0038).
   *
   * A verified address became a precondition for holding a session in Phase 7C Pass 2. The initial
   * owner is created on a freshly provisioned server, by an operator holding the database
   * credentials, at a moment when SMTP may not exist — so requiring an email round trip here would
   * produce a working installation nobody can ever sign in to. These scenarios exist to prove that
   * the exception is real, that it is narrow, and that mail remains genuinely absent throughout.
   */
  it("creates the owner already verified, proven in the database and in the browser", async () => {
    const url = await freshInstallation("verifiedowner");
    const email = `owner-${randomBytes(4).toString("hex")}@example.test`;

    const bootstrap = bootstrapAgainst(url);
    try {
      await bootstrap.run(email);
    } finally {
      await bootstrap.close();
    }

    // Database state: the exact column Better Auth's own verification endpoint writes, so the row
    // is indistinguishable from one that verified normally.
    expect(await emailVerifiedFlag(url, email)).toBe(true);

    // ...and the browser-facing consequence, which is the only thing that actually matters.
    const api = await startApiWithoutSignup(url);
    try {
      const origin = apiOrigin(api);
      const session = await signIn(origin, email, ownerPassword);
      expect(session.response.status).toBe(200);
      expect(session.cookiePair).toBeDefined();
    } finally {
      await api.shutdown();
    }
  });

  it("needs no outbound email configured, at bootstrap or at sign-in", async () => {
    const url = await freshInstallation("nomailowner");
    const email = `owner-${randomBytes(4).toString("hex")}@example.test`;

    const bootstrap = bootstrapAgainst(url);
    try {
      // No SMTP host, no relay, no network: `createBootstrapIdentityCreator` constructs its own
      // Better Auth instance with no `emailVerification` configuration at all.
      await bootstrap.run(email);
    } finally {
      await bootstrap.close();
    }

    const api = await startApiWithoutSignup(url);
    try {
      // The API this suite starts configures no mail either, so nothing in this scenario could have
      // sent or received a message.
      expect(ownerApiConfig(url).mail).toBeUndefined();
      expect((await signIn(apiOrigin(api), email, ownerPassword)).response.status).toBe(200);
    } finally {
      await api.shutdown();
    }
  });

  it("marks an adopted identity verified too, so bootstrap never yields an owner who cannot sign in", async () => {
    const url = await freshInstallation("adoptverified");
    const email = `owner-${randomBytes(4).toString("hex")}@example.test`;

    // An identity that exists before bootstrap runs — created here through the same trusted creator,
    // which always writes `emailVerified: false`.
    const first = bootstrapAgainst(url);
    try {
      await first.run(email);
    } finally {
      await first.close();
    }
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      await safeQuery(client, 'update "ekklesia_core_user" set "email_verified" = false');
      await safeQuery(client, 'delete from "ekklesia_core_platform_owner_bootstrap"');
      await safeQuery(client, 'delete from "ekklesia_core_platform_owner"');
    } finally {
      await client.end().catch(() => undefined);
    }
    expect(await emailVerifiedFlag(url, email)).toBe(false);

    const second = bootstrapAgainst(url);
    let adopted: Awaited<ReturnType<typeof createInitialPlatformOwner>>;
    try {
      adopted = await second.run(email);
    } finally {
      await second.close();
    }

    expect(adopted.identity).toBe("adopted");
    expect(await emailVerifiedFlag(url, email)).toBe(true);
  });

  it("verifies only the owner, leaving every other account subject to the normal policy", async () => {
    const url = await freshInstallation("narrowexception");
    const ownerEmail = `owner-${randomBytes(4).toString("hex")}@example.test`;
    const otherEmail = `member-${randomBytes(4).toString("hex")}@example.test`;

    const bootstrap = bootstrapAgainst(url);
    try {
      await bootstrap.run(ownerEmail);
      // A second identity created through the identical trusted creator, but never bootstrapped.
      const identity = createIdentityDrizzleDatabase(url, {});
      try {
        await createBootstrapIdentityCreator(
          identity.db,
          NO_INSTALLATION_CONTEXT,
        )({
          email: otherEmail,
          name: "Ordinary Member",
          password: ownerPassword,
        });
      } finally {
        await identity.close().catch(() => undefined);
      }
    } finally {
      await bootstrap.close();
    }

    expect(await emailVerifiedFlag(url, ownerEmail)).toBe(true);
    expect(await emailVerifiedFlag(url, otherEmail)).toBe(false);

    const api = await startApiWithoutSignup(url);
    try {
      const origin = apiOrigin(api);
      expect((await signIn(origin, ownerEmail, ownerPassword)).response.status).toBe(200);
      // The exception did not widen: an ordinary account still has to verify, and on this
      // mail-less installation it simply cannot sign in yet.
      const refused = await signIn(origin, otherEmail, ownerPassword);
      expect(refused.response.status).toBe(403);
      expect(await refused.response.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
      expect(refused.cookiePair).toBeUndefined();
    } finally {
      await api.shutdown();
    }
  });
});
