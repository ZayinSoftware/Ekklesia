import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAuthorizationDrizzleDatabase,
  createInitialPlatformOwner,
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
import { Client, type QueryResultRow } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import { provisionInstalledModules } from "./support/installed-modules.js";
import {
  adminDatabaseUrl,
  assertRestrictedRuntime,
  dropRestrictedDatabase,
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
 * Device pairing end to end, against real PostgreSQL and the real HTTP transport (ADR 0036).
 *
 * The whole point is that none of this is mocked. A screen with no identity asks to be paired, a
 * real administrator signs in through the real login transport and approves it, the host issues a
 * credential in a real `Set-Cookie`, and the resulting device opens a real display descriptor and a
 * real realtime stream — and is then revoked and loses all of it. Anything short of that would
 * prove that rows were written, not that a television in a foyer works.
 */
const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");
const trackedDatabases = new Set<string>();
const trackedDirectories: string[] = [];
let databaseCounter = 0;

const identityBaseUrl = "https://identity.example.test";
const dashboardOrigin = "https://dashboard.example.test";
const untrustedOrigin = "https://evil.example.test";
const ownerPassword = "correct horse battery staple";
const displayPermission = "announcements.slideshow.view";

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
    return (await client.query<T>(text, [...values])).rows;
  } catch {
    throw new IntegrationHarnessError("An integration database statement failed.");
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
    return await safeQuery<T>(client, text, values);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** A display-capable module: one display entrypoint, one restricted permission protecting it, and
 * one realtime channel gated by that same permission. */
async function createEmptyModulesDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-device-pairing-empty-"));
  trackedDirectories.push(directory);
  return directory;
}

/** A second display module's permission, for moving a display from one module to another. */
const bulletinPermission = "bulletin.display.view";

async function writeDisplayModule(
  directory: string,
  module: { readonly id: string; readonly name: string; readonly permission: string },
): Promise<void> {
  const moduleDirectory = path.join(directory, module.id);
  await mkdir(path.join(moduleDirectory, "dist/server"), { recursive: true });
  await mkdir(path.join(moduleDirectory, "dist/ui"), { recursive: true });
  await Promise.all([
    writeFile(
      path.join(moduleDirectory, "package.json"),
      JSON.stringify({
        ekklesia: { layer: "module" },
        name: `@test/module-${module.id}`,
        type: "module",
        version: "1.0.0",
      }),
    ),
    writeFile(
      path.join(moduleDirectory, "ekklesia.module.json"),
      JSON.stringify({
        compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" },
        entrypoints: {
          display: { artifact: "./dist/ui/display.js", permission: module.permission },
          server: "./dist/server/index.js",
        },
        id: module.id,
        manifestVersion: 8,
        name: module.name,
        permissions: [
          {
            baseline: "restricted",
            description: "View this module's display.",
            id: module.permission,
          },
        ],
        version: "1.0.0",
      }),
    ),
    writeFile(
      path.join(moduleDirectory, "dist/server/index.js"),
      `export default {
        id: ${JSON.stringify(module.id)},
        version: "1.0.0",
        register({ realtime }) {
          realtime.channel({ channel: "state", permission: ${JSON.stringify(module.permission)} });
        },
        start({ realtime }) {
          realtime.publish("state", { slides: [] });
        },
        stop() {},
      };\n`,
    ),
    writeFile(path.join(moduleDirectory, "dist/ui/display.js"), "export function mount() {}\n"),
  ]);
}

async function createDisplayModuleDirectory(
  options: { readonly second?: boolean } = {},
): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-device-pairing-"));
  trackedDirectories.push(directory);
  await writeDisplayModule(directory, {
    id: "announcements",
    name: "Announcements fixture",
    permission: displayPermission,
  });
  if (options.second === true) {
    await writeDisplayModule(directory, {
      id: "bulletin",
      name: "Bulletin fixture",
      permission: bulletinPermission,
    });
  }
  return directory;
}

async function createMigratedDatabase(label: string): Promise<string> {
  databaseCounter += 1;
  const name =
    `ekk_device_${label}_${databaseCounter}_${randomBytes(4).toString("hex")}`.toLowerCase();
  const admin = await openAdministrativeClient();
  try {
    await safeQuery(admin, `create database "${name}"`);
    await provisionDatabaseRoles(name);
  } finally {
    await admin.end().catch(() => undefined);
  }
  trackedDatabases.add(name);
  const url = databaseUrl(name);
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-device-no-modules-"));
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

async function startPlatform(url: string, modulesDirectory: string): Promise<RunningApi> {
  const config = createApiRuntimeConfig(
    {
      databaseUrl: url,
      moduleDatabaseSecret: restrictedDatabaseFor(url).moduleDatabaseSecret,
      host: "127.0.0.1",
      identity: {
        baseUrl: identityBaseUrl,
        // The production posture: no public signup anywhere in this suite.
        publicSignupEnabled: false,
        secret: "integration-test-secret-0123456789abcdefgh",
        trustedOrigins: [identityBaseUrl, dashboardOrigin],
      },
      port: 0,
    },
    { environment: "development" },
  );
  await provisionInstalledModules(url, modulesDirectory);
  return startApi(config, {
    modulesDirectoryOverride: modulesDirectory,
    rateLimitOverride: { max: 1000, window: 1 },
  });
}

function apiOrigin(running: RunningApi): string {
  const address = running.server.address();
  if (!address || typeof address !== "object") {
    throw new IntegrationHarnessError("The API integration server has no bound address.");
  }
  return `http://127.0.0.1:${address.port}`;
}

/** Matches a cookie by suffix, because Better Auth prefixes its session cookie with `__Secure-`
 * whenever the configured base URL is https — which this harness's is. */
function cookiePair(response: Response, name: string): string | undefined {
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(";")[0]?.trim() ?? "";
    const cookieName = pair.slice(0, Math.max(0, pair.indexOf("=")));
    if (cookieName === name || cookieName.endsWith(name)) {
      return pair;
    }
  }
  return undefined;
}

function setCookieFor(response: Response, name: string): string | undefined {
  return response.headers.getSetCookie().find((header) => header.startsWith(`${name}=`));
}

async function createOwner(url: string, origin: string): Promise<string> {
  const email = `owner-${randomBytes(4).toString("hex")}@example.test`;
  const authorization = createAuthorizationDrizzleDatabase(url);
  const identity = createIdentityDrizzleDatabase(url, {});
  try {
    await createInitialPlatformOwner(
      {
        authorizationDb: authorization.db,
        createIdentity: createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT),
        identityDb: identity.db,
      },
      { email, name: "Platform Owner", password: ownerPassword },
    );
  } finally {
    await Promise.all([authorization.close(), identity.close()]);
  }
  const signIn = await fetch(`${origin}/api/auth/sign-in/email`, {
    body: JSON.stringify({ email, password: ownerPassword }),
    headers: { "content-type": "application/json", origin: dashboardOrigin },
    method: "POST",
  });
  const cookie = cookiePair(signIn, "better-auth.session_token");
  if (signIn.status !== 200 || cookie === undefined) {
    throw new IntegrationHarnessError("The platform owner could not sign in.");
  }
  return cookie;
}

interface Platform {
  readonly api: RunningApi;
  readonly origin: string;
  readonly url: string;
  readonly ownerCookie: string;
  readonly close: () => Promise<void>;
}

async function platform(
  label: string,
  options: { readonly modules?: boolean | "two" } = {},
): Promise<Platform> {
  const url = await createMigratedDatabase(label);
  // `modules: false` is an installation with no module at all — nothing that shows content on a
  // screen — which can still set up and pair a display (ADR 0065).
  const modulesDirectory =
    options.modules === false
      ? await createEmptyModulesDirectory()
      : await createDisplayModuleDirectory({ second: options.modules === "two" });
  const api = await startPlatform(url, modulesDirectory);
  const origin = apiOrigin(api);
  const ownerCookie = await createOwner(url, origin);
  return {
    api,
    close: async () => {
      await api.shutdown();
    },
    origin,
    ownerCookie,
    url,
  };
}

/** The device's own browser: no human session, only whatever cookies the host has set on it. */
class DeviceBrowser {
  #cookies = new Map<string, string>();

  constructor(private readonly origin: string) {}

  absorb(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(";")[0] ?? "";
      const separator = pair.indexOf("=");
      if (separator === -1) {
        continue;
      }
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (value.length === 0 || /max-age=0/iu.test(header)) {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, value);
      }
    }
  }

  header(): string {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  has(name: string): boolean {
    return this.#cookies.has(name);
  }

  overwrite(name: string, value: string): void {
    this.#cookies.set(name, value);
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const cookie = this.header();
    const response = await fetch(`${this.origin}${path}`, {
      ...init,
      headers: {
        origin: dashboardOrigin,
        ...(cookie.length > 0 ? { cookie } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    this.absorb(response);
    return response;
  }

  post(path: string, body: unknown): Promise<Response> {
    return this.request(path, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  }
}

function adminRequest(
  origin: string,
  cookie: string,
  path: string,
  body?: unknown,
  overrides: RequestInit = {},
): Promise<Response> {
  return fetch(`${origin}${path}`, {
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      cookie,
      origin: dashboardOrigin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(overrides.headers as Record<string, string> | undefined),
    },
    method: body === undefined ? "GET" : "POST",
    ...overrides,
  });
}

/** Drives a screen from "nobody has paired me" to "I hold a device session". */
async function pairDevice(
  platform: Platform,
  device: DeviceBrowser,
  deviceName = "Foyer TV",
): Promise<{ readonly code: string }> {
  const requested = await device.post("/api/v1/device-pairing/requests", {
    moduleId: "announcements",
  });
  if (requested.status !== 201) {
    throw new IntegrationHarnessError("The pairing request was refused.");
  }
  const { code } = (await requested.json()) as { code: string };
  const approved = await adminRequest(
    platform.origin,
    platform.ownerCookie,
    "/api/v1/device-pairing/approvals",
    { code, deviceName },
  );
  if (approved.status !== 200) {
    throw new IntegrationHarnessError("The pairing approval was refused.");
  }
  const claimed = await device.post("/api/v1/device-pairing/claims", {});
  if (((await claimed.json()) as { status: string }).status !== "paired") {
    throw new IntegrationHarnessError("The device was not issued a session.");
  }
  return { code };
}

afterAll(async () => {
  const admin = await openAdministrativeClient().catch(() => undefined);
  if (admin) {
    try {
      for (const name of trackedDatabases) {
        await dropRestrictedDatabase(name).catch(() => undefined);
      }
    } finally {
      await admin.end().catch(() => undefined);
    }
  }
  for (const directory of trackedDirectories.splice(0)) {
    await rm(directory, { force: true, recursive: true }).catch(() => undefined);
  }
}, 120_000);

describe.sequential("display device pairing, end to end", () => {
  it("takes an unpaired screen all the way to a working display, and back off again", async () => {
    const running = await platform("e2e");
    const device = new DeviceBrowser(running.origin);
    try {
      // 1. The screen loads. It has no identity, so the descriptor refuses it — but the page it
      //    needs in order to show a code is served.
      expect((await device.request("/display/announcements")).status).toBe(200);
      expect((await device.request("/api/v1/module-displays/announcements")).status).toBe(403);

      // 2. It asks to be paired and receives a code plus an HttpOnly claim cookie.
      const requested = await device.post("/api/v1/device-pairing/requests", {
        moduleId: "announcements",
      });
      expect(requested.status).toBe(201);
      const body = (await requested.json()) as Record<string, unknown>;
      expect(body.code).toMatch(/^[0-9]{6}$/u);
      // The claim secret is never in the body — only in a cookie script cannot read.
      expect(JSON.stringify(body)).not.toContain("claim");
      const claimCookie = setCookieFor(requested, "ekklesia_device_pairing");
      expect(claimCookie).toMatch(/HttpOnly/iu);

      // 3. Nothing has happened yet: polling says pending, and the display is still refused.
      expect(
        (
          (await (await device.post("/api/v1/device-pairing/claims", {})).json()) as {
            status: string;
          }
        ).status,
      ).toBe("pending");

      // 4. The administrator looks the code up, sees what it wants, and approves it by name.
      const lookup = await adminRequest(
        running.origin,
        running.ownerCookie,
        "/api/v1/device-pairing/lookups",
        { code: body.code },
      );
      expect(lookup.status).toBe(200);
      expect(await lookup.json()).toMatchObject({
        moduleId: "announcements",
        permissionId: displayPermission,
      });
      expect(
        (
          await adminRequest(
            running.origin,
            running.ownerCookie,
            "/api/v1/device-pairing/approvals",
            { code: body.code, deviceName: "Foyer TV" },
          )
        ).status,
      ).toBe(200);

      // 5. The screen collects its credential — through Set-Cookie, never through JSON.
      const claimed = await device.post("/api/v1/device-pairing/claims", {});
      expect(await claimed.json()).toEqual({ status: "paired" });
      const sessionCookie = setCookieFor(claimed, "ekklesia_device_session");
      expect(sessionCookie).toMatch(/HttpOnly/iu);
      expect(sessionCookie).toMatch(/SameSite=Strict/iu);
      expect(sessionCookie).toMatch(/Path=\//u);
      expect(sessionCookie).not.toMatch(/Domain=/iu);
      // The spent pairing cookie is cleared rather than left on the device.
      expect(device.has("ekklesia_device_pairing")).toBe(false);
      expect(device.has("ekklesia_device_session")).toBe(true);

      // 6. The display now works, and reports the device as its viewer.
      const descriptor = await device.request("/api/v1/module-displays/announcements");
      expect(descriptor.status).toBe(200);
      const descriptorBody = (await descriptor.json()) as {
        viewer: { kind: string; deviceId?: string };
        module: { permissions: string[] };
      };
      expect(descriptorBody.viewer.kind).toBe("device");
      expect(descriptorBody.viewer.deviceId).toMatch(/^[0-9a-f-]{36}$/u);
      // Exactly the one permission it was paired for.
      expect(descriptorBody.module.permissions).toEqual([displayPermission]);

      // 7. Realtime, through the ordinary permission-gated channel.
      const stream = await device.request("/api/v1/module-realtime/announcements/state", {
        headers: { accept: "text/event-stream" },
      });
      expect(stream.status).toBe(200);
      expect(stream.headers.get("content-type")).toContain("text/event-stream");
      await stream.body?.cancel();

      // 8. The device is still nobody as far as the Dashboard is concerned.
      expect(await (await device.request("/api/v1/principal")).json()).toEqual({
        kind: "anonymous",
      });
      expect((await device.request("/api/v1/dashboard/navigation")).status).toBe(403);
      expect((await device.request("/api/v1/devices")).status).toBe(403);
      expect((await device.request("/api/v1/devices/display-modules")).status).toBe(403);

      // 9. The administrator revokes it.
      const devices = (await (
        await adminRequest(running.origin, running.ownerCookie, "/api/v1/devices")
      ).json()) as { devices: Array<{ id: string; name: string; permissions: string[] }> };
      expect(devices.devices).toHaveLength(1);
      expect(devices.devices[0]?.name).toBe("Foyer TV");
      expect(devices.devices[0]?.permissions).toEqual([displayPermission]);
      const revoked = await adminRequest(
        running.origin,
        running.ownerCookie,
        `/api/v1/devices/${devices.devices[0]?.id}/revoke`,
        {},
      );
      expect(revoked.status).toBe(204);

      // 10. Everything it could do, it can no longer do — while still holding its cookie.
      expect(device.has("ekklesia_device_session")).toBe(true);
      expect((await device.request("/api/v1/module-displays/announcements")).status).toBe(403);
      expect(
        (
          await device.request("/api/v1/module-realtime/announcements/state", {
            headers: { accept: "text/event-stream" },
          })
        ).status,
      ).toBe(403);
      // And the screen can start over: the page it needs for a new code is still served.
      expect((await device.request("/display/announcements")).status).toBe(200);
    } finally {
      await running.close();
    }
  });

  it("stores no usable credential, and puts none in any response body", async () => {
    const running = await platform("secrets");
    const device = new DeviceBrowser(running.origin);
    try {
      await pairDevice(running, device);
      const credential = device.header().replace(/^.*ekklesia_device_session=/u, "");
      expect(credential.length).toBeGreaterThan(20);

      const stored = await query<{ credential_hash: string; name: string }>(
        running.url,
        `select credential_hash, name from ekklesia_core_device`,
      );
      expect(stored).toHaveLength(1);
      // The raw credential is nowhere in the database — only an irreversible digest of it.
      expect(stored[0]?.credential_hash).not.toContain(credential);
      expect(stored[0]?.credential_hash).toMatch(/^[0-9a-f]{64}$/u);

      const everything = JSON.stringify(
        await query(running.url, `select * from ekklesia_core_device_pairing_request`),
      );
      expect(everything).not.toContain(credential);

      // The descriptor a module's UI can read carries no credential either.
      const descriptor = await device.request("/api/v1/module-displays/announcements");
      expect(await descriptor.text()).not.toContain(credential);
    } finally {
      await running.close();
    }
  });

  describe("pairing cannot be talked into anything", () => {
    it("derives the permission from the display, never from the request", async () => {
      const running = await platform("derive");
      const device = new DeviceBrowser(running.origin);
      try {
        // The browser tries to name its own permission and its own module.
        const requested = await device.post("/api/v1/device-pairing/requests", {
          moduleId: "announcements",
          permission: "core.devices.manage",
          permissionId: "core.devices.manage",
        });
        expect(requested.status).toBe(201);
        const { code } = (await requested.json()) as { code: string };

        const lookup = await adminRequest(
          running.origin,
          running.ownerCookie,
          "/api/v1/device-pairing/lookups",
          { code },
        );
        // The host recorded the display's own declared permission and ignored the rest.
        expect(await lookup.json()).toMatchObject({ permissionId: displayPermission });

        const stored = await query<{ permission_id: string }>(
          running.url,
          `select permission_id from ekklesia_core_device_pairing_request`,
        );
        expect(stored.map((row) => row.permission_id)).toEqual([displayPermission]);
      } finally {
        await running.close();
      }
    });

    it("refuses to start pairing for a module that has no display", async () => {
      const running = await platform("nodisplay");
      const device = new DeviceBrowser(running.origin);
      try {
        for (const moduleId of ["calendar", "core", "../announcements", ""]) {
          const response = await device.post("/api/v1/device-pairing/requests", { moduleId });
          expect(response.status, moduleId).toBeGreaterThanOrEqual(400);
        }
        expect(
          await query(running.url, `select id from ekklesia_core_device_pairing_request`),
        ).toHaveLength(0);
      } finally {
        await running.close();
      }
    });

    it("issues nothing to someone who knows only the code", async () => {
      const running = await platform("codeonly");
      const device = new DeviceBrowser(running.origin);
      const onlooker = new DeviceBrowser(running.origin);
      try {
        const requested = await device.post("/api/v1/device-pairing/requests", {
          moduleId: "announcements",
        });
        const { code } = (await requested.json()) as { code: string };
        await adminRequest(
          running.origin,
          running.ownerCookie,
          "/api/v1/device-pairing/approvals",
          {
            code,
            deviceName: "Foyer TV",
          },
        );

        // Someone who read the code off the television — and even guessed the request exists —
        // holds no claim cookie, so there is nothing for them to collect.
        const stolen = await onlooker.post("/api/v1/device-pairing/claims", {});
        expect(stolen.status).toBe(400);
        expect(onlooker.has("ekklesia_device_session")).toBe(false);

        // The real screen still gets its credential.
        const claimed = await device.post("/api/v1/device-pairing/claims", {});
        expect(await claimed.json()).toEqual({ status: "paired" });
      } finally {
        await running.close();
      }
    });
  });

  describe("approval is an administrator's act", () => {
    it("refuses an anonymous or unauthorized caller, and enforces a trusted origin", async () => {
      const running = await platform("approve");
      const device = new DeviceBrowser(running.origin);
      try {
        const requested = await device.post("/api/v1/device-pairing/requests", {
          moduleId: "announcements",
        });
        const { code } = (await requested.json()) as { code: string };

        // Anonymous.
        const anonymous = await fetch(`${running.origin}/api/v1/device-pairing/approvals`, {
          body: JSON.stringify({ code, deviceName: "Intruder TV" }),
          headers: { "content-type": "application/json", origin: dashboardOrigin },
          method: "POST",
        });
        expect(anonymous.status).toBe(403);

        // The paired-device cookie is not an administrator either — a device can never approve
        // another device, or itself.
        const selfApproval = await device.post("/api/v1/device-pairing/approvals", {
          code,
          deviceName: "Self TV",
        });
        expect(selfApproval.status).toBe(403);

        // A real administrator from an untrusted origin: CSRF policy applies before anything else.
        const crossOrigin = await adminRequest(
          running.origin,
          running.ownerCookie,
          "/api/v1/device-pairing/approvals",
          { code, deviceName: "Foyer TV" },
          { headers: { origin: untrustedOrigin } },
        );
        expect(crossOrigin.status).toBe(403);

        // Nothing was approved by any of that.
        expect(
          (
            (await (await device.post("/api/v1/device-pairing/claims", {})).json()) as {
              status: string;
            }
          ).status,
        ).toBe("pending");
      } finally {
        await running.close();
      }
    });

    it("cannot approve the same code twice, and cannot mint two credentials from one", async () => {
      const running = await platform("single");
      const device = new DeviceBrowser(running.origin);
      try {
        const requested = await device.post("/api/v1/device-pairing/requests", {
          moduleId: "announcements",
        });
        const { code } = (await requested.json()) as { code: string };
        expect(
          (
            await adminRequest(
              running.origin,
              running.ownerCookie,
              "/api/v1/device-pairing/approvals",
              { code, deviceName: "Foyer TV" },
            )
          ).status,
        ).toBe(200);
        // A second approval of the same code finds nothing pending.
        expect(
          (
            await adminRequest(
              running.origin,
              running.ownerCookie,
              "/api/v1/device-pairing/approvals",
              { code, deviceName: "Second TV" },
            )
          ).status,
        ).toBe(404);

        // Two claims race for one approved request; exactly one credential may exist.
        const [first, second] = await Promise.all([
          device.post("/api/v1/device-pairing/claims", {}),
          device.post("/api/v1/device-pairing/claims", {}),
        ]);
        const statuses = [
          ((await first.json()) as { status: string }).status,
          ((await second.json()) as { status: string }).status,
        ];
        expect(statuses.filter((status) => status === "paired")).toHaveLength(1);
        expect(await query(running.url, `select id from ekklesia_core_device`)).toHaveLength(1);
      } finally {
        await running.close();
      }
    });
  });

  it("re-pairs a revoked screen into a fresh identity, leaving the old credential dead", async () => {
    const running = await platform("repair");
    const device = new DeviceBrowser(running.origin);
    try {
      await pairDevice(running, device, "Foyer TV");
      const firstCredential = device.header().replace(/^.*ekklesia_device_session=/u, "");
      const listed = (await (
        await adminRequest(running.origin, running.ownerCookie, "/api/v1/devices")
      ).json()) as { devices: Array<{ id: string }> };
      await adminRequest(
        running.origin,
        running.ownerCookie,
        `/api/v1/devices/${listed.devices[0]?.id}/revoke`,
        {},
      );

      await pairDevice(running, device, "Foyer TV (replaced)");
      const secondCredential = device.header().replace(/^.*ekklesia_device_session=/u, "");
      expect(secondCredential).not.toBe(firstCredential);
      expect((await device.request("/api/v1/module-displays/announcements")).status).toBe(200);

      // Re-pairing creates a new identity rather than reviving the revoked one, so the old
      // credential can never come back — presenting it again is simply anonymous.
      const revokedBrowser = new DeviceBrowser(running.origin);
      revokedBrowser.overwrite("ekklesia_device_session", firstCredential);
      expect((await revokedBrowser.request("/api/v1/module-displays/announcements")).status).toBe(
        403,
      );

      const devices = (await (
        await adminRequest(running.origin, running.ownerCookie, "/api/v1/devices")
      ).json()) as { devices: Array<{ revoked: boolean }> };
      expect(devices.devices).toHaveLength(2);
      expect(devices.devices.filter((entry) => entry.revoked)).toHaveLength(1);
    } finally {
      await running.close();
    }
  });

  /**
   * ADR 0056: a credential lasts while the screen is in use, and dies 180 days after it was last
   * seen. Ages are set directly in the database, exactly as months of real use would leave them.
   */
  describe("credential lifetime", () => {
    const ttlSeconds = 180 * 24 * 60 * 60;
    const descriptor = "/api/v1/module-displays/announcements";

    function renewal(response: Response): string | undefined {
      return setCookieFor(response, "ekklesia_device_session");
    }

    it("keeps a screen that is in use paired long past 180 days, renewing its cookie", async () => {
      const running = await platform("renewal");
      const device = new DeviceBrowser(running.origin);
      try {
        await pairDevice(running, device);
        const credential = device.header().replace(/^.*ekklesia_device_session=/u, "");
        // Paired 200 days ago, and seen yesterday: a screen that has simply been working.
        await query(
          running.url,
          `update ekklesia_core_device set created_at = now() - interval '200 days', last_seen_at = now() - interval '1 day'`,
        );

        const response = await device.request(descriptor);
        expect(response.status).toBe(200);
        // The same credential, re-issued with a full lifetime and the same protections.
        const header = renewal(response);
        expect(header).toBeDefined();
        expect(header).toContain(`ekklesia_device_session=${credential};`);
        expect(header).toMatch(new RegExp(`Max-Age=${ttlSeconds}(;|$)`, "u"));
        expect(header).toMatch(/HttpOnly/u);
        expect(header).toMatch(/SameSite=Strict/u);
        expect(header).toMatch(/Path=\//u);
        expect(header).not.toMatch(/Domain=/iu);

        // Using it moved the server's window forward too.
        const [row] = await query<{ recent: boolean }>(
          running.url,
          `select last_seen_at > now() - interval '1 minute' as recent from ekklesia_core_device`,
        );
        expect(row?.recent).toBe(true);
      } finally {
        await running.close();
      }
    });

    it("keeps a credential paired under the fixed 180-day rule working once it is renewed", async () => {
      const running = await platform("legacy");
      const device = new DeviceBrowser(running.origin);
      try {
        await pairDevice(running, device);
        // A production screen paired 179 days ago that checked in this morning: under the old
        // rule it had one day left. It must carry straight on.
        await query(
          running.url,
          `update ekklesia_core_device set created_at = now() - interval '179 days', last_seen_at = now() - interval '2 hours'`,
        );
        expect((await device.request(descriptor)).status).toBe(200);
        await query(
          running.url,
          `update ekklesia_core_device set created_at = now() - interval '190 days'`,
        );
        expect((await device.request(descriptor)).status).toBe(200);
      } finally {
        await running.close();
      }
    });

    it("lets an abandoned screen stop being an identity 180 days after it was last seen", async () => {
      const running = await platform("abandoned");
      const device = new DeviceBrowser(running.origin);
      try {
        await pairDevice(running, device);
        await query(
          running.url,
          `update ekklesia_core_device set created_at = now() - interval '400 days', last_seen_at = now() - interval '181 days'`,
        );
        const response = await device.request(descriptor);
        // Anonymous, exactly as revoked or wrong credentials are: the screen shows a pairing code.
        expect(response.status).toBe(403);
        expect(renewal(response)).toBeUndefined();
      } finally {
        await running.close();
      }
    });

    it("never renews a revoked screen", async () => {
      const running = await platform("revoked-renewal");
      const device = new DeviceBrowser(running.origin);
      try {
        await pairDevice(running, device);
        const listed = (await (
          await adminRequest(running.origin, running.ownerCookie, "/api/v1/devices")
        ).json()) as { devices: Array<{ id: string }> };
        await adminRequest(
          running.origin,
          running.ownerCookie,
          `/api/v1/devices/${listed.devices[0]?.id}/revoke`,
          {},
        );
        const response = await device.request(descriptor);
        expect(response.status).toBe(403);
        expect(renewal(response)).toBeUndefined();
      } finally {
        await running.close();
      }
    });

    it("does not hand a device cookie to a person viewing the display", async () => {
      const running = await platform("human-renewal");
      try {
        const response = await adminRequest(running.origin, running.ownerCookie, descriptor);
        expect(response.status).toBe(200);
        expect(renewal(response)).toBeUndefined();
      } finally {
        await running.close();
      }
    });
  });

  it("keeps a human administrator's own session unaffected by a device cookie", async () => {
    const running = await platform("mixed");
    const device = new DeviceBrowser(running.origin);
    try {
      await pairDevice(running, device);
      const deviceCredential = device.header();

      // A browser presenting both: the person still wins, and stays a person.
      const both = await fetch(`${running.origin}/api/v1/principal`, {
        headers: { cookie: `${running.ownerCookie}; ${deviceCredential}` },
      });
      expect(((await both.json()) as { kind: string }).kind).toBe("authenticated");

      // And that administrator can still open the display for testing, as a human.
      const descriptor = await fetch(`${running.origin}/api/v1/module-displays/announcements`, {
        headers: { cookie: `${running.ownerCookie}; ${deviceCredential}` },
      });
      expect(descriptor.status).toBe(200);
      expect(((await descriptor.json()) as { viewer: { kind: string } }).viewer.kind).toBe(
        "authenticated",
      );
    } finally {
      await running.close();
    }
  });
});

describe.sequential("platform display pairing (ADR 0065)", () => {
  it("pairs a screen from /display/setup with zero display modules installed", async () => {
    const running = await platform("platform-zero", { modules: false });
    const device = new DeviceBrowser(running.origin);
    try {
      // The platform's own setup page is served with nothing installed, and nothing else is.
      const page = await device.request("/display/setup");
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("ekklesia-display");
      expect((await device.request("/display/signage")).status).toBe(404);

      // It asks to be paired as a platform display: no module at all.
      const requested = await device.post("/api/v1/device-pairing/requests", {});
      expect(requested.status).toBe(201);
      const { code } = (await requested.json()) as { code: string };
      expect(code).toMatch(/^[0-9]{6}$/u);

      // The administrator sees a screen with no module yet, and there is no module to choose.
      const lookup = await adminRequest(
        running.origin,
        running.ownerCookie,
        "/api/v1/device-pairing/lookups",
        { code },
      );
      expect(lookup.status).toBe(200);
      expect(await lookup.json()).toMatchObject({ moduleId: null, permissionId: null });
      const modules = await adminRequest(
        running.origin,
        running.ownerCookie,
        "/api/v1/devices/display-modules",
      );
      expect(modules.headers.get("cache-control")).toBe("no-store");
      expect(await modules.json()).toEqual({ modules: [] });
      const approved = await adminRequest(
        running.origin,
        running.ownerCookie,
        "/api/v1/device-pairing/approvals",
        { code, deviceName: "Foyer TV" },
      );
      expect(approved.status).toBe(200);
      expect(await approved.json()).toEqual({ moduleId: null, permissionId: null });

      // The screen collects its credential exactly as a module display does.
      const claimed = await device.post("/api/v1/device-pairing/claims", {});
      expect(await claimed.json()).toEqual({ status: "paired" });
      expect(device.has("ekklesia_device_session")).toBe(true);

      // It is a platform display: paired, named, holding no module permission.
      const self = await device.request("/api/v1/device-pairing/self");
      expect(self.status).toBe(200);
      expect(self.headers.get("cache-control")).toBe("no-store");
      expect(setCookieFor(self, "ekklesia_device_session")).toMatch(/HttpOnly/iu);
      expect(await self.json()).toEqual({ displays: [], name: "Foyer TV" });
      const listed = (await (
        await adminRequest(running.origin, running.ownerCookie, "/api/v1/devices")
      ).json()) as { devices: Array<{ id: string; name: string; permissions: string[] }> };
      expect(listed.devices).toHaveLength(1);
      expect(listed.devices[0]).toMatchObject({ name: "Foyer TV", permissions: [] });

      // Only a device is answered about itself: never a person, never an unpaired screen.
      expect(
        (await adminRequest(running.origin, running.ownerCookie, "/api/v1/device-pairing/self"))
          .status,
      ).toBe(403);
      expect(
        (await new DeviceBrowser(running.origin).request("/api/v1/device-pairing/self")).status,
      ).toBe(403);

      // Revoking it works as for any display, and it can start over at the same page.
      const revoked = await adminRequest(
        running.origin,
        running.ownerCookie,
        `/api/v1/devices/${listed.devices[0]?.id}/revoke`,
        {},
      );
      expect(revoked.status).toBe(204);
      expect((await device.request("/api/v1/device-pairing/self")).status).toBe(403);
      expect((await device.request("/display/setup")).status).toBe(200);
    } finally {
      await running.close();
    }
  });

  it("lets the administrator choose the module a platform display shows when approving it", async () => {
    const running = await platform("platform-assign");
    const device = new DeviceBrowser(running.origin);
    try {
      const requested = await device.post("/api/v1/device-pairing/requests", {});
      const { code } = (await requested.json()) as { code: string };

      const modules = await adminRequest(
        running.origin,
        running.ownerCookie,
        "/api/v1/devices/display-modules",
      );
      expect(await modules.json()).toEqual({
        modules: [
          {
            moduleId: "announcements",
            name: "Announcements fixture",
            permissionId: displayPermission,
          },
        ],
      });
      const approved = await adminRequest(
        running.origin,
        running.ownerCookie,
        "/api/v1/device-pairing/approvals",
        { code, deviceName: "Hall screen", moduleId: "announcements" },
      );
      expect(approved.status).toBe(200);
      expect(await approved.json()).toEqual({
        moduleId: "announcements",
        permissionId: displayPermission,
      });
      expect(await (await device.post("/api/v1/device-pairing/claims", {})).json()).toEqual({
        status: "paired",
      });

      // The one platform display now holds exactly that module's display permission, so the setup
      // page knows where to go and the module's display accepts it.
      expect(await (await device.request("/api/v1/device-pairing/self")).json()).toEqual({
        displays: [{ moduleId: "announcements", url: "/display/announcements" }],
        name: "Hall screen",
      });
      expect((await device.request("/api/v1/module-displays/announcements")).status).toBe(200);
      const listed = (await (
        await adminRequest(running.origin, running.ownerCookie, "/api/v1/devices")
      ).json()) as { devices: Array<{ permissions: string[] }> };
      expect(listed.devices).toHaveLength(1);
      expect(listed.devices[0]?.permissions).toEqual([displayPermission]);
    } finally {
      await running.close();
    }
  });

  it("never takes a permission from a request, and never redirects a module display's own one", async () => {
    const running = await platform("platform-refusals");
    const device = new DeviceBrowser(running.origin);
    try {
      // A request can never name a permission: any other key is ignored, so this is a platform
      // request that grants nothing. A module that is not a string is refused.
      const ignored = await device.post("/api/v1/device-pairing/requests", {
        permissionId: "core.devices.manage",
      });
      expect(ignored.status).toBe(201);
      const ignoredCode = ((await ignored.json()) as { code: string }).code;
      expect(
        await (
          await adminRequest(
            running.origin,
            running.ownerCookie,
            "/api/v1/device-pairing/lookups",
            {
              code: ignoredCode,
            },
          )
        ).json(),
      ).toMatchObject({ moduleId: null, permissionId: null });
      expect(
        (
          await new DeviceBrowser(running.origin).post("/api/v1/device-pairing/requests", {
            moduleId: null,
          })
        ).status,
      ).toBe(400);

      const requested = await device.post("/api/v1/device-pairing/requests", {
        moduleId: "announcements",
      });
      const { code } = (await requested.json()) as { code: string };
      // A module that is not a running display is refused at approval.
      expect(
        (
          await adminRequest(
            running.origin,
            running.ownerCookie,
            "/api/v1/device-pairing/approvals",
            {
              code,
              deviceName: "Screen",
              moduleId: "not-a-display",
            },
          )
        ).status,
      ).toBe(400);
      // Naming its own module again is fine: the request is unchanged.
      const approved = await adminRequest(
        running.origin,
        running.ownerCookie,
        "/api/v1/device-pairing/approvals",
        { code, deviceName: "Screen", moduleId: "announcements" },
      );
      expect(approved.status).toBe(200);
      expect(await approved.json()).toEqual({
        moduleId: "announcements",
        permissionId: displayPermission,
      });
    } finally {
      await running.close();
    }
  });

  it("changes what a paired display shows, on the same display, without pairing it again", async () => {
    const running = await platform("platform-change", { modules: "two" });
    const device = new DeviceBrowser(running.origin);
    const put = (deviceId: string, moduleId: string | null) =>
      adminRequest(
        running.origin,
        running.ownerCookie,
        `/api/v1/devices/${deviceId}/display`,
        { moduleId },
        { method: "PUT" },
      );
    const listed = async () =>
      (
        (await (
          await adminRequest(running.origin, running.ownerCookie, "/api/v1/devices")
        ).json()) as { devices: Array<{ id: string; name: string; permissions: string[] }> }
      ).devices;
    const self = async () =>
      (await (await device.request("/api/v1/device-pairing/self")).json()) as {
        displays: Array<{ moduleId: string }>;
      };
    try {
      // Paired from /display/setup with nothing to show.
      const { code } = (await (
        await device.post("/api/v1/device-pairing/requests", {})
      ).json()) as { code: string };
      await adminRequest(running.origin, running.ownerCookie, "/api/v1/device-pairing/approvals", {
        code,
        deviceName: "Foyer TV",
      });
      await device.post("/api/v1/device-pairing/claims", {});
      const [paired] = await listed();
      const id = paired?.id ?? "";
      expect(paired?.permissions).toEqual([]);

      // Nothing yet → a module: it may now show it, and the screen learns so.
      expect((await put(id, "announcements")).status).toBe(200);
      expect((await self()).displays.map((display) => display.moduleId)).toEqual(["announcements"]);
      expect((await device.request("/api/v1/module-displays/announcements")).status).toBe(200);

      // Module A → module B: A's permission is withdrawn, B's granted, in one change.
      expect((await put(id, "bulletin")).status).toBe(200);
      expect((await self()).displays.map((display) => display.moduleId)).toEqual(["bulletin"]);
      expect((await device.request("/api/v1/module-displays/announcements")).status).toBe(403);
      expect((await device.request("/api/v1/module-displays/bulletin")).status).toBe(200);

      // Module → nothing: it shows nothing, and is still the same paired display.
      expect((await put(id, null)).status).toBe(200);
      expect((await self()).displays).toEqual([]);
      expect((await device.request("/api/v1/module-displays/bulletin")).status).toBe(403);

      // Always the one identity, the one name, and the one credential.
      const after = await listed();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id, name: "Foyer TV", permissions: [] });
      expect(device.has("ekklesia_device_session")).toBe(true);
      // Every change is kept as history: granted rows are revoked, never deleted.
      const rows = await query<{ permission_id: string; revoked: boolean }>(
        running.url,
        `select permission_id, revoked_at is not null as revoked from ekklesia_core_device_permission order by granted_at`,
      );
      expect(rows).toEqual([
        { permission_id: displayPermission, revoked: true },
        { permission_id: bulletinPermission, revoked: true },
      ]);

      // A module that is not a running display, or a missing body, is refused; so is a revoked
      // display, and a person without a session.
      expect((await put(id, "not-a-display")).status).toBe(400);
      expect(
        (
          await adminRequest(
            running.origin,
            running.ownerCookie,
            `/api/v1/devices/${id}/display`,
            {},
            { method: "PUT" },
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(`${running.origin}/api/v1/devices/${id}/display`, {
            body: JSON.stringify({ moduleId: null }),
            headers: { "content-type": "application/json", origin: dashboardOrigin },
            method: "PUT",
          })
        ).status,
      ).toBe(403);
      await adminRequest(running.origin, running.ownerCookie, `/api/v1/devices/${id}/revoke`, {});
      expect((await put(id, "announcements")).status).toBe(404);
      // Revoking keeps the identity as history: the row is still there, marked revoked.
      const revoked = await query<{ revoked: boolean }>(
        running.url,
        `select revoked_at is not null as revoked from ekklesia_core_device`,
      );
      expect(revoked).toEqual([{ revoked: true }]);
    } finally {
      await running.close();
    }
  });
});

describe.sequential("rooms, names, and moving a paired screen (ADR 0138)", () => {
  const unknownId = "00000000-0000-4000-8000-000000000001";
  type Listing = {
    devices: {
      id: string;
      kind: string;
      name: string;
      needsNewName: boolean;
      revoked: boolean;
      roomId: string | null;
    }[];
    rooms: { id: string; name: string }[];
  };

  /** The Dashboard's requests, as the owner: the status, and the body or its refusal's code. */
  const dashboardFor = (running: Platform) => {
    const ask = async (method: string, requestPath: string, body?: unknown) => {
      const response = await adminRequest(
        running.origin,
        running.ownerCookie,
        requestPath,
        body,
        body === undefined ? {} : { method },
      );
      const text = await response.text();
      return {
        body: text === "" ? undefined : (JSON.parse(text) as Record<string, unknown>),
        cache: response.headers.get("cache-control"),
        status: response.status,
      };
    };
    return {
      ask,
      list: async () => (await ask("GET", "/api/v1/devices")).body as unknown as Listing,
      room: async (name: string) => {
        const made = await ask("POST", "/api/v1/rooms", { name });
        expect(made.status, name).toBe(201);
        return (made.body as { room: { id: string } }).room.id;
      },
    };
  };

  it("adds a screen into a room, renames and moves it, and keeps it paired throughout", async () => {
    const running = await platform("rooms");
    const { ask, list, room } = dashboardFor(running);
    const device = new DeviceBrowser(running.origin);
    try {
      expect(await list()).toEqual({ devices: [], rooms: [] });
      const foyer = await room("  Main   foyer ");
      const hall = await room("Fellowship Hall");
      expect((await list()).rooms).toEqual([
        { id: foyer, name: "Main foyer" },
        { id: hall, name: "Fellowship Hall" },
      ]);

      // Approved into a room; the screen collects its credential, and is in it.
      const { code } = (await (
        await device.post("/api/v1/device-pairing/requests", { moduleId: "announcements" })
      ).json()) as { code: string };
      const approved = await ask("POST", "/api/v1/device-pairing/approvals", {
        code,
        deviceName: "Foyer TV",
        roomId: foyer,
      });
      expect(approved.status).toBe(200);
      await device.post("/api/v1/device-pairing/claims", {});
      const [paired] = (await list()).devices;
      const id = paired?.id ?? "";
      expect(paired).toMatchObject({
        kind: "screen",
        name: "Foyer TV",
        needsNewName: false,
        revoked: false,
        roomId: foyer,
      });
      const credential = device.header();

      expect(await ask("PUT", `/api/v1/devices/${id}/name`, { name: " Lobby  TV " })).toEqual({
        body: { name: "Lobby TV" },
        cache: "no-store",
        status: 200,
      });
      expect(await ask("PUT", `/api/v1/devices/${id}/room`, { roomId: hall })).toEqual({
        body: { roomId: hall },
        cache: "no-store",
        status: 200,
      });
      expect((await list()).devices[0]).toMatchObject({ id, name: "Lobby TV", roomId: hall });

      // The rooms, renamed and in another order.
      expect((await ask("PUT", `/api/v1/rooms/${foyer}/name`, { name: "Lobby" })).body).toEqual({
        name: "Lobby",
      });
      const ordered = await ask("PUT", "/api/v1/rooms/order", { roomIds: [hall, foyer] });
      expect(ordered).toEqual({ body: undefined, cache: "no-store", status: 204 });
      expect((await list()).rooms.map((each) => each.name)).toEqual(["Fellowship Hall", "Lobby"]);

      // The room goes, and its screen stays, in no room.
      expect((await ask("POST", `/api/v1/rooms/${hall}/archive`, {})).status).toBe(204);
      expect(await list()).toMatchObject({
        devices: [{ id, name: "Lobby TV", revoked: false, roomId: null }],
        rooms: [{ id: foyer, name: "Lobby" }],
      });
      expect((await ask("PUT", `/api/v1/devices/${id}/room`, { roomId: foyer })).status).toBe(200);
      expect((await ask("PUT", `/api/v1/devices/${id}/room`, { roomId: null })).body).toEqual({
        roomId: null,
      });

      // The screen itself: the same credential, still showing what it was paired to show, under the
      // name it has now.
      expect(device.header()).toBe(credential);
      expect(await (await device.request("/api/v1/device-pairing/self")).json()).toMatchObject({
        displays: [{ moduleId: "announcements" }],
        name: "Lobby TV",
      });
    } finally {
      await running.close();
    }
  });

  it("says which name or room is the trouble, and leaves everything as it was", async () => {
    const running = await platform("rooms-refused");
    const { ask, list, room } = dashboardFor(running);
    const screen = new DeviceBrowser(running.origin);
    const waiting = new DeviceBrowser(running.origin);
    try {
      const foyer = await room("Foyer");
      const hall = await room("Hall");
      await pairDevice(running, screen, "Foyer TV");
      const id = (await list()).devices[0]?.id ?? "";
      const before = await list();

      // A screen waiting to be added: a taken name or a room that is gone leaves its code waiting.
      const { code } = (await (
        await waiting.post("/api/v1/device-pairing/requests", {})
      ).json()) as { code: string };
      const approve = (body: Record<string, unknown>) =>
        ask("POST", "/api/v1/device-pairing/approvals", { code, ...body });
      expect(await approve({ deviceName: "FOYER  tv" })).toMatchObject({
        body: { code: "DEVICE_NAME_TAKEN" },
        status: 409,
      });
      expect(await approve({ deviceName: "Hall TV", roomId: unknownId })).toMatchObject({
        body: { code: "ROOM_NOT_FOUND" },
        status: 409,
      });
      expect((await approve({ deviceName: "Hall TV", roomId: "hall" })).status).toBe(400);
      expect((await approve({ deviceName: "Hall TV", roomId: hall })).status).toBe(200);
      // Its name is taken from the moment it is added, before the screen has collected it.
      expect(await ask("PUT", `/api/v1/devices/${id}/name`, { name: "hall tv" })).toMatchObject({
        body: { code: "DEVICE_NAME_TAKEN" },
        status: 409,
      });

      for (const [method, requestPath, body, status, refusal] of [
        ["POST", "/api/v1/rooms", { name: "foyer" }, 409, "ROOM_NAME_TAKEN"],
        ["PUT", `/api/v1/rooms/${hall}/name`, { name: "FOYER" }, 409, "ROOM_NAME_TAKEN"],
        ["PUT", `/api/v1/rooms/${unknownId}/name`, { name: "Nursery" }, 404, "NOT_FOUND"],
        ["POST", `/api/v1/rooms/${unknownId}/archive`, {}, 404, "NOT_FOUND"],
        ["PUT", "/api/v1/rooms/order", { roomIds: [foyer] }, 409, "ROOM_ORDER_STALE"],
        ["PUT", "/api/v1/rooms/order", { roomIds: [foyer, foyer] }, 409, "ROOM_ORDER_STALE"],
        ["PUT", `/api/v1/devices/${id}/room`, { roomId: unknownId }, 409, "ROOM_NOT_FOUND"],
        ["PUT", `/api/v1/devices/${unknownId}/room`, { roomId: null }, 404, "NOT_FOUND"],
        ["PUT", `/api/v1/devices/${unknownId}/name`, { name: "Nursery TV" }, 404, "NOT_FOUND"],
        ["PUT", `/api/v1/devices/${id}/name`, { name: "   " }, 400, "INVALID_REQUEST"],
        ["PUT", `/api/v1/devices/${id}/name`, { name: "TV\u202e" }, 400, "INVALID_REQUEST"],
        ["PUT", `/api/v1/devices/${id}/room`, {}, 400, "INVALID_REQUEST"],
        ["PUT", "/api/v1/devices/foyer/name", { name: "Foyer" }, 400, "INVALID_REQUEST"],
        ["POST", "/api/v1/rooms", {}, 400, "INVALID_REQUEST"],
        ["POST", "/api/v1/rooms", { name: "a".repeat(81) }, 400, "INVALID_REQUEST"],
        ["PUT", "/api/v1/rooms/order", { roomIds: "all" }, 400, "INVALID_REQUEST"],
      ] as const) {
        const refused = await ask(method, requestPath, body);
        expect(refused, `${method} ${requestPath} ${JSON.stringify(body)}`).toEqual({
          body: { code: refusal },
          cache: "no-store",
          status,
        });
      }
      expect(await list()).toEqual(before);
    } finally {
      await running.close();
    }
  });

  it("is a device administrator's alone, from a trusted origin", async () => {
    const running = await platform("rooms-access");
    const { ask, list, room } = dashboardFor(running);
    const screen = new DeviceBrowser(running.origin);
    try {
      const foyer = await room("Foyer");
      await pairDevice(running, screen, "Foyer TV");
      // Seen once already, so what it asks for below doesn't change when it was last seen.
      await screen.request("/api/v1/device-pairing/self");
      const before = await list();
      const id = before.devices[0]?.id ?? "";
      const changes = [
        ["PUT", `/api/v1/devices/${id}/name`, { name: "Taken over" }],
        ["PUT", `/api/v1/devices/${id}/room`, { roomId: foyer }],
        ["PUT", "/api/v1/rooms/order", { roomIds: [foyer] }],
        ["POST", "/api/v1/rooms", { name: "Nursery" }],
        ["PUT", `/api/v1/rooms/${foyer}/name`, { name: "Taken over" }],
        ["POST", `/api/v1/rooms/${foyer}/archive`, {}],
      ] as const;
      const send = (method: string, requestPath: string, body: unknown, headers: object) =>
        fetch(`${running.origin}${requestPath}`, {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json", origin: dashboardOrigin, ...headers },
          method,
        });
      for (const [method, requestPath, body] of changes) {
        const what = `${method} ${requestPath}`;
        // Nobody; the paired screen itself; and the owner's own browser, on another site.
        expect((await send(method, requestPath, body, {})).status, what).toBe(403);
        expect(
          (await send(method, requestPath, body, { cookie: screen.header() })).status,
          what,
        ).toBe(403);
        expect(
          (
            await send(method, requestPath, body, {
              cookie: running.ownerCookie,
              origin: untrustedOrigin,
            })
          ).status,
          what,
        ).toBe(403);
      }
      expect(await list()).toEqual(before);
      // The same requests, from the owner, do as they say.
      for (const [method, requestPath, body] of changes) {
        expect((await ask(method, requestPath, body)).status, requestPath).toBeLessThan(300);
      }
    } finally {
      await running.close();
    }
  });
});

describe.sequential("the security audit records every device change (ADR 0080 slice 7)", () => {
  interface DeviceRecord {
    readonly action: string;
    readonly actor_kind: string;
    readonly actor_id: string | null;
    readonly target_kind: string | null;
    readonly target_id: string | null;
    readonly permission_id: string | null;
    readonly metadata: Record<string, unknown>;
    readonly correlation_id: string | null;
  }
  const deviceRecords = (url: string) =>
    query<DeviceRecord>(
      url,
      `select action, actor_kind, actor_id, target_kind, target_id, permission_id, metadata,
              correlation_id
         from ekklesia_core_security_audit
        where category = 'device'
        order by position`,
    );

  it("records pairing, a change of display, and revocation, each once, with who did it", async () => {
    const running = await platform("audit-device", { modules: "two" });
    const device = new DeviceBrowser(running.origin);
    try {
      const requested = await device.post("/api/v1/device-pairing/requests", {
        moduleId: "announcements",
      });
      const { code } = (await requested.json()) as { code: string };
      await adminRequest(running.origin, running.ownerCookie, "/api/v1/device-pairing/approvals", {
        code,
        deviceName: "Foyer TV",
      });
      await device.post("/api/v1/device-pairing/claims", {});
      // A poll after the claim changes nothing, so it records nothing.
      await device.post("/api/v1/device-pairing/claims", {});

      const [owner] = await query<{ id: string }>(running.url, `select id from ekklesia_core_user`);
      const [request] = await query<{ id: string }>(
        running.url,
        `select id from ekklesia_core_device_pairing_request`,
      );
      const [paired] = await query<{ id: string }>(
        running.url,
        `select id from ekklesia_core_device`,
      );
      const ownerId = owner?.id ?? "";
      const requestId = request?.id ?? "";
      const deviceId = paired?.id ?? "";

      await adminRequest(
        running.origin,
        running.ownerCookie,
        `/api/v1/devices/${deviceId}/display`,
        { moduleId: "bulletin" },
        { method: "PUT" },
      );
      await adminRequest(
        running.origin,
        running.ownerCookie,
        `/api/v1/devices/${deviceId}/revoke`,
        {},
      );
      // Revoking an already revoked device changes nothing, and records nothing.
      await adminRequest(
        running.origin,
        running.ownerCookie,
        `/api/v1/devices/${deviceId}/revoke`,
        {},
      );

      const records = await deviceRecords(running.url);
      expect(records.map(({ correlation_id: _correlation, ...record }) => record)).toEqual([
        {
          action: "device.pairing.request",
          actor_id: null,
          actor_kind: "anonymous",
          metadata: {},
          permission_id: null,
          target_id: requestId,
          target_kind: "pairing-request",
        },
        {
          action: "device.pairing.approve",
          actor_id: ownerId,
          actor_kind: "account",
          metadata: { moduleId: "announcements" },
          permission_id: displayPermission,
          target_id: requestId,
          target_kind: "pairing-request",
        },
        {
          action: "device.pairing.complete",
          actor_id: deviceId,
          actor_kind: "device",
          metadata: { pairingRequestId: requestId },
          permission_id: displayPermission,
          target_id: deviceId,
          target_kind: "device",
        },
        {
          action: "device.permission.revoke",
          actor_id: ownerId,
          actor_kind: "account",
          metadata: {},
          permission_id: displayPermission,
          target_id: deviceId,
          target_kind: "device",
        },
        {
          action: "device.permission.grant",
          actor_id: ownerId,
          actor_kind: "account",
          metadata: {},
          permission_id: bulletinPermission,
          target_id: deviceId,
          target_kind: "device",
        },
        {
          action: "device.revoke",
          actor_id: ownerId,
          actor_kind: "account",
          metadata: { permissionsRevoked: 1 },
          permission_id: null,
          target_id: deviceId,
          target_kind: "device",
        },
      ]);
      // Every record carries its request's correlation id (ADR 0080 §2).
      expect(records.every((record) => typeof record.correlation_id === "string")).toBe(true);
      // Never the pairing code, the claim secret, or the credential, in any field.
      const serialized = JSON.stringify(
        await query(
          running.url,
          `select * from ekklesia_core_security_audit where category = 'device'`,
        ),
      );
      expect(serialized).not.toContain(code);
      for (const cookie of ["ekklesia_device_pairing", "ekklesia_device_session"]) {
        const value = device.header().match(new RegExp(`${cookie}=([^;]+)`))?.[1];
        if (value !== undefined) {
          expect(serialized).not.toContain(value);
        }
      }

      // Deleting the Account that paired and revoked the device keeps who did it: the device rows
      // forget the Account (their references are SET NULL), the audit does not.
      // As the operator would, out of band: the change is the Account row, nothing else.
      await query(ownerUrlFor(running.url), `delete from ekklesia_core_user where id = $1`, [
        ownerId,
      ]);
      const [deviceRow] = await query<{
        created_by_user_id: string | null;
        revoked_by_user_id: string | null;
      }>(running.url, `select created_by_user_id, revoked_by_user_id from ekklesia_core_device`);
      expect(deviceRow).toEqual({ created_by_user_id: null, revoked_by_user_id: null });
      const after = await deviceRecords(running.url);
      expect(
        after.filter((record) => record.actor_id === ownerId).map((record) => record.action),
      ).toEqual([
        "device.pairing.approve",
        "device.permission.revoke",
        "device.permission.grant",
        "device.revoke",
      ]);
    } finally {
      await running.close();
    }
  });
});

describe.sequential("device audit refusals and failures (ADR 0080 §3, §5)", () => {
  const recordsOf = (url: string, action: string) =>
    query<{
      actor_kind: string;
      actor_id: string | null;
      outcome: string;
      reason_code: string | null;
      metadata: Record<string, unknown>;
    }>(
      url,
      `select actor_kind, actor_id, outcome, reason_code, metadata
         from ekklesia_core_security_audit where action = $1 order by position`,
      [action],
    );
  /** Boundary records are written after the response, so wait for them. */
  const eventually = async (url: string, action: string, count: number) => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const found = await recordsOf(url, action);
      if (found.length >= count || Date.now() > deadline) {
        return found;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  /** Every append fails, as an audit store refusing writes would; DDL, so the owner injects it. */
  const refuseAuditWrites = async (url: string): Promise<() => Promise<void>> => {
    const owner = ownerUrlFor(url);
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
  };

  it("records a refused approval, claim, and credential, naming nothing that was presented", async () => {
    const running = await platform("audit-refusals");
    try {
      const [owner] = await query<{ id: string }>(running.url, `select id from ekklesia_core_user`);
      const bogusCode = "123456";
      expect(
        (
          await adminRequest(
            running.origin,
            running.ownerCookie,
            "/api/v1/device-pairing/approvals",
            { code: bogusCode, deviceName: "Nowhere" },
          )
        ).status,
      ).toBe(404);
      const device = new DeviceBrowser(running.origin);
      const bogusSecret = `claim-${randomBytes(16).toString("hex")}`;
      device.overwrite("ekklesia_device_pairing", bogusSecret);
      expect(
        (
          (await (await device.post("/api/v1/device-pairing/claims", {})).json()) as {
            status: string;
          }
        ).status,
      ).toBe("unknown");
      const stranger = new DeviceBrowser(running.origin);
      const bogusCredential = `credential-${randomBytes(16).toString("hex")}`;
      stranger.overwrite("ekklesia_device_session", bogusCredential);
      await stranger.request("/api/v1/device-pairing/self");

      const refused = await eventually(running.url, "device.pairing.refused", 2);
      expect(refused).toEqual([
        {
          actor_id: owner?.id ?? "",
          actor_kind: "account",
          metadata: { step: "approve" },
          outcome: "refused",
          reason_code: "pairing-request-not-pending",
        },
        {
          actor_id: null,
          actor_kind: "anonymous",
          metadata: { step: "claim" },
          outcome: "refused",
          reason_code: "claim-not-valid",
        },
      ]);
      const credential = await eventually(running.url, "device.credential.refused", 1);
      expect(credential).toEqual([
        {
          actor_id: null,
          actor_kind: "anonymous",
          metadata: {},
          outcome: "refused",
          reason_code: "credential-not-valid",
        },
      ]);
      const everything = JSON.stringify(
        await query(running.url, `select * from ekklesia_core_security_audit`),
      );
      for (const presented of [bogusCode, bogusSecret, bogusCredential]) {
        expect(everything).not.toContain(presented);
      }
    } finally {
      await running.close();
    }
  });

  it("fails a pairing step or a revocation whose record cannot be written, and changes nothing", async () => {
    const running = await platform("audit-fail-closed");
    const device = new DeviceBrowser(running.origin);
    try {
      await pairDevice(running, device);
      const [paired] = await query<{ id: string }>(
        running.url,
        `select id from ekklesia_core_device`,
      );
      const deviceId = paired?.id ?? "";
      const pending = new DeviceBrowser(running.origin);
      const { code } = (await (
        await pending.post("/api/v1/device-pairing/requests", { moduleId: "announcements" })
      ).json()) as { code: string };

      const restore = await refuseAuditWrites(running.url);
      try {
        // A new request: refused, and no row is left behind.
        const before = await query(
          running.url,
          `select id from ekklesia_core_device_pairing_request`,
        );
        const another = new DeviceBrowser(running.origin);
        expect(
          (await another.post("/api/v1/device-pairing/requests", { moduleId: "announcements" }))
            .status,
        ).toBe(503);
        expect(
          await query(running.url, `select id from ekklesia_core_device_pairing_request`),
        ).toHaveLength(before.length);
        // An approval: refused, and the request is still pending.
        expect(
          (
            await adminRequest(
              running.origin,
              running.ownerCookie,
              "/api/v1/device-pairing/approvals",
              { code, deviceName: "Hall TV" },
            )
          ).status,
        ).toBe(503);
        // A revocation: refused as unavailable, never "not found", and the device still works.
        expect(
          (
            await adminRequest(
              running.origin,
              running.ownerCookie,
              `/api/v1/devices/${deviceId}/revoke`,
              {},
            )
          ).status,
        ).toBe(503);
      } finally {
        await restore();
      }
      const [request] = await query<{ state: string }>(
        running.url,
        `select state from ekklesia_core_device_pairing_request where code = $1`,
        [code],
      );
      expect(request?.state).toBe("pending");
      const [revoked] = await query<{ revoked: boolean; active: string }>(
        running.url,
        `select d.revoked_at is not null as revoked,
                (select count(*)::text from ekklesia_core_device_permission p
                  where p.device_id = d.id and p.revoked_at is null) as active
           from ekklesia_core_device d where d.id = $1`,
        [deviceId],
      );
      expect(revoked).toEqual({ active: "1", revoked: false });
      expect((await device.request("/api/v1/module-displays/announcements")).status).toBe(200);
    } finally {
      await running.close();
    }
  });
});

describe.sequential("the module inventory at startup (ADR 0086 §3)", () => {
  it("records each installed module once, and starts anyway when the records cannot be written", async () => {
    // A start whose inventory cannot be recorded still serves: the next start records the change.
    const url = await createMigratedDatabase("inventory-startup");
    const modulesDirectory = await createDisplayModuleDirectory({ second: true });
    const owner = ownerUrlFor(url);
    // In Core's namespace, because provisioning refuses to take over a name it doesn't know.
    await query(
      owner,
      `CREATE FUNCTION ekklesia_core_test_refuse_audit() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'audit store unavailable'; END; $$`,
    );
    await query(
      owner,
      `CREATE TRIGGER test_refuse_audit BEFORE INSERT ON ekklesia_core_security_audit
         FOR EACH ROW EXECUTE FUNCTION ekklesia_core_test_refuse_audit()`,
    );
    const refused = await startPlatform(url, modulesDirectory);
    try {
      expect((await fetch(`${apiOrigin(refused)}/api/v1/health/ready`)).status).toBe(200);
      expect(await query(url, "select module_id from ekklesia_core_module_inventory")).toEqual([]);
    } finally {
      await refused.shutdown();
      await query(owner, "DROP TRIGGER test_refuse_audit ON ekklesia_core_security_audit");
      await query(owner, "DROP FUNCTION ekklesia_core_test_refuse_audit()");
    }

    // The next start records each module once, as the system; a third records nothing new.
    for (let start = 0; start < 2; start += 1) {
      const running = await startPlatform(url, modulesDirectory);
      await running.shutdown();
    }
    const discovered = await query<{ target_id: string; actor_kind: string }>(
      url,
      `select target_id, actor_kind from ekklesia_core_security_audit
        where action = 'module.discovered' order by target_id`,
    );
    expect(discovered).toEqual([
      { actor_kind: "system", target_id: "announcements" },
      { actor_kind: "system", target_id: "bulletin" },
    ]);
    expect(
      await query(url, "select module_id from ekklesia_core_module_inventory order by module_id"),
    ).toEqual([{ module_id: "announcements" }, { module_id: "bulletin" }]);
  });
});
