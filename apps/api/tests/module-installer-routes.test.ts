import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ANONYMOUS_PRINCIPAL,
  createAuthenticatedPrincipal,
  type EkklesiaPrincipal,
  EMPTY_MODULE_SECRET_SOURCE,
  parseModuleManifest,
} from "@ekklesia/contracts";
import { buildSecurityAuditEnvelope, type SecurityAuditRecordInput } from "@ekklesia/core/audit";
import {
  CORE_MODULES_LIFECYCLE_MANAGE,
  createAuthorizationEvaluator,
  type PermissionReview,
} from "@ekklesia/core/authorization";
import type { EkklesiaIdentityRuntime } from "@ekklesia/core/identity";
import {
  composePlatformPermissionRegistry,
  createModuleRequests,
  type DiscoveredModule,
  type ModuleRequestStatus,
} from "@ekklesia/core/modules";
import {
  askToGoBack,
  askToInstall,
  askToLook,
  askToRemove,
  askToRestart,
  askToUpdate,
  readModuleInstaller,
  readModuleRequest,
} from "@ekklesia/shell";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createModuleInstallerRoutes,
  MODULE_INSTALLER_PATH,
  type ModuleInstallerResponse,
} from "../src/module-installer-routes.js";
import { predicateAuthorizationFacts } from "./support/authorization-facts.js";
import { createInMemoryModuleConfigurationStore } from "./support/in-memory-module-configuration.js";
import {
  createInMemoryModuleLifecycleStore,
  moduleLifecycleSnapshotFor,
} from "./support/in-memory-module-lifecycle.js";

/**
 * Discover and Installed over HTTP (ADR 0143), over the real files the API and this server's installer
 * share: who may ask for what, that a request is one file and one audit record, and what is told.
 */

const ORIGIN = "https://dashboard.example.test";
const SECRET = "postgres://runtime:s3cret@db.internal/ekklesia";
const DIGEST = "d".repeat(64);
const PACKAGE = "5".repeat(64);

const principals: Readonly<Record<string, EkklesiaPrincipal>> = {
  helper: createAuthenticatedPrincipal("u_helper"),
  member: createAuthenticatedPrincipal("u_member"),
  owner: createAuthenticatedPrincipal("u_owner"),
};
const runtime: EkklesiaIdentityRuntime = {
  handleAuthRequest: async () => new Response(null, { status: 404 }),
  resolvePrincipal: async (headers) =>
    principals[/session=([a-z]+)/u.exec(headers.get("cookie") ?? "")?.[1] ?? ""] ??
    ANONYMOUS_PRINCIPAL,
};
const isOwner = async (userId: string) => userId === "u_owner";

function discovered(
  id: string,
  name: string,
  more: Readonly<Record<string, unknown>> = {},
): DiscoveredModule {
  const manifest = parseModuleManifest({
    capabilities: [],
    compatibility: { moduleSdk: "^0.2.0", platform: "^0.2.0" },
    description: `What ${name} is for.`,
    entrypoints: { server: "./dist/server/index.js" },
    id,
    manifestVersion: 8,
    name,
    permissions: [{ baseline: "restricted", description: "Use it", id: `${id}.use` }],
    version: "0.4.0",
    ...more,
  });
  return {
    contributions: [],
    directory: `/modules/${id}`,
    entrypoints: { server: `/modules/${id}/dist/server/index.js` },
    manifest,
    manifestPath: `/modules/${id}/ekklesia.module.json`,
    packageName: `@test/${id}`,
  };
}

const MODULES = [
  discovered("signage", "Signage", {
    entrypoints: {
      display: { artifact: "./dist/display/index.js", permission: "signage.use" },
      server: "./dist/server/index.js",
    },
  }),
  discovered("countdown", "Countdown", {
    dependencies: { modules: { required: { signage: "^0.4.0" } } },
    permissions: [{ baseline: "authenticated", description: "See it", id: "countdown.see" }],
  }),
];

const READ = {
  baseline: "restricted",
  description: "Read them",
  id: "announcements.read",
  implies: [],
  relationshipGrantable: false,
  scopes: ["announcements.board"],
};
const introduction = (id: string, name: string) => ({
  description: `What ${name} is for.`,
  id,
  name,
  version: "0.1.0",
});
const description = (id: string, name: string, access: readonly unknown[]) => ({
  ...introduction(id, name),
  access,
  permissions: [READ],
  platform: ">=0.2.12 <0.3.0",
  target: "any",
});
const ready = (
  id: string,
  name: string,
  replaces: string | null,
  access: readonly unknown[],
  more: Readonly<Record<string, unknown>> = {},
  returns: readonly string[] = [],
) => ({
  digest: DIGEST,
  offer: {
    format: 1,
    migrations: [{ id: `${id}:0000_first`, sha256: "a".repeat(64) }],
    module: { ...description(id, name, access), ...more },
    prerelease: false,
    replaces,
    repository: `https://github.com/example-org/${id}`,
    returns,
    sha256: PACKAGE,
  },
  state: "ready",
});
const FINDINGS = {
  completeAt: "2026-12-26T03:10:00Z",
  format: 1,
  lookedAt: "2026-12-27T03:10:00Z",
  modules: [
    ready(
      "countdown",
      "Countdown",
      "0.4.0",
      [{ kind: "names" }, { kind: "module", module: "signage", required: false }],
      { version: "0.5.0" },
    ),
    ready("announcements", "Announcements", null, [
      { kind: "files" },
      { kind: "module", module: "signage", required: false },
      { kind: "module", module: "live-video", required: false },
    ]),
    {
      module: description("kiosk", "Kiosk", [{ kind: "module", module: "people", required: true }]),
      state: "needs-module",
    },
    { module: introduction("people", "People"), state: "needs-platform" },
  ],
};

const SEE = { ...READ, description: "See it", id: "countdown.see", scopes: [] };
/** What an update of Countdown left to go back to. */
const BACK = {
  digest: "b".repeat(64),
  offer: {
    format: 1,
    module: "countdown",
    permissions: [SEE],
    replaces: "0.4.0",
    repository: "https://github.com/example-org/countdown",
    returns: [SEE.id],
    sha256: "7".repeat(64),
    until: "2026-12-26T18:30:00Z",
    version: "0.3.0",
  },
};

let directory: string;
let records: SecurityAuditRecordInput[];
const follow = vi.fn();

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ekklesia-module-installer-"));
  await mkdir(path.join(directory, "asked"));
  await mkdir(path.join(directory, "told"));
  await writeFile(path.join(directory, "told", "ready"), "ready\n");
  await writeFile(path.join(directory, "told", "modules.json"), JSON.stringify(FINDINGS));
  records = [];
  follow.mockClear();
});
afterEach(() => rm(directory, { force: true, recursive: true }));

const asked = () => readdir(path.join(directory, "asked"));
/** What the server found, with these instead. */
const told = (change: object) =>
  writeFile(
    path.join(directory, "told", "modules.json"),
    JSON.stringify({ ...FINDINGS, ...change }),
  );
const tell = (id: string, change: Partial<ModuleRequestStatus>) =>
  writeFile(
    path.join(directory, "told", id),
    JSON.stringify({
      at: "2026-12-27T03:12:00Z",
      blockedBy: null,
      format: 1,
      module: "announcements",
      reason: null,
      state: "working",
      step: "checking",
      verb: "install",
      ...change,
    }),
  );

function harness(
  change: {
    readonly record?: (record: SecurityAuditRecordInput) => Promise<unknown>;
    readonly holders?: PermissionReview["moduleHolders"];
    readonly returning?: PermissionReview["returningHolders"];
    readonly store?: ReturnType<typeof createInMemoryModuleLifecycleStore>;
    readonly modules?: readonly DiscoveredModule[];
  } = {},
) {
  const { modules = MODULES } = change;
  const registry = composePlatformPermissionRegistry(modules);
  const app = new Hono();
  app.route(
    "/",
    createModuleInstallerRoutes({
      configuration: {
        secrets: EMPTY_MODULE_SECRET_SOURCE,
        store: createInMemoryModuleConfigurationStore(),
      },
      evaluator: createAuthorizationEvaluator({
        facts: predicateAuthorizationFacts({
          declarations: registry.declarations,
          hasGrant: (userId, permission) =>
            userId === "u_helper" && permission === CORE_MODULES_LIFECYCLE_MANAGE,
          isPlatformOwner: isOwner,
        }),
      }),
      installer: {
        record:
          change.record ??
          (async (record) => {
            // Each must be a record the audit accepts.
            buildSecurityAuditEnvelope(record);
            records.push(record);
          }),
        requests: createModuleRequests(directory),
        results: { follow },
      },
      platformOwners: { isActivePlatformOwner: isOwner },
      registry,
      review: {
        moduleHolders: change.holders ?? (async () => new Map()),
        returningHolders: change.returning ?? (async () => new Map()),
      },
      runtime,
      snapshot: moduleLifecycleSnapshotFor(modules),
      storage: { providerConfigured: false },
      store: change.store ?? createInMemoryModuleLifecycleStore(),
      trustedOrigins: new Set([ORIGIN]),
    }),
  );
  const send = async (
    method: "GET" | "POST",
    route: string,
    who: string,
    options: { readonly body?: unknown; readonly headers?: Record<string, string> } = {},
  ) => {
    const response = await app.request(`${MODULE_INSTALLER_PATH}${route}`, {
      headers: {
        cookie: `session=${who}`,
        origin: ORIGIN,
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
        ...options.headers,
      },
      method,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    return { body: JSON.parse(text), headers: response.headers, status: response.status, text };
  };
  return {
    /** The Dashboard's own requests, as a signed-in owner's browser sends them. */
    dashboard: {
      apiBaseUrl: ORIGIN,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        headers.set("cookie", "session=owner");
        headers.set("origin", ORIGIN);
        return app.request(String(input), { ...init, headers });
      }) as typeof fetch,
    },
    get: (route = "", who = "owner", headers = {}) => send("GET", route, who, { headers }),
    post: (route: string, body?: unknown, who = "owner", headers = {}) =>
      send("POST", route, who, { body, headers }),
  };
}

const INSTALL = "/modules/announcements/install";
const UPDATE = "/modules/countdown/update";
const GO_BACK = "/modules/countdown/back";

describe("what there is", () => {
  it("is every installed module, and every other one the last look found", async () => {
    const { get } = harness();
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.body).toEqual({
      available: true,
      completeAt: FINDINGS.completeAt,
      found: [
        {
          ...introduction("announcements", "Announcements"),
          access: [
            { kind: "files" },
            { kind: "module", module: "signage", name: "Signage", required: false },
            // Neither installed nor found: named by its id.
            { kind: "module", module: "live-video", name: "Live video", required: false },
          ],
          accessReturns: "none",
          accessWaits: false,
          digest: DIGEST,
          migrations: 1,
          repository: "https://github.com/example-org/announcements",
          sha256: PACKAGE,
          state: "ready",
        },
        {
          ...introduction("kiosk", "Kiosk"),
          needs: [{ id: "people", name: "People" }],
          state: "needs-module",
        },
        { ...introduction("people", "People"), state: "needs-platform" },
      ],
      installed: [
        {
          accessGiven: true,
          accessWaits: false,
          back: null,
          description: "What Countdown is for.",
          id: "countdown",
          name: "Countdown",
          neededBy: [],
          on: true,
          restartRequired: false,
          screens: false,
          state: "running",
          update: {
            // It works with Signage already.
            access: [
              { isNew: true, kind: "names" },
              {
                isNew: false,
                kind: "module",
                module: "signage",
                name: "Signage",
                required: false,
              },
            ],
            back: false,
            digest: DIGEST,
            migrations: 1,
            repository: "https://github.com/example-org/countdown",
            sha256: PACKAGE,
            version: "0.5.0",
          },
          version: "0.4.0",
        },
        {
          accessGiven: true,
          accessWaits: false,
          back: null,
          description: "What Signage is for.",
          id: "signage",
          name: "Signage",
          neededBy: [{ id: "countdown", name: "Countdown" }],
          on: true,
          restartRequired: false,
          screens: true,
          state: "running",
          update: null,
          version: "0.4.0",
        },
      ],
      left: [],
      lookedAt: FINDINGS.lookedAt,
      open: null,
      owner: true,
    } satisfies ModuleInstallerResponse);
  });

  it("says when none of a module's releases is for this platform yet", async () => {
    await told({ modules: [{ module: introduction("people", "People"), state: "needs-release" }] });
    const { body } = await harness().get();
    expect(body.found).toEqual([{ ...introduction("people", "People"), state: "needs-release" }]);
  });

  it("says a module that was turned off runs until the server starts again", async () => {
    const store = createInMemoryModuleLifecycleStore([{ enabled: false, moduleId: "countdown" }]);
    const { body } = await harness({ store }).get();
    expect(body.installed[0]).toMatchObject({
      id: "countdown",
      on: false,
      restartRequired: true,
      state: "running",
    });
  });

  it("says which services outside a module talks to, and which of them an update adds or changes", async () => {
    const video = { name: "Example Video", purpose: "Shows your videos." };
    const mail = { name: "Example Mail", purpose: "Sends what you write." };
    const service = (id: string, words: object) => ({ kind: "service", service: id, ...words });
    const countdown = discovered("countdown", "Countdown", {
      compatibility: { moduleSdk: "^0.2.15", platform: "^0.2.15" },
      dataReadableBy: [],
      externalConnections: [
        { id: "video", ...video },
        { id: "mail", ...mail },
      ],
      manifestVersion: 11,
      permissions: [],
    });
    const changed = { ...mail, purpose: "Sends what you write, to everyone." };
    const modules = [
      ready("announcements", "Announcements", null, [service("mail", mail)]),
      ready("countdown", "Countdown", "0.4.0", [
        service("video", video),
        service("mail", changed),
        service("maps", { name: "Example Maps", purpose: "Shows where you meet." }),
      ]),
    ];
    await writeFile(
      path.join(directory, "told", "modules.json"),
      JSON.stringify({ ...FINDINGS, modules }),
    );
    const { body } = await harness({ modules: [countdown] }).get();
    expect(body.found[0].access).toEqual([service("mail", mail)]);
    expect(
      body.installed[0].update.access.map(
        ({ isNew, purpose }: { isNew: boolean; purpose: string }) => [purpose, isNew],
      ),
    ).toEqual([
      ["Shows your videos.", false],
      ["Sends what you write, to everyone.", true],
      ["Shows where you meet.", true],
    ]);
  });

  it("offers an update only for the version that is installed", async () => {
    // Found before Countdown was updated.
    await told({ modules: [ready("countdown", "Countdown", "0.3.0", [], { version: "0.4.0" })] });
    const { body } = await harness().get();
    expect(body.installed).toMatchObject([
      { id: "countdown", update: null },
      { id: "signage", update: null },
    ]);
    // Nor is an installed module ever one to install.
    expect(body.found).toEqual([]);
  });

  it("says what a module can go back to, while the version that replaced it is installed", async () => {
    const { get } = harness();
    const countdown = async () => {
      const { installed } = (await get()).body as ModuleInstallerResponse;
      return installed.find(({ id }) => id === "countdown");
    };
    expect((await countdown())?.back).toBeNull();
    await told({ back: [BACK] });
    expect(await countdown()).toMatchObject({
      back: {
        accessReturns: "none",
        accessWaits: false,
        digest: BACK.digest,
        repository: "https://github.com/example-org/countdown",
        sha256: "7".repeat(64),
        until: "2026-12-26T18:30:00Z",
        version: "0.3.0",
      },
      // The update that is offered says so, or it doesn't.
      update: { back: false },
    });
    const update = ready("countdown", "Countdown", "0.4.0", [], { version: "0.5.0" });
    await told({
      modules: [{ ...update, offer: { ...update.offer, back: true } }],
      back: [{ ...BACK, offer: { ...BACK.offer, replaces: "0.4.1" } }],
    });
    expect(await countdown()).toMatchObject({ back: null, update: { back: true } });
  });

  it("says who can use a removed module once it is back, by what its new release declares", async () => {
    const returns = [READ.id];
    const modules = [
      ready("countdown", "Countdown", "0.4.0", []),
      ready("announcements", "Announcements", null, [], {}, returns),
    ];
    await told({ modules });
    const returning = vi.fn(
      async () => new Map([["announcements", { returns: "part", waits: true } as const]]),
    );
    const { body } = await harness({ returning }).get();
    expect(body.found).toMatchObject([
      { accessReturns: "part", accessWaits: true, id: "announcements" },
    ]);
    const { id, ...declaration } = READ;
    const declares = [
      {
        declaration: { ...declaration, moduleVersion: "0.1.0" },
        moduleId: "announcements",
        permissionId: id,
      },
    ];
    // Only of what isn't installed.
    expect(returning).toHaveBeenCalledWith(new Map([["announcements", { declares, returns }]]));
  });

  it("says who can use a module once it has gone back, by what the version before declares", async () => {
    const { id, ...declaration } = SEE;
    const declares = [
      {
        declaration: { ...declaration, moduleVersion: "0.3.0" },
        moduleId: "countdown",
        permissionId: id,
      },
    ];
    const seen = async (
      returns: readonly string[],
      holders: { readonly returns: "all" | "part" | "none"; readonly waits: boolean },
    ) => {
      await told({ modules: [], back: [{ ...BACK, offer: { ...BACK.offer, returns } }] });
      const returning = vi.fn(async () => new Map([["countdown", holders]]));
      const { body } = await harness({ returning }).get();
      // Asked with exactly what the owner approves.
      expect(returning).toHaveBeenCalledWith(new Map([["countdown", { declares, returns }]]));
      return (body as ModuleInstallerResponse).installed.find(
        (module) => module.id === "countdown",
      );
    };
    expect(await seen([SEE.id], { returns: "all", waits: false })).toMatchObject({
      back: { accessReturns: "all", accessWaits: false },
    });
    // What waited before the update isn't among what is given back, so it waits on.
    expect(await seen([], { returns: "none", waits: true })).toMatchObject({
      // That is about going back: what is there now has nothing that waits.
      accessWaits: false,
      back: { accessReturns: "none", accessWaits: true },
    });
  });

  it("says who can use an installed module as it is now", async () => {
    const holders = async () => new Map([["signage", { given: false, waits: true }]]);
    expect((await harness({ holders }).get()).body.installed).toMatchObject([
      // Nothing of its is on record: then nobody is said to be without access.
      { accessGiven: true, accessWaits: false, id: "countdown" },
      { accessGiven: false, accessWaits: true, id: "signage" },
    ]);
  });

  it("offers nothing where no installer listens, and nothing before the first look", async () => {
    await rm(path.join(directory, "told", "ready"));
    const { body } = await harness().get();
    expect(body).toMatchObject({ available: false, found: [] });
    expect(body.installed.map(({ update }: { update: unknown }) => update)).toEqual([null, null]);
    await writeFile(path.join(directory, "told", "ready"), "ready\n");
    await rm(path.join(directory, "told", "modules.json"));
    expect((await harness().get()).body).toMatchObject({
      available: true,
      completeAt: null,
      found: [],
      lookedAt: null,
    });
  });

  it("shows what the server is doing, to whoever may turn modules on and off", async () => {
    await tell("a".repeat(32), { step: "starting" });
    const { get } = harness();
    const open = {
      at: "2026-12-27T03:12:00Z",
      blockedBy: null,
      id: "a".repeat(32),
      module: "announcements",
      reason: null,
      state: "working",
      step: "starting",
      verb: "install",
    };
    expect((await get("", "helper")).body).toMatchObject({ open, owner: false });
    expect((await get(`/requests/${open.id}`, "helper")).body).toEqual(open);

    await tell(open.id, {
      blockedBy: "countdown",
      module: "signage",
      reason: "REQUIRED",
      state: "failed",
      step: null,
      verb: "remove",
    });
    expect((await get("", "helper")).body.open).toBeNull();

    // A look that is open too says nothing of the change, whichever came last.
    const change = "c".repeat(32);
    await tell(change, { at: "2026-12-27T03:12:00Z" });
    await tell("e".repeat(32), { at: "2026-12-27T03:13:00Z", module: null, verb: "look" });
    expect((await get()).body.open).toMatchObject({ id: change, verb: "install" });
    await rm(path.join(directory, "told", change));
    expect((await get()).body.open).toMatchObject({ module: null, verb: "look" });
    expect((await get(`/requests/${open.id}`)).body).toMatchObject({
      blockedBy: { id: "countdown", name: "Countdown" },
      reason: "REQUIRED",
      state: "failed",
    });
    for (const unknown of ["b".repeat(32), "ready", "..%2Fready"]) {
      expect((await get(`/requests/${unknown}`)).status, unknown).toBe(404);
    }
  });

  it("answers a code alone when it can't be read", async () => {
    const store = {
      ...createInMemoryModuleLifecycleStore(),
      readConfiguration: () => Promise.reject(new Error(`away: ${SECRET}`)),
    };
    const response = await harness({ store }).get();
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: "MODULE_INSTALLER_READ_FAILED" });
  });
});

describe("a module that an update of the platform left behind (ADR 0176)", () => {
  const LEFT = { ...introduction("people", "People"), icon: "users", version: "0.0.9" };
  const people = ready("people", "People", null, [{ kind: "files" }], {}, [READ.id]);

  it("is told on its own, with what it waits for or the version that was found since", async () => {
    await told({ left: [LEFT, introduction("rota", "Rota")] });
    const { get } = harness();
    const waiting = (await get()).body;
    expect(waiting.left).toEqual([
      { ...LEFT, found: { ...introduction("people", "People"), state: "needs-platform" } },
      { ...introduction("rota", "Rota"), found: null },
    ]);
    expect(waiting.found.map(({ id }: { id: string }) => id)).toEqual(["announcements", "kiosk"]);
    // Kiosk needs it, and calls it by its name.
    expect(waiting.found[1].needs).toEqual([{ id: "people", name: "People" }]);

    await told({ left: [LEFT], modules: [people] });
    const returning = async () => new Map([["people", { returns: "all", waits: false } as const]]);
    const [found] = (await harness({ returning }).get()).body.left;
    expect(found.found).toMatchObject({
      accessReturns: "all",
      digest: DIGEST,
      state: "ready",
      version: "0.1.0",
    });
  });

  it("is over once it is installed here, though the server hasn't looked again", async () => {
    await told({ left: [{ ...LEFT, id: "countdown" }] });
    const { body } = await harness().get();
    expect(body.left).toEqual([]);
    expect(body.installed.map(({ id }: { id: string }) => id)).toContain("countdown");
  });

  it("is updated as any module is installed: exactly what was approved, by an owner", async () => {
    await told({ left: [LEFT], modules: [people] });
    const { post } = harness();
    expect((await post("/modules/people/install", { digest: "e".repeat(64) })).status).toBe(409);
    const { body, status } = await post("/modules/people/install", { digest: DIGEST });
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.install.people.${DIGEST}`]);
  });

  it("can be removed by an owner, and not restarted: it isn't there", async () => {
    await told({ left: [LEFT] });
    const { post } = harness();
    expect((await post("/modules/people/restart")).body).toEqual({ code: "MODULE_NOT_INSTALLED" });
    expect((await post("/modules/people/remove", undefined, "helper")).status).toBe(403);
    const { body, status } = await post("/modules/people/remove");
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.remove.people`]);
    expect(records).toMatchObject([
      { metadata: { change: "remove", requestId: body.id }, targetId: "people" },
    ]);
  });
});

describe("who may ask", () => {
  it("lets whoever may turn modules on and off read, look and restart, and only an owner change what is installed", async () => {
    const { get, post } = harness();
    await told({ back: [BACK] });
    const attempts = {
      back: () => post(GO_BACK, { digest: BACK.digest }, "helper"),
      install: () => post(INSTALL, { digest: DIGEST }, "helper"),
      remove: () => post("/modules/countdown/remove", undefined, "helper"),
      update: () => post(UPDATE, { digest: DIGEST }, "helper"),
    };
    for (const attempt of Object.values(attempts)) {
      const response = await attempt();
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ code: "AUTHORIZATION_DENIED" });
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    for (const who of ["member", "nobody"]) {
      expect((await get("", who)).status, who).toBe(403);
      expect((await get(`/requests/${"a".repeat(32)}`, who)).status, who).toBe(403);
      for (const route of ["/look", INSTALL, UPDATE, GO_BACK, "/modules/countdown/remove"]) {
        expect((await post(route, { digest: DIGEST }, who)).status, `${who} ${route}`).toBe(403);
      }
      expect((await post("/modules/countdown/restart", undefined, who)).status, who).toBe(403);
    }
    expect(await asked()).toEqual([]);
    expect(records).toEqual([]);

    expect((await post("/modules/countdown/restart", undefined, "helper")).status).toBe(202);
    expect((await post("/look", undefined, "helper")).status).toBe(409);
  });

  it("refuses another site, and an origin it doesn't trust", async () => {
    const { get, post } = harness();
    const elsewhere = { "sec-fetch-site": "cross-site" };
    expect((await get("", "owner", elsewhere)).status).toBe(403);
    expect((await post("/look", undefined, "owner", elsewhere)).status).toBe(403);
    for (const route of ["/look", INSTALL, UPDATE, GO_BACK, "/modules/countdown/remove"]) {
      const response = await post(route, { digest: DIGEST }, "owner", {
        origin: "https://evil.example.test",
      });
      expect(response.status, route).toBe(403);
    }
    expect(await asked()).toEqual([]);
  });
});

describe("asking", () => {
  it("installs exactly the offer that was approved: one file, and one record first", async () => {
    const { get, post } = harness();
    const response = await post(INSTALL, { digest: DIGEST });
    expect(response.status).toBe(202);
    const { id } = response.body;
    expect(await asked()).toEqual([`${id}.install.announcements.${DIGEST}`]);
    expect(records).toEqual([
      expect.objectContaining({
        action: "module.change.request",
        actor: { id: "u_owner", kind: "account" },
        metadata: { change: "install", packageSha256: PACKAGE, requestId: id, version: "0.1.0" },
        targetId: "announcements",
      }),
    ]);
    expect(follow).toHaveBeenCalledOnce();
    expect((await get(`/requests/${id}`)).body).toMatchObject({
      module: "announcements",
      state: "waiting",
      verb: "install",
    });
  });

  it("updates to exactly the version that was approved, and only what is installed", async () => {
    const { post } = harness();
    expect((await post("/modules/announcements/update", { digest: DIGEST })).body).toEqual({
      code: "MODULE_NOT_INSTALLED",
    });
    const { body, status } = await post(UPDATE, { digest: DIGEST });
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.update.countdown.${DIGEST}`]);
    expect(records).toMatchObject([
      {
        metadata: {
          change: "update",
          packageSha256: PACKAGE,
          requestId: body.id,
          version: "0.5.0",
        },
        targetId: "countdown",
      },
    ]);
  });

  it("goes back to exactly the version that was approved, and only where there is one", async () => {
    const { post } = harness();
    expect(await post(GO_BACK, { digest: BACK.digest })).toMatchObject({
      body: { code: "OFFER_CHANGED" },
      status: 409,
    });
    await told({ back: [BACK] });
    // The digest of the update isn't one of going back.
    expect((await post(GO_BACK, { digest: DIGEST })).status).toBe(409);
    expect((await post("/modules/announcements/back", { digest: BACK.digest })).status).toBe(404);
    expect((await post(GO_BACK, {})).status).toBe(400);
    expect(await asked()).toEqual([]);
    expect(records).toEqual([]);
    const { body, status } = await post(GO_BACK, { digest: BACK.digest });
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.back.countdown.${BACK.digest}`]);
    expect(records).toMatchObject([
      {
        action: "module.change.request",
        metadata: {
          change: "back",
          packageSha256: "7".repeat(64),
          requestId: body.id,
          version: "0.3.0",
        },
        targetId: "countdown",
      },
    ]);
  });

  it("asks nothing for an offer that isn't the current one, or isn't one", async () => {
    const { post } = harness();
    for (const [route, digest] of [
      [INSTALL, "e".repeat(64)],
      [UPDATE, "e".repeat(64)],
      ["/modules/signage/update", DIGEST],
      ["/modules/signage/install", DIGEST],
      ["/modules/kiosk/install", DIGEST],
      ["/modules/unheard-of/install", DIGEST],
    ] as const) {
      const response = await post(route, { digest });
      expect([response.status, response.body], route).toEqual([409, { code: "OFFER_CHANGED" }]);
    }
    for (const body of [undefined, {}, { digest: "d" }, { digest: DIGEST, version: "9.9.9" }, []]) {
      for (const route of [INSTALL, UPDATE]) {
        const response = await post(route, body);
        expect([response.status, response.body]).toEqual([400, { code: "INVALID_REQUEST" }]);
      }
    }
    expect(await asked()).toEqual([]);
    expect(records).toEqual([]);
  });

  it("removes and restarts only what is installed", async () => {
    const { post } = harness();
    for (const verb of ["remove", "restart"]) {
      const response = await post(`/modules/announcements/${verb}`);
      expect([response.status, response.body]).toEqual([404, { code: "MODULE_NOT_INSTALLED" }]);
    }
    const { body, status } = await post("/modules/countdown/remove");
    expect(status).toBe(202);
    expect(await asked()).toEqual([`${body.id}.remove.countdown`]);
    expect(records).toMatchObject([
      { metadata: { change: "remove", requestId: body.id }, targetId: "countdown" },
    ]);
  });

  it("asks for one change at a time, and looks once however often it is asked", async () => {
    const { post } = harness();
    const look = await post("/look");
    expect(look.status).toBe(202);
    expect((await post("/look")).body).toEqual(look.body);
    expect(records).toMatchObject([{ action: "module.look" }]);

    // A look in progress holds nothing up; a change does.
    expect((await post(INSTALL, { digest: DIGEST })).status).toBe(202);
    for (const [route, body] of [
      [INSTALL, { digest: DIGEST }],
      ["/modules/countdown/remove", undefined],
      ["/modules/countdown/restart", undefined],
    ] as const) {
      const response = await post(route, body);
      expect([response.status, response.body]).toEqual([409, { code: "MODULE_CHANGE_OPEN" }]);
    }
    expect(await asked()).toHaveLength(2);
  });

  it("asks for one change however many ask at the same moment, and looks once", async () => {
    // As slow as the audit can be: whoever comes meanwhile finds nothing asked yet.
    const { post } = harness({
      record: async (record) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        records.push(record);
      },
    });
    const looks = await Promise.all([1, 2, 3].map(() => post("/look")));
    expect(looks.map(({ status }) => status)).toEqual([202, 202, 202]);
    expect(new Set(looks.map(({ body }) => body.id)).size).toBe(1);
    expect(records).toMatchObject([{ action: "module.look" }]);

    const changes = await Promise.all([
      post(INSTALL, { digest: DIGEST }),
      post("/modules/countdown/remove"),
      post(INSTALL, { digest: DIGEST }),
      post("/modules/countdown/restart", undefined, "helper"),
    ]);
    expect(changes.map(({ status }) => status).sort()).toEqual([202, 409, 409, 409]);
    const [change] = changes.filter(({ status }) => status === 202);
    expect((await asked()).filter((name) => !name.endsWith(".look"))).toEqual([
      expect.stringContaining(change?.body.id),
    ]);
    expect(records).toHaveLength(2);
    expect(records[1]).toMatchObject({ metadata: { requestId: change?.body.id } });
  });

  it("asks the next one after one that failed", async () => {
    const record = vi
      .fn<(record: SecurityAuditRecordInput) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error(`away: ${SECRET}`))
      .mockResolvedValue(undefined);
    const { post } = harness({ record });
    const [first, second] = await Promise.all([
      post(INSTALL, { digest: DIGEST }),
      post("/modules/countdown/remove"),
    ]);
    expect([first?.status, second?.status].sort()).toEqual([202, 503]);
    expect(await asked()).toHaveLength(1);
  });

  it("asks nothing, and says nothing is unknown, while what the server tells can't be read", async () => {
    const { get, post } = harness();
    const id = "a".repeat(32);
    // A directory in its place: reading it as a file fails, whoever runs this.
    await mkdir(path.join(directory, "told", id));
    const answers = await Promise.all([
      get(),
      get(`/requests/${id}`),
      post(INSTALL, { digest: DIGEST }),
      post("/look"),
    ]);
    expect(answers.map(({ body, status }) => [status, body])).toEqual([
      [503, { code: "MODULE_INSTALLER_READ_FAILED" }],
      [503, { code: "MODULE_INSTALLER_READ_FAILED" }],
      [503, { code: "MODULE_REQUEST_FAILED" }],
      [503, { code: "MODULE_REQUEST_FAILED" }],
    ]);
    await rm(path.join(directory, "told", "modules.json"));
    await mkdir(path.join(directory, "told", "modules.json"));
    const unread = await post(INSTALL, { digest: DIGEST });
    expect([unread.status, unread.body]).toEqual([503, { code: "MODULE_REQUEST_FAILED" }]);
    expect(await asked()).toEqual([]);
    expect(records).toEqual([]);
  });

  it("is still followed when what the server tells was gone for a moment", async () => {
    const { dashboard, get, post } = harness();
    const { id } = (await post(INSTALL, { digest: DIGEST })).body as { id: string };
    // The server tells of it, and only then takes it.
    await tell(id, { step: "starting" });
    await rm(path.join(directory, "asked", `${id}.install.announcements.${DIGEST}`));
    const told = path.join(directory, "told");
    const kept = path.join(directory, "kept");
    await rename(told, kept);
    for (const route of [`/requests/${id}`, `/requests/${"b".repeat(32)}`, ""]) {
      const { body, status } = await get(route);
      expect([status, body], route).toEqual([503, { code: "MODULE_INSTALLER_READ_FAILED" }]);
    }
    // The page goes on asking after any answer but a refusal (`surfaces/shell`).
    await expect(readModuleRequest(dashboard, id)).rejects.toMatchObject({
      failure: { status: 503 },
    });

    await rename(kept, told);
    expect(await readModuleRequest(dashboard, id)).toMatchObject({ id, step: "starting" });
    expect((await get(`/requests/${"b".repeat(32)}`)).status).toBe(404);
  });

  it("asks nothing that can't be recorded, or that nobody would answer", async () => {
    const response = await harness({
      record: async () => {
        throw new Error(`away: ${SECRET}`);
      },
    }).post(INSTALL, { digest: DIGEST });
    expect([response.status, response.body]).toEqual([503, { code: "MODULE_REQUEST_FAILED" }]);

    await rm(path.join(directory, "told", "ready"));
    const unheard = await harness().post(INSTALL, { digest: DIGEST });
    expect([unheard.status, unheard.body]).toEqual([409, { code: "MODULE_INSTALLER_UNAVAILABLE" }]);
    expect(await asked()).toEqual([]);
    expect(records).toEqual([]);
  });
});

describe("the Dashboard's own requests (`@ekklesia/shell`)", () => {
  it("read all of what these routes answer, and ask for each change", async () => {
    const { dashboard } = harness();
    await told({ back: [BACK] });
    const view = await readModuleInstaller(dashboard);
    expect(view.found.map(({ id, state }) => [id, state])).toEqual([
      ["announcements", "ready"],
      ["kiosk", "needs-module"],
      ["people", "needs-platform"],
    ]);
    expect(view.installed.map(({ id, update }) => [id, update?.version])).toEqual([
      ["countdown", "0.5.0"],
      ["signage", undefined],
    ]);
    expect(view.installed.map(({ back }) => back?.version)).toEqual(["0.3.0", undefined]);

    for (const [ask, file] of [
      [() => askToInstall(dashboard, "announcements", DIGEST), `install.announcements.${DIGEST}`],
      [() => askToUpdate(dashboard, "countdown", DIGEST), `update.countdown.${DIGEST}`],
      [() => askToGoBack(dashboard, "countdown", BACK.digest), `back.countdown.${BACK.digest}`],
      [() => askToRemove(dashboard, "countdown"), "remove.countdown"],
      [() => askToRestart(dashboard, "countdown"), "restart.countdown"],
      [() => askToLook(dashboard), "look"],
    ] as const) {
      const id = await ask();
      expect(await asked()).toEqual([`${id}.${file}`]);
      expect(await readModuleRequest(dashboard, id)).toMatchObject({ id, state: "waiting" });
      expect((await readModuleInstaller(dashboard)).open).toMatchObject({ id });
      // The server takes it, and is done.
      await tell(id, { state: "done", step: null });
      await rm(path.join(directory, "asked", `${id}.${file}`));
      expect(await readModuleRequest(dashboard, id)).toMatchObject({ state: "done", step: null });
      await rm(path.join(directory, "told", id));
    }
  });
});
