import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  createAuthorizationDrizzleDatabase,
  createInitialPlatformOwner,
} from "@ekklesia/core/authorization";
import { diagnoseEkklesia, formatDoctorReport } from "@ekklesia/core/diagnostics";
import {
  createBootstrapIdentityCreator,
  createIdentityDrizzleDatabase,
  type IdentityNotificationFailure,
} from "@ekklesia/core/identity";
import {
  classifyMailAddress,
  createDashboardMailAddressRules,
  mailInternalHosts,
} from "@ekklesia/core/mail";
import {
  applyModuleMigrations,
  createPostgresMigrationDatabase,
  discoverAllMigrations,
} from "@ekklesia/core/migrations";
import { Client } from "pg";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import {
  adminUrlFor,
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
  restrictedDatabaseFor,
} from "./support/restricted-database.js";

/**
 * Settings → Email, end to end (ADR 0107; ADR 0102 §10): real PostgreSQL as the runtime role, the
 * real API with Dashboard mail's directory, the real store and its recorded transitions, and two
 * real SMTP relays that demand STARTTLS with a certificate from a test CA.
 *
 * - **No restart (R1):** save relay A and a test message reaches A; save relay B and a password-reset
 *   email reaches B; remove the settings and the next send is `MAIL_NOT_CONFIGURED`. One process.
 * - **The password stays secret (R8):** one canary password, set through `PUT`, is searched for in
 *   every response, everything the process printed, every audit row, every message a relay received, and
 *   Doctor's text and JSON. It appears nowhere (the relays receive it only in their `AUTH` exchange).
 * - **The records (R12):** each change has its intent and result, and the test message its attempt and
 *   result, with no value from the settings.
 *
 * Dashboard mail never connects to a loopback address (ADR 0107 §4), so the relays listen on this
 * machine's own network address: one the same rules allow. Nothing here reaches the internet.
 */

const execFileAsync = promisify(execFile);
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");

const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

const dashboardOrigin = "http://dashboard.localhost:5173";
const ownerEmail = "owner@example.test";
const ownerPassword = "correct horse battery staple";
const CANARY = `canary-${randomBytes(9).toString("hex")}`;
const RELAY_USER = "office";

class IntegrationHarnessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntegrationHarnessError";
    this.stack = `${this.name}: ${this.message}`;
  }
}

const cleanups: Array<() => Promise<void>> = [];
const trackedDatabases = new Set<string>();

afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
  for (const name of trackedDatabases) {
    await dropRestrictedDatabase(name).catch(() => undefined);
  }
}, 120_000);

async function freshInstallation(): Promise<string> {
  const name = `ekk_mail_${randomBytes(6).toString("hex")}`;
  trackedDatabases.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-mail-no-modules-"));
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
  return url;
}

/** A free loopback port, so the identity base URL is known before the API binds. */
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

/** An address of this machine that Dashboard mail's own rules allow, for the relays to listen on. */
async function relayAddress(databaseUrl: string): Promise<string> {
  const internal = await createDashboardMailAddressRules({
    internalHosts: mailInternalHosts({ databaseUrl, storageEndpoint: undefined }),
  }).internalNetworks();
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) {
        if (classifyMailAddress(entry.address, internal) === undefined) return entry.address;
      }
    }
  }
  throw new IntegrationHarnessError(
    "This machine has no network address Dashboard mail may reach, so no relay can stand in.",
  );
}

/** A test CA and a relay certificate for `address`, made with the system's OpenSSL. P-256 keys, which
 * take milliseconds, unlike RSA key generation on a busy runner. */
async function certificates(address: string) {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-mail-tls-"));
  cleanups.push(() => rm(directory, { force: true, recursive: true }));
  const file = (name: string) => path.join(directory, name);
  const openssl = (args: string[]) => execFileAsync("openssl", args, { timeout: 30_000 });
  await openssl([
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-keyout",
    file("ca.key"),
    "-out",
    file("ca.crt"),
    "-days",
    "2",
    "-subj",
    "/CN=Integration relay CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign",
  ]);
  await openssl([
    "req",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-keyout",
    file("relay.key"),
    "-out",
    file("relay.csr"),
    "-subj",
    "/CN=relay",
  ]);
  await writeFile(
    file("relay.ext"),
    `subjectAltName=IP:${address}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n`,
  );
  await openssl([
    "x509",
    "-req",
    "-in",
    file("relay.csr"),
    "-CA",
    file("ca.crt"),
    "-CAkey",
    file("ca.key"),
    "-CAcreateserial",
    "-out",
    file("relay.crt"),
    "-days",
    "2",
    "-extfile",
    file("relay.ext"),
  ]);
  return {
    ca: await readFile(file("ca.crt"), "utf8"),
    cert: await readFile(file("relay.crt"), "utf8"),
    key: await readFile(file("relay.key"), "utf8"),
  };
}

interface Received {
  readonly to: readonly string[];
  readonly data: string;
}

interface Relay {
  readonly port: number;
  readonly received: Received[];
  readonly authenticated: string[];
}

/** A relay that offers STARTTLS, refuses to authenticate in the clear, and accepts one user. */
async function startRelay(
  address: string,
  tlsFiles: { readonly cert: string; readonly key: string },
): Promise<Relay> {
  const received: Received[] = [];
  const authenticated: string[] = [];
  const server = new SMTPServer({
    allowInsecureAuth: false,
    authMethods: ["PLAIN", "LOGIN"],
    cert: tlsFiles.cert,
    key: tlsFiles.key,
    logger: false,
    onAuth(auth, session, callback) {
      if (!session.secure) return callback(new Error("TLS first"));
      if (auth.username === RELAY_USER && auth.password === CANARY) {
        authenticated.push(auth.username);
        return callback(null, { user: auth.username });
      }
      return callback(new Error("Invalid credentials"));
    },
    onData(stream, session, callback) {
      let data = "";
      stream.on("data", (chunk: Buffer) => {
        data += chunk.toString("utf8");
      });
      stream.on("end", () => {
        received.push({ data, to: session.envelope.rcptTo.map((entry) => entry.address) });
        callback();
      });
    },
    secure: false,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, address, () => resolve());
  });
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { authenticated, received, port: (server.server.address() as AddressInfo).port };
}

/** Everything this process prints while the API runs, to search for the canary. */
function captureOutput(): { readonly text: () => string; readonly restore: () => void } {
  const chunks: string[] = [];
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  const methods = ["log", "error", "warn", "info", "debug"] as const;
  const originals = methods.map((method) => console[method]);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    chunks.push(String(chunk));
    return out(chunk as string, ...(rest as []));
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    chunks.push(String(chunk));
    return err(chunk as string, ...(rest as []));
  }) as typeof process.stderr.write;
  methods.forEach((method, index) => {
    const original = originals[index] as (...args: unknown[]) => void;
    console[method] = (...args: unknown[]) => {
      chunks.push(
        args.map((arg) => (arg instanceof Error ? `${arg.stack}` : String(arg))).join(" "),
      );
      original(...args);
    };
  });
  return {
    restore: () => {
      process.stdout.write = out;
      process.stderr.write = err;
      methods.forEach((method, index) => {
        console[method] = originals[index] as never;
      });
    },
    text: () => chunks.join("\n"),
  };
}

describe.sequential("Settings → Email against two relays, without a restart", () => {
  let url: string;
  let api: RunningApi;
  let origin: string;
  let cookie: string;
  let mailDirectory: string;
  let address: string;
  let relayA: Relay;
  let relayB: Relay;
  let output: ReturnType<typeof captureOutput>;
  const answered: string[] = [];
  const notificationFailures: IdentityNotificationFailure[] = [];
  const defaultCertificates = tls.getCACertificates("default");

  const request = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${origin}${route}`, {
      headers: {
        cookie,
        ...(method === "GET" ? {} : { origin: dashboardOrigin }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    answered.push(text);
    return {
      body: text === "" ? undefined : (JSON.parse(text) as Record<string, unknown>),
      status: response.status,
    };
  };

  const requestReset = async () => {
    const response = await fetch(`${origin}/api/auth/request-password-reset`, {
      body: JSON.stringify({ email: ownerEmail }),
      headers: { "content-type": "application/json", origin: dashboardOrigin },
      method: "POST",
    });
    answered.push(await response.text());
    return response.status;
  };

  const settingsFor = (relay: Relay) => ({
    fromAddress: "office@example.test",
    host: address,
    port: relay.port,
    security: "starttls",
    username: RELAY_USER,
  });

  beforeAll(async () => {
    url = await freshInstallation();
    address = await relayAddress(url);
    const tlsFiles = await certificates(address);
    // The relays' CA, trusted beside the system's, as an operator's NODE_EXTRA_CA_CERTS would add it.
    tls.setDefaultCACertificates([...defaultCertificates, tlsFiles.ca]);
    cleanups.push(async () => tls.setDefaultCACertificates([...defaultCertificates]));
    relayA = await startRelay(address, tlsFiles);
    relayB = await startRelay(address, tlsFiles);

    // The installation's owner, created already verified, as the operator's command creates them.
    const authorization = createAuthorizationDrizzleDatabase(url);
    const identity = createIdentityDrizzleDatabase(url, {});
    try {
      await createInitialPlatformOwner(
        {
          authorizationDb: authorization.db,
          createIdentity: createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT),
          identityDb: identity.db,
        },
        { email: ownerEmail, name: "Owner", password: ownerPassword },
      );
    } finally {
      await authorization.close().catch(() => undefined);
      await identity.close().catch(() => undefined);
    }

    // Dashboard mail's directory, prepared as the installer prepares it: this process's own, 0700.
    mailDirectory = await mkdtemp(path.join(tmpdir(), "ekklesia-mail-dir-"));
    cleanups.push(() => rm(mailDirectory, { force: true, recursive: true }));

    const apiPort = await reservePort();
    origin = `http://127.0.0.1:${apiPort}`;
    output = captureOutput();
    cleanups.push(async () => output.restore());
    api = await startApi(
      createApiRuntimeConfig(
        {
          databaseUrl: url,
          moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
          host: "127.0.0.1",
          identity: {
            baseUrl: origin,
            dashboardOrigin,
            publicSignupEnabled: false,
            secret: "integration-test-secret-0123456789abcdefgh",
            trustedOrigins: [dashboardOrigin],
          },
          mailDirectory,
          port: apiPort,
        },
        { environment: "development" },
      ),
      {
        rateLimitOverride: { max: 1000, window: 1 },
        reportNotificationFailure: (failure) => notificationFailures.push(failure),
      },
    );
    cleanups.push(() => api.shutdown());

    const signedIn = await fetch(`${origin}/api/auth/sign-in/email`, {
      body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
      headers: { "content-type": "application/json", origin: dashboardOrigin },
      method: "POST",
    });
    if (signedIn.status !== 200) {
      throw new IntegrationHarnessError("The owner could not sign in.");
    }
    cookie = signedIn.headers.get("set-cookie")?.split(",")[0]?.split(";")[0]?.trim() ?? "";
  }, 180_000);

  let revisionA: string;
  let revisionB: string;

  it("starts with Dashboard mail offered and nothing set", async () => {
    expect(await request("GET", "/api/v1/installation/mail")).toEqual({
      body: {
        editable: true,
        revision: null,
        settings: null,
        source: "dashboard",
        status: "not-configured",
      },
      status: 200,
    });
  });

  it("saves relay A, and the owner's test message reaches A over STARTTLS", async () => {
    const saved = await request("PUT", "/api/v1/installation/mail", {
      ...settingsFor(relayA),
      password: CANARY,
      revision: null,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      settings: { ...settingsFor(relayA), passwordSet: true },
      source: "dashboard",
      status: "ready",
    });
    revisionA = String(saved.body?.revision);

    const tested = await request("POST", "/api/v1/installation/mail/test");
    expect(tested).toEqual({
      body: { attempt: expect.any(String), result: "accepted" },
      status: 200,
    });
    expect(relayA.received).toHaveLength(1);
    expect(relayA.received[0]?.to).toEqual([ownerEmail]);
    expect(relayA.received[0]?.data).toContain("Subject: Test message");
    // No sender name in the settings and no church name yet: the address alone.
    expect(relayA.received[0]?.data).toMatch(/^From: <?office@example\.test>?\r?$/mu);
    expect(relayA.authenticated).toEqual([RELAY_USER]);
    expect(relayB.received).toEqual([]);
  });

  it("saves relay B, keeping the password, and a password-reset email reaches B", async () => {
    // The church's name, as Settings → Branding stores it: the sender name when the owner set none.
    const admin = new Client({ connectionString: adminUrlFor(url) });
    await admin.connect();
    try {
      await admin.query("UPDATE ekklesia_core_installation_identity SET name = $1", [
        "Grace Fellowship",
      ]);
    } finally {
      await admin.end().catch(() => undefined);
    }
    const saved = await request("PUT", "/api/v1/installation/mail", {
      ...settingsFor(relayB),
      revision: revisionA,
    });
    expect(saved.status).toBe(200);
    revisionB = String(saved.body?.revision);
    expect(revisionB).not.toBe(revisionA);

    expect(await requestReset()).toBe(200);
    expect(relayB.received).toHaveLength(1);
    expect(relayB.received[0]?.to).toEqual([ownerEmail]);
    expect(relayB.received[0]?.data).toMatch(
      /^From: "?Grace Fellowship"? <office@example\.test>\r?$/mu,
    );
    // The kept password, never sent again by the browser, still authenticated.
    expect(relayB.authenticated).toEqual([RELAY_USER]);
    expect(relayA.received).toHaveLength(1);
  });

  it("refuses a save against the revision it replaced", async () => {
    const stale = await request("PUT", "/api/v1/installation/mail", {
      ...settingsFor(relayA),
      revision: revisionA,
    });
    expect(stale).toEqual({ body: { code: "MAIL_REVISION_STALE" }, status: 409 });
  });

  it("removes the settings, and the next send is MAIL_NOT_CONFIGURED", async () => {
    const removed = await request("DELETE", "/api/v1/installation/mail", { revision: revisionB });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({
      revision: null,
      settings: null,
      status: "not-configured",
    });

    expect(await requestReset()).toBe(200);
    expect(notificationFailures).toEqual([
      { kind: "password-reset", reason: "MAIL_NOT_CONFIGURED" },
    ]);
    expect(await request("POST", "/api/v1/installation/mail/test")).toEqual({
      body: { code: "MAIL_NOT_CONFIGURED" },
      status: 409,
    });
    expect(relayA.received).toHaveLength(1);
    expect(relayB.received).toHaveLength(1);
  });

  it("recorded each change and the test message, and nothing from the settings", async () => {
    const admin = new Client({ connectionString: adminUrlFor(url) });
    await admin.connect();
    try {
      const { rows } = await admin.query<{
        action: string;
        outcome: string;
        reason_code: string | null;
        metadata: Record<string, unknown>;
      }>(
        `select action, outcome, reason_code, metadata
           from ekklesia_core_security_audit
          where action like 'settings.mail.%' order by position`,
      );
      expect(rows.map((row) => [row.action, row.metadata.kind ?? row.metadata.result])).toEqual([
        ["settings.mail.update", "configure"],
        ["settings.mail.update.result", "configure"],
        ["settings.mail.test", undefined],
        ["settings.mail.test.result", "accepted"],
        ["settings.mail.update", "update"],
        ["settings.mail.update.result", "update"],
        ["settings.mail.update", "clear"],
        ["settings.mail.update.result", "clear"],
      ]);
      expect(rows.every((row) => row.outcome === "succeeded")).toBe(true);
      expect(rows[0]?.metadata).toMatchObject({ password: "set", relayChanged: true });
      expect(rows[4]?.metadata).toMatchObject({
        password: "unchanged",
        portChanged: true,
        relayChanged: false,
      });
      expect(rows[2]?.metadata).toEqual({
        attemptId: expect.any(String),
        revision: revisionA,
        source: "dashboard",
      });
      const text = JSON.stringify(rows);
      for (const value of [address, ownerEmail, RELAY_USER, "office@example.test", CANARY]) {
        expect(text).not.toContain(value);
      }

      // R2: nothing in the database names a relay: there is no table or column to write one into.
      const columns = await admin.query(
        `select table_name, column_name from information_schema.columns
          where table_schema = 'public'
            and (column_name ilike '%smtp%' or column_name ilike '%relay%'
                 or table_name ilike '%smtp%' or table_name ilike '%mail_setting%')`,
      );
      expect(columns.rows).toEqual([]);
    } finally {
      await admin.end().catch(() => undefined);
    }
  });

  it("never shows the password anywhere: responses, output, records, messages, or Doctor", async () => {
    // Doctor, beside the running API, reading the same directory and database.
    const saved = await request("PUT", "/api/v1/installation/mail", {
      ...settingsFor(relayA),
      password: CANARY,
      revision: null,
    });
    expect(saved.status).toBe(200);
    const report = await diagnoseEkklesia({
      coreMigrationsDirectory,
      databaseEnvironment: "development",
      databaseUrl: url,
      moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
      mailDirectory,
      moduleDiscovery: {
        moduleSdkVersion: "0.1.0",
        modulesDirectory: await mkdtemp(path.join(tmpdir(), "ekklesia-mail-doctor-modules-")),
        platformVersion: "0.1.0",
      },
      runtimeRange: ">=0.0.0",
      runtimeVersion: process.versions.node,
    });
    const mailCheck = report.checks.find((check) => check.id === "outbound-email.configuration");
    expect(mailCheck?.status).toBe("pass");

    const admin = new Client({ connectionString: adminUrlFor(url) });
    await admin.connect();
    let records: string;
    try {
      const { rows } = await admin.query<{ row: string }>(
        "select row_to_json(audit)::text as row from ekklesia_core_security_audit audit",
      );
      records = rows.map((row) => row.row).join("\n");
    } finally {
      await admin.end().catch(() => undefined);
    }

    const everywhere = [
      ...answered,
      output.text(),
      records,
      ...relayA.received.map((message) => message.data),
      ...relayB.received.map((message) => message.data),
      JSON.stringify(notificationFailures),
      formatDoctorReport(report).join("\n"),
      JSON.stringify(report),
    ];
    expect(everywhere.filter((text) => text.includes(CANARY))).toEqual([]);

    // The search is real: the password is where it belongs, the owner-only settings file, and the
    // relay accepted it in its authenticated exchange.
    const document = path.join(mailDirectory, "mail.json");
    expect(await readFile(document, "utf8")).toContain(CANARY);
    expect((await stat(document)).mode & 0o777).toBe(0o600);
    expect(relayA.authenticated).toEqual([RELAY_USER, RELAY_USER]);
  }, 120_000);
});
