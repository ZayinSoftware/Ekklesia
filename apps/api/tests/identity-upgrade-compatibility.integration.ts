import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Client, type QueryResultRow } from "pg";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/**
 * Upgrade compatibility, against real PostgreSQL and the real API.
 *
 * The rows below are exactly what the previously installed Better Auth (1.6.23) wrote for an account:
 * a `user` row, a `credential` sign-in method holding a 1.6.23 password hash, a session row, and a
 * password-reset verification row. The hashes, the signed session cookie, and the verification
 * token come from `core/tests/fixtures/better-auth-1.6.23-artifacts.json`, which 1.6.23's own
 * functions produced (see its `_provenance`). Each scenario then drives the installed release
 * through Ekklesia's own API: an upgrade must never sign people out, lock them out, or strand a
 * link they already received.
 */
interface LegacyArtifacts {
  readonly secret: string;
  readonly passwords: Readonly<
    Record<"long" | "short", { readonly password: string; readonly hash: string }>
  >;
  readonly sessionToken: string;
  readonly signedSessionCookieValue: string;
  readonly verificationJwt: string;
}

// ADR 0084: migrations run as the owner role and the API as the runtime role. The legacy rows are
// ordinary data in Better Auth 1.6.23's shape, which the runtime role writes like any other row.
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const fixturePath = path.join(
  repositoryRoot,
  "core",
  "tests",
  "fixtures",
  "better-auth-1.6.23-artifacts.json",
);
const dashboardOrigin = "http://dashboard.localhost:5173";
/** The development (HTTP) session cookie name, identical under 1.6.23 and the installed release. */
const sessionCookieName = "better-auth.session_token";
const trackedDatabases = new Set<string>();
const openResources: Array<() => Promise<void>> = [];
let databaseCounter = 0;

class IntegrationHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

async function legacy(): Promise<LegacyArtifacts> {
  return JSON.parse(await readFile(fixturePath, "utf8")) as LegacyArtifacts;
}

async function withClient<T>(url: string, use: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function query<T extends QueryResultRow>(
  url: string,
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  try {
    return await withClient(url, async (client) => (await client.query<T>(text, [...values])).rows);
  } catch {
    // Never rethrows the driver error: it can carry SQL, a connection string, and a host.
    throw new IntegrationHarnessError("An integration database statement failed.");
  }
}

async function freshMigratedDatabase(): Promise<string> {
  databaseCounter += 1;
  const name = `ekk_upgrade_${databaseCounter}_${randomBytes(4).toString("hex")}`;
  trackedDatabases.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-upgrade-no-modules-"));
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

interface LegacyAccount {
  readonly id: string;
  readonly email: string;
}

/** Writes an account exactly as Better Auth 1.6.23 stored it: a user row, plus a `credential`
 * sign-in method whose `account_id` is the user id and whose `password` is a 1.6.23 hash. */
async function insertLegacyAccount(
  url: string,
  input: { readonly email: string; readonly hash: string; readonly verified: boolean },
): Promise<LegacyAccount> {
  const id = randomBytes(16).toString("hex");
  await query(
    url,
    `insert into ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
     values ($1, $2, $3, $4, now(), now())`,
    [id, "Legacy Person", input.email, input.verified],
  );
  await query(
    url,
    `insert into ekklesia_core_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
     values ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomBytes(16).toString("hex"), id, input.hash],
  );
  return { email: input.email, id };
}

async function insertLegacySession(url: string, userId: string, token: string): Promise<void> {
  await query(
    url,
    `insert into ekklesia_core_session (id, expires_at, token, created_at, updated_at, user_id)
     values ($1, now() + interval '7 days', $2, now(), now(), $3)`,
    [randomBytes(16).toString("hex"), token, userId],
  );
}

interface Installation {
  readonly url: string;
  readonly origin: string;
  readonly api: RunningApi;
}

async function installation(): Promise<Installation> {
  const { secret } = await legacy();
  const url = await freshMigratedDatabase();
  const port = await reservePort();
  const origin = `http://127.0.0.1:${port}`;
  const config = createApiRuntimeConfig(
    {
      databaseUrl: url,
      moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
      host: "127.0.0.1",
      identity: {
        baseUrl: origin,
        dashboardOrigin,
        publicSignupEnabled: false,
        // The secret 1.6.23 signed the fixture's cookie and verification token with: an upgraded
        // installation keeps its own secret, and so does this one.
        secret,
        trustedOrigins: [dashboardOrigin],
      },
      port,
    },
    { environment: "development" },
  );
  const api = await startApi(config, { rateLimitOverride: { max: 1000, window: 1 } });
  openResources.push(async () => {
    await api.shutdown().catch(() => undefined);
  });
  return { api, origin, url };
}

async function post(origin: string, route: string, body: unknown, cookie?: string) {
  return await fetch(`${origin}${route}`, {
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      origin: dashboardOrigin,
      ...(cookie ? { cookie } : {}),
    },
    method: "POST",
    redirect: "manual",
  });
}

async function principal(origin: string, cookie?: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${origin}/api/v1/principal`, {
    headers: cookie ? { cookie } : {},
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

afterEach(async () => {
  for (const close of openResources.splice(0).reverse()) {
    await close().catch(() => undefined);
  }
});

afterAll(async () => {
  for (const name of trackedDatabases) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

describe("accounts created under Better Auth 1.6.23 keep working after the upgrade", () => {
  it("signs in with a 1.6.23 password, including an 8-character one", async () => {
    const { passwords } = await legacy();
    const { origin, url } = await installation();
    for (const { password, hash } of Object.values(passwords)) {
      const email = `legacy-${randomUUID()}@example.test`;
      await insertLegacyAccount(url, { email, hash, verified: true });
      const accepted = await post(origin, "/api/auth/sign-in/email", { email, password });
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get("set-cookie")).toContain(`${sessionCookieName}=`);
      const refused = await post(origin, "/api/auth/sign-in/email", {
        email,
        password: `${password}x`,
      });
      expect(refused.status).toBe(401);
    }
  });

  it("keeps a session cookie issued by 1.6.23 signed in, and signs it out", async () => {
    const artifacts = await legacy();
    const { origin, url } = await installation();
    const account = await insertLegacyAccount(url, {
      email: `legacy-${randomUUID()}@example.test`,
      hash: artifacts.passwords.long.hash,
      verified: true,
    });
    await insertLegacySession(url, account.id, artifacts.sessionToken);
    const cookie = `${sessionCookieName}=${artifacts.signedSessionCookieValue}`;

    expect(await principal(origin, cookie)).toEqual({ kind: "authenticated", userId: account.id });

    const signedOut = await post(origin, "/api/auth/sign-out", {}, cookie);
    expect(signedOut.status).toBe(200);
    expect(await principal(origin, cookie)).toEqual({ kind: "anonymous" });
    expect(
      await query(url, "select 1 from ekklesia_core_session where token = $1", [
        artifacts.sessionToken,
      ]),
    ).toEqual([]);
  });

  it("completes a password reset from a link issued by 1.6.23, once, until it expires, and revokes that person's sessions", async () => {
    const artifacts = await legacy();
    const { origin, url } = await installation();
    const email = `legacy-${randomUUID()}@example.test`;
    const account = await insertLegacyAccount(url, {
      email,
      hash: artifacts.passwords.long.hash,
      verified: true,
    });
    await insertLegacySession(url, account.id, artifacts.sessionToken);
    const resetToken = randomBytes(12).toString("hex");
    const expiredToken = randomBytes(12).toString("hex");
    // 1.6.23's own storage for a reset link: identifier `reset-password:<token>`, value = user id.
    // The installed release stores a new one hashed (ADR 0121) and still finds one stored this way.
    for (const [token, expires] of [
      [resetToken, "now() + interval '1 hour'"],
      [expiredToken, "now() - interval '1 minute'"],
    ] as const) {
      await query(
        url,
        `insert into ekklesia_core_verification (id, identifier, value, expires_at, created_at, updated_at)
         values ($1, $2, $3, ${expires}, now(), now())`,
        [randomBytes(16).toString("hex"), `reset-password:${token}`, account.id],
      );
    }
    const newPassword = "an entirely new passphrase after the upgrade";

    const expired = await post(origin, "/api/auth/reset-password", {
      newPassword,
      token: expiredToken,
    });
    expect(expired.status).toBe(400);
    expect(await expired.json()).toMatchObject({ code: "INVALID_TOKEN" });

    const reset = await post(origin, "/api/auth/reset-password", {
      newPassword,
      token: resetToken,
    });
    expect(reset.status).toBe(200);
    const replay = await post(origin, "/api/auth/reset-password", {
      newPassword: "and yet another passphrase after the upgrade",
      token: resetToken,
    });
    expect(replay.status).toBe(400);
    expect(
      await query(url, "select 1 from ekklesia_core_verification where identifier = $1", [
        `reset-password:${resetToken}`,
      ]),
    ).toEqual([]);

    expect(
      (
        await post(origin, "/api/auth/sign-in/email", {
          email,
          password: artifacts.passwords.long.password,
        })
      ).status,
    ).toBe(401);
    expect(
      (await post(origin, "/api/auth/sign-in/email", { email, password: newPassword })).status,
    ).toBe(200);
    expect(
      await principal(origin, `${sessionCookieName}=${artifacts.signedSessionCookieValue}`),
    ).toEqual({ kind: "anonymous" });
  });

  it("verifies an address from a link issued by 1.6.23, after which that person can sign in", async () => {
    const artifacts = await legacy();
    const { origin, url } = await installation();
    const email = "legacy-unverified@example.test";
    await insertLegacyAccount(url, { email, hash: artifacts.passwords.long.hash, verified: false });

    const beforeVerification = await post(origin, "/api/auth/sign-in/email", {
      email,
      password: artifacts.passwords.long.password,
    });
    expect(beforeVerification.status).toBe(403);

    const verified = await fetch(
      `${origin}/api/auth/verify-email?token=${encodeURIComponent(artifacts.verificationJwt)}`,
      { redirect: "manual" },
    );
    expect(verified.status).toBeLessThan(400);
    expect(
      await query<{ email_verified: boolean }>(
        url,
        "select email_verified from ekklesia_core_user where email = $1",
        [email],
      ),
    ).toEqual([{ email_verified: true }]);

    const afterVerification = await post(origin, "/api/auth/sign-in/email", {
      email,
      password: artifacts.passwords.long.password,
    });
    expect(afterVerification.status).toBe(200);
  });
});

/**
 * Regression test for #159. Up to 1.7.18, when the second query of a session lookup failed (Better
 * Auth's "fallback join" for the session's user), `@better-auth/core` also printed the raw database
 * error with a bare `console.error`. That bypassed the sanitized logger Ekklesia installs. With
 * Drizzle, that error's message is `Failed query: <SQL> params: <bound values>`.
 *
 * Every value here is a harmless, recognizable probe. The test makes the join's query fail, then
 * requires that nothing written through `console` during the request contains the SQL or any probe
 * value. It also requires that Ekklesia's own sanitized message did appear, which proves the failure
 * path really ran rather than the test passing on a request that never reached it.
 */
describe("a failed session lookup never prints raw SQL or bound values (#159)", () => {
  const probeUserId = "probe-user-id-for-159-not-a-secret";
  const probeEmail = "probe-159@example.test";
  const probeSessionToken = "ProbeSessionToken159NotASecretAbCdEf";
  const sanitizedIdentityMessage = "[identity] Better Auth reported an error.";
  const consoleMethods = ["debug", "error", "info", "log", "trace", "warn"] as const;

  it("reports only the sanitized message when the fallback join query fails", async () => {
    const { secret } = await legacy();
    const { origin, url } = await installation();
    await query(
      url,
      `insert into ekklesia_core_user (id, name, email, email_verified, created_at, updated_at)
       values ($1, 'Probe Person', $2, true, now(), now())`,
      [probeUserId, probeEmail],
    );
    await insertLegacySession(url, probeUserId, probeSessionToken);
    // The session row is still found by token. The join's second query, for the user by id, then
    // fails because its table is gone. That is exactly the path #159 is about.
    // Renaming a table is DDL, the owner role's alone (ADR 0084); the API stays the runtime role.
    await query(
      ownerUrlFor(url),
      "alter table ekklesia_core_user rename to ekklesia_core_user_moved_for_159",
    );
    const signature = createHmac("sha256", secret).update(probeSessionToken).digest("base64");
    const cookie = `${sessionCookieName}=${encodeURIComponent(`${probeSessionToken}.${signature}`)}`;

    const captured: string[] = [];
    const spies = consoleMethods.map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        captured.push(args.map((arg) => inspect(arg, { depth: 6 })).join(" "));
      }),
    );
    let response: Response;
    let body: string;
    try {
      response = await fetch(`${origin}/api/v1/principal`, { headers: { cookie } });
      body = await response.text();
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }

    expect(response.status).not.toBe(200);
    expect(captured.some((line) => line.includes(sanitizedIdentityMessage))).toBe(true);
    for (const forbidden of [
      "Failed query",
      "params:",
      "ekklesia_core_user",
      "select ",
      probeUserId,
      probeSessionToken,
      probeEmail,
    ]) {
      expect(
        captured.filter((line) => line.includes(forbidden)),
        forbidden,
      ).toEqual([]);
      expect(body.includes(forbidden), `response body: ${forbidden}`).toBe(false);
    }
  });
});
