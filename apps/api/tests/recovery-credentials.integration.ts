import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { endEverySession, invalidateEveryPassword } from "@ekklesia/core/account";
import {
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
} from "@ekklesia/core/identity";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Client, type QueryResultRow } from "pg";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  provisionDatabaseRoles,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/**
 * Compromise recovery's credential steps (ADR 0102 §15, slice S12) as the real API sees them, on
 * PostgreSQL, with Better Auth's real endpoints and a real SMTP server:
 *
 * - a session the operator's `accounts:end-every-session` ended is refused on its very next request,
 *   while the API keeps running (no cookie cache holds it);
 * - a cookie signed under the identity secret a recovery replaced is refused once the API restarts
 *   with the new one, and, as the control, the same cookie is accepted again under the old secret;
 * - after `accounts:invalidate-passwords`, the old password is refused, a reset link sent before it
 *   no longer works, and the ordinary reset sets a new password that signs in.
 *
 * The commands' own database behaviour is `core/tests/account-recovery.integration.ts`.
 */
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

const dashboardOrigin = "http://dashboard.localhost:5173";
const firstSecret = "recovery-first-secret-0123456789abcdefghij";
const replacedSecret = "recovery-replaced-secret-9876543210zyxwvut";
const password = "correct horse battery staple";
const strong = "tangerine bicycle lantern";
const browser = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";
const recovery = { actor: { kind: "operator" }, reason: "recovery" } as const;

const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

class IntegrationHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

async function query<T extends QueryResultRow>(
  url: string,
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(text, [...values])).rows;
  } catch {
    // Never rethrows the driver error: it can carry SQL, a connection string, and a host.
    throw new IntegrationHarnessError("An integration database statement failed.");
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** As the operator's command: the owner role, one connection, closed after. */
async function asOperator<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: ownerUrlFor(url) });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function freshInstallation(label: string): Promise<string> {
  databaseCounter += 1;
  const name =
    `ekk_recovery_${label}_${databaseCounter}_${randomBytes(4).toString("hex")}`.toLowerCase();
  await query(adminDatabaseUrl(), `create database "${name}"`);
  await provisionDatabaseRoles(name, []);
  trackedDatabases.add(name);
  const url = restrictedDatabaseFor(name).runtimeUrl;
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-recovery-no-modules-"));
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
      privileges: privilegesFor(url, []),
    });
    await assertRestrictedRuntime(url);
  } finally {
    await rm(emptyModules, { force: true, recursive: true });
  }
  return url;
}

const openResources: Array<() => Promise<void>> = [];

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

async function startMailServer(): Promise<{ readonly delivered: string[]; readonly port: number }> {
  const delivered: string[] = [];
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    onData(stream, _session, callback) {
      let data = "";
      stream.on("data", (chunk: Buffer) => {
        data += chunk.toString("utf8");
      });
      stream.on("end", () => {
        delivered.push(data);
        callback();
      });
    },
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  openResources.push(
    async () => await new Promise<void>((resolve) => server.close(() => resolve())),
  );
  return { delivered, port: (server.server.address() as AddressInfo).port };
}

interface Api {
  readonly origin: string;
  readonly delivered: string[];
  stop(): Promise<void>;
}

/** The API on `url`, signing its cookies with `secret`, as an installation started with it. */
async function startOn(url: string, secret: string): Promise<Api> {
  const mail = await startMailServer();
  const apiPort = await reservePort();
  const origin = `http://127.0.0.1:${apiPort}`;
  const config = createApiRuntimeConfig(
    {
      databaseUrl: url,
      moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
      host: "127.0.0.1",
      identity: {
        baseUrl: origin,
        dashboardOrigin,
        publicSignupEnabled: false,
        secret,
        trustedOrigins: [dashboardOrigin],
      },
      mail: {
        fromAddress: "ekklesia@example.test",
        fromName: "Ekklesia",
        host: "127.0.0.1",
        port: String(mail.port),
        security: "plaintext",
      },
      port: apiPort,
    },
    { environment: "development" },
  );
  const api: RunningApi = await startApi(config, { rateLimitOverride: { max: 1000, window: 1 } });
  let stopped = false;
  const stop = async () => {
    if (!stopped) {
      stopped = true;
      await api.shutdown();
    }
  };
  openResources.push(stop);
  return { delivered: mail.delivered, origin, stop };
}

async function createMember(url: string, email: string): Promise<void> {
  const identity = createIdentityDrizzleDatabase(url, {});
  try {
    await createBootstrapIdentityCreator(
      identity.db,
      NO_INSTALLATION_CONTEXT,
    )({
      email,
      name: "Pat Smith",
      password,
    });
  } finally {
    await identity.close().catch(() => undefined);
  }
  await query(url, "update ekklesia_core_user set email_verified = true where email = $1", [email]);
}

async function post(api: Api, pathname: string, body: unknown): Promise<Response> {
  return await fetch(`${api.origin}${pathname}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: dashboardOrigin, "user-agent": browser },
    method: "POST",
    redirect: "manual",
  });
}

async function signIn(api: Api, email: string, secret = password): Promise<string> {
  const response = await post(api, "/api/auth/sign-in/email", { email, password: secret });
  expect(response.status, "sign-in").toBe(200);
  const cookie = response.headers.get("set-cookie")?.split(",")[0]?.split(";")[0]?.trim();
  if (cookie === undefined) {
    throw new IntegrationHarnessError("No session cookie was set.");
  }
  return cookie;
}

async function principal(api: Api, cookie: string): Promise<string> {
  const response = await fetch(`${api.origin}/api/v1/principal`, {
    headers: { cookie, origin: dashboardOrigin },
  });
  return ((await response.json()) as { kind: string }).kind;
}

async function resetToken(api: Api, email: string): Promise<string> {
  api.delivered.length = 0;
  const response = await post(api, "/api/auth/request-password-reset", {
    email,
    redirectTo: `${dashboardOrigin}/reset-password`,
  });
  expect(response.status).toBe(200);
  const deadline = Date.now() + 10_000;
  while (api.delivered.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const decoded = (api.delivered.at(-1) ?? "")
    .replaceAll("=\r\n", "")
    .replaceAll("=\n", "")
    .replaceAll(/=([0-9A-F]{2})/gu, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  const link = decoded.match(/https?:\/\/[^\s"<>]+\/reset-password\/[^\s"<>?]+/u)?.[0];
  if (link === undefined) {
    throw new IntegrationHarnessError("No reset link was delivered.");
  }
  return decodeURIComponent(link.split("/reset-password/")[1] ?? "");
}

describe.sequential("compromise recovery's credential steps, as the API sees them (ADR 0102 §15)", () => {
  it("refuses an ended session at once, and a cookie signed under a replaced identity secret", async () => {
    const url = await freshInstallation("sessions");
    const email = "pat.smith@example.test";
    await createMember(url, email);

    const first = await startOn(url, firstSecret);
    const beforeRecovery = await signIn(first, email);
    expect(await principal(first, beforeRecovery)).toBe("authenticated");
    await first.stop();

    // The recovery replaced the identity secret: the old cookie's session row still exists, and is
    // still refused, because its signature no longer verifies.
    const replaced = await startOn(url, replacedSecret);
    expect(await principal(replaced, beforeRecovery)).toBe("anonymous");
    const afterRecovery = await signIn(replaced, email);
    expect(await principal(replaced, afterRecovery)).toBe("authenticated");
    await replaced.stop();

    // The control: under the old secret the same cookie is accepted, so the secret alone refused it.
    const old = await startOn(url, firstSecret);
    expect(await principal(old, beforeRecovery)).toBe("authenticated");
    expect(await principal(old, afterRecovery)).toBe("anonymous");

    // Ending every session refuses the cookie on its next request, with the API still running.
    expect(
      await asOperator(url, async (client) => await endEverySession(client, recovery)),
    ).toEqual({ accounts: 1, sessions: 2, verifications: 0 });
    expect(await principal(old, beforeRecovery)).toBe("anonymous");
    // Signing in again works: nothing but the sessions ended.
    expect(await principal(old, await signIn(old, email))).toBe("authenticated");
  });

  it("refuses the old password and an earlier reset link after invalidation, and the ordinary reset still works", async () => {
    const url = await freshInstallation("passwords");
    const email = "sam.lee@example.test";
    await createMember(url, email);
    const api = await startOn(url, firstSecret);
    const cookie = await signIn(api, email);
    const earlierLink = await resetToken(api, email);

    expect(
      await asOperator(url, async (client) => await invalidateEveryPassword(client, recovery)),
    ).toEqual({ accounts: 1, credentials: 1, sessions: 1, verifications: 1 });

    expect(await principal(api, cookie)).toBe("anonymous");
    const refused = await post(api, "/api/auth/sign-in/email", { email, password });
    expect(refused.status).toBe(401);
    const stale = await post(api, "/api/auth/reset-password", {
      newPassword: strong,
      token: earlierLink,
    });
    expect(stale.status).toBe(400);

    const token = await resetToken(api, email);
    const reset = await post(api, "/api/auth/reset-password", { newPassword: strong, token });
    expect(reset.status).toBe(200);
    expect(await principal(api, await signIn(api, email, strong))).toBe("authenticated");
  });
});
