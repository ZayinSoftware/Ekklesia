import { crc32, deflateSync } from "node:zlib";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  createDevicePrincipal,
  type EkklesiaPrincipal,
} from "@ekklesia/contracts";
import type { AuthorizationStore } from "@ekklesia/core/authorization";
import {
  CORE_PERMISSION_REGISTRY,
  createAuthorizationEvaluator,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  checkInstallationLogo,
  INSTALLATION_LOGO_MAX_BYTES,
  type InstallationLogo,
  type InstallationLogoSlot,
  type InstallationSettings,
  type InstallationStore,
  InstallationStoreError,
  installationLogoDigest,
  isInstallationLogoMediaType,
  isInstallationSidebar,
  parseInstallationName,
  type SetInstallationLogoInput,
} from "@ekklesia/core/installation";
import {
  composePlatformPermissionRegistry,
  createModuleUiPublicationRegistry,
  EMPTY_MODULE_REALTIME_REGISTRY,
  type LegacyModuleRuntimeServices,
  type ModuleDatabase,
} from "@ekklesia/core/modules";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createApiApp } from "../src/app.js";
import { INSTALLATION_LOGO_MAX_BODY_BYTES } from "../src/body-limits.js";
import {
  createInstallationRoutes,
  INSTALLATION_LOGO_CACHE_CONTROL,
  INSTALLATION_LOGO_CONTENT_SECURITY_POLICY,
  INSTALLATION_LOGO_PATH_PREFIX,
  INSTALLATION_PRESENTATION_PATH,
} from "../src/installation-routes.js";
import {
  createInstallationSettingsRoutes,
  INSTALLATION_SETTINGS_COMPACT_LOGO_PATH,
  INSTALLATION_SETTINGS_LOGO_PATH,
  INSTALLATION_SETTINGS_NAME_PATH,
  INSTALLATION_SETTINGS_PATH,
  INSTALLATION_SETTINGS_SIDEBAR_PATH,
} from "../src/installation-settings-routes.js";
import {
  allowingDelegation,
  predicateAuthorizationFacts,
  unusedInspection,
  unusedReview,
  unusedRoleStore,
} from "./support/authorization-facts.js";
import { testDashboardHostAssets } from "./support/dashboard-host-assets.js";
import { createInMemoryAccountStore } from "./support/in-memory-account-store.js";
import { createInMemoryDashboardStore } from "./support/in-memory-dashboard-store.js";
import { emptyModuleConfiguration } from "./support/in-memory-module-configuration.js";
import {
  createInMemoryModuleLifecycleStore,
  moduleLifecycleSnapshotFor,
} from "./support/in-memory-module-lifecycle.js";
import { emptyModuleStorage } from "./support/in-memory-module-storage.js";
import { readyHealth } from "./support/ready-health.js";

/**
 * The church's name and branding over HTTP (ADR 0102 §9): the public presentation and logo routes,
 * and Settings → General and Branding's owner-only routes, with a fake store that keeps the real
 * store's contract (one revision per field, the real name and logo checks, nothing recorded for an
 * unchanged save). The last block composes the whole app, for CORS in the split-origin topology. The
 * real store, its audit records and a running API are in `installation-http.integration.ts`.
 */

const origin = "https://dashboard.example.test";
const OWNER = "u_owner";
const MEMBER = "u_member";
const SECRET = "postgres://runtime:s3cret@db.internal/ekklesia";

const principals: Readonly<Record<string, EkklesiaPrincipal | "fail">> = {
  anonymous: ANONYMOUS_PRINCIPAL,
  broken: "fail",
  device: createDevicePrincipal("6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"),
  member: createAuthenticatedPrincipal(MEMBER),
  owner: createAuthenticatedPrincipal(OWNER),
  owner_unknown: createAuthenticatedPrincipal("u_unknown_owner"),
};

function fakeRuntime() {
  let resolved = 0;
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: async () => new Response(null, { status: 404 }),
    resolvePrincipal: async (headers) => {
      resolved += 1;
      const who = /session=([a-z_]+)/u.exec(headers.get("cookie") ?? "")?.[1] ?? "anonymous";
      const principal = principals[who] ?? ANONYMOUS_PRINCIPAL;
      if (principal === "fail") throw new Error(`session store unavailable: ${SECRET}`);
      return principal;
    },
  };
  return { resolved: () => resolved, runtime };
}

const platformOwners = {
  isActivePlatformOwner: async (userId: string) => {
    if (userId === "u_unknown_owner") throw new Error(`database unavailable: ${SECRET}`);
    return userId === OWNER;
  },
};

/** One recorded change: what the store was asked to do, as the route passed it. */
interface Change {
  readonly method:
    | "setName"
    | "setLogo"
    | "removeLogo"
    | "setCompactLogo"
    | "removeCompactLogo"
    | "setSidebar";
  readonly input: Record<string, unknown>;
}

/** An in-memory store with the real store's contract for revisions, checks and records. */
function fakeStore() {
  let name: string | null = null;
  let logos: Record<InstallationLogoSlot, InstallationLogo | null> = {
    compactLogo: null,
    logo: null,
  };
  let sidebar: InstallationSettings["sidebar"] = "name";
  let revisions = { compactLogo: 0, logo: 0, name: 0, sidebar: 0 };
  let fail: "read" | "write" | "throw" | undefined;
  let logoReads = 0;
  const changes: Change[] = [];
  const records: { field: string; change: string }[] = [];

  const shown = (slot: InstallationLogoSlot) => {
    const logo = logos[slot];
    return logo === null ? null : { digest: logo.digest, mediaType: logo.mediaType };
  };

  const settings = (): InstallationSettings => ({
    compactLogo: shown("compactLogo"),
    compactLogoRevision: revisions.compactLogo,
    logo: shown("logo"),
    logoRevision: revisions.logo,
    name,
    nameRevision: revisions.name,
    sidebar,
    sidebarRevision: revisions.sidebar,
  });

  const read = () => {
    if (fail === "read") throw new InstallationStoreError("INSTALLATION_READ_FAILED");
  };

  /** The real store's order: unchanged first, then the revision, then the write and its record. */
  const change = (
    field: "name" | InstallationLogoSlot | "sidebar",
    expected: number,
    unchanged: boolean,
    write: () => void,
    kind: "set" | "cleared",
  ): InstallationSettings => {
    if (fail === "throw") throw new Error(`relation does not exist: ${SECRET}`);
    if (fail === "write") throw new InstallationStoreError("INSTALLATION_WRITE_FAILED");
    if (unchanged) return settings();
    if (revisions[field] !== expected) throw new InstallationStoreError("INSTALLATION_CHANGED");
    write();
    revisions = { ...revisions, [field]: revisions[field] + 1 };
    records.push({ change: kind, field: field === "compactLogo" ? "compact-logo" : field });
    return settings();
  };

  /** One logo's upload, with the real checks, against that logo's own revision (ADR 0133). */
  const setLogoIn = async (
    slot: InstallationLogoSlot,
    method: "setLogo" | "setCompactLogo",
    input: SetInstallationLogoInput,
  ) => {
    changes.push({ input: { ...input }, method });
    const check = checkInstallationLogo(input.mediaType, input.bytes);
    if (!check.ok) throw new InstallationStoreError("INSTALLATION_LOGO_INVALID", check.code);
    const bytes = Buffer.from(input.bytes);
    const digest = installationLogoDigest(bytes);
    const mediaType = input.mediaType;
    if (!isInstallationLogoMediaType(mediaType)) throw new Error("unreachable");
    const current = logos[slot];
    return change(
      slot,
      input.expectedRevision,
      current?.digest === digest && current.mediaType === mediaType,
      () => {
        logos = { ...logos, [slot]: { bytes, digest, mediaType } };
      },
      "set",
    );
  };

  const removeLogoFrom = async (
    slot: InstallationLogoSlot,
    method: "removeLogo" | "removeCompactLogo",
    input: { readonly expectedRevision: number },
  ) => {
    changes.push({ input: { ...input }, method });
    return change(
      slot,
      input.expectedRevision,
      logos[slot] === null,
      () => {
        logos = { ...logos, [slot]: null };
      },
      "cleared",
    );
  };

  const store: InstallationStore = {
    async readPresentation() {
      read();
      const { compactLogo, logo, name: shownName, sidebar: shownSidebar } = settings();
      return { compactLogo, logo, name: shownName, sidebar: shownSidebar };
    },
    async readSettings() {
      read();
      return settings();
    },
    async readLogo(digest) {
      logoReads += 1;
      read();
      return [logos.logo, logos.compactLogo].find((logo) => logo?.digest === digest) ?? undefined;
    },
    async setName(input) {
      changes.push({ input: { ...input }, method: "setName" });
      let next: string | null = null;
      if (input.name !== null) {
        const parsed = parseInstallationName(input.name);
        if (!parsed.ok) throw new InstallationStoreError("INSTALLATION_NAME_INVALID", parsed.code);
        next = parsed.value;
      }
      return change(
        "name",
        input.expectedRevision,
        next === name,
        () => {
          name = next;
        },
        next === null ? "cleared" : "set",
      );
    },
    setLogo: (input) => setLogoIn("logo", "setLogo", input),
    removeLogo: (input) => removeLogoFrom("logo", "removeLogo", input),
    setCompactLogo: (input) => setLogoIn("compactLogo", "setCompactLogo", input),
    removeCompactLogo: (input) => removeLogoFrom("compactLogo", "removeCompactLogo", input),
    async setSidebar(input) {
      changes.push({ input: { ...input }, method: "setSidebar" });
      if (!isInstallationSidebar(input.sidebar)) {
        throw new InstallationStoreError("INSTALLATION_SIDEBAR_INVALID");
      }
      const next = input.sidebar;
      return change(
        "sidebar",
        input.expectedRevision,
        next === sidebar,
        () => {
          sidebar = next;
        },
        "set",
      );
    },
  };
  return {
    changes,
    fail: (mode: typeof fail) => {
      fail = mode;
    },
    logoReads: () => logoReads,
    records,
    settings,
    store,
  };
}

function harness() {
  const fake = fakeStore();
  const { resolved, runtime } = fakeRuntime();
  const app = new Hono();
  app.route("/", createInstallationRoutes({ store: fake.store }));
  app.route(
    "/",
    createInstallationSettingsRoutes({
      platformOwners,
      runtime,
      store: fake.store,
      trustedOrigins: new Set([origin]),
    }),
  );
  const call = async (
    method: string,
    path: string,
    init: {
      who?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const { body, headers = {}, who = "owner" } = init;
    const raw =
      body === undefined
        ? undefined
        : typeof body === "string" || body instanceof Uint8Array
          ? body
          : JSON.stringify(body);
    const response = await app.request(path, {
      headers: {
        cookie: `session=${who}`,
        ...(method === "GET" || method === "HEAD" ? {} : { origin }),
        ...(body === undefined || body instanceof Uint8Array
          ? {}
          : { "content-type": "application/json" }),
        ...headers,
      },
      method,
      ...(raw === undefined ? {} : { body: raw }),
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    const isJson = response.headers.get("content-type")?.startsWith("application/json") === true;
    return {
      body: isJson && text !== "" ? (JSON.parse(text) as Record<string, unknown>) : undefined,
      bytes,
      headers: response.headers,
      status: response.status,
      text,
    };
  };
  return { ...fake, app, call, resolved };
}

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
);
const HOSTILE_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
);

function chunk(type: string, data: Uint8Array = Buffer.alloc(0)): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/** A 2×2 RGBA PNG, built here so the test needs no file. */
function png(): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header[8] = 8;
  header[9] = 6;
  const row = Buffer.alloc(1 + 2 * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat([row, row]))),
    chunk("IEND"),
  ]);
}

const logoPath = (revision: number | string) =>
  `${INSTALLATION_SETTINGS_LOGO_PATH}?revision=${revision}`;
const compactLogoPath = (revision: number | string) =>
  `${INSTALLATION_SETTINGS_COMPACT_LOGO_PATH}?revision=${revision}`;

function expectNoLeak(response: { text: string }) {
  expect(response.text).not.toContain("s3cret");
  expect(response.text).not.toContain("postgres");
  expect(response.text).not.toContain("relation");
}

describe("the public presentation (ADR 0102 §9)", () => {
  it("answers before sign-in, reading no session, with the name, the choice and the logo's URL", async () => {
    const h = harness();
    await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body: { name: "Grace Fellowship", revision: 0 },
    });
    await h.call("PUT", logoPath(0), {
      body: new Uint8Array(SVG),
      headers: { "content-type": "image/svg+xml" },
    });
    const before = h.resolved();

    const response = await h.call("GET", INSTALLATION_PRESENTATION_PATH, { who: "anonymous" });

    expect(response.status).toBe(200);
    expect(h.resolved()).toBe(before);
    expect(response.body).toEqual({
      compactLogo: null,
      logo: {
        mediaType: "image/svg+xml",
        url: `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(SVG)}`,
      },
      name: "Grace Fellowship",
      sidebar: "name",
    });
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("content-type")).toBe("application/json; charset=UTF-8");
    expect(response.headers.get("vary")).toBeNull();
  });

  it("is neutral when nothing is set: no name and no logo", async () => {
    const h = harness();
    const response = await h.call("GET", INSTALLATION_PRESENTATION_PATH, { who: "anonymous" });
    expect(response.body).toEqual({
      compactLogo: null,
      logo: null,
      name: null,
      sidebar: "name",
    });
  });

  it("revalidates with a strong ETag that changes exactly when the presentation does", async () => {
    const h = harness();
    const first = await h.call("GET", INSTALLATION_PRESENTATION_PATH);
    const etag = first.headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/u);

    const unchanged = await h.call("GET", INSTALLATION_PRESENTATION_PATH, {
      headers: { "if-none-match": etag },
    });
    expect(unchanged.status).toBe(304);
    expect(unchanged.text).toBe("");
    expect(unchanged.headers.get("etag")).toBe(etag);
    expect(unchanged.headers.get("cache-control")).toBe("no-cache");

    // A weak comparison, as RFC 9110 asks of If-None-Match.
    const weak = await h.call("GET", INSTALLATION_PRESENTATION_PATH, {
      headers: { "if-none-match": `W/${etag}` },
    });
    expect(weak.status).toBe(304);

    await h.call("PUT", INSTALLATION_SETTINGS_SIDEBAR_PATH, {
      body: { revision: 0, sidebar: "hidden" },
    });
    const changed = await h.call("GET", INSTALLATION_PRESENTATION_PATH, {
      headers: { "if-none-match": etag },
    });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
    expect(changed.body?.sidebar).toBe("hidden");
  });

  it("answers a read failure with a sanitized 503 that is never cached", async () => {
    const h = harness();
    h.fail("read");
    const response = await h.call("GET", INSTALLATION_PRESENTATION_PATH);
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: "INSTALLATION_READ_FAILED" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("etag")).toBeNull();
  });
});

describe("the logo's delivery (ADR 0102 §9)", () => {
  async function withLogo(bytes: Buffer, mediaType: string) {
    const h = harness();
    const saved = await h.call("PUT", logoPath(0), {
      body: new Uint8Array(bytes),
      headers: { "content-type": mediaType },
    });
    expect(saved.status).toBe(200);
    return { ...h, path: `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(bytes)}` };
  }

  it.each([
    ["an SVG", SVG, "image/svg+xml"],
    ["a PNG", png(), "image/png"],
  ])("serves %s as an image that can load and run nothing, cached as immutable", async (_label, bytes, mediaType) => {
    const h = await withLogo(bytes, mediaType);
    const response = await h.call("GET", h.path, { who: "anonymous" });
    expect(response.status).toBe(200);
    expect(Buffer.from(response.bytes).equals(bytes)).toBe(true);
    expect(response.headers.get("content-type")).toBe(mediaType);
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(INSTALLATION_LOGO_CONTENT_SECURITY_POLICY).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(INSTALLATION_LOGO_CACHE_CONTROL).toBe("public, max-age=31536000, immutable");
    expect(response.headers.get("etag")).toBe(`"${installationLogoDigest(bytes)}"`);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("answers If-None-Match with a 304 that keeps every delivery header", async () => {
    const h = await withLogo(SVG, "image/svg+xml");
    const response = await h.call("GET", h.path, {
      headers: { "if-none-match": `"${installationLogoDigest(SVG)}"` },
    });
    expect(response.status).toBe(304);
    expect(response.text).toBe("");
    expect(response.headers.get("content-security-policy")).toBe(
      INSTALLATION_LOGO_CONTENT_SECURITY_POLICY,
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe(INSTALLATION_LOGO_CACHE_CONTROL);
  });

  it("answers HEAD with the headers and no body", async () => {
    const h = await withLogo(SVG, "image/svg+xml");
    const response = await h.call("HEAD", h.path);
    expect(response.status).toBe(200);
    expect(response.bytes.byteLength).toBe(0);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("content-security-policy")).toBe(
      INSTALLATION_LOGO_CONTENT_SECURITY_POLICY,
    );
  });

  it("is the ordinary 404 for a digest that isn't the current logo's, an old one included", async () => {
    const h = await withLogo(SVG, "image/svg+xml");
    const replacement = png();
    expect(
      (
        await h.call("PUT", logoPath(1), {
          body: new Uint8Array(replacement),
          headers: { "content-type": "image/png" },
        })
      ).status,
    ).toBe(200);
    for (const path of [
      h.path,
      `${INSTALLATION_LOGO_PATH_PREFIX}${"0".repeat(64)}`,
      `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(replacement).toUpperCase()}`,
      `${INSTALLATION_LOGO_PATH_PREFIX}not-a-digest`,
      `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(replacement)}.png`,
    ]) {
      const response = await h.call("GET", path);
      expect(response.status, path).toBe(404);
      expect(response.body).toEqual({ code: "NOT_FOUND" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-security-policy")).toBeNull();
    }
    // A conditional request for an old logo is a 404 too, never a 304.
    const old = await h.call("GET", h.path, {
      headers: { "if-none-match": `"${installationLogoDigest(SVG)}"` },
    });
    expect(old.status).toBe(404);
  });

  it("reads nothing for a path that can't be a digest", async () => {
    const h = harness();
    await h.call("GET", `${INSTALLATION_LOGO_PATH_PREFIX}..%2F..%2Fetc`);
    expect(h.logoReads()).toBe(0);
  });

  it("answers a read failure with a sanitized 503 that is never cached", async () => {
    const h = await withLogo(SVG, "image/svg+xml");
    h.fail("read");
    const response = await h.call("GET", h.path);
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: "INSTALLATION_READ_FAILED" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

/** Every owner-only route, with a request that would change something if it were admitted. */
const OWNER_ROUTES: readonly {
  readonly label: string;
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
}[] = [
  { label: "read the settings", method: "GET", path: INSTALLATION_SETTINGS_PATH },
  {
    body: { name: "Grace Fellowship", revision: 0 },
    label: "set the name",
    method: "PUT",
    path: INSTALLATION_SETTINGS_NAME_PATH,
  },
  {
    body: { name: null, revision: 0 },
    label: "clear the name",
    method: "PUT",
    path: INSTALLATION_SETTINGS_NAME_PATH,
  },
  {
    body: new Uint8Array(SVG),
    headers: { "content-type": "image/svg+xml" },
    label: "upload the logo",
    method: "PUT",
    path: logoPath(0),
  },
  {
    body: { revision: 0 },
    label: "remove the logo",
    method: "DELETE",
    path: INSTALLATION_SETTINGS_LOGO_PATH,
  },
  {
    body: new Uint8Array(SVG),
    headers: { "content-type": "image/svg+xml" },
    label: "upload the compact logo",
    method: "PUT",
    path: compactLogoPath(0),
  },
  {
    body: { revision: 0 },
    label: "remove the compact logo",
    method: "DELETE",
    path: INSTALLATION_SETTINGS_COMPACT_LOGO_PATH,
  },
  {
    body: { revision: 0, sidebar: "logo" },
    label: "set the sidebar's choice",
    method: "PUT",
    path: INSTALLATION_SETTINGS_SIDEBAR_PATH,
  },
];

describe("Settings → General and Branding are the platform owner's alone", () => {
  for (const route of OWNER_ROUTES) {
    it(`refuses anyone else to ${route.label}, and changes nothing`, async () => {
      const h = harness();
      for (const who of ["anonymous", "device", "member"]) {
        const response = await h.call(route.method, route.path, {
          body: route.body,
          headers: route.headers ?? {},
          who,
        });
        expect(response.status, who).toBe(403);
        expect(response.body).toEqual({ code: "AUTHORIZATION_DENIED" });
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
      for (const [who, code] of [
        ["broken", "PRINCIPAL_RESOLUTION_FAILED"],
        ["owner_unknown", "AUTHORIZATION_EVALUATION_FAILED"],
      ] as const) {
        const response = await h.call(route.method, route.path, {
          body: route.body,
          headers: route.headers ?? {},
          who,
        });
        expect(response.status, who).toBe(503);
        expect(response.body).toEqual({ code });
        expectNoLeak(response);
      }
      expect(h.changes).toEqual([]);
      expect(h.records).toEqual([]);
    });

    if (route.method !== "GET") {
      it(`needs a trusted origin to ${route.label}, even for the owner`, async () => {
        const h = harness();
        for (const headers of [
          { origin: "" },
          { origin: "https://elsewhere.example.test" },
          { origin: "null" },
        ]) {
          const response = await h.call(route.method, route.path, {
            body: route.body,
            headers: { ...route.headers, ...headers },
          });
          expect(response.status, headers.origin).toBe(403);
          expect(response.body).toEqual({ code: "UNTRUSTED_ORIGIN" });
        }
        expect(h.changes).toEqual([]);
      });
    }

    it(`refuses a cross-site request to ${route.label}`, async () => {
      const h = harness();
      const response = await h.call(route.method, route.path, {
        body: route.body,
        headers: { ...route.headers, "sec-fetch-site": "cross-site" },
      });
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ code: "CROSS_SITE_REQUEST_REFUSED" });
      expect(h.changes).toEqual([]);
    });
  }

  it("reads at most one piece of a refused upload, and passes none of it on (#111)", async () => {
    const h = harness();
    let pulls = 0;
    const piece = new Uint8Array(64 * 1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          controller.enqueue(piece);
        },
      },
      { highWaterMark: 0 },
    );
    const response = await h.app.request(logoPath(0), {
      body,
      duplex: "half",
      headers: { "content-type": "image/svg+xml", cookie: "session=member", origin },
      method: "PUT",
    } as RequestInit);
    expect(response.status).toBe(403);
    expect(pulls).toBeLessThanOrEqual(1);
    expect(h.changes).toEqual([]);
  });
});

describe("the owner's settings", () => {
  it("reads every field with its revision, never caching or sharing the answer", async () => {
    const h = harness();
    const response = await h.call("GET", INSTALLATION_SETTINGS_PATH);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      compactLogo: null,
      compactLogoRevision: 0,
      logo: null,
      logoRevision: 0,
      name: null,
      nameRevision: 0,
      sidebar: "name",
      sidebarRevision: 0,
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("vary")).toBe("Origin, Cookie");
  });

  it("answers a read failure with a sanitized 503", async () => {
    const h = harness();
    h.fail("read");
    const response = await h.call("GET", INSTALLATION_SETTINGS_PATH);
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: "INSTALLATION_READ_FAILED" });
  });
});

describe("the church's name", () => {
  it("is set and cleared against its revision, as the owner's Account, with the request's context", async () => {
    const h = harness();
    const set = await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body: { name: "  Grace Fellowship ", revision: 0 },
      headers: { "user-agent": "TestBrowser/1" },
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ name: "Grace Fellowship", nameRevision: 1 });
    expect(set.headers.get("cache-control")).toBe("no-store");
    expect(set.headers.get("vary")).toBe("Origin, Cookie");
    expect(h.changes[0]?.input).toMatchObject({
      actor: { id: OWNER, kind: "account" },
      audit: { client: { userAgent: "TestBrowser/1" } },
      expectedRevision: 0,
      name: "  Grace Fellowship ",
    });

    const cleared = await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body: { name: null, revision: 1 },
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({ name: null, nameRevision: 2 });
    expect(h.records).toEqual([
      { change: "set", field: "name" },
      { change: "cleared", field: "name" },
    ]);
  });

  it("refuses a change made from a stale revision, and changes nothing", async () => {
    const h = harness();
    await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, { body: { name: "First", revision: 0 } });
    const stale = await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body: { name: "Second", revision: 0 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ code: "INSTALLATION_CHANGED" });
    expect(h.settings().name).toBe("First");
  });

  it("refuses a name the rules refuse with its refusal code, never the name", async () => {
    const h = harness();
    const response = await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body: { name: "x".repeat(500), revision: 0 },
    });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      code: "INSTALLATION_NAME_INVALID",
      refusal: expect.stringMatching(/^INSTALLATION_NAME_[A-Z_]+$/u),
    });
    expect(response.text).not.toContain("xxx");
    expect(h.records).toEqual([]);
  });

  it.each([
    ["no body", undefined],
    ["text that isn't JSON", "name=Grace"],
    ["an array", [0, "Grace"]],
    ["no revision", { name: "Grace" }],
    ["no name", { revision: 0 }],
    ["an extra field", { name: "Grace", revision: 0, sidebar: "logo" }],
    ["a revision as text", { name: "Grace", revision: "0" }],
    ["a negative revision", { name: "Grace", revision: -1 }],
    ["a fractional revision", { name: "Grace", revision: 0.5 }],
    ["an unsafe revision", { name: "Grace", revision: 2 ** 53 }],
    ["a name that isn't text", { name: 42, revision: 0 }],
  ])("refuses %s as an invalid request", async (_label, body) => {
    const h = harness();
    const response = await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body,
      headers: body === undefined ? {} : { "content-type": "application/json" },
    });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ code: "INVALID_REQUEST" });
    expect(h.changes).toEqual([]);
  });

  it("refuses a body over the platform's 16 KiB with the platform's 413", async () => {
    const h = harness();
    const response = await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body: { name: "x".repeat(20_000), revision: 0 },
    });
    expect(response.status).toBe(413);
    expect(response.body).toEqual({ code: "REQUEST_BODY_TOO_LARGE" });
    expect(h.changes).toEqual([]);
  });

  it("answers a failed write with a sanitized 503, and anything unexpected with a 500", async () => {
    const h = harness();
    h.fail("write");
    const failed = await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body: { name: "Grace", revision: 0 },
    });
    expect(failed.status).toBe(503);
    expect(failed.body).toEqual({ code: "INSTALLATION_WRITE_FAILED" });
    h.fail("throw");
    const unexpected = await h.call("PUT", INSTALLATION_SETTINGS_NAME_PATH, {
      body: { name: "Grace", revision: 0 },
    });
    expect(unexpected.status).toBe(500);
    expect(unexpected.body).toEqual({ code: "INTERNAL_ERROR" });
    expectNoLeak(unexpected);
  });
});

describe("the sidebar's choice", () => {
  // ADR 0133: the compact logo alone joined the four; `logo` is the full logo alone.
  it.each(["name", "compact-logo", "logo", "both", "hidden"])("accepts %s", async (sidebar) => {
    const h = harness();
    const response = await h.call("PUT", INSTALLATION_SETTINGS_SIDEBAR_PATH, {
      body: { revision: 0, sidebar },
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ sidebar });
    expect(h.changes[0]?.input).toMatchObject({ actor: { id: OWNER, kind: "account" } });
  });

  it("refuses any other choice, and a stale revision", async () => {
    const h = harness();
    const other = await h.call("PUT", INSTALLATION_SETTINGS_SIDEBAR_PATH, {
      body: { revision: 0, sidebar: "Hidden" },
    });
    expect(other.status).toBe(400);
    expect(other.body).toEqual({ code: "INSTALLATION_SIDEBAR_INVALID" });
    for (const sidebar of ["compact", "full-logo", "compactLogo"]) {
      const near = await h.call("PUT", INSTALLATION_SETTINGS_SIDEBAR_PATH, {
        body: { revision: 0, sidebar },
      });
      expect(near.body).toEqual({ code: "INSTALLATION_SIDEBAR_INVALID" });
    }
    await h.call("PUT", INSTALLATION_SETTINGS_SIDEBAR_PATH, {
      body: { revision: 0, sidebar: "both" },
    });
    const stale = await h.call("PUT", INSTALLATION_SETTINGS_SIDEBAR_PATH, {
      body: { revision: 0, sidebar: "logo" },
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ code: "INSTALLATION_CHANGED" });
    expect(h.settings().sidebar).toBe("both");
  });

  it.each([
    ["a choice that isn't text", { revision: 0, sidebar: 1 }],
    ["an extra field", { name: null, revision: 0, sidebar: "logo" }],
    ["no revision", { sidebar: "logo" }],
  ])("refuses %s as an invalid request", async (_label, body) => {
    const h = harness();
    const response = await h.call("PUT", INSTALLATION_SETTINGS_SIDEBAR_PATH, { body });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ code: "INVALID_REQUEST" });
  });
});

describe("the logo's upload", () => {
  const upload = (
    h: ReturnType<typeof harness>,
    bytes: Uint8Array,
    mediaType: string | undefined,
    revision: number | string = 0,
  ) =>
    h.call("PUT", logoPath(revision), {
      body: bytes,
      headers: mediaType === undefined ? {} : { "content-type": mediaType },
    });

  it.each([
    ["an SVG", SVG, "image/svg+xml"],
    ["an SVG typed with a parameter", SVG, "Image/SVG+XML; charset=utf-8"],
    ["a PNG", png(), "image/png"],
  ])("saves %s and answers with its URL", async (_label, bytes, mediaType) => {
    const h = harness();
    const response = await upload(h, new Uint8Array(bytes), mediaType);
    expect(response.status).toBe(200);
    const essence = mediaType.split(";")[0]?.toLowerCase();
    expect(response.body).toMatchObject({
      logo: {
        mediaType: essence,
        url: `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(bytes)}`,
      },
      logoRevision: 1,
    });
    expect(h.changes[0]?.input).toMatchObject({
      actor: { id: OWNER, kind: "account" },
      expectedRevision: 0,
      mediaType: essence,
    });
    expect(h.records).toEqual([{ change: "set", field: "logo" }]);
  });

  it.each([
    ["GIF", "image/gif"],
    ["plain text", "text/plain"],
    ["JSON", "application/json"],
    ["an SVG's type with a missing subtype", "image/"],
  ])("refuses %s with a 415, reading nothing", async (_label, mediaType) => {
    const h = harness();
    const response = await upload(h, new Uint8Array(SVG), mediaType);
    expect(response.status).toBe(415);
    expect(response.body).toEqual({
      code: "INSTALLATION_LOGO_INVALID",
      refusal: "INSTALLATION_LOGO_UNSUPPORTED_TYPE",
    });
    expect(h.changes).toEqual([]);
  });

  it("refuses an upload with no type with a 415", async () => {
    const h = harness();
    const response = await h.app.request(logoPath(0), {
      body: new Uint8Array(SVG),
      headers: { cookie: "session=owner", origin },
      method: "PUT",
    });
    expect(response.status).toBe(415);
    expect(h.changes).toEqual([]);
  });

  it("refuses a file that isn't the type it was declared as with a 415", async () => {
    const h = harness();
    const response = await upload(h, new Uint8Array(SVG), "image/png");
    expect(response.status).toBe(415);
    expect(response.body).toEqual({
      code: "INSTALLATION_LOGO_INVALID",
      refusal: "INSTALLATION_LOGO_UNSUPPORTED_TYPE",
    });
    expect(h.records).toEqual([]);
  });

  it("refuses a hostile SVG with its refusal code, never its content", async () => {
    const h = harness();
    const response = await upload(h, new Uint8Array(HOSTILE_SVG), "image/svg+xml");
    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      code: "INSTALLATION_LOGO_INVALID",
      refusal: "INSTALLATION_LOGO_UNSAFE",
    });
    expect(response.text).not.toContain("alert");
    expect(h.settings().logo).toBeNull();
    expect(h.records).toEqual([]);
  });

  it("refuses an empty file as one that can't be read", async () => {
    const h = harness();
    const response = await upload(h, new Uint8Array(0), "image/png");
    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      code: "INSTALLATION_LOGO_INVALID",
      refusal: "INSTALLATION_LOGO_INVALID",
    });
    expect(h.changes).toEqual([]);
  });

  it("has a limit of exactly Core's 256 KiB", () => {
    expect(INSTALLATION_LOGO_MAX_BODY_BYTES).toBe(256 * 1024);
    expect(INSTALLATION_LOGO_MAX_BODY_BYTES).toBe(INSTALLATION_LOGO_MAX_BYTES);
  });

  it("refuses a declared size over 256 KiB with a 413, reading nothing", async () => {
    const h = harness();
    const response = await upload(
      h,
      new Uint8Array(INSTALLATION_LOGO_MAX_BYTES + 1).fill(0x20),
      "image/svg+xml",
    );
    expect(response.status).toBe(413);
    expect(response.body).toEqual({ code: "REQUEST_BODY_TOO_LARGE" });
    expect(h.changes).toEqual([]);
  });

  it("refuses an undeclared size over 256 KiB with a 413 as it is read, and saves nothing", async () => {
    const h = harness();
    const piece = new Uint8Array(64 * 1024).fill(0x20);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 5) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(piece);
      },
    });
    const response = await h.app.request(logoPath(0), {
      body,
      duplex: "half",
      headers: { "content-type": "image/svg+xml", cookie: "session=owner", origin },
      method: "PUT",
    } as RequestInit);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ code: "REQUEST_BODY_TOO_LARGE" });
    expect(h.changes).toEqual([]);
  });

  it("lets a file of exactly 256 KiB reach the checks", async () => {
    const h = harness();
    const bytes = Buffer.alloc(INSTALLATION_LOGO_MAX_BYTES, 0x20);
    SVG.copy(bytes);
    const response = await upload(h, new Uint8Array(bytes), "image/svg+xml");
    expect(response.status).not.toBe(413);
    expect(h.changes).toHaveLength(1);
  });

  it("refuses a change made from a stale revision, and changes nothing", async () => {
    const h = harness();
    expect((await upload(h, new Uint8Array(SVG), "image/svg+xml")).status).toBe(200);
    const stale = await upload(h, new Uint8Array(png()), "image/png", 0);
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ code: "INSTALLATION_CHANGED" });
    expect(h.settings().logo?.mediaType).toBe("image/svg+xml");
  });

  it.each([
    ["no revision", INSTALLATION_SETTINGS_LOGO_PATH],
    ["an empty revision", `${INSTALLATION_SETTINGS_LOGO_PATH}?revision=`],
    ["a revision with a leading zero", logoPath("01")],
    ["a negative revision", logoPath("-1")],
    ["a fractional revision", logoPath("1.5")],
    ["a revision past the safe integers", logoPath("90071992547409930")],
    ["two revisions", `${logoPath(0)}&revision=1`],
    ["another parameter", `${logoPath(0)}&type=png`],
  ])("refuses %s as an invalid request", async (_label, path) => {
    const h = harness();
    const response = await h.call("PUT", path, {
      body: new Uint8Array(SVG),
      headers: { "content-type": "image/svg+xml" },
    });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ code: "INVALID_REQUEST" });
    expect(h.changes).toEqual([]);
  });
});

describe("removing the logo", () => {
  it("removes it against its revision, and its URL stops working", async () => {
    const h = harness();
    await h.call("PUT", logoPath(0), {
      body: new Uint8Array(SVG),
      headers: { "content-type": "image/svg+xml" },
    });
    const removed = await h.call("DELETE", INSTALLATION_SETTINGS_LOGO_PATH, {
      body: { revision: 1 },
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ logo: null, logoRevision: 2 });
    expect(h.records.at(-1)).toEqual({ change: "cleared", field: "logo" });
    const gone = await h.call(
      "GET",
      `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(SVG)}`,
    );
    expect(gone.status).toBe(404);
  });

  it("refuses a stale revision and an invalid body", async () => {
    const h = harness();
    await h.call("PUT", logoPath(0), {
      body: new Uint8Array(SVG),
      headers: { "content-type": "image/svg+xml" },
    });
    const stale = await h.call("DELETE", INSTALLATION_SETTINGS_LOGO_PATH, {
      body: { revision: 0 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ code: "INSTALLATION_CHANGED" });
    for (const body of [undefined, {}, { revision: "1" }, { revision: 1, logo: null }]) {
      const response = await h.call("DELETE", INSTALLATION_SETTINGS_LOGO_PATH, {
        body,
        headers: { "content-type": "application/json" },
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body).toEqual({ code: "INVALID_REQUEST" });
    }
    expect(h.settings().logo).not.toBeNull();
  });
});

describe("the compact logo, beside the full one (ADR 0133)", () => {
  const putCompact = (
    h: ReturnType<typeof harness>,
    bytes: Uint8Array,
    mediaType: string | undefined,
    revision: number | string = 0,
  ) =>
    h.call("PUT", compactLogoPath(revision), {
      body: bytes,
      headers: mediaType === undefined ? {} : { "content-type": mediaType },
    });

  it("is saved on its own, against its own revision, recorded as the compact logo", async () => {
    const h = harness();
    const response = await putCompact(h, new Uint8Array(png()), "image/png");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      compactLogo: {
        mediaType: "image/png",
        url: `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(png())}`,
      },
      compactLogoRevision: 1,
      logo: null,
      logoRevision: 0,
    });
    expect(h.changes).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({
          actor: { id: OWNER, kind: "account" },
          expectedRevision: 0,
          mediaType: "image/png",
        }),
        method: "setCompactLogo",
      }),
    ]);
    expect(h.records).toEqual([{ change: "set", field: "compact-logo" }]);
  });

  it("leaves the full logo alone, and the presentation shows both", async () => {
    const h = harness();
    await h.call("PUT", logoPath(0), {
      body: new Uint8Array(SVG),
      headers: { "content-type": "image/svg+xml" },
    });
    expect((await putCompact(h, new Uint8Array(png()), "image/png")).status).toBe(200);

    const shown = await h.call("GET", INSTALLATION_PRESENTATION_PATH, { who: "anonymous" });
    expect(shown.body).toEqual({
      compactLogo: {
        mediaType: "image/png",
        url: `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(png())}`,
      },
      logo: {
        mediaType: "image/svg+xml",
        url: `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(SVG)}`,
      },
      name: null,
      sidebar: "name",
    });

    // Each logo is delivered at its own digest, with the same delivery headers.
    for (const [bytes, mediaType] of [
      [SVG, "image/svg+xml"],
      [png(), "image/png"],
    ] as const) {
      const delivered = await h.call(
        "GET",
        `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(bytes)}`,
      );
      expect(delivered.status, mediaType).toBe(200);
      expect(Buffer.from(delivered.bytes).equals(bytes)).toBe(true);
      expect(delivered.headers.get("content-type")).toBe(mediaType);
      expect(delivered.headers.get("content-security-policy")).toBe(
        INSTALLATION_LOGO_CONTENT_SECURITY_POLICY,
      );
      expect(delivered.headers.get("cache-control")).toBe(INSTALLATION_LOGO_CACHE_CONTROL);
    }

    // Removing the compact logo keeps the full one, and its URL.
    const removed = await h.call("DELETE", INSTALLATION_SETTINGS_COMPACT_LOGO_PATH, {
      body: { revision: 1 },
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ compactLogo: null, compactLogoRevision: 2 });
    expect(h.settings().logo?.mediaType).toBe("image/svg+xml");
    expect(h.records.at(-1)).toEqual({ change: "cleared", field: "compact-logo" });
    expect(
      (await h.call("GET", `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(png())}`))
        .status,
    ).toBe(404);
    expect(
      (await h.call("GET", `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(SVG)}`))
        .status,
    ).toBe(200);
  });

  it("keeps serving a file both logos share while either still holds it", async () => {
    const h = harness();
    await h.call("PUT", logoPath(0), {
      body: new Uint8Array(SVG),
      headers: { "content-type": "image/svg+xml" },
    });
    await putCompact(h, new Uint8Array(SVG), "image/svg+xml");
    await h.call("DELETE", INSTALLATION_SETTINGS_LOGO_PATH, { body: { revision: 1 } });
    const delivered = await h.call(
      "GET",
      `${INSTALLATION_LOGO_PATH_PREFIX}${installationLogoDigest(SVG)}`,
    );
    expect(delivered.status).toBe(200);
  });

  it("is refused for a stale revision of its own, whatever the full logo's revision", async () => {
    const h = harness();
    await h.call("PUT", logoPath(0), {
      body: new Uint8Array(SVG),
      headers: { "content-type": "image/svg+xml" },
    });
    // The full logo's revision is now 1; the compact logo's is still 0.
    const stale = await putCompact(h, new Uint8Array(png()), "image/png", 1);
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ code: "INSTALLATION_CHANGED" });
    expect((await putCompact(h, new Uint8Array(png()), "image/png", 0)).status).toBe(200);
    const staleRemove = await h.call("DELETE", INSTALLATION_SETTINGS_COMPACT_LOGO_PATH, {
      body: { revision: 0 },
    });
    expect(staleRemove.status).toBe(409);
    expect(h.settings().compactLogo).not.toBeNull();
  });

  it("has the full logo's rules: type, safety and size", async () => {
    const h = harness();
    const wrongType = await putCompact(h, new Uint8Array(SVG), "image/gif");
    expect(wrongType.status).toBe(415);
    expect(wrongType.body).toEqual({
      code: "INSTALLATION_LOGO_INVALID",
      refusal: "INSTALLATION_LOGO_UNSUPPORTED_TYPE",
    });
    const hostile = await putCompact(h, new Uint8Array(HOSTILE_SVG), "image/svg+xml");
    expect(hostile.status).toBe(400);
    expect(hostile.body).toEqual({
      code: "INSTALLATION_LOGO_INVALID",
      refusal: "INSTALLATION_LOGO_UNSAFE",
    });
    expect(hostile.text).not.toContain("alert");
    const tooLarge = await putCompact(
      h,
      new Uint8Array(INSTALLATION_LOGO_MAX_BYTES + 1).fill(0x20),
      "image/svg+xml",
    );
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toEqual({ code: "REQUEST_BODY_TOO_LARGE" });
    for (const path of [INSTALLATION_SETTINGS_COMPACT_LOGO_PATH, compactLogoPath("01")]) {
      const invalid = await h.call("PUT", path, {
        body: new Uint8Array(SVG),
        headers: { "content-type": "image/svg+xml" },
      });
      expect(invalid.status, path).toBe(400);
      expect(invalid.body).toEqual({ code: "INVALID_REQUEST" });
    }
    const badRemove = await h.call("DELETE", INSTALLATION_SETTINGS_COMPACT_LOGO_PATH, {
      body: { revision: "0" },
    });
    expect(badRemove.status).toBe(400);
    expect(h.settings().compactLogo).toBeNull();
    expect(h.records).toEqual([]);
  });
});

describe("in the composed app, across origins", () => {
  const dashboardOrigin = "https://dashboard.example.test";

  function composed(options: { readonly withInstallation?: boolean } = {}) {
    const fake = fakeStore();
    const app = createApiApp({
      account: createInMemoryAccountStore(),
      authorization: {
        delegation: allowingDelegation(),
        evaluator: createAuthorizationEvaluator({
          facts: predicateAuthorizationFacts({
            declarations: CORE_PERMISSION_REGISTRY.declarations,
            isPlatformOwner: (userId) => userId === OWNER,
          }),
        }),
        inspection: unusedInspection(),
        registry: composePlatformPermissionRegistry([]),
        review: unusedReview(),
        roles: unusedRoleStore(),
        store: platformOwners as unknown as AuthorizationStore,
      },
      dashboard: createInMemoryDashboardStore(),
      dashboardHostAssets: testDashboardHostAssets(),
      health: readyHealth(),
      ...(options.withInstallation === false ? {} : { installation: fake.store }),
      moduleConfiguration: emptyModuleConfiguration(),
      moduleLifecycle: {
        snapshot: moduleLifecycleSnapshotFor([], { modules: [] }),
        store: createInMemoryModuleLifecycleStore(),
      },
      moduleRealtime: EMPTY_MODULE_REALTIME_REGISTRY,
      moduleRoutes: Object.freeze([]),
      moduleServices: Object.freeze({
        database: Object.freeze({}) as unknown as ModuleDatabase,
      }) as LegacyModuleRuntimeServices,
      moduleStorage: emptyModuleStorage(),
      moduleUi: createModuleUiPublicationRegistry([]),
      runtime: fakeRuntime().runtime,
      trustedOrigins: [dashboardOrigin],
    });
    return { ...fake, app };
  }

  it("lets a trusted Dashboard origin read the presentation, and revalidate it", async () => {
    const { app } = composed();
    const response = await app.request(INSTALLATION_PRESENTATION_PATH, {
      headers: { origin: dashboardOrigin },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(dashboardOrigin);
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("vary")).toBe("Origin");
    expect(response.headers.get("x-request-id")).not.toBeNull();
    const etag = response.headers.get("etag") ?? "";

    const revalidated = await app.request(INSTALLATION_PRESENTATION_PATH, {
      headers: { "if-none-match": etag, origin: dashboardOrigin },
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("access-control-allow-origin")).toBe(dashboardOrigin);
  });

  it("never grants another origin the presentation's answer", async () => {
    const { app } = composed();
    const response = await app.request(INSTALLATION_PRESENTATION_PATH, {
      headers: { origin: "https://elsewhere.example.test" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("lets a trusted origin's preflight through for an upload typed as an image", async () => {
    const { app } = composed();
    const response = await app.request(logoPath(0), {
      headers: {
        "access-control-request-headers": "content-type",
        "access-control-request-method": "PUT",
        origin: dashboardOrigin,
      },
      method: "OPTIONS",
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(dashboardOrigin);
    expect(response.headers.get("access-control-allow-methods")).toContain("PUT");
    expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).toBe(
      "content-type",
    );
  });

  it("changes a setting from a trusted origin, and the presentation shows it at once", async () => {
    const { app } = composed();
    const saved = await app.request(INSTALLATION_SETTINGS_NAME_PATH, {
      body: JSON.stringify({ name: "Grace Fellowship", revision: 0 }),
      headers: {
        "content-type": "application/json",
        cookie: "session=owner",
        origin: dashboardOrigin,
      },
      method: "PUT",
    });
    expect(saved.status).toBe(200);
    expect(saved.headers.get("access-control-allow-origin")).toBe(dashboardOrigin);
    const shown = await app.request(INSTALLATION_PRESENTATION_PATH);
    expect(((await shown.json()) as { name: string }).name).toBe("Grace Fellowship");
  });

  it("has none of these routes in a composition without the store", async () => {
    const { app } = composed({ withInstallation: false });
    for (const path of [INSTALLATION_PRESENTATION_PATH, INSTALLATION_SETTINGS_PATH]) {
      const response = await app.request(path, { headers: { cookie: "session=owner" } });
      expect(response.status, path).toBe(404);
      expect(await response.json()).toEqual({ code: "NOT_FOUND" });
    }
  });
});
