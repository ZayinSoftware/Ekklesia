import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createBootstrapIdentityCreator,
  createIdentityConfig,
  createIdentityDrizzleDatabase,
  createIdentityDrizzleView,
  createIdentityRuntime,
  createPasswordBreachChecker,
  httpsRangeTransport,
  type PasswordBreachChecker,
  type PasswordRefusalEvent,
} from "@ekklesia/core/identity";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { hashPassword } from "better-auth/crypto";
import { Client, Pool, type QueryResultRow } from "pg";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import { closedPort, type RangeServer, startRangeServer } from "./support/range-server.js";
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
 * ADR 0101's password policy, pull request 1, end to end on PostgreSQL: the real API, Better Auth's
 * real endpoints, the runtime role, and a real SMTP server whose reset links are followed.
 *
 * These are the mandatory proofs of ADR 0101 §2 (every setting path classified and evaluated, §2a's
 * authoritative context, fail-closed resolution), and one test for each point the maintainer named
 * for this pull request: the PostgreSQL proofs, the reset limiter's trusted client address,
 * concurrent request isolation, reset tokens and sessions preserved on a refused or failed
 * evaluation, existing passwords, and audit suppression and credential privacy. The single-use
 * handoff belongs to pull request 3 (the breach check), where it is tested.
 */
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const trackedDatabases = new Set<string>();
let databaseCounter = 0;

const dashboardOrigin = "http://dashboard.localhost:5173";
const integrationSecret = "integration-test-secret-0123456789abcdefgh";
const password = "correct horse battery staple";
const strong = "tangerine bicycle lantern";
/** On the bundled list, and accepted by §5's rules (ADR 0101 §4). */
const LISTED = "manchesterunited";
const browser = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";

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

async function freshInstallation(label: string): Promise<string> {
  databaseCounter += 1;
  const name =
    `ekk_pwpolicy_${label}_${databaseCounter}_${randomBytes(4).toString("hex")}`.toLowerCase();
  await query(adminDatabaseUrl(), `create database "${name}"`);
  await provisionDatabaseRoles(name, []);
  trackedDatabases.add(name);
  const url = restrictedDatabaseFor(name).runtimeUrl;
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-pwpolicy-no-modules-"));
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

/**
 * A pool for one test, closed after it. Its idle connections are terminated when the test's database
 * is dropped, so a connection error is expected then, and is never an uncaught exception.
 */
function testPool(connectionString: string): Pool {
  const pool = new Pool({ connectionString, max: 2 });
  pool.on("error", () => undefined);
  openResources.push(async () => await pool.end());
  return pool;
}

afterEach(async () => {
  vi.restoreAllMocks();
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

interface Installation {
  readonly url: string;
  readonly api: RunningApi;
  readonly origin: string;
  readonly delivered: string[];
  readonly create: (email: string, name: string) => Promise<void>;
}

async function installation(
  label: string,
  options: {
    readonly productionRateLimits?: boolean;
    readonly publicSignupEnabled?: boolean;
    readonly clientAddress?: { mode: string; header: string; trustedProxies: string[] };
    readonly passwordListLocation?: URL;
    readonly breachChecker?: PasswordBreachChecker;
    /** `EKKLESIA_PASSWORD_BREACH_CHECK`, raw, through the API's own configuration. */
    readonly passwordBreachCheck?: string;
  } = {},
): Promise<Installation> {
  const url = await freshInstallation(label);
  const mail = await startMailServer();
  const identity = createIdentityDrizzleDatabase(url, {});
  openResources.push(async () => {
    await identity.close().catch(() => undefined);
  });
  const apiPort = await reservePort();
  const origin = `http://127.0.0.1:${apiPort}`;
  const config = createApiRuntimeConfig(
    {
      ...(options.clientAddress === undefined ? {} : { clientAddress: options.clientAddress }),
      databaseUrl: url,
      moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
      host: "127.0.0.1",
      identity: {
        baseUrl: origin,
        dashboardOrigin,
        publicSignupEnabled: options.publicSignupEnabled === true,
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
      ...(options.passwordBreachCheck === undefined
        ? {}
        : { passwordBreachCheck: options.passwordBreachCheck }),
      port: apiPort,
    },
    { environment: "development" },
  );
  const api = await startApi(config, {
    ...(options.productionRateLimits === true
      ? {}
      : { rateLimitOverride: { max: 1000, window: 1 } }),
    ...(options.passwordListLocation === undefined
      ? {}
      : { passwordListLocation: options.passwordListLocation }),
    ...(options.breachChecker === undefined ? {} : { breachChecker: options.breachChecker }),
  });
  openResources.push(async () => {
    await api.shutdown().catch(() => undefined);
  });
  const creator = createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT);
  return {
    api,
    create: async (email, name) => {
      await creator({ email, name, password });
      await query(url, "update ekklesia_core_user set email_verified = true where email = $1", [
        email,
      ]);
    },
    delivered: mail.delivered,
    origin,
    url,
  };
}

async function post(
  install: { readonly origin: string },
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

async function signIn(install: Installation, email: string, secret = password): Promise<string> {
  const response = await post(install, "/api/auth/sign-in/email", { email, password: secret });
  expect(response.status, "sign-in").toBe(200);
  const cookie = response.headers.get("set-cookie")?.split(",")[0]?.split(";")[0]?.trim();
  if (cookie === undefined) {
    throw new IntegrationHarnessError("No session cookie was set.");
  }
  return cookie;
}

async function principal(install: Installation, cookie: string): Promise<string> {
  const response = await fetch(`${install.origin}/api/v1/principal`, {
    headers: { cookie, origin: dashboardOrigin },
  });
  return ((await response.json()) as { kind: string }).kind;
}

async function resetToken(install: Installation, email: string): Promise<string> {
  install.delivered.length = 0;
  const response = await post(install, "/api/auth/request-password-reset", {
    email,
    redirectTo: `${dashboardOrigin}/reset-password`,
  });
  expect(response.status).toBe(200);
  const deadline = Date.now() + 10_000;
  while (install.delivered.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const decoded = (install.delivered.at(-1) ?? "")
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

/** The token's reset row, in the only form one is stored in now: hashed (ADR 0121 §1). */
async function verificationRows(url: string, token: string): Promise<number> {
  const stored = `reset-password-sha256:${createHash("sha256").update(`reset-password:${token}`, "utf8").digest("base64url")}`;
  const rows = await query<{ count: string }>(
    url,
    "select count(*)::text as count from ekklesia_core_verification where identifier = $1",
    [stored],
  );
  return Number(rows[0]?.count ?? "0");
}

async function accountId(url: string, email: string): Promise<string> {
  const [row] = await query<{ id: string }>(
    url,
    "select id from ekklesia_core_user where email = $1",
    [email],
  );
  if (row === undefined) {
    throw new IntegrationHarnessError("No such Account.");
  }
  return row.id;
}

interface AuditRow {
  readonly action: string;
  readonly outcome: string;
  readonly reason_code: string | null;
  readonly subject_account_id: string | null;
  readonly correlation_id: string | null;
  readonly metadata: Record<string, unknown>;
  readonly everything: string;
}

async function auditRows(url: string, action: string): Promise<AuditRow[]> {
  return await query<AuditRow>(
    url,
    `select action, outcome, reason_code, subject_account_id, correlation_id, metadata,
            row_to_json(r)::text as everything
       from ekklesia_core_security_audit r where action = $1 order by position`,
    [action],
  );
}

/** Boundary records are written after the response; waits, bounded, for the expected count. */
async function auditRowsOnceWritten(
  url: string,
  action: string,
  expected: number,
): Promise<AuditRow[]> {
  const deadline = Date.now() + 10_000;
  let rows = await auditRows(url, action);
  while (rows.length < expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    rows = await auditRows(url, action);
  }
  return rows;
}

async function failureCode(response: Response): Promise<unknown> {
  return ((await response.json()) as { code?: unknown }).code;
}

describe("the password seam on PostgreSQL (ADR 0101 §2, §2a)", () => {
  it("evaluates a reset with the Account the token names, and refuses its predictable password", async () => {
    const install = await installation("reset");
    const email = "pat.smith@example.test";
    await install.create(email, "Pat Smith");
    const token = await resetToken(install, email);

    const refused = await post(install, "/api/auth/reset-password", {
      newPassword: "PatSmith2015!!!",
      token,
    });
    expect(refused.status).toBe(400);
    expect(await failureCode(refused)).toBe("PASSWORD_PREDICTABLE");

    const accepted = await post(install, "/api/auth/reset-password", {
      newPassword: strong,
      token,
    });
    expect(accepted.status).toBe(200);
    await signIn(install, email, strong);
  });

  it("evaluates development sign-up, the same way whether or not the address exists", async () => {
    const install = await installation("signup", { publicSignupEnabled: true });
    await install.create("taken@example.test", "Taken Member");
    for (const email of ["taken@example.test", "fresh@example.test"]) {
      const refused = await post(install, "/api/auth/sign-up/email", {
        email,
        name: "Morgan",
        password: "passwordpassword",
      });
      expect(refused.status, email).toBe(400);
      expect(await failureCode(refused), email).toBe("PASSWORD_COMMON");
    }
    const created = await post(install, "/api/auth/sign-up/email", {
      email: "fresh@example.test",
      name: "Morgan",
      password: strong,
    });
    expect(created.status).toBe(200);
  });

  it("passes sign-in's timing hash through: a weak password at sign-in is a credential failure, never a policy one", async () => {
    const install = await installation("signin");
    const response = await post(install, "/api/auth/sign-in/email", {
      email: "nobody@example.test",
      password: "short",
    });
    expect(response.status).toBe(401);
    expect(await failureCode(response)).toBe("INVALID_EMAIL_OR_PASSWORD");
    expect(await auditRows(install.url, "auth.password.refused")).toEqual([]);
  });

  it("uses the church's name as it is set now: a password made from it is refused (ADR 0102 §9)", async () => {
    const install = await installation("church");
    const email = "pat.smith@example.test";
    await install.create(email, "Pat Smith");
    const token = await resetToken(install, email);
    const candidate = "GraceFellowship2015!";
    const setName = (name: string | null) =>
      query(install.url, "UPDATE ekklesia_core_installation_identity SET name = $1", [name]);

    await setName("Grace Fellowship");
    const refused = await post(install, "/api/auth/reset-password", {
      newPassword: candidate,
      token,
    });
    expect(refused.status).toBe(400);
    expect(await failureCode(refused)).toBe("PASSWORD_PREDICTABLE");

    // Read for each password, so clearing the name applies at once; the token was never spent.
    await setName(null);
    const accepted = await post(install, "/api/auth/reset-password", {
      newPassword: candidate,
      token,
    });
    expect(accepted.status).toBe(200);
    await signIn(install, email, candidate);
  });

  it("evaluates an authenticated change with the session's Account", async () => {
    const install = await installation("change");
    const email = "jordan.lee@example.test";
    await install.create(email, "Jordan Lee");
    const cookie = await signIn(install, email);
    // The API does not expose `/change-password` (auth-endpoints.ts); the runtime's own handler
    // does, so the seam is proved there, against the same database.
    const runtime = createIdentityRuntime({
      config: createIdentityConfig(
        { baseUrl: install.origin, secret: integrationSecret, trustedOrigins: [dashboardOrigin] },
        { environment: "development" },
      ),
      db: createIdentityDrizzleView(testPool(install.url)),
      rateLimitOverride: { max: 1000, window: 1 },
    });
    const change = (newPassword: string) =>
      runtime.handleAuthRequest(
        new Request(`${install.origin}/api/auth/change-password`, {
          body: JSON.stringify({ currentPassword: password, newPassword }),
          headers: { "content-type": "application/json", cookie, origin: dashboardOrigin },
          method: "POST",
        }),
      );
    const refused = await change("JordanLee2015!!!");
    expect(refused.status).toBe(400);
    expect(await failureCode(refused)).toBe("PASSWORD_PREDICTABLE");
    expect((await change(strong)).status).toBe(200);
  });
});

describe("reset tokens and sessions on a refused or failed evaluation (ADR 0101 §2, §2a)", () => {
  it("a refused reset spends no token and ends no session", async () => {
    const install = await installation("refused");
    const email = "casey@example.test";
    await install.create(email, "Casey");
    const cookie = await signIn(install, email);
    const token = await resetToken(install, email);

    const refused = await post(install, "/api/auth/reset-password", {
      newPassword: "abcdefghijklmnop",
      token,
    });
    expect(refused.status).toBe(400);
    expect(await verificationRows(install.url, token)).toBe(1);
    expect(await principal(install, cookie)).toBe("authenticated");

    // The same token still resets, and only then are the sessions ended (ADR 0038).
    expect(
      (await post(install, "/api/auth/reset-password", { newPassword: strong, token })).status,
    ).toBe(200);
    expect(await verificationRows(install.url, token)).toBe(0);
    expect(await principal(install, cookie)).toBe("anonymous");
  });

  it("a failed context lookup fails closed with a 503, spends no token, ends no session, and reports nothing", async () => {
    const install = await installation("failed");
    const email = "riley@example.test";
    await install.create(email, "Riley");
    const cookie = await signIn(install, email);
    const token = await resetToken(install, email);

    // A pool whose second read of the verification table in a request throws a raw driver-shaped
    // error: Better Auth's own token lookup succeeds, and the seam's repeat of it fails.
    const pool = testPool(install.url);
    const realQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;
    // In a reset, Better Auth reads the token's verification row and then the Account row, and only
    // then hashes. The seam repeats both. So the first verification read after an Account read is the
    // seam's own: that one throws a raw, driver-shaped error.
    const flaky = { accountRead: false, armed: false };
    (pool as unknown as { query: (...args: unknown[]) => unknown }).query = (...args) => {
      const first = args[0];
      const text =
        typeof first === "string" ? first : ((first as { text?: string } | undefined)?.text ?? "");
      if (flaky.armed && text.includes('from "ekklesia_core_user"')) {
        flaky.accountRead = true;
      }
      if (flaky.armed && flaky.accountRead && text.includes('from "ekklesia_core_verification"')) {
        flaky.armed = false;
        return Promise.reject(new Error("connection reset at db.internal:5432 password=hunter2"));
      }
      return realQuery(...args);
    };
    const reports: PasswordRefusalEvent[] = [];
    const runtime = createIdentityRuntime({
      config: createIdentityConfig(
        { baseUrl: install.origin, secret: integrationSecret, trustedOrigins: [dashboardOrigin] },
        { environment: "development" },
      ),
      db: createIdentityDrizzleView(pool),
      rateLimitOverride: { max: 1000, window: 1 },
      reportPasswordRefusal: (event) => reports.push(event),
    });
    flaky.armed = true;
    const response = await runtime.handleAuthRequest(
      new Request(`${install.origin}/api/auth/reset-password`, {
        body: JSON.stringify({ newPassword: strong, token }),
        headers: { "content-type": "application/json", origin: dashboardOrigin },
        method: "POST",
      }),
    );
    const body = await response.text();
    expect(response.status).toBe(503);
    expect(JSON.parse(body)).toEqual({
      code: "PASSWORD_CHECK_FAILED",
      message: "The password couldn't be checked. Try again.",
    });
    expect(body).not.toContain("hunter2");
    expect(body).not.toContain("db.internal");
    expect(reports).toEqual([]);
    expect(await verificationRows(install.url, token)).toBe(1);
    expect(await principal(install, cookie)).toBe("authenticated");
  });
});

describe("concurrent request isolation (ADR 0101 §2a)", () => {
  it("evaluates each concurrent reset with its own Account, and records each against it", async () => {
    const install = await installation("concurrent");
    await install.create("alice.jones@example.test", "Alice Jones");
    await install.create("bob.brown@example.test", "Bob Brown");
    await install.create("carol.white@example.test", "Carol White");
    const alice = await resetToken(install, "alice.jones@example.test");
    const bob = await resetToken(install, "bob.brown@example.test");
    const carol = await resetToken(install, "carol.white@example.test");

    // At once: each of Alice and Bob tries a password built from their own name, and Carol tries
    // Alice's, which is nothing to her.
    const attempts = await Promise.all([
      post(install, "/api/auth/reset-password", { newPassword: "AliceJones2015!!!", token: alice }),
      post(install, "/api/auth/reset-password", { newPassword: "BobBrown2015!!!", token: bob }),
      post(install, "/api/auth/reset-password", { newPassword: "AliceJones2015!!!", token: carol }),
    ]);
    expect(attempts.map((response) => response.status)).toEqual([400, 400, 200]);

    const aliceId = await accountId(install.url, "alice.jones@example.test");
    const bobId = await accountId(install.url, "bob.brown@example.test");
    const records = await auditRowsOnceWritten(install.url, "auth.password.refused", 2);
    expect(records.map((row) => row.subject_account_id).sort()).toEqual([aliceId, bobId].sort());
    expect(new Set(records.map((row) => row.correlation_id))).toEqual(
      new Set([attempts[0]?.headers.get("x-request-id"), attempts[1]?.headers.get("x-request-id")]),
    );
  });
});

describe("the reset limiter and the trusted client address (ADR 0101 §7, ADR 0017)", () => {
  it("allows 5 submissions a minute per trusted client address, and a spoofed header changes nothing", async () => {
    const install = await installation("limit-direct", { productionRateLimits: true });
    // Direct mode: the socket peer is the client, and a forwarded header is never trusted. Better
    // Auth keeps its limiter in one process-wide map, so this test connects from its own loopback
    // address, 127.0.0.2, rather than share 127.0.0.1's bucket with the tests before it.
    const submitFrom = (localAddress: string, forwardedFor: string) =>
      new Promise<number>((resolve, reject) => {
        const body = JSON.stringify({ newPassword: strong, token: "not-a-token" });
        const target = new URL(`${install.origin}/api/auth/reset-password`);
        const request = httpRequest(
          {
            headers: {
              "content-length": Buffer.byteLength(body),
              "content-type": "application/json",
              origin: dashboardOrigin,
              "user-agent": browser,
              "x-forwarded-for": forwardedFor,
            },
            host: target.hostname,
            localAddress,
            method: "POST",
            path: target.pathname,
            port: Number(target.port),
          },
          (response) => {
            response.resume();
            response.on("end", () => resolve(response.statusCode ?? 0));
          },
        );
        request.once("error", reject);
        request.end(body);
      });
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push(await submitFrom("127.0.0.2", `198.51.100.${attempt + 1}`));
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
    // Another socket peer has its own bucket.
    expect(await submitFrom("127.0.0.3", "198.51.100.1")).toBe(400);
  });

  it("keys the bucket on the address a trusted proxy reports, and never counts the emailed link", async () => {
    const install = await installation("limit-proxy", {
      clientAddress: {
        header: "x-forwarded-for",
        mode: "trusted-proxy",
        trustedProxies: ["127.0.0.1"],
      },
      productionRateLimits: true,
    });
    const submit = (client: string) =>
      post(
        install,
        "/api/auth/reset-password",
        { newPassword: strong, token: "not-a-token" },
        { "x-forwarded-for": client },
      );
    const first: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      first.push((await submit("203.0.113.10")).status);
    }
    expect(first).toEqual([400, 400, 400, 400, 400, 429]);
    // Another client has its own bucket.
    expect((await submit("203.0.113.20")).status).toBe(400);
    // The emailed link is a different path: not counted, not limited by the submissions above.
    const link = await fetch(`${install.origin}/api/auth/reset-password/not-a-token`, {
      headers: { "x-forwarded-for": "203.0.113.10" },
      redirect: "manual",
    });
    expect(link.status).not.toBe(429);
  });
});

describe("audit suppression and credential privacy (ADR 0101 §7, ADR 0080 §5)", () => {
  it("records each refusal once, with its reason class, and flood-bounds a burst", async () => {
    const install = await installation("audit");
    const email = "quinn@example.test";
    await install.create(email, "Quinn");
    const token = await resetToken(install, email);
    const logged: string[] = [];
    for (const method of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    const candidates = Array.from({ length: 25 }, (_, index) => `${"quinn".repeat(3)}${index}!`);
    const first = await post(install, "/api/auth/reset-password", {
      newPassword: candidates[0],
      token,
    });
    expect(first.status).toBe(400);
    const [record] = await auditRowsOnceWritten(install.url, "auth.password.refused", 1);
    expect(record).toMatchObject({
      correlation_id: first.headers.get("x-request-id"),
      metadata: { reason: "predictable" },
      outcome: "refused",
      reason_code: "predictable",
      subject_account_id: await accountId(install.url, email),
    });
    for (const candidate of candidates.slice(1)) {
      expect(
        (await post(install, "/api/auth/reset-password", { newPassword: candidate, token })).status,
      ).toBe(400);
    }
    // ADR 0080 §5: at most 20 per (action, client network) per 10 minutes from a process; the rest
    // are counted, and the suppression record is written when the recorder stops.
    const kept = await auditRowsOnceWritten(install.url, "auth.password.refused", 20);
    expect(kept).toHaveLength(20);
    await install.api.shutdown();
    const [suppressed] = await auditRowsOnceWritten(install.url, "audit.records.suppressed", 1);
    expect(suppressed?.metadata).toMatchObject({
      forAction: "auth.password.refused",
      suppressed: 5,
    });
    // Never a refusal derived from the response as well, and never a token refusal for it.
    expect(await auditRows(install.url, "auth.token.refused")).toEqual([]);

    // Credential privacy: no candidate in any audit row, in any log line, or in a response.
    const everything = (await auditRows(install.url, "auth.password.refused"))
      .map((row) => row.everything)
      .join("\n");
    for (const candidate of candidates) {
      expect(everything).not.toContain(candidate);
      expect(logged.join("\n")).not.toContain(candidate);
    }
  });

  it("records nothing for a password either of Better Auth's outer bounds refuses before the seam (approved on review of pull request 1)", async () => {
    const install = await installation("bounds");
    const email = "avery@example.test";
    await install.create(email, "Avery");
    const token = await resetToken(install, email);
    const overLong = "tangerine bicycle lantern ".repeat(20).slice(0, 513);
    expect(overLong).toHaveLength(513);
    for (const [newPassword, code] of [
      ["fourteen chars", "PASSWORD_TOO_SHORT"],
      [overLong, "PASSWORD_TOO_LONG"],
    ] as const) {
      const response = await post(install, "/api/auth/reset-password", { newPassword, token });
      expect(response.status).toBe(400);
      expect(await failureCode(response)).toBe(code);
    }
    // Better Auth asserts its own bounds (15 and 512 code units) before it calls `password.hash`, so
    // the seam never sees these passwords and reports nothing. ADR 0101 §7 never derives a refusal
    // record from a response, so neither is recorded: the outer guards stay as they are.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await auditRows(install.url, "auth.password.refused")).toEqual([]);
    expect(await verificationRows(install.url, token)).toBe(1);
  });
});

describe("the bundled common-password list (ADR 0101 §4)", () => {
  it("refuses a listed password at reset as common, records it, and leaves the token usable", async () => {
    const install = await installation("listed");
    const email = "rowan@example.test";
    await install.create(email, "Rowan");
    const token = await resetToken(install, email);
    const refused = await post(install, "/api/auth/reset-password", { newPassword: LISTED, token });
    expect(refused.status).toBe(400);
    expect(await failureCode(refused)).toBe("PASSWORD_COMMON");
    const [record] = await auditRowsOnceWritten(install.url, "auth.password.refused", 1);
    expect(record).toMatchObject({ metadata: { reason: "common" }, reason_code: "common" });
    expect(await verificationRows(install.url, token)).toBe(1);
    const accepted = await post(install, "/api/auth/reset-password", {
      newPassword: "copper candle river stone",
      token,
    });
    expect(accepted.status).toBe(200);
  });

  it("with a damaged list: starts and says so once, refuses every reset with a 503, keeps the token, and still signs people in", async () => {
    const directory = mkdtempSync(join(tmpdir(), "password-list-api-"));
    openResources.push(async () => {
      rmSync(directory, { force: true, recursive: true });
    });
    const damaged = join(directory, "common-passwords.bin");
    writeFileSync(damaged, Buffer.alloc(64));
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    let install: Installation;
    try {
      install = await installation("damaged-list", {
        passwordListLocation: pathToFileURL(damaged),
      });
    } finally {
      spy.mockRestore();
    }
    expect(lines.filter((line) => line.includes("common-password list"))).toEqual([
      "[PASSWORD_LIST_UNAVAILABLE] The common-password list doesn't match the version this release expects. Setting or resetting a password is refused until it is restored; sign-in is unaffected. Run Doctor.",
    ]);
    expect(lines.join("\n")).not.toContain(directory);
    const email = "harper@example.test";
    await install.create(email, "Harper");
    const token = await resetToken(install, email);
    for (const newPassword of ["copper candle river stone", LISTED]) {
      const response = await post(install, "/api/auth/reset-password", { newPassword, token });
      expect(response.status).toBe(503);
      expect(await failureCode(response)).toBe("PASSWORD_CHECK_FAILED");
    }
    expect(await verificationRows(install.url, token)).toBe(1);
    expect(await auditRows(install.url, "auth.password.refused")).toEqual([]);
    // Sign-in never reads the list.
    expect(await principal(install, await signIn(install, email))).toBe("authenticated");
  });
});

describe("the breach check (ADR 0101 §6, §7)", () => {
  let range: RangeServer;
  beforeAll(async () => {
    range = await startRangeServer();
  });
  afterAll(async () => {
    await range.close();
  });
  const trusted = (): PasswordBreachChecker => {
    const checker = createPasswordBreachChecker(
      { mode: "on", rangeBase: range.base, service: "local-range-server" },
      { transport: httpsRangeTransport({ ca: range.ca }) },
    );
    if (checker === undefined) {
      throw new IntegrationHarnessError("The breach checker is on for these tests.");
    }
    return checker;
  };

  /** Every log line, audit row, and response body of a run, to show no prefix escapes. */
  function capture() {
    const logged: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(
          args
            .map((argument) =>
              argument instanceof Error
                ? `${argument.message} ${argument.stack} ${String(argument.cause)}`
                : String(argument),
            )
            .join(" "),
        );
      }),
    );
    return {
      logged,
      restore: () => {
        for (const spy of spies) {
          spy.mockRestore();
        }
      },
    };
  }

  it("refuses a compromised password at reset, recorded as compromised, with the token left usable", async () => {
    range.answer("healthy");
    range.compromised.add("violet harbor maple orchard");
    const install = await installation("breached", { breachChecker: trusted() });
    const email = "sage@example.test";
    await install.create(email, "Sage");
    const token = await resetToken(install, email);
    range.requests.length = 0;
    const refused = await post(install, "/api/auth/reset-password", {
      newPassword: "violet harbor maple orchard",
      token,
    });
    expect(refused.status).toBe(400);
    expect(await failureCode(refused)).toBe("PASSWORD_COMPROMISED");
    const [record] = await auditRowsOnceWritten(install.url, "auth.password.refused", 1);
    expect(record).toMatchObject({
      metadata: { reason: "compromised" },
      reason_code: "compromised",
    });
    expect(await verificationRows(install.url, token)).toBe(1);
    // Only prefixes left the process: one request, a 5-character prefix.
    expect(range.requests).toEqual([expect.stringMatching(/^\/range\/[0-9A-F]{5}$/u)]);
  });

  it.each([
    ["answers 503", 503, "invalid-response"],
    ["stalls past the deadline", "stall", "timeout"],
    ["is down", "down", "unavailable"],
  ] as const)("sets the password when the service %s, records one degraded check, and lets no prefix escape", async (label, mode, cause) => {
    const newPassword = "copper candle river stone";
    const prefix = createHash("sha1")
      .update(newPassword, "utf8")
      .digest("hex")
      .toUpperCase()
      .slice(0, 5);
    const down = mode === "down" ? `https://127.0.0.1:${await closedPort()}` : undefined;
    const install = await installation(`degraded-${label.split(" ")[0]}`, {
      breachChecker:
        down === undefined
          ? trusted()
          : (createPasswordBreachChecker({
              mode: "on",
              rangeBase: down,
              service: "local-range-server",
            }) as PasswordBreachChecker),
    });
    const email = `rowan.${String(mode)}@example.test`;
    await install.create(email, "Rowan");
    const token = await resetToken(install, email);
    range.requests.length = 0;
    if (mode !== "down") {
      range.answer(mode);
    }
    const output = capture();
    let response: Response;
    try {
      response = await post(install, "/api/auth/reset-password", { newPassword, token });
    } finally {
      output.restore();
      range.answer("healthy");
    }
    expect(response.status).toBe(200);
    const body = await response.text();
    const [record] = await auditRowsOnceWritten(install.url, "auth.password.check.degraded", 1);
    expect(record).toMatchObject({
      metadata: { cause },
      outcome: "failed",
      reason_code: cause,
      subject_account_id: await accountId(install.url, email),
    });
    expect(await auditRows(install.url, "auth.password.refused")).toEqual([]);
    if (mode !== "down") {
      expect(range.requests).toEqual([`/range/${prefix}`]);
    }
    const everything = (await auditRows(install.url, "auth.password.check.degraded"))
      .map((row) => row.everything)
      .join("\n");
    for (const text of [everything, output.logged.join("\n"), body]) {
      expect(text).not.toContain(prefix);
      expect(text).not.toContain("/range/");
      expect(text).not.toContain(range.base);
      expect(text).not.toContain(down ?? range.base);
    }
  });

  it("lets recovery succeed while the service is down, through the API's own setting", async () => {
    // The setting from the configuration, as `ekklesia.env` gives it: nothing listens there.
    const address = `https://127.0.0.1:${await closedPort()}`;
    const startup = capture();
    let install: Installation;
    try {
      install = await installation("down", { passwordBreachCheck: address });
    } finally {
      startup.restore();
    }
    // One fixed line says the check is on, naming the service but never its address.
    expect(startup.logged.filter((line) => line.includes("breach check"))).toEqual([
      "The password breach check is on: a local range server (ADR 0101 §6).",
    ]);
    expect(startup.logged.join("\n")).not.toContain(address);
    const email = "ellis@example.test";
    await install.create(email, "Ellis");
    const token = await resetToken(install, email);
    const response = await post(install, "/api/auth/reset-password", {
      newPassword: "copper candle river stone",
      token,
    });
    expect(response.status).toBe(200);
    const [record] = await auditRowsOnceWritten(install.url, "auth.password.check.degraded", 1);
    expect(record).toMatchObject({ metadata: { cause: "unavailable" } });
    expect(
      await principal(install, await signIn(install, email, "copper candle river stone")),
    ).toBe("authenticated");
  });

  it("takes no handoff from a request: the seam asks the service itself", async () => {
    range.answer("healthy");
    const install = await installation("nohandoff", { breachChecker: trusted() });
    const email = "kit@example.test";
    await install.create(email, "Kit");
    const token = await resetToken(install, email);
    range.requests.length = 0;
    const response = await post(
      install,
      "/api/auth/reset-password",
      {
        handoff: "not-found",
        newPassword: "copper candle river stone",
        passwordHandoff: {},
        token,
      },
      { "x-password-handoff": "not-found" },
    );
    expect(response.status).toBe(200);
    expect(range.requests).toHaveLength(1);
  });

  it("is off by default: nothing is sent, and the local policy decides", async () => {
    range.answer("healthy");
    range.compromised.add("copper candle river stone");
    const install = await installation("off");
    const email = "jules@example.test";
    await install.create(email, "Jules");
    const token = await resetToken(install, email);
    range.requests.length = 0;
    const response = await post(install, "/api/auth/reset-password", {
      newPassword: "copper candle river stone",
      token,
    });
    expect(response.status).toBe(200);
    expect(range.requests).toEqual([]);
    range.compromised.delete("copper candle river stone");
  });
});

describe("existing passwords keep working (ADR 0101 §9)", () => {
  it("an Account whose stored password has 8 characters still signs in, and is not asked to reset", async () => {
    const install = await installation("existing");
    const email = "longtime@example.test";
    await install.create(email, "Longtime Member");
    // The hash an earlier release stored for an 8-character password: Better Auth's own format.
    await query(
      install.url,
      `update ekklesia_core_account set password = $1
        where provider_id = 'credential'
          and user_id = (select id from ekklesia_core_user where email = $2)`,
      [await hashPassword("Pw0208ab"), email],
    );
    const cookie = await signIn(install, email, "Pw0208ab");
    expect(await principal(install, cookie)).toBe("authenticated");
  });
});
