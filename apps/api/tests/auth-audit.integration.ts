import { createHmac, randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEkklesiaUserId, parsePermissionId, SYSTEM_ACTOR } from "@ekklesia/contracts";
import { deactivateAccount, reactivateAccount } from "@ekklesia/core/account";
import { verifySecurityAudit } from "@ekklesia/core/audit";
import {
  bootstrapPlatformOwner,
  CORE_PERMISSION_DECLARATIONS,
  createAuthorizationDrizzleDatabase,
  createAuthorizationStore,
  createPermissionRegistry,
  createRoleStore,
} from "@ekklesia/core/authorization";
import {
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
} from "@ekklesia/core/identity";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Client, Pool, type QueryResultRow } from "pg";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import { installedPrefixes } from "./support/installed-modules.js";
import {
  adminDatabaseUrl,
  adminUrlFor,
  assertRestrictedRuntime,
  dropRestrictedDatabase,
  moduleUrlFor,
  ownerUrlFor,
  privilegesFor,
  provisionDatabaseRoles,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/** The password policy's installation context (ADR 0101 §10), stated explicitly: none configured. */
const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

/**
 * The security audit's authentication records, end to end (ADR 0080 slice 2; Stage 2 implementation
 * plan, task 9): a disposable PostgreSQL, the real HTTP transport, Better Auth's real endpoints, and a
 * real in-process SMTP server whose delivered links are followed. Every assertion reads the audit
 * store itself.
 *
 * Table records (a session, a password, a verified flag, a reset request) are written by the capture
 * triggers in Better Auth's own transaction. Boundary records (a failed sign-in, a sign-out, a refused
 * token, a refused grant change) are written after the response, so the tests wait for them.
 */
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

const dashboardOrigin = "http://dashboard.localhost:5173";
const integrationSecret = "integration-test-secret-0123456789abcdefgh";
const password = "correct horse battery staple";
const replacementPassword = "an entirely different passphrase";
const browser = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";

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

function databaseUrl(name: string): string {
  // The runtime role's URL (ADR 0084): the API under test connects as it.
  return restrictedDatabaseFor(name).runtimeUrl;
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

async function freshInstallation(label: string, modulesDirectory?: string): Promise<string> {
  databaseCounter += 1;
  const name =
    `ekk_authaudit_${label}_${databaseCounter}_${randomBytes(4).toString("hex")}`.toLowerCase();
  await query(baseDatabaseUrl(), `create database "${name}"`);
  // Each installed module gets a login, and its tables, by its prefix (ADR 0153).
  const prefixes = modulesDirectory === undefined ? [] : await installedPrefixes(modulesDirectory);
  await provisionDatabaseRoles(name, prefixes);
  trackedDatabases.add(name);
  const url = databaseUrl(name);
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-authaudit-no-modules-"));
  try {
    const aggregate = await discoverAllMigrations({
      coreMigrationsDirectory,
      moduleDiscovery:
        modulesDirectory === undefined
          ? { moduleSdkVersion: "0.1.0", modulesDirectory: emptyModules, platformVersion: "0.1.0" }
          : {
              moduleSdkVersion: "0.2.15",
              modulesDirectory,
              modulesDirectoryRequired: true,
              platformVersion: "0.2.15",
            },
    });
    await applyModuleMigrations({
      aggregate,
      database: createPostgresMigrationDatabase(ownerUrlFor(url)),
      privileges: privilegesFor(url, prefixes),
    });
    await assertRestrictedRuntime(url);
  } finally {
    await rm(emptyModules, { force: true, recursive: true });
  }
  return url;
}

/** The built template module, installed as an operator would (ADR 0048), borrowing the workspace's
 * dependencies where an installed package bundles its own (ADR 0049). */
async function templateModulesDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-authaudit-modules-"));
  openResources.push(async () => await rm(directory, { force: true, recursive: true }));
  const template = path.join(repositoryRoot, "templates", "module");
  await mkdir(path.join(directory, "example"), { recursive: true });
  for (const entry of ["package.json", "ekklesia.module.json", "drizzle", "dist"]) {
    await cp(path.join(template, entry), path.join(directory, "example", entry), {
      recursive: true,
    });
  }
  await symlink(
    path.join(template, "node_modules"),
    path.join(directory, "example", "node_modules"),
  );
  return directory;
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

interface Mail {
  readonly delivered: string[];
}

async function startMailServer(): Promise<Mail & { readonly port: number }> {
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

interface Installation {
  readonly url: string;
  readonly api: RunningApi;
  readonly origin: string;
  readonly mail: Mail;
  readonly createIdentity: (email: string) => Promise<void>;
}

async function installation(
  label: string,
  options: { readonly productionRateLimits?: boolean; readonly modulesDirectory?: string } = {},
): Promise<Installation> {
  const url = await freshInstallation(label, options.modulesDirectory);
  const mail = await startMailServer();
  const identity = createIdentityDrizzleDatabase(url, {});
  openResources.push(async () => {
    await identity.close().catch(() => undefined);
  });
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
        secret: integrationSecret,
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
  // Production composition sets no override, so Better Auth's own limits apply exactly as shipped.
  const api = await startApi(config, {
    ...(options.productionRateLimits === true
      ? {}
      : { rateLimitOverride: { max: 1000, window: 1 } }),
    ...(options.modulesDirectory === undefined
      ? {}
      : { configuredModulesDirectory: options.modulesDirectory }),
  });
  openResources.push(async () => {
    await api.shutdown().catch(() => undefined);
  });
  const create = createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT);
  return {
    api,
    createIdentity: async (email) => {
      await create({ email, name: "Member", password });
    },
    mail,
    origin,
    url,
  };
}

async function post(
  install: Installation,
  pathname: string,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Promise<Response> {
  return await fetch(`${install.origin}${pathname}`, {
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      origin: dashboardOrigin,
      "user-agent": browser,
      ...headers,
    },
    method: "POST",
    redirect: "manual",
  });
}

async function signIn(
  install: Installation,
  email: string,
  secret = password,
): Promise<{ readonly response: Response; readonly cookie: string | undefined }> {
  const response = await post(install, "/api/auth/sign-in/email", { email, password: secret });
  const setCookie = response.headers.get("set-cookie");
  return {
    cookie: setCookie === null ? undefined : setCookie.split(",")[0]?.split(";")[0]?.trim(),
    response,
  };
}

function extractLink(message: string | undefined, contains: string): URL {
  const decoded = (message ?? "")
    .replaceAll("=\r\n", "")
    .replaceAll("=\n", "")
    .replaceAll(/=([0-9A-F]{2})/gu, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  const match = decoded.match(/https?:\/\/[^\s"<>]+/gu)?.find((url) => url.includes(contains));
  if (!match) {
    throw new IntegrationHarnessError(`No ${contains} link was delivered.`);
  }
  return new URL(match);
}

/** Verifies the address through the real emailed link, so a sign-in can succeed. */
async function verifiedAccount(install: Installation, email: string): Promise<string> {
  await install.createIdentity(email);
  await signIn(install, email);
  await fetch(extractLink(install.mail.delivered.at(-1), "/verify-email"), { redirect: "manual" });
  install.mail.delivered.length = 0;
  return accountId(install, email);
}

async function accountId(install: Installation, email: string): Promise<string> {
  const [row] = await query<{ id: string }>(
    install.url,
    "select id from ekklesia_core_user where email = $1",
    [email.toLowerCase()],
  );
  if (row === undefined) {
    throw new IntegrationHarnessError("The account was not created.");
  }
  return row.id;
}

interface Stored {
  readonly action: string;
  readonly outcome: string;
  readonly reason_code: string | null;
  readonly actor_kind: string;
  readonly actor_id: string | null;
  readonly actor_session_id: string | null;
  readonly target_id: string | null;
  readonly subject_account_id: string | null;
  readonly correlation_id: string | null;
  readonly client_network: string | null;
  readonly client_kind: string | null;
  readonly metadata: Record<string, unknown>;
}

async function stored(install: Installation, action?: string): Promise<Stored[]> {
  return query<Stored>(
    install.url,
    `select action, outcome, reason_code, actor_kind, actor_id, actor_session_id, target_id,
            subject_account_id, correlation_id, client_network::text as client_network, client_kind,
            metadata
       from ekklesia_core_security_audit
      where $1::text is null or action = $1
      order by position`,
    [action ?? null],
  );
}

/** Every stored record as text, for searching for something that must never be there. */
async function everything(install: Installation): Promise<string> {
  const [row] = await query<{ text: string }>(
    install.url,
    "select coalesce(string_agg(to_jsonb(a)::text, E'\\n'), '') as text from ekklesia_core_security_audit a",
  );
  return row?.text ?? "";
}

/** Boundary records arrive after the response; waits, bounded, for `count` of `action`. */
async function eventually(install: Installation, action: string, count: number): Promise<Stored[]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const found = await stored(install, action);
    if (found.length >= count || Date.now() > deadline) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

async function timed(work: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await work();
  return performance.now() - started;
}

describe("sign-in", () => {
  it("records a successful sign-in exactly once, from the session row, with its session id and client", async () => {
    const install = await installation("signin");
    const id = await verifiedAccount(install, "member@example.org");
    const { response, cookie } = await signIn(install, "member@example.org");
    expect(response.status).toBe(200);
    expect(cookie).toBeDefined();

    const [session] = await query<{
      id: string;
      token: string;
      ip_address: string | null;
      user_agent: string | null;
    }>(
      install.url,
      "select id, token, ip_address, user_agent from ekklesia_core_session where user_id = $1",
      [id],
    );
    // The row keeps only the network and the browser family (ADR 0081 §1), and the record, which its
    // trigger makes from the row, still names the same two.
    expect(session).toMatchObject({
      ip_address: "127.0.0.0/24",
      user_agent: "Firefox on Linux",
    });
    expect(await stored(install, "auth.signin")).toEqual([
      expect.objectContaining({
        actor_id: id,
        actor_kind: "account",
        actor_session_id: session?.id,
        client_kind: "Firefox on Linux",
        client_network: "127.0.0.0/24",
        subject_account_id: id,
      }),
    ]);
    // The session token, the cookie, the address, and the password are nowhere in the store.
    const all = await everything(install);
    expect(all).not.toContain(session?.token as string);
    expect(all).not.toContain(password);
    expect(all).not.toContain("member@example.org");
    expect(all).not.toContain("127.0.0.1");
  });

  it("records concurrent sign-ins once each", async () => {
    const install = await installation("signin-many");
    await verifiedAccount(install, "many@example.org");
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => signIn(install, "many@example.org")),
    );
    expect(responses.every(({ response }) => response.status === 200)).toBe(true);
    const sessions = await query<{ id: string }>(
      install.url,
      "select id from ekklesia_core_session order by id",
    );
    expect(
      (await stored(install, "auth.signin")).map((record) => record.actor_session_id).sort(),
    ).toEqual(sessions.map((session) => session.id).sort());
    expect(sessions).toHaveLength(6);
  });

  it("records each failed sign-in after the response, naming the Account only when the address has one", async () => {
    const install = await installation("signin-failed");
    const id = await verifiedAccount(install, "known@example.org");
    await install.createIdentity("unverified@example.org");
    const unverifiedId = await accountId(install, "unverified@example.org");

    const wrong = await signIn(install, "known@example.org", "not the password");
    const unknown = await signIn(install, "nobody@example.org", "not the password");
    const unverified = await signIn(install, "unverified@example.org");
    expect([wrong.response.status, unknown.response.status, unverified.response.status]).toEqual([
      401, 401, 403,
    ]);

    // The first is the setup's own: `verifiedAccount` signs in once before the address is verified.
    const [setup, ...failed] = await eventually(install, "auth.signin.failed", 4);
    expect(setup).toMatchObject({ reason_code: "email-unverified", subject_account_id: id });
    expect(failed).toEqual([
      expect.objectContaining({
        actor_kind: "anonymous",
        client_kind: "Firefox on Linux",
        client_network: "127.0.0.0/24",
        correlation_id: wrong.response.headers.get("x-request-id"),
        outcome: "failed",
        reason_code: "invalid-credentials",
        subject_account_id: id,
        target_id: id,
      }),
      // No Account, and no form of the address at all (ADR 0083 §2).
      expect.objectContaining({
        correlation_id: unknown.response.headers.get("x-request-id"),
        reason_code: "invalid-credentials",
        subject_account_id: null,
        target_id: null,
      }),
      expect.objectContaining({
        reason_code: "email-unverified",
        subject_account_id: unverifiedId,
      }),
    ]);
    const all = await everything(install);
    for (const secret of ["nobody@example.org", "nobody", "not the password", "example.org"]) {
      expect(all).not.toContain(secret);
    }
    // A failure commits nothing, so no table record follows it.
    expect(await stored(install, "auth.signin")).toEqual([]);
  });

  it("bounds a flood of failures and records how many it held back", async () => {
    const install = await installation("flood");
    for (let index = 0; index < 25; index += 1) {
      await signIn(install, `flood-${index}@example.org`, "wrong");
    }
    expect(await eventually(install, "auth.signin.failed", 20)).toHaveLength(20);
    // The window's summary is written at the latest when the process stops.
    await install.api.shutdown();
    const [summary] = await stored(install, "audit.records.suppressed");
    expect(summary?.metadata).toEqual({
      forAction: "auth.signin.failed",
      lost: 0,
      suppressed: 5,
      windowSeconds: 600,
    });
    expect(await stored(install, "auth.signin.failed")).toHaveLength(20);
  });
});

describe("timing", () => {
  it("answers a failed sign-in in the same time whether the audit store is up or blocked", async () => {
    const install = await installation("timing-failed");
    const attempt = () => signIn(install, "nobody@example.org", "wrong");
    for (let index = 0; index < 3; index += 1) {
      await attempt();
    }
    const up: number[] = [];
    for (let index = 0; index < 8; index += 1) {
      up.push(await timed(attempt));
    }

    // Blocked, not merely failing: an exclusive lock makes every append wait. Locking the audit
    // that way needs privileges the runtime role does not hold (ADR 0084), so the owner takes it.
    const blocker = new Client({ connectionString: ownerUrlFor(install.url) });
    await blocker.connect();
    const down: number[] = [];
    try {
      await blocker.query("begin");
      await blocker.query("lock table ekklesia_core_security_audit in access exclusive mode");
      for (let index = 0; index < 8; index += 1) {
        down.push(await timed(attempt));
      }
    } finally {
      await blocker.query("rollback").catch(() => undefined);
      await blocker.end().catch(() => undefined);
    }
    // Same order of magnitude, generously: a record waiting on the store never holds a response.
    expect(median(down)).toBeLessThan(median(up) * 2 + 50);
    // And once the store is back, the held records are written (up to the network's bound).
    expect(await eventually(install, "auth.signin.failed", 19)).toHaveLength(19);
  });

  it("keeps a successful sign-in's latency within tolerance of one without the capture trigger", async () => {
    const install = await installation("timing-signin");
    await verifiedAccount(install, "fast@example.org");
    const attempt = () => signIn(install, "fast@example.org");
    for (let index = 0; index < 3; index += 1) {
      await attempt();
    }
    // Disabling a trigger is the owner role's alone (ADR 0084): the runtime role cannot.
    const setTrigger = (state: "disable" | "enable always") =>
      query(
        ownerUrlFor(install.url),
        `alter table ekklesia_core_session ${state} trigger ekklesia_core_session_audit_capture`,
      );
    // The two sides are measured in alternation, and each round starts with the other side. Measured
    // one side after the other, a burst of load on a shared CI runner fell wholly on one of them and
    // failed a correct build (#211); interleaved, it lands on both.
    const withSamples: number[] = [];
    const withoutSamples: number[] = [];
    try {
      for (let round = 0; round < 20; round += 1) {
        for (const enabled of round % 2 === 0 ? [true, false] : [false, true]) {
          await setTrigger(enabled ? "enable always" : "disable");
          (enabled ? withSamples : withoutSamples).push(await timed(attempt));
        }
      }
    } finally {
      await setTrigger("enable always");
    }
    const withTrigger = median(withSamples);
    const withoutTrigger = median(withoutSamples);
    expect(withTrigger).toBeLessThan(withoutTrigger * 1.5 + 25);
  });
});

describe("authentication records of Accounts an earlier release created, outside the writer's shared rule (#267)", () => {
  it("records each one's sign-in, revoke, sign-out, and failed sign-in exactly, and loses none of them", async () => {
    // Before #267 the writer refused these Accounts in its Account fields: sign-in was recorded by
    // its trigger, but the sign-out, the revoke, and the failed sign-in's Account were lost, and the
    // loss was logged as a database outage.
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    try {
      const install = await installation("legacy267");
      const template = await verifiedAccount(install, "template@example.org");
      const ids = [
        "-imported o'brien $id",
        `${String.fromCodePoint(0xa0)}${template}`,
        `a${String.fromCodePoint(0x202e)}b`,
        `a${String.fromCodePoint(0x2028)}b`,
        String.fromCodePoint(0x1f464).repeat(128),
      ];
      // Created as an earlier release could: the table's owner lifts the creation rule (migration
      // 0024) for this one transaction (core/tests/support/legacy-accounts.ts).
      const owner = new Client({ connectionString: ownerUrlFor(install.url) });
      await owner.connect();
      try {
        await owner.query("BEGIN");
        await owner.query(
          'ALTER TABLE "ekklesia_core_user" DISABLE TRIGGER "ekklesia_core_user_identifier_creation_rule"',
        );
        for (const [index, id] of ids.entries()) {
          await owner.query(
            `insert into "ekklesia_core_user" (id, name, email, email_verified, created_at, updated_at)
             values ($1, 'Legacy', $2, true, now(), now())`,
            [id, `legacy-${index}@example.org`],
          );
        }
        await owner.query("SET CONSTRAINTS ALL IMMEDIATE");
        await owner.query(
          'ALTER TABLE "ekklesia_core_user" ENABLE ALWAYS TRIGGER "ekklesia_core_user_identifier_creation_rule"',
        );
        await owner.query("COMMIT");
      } finally {
        await owner.end().catch(() => undefined);
      }
      for (const id of ids) {
        await query(
          install.url,
          `insert into "ekklesia_core_account" (id, account_id, provider_id, user_id, password, created_at, updated_at)
           select 'credential-' || md5($1), $1, 'credential', $1, password, now(), now()
             from "ekklesia_core_account" where user_id = $2 and provider_id = 'credential'`,
          [id, template],
        );
      }
      // Boundary records arrive after their response: each wait counts from what was there before.
      const boundary = ["auth.sessions.revoke", "auth.signout", "auth.signin.failed"];
      const baseline = new Map<string, number>();
      for (const action of boundary) {
        baseline.set(action, (await stored(install, action)).length);
      }
      for (const [index, id] of ids.entries()) {
        const email = `legacy-${index}@example.org`;
        const first = await signIn(install, email);
        expect(first.response.status, JSON.stringify(id)).toBe(200);
        const second = await signIn(install, email);
        expect(second.response.status).toBe(200);
        const revoke = await post(
          install,
          "/api/auth/revoke-other-sessions",
          {},
          { cookie: first.cookie ?? "" },
        );
        expect(revoke.status).toBe(200);
        const [kept] = await query<{ id: string }>(
          install.url,
          "select id from ekklesia_core_session where user_id = $1",
          [id],
        );
        const out = await post(install, "/api/auth/sign-out", {}, { cookie: first.cookie ?? "" });
        expect(out.status).toBe(200);
        expect(
          await query(install.url, "select 1 from ekklesia_core_session where user_id = $1", [id]),
        ).toEqual([]);
        const failed = await signIn(install, email, "not the password");
        expect(failed.response.status).toBe(401);
        const n = index + 1;
        const of = async (action: string) =>
          (await eventually(install, action, (baseline.get(action) ?? 0) + n)).filter(
            (record) => record.subject_account_id === id || record.actor_id === id,
          );
        // Recorded by its trigger, in the session's own transaction.
        expect(
          (await stored(install, "auth.signin"))
            .filter((record) => record.actor_id === id)
            .map((record) => [record.actor_kind, record.actor_id, record.subject_account_id]),
        ).toEqual([
          ["account", id, id],
          ["account", id, id],
        ]);
        expect(await of("auth.sessions.revoke")).toEqual([
          expect.objectContaining({
            actor_id: id,
            actor_kind: "account",
            actor_session_id: kept?.id,
            metadata: { which: "others" },
            subject_account_id: id,
            target_id: id,
          }),
        ]);
        expect(await of("auth.signout")).toEqual([
          expect.objectContaining({
            actor_id: id,
            actor_kind: "account",
            actor_session_id: kept?.id,
            subject_account_id: id,
            target_id: id,
          }),
        ]);
        expect(await of("auth.signin.failed")).toEqual([
          expect.objectContaining({
            actor_kind: "anonymous",
            outcome: "failed",
            subject_account_id: id,
            target_id: id,
          }),
        ]);
      }
      // Nothing was lost, refused, or taken for an outage.
      await install.api.shutdown();
      // The recorder's outage and refusal lines both name boundary records (core/src/audit/boundary.ts).
      expect(lines.filter((line) => /boundary record/iu.test(line))).toEqual([]);
      const suppressed = await stored(install, "audit.records.suppressed");
      expect(suppressed.filter((record) => Number(record.metadata.lost) > 0)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("sign-out", () => {
  it("records the session it ended, with the request's id", async () => {
    const install = await installation("signout");
    const id = await verifiedAccount(install, "leaving@example.org");
    const { cookie } = await signIn(install, "leaving@example.org");
    const [session] = await query<{ id: string }>(
      install.url,
      "select id from ekklesia_core_session where user_id = $1",
      [id],
    );
    const response = await post(install, "/api/auth/sign-out", {}, { cookie: cookie ?? "" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/u);
    expect(await eventually(install, "auth.signout", 1)).toEqual([
      expect.objectContaining({
        actor_id: id,
        actor_kind: "account",
        actor_session_id: session?.id,
        correlation_id: response.headers.get("x-request-id"),
        subject_account_id: id,
      }),
    ]);
    expect(await query(install.url, "select 1 from ekklesia_core_session")).toEqual([]);
  });
});

describe("revoking sessions", () => {
  it("records a revoke of every other session, by which kind only", async () => {
    const install = await installation("revoke");
    const id = await verifiedAccount(install, "revoker@example.org");
    const first = await signIn(install, "revoker@example.org");
    await signIn(install, "revoker@example.org");
    const response = await post(
      install,
      "/api/auth/revoke-other-sessions",
      {},
      { cookie: first.cookie ?? "" },
    );
    expect(response.status).toBe(200);
    const [kept] = await query<{ id: string }>(install.url, "select id from ekklesia_core_session");
    expect(await eventually(install, "auth.sessions.revoke", 1)).toEqual([
      expect.objectContaining({
        actor_id: id,
        actor_session_id: kept?.id,
        metadata: { which: "others" },
        subject_account_id: id,
      }),
    ]);
  });
});

/** What a requester can observe of a response: status, body, and every header but the per-request ones. */
async function observable(response: Response): Promise<{
  readonly status: number;
  readonly body: string;
  readonly headers: Record<string, string>;
}> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    if (name !== "date" && name !== "x-request-id") {
      headers[name] = value;
    }
  });
  return { body: await response.text(), headers, status: response.status };
}

/** Makes every append fail, as an audit store refusing writes would: the API stays up. The fault
 * is DDL, so the owner role injects and removes it (ADR 0084); the API runs as the runtime role. */
async function refuseAuditWrites(install: Installation): Promise<() => Promise<void>> {
  const owner = ownerUrlFor(install.url);
  await query(
    owner,
    `CREATE FUNCTION test_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'audit store unavailable'; END; $$`,
  );
  await query(
    owner,
    `CREATE TRIGGER test_refuse_audit BEFORE INSERT ON ekklesia_core_security_audit
       FOR EACH ROW EXECUTE FUNCTION test_refuse_audit()`,
  );
  return async () => {
    await query(owner, "DROP TRIGGER test_refuse_audit ON ekklesia_core_security_audit");
    await query(owner, "DROP FUNCTION test_refuse_audit()");
  };
}

describe("password-reset requests reveal no Account, even while the audit store refuses writes", () => {
  it("answers a known and an unknown address identically, up and down, and commits nothing unaudited", async () => {
    const install = await installation("reset-outage");
    await verifiedAccount(install, "known@example.org");
    const request = (email: string) => post(install, "/api/auth/request-password-reset", { email });
    const compare = async () => {
      const known = await observable(await request("known@example.org"));
      const unknown = await observable(await request("unknown@example.org"));
      return { known, unknown };
    };

    // Normal operation: identical, and only the known address gets a reset row and a message. The
    // row is stored hashed (ADR 0121), and the capture below holds it back all the same.
    const up = await compare();
    expect(up.known).toEqual(up.unknown);
    expect(up.known.status).toBe(200);
    expect(install.mail.delivered).toHaveLength(1);
    expect(
      await query(
        install.url,
        "select 1 from ekklesia_core_verification where identifier like 'reset-password-sha256:%'",
      ),
    ).toHaveLength(1);

    // The audit store refuses writes.
    install.mail.delivered.length = 0;
    const restore = await refuseAuditWrites(install);
    let down: Awaited<ReturnType<typeof compare>>;
    const downTimes: { known: number[]; unknown: number[] } = { known: [], unknown: [] };
    try {
      down = await compare();
      for (let index = 0; index < 6; index += 1) {
        downTimes.known.push(await timed(() => request("known@example.org")));
        downTimes.unknown.push(await timed(() => request("unknown@example.org")));
      }
    } finally {
      await restore();
    }
    // Identical to each other, and to normal operation: the response reveals neither the Account
    // nor the outage.
    expect(down.known).toEqual(down.unknown);
    expect(down.known).toEqual(up.known);
    // Fail closed: the known address's reset row could not be audited, so it did not commit, and no
    // reset message went out.
    expect(
      await query(
        install.url,
        "select 1 from ekklesia_core_verification where identifier like 'reset-password-sha256:%'",
      ),
    ).toHaveLength(1);
    expect(install.mail.delivered).toHaveLength(0);
    expect(await stored(install, "auth.password.reset.request")).toHaveLength(1);
    // No form of the unknown address is kept anywhere (ADR 0083 §2).
    const all = await everything(install);
    expect(all).not.toContain("unknown@example.org");
    expect(
      await query(
        install.url,
        "select 1 from ekklesia_core_verification where value like '%unknown%' or identifier like '%unknown%'",
      ),
    ).toEqual([]);
    // Timing, generously: the refused write must not make the known address stand out.
    expect(Math.abs(median(downTimes.known) - median(downTimes.unknown))).toBeLessThan(100);

    // Once the store takes writes again, the known address's reset works as normal.
    expect((await request("known@example.org")).status).toBe(200);
    expect(install.mail.delivered).toHaveLength(1);
    expect(await stored(install, "auth.password.reset.request")).toHaveLength(2);
  });

  it("answers a verification-email request the same way, up and down: it writes no row to audit", async () => {
    const install = await installation("verify-outage");
    await install.createIdentity("pending@example.org");
    const request = (email: string) =>
      post(install, "/api/auth/send-verification-email", { email });
    const restore = await refuseAuditWrites(install);
    try {
      const known = await observable(await request("pending@example.org"));
      const unknown = await observable(await request("unknown@example.org"));
      expect(known).toEqual(unknown);
      expect(known.status).toBe(200);
    } finally {
      await restore();
    }
  });
});

describe("password reset and email verification", () => {
  it("records the request, the change, and a replayed token, once each, with no token anywhere", async () => {
    const install = await installation("reset");
    const id = await verifiedAccount(install, "reset@example.org");
    await signIn(install, "reset@example.org");

    expect(
      (await post(install, "/api/auth/request-password-reset", { email: "reset@example.org" }))
        .status,
    ).toBe(200);
    // An address with no Account is answered the same, and creates nothing to record.
    await post(install, "/api/auth/request-password-reset", { email: "nobody@example.org" });
    const link = extractLink(install.mail.delivered.at(-1), "/reset-password/");
    const handoff = await fetch(link, { redirect: "manual" });
    const token = new URL(handoff.headers.get("location") ?? "").searchParams.get("token") ?? "";
    expect(token).not.toBe("");
    expect(
      (await post(install, "/api/auth/reset-password", { newPassword: replacementPassword, token }))
        .status,
    ).toBe(200);
    const replay = await post(install, "/api/auth/reset-password", {
      newPassword: "yet another passphrase",
      token,
    });
    expect(replay.status).toBe(400);
    // A followed link whose token was consumed is refused too.
    await fetch(link, { redirect: "manual" });

    expect(await stored(install, "auth.password.reset.request")).toEqual([
      expect.objectContaining({ actor_kind: "anonymous", subject_account_id: id }),
    ]);
    expect(await stored(install, "auth.password.changed")).toEqual([
      expect.objectContaining({ subject_account_id: id }),
    ]);
    const refused = await eventually(install, "auth.token.refused", 2);
    expect(refused.map((record) => [record.metadata, record.reason_code])).toEqual([
      [{ purpose: "password-reset" }, "invalid"],
      [{ purpose: "password-reset" }, "invalid"],
    ]);
    // The reset ended every session; endings are not recorded (ADR 0080 §5).
    expect(await query(install.url, "select 1 from ekklesia_core_session")).toEqual([]);
    const all = await everything(install);
    expect(all).not.toContain(token);
    expect(all).not.toContain(replacementPassword);
    expect(all).not.toContain("nobody@example.org");
  });

  it("records a verification once, and a refused or expired verification token by reason", async () => {
    const install = await installation("verify");
    await install.createIdentity("verify@example.org");
    const id = await accountId(install, "verify@example.org");
    await signIn(install, "verify@example.org");
    const link = extractLink(install.mail.delivered.at(-1), "/verify-email");
    await fetch(link, { redirect: "manual" });
    // Following it again changes nothing, so records nothing.
    await fetch(link, { redirect: "manual" });
    expect(await stored(install, "auth.email.verified")).toEqual([
      expect.objectContaining({ subject_account_id: id }),
    ]);

    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const issued = Math.floor(Date.now() / 1000) - 7200;
    const signingInput = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
      email: "verify@example.org",
      exp: issued + 3600,
      iat: issued,
    })}`;
    const expired = `${signingInput}.${createHmac("sha256", integrationSecret).update(signingInput).digest("base64url")}`;
    const callback = encodeURIComponent(`${dashboardOrigin}/?ekklesia_auth=verify-email`);
    for (const token of ["not-a-jwt", expired]) {
      await fetch(
        `${install.origin}/api/auth/verify-email?token=${encodeURIComponent(token)}&callbackURL=${callback}`,
        { redirect: "manual" },
      );
    }
    const refused = await eventually(install, "auth.token.refused", 2);
    expect(refused.map((record) => [record.metadata, record.reason_code])).toEqual([
      [{ purpose: "email-verification" }, "invalid"],
      [{ purpose: "email-verification" }, "expired"],
    ]);
    expect(await everything(install)).not.toContain(expired);
  });
});

describe("refused grant changes and request ids", () => {
  it("leaves only the refusal's boundary record, under the response's X-Request-Id", async () => {
    const install = await installation("refused-grant");
    await verifiedAccount(install, "member@example.org");
    const { cookie } = await signIn(install, "member@example.org");
    // The setup's own boundary record (its pre-verification sign-in) is written first.
    await eventually(install, "auth.signin.failed", 1);
    const before = (await stored(install)).length;

    const response = await post(
      install,
      "/api/v1/grants",
      { permission: "core.authorization.grants.manage", subjectUserId: "someone" },
      { cookie: cookie ?? "", "x-request-id": "chosen-by-the-client" },
    );
    expect(response.status).toBe(403);
    const requestId = response.headers.get("x-request-id");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/u);

    const [refusal] = await eventually(install, "grant.create", 1);
    expect(refusal).toMatchObject({
      correlation_id: requestId,
      outcome: "refused",
      reason_code: "not-permitted",
    });
    // Nothing else: no grant, and no other record.
    expect(await stored(install)).toHaveLength(before + 1);
    expect(await query(install.url, "select 1 from ekklesia_core_grant")).toEqual([]);
    expect(await everything(install)).not.toContain("chosen-by-the-client");
  });
});

describe("role administration and ADR 0076 §6 over HTTP (task 17a, ADR 0091)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const inDays = (days: number) =>
    new Date(Math.ceil((Date.now() + days * DAY) / 1000) * 1000).toISOString();
  const DISPLAY_NAMES = "core.accounts.display-names.read";
  const DEVICES = "core.devices.manage";
  const GRANTS_MANAGE = "core.authorization.grants.manage";
  const ROLES_MANAGE = "core.authorization.roles.manage";
  const ROLES_ASSIGN = "core.authorization.roles.assign";

  interface Person {
    readonly id: string;
    readonly cookie: string;
  }

  /** The fields these scenarios read from a response body. */
  interface ApiBody {
    readonly code?: string;
    readonly reason?: string;
    readonly permission?: string;
    readonly grant?: { readonly id: string; readonly expiresAt: string | null };
    readonly role?: { readonly id: string; readonly permissions: readonly string[] };
    readonly roles?: readonly unknown[];
    readonly assignment?: { readonly id: string };
    readonly access?: {
      readonly deactivated: boolean;
      readonly permissions: readonly {
        readonly permission: string;
        readonly allowed: boolean;
        readonly sources: readonly { readonly kind: string; readonly roleName?: string }[];
      }[];
    };
    readonly explanation?: { readonly allowed: boolean; readonly outcome: string };
    readonly match?: {
      readonly id: string;
      readonly status: string;
      readonly displayName?: string;
    } | null;
    readonly accounts?: readonly { readonly id: string; readonly email: string }[];
    readonly account?: { readonly id: string; readonly platformOwner: boolean };
    readonly names?: Readonly<Record<string, string | null>>;
    readonly permissions?: readonly {
      readonly id: string;
      readonly acceptedScopeTypes: readonly string[];
    }[];
    readonly everywhere?: boolean;
  }

  /** An installation with a platform owner and three ordinary, signed-in Accounts. */
  async function administered(label: string, modulesDirectory?: string) {
    const install = await installation(
      label,
      modulesDirectory === undefined ? {} : { modulesDirectory },
    );
    const people: Record<"owner" | "ava" | "sam" | "pat", Person> = {} as never;
    for (const name of ["owner", "ava", "sam", "pat"] as const) {
      const id = await verifiedAccount(install, `${name}@example.org`);
      const { cookie } = await signIn(install, `${name}@example.org`);
      people[name] = { cookie: cookie ?? "", id };
    }
    const handle = createAuthorizationDrizzleDatabase(install.url);
    try {
      await bootstrapPlatformOwner(handle.db, { userId: parseEkklesiaUserId(people.owner.id) });
    } finally {
      await handle.close();
    }
    const send = async (who: Person, method: string, pathname: string, body?: unknown) => {
      const response = await fetch(`${install.origin}${pathname}`, {
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          cookie: who.cookie,
          origin: dashboardOrigin,
          "user-agent": browser,
        },
        method,
      });
      return { body: (await response.json()) as ApiBody, status: response.status };
    };
    const grant = async (to: Person, permission: string, expiresAt?: string) => {
      const created = await send(people.owner, "POST", "/api/v1/grants", {
        permission,
        subjectUserId: to.id,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      });
      expect(created.status).toBe(201);
      return created.body.grant?.id as string;
    };
    const role = async (name: string, permissions: readonly string[]) => {
      const created = await send(people.owner, "POST", "/api/v1/roles", { name, permissions });
      expect(created.status).toBe(201);
      return created.body.role?.id as string;
    };
    return { grant, install, people, role, send };
  }

  it("assigning: refuses what the assigner does not hold, or holds too briefly, and protects an administrator's role", async () => {
    const { grant, install, people, role, send } = await administered("role-assign");
    const { ava, pat, sam } = people;
    const readers = await role("Readers", [DISPLAY_NAMES]);
    const managers = await role("Grant managers", [GRANTS_MANAGE]);

    // Without roles.assign, Ava can neither read roles nor assign one.
    expect((await send(ava, "GET", "/api/v1/roles")).status).toBe(403);
    expect(
      (await send(ava, "POST", "/api/v1/role-assignments", { roleId: readers, userId: sam.id }))
        .status,
    ).toBe(403);

    await grant(ava, ROLES_ASSIGN);
    expect((await send(ava, "GET", "/api/v1/roles")).body.roles).toHaveLength(2);

    // She does not hold what Readers gives.
    const notHeld = await send(ava, "POST", "/api/v1/role-assignments", {
      roleId: readers,
      userId: sam.id,
    });
    expect(notHeld).toEqual({
      body: {
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        permission: DISPLAY_NAMES,
        reason: "not-held",
      },
      status: 403,
    });

    // She holds it for ten days: not for ever, and not for eleven.
    await grant(ava, DISPLAY_NAMES, inDays(10));
    for (const expiresAt of [undefined, inDays(11)]) {
      const tooBriefly = await send(ava, "POST", "/api/v1/role-assignments", {
        roleId: readers,
        userId: sam.id,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      });
      expect(tooBriefly.body).toMatchObject({ reason: "held-too-briefly" });
    }
    const assigned = await send(ava, "POST", "/api/v1/role-assignments", {
      expiresAt: inDays(5),
      roleId: readers,
      userId: sam.id,
    });
    expect(assigned.status).toBe(201);
    expect(assigned.body.assignment).toMatchObject({
      roleId: readers,
      scope: null,
      userId: sam.id,
    });

    // Extending Sam's assignment beyond her own is granting, and refused; shortening is not.
    const samAssignment = assigned.body.assignment?.id as string;
    expect(
      (
        await send(ava, "PUT", `/api/v1/role-assignments/${samAssignment}/expiry`, {
          expiresAt: inDays(20),
        })
      ).body,
    ).toMatchObject({ reason: "held-too-briefly" });
    expect(
      (
        await send(ava, "PUT", `/api/v1/role-assignments/${samAssignment}/expiry`, {
          expiresAt: inDays(2),
        })
      ).status,
    ).toBe(200);

    // The owner makes Pat a grant manager; Ava may not take that away (peer or higher), and may
    // take away Sam's content access without holding more than roles.assign.
    const patAssigned = await send(people.owner, "POST", "/api/v1/role-assignments", {
      roleId: managers,
      userId: pat.id,
    });
    expect(patAssigned.status).toBe(201);
    const patAssignment = patAssigned.body.assignment?.id as string;
    expect(await send(ava, "POST", `/api/v1/role-assignments/${patAssignment}/revoke`)).toEqual({
      body: {
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        permission: GRANTS_MANAGE,
        reason: "not-peer",
      },
      status: 403,
    });
    expect(
      (await send(ava, "POST", `/api/v1/role-assignments/${samAssignment}/revoke`)).status,
    ).toBe(200);
    expect(
      (await send(people.owner, "POST", `/api/v1/role-assignments/${patAssignment}/revoke`)).status,
    ).toBe(200);

    // Every refusal is on record, attributed to Ava, and nothing was written for any of them.
    const refusals = (await eventually(install, "role.assign", 6)).filter(
      (record) => record.outcome === "refused",
    );
    expect(refusals.map((record) => [record.actor_id, record.reason_code])).toEqual([
      [ava.id, "not-permitted"],
      [ava.id, "not-held"],
      [ava.id, "held-too-briefly"],
      [ava.id, "held-too-briefly"],
    ]);
    const [peer] = (await eventually(install, "role.assignment.revoke", 3)).filter(
      (record) => record.outcome === "refused",
    );
    expect(peer).toMatchObject({
      actor_id: ava.id,
      reason_code: "not-peer",
      subject_account_id: pat.id,
      target_id: patAssignment,
    });
    const assignments = await query<{ user_id: string; revoked: boolean }>(
      install.url,
      `select user_id, revoked_at is not null as revoked from ekklesia_core_role_assignment
        order by created_at`,
    );
    expect(assignments).toEqual([
      { revoked: true, user_id: sam.id },
      { revoked: true, user_id: pat.id },
    ]);
    // Every role, assignment, and grant written has its service record: nothing is inconsistent.
    const pool = new Pool({ connectionString: install.url });
    try {
      const verification = await verifySecurityAudit(pool);
      expect(verification.inconsistent).toMatchObject({
        assignmentsWithoutCreation: 0,
        grantsWithoutCreation: 0,
        rolesWithoutCreation: 0,
      });
      expect(Object.values(verification.inconsistent).every((count) => count === 0)).toBe(true);
    } finally {
      await pool.end();
    }
  });

  it("editing roles: an expansion needs what it adds unscoped and for ever, and a narrowing of administrative access needs a peer", async () => {
    const { grant, install, people, role, send } = await administered("role-edit");
    const { ava } = people;
    const readers = await role("Readers", [DISPLAY_NAMES]);
    const managers = await role("Grant managers", [GRANTS_MANAGE]);

    // roles.assign is not roles.manage.
    await grant(ava, ROLES_ASSIGN);
    expect((await send(ava, "POST", "/api/v1/roles", { name: "Mine" })).status).toBe(403);

    await grant(ava, ROLES_MANAGE);
    await grant(ava, DISPLAY_NAMES, inDays(30));
    // Creating gives nobody anything: she may create a role with what she does not hold.
    expect(
      (await send(ava, "POST", "/api/v1/roles", { name: "Devices", permissions: [DEVICES] }))
        .status,
    ).toBe(201);
    // Adding what she does not hold, or holds only for 30 days, is refused.
    expect(
      (await send(ava, "POST", `/api/v1/roles/${readers}/permissions`, { permission: DEVICES }))
        .body,
    ).toEqual({
      code: "AUTHORIZATION_DELEGATION_REFUSED",
      permission: DEVICES,
      reason: "not-held",
    });
    // Archiving Readers narrows only content access: allowed. Unarchiving it is an expansion over
    // what it gives, which she holds only for 30 days.
    expect((await send(ava, "POST", `/api/v1/roles/${readers}/archive`)).status).toBe(200);
    expect((await send(ava, "POST", `/api/v1/roles/${readers}/unarchive`)).body).toMatchObject({
      permission: DISPLAY_NAMES,
      reason: "held-too-briefly",
    });
    // Narrowing Grant managers takes administrative access away: she is not a peer.
    expect((await send(ava, "POST", `/api/v1/roles/${managers}/archive`)).body).toMatchObject({
      permission: GRANTS_MANAGE,
      reason: "not-peer",
    });
    expect(
      (await send(ava, "DELETE", `/api/v1/roles/${managers}/permissions/${GRANTS_MANAGE}`)).body,
    ).toMatchObject({ reason: "not-peer" });
    // Renaming changes no access.
    expect(
      (await send(ava, "PATCH", `/api/v1/roles/${managers}`, { name: "Managers" })).status,
    ).toBe(200);
    // The owner can do all of it.
    expect((await send(people.owner, "POST", `/api/v1/roles/${readers}/unarchive`)).status).toBe(
      200,
    );
    expect(
      (
        await send(people.owner, "POST", `/api/v1/roles/${readers}/permissions`, {
          permission: DEVICES,
        })
      ).body.role?.permissions,
    ).toEqual([DISPLAY_NAMES, DEVICES].sort());

    const roles = await query<{ name: string; archived: boolean; permissions: string[] }>(
      install.url,
      `select r.name, r.archived_at is not null as archived,
              array(select permission_id from ekklesia_core_role_permission p
                     where p.role_id = r.id order by permission_id) as permissions
         from ekklesia_core_role r order by r.created_at`,
    );
    expect(roles).toEqual([
      { archived: false, name: "Readers", permissions: [DEVICES, DISPLAY_NAMES].sort() },
      { archived: false, name: "Managers", permissions: [GRANTS_MANAGE] },
      { archived: false, name: "Devices", permissions: [DEVICES] },
    ]);
  });

  it("suspended permissions: nothing new is given, by an owner or a delegate, while taking access away still works (ADR 0091 §5)", async () => {
    const { grant, install, people, role, send } = await administered("suspended");
    const { ava, owner, pat, sam } = people;
    const readers = await role("Readers", [DISPLAY_NAMES]);
    const archived = await role("Archived readers", [DISPLAY_NAMES]);
    await grant(ava, ROLES_ASSIGN);
    await grant(ava, GRANTS_MANAGE);
    await grant(ava, DISPLAY_NAMES);
    const patAssigned = await send(owner, "POST", "/api/v1/role-assignments", {
      expiresAt: inDays(5),
      roleId: readers,
      userId: pat.id,
    });
    const patAssignment = patAssigned.body.assignment?.id as string;
    expect(
      (await send(owner, "POST", "/api/v1/role-assignments", { roleId: archived, userId: ava.id }))
        .status,
    ).toBe(201);
    expect((await send(owner, "POST", `/api/v1/roles/${archived}/archive`)).status).toBe(200);
    const samGrant = await grant(sam, DISPLAY_NAMES, inDays(3));
    const records = async () => (await stored(install)).length;

    for (const state of ["dormant", "pending_review"] as const) {
      await query(
        ownerUrlFor(install.url),
        state === "dormant"
          ? `UPDATE ekklesia_core_permission_record SET state = 'dormant',
               pending_baseline = NULL, pending_scopes = NULL, pending_implies = NULL,
               pending_description = NULL, pending_module_version = NULL
             WHERE permission_id = $1`
          : `UPDATE ekklesia_core_permission_record SET state = 'pending_review',
               pending_baseline = 'restricted', pending_scopes = '{}', pending_implies = '{}',
               pending_description = 'Review.'
             WHERE permission_id = $1`,
        [DISPLAY_NAMES],
      );
      const before = await records();
      const roleConflict = { code: "ROLE_PERMISSION_NOT_ACTIVE", permission: DISPLAY_NAMES };
      const grantConflict = {
        code: "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED",
        permission: DISPLAY_NAMES,
      };
      // The owner, through the bypass, and a delegate, through §6, get the same 409.
      for (const who of [owner, ava]) {
        expect(
          await send(who, "POST", "/api/v1/role-assignments", { roleId: readers, userId: sam.id }),
        ).toEqual({ body: roleConflict, status: 409 });
        expect(
          await send(who, "PUT", `/api/v1/role-assignments/${patAssignment}/expiry`, {
            expiresAt: null,
          }),
        ).toEqual({ body: roleConflict, status: 409 });
        expect(
          await send(who, "PUT", `/api/v1/grants/${samGrant}/expiry`, { expiresAt: inDays(30) }),
        ).toEqual({ body: grantConflict, status: 409 });
        expect(
          await send(who, "POST", "/api/v1/grants", {
            permission: DISPLAY_NAMES,
            subjectUserId: pat.id,
          }),
        ).toEqual({ body: grantConflict, status: 409 });
      }
      expect(await send(owner, "POST", `/api/v1/roles/${archived}/unarchive`)).toEqual({
        body: roleConflict,
        status: 409,
      });
      // Nothing was written, and a conflict is not a refusal: nothing was recorded either.
      expect(await records()).toBe(before);
    }
    const [archivedRole] = await query<{ archived: boolean }>(
      install.url,
      "SELECT archived_at IS NOT NULL AS archived FROM ekklesia_core_role WHERE id = $1",
      [archived],
    );
    expect(archivedRole?.archived).toBe(true);

    // Taking access away still works while it is suspended.
    expect(
      (
        await send(ava, "PUT", `/api/v1/role-assignments/${patAssignment}/expiry`, {
          expiresAt: inDays(1),
        })
      ).status,
    ).toBe(200);
    expect(
      (await send(ava, "PUT", `/api/v1/grants/${samGrant}/expiry`, { expiresAt: inDays(1) }))
        .status,
    ).toBe(200);
    expect(
      (await send(ava, "POST", `/api/v1/role-assignments/${patAssignment}/revoke`)).status,
    ).toBe(200);
    expect((await send(owner, "POST", `/api/v1/grants/${samGrant}/revoke`)).status).toBe(200);
    expect((await send(owner, "POST", `/api/v1/roles/${readers}/archive`)).status).toBe(200);

    // An administrative permission suspended: the peer rule (ADR 0076 §6) still applies, and while
    // grants.manage is suspended nobody but an owner holds it, so a delegate cannot take it away and
    // an owner can (ADR 0091 §5, a limit stated there).
    const managers = await role("Grant managers", [GRANTS_MANAGE]);
    const managerAssigned = await send(owner, "POST", "/api/v1/role-assignments", {
      roleId: managers,
      userId: pat.id,
    });
    const managerAssignment = managerAssigned.body.assignment?.id as string;
    await query(
      ownerUrlFor(install.url),
      "UPDATE ekklesia_core_permission_record SET state = 'dormant' WHERE permission_id = $1",
      [GRANTS_MANAGE],
    );
    const notPeer = {
      body: {
        code: "AUTHORIZATION_DELEGATION_REFUSED",
        permission: GRANTS_MANAGE,
        reason: "not-peer",
      },
      status: 403,
    };
    expect(
      await send(ava, "PUT", `/api/v1/role-assignments/${managerAssignment}/expiry`, {
        expiresAt: inDays(1),
      }),
    ).toEqual(notPeer);
    expect(await send(ava, "POST", `/api/v1/role-assignments/${managerAssignment}/revoke`)).toEqual(
      notPeer,
    );
    expect(
      (await send(owner, "POST", `/api/v1/role-assignments/${managerAssignment}/revoke`)).status,
    ).toBe(200);
    expect((await send(owner, "POST", `/api/v1/roles/${managers}/archive`)).status).toBe(200);
  });

  it("module runtime authorization: the real API gives a scoped holder only their board's notes (ADR 0094)", async () => {
    const { install, people, send } = await administered(
      "scoped-module",
      await templateModulesDirectory(),
    );
    const { ava, owner, sam } = people;
    for (const [id, board, body] of [
      ["6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a01", "alpha", "Alpha one"],
      ["6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a02", "beta", "Beta one"],
    ] as const) {
      await query(
        moduleUrlFor(install.url, "example"),
        "INSERT INTO example_board_notes (id, board_id, body) VALUES ($1, $2, $3)",
        [id, board, body],
      );
    }
    // An administrator gives Ava the notes of board alpha only.
    const role = await send(owner, "POST", "/api/v1/roles", {
      name: "Board readers",
      permissions: ["example.notes.read"],
      scopeType: "example.board",
    });
    expect(role.status).toBe(201);
    expect(
      (
        await send(owner, "POST", "/api/v1/role-assignments", {
          roleId: role.body.role?.id,
          scope: "example.board:alpha",
          userId: ava.id,
        })
      ).status,
    ).toBe(201);

    const read = async (who: typeof ava, local: string) => {
      const response = await fetch(`${install.origin}/api/v1/modules/example${local}`, {
        headers: { cookie: who.cookie, "user-agent": browser },
      });
      return { body: (await response.json()) as unknown, status: response.status };
    };
    // `filter` decides by the module's own declarations, which startApi composes: Ava sees alpha.
    expect(await read(ava, "/notes")).toEqual({
      body: [{ boardId: "alpha", body: "Alpha one", id: "6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a01" }],
      status: 200,
    });
    expect((await read(ava, "/boards/alpha/notes")).status).toBe(200);
    expect((await read(ava, "/boards/beta/notes")).status).toBe(403);
    expect((await read(ava, "/notes/6b1f6c8e-5a51-4d55-9f43-2f8f4b6f0a02")).status).toBe(404);
    // Sam holds nothing; the owner holds everything through the bypass.
    expect((await read(sam, "/notes")).status).toBe(403);
    expect(((await read(owner, "/notes")).body as unknown[]).length).toBe(2);
  });

  it("scoped delegation: the real API composes the declared scope types and the template's directory (ADR 0095)", async () => {
    const { install, people, send } = await administered(
      "scoped-delegation",
      await templateModulesDirectory(),
    );
    const { ava, owner, pat, sam } = people;
    for (const [id, boardName, parent] of [
      ["youth", "Youth", null],
      ["girls", "Girls", "youth"],
      ["adults", "Adults", null],
    ] as const) {
      await query(
        moduleUrlFor(install.url, "example"),
        "INSERT INTO example_boards (id, name, parent_id) VALUES ($1, $2, $3)",
        [id, boardName, parent],
      );
    }
    // The role store accepts management at the template's scope type: startApi gives it the
    // running modules' declared scope types.
    const managers = await send(owner, "POST", "/api/v1/roles", {
      name: "Board managers",
      permissions: [
        "core.authorization.grants.manage",
        "core.authorization.roles.assign",
        "example.notes.read",
      ],
      scopeType: "example.board",
    });
    expect(managers.status).toBe(201);
    expect(
      (
        await send(owner, "POST", "/api/v1/role-assignments", {
          roleId: managers.body.role?.id,
          scope: "example.board:youth",
          userId: ava.id,
        })
      ).status,
    ).toBe(201);
    // The evaluator counts Ava's management at Youth, and the template's directory confirms Girls
    // lies within it.
    const within = await send(ava, "POST", "/api/v1/grants", {
      permission: "example.notes.read",
      scope: "example.board:girls",
      subjectUserId: sam.id,
    });
    expect(within.status).toBe(201);
    expect(
      (
        await send(ava, "POST", "/api/v1/grants", {
          permission: "example.notes.read",
          scope: "example.board:adults",
          subjectUserId: sam.id,
        })
      ).status,
    ).toBe(403);
    const listed = await send(ava, "GET", `/api/v1/grants?userId=${sam.id}`);
    expect(listed.status).toBe(200);
    expect(
      (listed.body as unknown as { grants: { scope: string | null }[] }).grants.map(
        (grant) => grant.scope,
      ),
    ).toEqual(["example.board:girls"]);
    // The grant store accepts management at the template's scope type.
    expect(
      (
        await send(owner, "POST", "/api/v1/grants", {
          permission: "core.authorization.grants.manage",
          scope: "example.board:adults",
          subjectUserId: pat.id,
        })
      ).status,
    ).toBe(201);
    // The role routes ask the same directory: Ava assigns within Youth, and nowhere else.
    const readers = await send(owner, "POST", "/api/v1/roles", {
      name: "Board readers",
      permissions: ["example.notes.read"],
      scopeType: "example.board",
    });
    const assignAt = (scope: string) =>
      send(ava, "POST", "/api/v1/role-assignments", {
        roleId: readers.body.role?.id,
        scope,
        userId: pat.id,
      });
    expect((await assignAt("example.board:girls")).status).toBe(201);
    expect((await assignAt("example.board:adults")).status).toBe(403);
    // Labels come from the template's directory: Sam sees his own Girls scope with its name.
    const own = await fetch(`${install.origin}/api/v1/account/access`, {
      headers: { cookie: sam.cookie, "user-agent": browser },
    });
    expect(own.status).toBe(200);
    expect(await own.text()).toContain(
      JSON.stringify({ id: "example.board:girls", label: "Girls" }),
    );
  });

  it("permission review: the facts, keep-dormant recorded, and a refused attempt (ADR 0093)", async () => {
    const { grant, install, people, role, send } = await administered("review");
    const { ava, owner, pat, sam } = people;
    const readers = await role("Readers", [DISPLAY_NAMES]);
    expect(
      (await send(owner, "POST", "/api/v1/role-assignments", { roleId: readers, userId: sam.id }))
        .status,
    ).toBe(201);
    await grant(ava, ROLES_MANAGE);
    // Written around the stores: grants at an untyped scope and at a scope type nobody declares,
    // whose raw contents must never reach a response.
    for (const scope of ["zz-live-raw-scope-77", "gone.thing:zz-live-resource-78"]) {
      await query(
        ownerUrlFor(install.url),
        `INSERT INTO ekklesia_core_grant (user_id, permission_id, scope, source_kind, created_by_actor_type)
           VALUES ($1, $2, $3, 'explicit', 'system')`,
        [pat.id, DISPLAY_NAMES, scope],
      );
    }
    await query(
      ownerUrlFor(install.url),
      "UPDATE ekklesia_core_permission_record SET state = 'dormant' WHERE permission_id = $1",
      [DISPLAY_NAMES],
    );

    const listed = await fetch(`${install.origin}/api/v1/permission-reviews`, {
      headers: { cookie: ava.cookie, "user-agent": browser },
    });
    expect(listed.status).toBe(200);
    const listedText = await listed.text();
    const one = await fetch(`${install.origin}/api/v1/permission-reviews/${DISPLAY_NAMES}`, {
      headers: { cookie: ava.cookie, "user-agent": browser },
    });
    expect(one.status).toBe(200);
    // Never a raw scope, and never an Account id: counts and valid scope-type ids only.
    for (const text of [listedText, await one.text()]) {
      expect(text).not.toContain("zz-live-raw-scope-77");
      expect(text).not.toContain("zz-live-resource-78");
      for (const id of [ava.id, owner.id, pat.id, sam.id]) {
        expect(text).not.toContain(id);
      }
    }
    const { items } = JSON.parse(listedText) as {
      items: { permission: string; kind: string; hostActions: string[]; affects: unknown }[];
    };
    expect(items.find((entry) => entry.permission === DISPLAY_NAMES)).toMatchObject({
      affects: {
        accounts: 1,
        baseline: "restricted",
        direct: { accounts: 1, assignments: 1 },
        ineffective: { scopeTypeNotAccepted: 2 },
        references: { assignments: 1, grants: 2 },
        roles: { direct: 1 },
        untypedScopes: 1,
      },
      hostActions: ["reactivate", "start-fresh"],
      kind: "dormant",
      scopeTypesWithoutOwner: ["gone.thing"],
    });

    const keep = (who: typeof ava, permission: string) =>
      fetch(`${install.origin}/api/v1/permission-reviews/${permission}/keep-dormant`, {
        headers: { cookie: who.cookie, origin: dashboardOrigin, "user-agent": browser },
        method: "POST",
      });
    expect((await keep(ava, DISPLAY_NAMES)).status).toBe(200);
    expect((await keep(ava, DEVICES)).status).toBe(404);
    expect((await keep(pat, DISPLAY_NAMES)).status).toBe(403);

    const kept = await stored(install, "permission.dormant.keep");
    expect(kept.filter((record) => record.outcome === "succeeded")).toEqual([
      expect.objectContaining({
        actor_id: ava.id,
        metadata: expect.objectContaining({ state: "dormant" }),
      }),
    ]);
    const refused = (await eventually(install, "permission.dormant.keep", 2)).filter(
      (record) => record.outcome === "refused",
    );
    expect(refused).toEqual([
      expect.objectContaining({ actor_id: pat.id, reason_code: "not-permitted" }),
    ]);
    // Nothing changed: still dormant.
    const [state] = await query<{ state: string }>(
      install.url,
      "SELECT state FROM ekklesia_core_permission_record WHERE permission_id = $1",
      [DISPLAY_NAMES],
    );
    expect(state?.state).toBe("dormant");
  });

  it("Account reads over live HTTP (ADR 0097): the lookup, the directory, names, and nothing answered unrecorded", async () => {
    const { grant, install, people, send } = await administered("account-reads");
    const { ava, owner, pat, sam } = people;
    await grant(ava, ROLES_ASSIGN);

    // Ava, an assigner, finds Sam by the exact address: an identifier and a status, no name.
    expect(
      await send(ava, "POST", "/api/v1/accounts/lookup", { email: "  SAM@example.org " }),
    ).toEqual({ body: { match: { id: sam.id, status: "active" } }, status: 200 });
    expect(
      await send(ava, "POST", "/api/v1/accounts/lookup", { email: "sa%@example.org" }),
    ).toEqual({
      body: { match: null },
      status: 200,
    });
    // Pat holds no reach: refused, recorded at the gate with no target.
    expect(
      await send(pat, "POST", "/api/v1/accounts/lookup", { email: "sam@example.org" }),
    ).toEqual({
      body: { code: "AUTHORIZATION_DENIED" },
      status: 403,
    });
    const lookups = await eventually(install, "account.lookup", 3);
    expect(lookups.map((record) => [record.outcome, record.actor_id, record.metadata])).toEqual([
      ["succeeded", ava.id, { found: true }],
      ["succeeded", ava.id, { found: false }],
      ["refused", pat.id, {}],
    ]);
    for (const record of lookups) {
      expect(record.subject_account_id).toBeNull();
      expect(record.target_id).toBeNull();
    }
    // The lookup's record names the session, not the address.
    expect(lookups[0]?.actor_session_id).not.toBeNull();

    // The owner's directory: a search, and one Account's details, each recorded first.
    const listed = await send(owner, "POST", "/api/v1/accounts/directory", {
      query: "example.org",
    });
    expect(listed.status).toBe(200);
    expect(listed.body.accounts?.map((account) => account.email).sort()).toEqual([
      "ava@example.org",
      "owner@example.org",
      "pat@example.org",
      "sam@example.org",
    ]);
    expect((await send(owner, "GET", `/api/v1/accounts/${sam.id}`)).body.account).toMatchObject({
      id: sam.id,
      platformOwner: false,
    });
    expect((await send(ava, "POST", "/api/v1/accounts/directory", {})).status).toBe(403);
    const reads = await eventually(install, "account.directory.read", 3);
    expect(
      reads.map((record) => [record.outcome, record.subject_account_id, record.metadata]),
    ).toEqual([
      [
        "succeeded",
        null,
        { operation: "list", returned: 4, searched: true, statusFiltered: false },
      ],
      ["succeeded", sam.id, { found: true, operation: "detail" }],
      ["refused", null, {}],
    ]);

    // Names: only with the permission, and a refusal names it (ADR 0097 §4, §10).
    expect(await send(ava, "POST", "/api/v1/accounts/display-names", { ids: [sam.id] })).toEqual({
      body: { code: "AUTHORIZATION_DENIED", permission: DISPLAY_NAMES },
      status: 403,
    });
    expect(
      (await send(owner, "POST", "/api/v1/accounts/display-names", { ids: [sam.id, "u_nobody"] }))
        .body.names,
    ).toEqual({ [sam.id]: expect.any(String), u_nobody: null });

    // The catalog and the scope choices answer an assigner, from the live records.
    const catalog = await send(ava, "GET", "/api/v1/permissions");
    expect(catalog.status).toBe(200);
    expect(catalog.body.permissions?.map((entry) => entry.id)).toContain(ROLES_ASSIGN);
    expect(await send(ava, "GET", `/api/v1/scope-choices?management=${ROLES_ASSIGN}`)).toEqual({
      body: { everywhere: true, scopes: [] },
      status: 200,
    });

    // Never an address, in any record.
    expect(await everything(install)).not.toContain("SAM@example.org");
    expect(
      (await stored(install))
        .filter((record) => record.action.startsWith("account."))
        .some((record) => JSON.stringify(record).includes("@example.org")),
    ).toBe(false);

    // The lookup's limit, per Account, over live HTTP: Ava has made two; 18 more are answered, the
    // next is refused with Retry-After and nothing read, and the refusal is recorded once.
    for (let index = 0; index < 18; index += 1) {
      expect(
        (await send(ava, "POST", "/api/v1/accounts/lookup", { email: "sam@example.org" })).status,
      ).toBe(200);
    }
    const limited = await fetch(`${install.origin}/api/v1/accounts/lookup`, {
      body: JSON.stringify({ email: "sam@example.org" }),
      headers: {
        "content-type": "application/json",
        cookie: ava.cookie,
        origin: dashboardOrigin,
        "user-agent": browser,
      },
      method: "POST",
    });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ code: "ACCOUNT_LOOKUP_RATE_LIMITED" });
    expect(limited.headers.get("cache-control")).toBe("no-store");
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(600);
    const afterLimit = await eventually(install, "account.lookup", 22);
    expect(afterLimit.filter((record) => record.outcome === "succeeded")).toHaveLength(20);
    expect(
      afterLimit
        .filter((record) => record.reason_code === "rate-limited")
        .map((record) => [record.actor_id, record.metadata]),
    ).toEqual([[ava.id, {}]]);

    // The records cannot be written: nothing is answered.
    await query(
      ownerUrlFor(install.url),
      `CREATE FUNCTION test_refuse_account_reads() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.action IN ('account.lookup', 'account.directory.read') THEN
           RAISE EXCEPTION 'refused by test';
         END IF;
         RETURN NEW;
       END $$`,
    );
    await query(
      ownerUrlFor(install.url),
      `CREATE TRIGGER test_refuse_account_reads BEFORE INSERT ON ekklesia_core_security_audit
         FOR EACH ROW EXECUTE FUNCTION test_refuse_account_reads()`,
    );
    expect(
      await send(owner, "POST", "/api/v1/accounts/lookup", { email: "sam@example.org" }),
    ).toEqual({
      body: { code: "ACCOUNT_LOOKUP_NOT_RECORDED" },
      status: 503,
    });
    expect(await send(owner, "GET", `/api/v1/accounts/${sam.id}`)).toEqual({
      body: { code: "ACCOUNT_DIRECTORY_NOT_RECORDED" },
      status: 503,
    });
    expect(await send(owner, "GET", "/api/v1/accounts/u_nobody")).toEqual({
      body: { code: "ACCOUNT_DIRECTORY_NOT_RECORDED" },
      status: 503,
    });
  });

  it("Settings contracts over live HTTP with a real scoped module (ADR 0097 §7–§10)", async () => {
    const { install, people, send } = await administered(
      "settings-contracts",
      await templateModulesDirectory(),
    );
    const { ava, owner, pat, sam } = people;
    for (const [id, boardName, parent] of [
      ["youth", "Youth", null],
      ["girls", "Girls", "youth"],
      ["adults", "Adults", null],
    ] as const) {
      await query(
        moduleUrlFor(install.url, "example"),
        "INSERT INTO example_boards (id, name, parent_id) VALUES ($1, $2, $3)",
        [id, boardName, parent],
      );
    }
    // A scoped role configuration with both management permissions, at the template's type: the
    // role store accepts it, as the catalog says it will.
    const managers = await send(owner, "POST", "/api/v1/roles", {
      name: "Board managers",
      permissions: [GRANTS_MANAGE, ROLES_ASSIGN, "example.notes.read"],
      scopeType: "example.board",
    });
    expect(managers.status).toBe(201);
    expect(
      (
        await send(owner, "POST", "/api/v1/role-assignments", {
          roleId: managers.body.role?.id,
          scope: "example.board:youth",
          userId: ava.id,
        })
      ).status,
    ).toBe(201);

    // The catalog, read by a scoped manager, from the live records and the running module.
    interface Entry {
      readonly id: string;
      readonly approved: { readonly scopeTypes: readonly string[] };
      readonly acceptedScopeTypes: readonly string[];
      readonly module: { readonly id: string; readonly name: string | null } | null;
      readonly administrative: boolean;
      readonly state: string;
    }
    const catalog = await send(ava, "GET", "/api/v1/permissions");
    expect(catalog.status).toBe(200);
    const entries = new Map(
      (catalog.body.permissions as unknown as Entry[]).map((entry) => [entry.id, entry]),
    );
    for (const management of [ROLES_ASSIGN, GRANTS_MANAGE]) {
      expect(entries.get(management)).toMatchObject({
        acceptedScopeTypes: ["example.board"],
        administrative: true,
        approved: { scopeTypes: [] },
        module: null,
        state: "active",
      });
    }
    expect(entries.get("example.notes.read")).toMatchObject({
      acceptedScopeTypes: ["example.board"],
      approved: { scopeTypes: ["example.board"] },
      module: { id: "example", name: "Example Module" },
    });
    expect(entries.get(ROLES_MANAGE)?.acceptedScopeTypes).toEqual([]);
    // Metadata only: no Account anywhere in it.
    for (const person of [ava, owner, pat, sam]) {
      expect(JSON.stringify(catalog.body)).not.toContain(person.id);
    }
    expect((await send(pat, "GET", "/api/v1/permissions")).status).toBe(403);

    // Scope choices: Ava's own coverage at Youth, confirmed by the template's directory, labelled
    // for her; never Adults. No type, or an unscoped owner: nothing enumerated.
    expect(
      await send(ava, "GET", `/api/v1/scope-choices?management=${ROLES_ASSIGN}&type=example.board`),
    ).toEqual({
      body: {
        everywhere: false,
        scopes: [
          { label: "Girls", scope: "example.board:girls" },
          { label: "Youth", scope: "example.board:youth" },
        ],
      },
      status: 200,
    });
    expect(await send(ava, "GET", `/api/v1/scope-choices?management=${GRANTS_MANAGE}`)).toEqual({
      body: { everywhere: false, scopes: [] },
      status: 200,
    });
    expect(
      await send(
        owner,
        "GET",
        `/api/v1/scope-choices?management=${ROLES_ASSIGN}&type=example.board`,
      ),
    ).toEqual({ body: { everywhere: true, scopes: [] }, status: 200 });
    expect(
      (
        await send(
          pat,
          "GET",
          `/api/v1/scope-choices?management=${ROLES_ASSIGN}&type=example.board`,
        )
      ).status,
    ).toBe(403);

    // A listing's scoped rows carry their label for the viewer.
    expect(
      (
        await send(ava, "POST", "/api/v1/grants", {
          permission: "example.notes.read",
          scope: "example.board:girls",
          subjectUserId: sam.id,
        })
      ).status,
    ).toBe(201);
    const listed = await send(ava, "GET", `/api/v1/grants?userId=${sam.id}`);
    expect(
      (listed.body as unknown as { grants: { scope: string; scopeLabel?: string }[] }).grants.map(
        (grant) => [grant.scope, grant.scopeLabel],
      ),
    ).toEqual([["example.board:girls", "Girls"]]);
    const assignments = await send(owner, "GET", `/api/v1/role-assignments?userId=${ava.id}`);
    expect(
      (
        assignments.body as unknown as { assignments: { scope: string; scopeLabel?: string }[] }
      ).assignments.map((assignment) => [assignment.scope, assignment.scopeLabel]),
    ).toEqual([["example.board:youth", "Youth"]]);

    // The Settings flags, each by its route's check: a scoped manager, the owner, and nobody.
    const settings = async (who: Person) =>
      (await send(who, "GET", "/api/v1/dashboard/settings")).body as unknown as {
        readonly access: Readonly<Record<string, boolean>>;
        readonly sections: readonly string[];
      };
    expect(await settings(ava)).toMatchObject({
      access: {
        assignRoles: true,
        editRoles: false,
        findAccount: true,
        inspect: false,
        manageGrants: true,
        review: false,
        roles: true,
      },
      sections: ["access"],
    });
    const ownerSettings = await settings(owner);
    expect(Object.values(ownerSettings.access).every(Boolean)).toBe(true);
    expect(ownerSettings.sections).toEqual(expect.arrayContaining(["accounts", "access"]));
    const nobody = await settings(pat);
    expect(Object.values(nobody.access).some(Boolean)).toBe(false);
    expect(nobody.sections).toEqual([]);
  });

  it("access inspection: your own access, an inspector's recorded view, a refused attempt, and no answer it cannot record (ADR 0092)", async () => {
    const { grant, install, people, role, send } = await administered("inspect");
    const { ava, owner, pat, sam } = people;
    const readers = await role("Readers", [DISPLAY_NAMES]);
    expect(
      (await send(owner, "POST", "/api/v1/role-assignments", { roleId: readers, userId: sam.id }))
        .status,
    ).toBe(201);
    await grant(ava, "core.authorization.access.inspect");

    // Sam's own access, unrecorded.
    const own = await send(sam, "GET", "/api/v1/account/access");
    expect(own.status).toBe(200);
    const names = own.body.access?.permissions.find((entry) => entry.permission === DISPLAY_NAMES);
    expect(names).toMatchObject({
      allowed: true,
      sources: [{ kind: "role", roleName: "Readers" }],
    });
    expect(
      (await send(sam, "GET", `/api/v1/account/access/explain?permission=${DISPLAY_NAMES}`)).body
        .explanation,
    ).toMatchObject({ allowed: true, outcome: "allowed" });
    expect(await stored(install, "access.inspect")).toEqual([]);

    // Ava inspects Sam: answered, and recorded first.
    const inspected = await send(ava, "GET", `/api/v1/accounts/${sam.id}/access`);
    expect(inspected.status).toBe(200);
    expect(inspected.body.access?.permissions.map((entry) => entry.permission)).toEqual(
      own.body.access?.permissions.map((entry) => entry.permission),
    );
    const explained = await send(
      ava,
      "GET",
      `/api/v1/accounts/${sam.id}/access/explain?permission=${DISPLAY_NAMES}`,
    );
    expect(explained.body.explanation).toMatchObject({ allowed: true });
    expect(
      await send(
        ava,
        "GET",
        `/api/v1/accounts/${sam.id}/access/explain?permission=${DISPLAY_NAMES}&scope=x:y`,
      ),
    ).toEqual({ body: { code: "ACCESS_INSPECTION_SCOPE_NOT_ALLOWED" }, status: 400 });
    expect(
      (await stored(install, "access.inspect")).map((record) => [
        record.outcome,
        record.actor_id,
        record.subject_account_id,
        record.metadata,
      ]),
    ).toEqual([
      ["succeeded", ava.id, sam.id, { view: "effective-access" }],
      ["succeeded", ava.id, sam.id, { view: "explanation" }],
    ]);

    // Pat may not, and the attempt is recorded. The gate's one permission is named (ADR 0097 §10).
    expect(await send(pat, "GET", `/api/v1/accounts/${sam.id}/access`)).toEqual({
      body: { code: "AUTHORIZATION_DENIED", permission: "core.authorization.access.inspect" },
      status: 403,
    });
    const refused = (await eventually(install, "access.inspect", 3)).filter(
      (record) => record.outcome === "refused",
    );
    expect(refused).toEqual([
      expect.objectContaining({
        actor_id: pat.id,
        reason_code: "not-permitted",
        subject_account_id: sam.id,
      }),
    ]);

    // A cross-site navigation carrying Ava's cookie: refused before anything, and nothing recorded.
    const before = (await stored(install, "access.inspect")).length;
    const crossSite = await fetch(`${install.origin}/api/v1/accounts/${sam.id}/access`, {
      headers: {
        cookie: ava.cookie,
        "sec-fetch-mode": "navigate",
        "sec-fetch-site": "cross-site",
        "user-agent": browser,
      },
    });
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toEqual({ code: "CROSS_SITE_REQUEST_REFUSED" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await stored(install, "access.inspect")).length).toBe(before);

    // An Account that does not exist.
    expect(await send(ava, "GET", "/api/v1/accounts/u_nobody/access")).toEqual({
      body: { code: "ACCESS_INSPECTION_ACCOUNT_NOT_FOUND" },
      status: 404,
    });

    // The record cannot be written: nothing is answered, and Sam's own view still works.
    await query(
      ownerUrlFor(install.url),
      `CREATE FUNCTION test_refuse_inspect() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF NEW.action = 'access.inspect' THEN RAISE EXCEPTION 'refused by test'; END IF;
         RETURN NEW;
       END $$`,
    );
    await query(
      ownerUrlFor(install.url),
      `CREATE TRIGGER test_refuse_inspect BEFORE INSERT ON ekklesia_core_security_audit
         FOR EACH ROW EXECUTE FUNCTION test_refuse_inspect()`,
    );
    expect(await send(ava, "GET", `/api/v1/accounts/${sam.id}/access`)).toEqual({
      body: { code: "ACCESS_INSPECTION_NOT_RECORDED" },
      status: 503,
    });
    expect((await send(sam, "GET", "/api/v1/account/access")).status).toBe(200);
  });

  it("grants: an expiry change is one attributed record and never an unattributed one; a suspended permission is refused", async () => {
    const { grant, install, people, send } = await administered("grant-expiry");
    const { ava, sam } = people;
    // Each instant computed once: a second reading could fall in the next second.
    const threeDays = inDays(3);
    const thirtyDays = inDays(30);
    const id = await grant(sam, DEVICES, threeDays);
    const unattributed = async () => (await stored(install, "database.change.unattributed")).length;
    const before = await unattributed();

    const changed = await send(people.owner, "PUT", `/api/v1/grants/${id}/expiry`, {
      expiresAt: thirtyDays,
    });
    expect(changed.status).toBe(200);
    expect(changed.body.grant).toMatchObject({ expiresAt: thirtyDays, id });
    const [record] = await stored(install, "grant.expiry.change");
    expect(record).toMatchObject({
      actor_id: people.owner.id,
      outcome: "succeeded",
      subject_account_id: sam.id,
      target_id: id,
    });
    expect(record?.metadata).toEqual({ fromExpiresAt: threeDays, toExpiresAt: thirtyDays });
    expect(await unattributed()).toBe(before);

    // Without grants.manage, Ava may not change it; with grants.manage alone she may not extend
    // what she does not hold, and may shorten it.
    expect(
      (await send(ava, "PUT", `/api/v1/grants/${id}/expiry`, { expiresAt: null })).status,
    ).toBe(403);
    await grant(ava, GRANTS_MANAGE);
    expect(
      (await send(ava, "PUT", `/api/v1/grants/${id}/expiry`, { expiresAt: null })).body,
    ).toEqual({
      code: "AUTHORIZATION_DELEGATION_REFUSED",
      permission: DEVICES,
      reason: "not-held",
    });
    expect(
      (await send(ava, "PUT", `/api/v1/grants/${id}/expiry`, { expiresAt: inDays(1) })).status,
    ).toBe(200);
    // Nor may she grant it.
    expect(
      (await send(ava, "POST", "/api/v1/grants", { permission: DEVICES, subjectUserId: sam.id }))
        .body,
    ).toMatchObject({ reason: "not-held" });

    // A suspended permission is refused even for the owner, whose bypass passes §6.
    await query(
      ownerUrlFor(install.url),
      "update ekklesia_core_permission_record set state = 'dormant' where permission_id = $1",
      [DISPLAY_NAMES],
    );
    expect(
      await send(people.owner, "POST", "/api/v1/grants", {
        permission: DISPLAY_NAMES,
        subjectUserId: sam.id,
      }),
    ).toEqual({
      body: { code: "AUTHORIZATION_GRANT_PERMISSION_SUSPENDED", permission: DISPLAY_NAMES },
      status: 409,
    });
    expect(
      await query(install.url, "select 1 from ekklesia_core_grant where permission_id = $1", [
        DISPLAY_NAMES,
      ]),
    ).toEqual([]);
  });
});

/** What one raw HTTP exchange returned, with the per-request headers removed. */
interface RawExchange {
  readonly status: number;
  readonly head: string;
  readonly body: string;
}

/**
 * Sends one request with its request target **exactly** as given, the way `curl --path-as-is` does.
 * `fetch` would normalise the path first and hide the very spellings these tests are about.
 */
async function rawExchange(
  install: Installation,
  method: string,
  target: string,
  headers: Readonly<Record<string, string>>,
  body?: string,
  localAddress?: string,
): Promise<RawExchange> {
  const { hostname, port } = new URL(install.origin);
  const lines = [
    `${method} ${target} HTTP/1.1`,
    `Host: ${hostname}:${port}`,
    "Connection: close",
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    ...(body === undefined ? [] : [`Content-Length: ${Buffer.byteLength(body)}`]),
  ];
  const request = `${lines.join("\r\n")}\r\n\r\n${body ?? ""}`;
  const received = await new Promise<string>((resolve, reject) => {
    const socket = connect(
      {
        host: hostname,
        port: Number(port),
        ...(localAddress === undefined ? {} : { localAddress }),
      },
      // Written, not ended: a half-close straight after the request can race the server's answer
      // and lose it. `Connection: close` has the server end the exchange once it has answered.
      () => socket.write(request),
    );
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      data += chunk;
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
  const split = received.indexOf("\r\n\r\n");
  const rawHead = received.slice(0, split);
  const status = Number(rawHead.split(" ")[1]);
  const head = rawHead
    .split("\r\n")
    .filter((line) => !/^(date|x-request-id):/iu.test(line))
    .join("\n");
  return { body: received.slice(split + 4), head, status };
}

/** Every route the pinned Better Auth 1.7.19 publishes that Ekklesia does not support (#193). */
const unsupportedEndpoints = [
  { body: { password }, method: "POST", path: "/api/auth/verify-password" },
  {
    body: { image: "https://example.test/x.png", name: "Renamed" },
    method: "POST",
    path: "/api/auth/update-user",
  },
  { method: "GET", path: "/api/auth/list-accounts" },
  { method: "GET", path: "/api/auth/account-info" },
  { body: { newEmail: "moved@example.org" }, method: "POST", path: "/api/auth/change-email" },
  {
    body: {
      currentPassword: password,
      newPassword: replacementPassword,
      revokeOtherSessions: true,
    },
    method: "POST",
    path: "/api/auth/change-password",
  },
  { body: { password }, method: "POST", path: "/api/auth/delete-user" },
  { method: "GET", path: "/api/auth/delete-user/callback?token=x" },
  { method: "GET", path: "/api/auth/get-session" },
  { body: {}, method: "POST", path: "/api/auth/get-session" },
  { method: "GET", path: "/api/auth/list-sessions" },
  { body: { arbitrary: "value" }, method: "POST", path: "/api/auth/update-session" },
  { body: { provider: "google" }, method: "POST", path: "/api/auth/link-social" },
  { body: { providerId: "credential" }, method: "POST", path: "/api/auth/unlink-account" },
  { body: { provider: "google" }, method: "POST", path: "/api/auth/sign-in/social" },
  { method: "GET", path: "/api/auth/callback/google" },
  { body: {}, method: "POST", path: "/api/auth/callback/google" },
  { body: { providerId: "google" }, method: "POST", path: "/api/auth/get-access-token" },
  { body: { providerId: "google" }, method: "POST", path: "/api/auth/refresh-token" },
  { method: "GET", path: "/api/auth/error" },
  { method: "GET", path: "/api/auth/ok" },
] as const;

describe("Better Auth endpoints Ekklesia does not support (#193)", () => {
  it("never tells a signed-in session whether a password is right, at production limits, and records nothing", async () => {
    const install = await installation("verify-password", { productionRateLimits: true });
    // Better Auth 1.7.19 keeps its in-memory rate-limit counters in one module-level map, keyed by
    // client address and path and shared by every instance in the process, so the sign-ins other
    // tests in this file made from 127.0.0.1 would count here. This client gets its own address.
    const client = "127.0.0.2";
    const json = {
      "Content-Type": "application/json",
      Origin: dashboardOrigin,
      "User-Agent": browser,
    };
    const send = (target: string, body: unknown, extra: Readonly<Record<string, string>> = {}) =>
      rawExchange(install, "POST", target, { ...json, ...extra }, JSON.stringify(body), client);

    const email = "guessed@example.org";
    await install.createIdentity(email);
    const unverified = await send("/api/auth/sign-in/email", { email, password });
    expect(unverified.status).toBe(403);
    await fetch(extractLink(install.mail.delivered.at(-1), "/verify-email"), {
      redirect: "manual",
    });
    const signedIn = await send("/api/auth/sign-in/email", { email, password });
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.head.match(/^set-cookie:\s*([^;]+)/imu)?.[1];
    expect(cookie).toBeDefined();
    const session = { Cookie: cookie ?? "" };
    const id = await accountId(install, email);
    const recordsBefore = (await stored(install)).length;

    const right = await send("/api/auth/verify-password", { password }, session);
    const wrong = await send(
      "/api/auth/verify-password",
      { password: "not the password" },
      session,
    );
    expect(right).toEqual(wrong);
    expect(right.status).toBe(404);
    expect(JSON.parse(right.body)).toEqual({ code: "NOT_FOUND" });

    // The auditor's reproduction: 300 guesses. Before the fix, 100 were evaluated (400) and 200
    // were rate-limited (429). Now none is evaluated, and none is even counted by the limiter.
    const statuses = new Set<number>();
    for (let batch = 0; batch < 10; batch += 1) {
      const answers = await Promise.all(
        Array.from({ length: 30 }, (_unused, index) =>
          send("/api/auth/verify-password", { password: `guess ${batch}-${index}` }, session),
        ),
      );
      for (const answer of answers) {
        statuses.add(answer.status);
      }
    }
    expect([...statuses]).toEqual([404]);

    // The session still works, nothing was recorded, and the password still signs in.
    const principal = await fetch(`${install.origin}/api/v1/principal`, {
      headers: { cookie: cookie ?? "" },
    });
    expect(await principal.json()).toEqual({ kind: "authenticated", userId: id });
    expect((await stored(install)).length).toBe(recordsBefore);
    expect((await send("/api/auth/sign-in/email", { email, password })).status).toBe(200);
  });

  it("refuses every other unsupported endpoint identically and changes nothing", async () => {
    const install = await installation("unsupported");
    const id = await verifiedAccount(install, "owner-of@example.org");
    const { cookie } = await signIn(install, "owner-of@example.org");
    const session = { cookie: cookie ?? "" };
    const snapshot = async () =>
      query(
        install.url,
        `select u.name, u.email, u.image, a.password,
                (select count(*) from ekklesia_core_session s where s.user_id = u.id) as sessions
           from ekklesia_core_user u join ekklesia_core_account a on a.user_id = u.id
          where u.id = $1`,
        [id],
      );
    const before = await snapshot();
    const recordsBefore = (await stored(install)).length;

    for (const endpoint of unsupportedEndpoints) {
      const response = await fetch(`${install.origin}${endpoint.path}`, {
        ...("body" in endpoint ? { body: JSON.stringify(endpoint.body) } : {}),
        headers: {
          ...session,
          "content-type": "application/json",
          origin: dashboardOrigin,
          "user-agent": browser,
        },
        method: endpoint.method,
        redirect: "manual",
      });
      const seen = await observable(response);
      expect({ ...seen, endpoint: endpoint.path }).toMatchObject({
        body: JSON.stringify({ code: "NOT_FOUND" }),
        endpoint: endpoint.path,
        status: 404,
      });
      expect(seen.headers["cache-control"]).toBe("no-store");
      expect(seen.headers["set-cookie"]).toBeUndefined();
      expect(seen.headers["access-control-allow-origin"]).toBe(dashboardOrigin);
    }

    expect(await snapshot()).toEqual(before);
    expect((await stored(install)).length).toBe(recordsBefore);
  });

  it("cannot be reached by another method or another spelling of the path", async () => {
    const install = await installation("spellings");
    await verifiedAccount(install, "spelled@example.org");
    const { cookie } = await signIn(install, "spelled@example.org");
    const headers = {
      "Content-Type": "application/json",
      Cookie: cookie ?? "",
      Origin: dashboardOrigin,
      "User-Agent": browser,
    };
    const answer = (method: string, target: string, secret: string) =>
      rawExchange(
        install,
        method,
        target,
        headers,
        method === "GET" || method === "HEAD" ? undefined : JSON.stringify({ password: secret }),
      );

    const spellings = [
      "/api/auth/verify-password",
      "/api/auth/verify-password/",
      "/api/auth/verify-password//",
      "/api/auth//verify-password",
      "/api//auth/verify-password",
      "/api/auth/Verify-Password",
      "/api/auth/VERIFY-PASSWORD",
      "/API/AUTH/verify-password",
      "/api/auth/%76erify-password",
      "/api/auth/verify%2Dpassword",
      "/api/auth/verify%2dpassword",
      "/api/auth/verify-password%2F",
      "/api/auth%2Fverify-password",
      "/api/auth/./verify-password",
      "/api/auth/x/../verify-password",
      "/api/auth/%2e/verify-password",
      "/api/auth/%2E%2E/auth/verify-password",
      "/api/auth/sign-in/../verify-password",
      "/api/auth/sign-in/email/../../verify-password",
      "/api/auth/reset-password/../verify-password",
      "/api/auth/reset-password/x%2F..%2F..%2Fverify-password",
      "/api/auth/verify-password;x",
      "/api/auth/verify-password%00",
      "/api/auth/verify-password%20",
      "/api/auth/verify-password?callbackURL=/",
      "/api/auth/verify-password#fragment",
      "http://127.0.0.1/api/auth/verify-password",
    ];
    for (const target of spellings) {
      const right = await answer("POST", target, password);
      const wrong = await answer("POST", target, "not the password");
      expect({ target, ...right }).toEqual({ target, ...wrong });
      expect({ target, status: right.status }).toEqual({ target, status: 404 });
      expect(right.body).not.toMatch(/INVALID_PASSWORD|"status":true/u);
    }

    for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE"]) {
      const right = await answer(method, "/api/auth/verify-password", password);
      const wrong = await answer(method, "/api/auth/verify-password", "not the password");
      expect({ method, ...right }).toEqual({ method, ...wrong });
      expect({ method, status: right.status }).toEqual({ method, status: 404 });
    }
    // An `OPTIONS` with an `Origin` is a CORS preflight. The CORS middleware answers it before the
    // allow list or Better Auth is reached, with no body, whatever the password.
    const preflight = await answer("OPTIONS", "/api/auth/verify-password", password);
    expect(preflight).toEqual(await answer("OPTIONS", "/api/auth/verify-password", "not it"));
    expect(preflight).toMatchObject({ body: "", status: 204 });
  });

  it("keeps every supported flow working, with its audit records", async () => {
    const install = await installation("supported");
    const id = await verifiedAccount(install, "everyday@example.org");
    expect(await eventually(install, "auth.email.verified", 1)).toHaveLength(1);

    // Sign in twice, then end the other session and then every session.
    const first = await signIn(install, "everyday@example.org");
    expect(first.response.status).toBe(200);
    await signIn(install, "everyday@example.org");
    const others = await post(
      install,
      "/api/auth/revoke-other-sessions",
      {},
      { cookie: first.cookie ?? "" },
    );
    expect(others.status).toBe(200);
    const [kept] = await query<{ token: string }>(
      install.url,
      "select token from ekklesia_core_session where user_id = $1",
      [id],
    );
    const one = await post(
      install,
      "/api/auth/revoke-session",
      { token: kept?.token ?? "" },
      { cookie: first.cookie ?? "" },
    );
    expect(one.status).toBe(200);
    const again = await signIn(install, "everyday@example.org");
    const all = await post(
      install,
      "/api/auth/revoke-sessions",
      {},
      { cookie: again.cookie ?? "" },
    );
    expect(all.status).toBe(200);
    expect(await eventually(install, "auth.sessions.revoke", 3)).toHaveLength(3);

    const last = await signIn(install, "everyday@example.org");
    const out = await post(install, "/api/auth/sign-out", {}, { cookie: last.cookie ?? "" });
    expect(out.status).toBe(200);
    expect(await eventually(install, "auth.signout", 1)).toHaveLength(1);

    // Reset through the emailed link and the Dashboard's form.
    const request = await post(install, "/api/auth/request-password-reset", {
      email: "everyday@example.org",
    });
    expect(request.status).toBe(200);
    const link = extractLink(install.mail.delivered.at(-1), "/reset-password/");
    const landing = await fetch(link, { redirect: "manual" });
    expect(landing.status).toBe(302);
    const token = new URL(landing.headers.get("location") ?? "", dashboardOrigin).searchParams.get(
      "token",
    );
    expect(token).toMatch(/^[A-Za-z0-9]+$/u);
    const reset = await post(install, "/api/auth/reset-password", {
      newPassword: replacementPassword,
      token,
    });
    expect(reset.status).toBe(200);
    expect(await eventually(install, "auth.password.changed", 1)).toHaveLength(1);
    expect(
      (await signIn(install, "everyday@example.org", replacementPassword)).response.status,
    ).toBe(200);

    // The standalone resend, and public sign-up, which this installation refuses as configured:
    // the request reached Better Auth and was answered by it, not by the allow list.
    const resend = await post(install, "/api/auth/send-verification-email", {
      email: "everyday@example.org",
    });
    expect(resend.status).toBe(200);
    const signUp = await post(install, "/api/auth/sign-up/email", {
      email: "newcomer@example.org",
      name: "Newcomer",
      password,
    });
    expect(signUp.status).toBe(400);
    expect(await signUp.json()).toMatchObject({ code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" });

    // Better Auth's own answer to a wrong password at sign-in is unchanged.
    const refused = await signIn(install, "everyday@example.org", "not the password");
    expect(refused.response.status).toBe(401);
    expect(await refused.response.json()).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
  });
});

describe("a deactivated Account (ADR 0088 §4)", () => {
  const principalOf = async (install: Installation, cookie: string | undefined) => {
    const response = await fetch(`${install.origin}/api/v1/principal`, {
      headers: cookie === undefined ? {} : { cookie },
    });
    return (await response.json()) as { readonly kind: string };
  };
  const owner = async (install: Installation) => {
    const client = new Client({ connectionString: ownerUrlFor(install.url) });
    await client.connect();
    return client;
  };

  it("cannot sign in: a clean 403 after its password, recorded as account-inactive, and no session", async () => {
    const install = await installation("deactivated-signin");
    const id = await verifiedAccount(install, "leaver@example.org");
    const client = await owner(install);
    try {
      await deactivateAccount(client, { accountId: id, actor: { kind: "operator" } });
    } finally {
      await client.end();
    }
    const refused = await signIn(install, "leaver@example.org");
    expect(refused.response.status).toBe(403);
    expect(await refused.response.json()).toMatchObject({ code: "ACCOUNT_DEACTIVATED" });
    expect(refused.cookie).toBeUndefined();
    // A wrong password still says only that: the status is never revealed without the password.
    const wrong = await signIn(install, "leaver@example.org", "not the password");
    expect(wrong.response.status).toBe(401);
    const failures = await eventually(install, "auth.signin.failed", 3);
    expect(failures.at(-2)).toMatchObject({
      reason_code: "account-inactive",
      subject_account_id: id,
    });
    expect(failures.at(-1)).toMatchObject({ reason_code: "invalid-credentials" });
    expect(
      await query(install.url, "select id from ekklesia_core_session where user_id = $1", [id]),
    ).toEqual([]);
  });

  it("answers a sign-in that loses the race with a deactivation the same 403, recorded as account-inactive, with no session (review of #243)", async () => {
    const install = await installation("deactivated-race");
    const id = await verifiedAccount(install, "racer@example.org");
    const client = await owner(install);
    const observer = new Client({ connectionString: adminUrlFor(install.url) });
    await observer.connect();
    try {
      // The deactivation is written but not committed: the sign-in's status check sees an active
      // Account, checks the password, and its session insert then waits on the Account's row.
      await client.query("BEGIN");
      await client.query("INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)", [id]);
      const signingIn = signIn(install, "racer@example.org");
      const deadline = Date.now() + 10_000;
      for (;;) {
        const waiting = await observer.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if (waiting.rows.length > 0) {
          break;
        }
        if (Date.now() > deadline) {
          throw new IntegrationHarnessError("The sign-in never waited on the deactivation.");
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await client.query("COMMIT");
      const refused = await signingIn;
      expect(refused.response.status).toBe(403);
      expect(await refused.response.json()).toEqual({
        code: "ACCOUNT_DEACTIVATED",
        message: "This account cannot sign in.",
      });
      expect(refused.cookie).toBeUndefined();
    } finally {
      await client.end().catch(() => undefined);
      await observer.end().catch(() => undefined);
    }
    // An incorrect password is still only that, before and after.
    const wrong = await signIn(install, "racer@example.org", "not the password");
    expect(wrong.response.status).toBe(401);
    // The first is the verification setup's own unverified sign-in.
    const failures = await eventually(install, "auth.signin.failed", 3);
    expect(failures.map((record) => record.reason_code)).toEqual([
      "email-unverified",
      "account-inactive",
      "invalid-credentials",
    ]);
    expect(failures[1]).toMatchObject({ subject_account_id: id, target_id: id });
    expect(
      await query(install.url, "select id from ekklesia_core_session where user_id = $1", [id]),
    ).toEqual([]);
  });

  it("leaves an unrelated failure to create a session an unclassified 500, with no sign-in record", async () => {
    const install = await installation("session-store-down");
    const id = await verifiedAccount(install, "steady@example.org");
    const ownerUrl = ownerUrlFor(install.url);
    // A session store that refuses every insert, for a reason that is not a deactivation.
    await query(
      ownerUrl,
      `CREATE FUNCTION test_refuse_session() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'session store unavailable'; END; $$`,
    );
    await query(
      ownerUrl,
      `CREATE TRIGGER test_refuse_session BEFORE INSERT ON ekklesia_core_session
         FOR EACH ROW EXECUTE FUNCTION test_refuse_session()`,
    );
    const failed = await signIn(install, "steady@example.org");
    expect(failed.response.status).toBe(500);
    expect(failed.cookie).toBeUndefined();
    const body = await failed.response.text();
    for (const leaked of [
      "ACCOUNT_DEACTIVATED",
      "session store",
      "P0001",
      "ekklesia_core_session",
    ]) {
      expect(body).not.toContain(leaked);
    }
    await query(ownerUrl, "DROP TRIGGER test_refuse_session ON ekklesia_core_session");
    await query(ownerUrl, "DROP FUNCTION test_refuse_session()");
    // The next failure's record is the only one: the 500 was recorded as no sign-in failure.
    const wrong = await signIn(install, "steady@example.org", "not the password");
    expect(wrong.response.status).toBe(401);
    // Besides the verification setup's own unverified sign-in.
    const failures = await eventually(install, "auth.signin.failed", 2);
    expect(failures.map((record) => record.reason_code)).toEqual([
      "email-unverified",
      "invalid-credentials",
    ]);
    expect(
      await query(install.url, "select id from ekklesia_core_session where user_id = $1", [id]),
    ).toEqual([]);
  });

  it("ends its sessions however its status is written, so neither Core nor Better Auth's own endpoints accept them", async () => {
    const install = await installation("deactivated-direct");
    const id = await verifiedAccount(install, "holder@example.org");
    const { cookie } = await signIn(install, "holder@example.org");
    expect((await principalOf(install, cookie)).kind).toBe("authenticated");
    // A status row written directly, as the owner (not through the command).
    const client = await owner(install);
    try {
      await client.query("INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)", [id]);
    } finally {
      await client.end();
    }
    expect(
      await query(install.url, "select id from ekklesia_core_session where user_id = $1", [id]),
    ).toEqual([]);
    expect((await principalOf(install, cookie)).kind).toBe("anonymous");
  });

  it("refuses a session it still holds at principal resolution alone (layer 1)", async () => {
    const install = await installation("deactivated-layer-1");
    const id = await verifiedAccount(install, "survivor@example.org");
    const { cookie } = await signIn(install, "survivor@example.org");
    // Only a superuser can stop the status table's session ending: that leaves a session in place,
    // which principal resolution must still refuse.
    await query(
      adminUrlFor(install.url),
      "ALTER TABLE ekklesia_core_account_status DISABLE TRIGGER ekklesia_core_account_status_end_sessions",
    );
    try {
      await query(
        adminUrlFor(install.url),
        "INSERT INTO ekklesia_core_account_status (user_id) VALUES ($1)",
        [id],
      );
    } finally {
      await query(
        adminUrlFor(install.url),
        "ALTER TABLE ekklesia_core_account_status ENABLE ALWAYS TRIGGER ekklesia_core_account_status_end_sessions",
      );
    }
    expect(
      await query(install.url, "select id from ekklesia_core_session where user_id = $1", [id]),
    ).toHaveLength(1);
    expect((await principalOf(install, cookie)).kind).toBe("anonymous");
    const account = await fetch(`${install.origin}/api/v1/account`, {
      headers: { cookie: cookie ?? "" },
    });
    // Anonymous now: the authenticated baseline is refused.
    expect(account.status).toBe(403);
  });

  it("signs in afresh once reactivated, and its old sessions stay ended", async () => {
    const install = await installation("reactivated");
    const id = await verifiedAccount(install, "returner@example.org");
    const before = await signIn(install, "returner@example.org");
    const client = await owner(install);
    try {
      expect(
        await deactivateAccount(client, { accountId: id, actor: { kind: "operator" } }),
      ).toEqual({ changed: true, sessionsEnded: 1 });
      expect((await principalOf(install, before.cookie)).kind).toBe("anonymous");
      await reactivateAccount(client, { accountId: id, actor: { kind: "operator" } });
    } finally {
      await client.end();
    }
    // The old cookie names a deleted session: still nobody.
    expect((await principalOf(install, before.cookie)).kind).toBe("anonymous");
    const after = await signIn(install, "returner@example.org");
    expect(after.response.status).toBe(200);
    expect((await principalOf(install, after.cookie)).kind).toBe("authenticated");
  });
});

describe("a role holder passes a real route gate (ADR 0076 §5, ADR 0090)", () => {
  it("lets a member who is not an owner list devices through a role, and stops at the role's archival", async () => {
    const install = await installation("role-gate");
    const id = await verifiedAccount(install, "steward@example.org");
    const { cookie } = await signIn(install, "steward@example.org");
    const devices = async () =>
      (
        await fetch(`${install.origin}/api/v1/devices`, {
          headers: { cookie: cookie ?? "", origin: dashboardOrigin },
        })
      ).status;
    expect(await devices()).toBe(403);
    // The API's start recorded Core's permissions; a role holding `core.devices.manage` is created and
    // assigned through Core's role store, as task 17's routes will.
    const handle = createAuthorizationDrizzleDatabase(install.url);
    try {
      const roles = createRoleStore(handle.db, {
        registry: createPermissionRegistry(CORE_PERMISSION_DECLARATIONS),
      });
      const role = await roles.createRole({
        actor: SYSTEM_ACTOR,
        name: "Display stewards",
        permissions: [parsePermissionId("core.devices.manage")],
      });
      await roles.assignRole({ actor: SYSTEM_ACTOR, roleId: role.id, userId: id as never });
      expect(await query(install.url, "select 1 from ekklesia_core_platform_owner")).toEqual([]);
      expect(await devices()).toBe(200);
      await roles.archiveRole({ actor: SYSTEM_ACTOR, roleId: role.id });
      expect(await devices()).toBe(403);
    } finally {
      await handle.close();
    }
  });
});

describe("another module's scope type follows its installed owner, through the server's own wiring (ADR 0076 §2; review of #254)", () => {
  const ROSTERS = parsePermissionId("rosters.read");

  /** `rosters` alone: its `rosters.read` accepts the template's `example.board` (an optional
   * dependency), and a route is gated at a board. The template is not installed. */
  async function rostersOnly(): Promise<string> {
    const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-authaudit-rosters-"));
    openResources.push(async () => await rm(directory, { force: true, recursive: true }));
    const module = path.join(directory, "rosters");
    await mkdir(path.join(module, "dist/server"), { recursive: true });
    await writeFile(
      path.join(module, "package.json"),
      JSON.stringify({
        ekklesia: { layer: "module" },
        name: "@test/rosters",
        type: "module",
        version: "0.1.0",
      }),
    );
    await writeFile(
      path.join(module, "ekklesia.module.json"),
      JSON.stringify({
        manifestVersion: 10,
        id: "rosters",
        name: "Rosters",
        version: "0.1.0",
        compatibility: { moduleSdk: ">=0.2.0 <0.3.0", platform: ">=0.2.10 <0.3.0" },
        dependencies: { modules: { optional: { example: ">=0.1.0" } } },
        capabilities: [],
        permissions: [
          {
            baseline: "restricted",
            description: "Read rosters.",
            id: "rosters.read",
            protection: "internal",
            scopes: ["example.board"],
          },
        ],
        entrypoints: { server: "./dist/server/index.js" },
      }),
    );
    await writeFile(
      path.join(module, "dist/server/index.js"),
      `export default { id: "rosters", version: "0.1.0",
         register(context) {
           context.http.route({ method: "GET", path: "/boards/:boardId", permission: "rosters.read",
             scope: { param: "boardId", type: "example.board" }, maxBodyBytes: 0,
             async handler() { return Response.json({ ok: true }); } });
         } };`,
    );
    return directory;
  }

  /** `rosters`, and an `example` that is installed but no longer declares `example.board`. */
  async function rostersAndAnOwnerWithoutTheType(): Promise<string> {
    const directory = await rostersOnly();
    const owner = path.join(directory, "example");
    await mkdir(path.join(owner, "dist/server"), { recursive: true });
    await writeFile(
      path.join(owner, "package.json"),
      JSON.stringify({
        ekklesia: { layer: "module" },
        name: "@test/example-without-boards",
        type: "module",
        version: "0.2.0",
      }),
    );
    await writeFile(
      path.join(owner, "ekklesia.module.json"),
      JSON.stringify({
        manifestVersion: 10,
        id: "example",
        name: "Example",
        version: "0.2.0",
        compatibility: { moduleSdk: ">=0.2.0 <0.3.0", platform: ">=0.2.10 <0.3.0" },
        capabilities: [],
        permissions: [],
        scopeTypes: [],
        entrypoints: { server: "./dist/server/index.js" },
      }),
    );
    await writeFile(
      path.join(owner, "dist/server/index.js"),
      'export default { id: "example", version: "0.2.0", register() {} };',
    );
    return directory;
  }

  it("leaves what is preserved at it inert, and gives no grant, role, or assignment at it", async () => {
    await ownerless(await rostersOnly(), "xmodule");
  });

  it("does the same when its owner is installed but no longer declares the type", async () => {
    await ownerless(await rostersAndAnOwnerWithoutTheType(), "xmodule-undeclared");
  });

  async function ownerless(modulesDirectory: string, label: string): Promise<void> {
    const install = await installation(label, { modulesDirectory });
    const people: Record<
      "owner" | "ava" | "pat",
      { readonly id: string; readonly cookie: string }
    > = {} as never;
    for (const name of ["owner", "ava", "pat"] as const) {
      const id = await verifiedAccount(install, `${name}@example.org`);
      const { cookie } = await signIn(install, `${name}@example.org`);
      people[name] = { cookie: cookie ?? "", id };
    }
    const handle = createAuthorizationDrizzleDatabase(install.url);
    let roleId: string;
    try {
      await bootstrapPlatformOwner(handle.db, { userId: parseEkklesiaUserId(people.owner.id) });
      // Preserved from when the template was installed: written by stores told nothing of what is
      // installed now.
      await createAuthorizationStore(handle.db).createGrant({
        actor: SYSTEM_ACTOR,
        permission: ROSTERS,
        scope: "example.board:alpha" as never,
        sourceKind: "explicit",
        userId: people.ava.id as never,
      });
      const role = await createRoleStore(handle.db, {
        registry: createPermissionRegistry([
          ...CORE_PERMISSION_DECLARATIONS,
          { baseline: "restricted", description: "Read rosters.", id: ROSTERS },
        ]),
      }).createRole({
        actor: SYSTEM_ACTOR,
        name: "Board rosters",
        permissions: [ROSTERS],
        scopeType: "example.board",
      });
      roleId = role.id;
    } finally {
      await handle.close();
    }
    const send = async (
      who: { readonly cookie: string },
      method: string,
      pathname: string,
      body?: unknown,
    ) => {
      const response = await fetch(`${install.origin}${pathname}`, {
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          cookie: who.cookie,
          origin: dashboardOrigin,
          "user-agent": browser,
        },
        method,
      });
      return {
        body: (await response.json()) as { readonly code?: string },
        status: response.status,
      };
    };

    // The route works, for an unscoped holder.
    expect(
      (
        await send(people.owner, "POST", "/api/v1/grants", {
          permission: "rosters.read",
          subjectUserId: people.pat.id,
        })
      ).status,
    ).toBe(201);
    expect((await send(people.pat, "GET", "/api/v1/modules/rosters/boards/alpha")).status).toBe(
      200,
    );
    // The evaluator: Ava's grant at a board of a module that is not installed counts for nothing.
    expect((await send(people.ava, "GET", "/api/v1/modules/rosters/boards/alpha")).status).toBe(
      403,
    );
    // The grant store: nothing new at the type.
    expect(
      await send(people.owner, "POST", "/api/v1/grants", {
        permission: "rosters.read",
        scope: "example.board:beta",
        subjectUserId: people.pat.id,
      }),
    ).toMatchObject({ body: { code: "AUTHORIZATION_GRANT_SCOPE_NOT_ACCEPTED" }, status: 400 });
    // The role store: neither a role bound to the type nor an assignment at it.
    expect(
      await send(people.owner, "POST", "/api/v1/roles", {
        name: "More rosters",
        permissions: ["rosters.read"],
        scopeType: "example.board",
      }),
    ).toMatchObject({ body: { code: "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED" }, status: 400 });
    expect(
      await send(people.owner, "POST", "/api/v1/role-assignments", {
        roleId,
        scope: "example.board:beta",
        userId: people.pat.id,
      }),
    ).toMatchObject({ body: { code: "ROLE_PERMISSION_SCOPE_NOT_ACCEPTED" }, status: 400 });
  }
});
