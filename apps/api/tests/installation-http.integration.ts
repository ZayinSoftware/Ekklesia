import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiRuntimeConfig } from "../src/config.js";
import { type RunningApi, startApi } from "../src/server.js";
import {
  assertRestrictedRuntime,
  createRestrictedDatabase,
  dropRestrictedDatabase,
  ownerUrlFor,
  privilegesFor,
} from "./support/restricted-database.js";

/**
 * The church's name and branding, end to end (ADR 0102 §9; S4b): real PostgreSQL as the runtime
 * role, the real API, Core's real store, and real sessions for the platform owner and for a member
 * who isn't one.
 *
 * - **No restart:** against one running API, the owner sets the name and the public presentation
 *   returns it; uploads a logo and its URL serves it, with ADR 0102's delivery headers; uploads a
 *   compact logo beside it (ADR 0133), served at its own URL; removes each and its URL stops working.
 * - **The owner's alone:** a signed-in member and an anonymous caller are refused every change, and
 *   nothing they send changes a setting or writes a record.
 * - **Audited:** each change writes exactly one `settings.identity.update` record, attributed to the
 *   owner's Account and session and to the request, naming the field and never its value.
 * - **Checked on delivery:** a hostile SVG written straight into the database is never served.
 */

const repositoryRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const coreMigrationsDirectory = path.join(repositoryRoot, "core", "drizzle");

const NO_INSTALLATION_CONTEXT = {
  churchName: { state: "not-configured" },
  domains: { state: "not-configured" },
} as const;

const dashboardOrigin = "http://dashboard.localhost:5173";
const ownerEmail = "owner@example.test";
const memberEmail = "member@example.test";
const password = "correct horse battery staple";
const CHURCH = "Grace Fellowship of Example";

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><title>Logo</title>' +
    '<circle cx="12" cy="12" r="10" fill="#336699"/></svg>',
);
const COMPACT_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
);
const HOSTILE_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1" onload="alert(1)"/></svg>',
);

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

async function query<T extends QueryResultRow>(
  url: string,
  text: string,
  values: readonly unknown[] = [],
): Promise<T[]> {
  const client = new Client({ connectionString: url });
  client.on("error", () => undefined);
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

async function freshInstallation(): Promise<string> {
  const name = `ekk_branding_${randomBytes(6).toString("hex")}`;
  trackedDatabases.add(name);
  const url = (await createRestrictedDatabase(name)).runtimeUrl;
  const emptyModules = await mkdtemp(path.join(tmpdir(), "ekklesia-branding-no-modules-"));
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

interface IdentityRecord extends QueryResultRow {
  readonly actor_id: string;
  readonly actor_session_id: string | null;
  readonly correlation_id: string | null;
  readonly target_kind: string;
  readonly metadata: Record<string, unknown>;
  readonly row: string;
}

describe.sequential("the church's name and branding over HTTP, without a restart", () => {
  let url: string;
  let api: RunningApi;
  let origin: string;
  let ownerCookie: string;
  let memberCookie: string;
  let ownerId: string;

  const records = () =>
    query<IdentityRecord>(
      url,
      `SELECT actor_id, actor_session_id, correlation_id, target_kind, metadata,
              row_to_json(a)::text AS row
         FROM ekklesia_core_security_audit AS a
        WHERE action = 'settings.identity.update' ORDER BY position`,
    );

  const send = async (
    method: string,
    route: string,
    init: {
      readonly cookie?: string;
      readonly json?: unknown;
      readonly bytes?: Buffer;
      readonly headers?: Record<string, string>;
    } = {},
  ) => {
    const response = await fetch(`${origin}${route}`, {
      headers: {
        ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
        ...(method === "GET" ? {} : { origin: dashboardOrigin }),
        ...(init.json === undefined ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
      method,
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
      ...(init.bytes === undefined ? {} : { body: new Uint8Array(init.bytes) }),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    const json = response.headers.get("content-type")?.startsWith("application/json")
      ? (JSON.parse(bytes.toString("utf8")) as Record<string, unknown>)
      : undefined;
    return { body: json, bytes, headers: response.headers, status: response.status };
  };

  const signIn = async (email: string): Promise<string> => {
    const signedIn = await fetch(`${origin}/api/auth/sign-in/email`, {
      body: JSON.stringify({ email, password }),
      headers: { "content-type": "application/json", origin: dashboardOrigin },
      method: "POST",
    });
    if (signedIn.status !== 200) {
      throw new IntegrationHarnessError("A test account could not sign in.");
    }
    return signedIn.headers.get("set-cookie")?.split(",")[0]?.split(";")[0]?.trim() ?? "";
  };

  const settings = async () => {
    const read = await send("GET", "/api/v1/installation/settings", { cookie: ownerCookie });
    expect(read.status).toBe(200);
    return read.body as {
      compactLogo: { url: string; mediaType: string } | null;
      compactLogoRevision: number;
      name: string | null;
      nameRevision: number;
      logo: { url: string; mediaType: string } | null;
      logoRevision: number;
      sidebar: string;
      sidebarRevision: number;
    };
  };

  beforeAll(async () => {
    url = await freshInstallation();

    // The owner, created already verified as the operator's command creates them, and a member who
    // isn't an owner, verified as a member who followed the emailed link would be.
    const authorization = createAuthorizationDrizzleDatabase(url);
    const identity = createIdentityDrizzleDatabase(url, {});
    try {
      await createInitialPlatformOwner(
        {
          authorizationDb: authorization.db,
          createIdentity: createBootstrapIdentityCreator(identity.db, NO_INSTALLATION_CONTEXT),
          identityDb: identity.db,
        },
        { email: ownerEmail, name: "Owner", password },
      );
      await createBootstrapIdentityCreator(
        identity.db,
        NO_INSTALLATION_CONTEXT,
      )({ email: memberEmail, name: "Member", password });
    } finally {
      await authorization.close().catch(() => undefined);
      await identity.close().catch(() => undefined);
    }
    await query(
      ownerUrlFor(url),
      "update ekklesia_core_user set email_verified = true where email = $1",
      [memberEmail],
    );
    const [owner] = await query<{ id: string }>(
      url,
      "select id from ekklesia_core_user where email = $1",
      [ownerEmail],
    );
    ownerId = owner?.id ?? "";

    const apiPort = await reservePort();
    origin = `http://127.0.0.1:${apiPort}`;
    api = await startApi(
      createApiRuntimeConfig(
        {
          databaseUrl: url,
          host: "127.0.0.1",
          identity: {
            baseUrl: origin,
            dashboardOrigin,
            publicSignupEnabled: false,
            secret: "integration-test-secret-0123456789abcdefgh",
            trustedOrigins: [dashboardOrigin],
          },
          port: apiPort,
        },
        { environment: "development" },
      ),
      { rateLimitOverride: { max: 1000, window: 1 } },
    );
    cleanups.push(() => api.shutdown());

    ownerCookie = await signIn(ownerEmail);
    memberCookie = await signIn(memberEmail);
  }, 180_000);

  it("starts with no name, no logo, and the name and icon in the sidebar (ADR 0144)", async () => {
    const shown = await send("GET", "/api/v1/installation/presentation");
    expect(shown.status).toBe(200);
    expect(shown.body).toEqual({ compactLogo: null, logo: null, name: null, sidebar: "both" });
    expect(shown.headers.get("cache-control")).toBe("no-cache");
    expect(shown.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]{43}"$/u);
    expect(await records()).toEqual([]);
  });

  it("sets the name, and the presentation returns it at once", async () => {
    const before = await send("GET", "/api/v1/installation/presentation");
    const etag = before.headers.get("etag") ?? "";

    const saved = await send("PUT", "/api/v1/installation/settings/name", {
      cookie: ownerCookie,
      json: { name: CHURCH, revision: 0 },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ name: CHURCH, nameRevision: 1 });

    const shown = await send("GET", "/api/v1/installation/presentation", {
      headers: { "if-none-match": etag },
    });
    expect(shown.status).toBe(200);
    expect(shown.body).toEqual({ compactLogo: null, logo: null, name: CHURCH, sidebar: "both" });
    const unchanged = await send("GET", "/api/v1/installation/presentation", {
      headers: { "if-none-match": shown.headers.get("etag") ?? "" },
    });
    expect(unchanged.status).toBe(304);
  });

  it("uploads a logo, and its URL serves it with ADR 0102's delivery headers", async () => {
    const saved = await send("PUT", "/api/v1/installation/settings/logo?revision=0", {
      bytes: SVG,
      cookie: ownerCookie,
      headers: { "content-type": "image/svg+xml" },
    });
    expect(saved.status).toBe(200);
    const digest = createHash("sha256").update(SVG).digest("hex");
    const logoUrl = `/api/v1/installation/logo/${digest}`;
    expect(saved.body).toMatchObject({
      logo: { mediaType: "image/svg+xml", url: logoUrl },
      logoRevision: 1,
    });
    expect((await send("GET", "/api/v1/installation/presentation")).body).toEqual({
      compactLogo: null,
      logo: { mediaType: "image/svg+xml", url: logoUrl },
      name: CHURCH,
      sidebar: "both",
    });

    const served = await send("GET", logoUrl);
    expect(served.status).toBe(200);
    expect(served.bytes.equals(SVG)).toBe(true);
    expect(served.headers.get("content-type")).toBe("image/svg+xml");
    expect(served.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(served.headers.get("etag")).toBe(`"${digest}"`);
    const revalidated = await send("GET", logoUrl, { headers: { "if-none-match": `"${digest}"` } });
    expect(revalidated.status).toBe(304);
  });

  it("uploads a compact logo beside it, served at its own URL, leaving the full logo alone", async () => {
    const before = await settings();
    const saved = await send(
      "PUT",
      `/api/v1/installation/settings/compact-logo?revision=${before.compactLogoRevision}`,
      { bytes: COMPACT_SVG, cookie: ownerCookie, headers: { "content-type": "image/svg+xml" } },
    );
    expect(saved.status).toBe(200);
    const digest = createHash("sha256").update(COMPACT_SVG).digest("hex");
    const compactUrl = `/api/v1/installation/logo/${digest}`;
    expect(saved.body).toMatchObject({
      compactLogo: { mediaType: "image/svg+xml", url: compactUrl },
      compactLogoRevision: before.compactLogoRevision + 1,
      logo: before.logo,
      logoRevision: before.logoRevision,
    });
    expect((await send("GET", "/api/v1/installation/presentation")).body).toEqual({
      compactLogo: { mediaType: "image/svg+xml", url: compactUrl },
      logo: before.logo,
      name: CHURCH,
      sidebar: "both",
    });
    const served = await send("GET", compactUrl);
    expect(served.status).toBe(200);
    expect(served.bytes.equals(COMPACT_SVG)).toBe(true);
    expect(served.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await send("GET", before.logo?.url ?? "")).status).toBe(200);
  });

  it("refuses a member and an anonymous caller every change, and nothing changes", async () => {
    const before = await settings();
    const recorded = (await records()).length;
    const attempts = [
      { json: { name: "Taken Over", revision: before.nameRevision }, method: "PUT", route: "name" },
      {
        json: { revision: before.sidebarRevision, sidebar: "hidden" },
        method: "PUT",
        route: "sidebar",
      },
      { json: { revision: before.logoRevision }, method: "DELETE", route: "logo" },
      {
        json: { revision: before.compactLogoRevision },
        method: "DELETE",
        route: "compact-logo",
      },
    ] as const;
    for (const cookie of [memberCookie, undefined]) {
      for (const attempt of attempts) {
        const refused = await send(
          attempt.method,
          `/api/v1/installation/settings/${attempt.route}`,
          {
            ...(cookie === undefined ? {} : { cookie }),
            json: attempt.json,
          },
        );
        expect(refused.status, attempt.route).toBe(403);
        expect(refused.body).toEqual({ code: "AUTHORIZATION_DENIED" });
      }
      const upload = await send(
        "PUT",
        `/api/v1/installation/settings/logo?revision=${before.logoRevision}`,
        {
          bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
          ...(cookie === undefined ? {} : { cookie }),
          headers: { "content-type": "image/svg+xml" },
        },
      );
      expect(upload.status).toBe(403);
      const compactUpload = await send(
        "PUT",
        `/api/v1/installation/settings/compact-logo?revision=${before.compactLogoRevision}`,
        {
          bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
          ...(cookie === undefined ? {} : { cookie }),
          headers: { "content-type": "image/svg+xml" },
        },
      );
      expect(compactUpload.status).toBe(403);
      const read = await send("GET", "/api/v1/installation/settings", {
        ...(cookie === undefined ? {} : { cookie }),
      });
      expect(read.status).toBe(403);
    }
    expect(await settings()).toEqual(before);
    expect((await records()).length).toBe(recorded);
  });

  it("needs a trusted origin for the owner's change too", async () => {
    const before = await settings();
    const refused = await send("PUT", "/api/v1/installation/settings/sidebar", {
      cookie: ownerCookie,
      headers: { origin: "http://elsewhere.localhost:5173" },
      json: { revision: before.sidebarRevision, sidebar: "name" },
    });
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ code: "UNTRUSTED_ORIGIN" });
    expect((await settings()).sidebar).toBe(before.sidebar);
  });

  it("refuses a stale revision, a hostile SVG, another type and an oversized file, changing nothing", async () => {
    const before = await settings();
    const recorded = (await records()).length;
    const stale = await send("PUT", "/api/v1/installation/settings/name", {
      cookie: ownerCookie,
      json: { name: "Somewhere Else", revision: before.nameRevision - 1 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ code: "INSTALLATION_CHANGED" });

    const logo = (bytes: Buffer, type: string) =>
      send("PUT", `/api/v1/installation/settings/logo?revision=${before.logoRevision}`, {
        bytes,
        cookie: ownerCookie,
        headers: { "content-type": type },
      });
    const hostile = await logo(HOSTILE_SVG, "image/svg+xml");
    expect(hostile.status).toBe(400);
    expect(hostile.body).toEqual({
      code: "INSTALLATION_LOGO_INVALID",
      refusal: "INSTALLATION_LOGO_UNSAFE",
    });
    const gif = await logo(Buffer.from("GIF89a"), "image/gif");
    expect(gif.status).toBe(415);
    const oversized = await logo(Buffer.alloc(256 * 1024 + 1, 0x20), "image/svg+xml");
    expect(oversized.status).toBe(413);
    expect(oversized.body).toEqual({ code: "REQUEST_BODY_TOO_LARGE" });

    expect(await settings()).toEqual(before);
    expect((await records()).length).toBe(recorded);
  });

  it("saves the compact logo alone as the sidebar's choice, on PostgreSQL (ADR 0133)", async () => {
    const before = await settings();
    const saved = await send("PUT", "/api/v1/installation/settings/sidebar", {
      cookie: ownerCookie,
      json: { revision: before.sidebarRevision, sidebar: "compact-logo" },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      sidebar: "compact-logo",
      sidebarRevision: before.sidebarRevision + 1,
    });
    expect((await send("GET", "/api/v1/installation/presentation")).body).toMatchObject({
      sidebar: "compact-logo",
    });
  });

  it("keeps the name and the logo in the presentation when the sidebar hides them", async () => {
    const before = await settings();
    const saved = await send("PUT", "/api/v1/installation/settings/sidebar", {
      cookie: ownerCookie,
      json: { revision: before.sidebarRevision, sidebar: "hidden" },
    });
    expect(saved.status).toBe(200);
    expect((await send("GET", "/api/v1/installation/presentation")).body).toMatchObject({
      logo: { mediaType: "image/svg+xml" },
      name: CHURCH,
      sidebar: "hidden",
    });
  });

  it("removes each logo on its own, and its URL stops working", async () => {
    const before = await settings();
    const logoUrl = before.logo?.url ?? "";
    const removed = await send("DELETE", "/api/v1/installation/settings/logo", {
      cookie: ownerCookie,
      json: { revision: before.logoRevision },
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ logo: null, logoRevision: before.logoRevision + 1 });
    expect((await send("GET", "/api/v1/installation/presentation")).body).toMatchObject({
      logo: null,
    });
    const gone = await send("GET", logoUrl);
    expect(gone.status).toBe(404);
    expect(gone.body).toEqual({ code: "NOT_FOUND" });

    // The compact logo stays until it is removed on its own.
    const compactUrl = before.compactLogo?.url ?? "";
    expect((await send("GET", compactUrl)).status).toBe(200);
    const removedCompact = await send("DELETE", "/api/v1/installation/settings/compact-logo", {
      cookie: ownerCookie,
      json: { revision: before.compactLogoRevision },
    });
    expect(removedCompact.status).toBe(200);
    expect(removedCompact.body).toMatchObject({
      compactLogo: null,
      compactLogoRevision: before.compactLogoRevision + 1,
    });
    expect((await send("GET", compactUrl)).status).toBe(404);
  });

  it("wrote one record per change, the owner's, with the request's id and never a value", async () => {
    const written = await records();
    expect(written.map((record) => record.metadata)).toEqual([
      { change: "set", field: "name" },
      { change: "set", field: "logo" },
      { change: "set", field: "compact-logo" },
      { change: "set", field: "sidebar" },
      { change: "set", field: "sidebar" },
      { change: "cleared", field: "logo" },
      { change: "cleared", field: "compact-logo" },
    ]);
    for (const record of written) {
      expect(record.actor_id).toBe(ownerId);
      expect(record.target_kind).toBe("installation");
      expect(record.actor_session_id).not.toBeNull();
      expect(record.correlation_id).not.toBeNull();
      expect(record.row).not.toContain(CHURCH);
      expect(record.row).not.toContain(createHash("sha256").update(SVG).digest("hex"));
      expect(record.row).not.toContain("svg");
    }

    // An unchanged save records nothing, and the record names the request that made the change.
    const current = await settings();
    const again = await send("PUT", "/api/v1/installation/settings/name", {
      cookie: ownerCookie,
      json: { name: CHURCH, revision: current.nameRevision },
    });
    expect(again.status).toBe(200);
    expect((await records()).length).toBe(written.length);
    const renamed = await send("PUT", "/api/v1/installation/settings/name", {
      cookie: ownerCookie,
      json: { name: null, revision: current.nameRevision },
    });
    expect(renamed.status).toBe(200);
    const last = (await records()).at(-1);
    expect(last?.metadata).toEqual({ change: "cleared", field: "name" });
    expect(last?.correlation_id).toBe(renamed.headers.get("x-request-id"));
  });

  it("never serves a hostile SVG written straight into the database", async () => {
    const digest = createHash("sha256").update(HOSTILE_SVG).digest("hex");
    await query(
      ownerUrlFor(url),
      `UPDATE ekklesia_core_installation_branding
          SET logo_media_type = 'image/svg+xml', logo_bytes = $1, logo_digest = $2
        WHERE id = 'singleton'`,
      [HOSTILE_SVG, digest],
    );
    expect((await send("GET", "/api/v1/installation/presentation")).body).toMatchObject({
      logo: null,
    });
    const refused = await send("GET", `/api/v1/installation/logo/${digest}`);
    expect(refused.status).toBe(404);
    expect(refused.bytes.toString("utf8")).not.toContain("onload");
  });

  it("shows the owner Settings → System from the real composition, and nobody else (ADR 0130)", async () => {
    const shown = await send("GET", "/api/v1/installation/system", { cookie: ownerCookie });
    expect(shown.status).toBe(200);
    expect(shown.headers.get("cache-control")).toBe("no-store");
    const { version } = JSON.parse(
      await readFile(path.join(repositoryRoot, "package.json"), "utf8"),
    ) as { version: string };
    // This process was given no installer's report, as in a manual deployment.
    expect(shown.body).toMatchObject({
      backups: { state: "not-reported" },
      certificates: { state: "not-reported" },
      channel: version.includes("-development") ? "development" : "release",
      setup: false,
    });
    expect(String((shown.body as { version: unknown }).version).startsWith(version)).toBe(true);
    expect(Array.isArray((shown.body as { modules: unknown }).modules)).toBe(true);
    for (const cookie of [memberCookie, undefined]) {
      const refused = await send(
        "GET",
        "/api/v1/installation/system",
        cookie === undefined ? {} : { cookie },
      );
      expect(refused.status).toBe(403);
    }
  });
});
