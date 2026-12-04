import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  parseModuleManifest,
} from "@ekklesia/contracts";
import {
  type AccountDirectory,
  type AccountDirectoryEntry,
  AccountDirectoryError,
  type DisplayNameQueryable,
} from "@ekklesia/core/account";
import type { BoundaryRecord, SecurityAuditBoundaryRecorder } from "@ekklesia/core/audit";
import {
  type AuthorizationStore,
  CORE_ACCOUNTS_DISPLAY_NAMES_READ,
  CORE_AUTHORIZATION_ACCESS_INSPECT,
  CORE_AUTHORIZATION_GRANTS_MANAGE,
  CORE_AUTHORIZATION_ROLES_ASSIGN,
  CORE_AUTHORIZATION_ROLES_MANAGE,
  type ManagementReach,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  composePlatformPermissionRegistry,
  createModuleUiPublicationRegistry,
  type DiscoveredModule,
  EMPTY_MODULE_REALTIME_REGISTRY,
  type ModuleDatabase,
} from "@ekklesia/core/modules";
import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_DIRECTORY_LIMITS,
  ACCOUNT_LOOKUP_LIMITS,
  createAccountReadLimiter,
} from "../src/account-read-limiter.js";
import { createApiApp } from "../src/app.js";
import {
  evaluatorFrom,
  reachingByEvaluator,
  unusedInspection,
  unusedReview,
  unusedRoleStore,
} from "./support/authorization-facts.js";
import { testDashboardHostAssets } from "./support/dashboard-host-assets.js";
import { createInMemoryAccountStore } from "./support/in-memory-account-store.js";
import { createInMemoryDashboardStore } from "./support/in-memory-dashboard-store.js";
import { emptyModuleConfiguration } from "./support/in-memory-module-configuration.js";
import { emptyModuleLifecycle } from "./support/in-memory-module-lifecycle.js";
import { emptyModuleStorage } from "./support/in-memory-module-storage.js";
import { bodyBytes, sendRawBody } from "./support/raw-request.js";
import { readyHealth } from "./support/ready-health.js";

/**
 * The administrative Account reads (ADR 0097 §2–§4), over HTTP with fakes for the service and its
 * records: admission, the order of checks, the minimum answers, record-before-answer, the limits and
 * their write bounds, and display names. The real queries and records run against PostgreSQL in
 * `core/tests/account-directory.integration.ts`.
 */

const origin = "https://dashboard.example.test";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A test-only stand-in for task 21's directory permission, registered only here (ADR 0097 §2). */
const STAND_IN = "standin.accounts.directory.read";

function standInModule(): DiscoveredModule {
  const manifest = parseModuleManifest({
    capabilities: [],
    compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" },
    configuration: [],
    entrypoints: { server: "./dist/server/index.js" },
    id: "standin",
    manifestVersion: 8,
    name: "Stand-in",
    permissions: [{ baseline: "restricted", description: "A stand-in (test only).", id: STAND_IN }],
    version: "0.1.0",
  });
  return {
    contributions: [],
    directory: "/modules/standin",
    entrypoints: { server: "/modules/standin/dist/server/index.js" },
    manifest,
    manifestPath: "/modules/standin/ekklesia.module.json",
    packageName: "@test/standin",
  };
}

const ACCOUNTS: Readonly<Record<string, AccountDirectoryEntry>> = {
  u_jo: {
    createdAt: "2026-03-12T00:00:00.000Z",
    displayName: "Jo Chen",
    email: "jo@example.test",
    emailVerified: false,
    id: "u_jo",
    platformOwner: false,
    status: "deactivated",
  },
  u_sam: {
    createdAt: "2026-01-01T00:00:00.000Z",
    displayName: "Sam Rivera",
    email: "sam@example.test",
    emailVerified: true,
    id: "u_sam",
    platformOwner: false,
    status: "active",
  },
};

function fakeRecorder(): SecurityAuditBoundaryRecorder & { readonly taken: BoundaryRecord[] } {
  const taken: BoundaryRecord[] = [];
  return {
    flush: async () => undefined,
    record: (record) => {
      taken.push(record);
    },
    stop: async () => undefined,
    taken,
  };
}

interface HarnessOptions {
  /** Permissions held unscoped, by Account. */
  readonly grants?: Readonly<Record<string, readonly string[]>>;
  /** Management reach overrides, by Account and permission. */
  readonly reach?: Readonly<Record<string, Readonly<Record<string, ManagementReach>>>>;
  readonly owners?: readonly string[];
  readonly auditFails?: boolean;
  readonly readFails?: boolean;
  readonly directoryAuthority?: string;
}

function harness(options: HarnessOptions = {}) {
  let now = 1_000_000;
  const time = {
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
  const recorder = fakeRecorder();
  const owners = new Set(options.owners ?? []);
  const grants = options.grants ?? {};
  const holds = (principal: EkklesiaPrincipal, permission: string) =>
    principal.kind === "authenticated" &&
    (owners.has(principal.userId) || (grants[principal.userId] ?? []).includes(permission));
  const evaluator = evaluatorFrom({
    authorize: vi.fn(async (request) => ({
      allowed: holds(request.principal, String(request.permission)),
    })) as never,
  });
  const byEvaluator = reachingByEvaluator(
    { expandRole: vi.fn(), grant: vi.fn(), revoke: vi.fn() } as never,
    evaluator,
  );
  const delegation = {
    ...byEvaluator,
    reach: vi.fn(async (principal: EkklesiaPrincipal, management: never) => {
      const override =
        principal.kind === "authenticated"
          ? options.reach?.[principal.userId]?.[String(management)]
          : undefined;
      return override ?? byEvaluator.reach(principal, management);
    }),
  };
  // Each session cookie names its Account: two cookies may name one Account (two sessions).
  const runtime: EkklesiaIdentityRuntime = {
    handleAuthRequest: vi.fn(),
    resolvePrincipal: vi.fn(async (headers: Headers) => {
      const match = /(?:^|;\s*)session=([a-z_]+)(?:-[0-9]+)?/u.exec(headers.get("cookie") ?? "");
      return match?.[1] === undefined
        ? ANONYMOUS_PRINCIPAL
        : createAuthenticatedPrincipal(match[1]);
    }),
  };
  const directory = {
    findBySignInEmail: vi.fn(async (email: string) => {
      if (options.readFails) throw new AccountDirectoryError("ACCOUNT_READ_FAILED");
      const found = Object.values(ACCOUNTS).find((account) => account.email === email);
      return found === undefined
        ? undefined
        : { displayName: found.displayName, id: found.id, status: found.status };
    }),
    get: vi.fn(async (id: string) => {
      if (options.readFails) throw new AccountDirectoryError("ACCOUNT_READ_FAILED");
      const found = ACCOUNTS[id];
      return found === undefined ? undefined : { ...found, onlyActivePlatformOwner: false };
    }),
    list: vi.fn(async (input: { readonly cursor?: string }) => {
      if (options.readFails) throw new AccountDirectoryError("ACCOUNT_READ_FAILED");
      if (input.cursor === "bad")
        throw new AccountDirectoryError("ACCOUNT_DIRECTORY_CURSOR_INVALID");
      return { accounts: Object.values(ACCOUNTS), nextCursor: null };
    }),
  } satisfies AccountDirectory;
  /** Every statement the routes' recorder ran, and its parameters. */
  const statements: { readonly text: string; readonly values: unknown[] }[] = [];
  const auditPool = {
    connect: vi.fn(async () => ({
      query: vi.fn(async (text: string, values: unknown[] = []) => {
        statements.push({ text, values });
        if (options.auditFails && text.includes("security_audit_append")) {
          throw new Error("audit refuses appends");
        }
        return {
          rows: text.includes("security_audit_append")
            ? [{ id: "00000000-0000-4000-8000-000000000001" }]
            : [],
        };
      }),
      release: vi.fn(),
    })),
  };
  const names = {
    query: vi.fn(async (_text: string, values?: unknown[]) => ({
      rows: ((values?.[0] as string[]) ?? [])
        .filter((id) => ACCOUNTS[id] !== undefined)
        .map((id) => ({ id, name: ACCOUNTS[id]?.displayName })),
    })),
  };
  const lookupLimiter = createAccountReadLimiter({
    now: time.now,
    policy: ACCOUNT_LOOKUP_LIMITS,
    sweepIntervalMs: 0,
  });
  const directoryLimiter = createAccountReadLimiter({
    now: time.now,
    policy: ACCOUNT_DIRECTORY_LIMITS,
    sweepIntervalMs: 0,
  });
  const store = {
    isActivePlatformOwner: vi.fn(async (userId: string) => owners.has(userId)),
  } as unknown as AuthorizationStore;
  const app = createApiApp({
    account: createInMemoryAccountStore(),
    accountDirectory: {
      auditPool,
      directory,
      ...(options.directoryAuthority === undefined
        ? {}
        : { directoryAuthority: options.directoryAuthority as never }),
      directoryLimiter,
      displayNames: names as unknown as DisplayNameQueryable,
      lookupLimiter,
    },
    audit: { recorder },
    authorization: {
      delegation: delegation as never,
      evaluator,
      inspection: unusedInspection(),
      registry: composePlatformPermissionRegistry([standInModule()]),
      review: unusedReview(),
      roles: unusedRoleStore(),
      store,
    },
    dashboard: createInMemoryDashboardStore(),
    dashboardHostAssets: testDashboardHostAssets(),
    health: readyHealth(),
    moduleConfiguration: emptyModuleConfiguration(),
    moduleLifecycle: emptyModuleLifecycle(),
    moduleRealtime: EMPTY_MODULE_REALTIME_REGISTRY,
    moduleRoutes: Object.freeze([]),
    moduleServices: Object.freeze({ database: {} as ModuleDatabase }),
    moduleStorage: emptyModuleStorage(),
    moduleUi: createModuleUiPublicationRegistry([]),
    runtime,
    trustedOrigins: [origin],
  });
  /** The records written before an answer, as the append function received them. */
  const appended = () =>
    statements
      .filter((statement) => statement.text.includes("security_audit_append"))
      .map((statement) => JSON.parse(String(statement.values[0])) as Record<string, unknown>);
  const post = (
    path: string,
    body: unknown,
    session?: string,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        origin,
        ...(session === undefined ? {} : { cookie: `session=${session}` }),
        ...headers,
      },
      method: "POST",
    });
  const get = (path: string, session?: string, headers: Record<string, string> = {}) =>
    app.request(path, {
      headers: { ...(session === undefined ? {} : { cookie: `session=${session}` }), ...headers },
    });
  return {
    app,
    appended,
    auditPool,
    directory,
    directoryLimiter,
    get,
    lookupLimiter,
    names,
    post,
    recorder,
    time,
  };
}

const lookup = (h: ReturnType<typeof harness>, email: unknown, session = "u_lead") =>
  h.post("/api/v1/accounts/lookup", { email }, session);

const ASSIGN = String(CORE_AUTHORIZATION_ROLES_ASSIGN);
const GRANTS = String(CORE_AUTHORIZATION_GRANTS_MANAGE);
const INSPECT = String(CORE_AUTHORIZATION_ACCESS_INSPECT);
const NAMES = String(CORE_ACCOUNTS_DISPLAY_NAMES_READ);

describe("POST /api/v1/accounts/lookup: who may look up (ADR 0097 §3)", () => {
  it("admits roles.assign or grants.manage reach, scoped or not, an inspector, and the owner", async () => {
    const h = harness({
      grants: { u_assign: [ASSIGN], u_grants: [GRANTS], u_inspect: [INSPECT] },
      owners: ["u_owner"],
      reach: {
        u_scoped: { [ASSIGN]: { kind: "scopes", scopes: ["example.board:youth" as never] } },
      },
    });
    for (const session of ["u_assign", "u_grants", "u_inspect", "u_owner", "u_scoped"]) {
      const response = await lookup(h, "sam@example.test", session);
      expect(response.status, session).toBe(200);
    }
  });

  it("refuses everyone else, a relationship-only holder included, with a bounded refusal record and no permission named", async () => {
    // Holds roles.assign by the evaluator, but only from a relationship grant: no reach.
    const h = harness({
      grants: { u_plain: [], u_related: [ASSIGN] },
      reach: { u_related: { [ASSIGN]: { kind: "none" } } },
    });
    for (const session of ["u_plain", "u_related"]) {
      const response = await lookup(h, "sam@example.test", session);
      expect(response.status, session).toBe(403);
      expect(await response.json()).toEqual({ code: "AUTHORIZATION_DENIED" });
    }
    expect(h.directory.findBySignInEmail).not.toHaveBeenCalled();
    expect(h.recorder.taken.map((record) => record.input)).toEqual([
      expect.objectContaining({
        action: "account.lookup",
        actor: { id: "u_plain", kind: "account" },
        outcome: "refused",
        reasonCode: "not-permitted",
      }),
      expect.objectContaining({ actor: { id: "u_related", kind: "account" } }),
    ]);
    for (const record of h.recorder.taken) {
      expect(record.input).not.toHaveProperty("targetId");
      expect(record.input).not.toHaveProperty("subjectAccountId");
      expect(JSON.stringify(record.input)).not.toContain("example.test");
    }
  });
});

describe("POST /api/v1/accounts/lookup: the answer (ADR 0097 §3)", () => {
  it("finds one Account by its exact, normalized sign-in email, with only its id and status", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] } });
    const found = await lookup(h, "  Sam@Example.TEST ");
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ match: { id: "u_sam", status: "active" } });
    expect(h.directory.findBySignInEmail).toHaveBeenCalledWith("sam@example.test");
  });

  it("answers a miss and a match alike in status and headers", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] } });
    const found = await lookup(h, "sam@example.test");
    const missing = await lookup(h, "nobody@example.test");
    expect(missing.status).toBe(found.status);
    expect(await missing.json()).toEqual({ match: null });
    for (const header of ["cache-control", "vary", "content-type"]) {
      expect(missing.headers.get(header), header).toBe(found.headers.get(header));
    }
    expect(found.headers.get("cache-control")).toBe("no-store");
  });

  it("finds a deactivated Account and marks it", async () => {
    const h = harness({ grants: { u_lead: [GRANTS] } });
    expect(await (await lookup(h, "jo@example.test")).json()).toEqual({
      match: { id: "u_jo", status: "deactivated" },
    });
  });

  it("names the Account only to a viewer who independently holds the display-names permission", async () => {
    const withNames = harness({ grants: { u_lead: [INSPECT, NAMES] } });
    expect(await (await lookup(withNames, "sam@example.test")).json()).toEqual({
      match: { displayName: "Sam Rivera", id: "u_sam", status: "active" },
    });
    // Reach and inspection confer no name.
    const without = harness({ grants: { u_lead: [ASSIGN, GRANTS, INSPECT] } });
    expect(await (await lookup(without, "sam@example.test")).json()).toEqual({
      match: { id: "u_sam", status: "active" },
    });
  });

  it("matches nothing but the whole address: patterns and parts are ordinary text", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] } });
    for (const email of [
      "sa%@example.test",
      "s_m@example.test",
      "*@example.test",
      "am@example.test",
    ]) {
      const response = await lookup(h, email);
      expect(response.status, email).toBe(200);
      expect(await response.json(), email).toEqual({ match: null });
    }
    expect(h.directory.findBySignInEmail).toHaveBeenCalledWith("sa%@example.test");
  });

  it("refuses anything but one address, counting it and recording nothing", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] } });
    const malformed: unknown[] = [
      ["sam@example.test"],
      { email: "sam@example.test", extra: 1 },
      { email: ["sam@example.test", "jo@example.test"] },
      { email: `${"a".repeat(250)}@example.test` },
      { email: "not an address" },
      { email: "sam@" },
      {},
    ];
    for (const body of malformed) {
      const response = await h.post("/api/v1/accounts/lookup", body, "u_lead");
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(h.directory.findBySignInEmail).not.toHaveBeenCalled();
    expect(h.appended()).toEqual([]);
    expect(h.recorder.taken).toEqual([]);
    // Each one was admitted, so each counted.
    expect(h.lookupLimiter.size().times).toBe(malformed.length);
  });
});

describe("POST /api/v1/accounts/lookup: recorded before answered (ADR 0097 §3)", () => {
  it("records only the actor and whether it found an Account, never any form of the address", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN, NAMES] } });
    await lookup(h, "sam@example.test");
    await lookup(h, "nobody@example.test");
    const records = h.appended();
    expect(records).toHaveLength(2);
    expect(records.map((record) => [record.action, record.metadata, record.actor])).toEqual([
      ["account.lookup", { found: true }, { id: "u_lead", kind: "account" }],
      ["account.lookup", { found: false }, { id: "u_lead", kind: "account" }],
    ]);
    for (const record of records) {
      const text = JSON.stringify(record);
      expect(text).not.toContain("example.test");
      expect(text).not.toContain("u_sam");
      expect(text).not.toContain("Sam Rivera");
      expect(record.target).toBeUndefined();
      expect(record.subjectAccountId).toBeUndefined();
    }
  });

  it("answers nothing when the record cannot be written, though the read ran", async () => {
    const h = harness({ auditFails: true, grants: { u_lead: [ASSIGN] } });
    const response = await lookup(h, "sam@example.test");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "ACCOUNT_LOOKUP_NOT_RECORDED" });
    expect(h.directory.findBySignInEmail).toHaveBeenCalled();
  });

  it("answers a sanitized failure and records nothing when the read fails", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] }, readFails: true });
    const response = await lookup(h, "sam@example.test");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "ACCOUNT_LOOKUP_FAILED" });
    expect(h.auditPool.connect).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/accounts/lookup: the order of checks (ADR 0097 §3)", () => {
  it("refuses cross-site, untrusted-origin, oversized, and unauthenticated requests before counting or recording", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] } });
    const crossSite = await h.post(
      "/api/v1/accounts/lookup",
      { email: "sam@example.test" },
      "u_lead",
      {
        "sec-fetch-site": "cross-site",
      },
    );
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toEqual({ code: "CROSS_SITE_REQUEST_REFUSED" });
    const untrusted = await h.post(
      "/api/v1/accounts/lookup",
      { email: "sam@example.test" },
      "u_lead",
      {
        origin: "https://elsewhere.example",
      },
    );
    expect(untrusted.status).toBe(403);
    const oversized = await h.post(
      "/api/v1/accounts/lookup",
      JSON.stringify({ email: "x".repeat(20_000) }),
      "u_lead",
    );
    expect(oversized.status).toBe(413);
    const anonymous = await h.post("/api/v1/accounts/lookup", { email: "sam@example.test" });
    expect(anonymous.status).toBe(403);
    expect(await anonymous.json()).toEqual({ code: "AUTHORIZATION_DENIED" });

    expect(h.lookupLimiter.size()).toEqual({ accounts: 0, times: 0 });
    expect(h.recorder.taken).toEqual([]);
    expect(h.appended()).toEqual([]);
    expect(h.directory.findBySignInEmail).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/accounts/lookup: the limits (ADR 0097 §3)", () => {
  it("admits 20 in 10 minutes across all of an Account's sessions, then answers alike for any address and reads nothing", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] } });
    for (let index = 0; index < 20; index += 1) {
      // Two sessions of one Account share its limit.
      const response = await lookup(
        h,
        "sam@example.test",
        index % 2 === 0 ? "u_lead-1" : "u_lead-2",
      );
      expect(response.status).toBe(200);
    }
    const reads = h.directory.findBySignInEmail.mock.calls.length;
    const existing = await lookup(h, "sam@example.test");
    const missing = await lookup(h, "nobody@example.test");
    for (const response of [existing, missing]) {
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe(existing.headers.get("retry-after"));
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(await existing.json()).toEqual({ code: "ACCOUNT_LOOKUP_RATE_LIMITED" });
    expect(await missing.json()).toEqual({ code: "ACCOUNT_LOOKUP_RATE_LIMITED" });
    expect(h.directory.findBySignInEmail.mock.calls.length).toBe(reads);
    // The first refusal is recorded; the second, in the same hour, is not.
    expect(
      h.recorder.taken.filter((record) => record.input.reasonCode === "rate-limited"),
    ).toHaveLength(1);
  });

  it("admits exactly the remaining allowance of concurrent requests, and records one limit refusal", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] } });
    const responses = await Promise.all(
      Array.from({ length: 25 }, () => lookup(h, "sam@example.test")),
    );
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(20);
    expect(statuses.filter((status) => status === 429)).toHaveLength(5);
    expect(
      h.recorder.taken.filter((record) => record.input.reasonCode === "rate-limited"),
    ).toHaveLength(1);
  });

  it("bounds what a refused loop can write: 21 records in 10 minutes, and at most 124 in a day", async () => {
    const h = harness({ grants: { u_plain: [] } });
    for (let index = 0; index < 200; index += 1) await lookup(h, "sam@example.test", "u_plain");
    expect(h.recorder.taken).toHaveLength(21);
    // A whole day of trying, in bursts every ten minutes.
    const h2 = harness({ grants: { u_plain: [] } });
    for (let round = 0; round < 144; round += 1) {
      for (let index = 0; index < 30; index += 1) await lookup(h2, "sam@example.test", "u_plain");
      h2.time.advance(10 * MINUTE);
    }
    const day = h2.recorder.taken.length;
    expect(day).toBeLessThanOrEqual(124);
    expect(
      h2.recorder.taken.filter((record) => record.input.reasonCode === "not-permitted"),
    ).toHaveLength(100);
    expect(day - 100).toBeLessThanOrEqual(24);
    expect(HOUR).toBe(60 * MINUTE);
  });
});

describe("the Account directory (ADR 0097 §2)", () => {
  it("admits only through its gate, the owner today, and records a refusal with no target", async () => {
    const h = harness({
      grants: {
        u_admin: [ASSIGN, GRANTS, INSPECT, NAMES, String(CORE_AUTHORIZATION_ROLES_MANAGE)],
      },
      owners: ["u_owner"],
    });
    expect((await h.post("/api/v1/accounts/directory", {}, "u_owner")).status).toBe(200);
    const refused = await h.post("/api/v1/accounts/directory", {}, "u_admin");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ code: "AUTHORIZATION_DENIED" });
    expect((await h.get("/api/v1/accounts/u_sam", "u_admin")).status).toBe(403);
    expect(h.recorder.taken.map((record) => record.input)).toEqual([
      expect.objectContaining({
        action: "account.directory.read",
        outcome: "refused",
        reasonCode: "not-permitted",
      }),
      expect.objectContaining({ action: "account.directory.read", reasonCode: "not-permitted" }),
    ]);
    for (const record of h.recorder.taken) expect(record.input).not.toHaveProperty("targetId");
  });

  it("lists a page with only the Account fields, and records the operation, never the search", async () => {
    const h = harness({ owners: ["u_owner"] });
    const response = await h.post(
      "/api/v1/accounts/directory",
      { query: " Rivera ", status: "active" },
      "u_owner",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { accounts: Record<string, unknown>[] };
    expect(Object.keys(body).sort()).toEqual(["accounts", "nextCursor"]);
    expect(Object.keys(body.accounts[0] ?? {}).sort()).toEqual([
      "createdAt",
      "displayName",
      "email",
      "emailVerified",
      "id",
      "platformOwner",
      "status",
    ]);
    expect(h.directory.list).toHaveBeenCalledWith({ limit: 50, query: "Rivera", status: "active" });
    const [record] = h.appended();
    expect(record).toMatchObject({
      action: "account.directory.read",
      metadata: { operation: "list", returned: 2, searched: true, statusFiltered: true },
    });
    expect(JSON.stringify(record)).not.toContain("Rivera");
    expect(JSON.stringify(record)).not.toContain("example.test");
    expect(record?.subjectAccountId).toBeUndefined();
  });

  it("refuses a malformed body, counting it, recording nothing", async () => {
    const h = harness({ owners: ["u_owner"] });
    for (const body of [
      { extra: 1 },
      { query: "a" },
      { query: "x".repeat(101) },
      { status: "gone" },
      { limit: 0 },
      { limit: 101 },
      { cursor: 5 },
      { cursor: "bad" },
      "not json",
    ]) {
      const response = await h.post("/api/v1/accounts/directory", body, "u_owner");
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(h.appended()).toEqual([]);
    expect(h.directoryLimiter.size().times).toBe(9);
  });

  it.each([
    { status: null },
    { limit: null },
    { limit: null, status: null },
    { cursor: null },
    { query: null },
  ])("rejects an explicit null where a field may only be omitted, %j: counted, nothing read, nothing recorded", async (body) => {
    const h = harness({ owners: ["u_owner"] });
    const response = await h.post("/api/v1/accounts/directory", body, "u_owner");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "INVALID_REQUEST" });
    expect(h.directory.list).not.toHaveBeenCalled();
    expect(h.appended()).toEqual([]);
    // One admitted request: the malformed body consumed its allowance.
    expect(h.directoryLimiter.size().times).toBe(1);
  });

  it("applies the defaults only when a field is absent", async () => {
    const h = harness({ owners: ["u_owner"] });
    expect((await h.post("/api/v1/accounts/directory", {}, "u_owner")).status).toBe(200);
    expect(h.directory.list).toHaveBeenLastCalledWith({ limit: 50, status: "all" });
    expect(
      (await h.post("/api/v1/accounts/directory", { limit: 7, status: "active" }, "u_owner"))
        .status,
    ).toBe(200);
    expect(h.directory.list).toHaveBeenLastCalledWith({ limit: 7, status: "active" });
  });

  it("reads one Account, naming it in the record; a missing one is recorded unnamed before its 404", async () => {
    const h = harness({ owners: ["u_owner"] });
    const found = await h.get("/api/v1/accounts/u_sam", "u_owner");
    expect(found.status).toBe(200);
    expect(((await found.json()) as { account: { id: string } }).account.id).toBe("u_sam");
    const missing = await h.get("/api/v1/accounts/u_nobody", "u_owner");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ code: "ACCOUNT_NOT_FOUND" });
    const [first, second] = h.appended();
    expect(first).toMatchObject({
      metadata: { found: true, operation: "detail" },
      subjectAccountId: "u_sam",
    });
    expect(second).toMatchObject({ metadata: { found: false, operation: "detail" } });
    expect(second?.subjectAccountId).toBeUndefined();
    expect(JSON.stringify(second)).not.toContain("u_nobody");
  });

  it("reads exactly the Account named: plain as itself, any other only encoded (ADR 0100 §8, step 273c)", async () => {
    // The regression (#273): `%C2%A0u_sam`, U+00A0 followed by u_sam, read u_sam's details. 273b
    // read exactly that Account; 273c moves it to the encoded namespace. Here it doesn't exist: 404.
    const h = harness({ owners: ["u_owner"] });
    for (const [path, exact] of [
      ["/api/v1/encoded-accounts/wqB1X3NhbQ", `${String.fromCodePoint(0xa0)}u_sam`],
      ["/api/v1/encoded-accounts/dV9zYW3CoA", `u_sam${String.fromCodePoint(0xa0)}`],
      ["/api/v1/encoded-accounts/77u_dV9zYW0", `${String.fromCodePoint(0xfeff)}u_sam`],
      ["/api/v1/encoded-accounts/Lg", "."],
    ] as const) {
      const response = await h.get(path, "u_owner");
      expect(response.status, path).toBe(404);
      expect(h.directory.get).toHaveBeenLastCalledWith(exact);
    }
    expect(h.directory.get).toHaveBeenCalledTimes(4);
    // An older, non-plain reference is refused unread, with a fixed code, and never names u_sam.
    for (const older of [
      "%C2%A0u_sam",
      "u_sam%C2%A0",
      "%EF%BB%BFu_sam",
      "u_sam%FF",
      "u%2Esam",
      "u.sam",
    ]) {
      const response = await h.get(`/api/v1/accounts/${older}`, "u_owner");
      expect(response.status, older).toBe(400);
      expect(await response.json(), older).toEqual({ code: "ACCOUNT_REFERENCE_NOT_PLAIN" });
    }
    // A plain identifier has only its plain URL; an invalid encoding names nothing.
    for (const encoded of ["dV9zYW0", "Lh", "Lg==", "AA"]) {
      const response = await h.get(`/api/v1/encoded-accounts/${encoded}`, "u_owner");
      expect(response.status, encoded).toBe(400);
      expect(await response.json(), encoded).toEqual({ code: "INVALID_REQUEST" });
    }
    expect(h.directory.get).toHaveBeenCalledTimes(4);
    expect(h.directory.get).not.toHaveBeenCalledWith("u_sam");
    const exact = await h.get("/api/v1/accounts/u_sam", "u_owner");
    expect(exact.status).toBe(200);
    expect(h.directory.get).toHaveBeenLastCalledWith("u_sam");
  });

  it("reads an encoded Account through the same admission and record, naming the identifier itself (ADR 0100 §8)", async () => {
    const h = harness({ owners: ["u_owner"] });
    h.directory.get.mockImplementation(async (id: string) =>
      id === "."
        ? { ...(ACCOUNTS.u_sam as AccountDirectoryEntry), id: ".", onlyActivePlatformOwner: false }
        : undefined,
    );
    const found = await h.get("/api/v1/encoded-accounts/Lg", "u_owner");
    expect(found.status).toBe(200);
    expect(((await found.json()) as { account: { id: string } }).account.id).toBe(".");
    const [record] = h.appended();
    expect(record).toMatchObject({
      metadata: { found: true, operation: "detail" },
      subjectAccountId: ".",
    });
    // The encoded form is never recorded: it is a representation, not an identifier.
    expect(JSON.stringify(record)).not.toContain("Lg");
    // Refused for one who isn't admitted, like the plain route.
    expect((await h.get("/api/v1/encoded-accounts/Lg", "u_other")).status).toBe(403);
  });

  it("answers an existing Account outside the writer's shared rule exactly, and records it exactly (#267, ADR 0099)", async () => {
    // Before #267 the writer refused a non-ASCII Account in its record, so this read answered 503
    // ACCOUNT_DIRECTORY_NOT_RECORDED. It now follows the Account's own contract.
    const nbspSam = `${String.fromCodePoint(0xa0)}u_sam`;
    const h = harness({ owners: ["u_owner"] });
    h.directory.get.mockImplementation(async (id: string) =>
      id === nbspSam
        ? {
            ...(ACCOUNTS.u_sam as AccountDirectoryEntry),
            id: nbspSam,
            onlyActivePlatformOwner: false,
          }
        : undefined,
    );
    const response = await h.get("/api/v1/encoded-accounts/wqB1X3NhbQ", "u_owner");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { account: { id: string } }).account.id).toBe(nbspSam);
    expect(h.directory.get).toHaveBeenCalledWith(nbspSam);
    expect(h.directory.get).not.toHaveBeenCalledWith("u_sam");
    // One record, naming exactly that Account, never u_sam, and never the encoded form.
    const records = h.appended();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      action: "account.directory.read",
      actor: { id: "u_owner", kind: "account" },
      metadata: { found: true, operation: "detail" },
      subjectAccountId: nbspSam,
      target: { id: nbspSam, kind: "account" },
    });
    expect(JSON.stringify(records[0])).not.toContain("wqB1X3NhbQ");
  });

  it("answers neither data nor a 404 when the record cannot be written", async () => {
    const h = harness({ auditFails: true, owners: ["u_owner"] });
    for (const response of [
      await h.get("/api/v1/accounts/u_sam", "u_owner"),
      await h.get("/api/v1/accounts/u_nobody", "u_owner"),
      await h.post("/api/v1/accounts/directory", {}, "u_owner"),
    ]) {
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ code: "ACCOUNT_DIRECTORY_NOT_RECORDED" });
    }
  });

  it("shares one limit between the list and the detail reads, 120 in 10 minutes", async () => {
    const h = harness({ owners: ["u_owner"] });
    for (let index = 0; index < 60; index += 1) {
      expect((await h.post("/api/v1/accounts/directory", {}, "u_owner")).status).toBe(200);
      expect((await h.get("/api/v1/accounts/u_sam", "u_owner")).status).toBe(200);
    }
    const limited = await h.get("/api/v1/accounts/u_sam", "u_owner");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED" });
    expect(limited.headers.get("retry-after")).not.toBeNull();
  });

  it("shares that limit with the encoded detail read: one route, one budget (ADR 0100 §8)", async () => {
    const h = harness({ owners: ["u_owner"] });
    for (let index = 0; index < 40; index += 1) {
      expect((await h.post("/api/v1/accounts/directory", {}, "u_owner")).status).toBe(200);
      expect((await h.get("/api/v1/accounts/u_sam", "u_owner")).status).toBe(200);
      expect((await h.get("/api/v1/encoded-accounts/Lg", "u_owner")).status).toBe(404);
    }
    for (const path of ["/api/v1/encoded-accounts/Lg", "/api/v1/accounts/u_sam"]) {
      const limited = await h.get(path, "u_owner");
      expect(limited.status, path).toBe(429);
      expect(await limited.json()).toEqual({ code: "ACCOUNT_DIRECTORY_RATE_LIMITED" });
    }
  });

  it("refuses a cross-site detail read before anything else, in either form", async () => {
    const h = harness({ owners: ["u_owner"] });
    for (const path of ["/api/v1/accounts/u_sam", "/api/v1/encoded-accounts/Lg"]) {
      const response = await h.get(path, "u_owner", { "sec-fetch-site": "cross-site" });
      expect(response.status, path).toBe(403);
    }
    expect(h.directoryLimiter.size().times).toBe(0);
    expect(h.directory.get).not.toHaveBeenCalled();
  });

  it("follows its gate when swapped for a permission (a test-only stand-in), with the same service and answers", async () => {
    const h = harness({
      directoryAuthority: STAND_IN,
      grants: { u_holder: [STAND_IN] },
      owners: ["u_owner"],
    });
    const holder = await h.post("/api/v1/accounts/directory", {}, "u_holder");
    const owner = await h.post("/api/v1/accounts/directory", {}, "u_owner");
    const other = await h.post("/api/v1/accounts/directory", {}, "u_other");
    expect(holder.status).toBe(200);
    expect(owner.status).toBe(200);
    expect(other.status).toBe(403);
    expect(await holder.json()).toEqual(await owner.json());
  });
});

describe("POST /api/v1/accounts/display-names (ADR 0097 §4)", () => {
  it("names Accounts for a holder of the permission, unknown ones null, never an email", async () => {
    const h = harness({ grants: { u_lead: [NAMES] } });
    const response = await h.post(
      "/api/v1/accounts/display-names",
      { ids: ["u_sam", "u_jo", "u_nobody"] },
      "u_lead",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      names: { u_jo: "Jo Chen", u_nobody: null, u_sam: "Sam Rivera" },
    });
    expect(h.appended()).toEqual([]);
  });

  it("is not conferred by management reach or inspection, and its refusal names its permission, unrecorded", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN, GRANTS, INSPECT] } });
    const response = await h.post("/api/v1/accounts/display-names", { ids: ["u_sam"] }, "u_lead");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: "AUTHORIZATION_DENIED", permission: NAMES });
    expect(h.recorder.taken).toEqual([]);
  });

  it("refuses an identifier that can't be matched exactly, before any query, never answering it null (ADR 0100, step 273a)", async () => {
    const h = harness({ grants: { u_lead: [NAMES] } });
    for (const id of [`u_${String.fromCharCode(0xd800)}x`, `u_${String.fromCharCode(0)}x`]) {
      const response = await h.post(
        "/api/v1/accounts/display-names",
        { ids: ["u_sam", id] },
        "u_lead",
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ code: "INVALID_REQUEST" });
    }
    expect(h.names.query).not.toHaveBeenCalled();
  });

  it("takes at most 100 identifiers, and nothing but them", async () => {
    const h = harness({ grants: { u_lead: [NAMES] } });
    for (const body of [
      { ids: Array.from({ length: 101 }, (_, index) => `u_${index}`) },
      { ids: "u_sam" },
      { ids: [1] },
      { extra: 1, ids: [] },
    ]) {
      const response = await h.post("/api/v1/accounts/display-names", body, "u_lead");
      expect(response.status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
  });
});

describe("nothing logged, nothing in a record's context (ADR 0097 §5)", () => {
  it("writes no log line and no address or search text, whatever the outcome", async () => {
    const logged = (["debug", "error", "info", "log", "warn"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    try {
      const address = "sam@example.test";
      const search = "Rivera";
      const outcomes = [
        harness({ grants: { u_lead: [ASSIGN] }, owners: ["u_owner"] }),
        harness({ auditFails: true, grants: { u_lead: [ASSIGN] }, owners: ["u_owner"] }),
        harness({ grants: { u_lead: [ASSIGN] }, owners: ["u_owner"], readFails: true }),
      ];
      for (const h of outcomes) {
        await lookup(h, address);
        await lookup(h, "nobody@example.test");
        await lookup(h, address, "u_none");
        await h.post("/api/v1/accounts/lookup", { email: address, extra: 1 }, "u_lead");
        await h.post("/api/v1/accounts/directory", { query: search }, "u_owner");
        await h.post("/api/v1/accounts/directory", { query: search }, "u_lead");
        await h.get("/api/v1/accounts/u_sam", "u_owner");
        for (let index = 0; index < 25; index += 1) await lookup(h, address);
        const written = JSON.stringify([h.appended(), h.recorder.taken]);
        expect(written).not.toContain(address);
        expect(written).not.toContain("nobody@");
        expect(written.toLowerCase()).not.toContain(search.toLowerCase());
      }
      for (const spy of logged) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const level of ["debug", "error", "info", "log", "warn"] as const) {
        vi.mocked(console[level]).mockRestore();
      }
    }
  });
});

describe("Account bodies, read from their own bytes through the Node server (ADR 0100, step 273a)", () => {
  // `c.req.json()` put U+FFFD in place of an invalid byte, so an identifier, an address, or a cursor
  // sent with one silently named something else. Each body is sent as exact bytes.
  const raw = (
    h: ReturnType<typeof harness>,
    path: string,
    session: string,
    ...body: (string | readonly number[])[]
  ) =>
    sendRawBody(h.app.fetch, {
      body: bodyBytes(...body),
      headers: { cookie: `session=${session}`, origin },
      path,
    });

  it("refuses display names asked for with an invalid byte, before any query; keeps encoded Unicode exactly", async () => {
    const h = harness({ grants: { u_lead: [NAMES] } });
    for (const invalid of [[0xff], [0xc0, 0xaf], [0xed, 0xa0, 0x80]]) {
      const response = await raw(
        h,
        "/api/v1/accounts/display-names",
        "u_lead",
        '{"ids":["u_',
        invalid,
        '"]}',
      );
      expect(response.status, JSON.stringify(invalid)).toBe(400);
      expect(JSON.parse(response.text)).toEqual({ code: "INVALID_REQUEST" });
    }
    expect(h.names.query).not.toHaveBeenCalled();

    const kept = await raw(
      h,
      "/api/v1/accounts/display-names",
      "u_lead",
      '{"ids":["u_caf\u00e9","u_',
      [0xef, 0xbf, 0xbd],
      '"]}',
    );
    expect(kept.status).toBe(200);
    expect(h.names.query).toHaveBeenCalledWith(expect.any(String), [
      ["u_café", `u_${String.fromCharCode(0xfffd)}`],
    ]);
  });

  it("refuses a directory cursor, or search text, with an invalid byte, before any read", async () => {
    const h = harness({ owners: ["u_owner"] });
    for (const field of ["cursor", "query"]) {
      const response = await raw(
        h,
        "/api/v1/accounts/directory",
        "u_owner",
        `{"${field}":"a`,
        [0xff],
        '"}',
      );
      expect(response.status, field).toBe(400);
      expect(JSON.parse(response.text)).toEqual({ code: "INVALID_REQUEST" });
    }
    expect(h.directory.list).not.toHaveBeenCalled();
    const kept = await raw(h, "/api/v1/accounts/directory", "u_owner", '{"query":"café"}');
    expect(kept.status).toBe(200);
    expect(h.directory.list).toHaveBeenCalledWith(expect.objectContaining({ query: "café" }));
  });

  it("refuses a lookup address with an invalid byte, before any read", async () => {
    const h = harness({ grants: { u_lead: [ASSIGN] } });
    const response = await raw(
      h,
      "/api/v1/accounts/lookup",
      "u_lead",
      '{"email":"sam',
      [0xff],
      '@example.test"}',
    );
    expect(response.status).toBe(400);
    expect(JSON.parse(response.text)).toEqual({ code: "INVALID_REQUEST" });
    expect(h.directory.findBySignInEmail).not.toHaveBeenCalled();
  });
});
