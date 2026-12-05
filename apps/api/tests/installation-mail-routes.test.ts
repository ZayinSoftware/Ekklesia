import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  createDevicePrincipal,
  type EkklesiaPrincipal,
} from "@ekklesia/contracts";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  type DashboardMailProvider,
  type DashboardMailState,
  type DashboardMailStore,
  DashboardMailStoreError,
  MAIL_TEST_MESSAGE,
  MailError,
  type MailChangeRequest,
  type MailProvider,
  type MailProviderConfig,
  MailTransportError,
  type MailTransitionPool,
  newMailRevision,
  validateMailSettings,
} from "@ekklesia/core/mail";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  createInstallationMailRoutes,
  createMailTestLimiter,
  INSTALLATION_MAIL_DISCARD_PATH,
  INSTALLATION_MAIL_PATH,
  INSTALLATION_MAIL_TEST_PATH,
  type InstallationMailOptions,
  MAIL_TEST_LIMIT,
} from "../src/installation-mail-routes.js";
import { createInMemoryAccountStore } from "./support/in-memory-account-store.js";

/**
 * Settings → Email's routes (ADR 0107; ADR 0102 §10), over HTTP with fakes for the store, the
 * provider, and the audit pool: who may use them, what each accepts, what each answers, and what the
 * test message records. The real store, the real records, and two real relays run in
 * `installation-mail.integration.ts`.
 */

const origin = "https://dashboard.example.test";
const OWNER = "u_owner";
const MEMBER = "u_member";
const CANARY = "canary-Passw0rd-7c1e";

const principals: Readonly<Record<string, EkklesiaPrincipal | "fail">> = {
  anonymous: ANONYMOUS_PRINCIPAL,
  broken: "fail",
  device: createDevicePrincipal("6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"),
  member: createAuthenticatedPrincipal(MEMBER),
  owner: createAuthenticatedPrincipal(OWNER),
  owner_unknown: createAuthenticatedPrincipal("u_unknown_owner"),
};

function fakeRuntime(): EkklesiaIdentityRuntime {
  return {
    handleAuthRequest: async () => new Response(null, { status: 404 }),
    resolvePrincipal: async (headers) => {
      const who = /session=([a-z_]+)/u.exec(headers.get("cookie") ?? "")?.[1] ?? "anonymous";
      const principal = principals[who] ?? ANONYMOUS_PRINCIPAL;
      if (principal === "fail") throw new Error("session store unavailable: postgres://secret@db");
      return principal;
    },
  };
}

const platformOwners = {
  isActivePlatformOwner: async (userId: string) => {
    if (userId === "u_unknown_owner") throw new Error("database unavailable");
    return userId === OWNER;
  },
};

/** Captures every record the test message appends, from the envelope the writer sends. */
function fakePool(options: { failAppend?: "attempt" | "result"; fsync?: "on" | "off" } = {}) {
  const records: Record<string, unknown>[] = [];
  const statements: string[] = [];
  const pool: MailTransitionPool = {
    async connect() {
      return {
        async query(text: string, values?: unknown[]) {
          statements.push(text.trim().split(/\s+/u)[0] ?? "");
          if (text.includes("current_setting('fsync')")) {
            return { rows: [{ fsync: options.fsync ?? "on" }] };
          }
          if (text.includes("ekklesia_core_security_audit_append")) {
            const envelope = JSON.parse(String(values?.[0])) as Record<string, unknown>;
            const action = envelope.action;
            if (
              (options.failAppend === "attempt" && action === "settings.mail.test") ||
              (options.failAppend === "result" && action === "settings.mail.test.result")
            ) {
              throw new Error("relation does not exist: SELECT secret");
            }
            records.push(envelope);
            return { rows: [{ id: "00000000-0000-4000-8000-000000000001" }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  return { pool, records, statements };
}

/** A provider for either source. A Dashboard send records the revision it was pinned to. */
function fakeProvider(send: MailProvider["send"] = async () => ({ messageId: "<m@relay>" })) {
  const sent: Parameters<MailProvider["send"]>[0][] = [];
  const revisions: (string | undefined)[] = [];
  const provider: DashboardMailProvider = {
    close: async () => undefined,
    send: async (message) => {
      sent.push(message);
      revisions.push(undefined);
      return send(message);
    },
    sendAtRevision: async (message, revision) => {
      sent.push(message);
      revisions.push(revision);
      return send(message);
    },
    verify: async () => undefined,
  };
  return { provider, revisions, sent };
}

/** An in-memory store with the real store's contract for revisions and passwords. */
function fakeStore(initial: Partial<DashboardMailState> = {}) {
  let state: DashboardMailState = { revision: null, status: "not-configured", ...initial };
  let password: string | undefined;
  let failure: Error | undefined;
  const changes: MailChangeRequest[] = [];
  const discards: { changeId: string | null; accountId: string }[] = [];
  const store: DashboardMailStore = {
    async authorize() {
      return state.status === "ready" && state.revision !== null
        ? {
            config: { fromAddress: "office@example.test", host: "relay.example.test" } as never,
            revision: state.revision,
            usable: true,
          }
        : { reason: state.status === "ready" ? "not-configured" : state.status, usable: false };
    },
    async change(request) {
      changes.push(request);
      if (failure) throw failure;
      if (request.expectedRevision !== state.revision) {
        throw new DashboardMailStoreError("MAIL_REVISION_STALE");
      }
      if (request.settings === null) {
        if (state.revision === null) throw new DashboardMailStoreError("MAIL_NOTHING_TO_CLEAR");
        state = { revision: null, status: "not-configured" };
        password = undefined;
        return { revision: null, status: "applied" };
      }
      const next =
        "keep" in request.password
          ? password
          : "set" in request.password
            ? request.password.set
            : undefined;
      const settings = validateMailSettings({ ...request.settings, password: next });
      password = settings.password;
      const revision = newMailRevision();
      const { password: _hidden, ...shown } = settings;
      state = {
        revision,
        settings: { ...shown, passwordSet: password !== undefined },
        status: "ready",
      };
      return { revision, status: "applied" };
    },
    async describe() {
      return state;
    },
    async discard(input) {
      discards.push({ accountId: input.actor.accountId, changeId: input.changeId });
      const { pending: _pending, ...rest } = state;
      state = rest;
    },
    async reconcile() {
      return state;
    },
    async start() {
      return state;
    },
    stop() {},
  };
  return {
    changes,
    discards,
    failWith: (error: Error | undefined) => {
      failure = error;
    },
    get password() {
      return password;
    },
    set: (next: Partial<DashboardMailState>) => {
      state = { ...state, ...next };
    },
    store,
  };
}

const HOST_CONFIG: MailProviderConfig = Object.freeze({
  fromAddress: "office@example.test",
  fromName: "Office",
  host: "smtp.example.test",
  password: CANARY,
  port: 587,
  security: "starttls",
  username: "office",
});

type HarnessMail = Partial<Omit<InstallationMailOptions, "provider" | "source">> & {
  readonly source: InstallationMailOptions["source"];
  readonly provider?: DashboardMailProvider;
};

function harness(
  mail: HarnessMail,
  people = [{ email: "owner@example.test", name: "Owner", userId: OWNER }] as {
    email: string;
    name: string;
    userId: string;
    emailVerified?: boolean;
  }[],
) {
  const pool = mail.pool === undefined ? fakePool() : undefined;
  const account = createInMemoryAccountStore(people);
  const app = new Hono();
  app.route(
    "/",
    createInstallationMailRoutes({
      account,
      mail: {
        ...(pool === undefined ? {} : { pool: pool.pool }),
        ...mail,
      } as InstallationMailOptions,
      platformOwners,
      runtime: fakeRuntime(),
      trustedOrigins: new Set([origin]),
    }),
  );
  const call = async (
    method: string,
    path: string,
    who: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const response = await app.request(path, {
      headers: {
        cookie: `session=${who}`,
        ...(method === "GET" ? {} : { origin }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      method,
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      body: text === "" ? undefined : (JSON.parse(text) as Record<string, unknown>),
      headers: response.headers,
      status: response.status,
      text,
    };
  };
  return { account, call, records: pool?.records ?? [], statements: pool?.statements ?? [] };
}

const SETTINGS = Object.freeze({
  fromAddress: "office@example.test",
  fromName: "St Example",
  host: "relay.example.test",
  port: 587,
  security: "starttls",
  username: "office",
});

describe("Settings → Email: only the platform owner (R13)", () => {
  const routes: [string, string, unknown?][] = [
    ["GET", INSTALLATION_MAIL_PATH],
    ["PUT", INSTALLATION_MAIL_PATH, { ...SETTINGS, password: CANARY, revision: null }],
    ["DELETE", INSTALLATION_MAIL_PATH, { revision: newMailRevision() }],
    ["POST", INSTALLATION_MAIL_TEST_PATH],
    ["POST", INSTALLATION_MAIL_DISCARD_PATH, { changeId: null }],
  ];

  it.each(routes)("%s %s refuses anyone else, and touches nothing", async (method, path, body) => {
    const store = fakeStore();
    const { provider, sent } = fakeProvider();
    const { call, records } = harness({ provider, source: "dashboard", store: store.store });
    for (const who of ["anonymous", "device", "member"]) {
      const response = await call(method, path, who, body);
      expect(response.status, who).toBe(403);
      expect(response.body).toEqual({ code: "AUTHORIZATION_DENIED" });
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await call(method, path, "broken", body)).body).toEqual({
      code: "PRINCIPAL_RESOLUTION_FAILED",
    });
    const unknown = await call(method, path, "owner_unknown", body);
    expect(unknown.status).toBe(503);
    expect(unknown.body).toEqual({ code: "AUTHORIZATION_EVALUATION_FAILED" });
    expect(store.changes).toEqual([]);
    expect(store.discards).toEqual([]);
    expect(sent).toEqual([]);
    expect(records).toEqual([]);
  });

  it.each(routes)("%s %s refuses a cross-site request first", async (method, path, body) => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    const response = await call(method, path, "owner", body, { "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ code: "CROSS_SITE_REQUEST_REFUSED" });
  });

  it.each(
    routes.filter(([method]) => method !== "GET"),
  )("%s %s needs a trusted Origin", async (method, path, body) => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    const response = await call(method, path, "owner", body, {
      origin: "https://elsewhere.example.test",
    });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ code: "UNTRUSTED_ORIGIN" });
    expect(store.changes).toEqual([]);
  });
});

describe("reading the settings", () => {
  it("shows Dashboard mail with whether a password is set, never the password (R8)", async () => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    expect((await call("GET", INSTALLATION_MAIL_PATH, "owner")).body).toEqual({
      editable: true,
      revision: null,
      settings: null,
      source: "dashboard",
      status: "not-configured",
    });
    await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: CANARY,
      revision: null,
    });
    const read = await call("GET", INSTALLATION_MAIL_PATH, "owner");
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      editable: true,
      settings: { ...SETTINGS, passwordSet: true },
      source: "dashboard",
      status: "ready",
    });
    expect(read.text).not.toContain(CANARY);
    expect(read.headers.get("cache-control")).toBe("no-store");
  });

  it("shows the server's settings read-only when they win (D4, R4)", async () => {
    const store = fakeStore();
    const { call } = harness({ host: HOST_CONFIG, source: "host", store: store.store });
    const read = await call("GET", INSTALLATION_MAIL_PATH, "owner");
    expect(read.body).toEqual({
      editable: false,
      revision: null,
      settings: {
        fromAddress: "office@example.test",
        fromName: "Office",
        host: "smtp.example.test",
        passwordSet: true,
        port: 587,
        security: "starttls",
        username: "office",
      },
      source: "host",
      status: "ready",
    });
    expect(read.text).not.toContain(CANARY);
  });

  it("says mail is unavailable when there is no source at all", async () => {
    const { call } = harness({ source: "none" });
    expect((await call("GET", INSTALLATION_MAIL_PATH, "owner")).body).toEqual({
      editable: false,
      revision: null,
      settings: null,
      source: "none",
      status: "unavailable",
    });
  });

  it("shows a pending change and a fault code, and nothing else about them", async () => {
    const store = fakeStore({
      fault: "MAIL_DIRECTORY_MODE_UNSAFE" as never,
      pending: { changeId: null, state: "unreadable" },
      status: "fault",
    });
    const { call } = harness({ source: "dashboard", store: store.store });
    expect((await call("GET", INSTALLATION_MAIL_PATH, "owner")).body).toEqual({
      editable: true,
      fault: "MAIL_DIRECTORY_MODE_UNSAFE",
      pending: { changeId: null, state: "unreadable" },
      revision: null,
      settings: null,
      source: "dashboard",
      status: "fault",
    });
  });
});

describe("saving the settings", () => {
  it("keeps the password when it is omitted, clears it with null, and sets it with a string", async () => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    const first = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: CANARY,
      revision: null,
    });
    expect(first.status).toBe(200);
    expect(first.text).not.toContain(CANARY);
    expect(store.changes[0]?.password).toEqual({ set: CANARY });
    expect(store.changes[0]?.actor.accountId).toBe(OWNER);

    const kept = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      port: 465,
      revision: first.body?.revision,
      security: "implicit-tls",
    });
    expect(kept.status).toBe(200);
    expect(store.changes[1]?.password).toEqual({ keep: true });
    expect(store.password).toBe(CANARY);

    const { username: _username, ...unauthenticated } = SETTINGS;
    const cleared = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...unauthenticated,
      password: null,
      revision: kept.body?.revision,
    });
    expect(cleared.status).toBe(200);
    expect(store.changes[2]?.password).toEqual({ clear: true });
    expect(store.password).toBeUndefined();
    expect(cleared.body).toMatchObject({ settings: { passwordSet: false } });
  });

  it("refuses a stale revision with 409, and the store decides it", async () => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: "x",
      revision: null,
    });
    const stale = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      revision: null,
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ code: "MAIL_REVISION_STALE" });
  });

  it.each([
    ["an unknown key", { ...SETTINGS, password: "x", revision: null, tls: false }],
    ["no revision", { ...SETTINGS, password: "x" }],
    ["a revision that isn't one", { ...SETTINGS, password: "x", revision: "../mail.json" }],
    ["a port as text", { ...SETTINGS, password: "x", port: "587", revision: null }],
    ["a fractional port", { ...SETTINGS, password: "x", port: 587.5, revision: null }],
    ["no host", { ...SETTINGS, host: undefined, password: "x", revision: null }],
    ["a username that isn't text", { ...SETTINGS, password: "x", revision: null, username: 7 }],
    ["an empty password", { ...SETTINGS, password: "", revision: null }],
    ["a list", [SETTINGS]],
  ])("refuses %s with 400 INVALID_REQUEST, before the store", async (_label, body) => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    const response = await call("PUT", INSTALLATION_MAIL_PATH, "owner", body);
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ code: "INVALID_REQUEST" });
    expect(store.changes).toEqual([]);
  });

  it("refuses unencrypted mail and other invalid values with the validator's own code (R7)", async () => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    const plaintext = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: CANARY,
      revision: null,
      security: "plaintext",
    });
    expect(plaintext.status).toBe(400);
    expect(plaintext.body).toEqual({ code: "MAIL_SECURITY_INSECURE_IN_PRODUCTION" });
    const sender = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      fromAddress: "not an address",
      password: CANARY,
      revision: null,
    });
    expect(sender.body).toEqual({ code: "MAIL_FROM_ADDRESS_INVALID" });
    expect(`${plaintext.text}${sender.text}`).not.toContain(CANARY);
  });

  it("is a 409 when the server's settings win, and the store is never asked (D4)", async () => {
    const store = fakeStore();
    const { call } = harness({ host: HOST_CONFIG, source: "host", store: store.store });
    const put = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: "x",
      revision: null,
    });
    expect(put.status).toBe(409);
    expect(put.body).toEqual({ code: "MAIL_MANAGED_ON_SERVER" });
    const removed = await call("DELETE", INSTALLATION_MAIL_PATH, "owner", {
      revision: newMailRevision(),
    });
    expect(removed.body).toEqual({ code: "MAIL_MANAGED_ON_SERVER" });
    expect(store.changes).toEqual([]);
  });

  it("is a 409 when the deployment has no mail directory", async () => {
    const { call } = harness({ source: "none" });
    const put = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: "x",
      revision: null,
    });
    expect(put.status).toBe(409);
    expect(put.body).toEqual({ code: "MAIL_DASHBOARD_UNAVAILABLE" });
  });

  it.each([
    ["MAIL_CHANGE_PENDING", 409],
    ["MAIL_DIRECTORY_NOT_READY", 409],
    ["MAIL_CHANGE_UNRESOLVED", 503],
    ["MAIL_AUDIT_UNAVAILABLE", 503],
    ["MAIL_AUDIT_NOT_DURABLE", 503],
    ["MAIL_WRITE_FAILED", 503],
  ] as const)("answers the store's %s with %d and its code alone", async (code, status) => {
    const store = fakeStore();
    store.failWith(new DashboardMailStoreError(code));
    const { call } = harness({ source: "dashboard", store: store.store });
    const response = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: CANARY,
      revision: null,
    });
    expect(response.status).toBe(status);
    expect(response.body).toEqual({ code });
  });

  it("answers anything unexpected with a bare 500", async () => {
    const store = fakeStore();
    store.failWith(new Error(`connect ECONNREFUSED postgres://app:${CANARY}@db/ekklesia`));
    const { call } = harness({ source: "dashboard", store: store.store });
    const response = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: CANARY,
      revision: null,
    });
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ code: "INTERNAL_ERROR" });
  });
});

describe("removing the settings", () => {
  it("clears them through the store against the revision read", async () => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    const saved = await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: CANARY,
      revision: null,
    });
    const stale = await call("DELETE", INSTALLATION_MAIL_PATH, "owner", {
      revision: newMailRevision(),
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ code: "MAIL_REVISION_STALE" });
    const removed = await call("DELETE", INSTALLATION_MAIL_PATH, "owner", {
      revision: saved.body?.revision,
    });
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ revision: null, settings: null });
    expect(store.changes.at(-1)).toMatchObject({ settings: null });
  });

  it.each([
    ["no body", undefined],
    ["no revision", {}],
    ["a null revision", { revision: null }],
    ["another key", { revision: newMailRevision(), force: true }],
  ])("refuses %s with 400", async (_label, body) => {
    const store = fakeStore();
    const { call } = harness({ source: "dashboard", store: store.store });
    const response = await call("DELETE", INSTALLATION_MAIL_PATH, "owner", body);
    expect(response.status).toBe(400);
    expect(store.changes).toEqual([]);
  });
});

describe("discarding an unresolved change", () => {
  it("discards only an unresolved or unreadable change, naming it", async () => {
    const changeId = newMailRevision();
    const store = fakeStore({ pending: { changeId, state: "waiting" }, status: "pending" });
    const { call } = harness({ source: "dashboard", store: store.store });
    const waiting = await call("POST", INSTALLATION_MAIL_DISCARD_PATH, "owner", { changeId });
    expect(waiting.status).toBe(409);
    expect(waiting.body).toEqual({ code: "MAIL_CHANGE_NOT_UNRESOLVED" });
    expect(store.discards).toEqual([]);

    store.set({ pending: { changeId, state: "unresolved" } });
    const discarded = await call("POST", INSTALLATION_MAIL_DISCARD_PATH, "owner", { changeId });
    expect(discarded.status).toBe(200);
    expect(store.discards).toEqual([{ accountId: OWNER, changeId }]);
  });

  it.each([
    ["no body", undefined],
    ["no change id", {}],
    ["a change id that isn't one", { changeId: "x" }],
    ["another key", { changeId: null, all: true }],
  ])("refuses %s with 400", async (_label, body) => {
    const store = fakeStore({
      pending: { changeId: null, state: "unreadable" },
      status: "pending",
    });
    const { call } = harness({ source: "dashboard", store: store.store });
    expect((await call("POST", INSTALLATION_MAIL_DISCARD_PATH, "owner", body)).status).toBe(400);
    expect(store.discards).toEqual([]);
  });
});

describe("the test message (R11, D6)", () => {
  async function ready() {
    const store = fakeStore();
    const sending = fakeProvider();
    const pool = fakePool();
    let clock = 1_000_000;
    const routes = harness({
      now: () => clock,
      pool: pool.pool,
      provider: sending.provider,
      source: "dashboard",
      store: store.store,
    });
    await routes.call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: CANARY,
      revision: null,
    });
    return {
      ...routes,
      advance: (ms: number) => {
        clock += ms;
      },
      records: pool.records,
      revisions: sending.revisions,
      sent: sending.sent,
      store,
    };
  }

  it("sends one fixed message to the owner's own verified address, recorded before and after", async () => {
    const { call, records, revisions, sent, store } = await ready();
    const revision = (await store.store.describe()).revision;
    const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ attempt: expect.any(String), result: "accepted" });
    expect(sent).toHaveLength(1);
    // Sent pinned to the revision the attempt names, never whatever the gate allows by then.
    expect(revisions).toEqual([revision]);
    expect(sent[0]).toMatchObject({
      subject: MAIL_TEST_MESSAGE.subject,
      text: MAIL_TEST_MESSAGE.text,
      to: ["owner@example.test"],
    });
    expect(sent[0]?.subject).toMatchInlineSnapshot(`"Test message"`);
    expect(sent[0]?.text).toMatchInlineSnapshot(`
      "This is a test message, sent from Settings → Email to check that email can be sent.

      It arrived, so email is working. There is nothing you need to do.
      "
    `);
    const attempt = response.body?.attempt;
    expect(records.map((record) => [record.action, record.metadata])).toEqual([
      ["settings.mail.test", { attemptId: attempt, revision, source: "dashboard" }],
      ["settings.mail.test.result", { attemptId: attempt, code: "none", result: "accepted" }],
    ]);
    expect(records.map((record) => record.idempotencyKey)).toEqual([
      `settings.mail.test:${attempt}`,
      `settings.mail.test.result:${attempt}`,
    ]);
    // Never the recipient, the relay, or the password.
    for (const text of [JSON.stringify(records), response.text]) {
      expect(text).not.toContain("owner@example.test");
      expect(text).not.toContain("relay.example.test");
      expect(text).not.toContain(CANARY);
    }
  });

  it("answers not-sent when the settings changed between the recorded attempt and the send", async () => {
    const store = fakeStore();
    const sending = fakeProvider(async () => {
      throw new MailError("MAIL_SETTINGS_CHANGED");
    });
    const pool = fakePool();
    const { call } = harness({
      pool: pool.pool,
      provider: sending.provider,
      source: "dashboard",
      store: store.store,
    });
    await call("PUT", INSTALLATION_MAIL_PATH, "owner", {
      ...SETTINGS,
      password: CANARY,
      revision: null,
    });
    const revision = (await store.store.describe()).revision;
    const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      attempt: expect.any(String),
      code: "MAIL_SETTINGS_CHANGED",
      result: "not-sent",
    });
    expect(sending.revisions).toEqual([revision]);
    expect(pool.records.map((record) => [record.action, record.metadata])).toEqual([
      ["settings.mail.test", { attemptId: response.body?.attempt, revision, source: "dashboard" }],
      [
        "settings.mail.test.result",
        {
          attemptId: response.body?.attempt,
          code: "MAIL_SETTINGS_CHANGED",
          result: "not-sent",
        },
      ],
    ]);
  });

  it("sends nothing, and says so, when PostgreSQL can't make the record durable", async () => {
    const sending = fakeProvider();
    const pool = fakePool({ fsync: "off" });
    const { call } = harness({ pool: pool.pool, provider: sending.provider, source: "host" });
    const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: "MAIL_AUDIT_NOT_DURABLE" });
    expect(sending.sent).toEqual([]);
    expect(pool.records).toEqual([]);
  });

  it("refuses a request with a body, which has nothing to say about the message", async () => {
    const { call, sent } = await ready();
    for (const body of ['{"to":"someone@example.test"}', "{}", "x"]) {
      const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner", body);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ code: "INVALID_REQUEST" });
    }
    expect(sent).toEqual([]);
  });

  it("allows 3 an hour for the whole installation, checked before anything is sent", async () => {
    const { advance, call, records, sent } = await ready();
    for (let index = 0; index < MAIL_TEST_LIMIT.count; index += 1) {
      expect((await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner")).status).toBe(200);
      advance(60_000);
    }
    const limited = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({ code: "MAIL_TEST_RATE_LIMITED" });
    expect(Number(limited.headers.get("retry-after"))).toBe(
      (MAIL_TEST_LIMIT.windowMs - 3 * 60_000) / 1000,
    );
    expect(sent).toHaveLength(3);
    expect(records).toHaveLength(6);
    advance(MAIL_TEST_LIMIT.windowMs - 3 * 60_000);
    expect((await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner")).status).toBe(200);
  });

  it("sends nothing, and counts nothing, when Dashboard mail can't send", async () => {
    const store = fakeStore();
    const sending = fakeProvider();
    const { call, records } = harness({
      provider: sending.provider,
      source: "dashboard",
      store: store.store,
    });
    for (let index = 0; index < 5; index += 1) {
      const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
      expect(response.status).toBe(409);
      expect(response.body).toEqual({ code: "MAIL_NOT_CONFIGURED" });
    }
    expect(sending.sent).toEqual([]);
    expect(records).toEqual([]);
    expect(
      (await harness({ source: "none" }).call("POST", INSTALLATION_MAIL_TEST_PATH, "owner")).body,
    ).toEqual({
      code: "MAIL_NOT_CONFIGURED",
    });
  });

  it("works for the server's settings too, recording the source", async () => {
    const sending = fakeProvider();
    const pool = fakePool();
    const { call } = harness({
      host: HOST_CONFIG,
      pool: pool.pool,
      provider: sending.provider,
      source: "host",
    });
    const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(response.body).toMatchObject({ result: "accepted" });
    expect(pool.records[0]?.metadata).toMatchObject({ revision: "none", source: "host" });
  });

  it("refuses an owner whose address isn't verified", async () => {
    const sending = fakeProvider();
    const { call } = harness({ provider: sending.provider, source: "host" }, [
      { email: "owner@example.test", emailVerified: false, name: "Owner", userId: OWNER },
    ]);
    const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ code: "MAIL_TEST_RECIPIENT_UNVERIFIED" });
    expect(sending.sent).toEqual([]);
  });

  it("sends nothing when the attempt can't be recorded", async () => {
    const sending = fakeProvider();
    const pool = fakePool({ failAppend: "attempt" });
    const { call } = harness({ pool: pool.pool, provider: sending.provider, source: "host" });
    const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: "MAIL_AUDIT_UNAVAILABLE" });
    expect(sending.sent).toEqual([]);
  });

  it("still answers the outcome when only the result can't be recorded", async () => {
    const sending = fakeProvider();
    const pool = fakePool({ failAppend: "result" });
    const { call } = harness({ pool: pool.pool, provider: sending.provider, source: "host" });
    const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ result: "accepted" });
    expect(pool.records.map((record) => record.action)).toEqual(["settings.mail.test"]);
  });

  it.each([
    [
      "no connection was made",
      new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", { connected: false }),
      "not-sent",
      "MAIL_PROVIDER_UNAVAILABLE",
    ],
    [
      "the relay refused it",
      new MailTransportError("MAIL_REJECTED", { connected: true }),
      "rejected",
      "MAIL_REJECTED",
    ],
    [
      "the relay refused the recipient",
      new MailError("MAIL_RECIPIENT_INVALID"),
      "rejected",
      "MAIL_RECIPIENT_INVALID",
    ],
    [
      "it failed after connecting",
      new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", { connected: true }),
      "unknown",
      "MAIL_PROVIDER_UNAVAILABLE",
    ],
    [
      "it failed some other way",
      new Error("socket hang up 10.0.0.5:587"),
      "unknown",
      "MAIL_SEND_FAILED",
    ],
  ] as const)("records %s as %s, with the closed code", async (_label, error, result, code) => {
    const sending = fakeProvider(async () => {
      throw error;
    });
    const pool = fakePool();
    const { call } = harness({ pool: pool.pool, provider: sending.provider, source: "host" });
    const response = await call("POST", INSTALLATION_MAIL_TEST_PATH, "owner");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ attempt: expect.any(String), code, result });
    expect(response.text).not.toContain("10.0.0.5");
    const recorded = pool.records[1];
    expect(recorded).toMatchObject({
      action: "settings.mail.test.result",
      metadata: { code, result },
      outcome: "failed",
      reasonCode: result,
    });
  });
});

describe("the limiter", () => {
  it("slides: each admission expires an hour after it", () => {
    const limiter = createMailTestLimiter({ count: 2, windowMs: 1000 });
    expect(limiter.admit(0).admitted).toBe(true);
    expect(limiter.admit(500).admitted).toBe(true);
    expect(limiter.admit(999)).toEqual({ admitted: false, retryAfterSeconds: 1 });
    expect(limiter.admit(1000).admitted).toBe(true);
    expect(limiter.admit(1001).admitted).toBe(false);
    expect(limiter.admit(1500).admitted).toBe(true);
  });

  it("is never fooled by a refused request into counting it", () => {
    const limiter = createMailTestLimiter({ count: 1, windowMs: 1000 });
    expect(limiter.admit(0).admitted).toBe(true);
    for (let at = 1; at < 1000; at += 100) {
      expect(limiter.admit(at).admitted).toBe(false);
    }
    expect(limiter.admit(1000).admitted).toBe(true);
  });
});
