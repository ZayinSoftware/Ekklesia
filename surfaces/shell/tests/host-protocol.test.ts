import { describe, expect, it, vi } from "vitest";
import {
  approveDevicePairing,
  archiveHostRoom,
  bootstrapHost,
  createHostRoom,
  type HostModuleUiDescriptor,
  HostProtocolError,
  listHostDevices,
  loadDashboardNavigation,
  loadHostAccount,
  loadHostPrincipal,
  moveHostDevice,
  NO_SETTINGS_ACCESS,
  orderHostRooms,
  parseDashboardNavigation,
  parseDashboardSettings,
  parseHostAccount,
  parseHostAccountPreferences,
  parseHostPrincipal,
  renameHostDevice,
  renameHostRoom,
  resolveApiOrigin,
  saveHostAccountPreferences,
} from "../src/host-protocol.js";
import { createModuleUiContext, moduleUiSourceUrl } from "../src/module-context.js";

const apiBaseUrl = "https://ekklesia.example.test";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });
}

/** A fetch double that answers the two platform paths and records every call, so the tests can
 * assert both the URL the shell built and the credentials it used. */
function stubFetch(routes: Readonly<Record<string, () => Response>>) {
  const calls: Array<{ init: RequestInit | undefined; url: string }> = [];
  const implementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ init, url });
    const route = Object.entries(routes).find(([path]) => url === `${apiBaseUrl}${path}`);
    if (!route) {
      return new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 });
    }
    return route[1]();
  });
  return { calls, implementation: implementation as unknown as typeof fetch };
}

const accountPayload = {
  email: "ada@example.test",
  name: "Ada Lovelace",
  preferences: { appearance: "dark", motion: "reduce" },
};

const inventoryPayload = {
  modules: [
    {
      contributions: [],
      api: { baseUrl: "/api/v1/modules/example" },
      display: { url: "/display/example" },
      id: "example",
      permissionScopes: {},
      permissions: ["example.records.read"],
      realtime: { baseUrl: "/api/v1/module-realtime/example" },
      ui: { url: "/api/v1/module-ui/example/0.1.0" },
      version: "0.1.0",
    },
  ],
};

const calendarDescriptor: HostModuleUiDescriptor = {
  contributions: [],
  apiBaseUrl: "/api/v1/modules/calendar",
  displayPageUrl: undefined,
  id: "calendar",
  permissionScopes: {},
  permissions: [],
  realtimeBaseUrl: "/api/v1/module-realtime/calendar",
  uiUrl: "/api/v1/module-ui/calendar/2.0.0",
  version: "2.0.0",
};

const navigationPayload = {
  groups: [
    {
      id: "media",
      label: "Media",
      modules: [
        {
          module: inventoryPayload.modules[0],
          name: "Example Module",
          navigation: { icon: null, landingIcon: null, landingLabel: "Example", pages: [] },
        },
      ],
      order: 10,
    },
  ],
  ungrouped: [
    {
      module: {
        contributions: [],
        api: { baseUrl: "/api/v1/modules/calendar" },
        display: null,
        id: "calendar",
        permissionScopes: {},
        permissions: [],
        realtime: { baseUrl: "/api/v1/module-realtime/calendar" },
        ui: { url: "/api/v1/module-ui/calendar/2.0.0" },
        version: "2.0.0",
      },
      name: "Calendar",
      navigation: { icon: null, landingIcon: null, landingLabel: "Example", pages: [] },
    },
  ],
};

const exampleDescriptor: HostModuleUiDescriptor = {
  contributions: [],
  apiBaseUrl: "/api/v1/modules/example",
  displayPageUrl: "/display/example",
  id: "example",
  permissionScopes: {},
  permissions: ["example.records.read"],
  realtimeBaseUrl: "/api/v1/module-realtime/example",
  uiUrl: "/api/v1/module-ui/example/0.1.0",
  version: "0.1.0",
};

function navigationWithModule(module: unknown): unknown {
  return {
    groups: [],
    ungrouped: [
      {
        module,
        name: "Example Module",
        navigation: { icon: null, landingIcon: null, landingLabel: "Example", pages: [] },
      },
    ],
  };
}

describe("host protocol — API origin (ADR 0045)", () => {
  const pageOrigin = "https://dash.example.test";

  it("uses the page's own origin when the page declares none (same-origin topology)", () => {
    expect(resolveApiOrigin(undefined, pageOrigin)).toBe(pageOrigin);
    expect(resolveApiOrigin(null, pageOrigin)).toBe(pageOrigin);
    expect(resolveApiOrigin("", pageOrigin)).toBe(pageOrigin);
  });

  it("uses a declared canonical origin (split topology)", () => {
    expect(resolveApiOrigin("https://api.example.test", pageOrigin)).toBe(
      "https://api.example.test",
    );
    expect(resolveApiOrigin("http://127.0.0.1:3000", pageOrigin)).toBe("http://127.0.0.1:3000");
  });

  it.each([
    ["a trailing slash", "https://api.example.test/"],
    ["a path", "https://api.example.test/api"],
    ["a query", "https://api.example.test?x=1"],
    ["credentials", "https://user:secret@api.example.test"],
    ["a non-canonical spelling", "HTTPS://API.example.test"],
    ["a default port spelled out", "https://api.example.test:443"],
    ["another scheme", "javascript:alert(1)"],
    ["a protocol-relative value", "//api.example.test"],
    ["a relative value", "/api"],
    ["surrounding whitespace", " https://api.example.test"],
    ["something that is not a URL", "api.example.test"],
  ])("refuses %s, so the page fails closed", (_case, declared) => {
    expect(resolveApiOrigin(declared, pageOrigin)).toBeUndefined();
  });
});

describe("host protocol — descriptor validation", () => {
  it("parses a well-formed descriptor out of the navigation view", () => {
    const navigation = parseDashboardNavigation(navigationWithModule(inventoryPayload.modules[0]));

    expect(navigation.ungrouped[0]?.descriptor).toEqual(exampleDescriptor);
  });

  it("rejects a malformed descriptor rather than yielding a half-built one", () => {
    const base = inventoryPayload.modules[0] as Record<string, unknown>;
    const malformed: unknown[] = [
      {},
      { id: "example", version: "0.1.0" },
      { ...base, ui: {} },
      { ...base, api: { baseUrl: "" } },
      { ...base, realtime: {} },
      { ...base, permissions: "example.records.read" },
      { ...base, permissions: [42] },
      // Every URL must be root-relative, so a value that would resolve against another origin is
      // refused rather than silently used to fetch browser code.
      { ...base, ui: { url: "https://evil.example.test/x.js" } },
      { ...base, ui: { url: "//evil.example.test/x.js" } },
      { ...base, ui: { url: "relative/x.js" } },
      { ...base, api: { baseUrl: "https://evil.example.test/api" } },
      { ...base, realtime: { baseUrl: "https://evil.example.test/live" } },
      { ...base, realtime: { baseUrl: "//evil.example.test/live" } },
      { ...base, realtime: { baseUrl: "/\\evil.example.test/live" } },
      // Scoped holdings (ADR 0094 §6): a record of non-empty lists of unique non-empty strings.
      { ...base, permissionScopes: [] },
      { ...base, permissionScopes: null },
      { ...base, permissionScopes: { "example.records.read": [] } },
      { ...base, permissionScopes: { "example.records.read": "example.board:1" } },
      { ...base, permissionScopes: { "example.records.read": [42] } },
      { ...base, permissionScopes: { "example.records.read": [""] } },
      { ...base, permissionScopes: { "example.records.read": ["a:1", "a:1"] } },
      {
        ...base,
        permissionScopes: {
          "example.records.read": Array.from({ length: 101 }, (_, index) => `a:${index}`),
        },
      },
    ];
    for (const module of malformed) {
      expect(
        () => parseDashboardNavigation(navigationWithModule(module)),
        JSON.stringify(module),
      ).toThrowError(expect.objectContaining({ code: "HOST_RESPONSE_INVALID" }));
    }
  });

  it("distinguishes an authentication challenge from an authorization denial", async () => {
    const unauthenticated = stubFetch({
      "/api/v1/dashboard/navigation": () => jsonResponse({ code: "AUTHORIZATION_DENIED" }, 401),
    });
    await expect(
      loadDashboardNavigation({ apiBaseUrl, fetch: unauthenticated.implementation }),
    ).rejects.toMatchObject({ code: "HOST_UNAUTHENTICATED" });

    const forbidden = stubFetch({
      "/api/v1/dashboard/navigation": () => jsonResponse({ code: "AUTHORIZATION_DENIED" }, 403),
    });
    await expect(
      loadDashboardNavigation({ apiBaseUrl, fetch: forbidden.implementation }),
    ).rejects.toMatchObject({ code: "HOST_ACCESS_DENIED" });

    const { implementation } = stubFetch({
      "/api/v1/dashboard/navigation": () => jsonResponse({ code: "INTERNAL_ERROR" }, 500),
    });
    await expect(
      loadDashboardNavigation({ apiBaseUrl, fetch: implementation }),
    ).rejects.toMatchObject({ code: "HOST_REQUEST_FAILED" });
  });

  it("never renders a caught cause, a URL, or a server path in its message", async () => {
    const failing = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED /run/postgres/.s.PGSQL.5432");
    }) as unknown as typeof fetch;

    const error = await loadDashboardNavigation({ apiBaseUrl, fetch: failing }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({ code: "HOST_REQUEST_FAILED" });
    expect((error as Error).message).toBe("The server could not be reached.");
    expect((error as Error).message).not.toContain("PGSQL");
  });
});

describe("host protocol — principal", () => {
  it("maps the platform principal onto the browser-safe SDK shape", () => {
    expect(parseHostPrincipal({ kind: "anonymous" })).toEqual({ kind: "anonymous" });
    expect(parseHostPrincipal({ kind: "authenticated", userId: "user-1" })).toEqual({
      kind: "authenticated",
      userId: "user-1",
    });
  });

  it("carries nothing beyond kind and userId, even when the server sends more", () => {
    const principal = parseHostPrincipal({
      email: "someone@example.test",
      kind: "authenticated",
      roles: ["owner"],
      sessionToken: "secret",
      userId: "user-1",
    });

    expect(Object.keys(principal).sort()).toEqual(["kind", "userId"]);
    expect(JSON.stringify(principal)).not.toContain("secret");
  });

  it("rejects a principal it does not recognize", () => {
    for (const payload of [null, {}, { kind: "authenticated" }, { kind: "owner" }]) {
      expect(() => parseHostPrincipal(payload)).toThrowError(
        expect.objectContaining({ code: "HOST_RESPONSE_INVALID" }),
      );
    }
  });
});

describe("host protocol — Dashboard navigation", () => {
  it("keeps the landing label and icons the server resolved, and refuses what is missing or unsafe", () => {
    const withNavigation = (navigation: unknown) => ({
      groups: [],
      ungrouped: [{ module: inventoryPayload.modules[0], name: "Example Module", navigation }],
    });
    const page = { icon: "calendar", id: "events", label: "Events", path: "events" };
    const parsed = parseDashboardNavigation(
      withNavigation({
        icon: null,
        landingIcon: "play",
        landingLabel: "Playback",
        pages: [page, { icon: null, id: "rooms", label: "Rooms", path: "rooms" }],
      }),
    );
    const entry = parsed.ungrouped[0];
    expect(entry?.landingLabel).toBe("Playback");
    expect(entry?.landingIcon).toBe("play");
    // An icon is carried when declared, and absent (not a placeholder) when `null`.
    expect(entry?.pages.map((candidate) => candidate.icon)).toEqual(["calendar", undefined]);

    // The fallback is the module's display name, which a manifest bounds at 120 — longer than a label.
    const longName = "x".repeat(120);
    expect(
      parseDashboardNavigation(
        withNavigation({ icon: null, landingIcon: null, landingLabel: longName, pages: [] }),
      ).ungrouped[0]?.landingLabel,
    ).toBe(longName);

    const refused = (navigation: unknown) =>
      expect(() => parseDashboardNavigation(withNavigation(navigation))).toThrowError(
        expect.objectContaining({ code: "HOST_RESPONSE_INVALID" }),
      );
    for (const landingLabel of [undefined, null, 7, "", "   ", "x".repeat(121), "Play\u0007back"]) {
      refused({ icon: null, landingIcon: null, landingLabel, pages: [] });
    }
    for (const landingIcon of [undefined, 7, "", "Play", "<svg>", "https://x.test/i.svg", "a b"]) {
      refused({ icon: null, landingIcon, landingLabel: "Home", pages: [] });
    }
    for (const icon of [undefined, 7, "Calendar", "<svg onload=1>", "javascript:alert(1)"]) {
      refused({ icon: null, landingIcon: null, landingLabel: "Home", pages: [{ ...page, icon }] });
    }
    // A page without the icon key, or with another key, is refused as any malformed page is.
    refused({
      icon: null,
      landingIcon: null,
      landingLabel: "Home",
      pages: [{ id: "events", label: "Events", path: "events" }],
    });
    // An older server that does not send the new fields is refused as any malformed navigation is.
    refused({ icon: null, pages: [] });
  });

  it("parses the server's resolved arrangement, keeping the mount descriptor nested", () => {
    const navigation = parseDashboardNavigation(navigationPayload);

    expect(navigation.groups.map((group) => [group.id, group.label])).toEqual([["media", "Media"]]);
    expect(navigation.groups[0]?.modules).toEqual([
      {
        descriptor: exampleDescriptor,
        icon: undefined,
        landingIcon: undefined,
        landingLabel: "Example",
        name: "Example Module",
        pages: [],
      },
    ]);
    expect(navigation.ungrouped).toEqual([
      {
        descriptor: calendarDescriptor,
        icon: undefined,
        landingIcon: undefined,
        landingLabel: "Example",
        name: "Calendar",
        pages: [],
      },
    ]);
  });

  it("rejects a malformed navigation document rather than rendering half of it", () => {
    const malformed: unknown[] = [
      {},
      { groups: [] },
      { groups: {}, ungrouped: [] },
      { groups: [{ id: "media", label: "Media" }], ungrouped: [] },
      { groups: [{ id: "media", modules: [] }], ungrouped: [] },
      { groups: [], ungrouped: [{ name: "Example" }] },
      { groups: [], ungrouped: [{ module: inventoryPayload.modules[0] }] },
      // An absolute artifact URL must be refused here exactly as in the inventory.
      {
        groups: [],
        ungrouped: [
          {
            module: {
              ...inventoryPayload.modules[0],
              ui: { url: "https://evil.example.test/x.js" },
            },
            name: "Example",
            navigation: { icon: null, landingIcon: null, landingLabel: "Example", pages: [] },
          },
        ],
      },
    ];
    for (const payload of malformed) {
      expect(() => parseDashboardNavigation(payload), JSON.stringify(payload)).toThrowError(
        expect.objectContaining({ code: "HOST_RESPONSE_INVALID" }),
      );
    }
  });

  it("fetches navigation from the platform path with credentials", async () => {
    const { calls, implementation } = stubFetch({
      "/api/v1/dashboard/navigation": () => jsonResponse(navigationPayload),
    });

    await loadDashboardNavigation({ apiBaseUrl, fetch: implementation });

    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/dashboard/navigation`);
    expect(calls[0]?.init?.credentials).toBe("include");
  });
});

describe("host protocol — bootstrap", () => {
  it("resolves the principal and then the Dashboard navigation and Settings together", async () => {
    const { calls, implementation } = stubFetch({
      "/api/v1/dashboard/navigation": () => jsonResponse(navigationPayload),
      // The server authorizes Roles & Access too (ADR 0097 §9); its page has not shipped yet.
      "/api/v1/dashboard/settings": () =>
        jsonResponse({
          access: { ...NO_SETTINGS_ACCESS, assignRoles: true, findAccount: true, roles: true },
          modules: [{ available: true, id: "example", name: "Example" }],
          sections: ["access", "devices"],
        }),
      "/api/v1/principal": () => jsonResponse({ kind: "authenticated", userId: "user-1" }),
      "/api/v1/account": () => jsonResponse(accountPayload),
      "/api/v1/installation/time-zone": () => jsonResponse({ timeZone: "America/Denver" }),
    });

    const bootstrap = await bootstrapHost({ apiBaseUrl, fetch: implementation });

    expect(calls.map((call) => call.url)).toEqual([
      `${apiBaseUrl}/api/v1/principal`,
      `${apiBaseUrl}/api/v1/dashboard/navigation`,
      `${apiBaseUrl}/api/v1/dashboard/settings`,
      `${apiBaseUrl}/api/v1/account`,
      `${apiBaseUrl}/api/v1/installation/time-zone`,
    ]);
    expect(bootstrap.timeZone).toBe("America/Denver");
    expect(bootstrap.account).toEqual(accountPayload);
    expect(bootstrap.principal).toEqual({ kind: "authenticated", userId: "user-1" });
    expect(bootstrap.navigation.groups[0]?.modules[0]?.descriptor).toEqual(exampleDescriptor);
    // Authorized is not available: only the sections this build has pages for are kept, so
    // nothing links to an unshipped page (ADR 0097 §15). Roles & Access shipped with task 19b.
    expect(bootstrap.settings).toEqual({
      access: { ...NO_SETTINGS_ACCESS, assignRoles: true, findAccount: true, roles: true },
      modules: [{ available: true, id: "example", name: "Example" }],
      sections: ["access", "devices"],
      systemUpdate: false,
      updates: 0,
    });
  });

  it("keeps the Dashboard working when Settings cannot be loaded", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { implementation } = stubFetch({
      "/api/v1/dashboard/navigation": () => jsonResponse(navigationPayload),
      "/api/v1/dashboard/settings": () => jsonResponse({ code: "UNAVAILABLE" }, 503),
      "/api/v1/principal": () => jsonResponse({ kind: "authenticated", userId: "user-1" }),
    });

    const bootstrap = await bootstrapHost({ apiBaseUrl, fetch: implementation });

    expect(bootstrap.settings).toBe("unavailable");
    // Nor when the time zone can't be: "couldn't be read" stays apart from "not set" (ADR 0142).
    expect(bootstrap.timeZone).toBeUndefined();
    expect(bootstrap.navigation.groups[0]?.modules[0]?.descriptor).toEqual(exampleDescriptor);
    consoleError.mockRestore();
  });

  it("parses the Settings view strictly", () => {
    // A response without `access`, as an API from before ADR 0097 sends: no view authorized.
    expect(parseDashboardSettings({ modules: [], sections: ["branding", "system"] })).toEqual({
      access: NO_SETTINGS_ACCESS,
      modules: [],
      sections: ["branding", "system"],
      systemUpdate: false,
      updates: 0,
    });
    // The expanded response: every section name is known, and only the shipped ones are kept.
    const everything = {
      assignRoles: true,
      editRoles: true,
      findAccount: true,
      inspect: true,
      manageGrants: true,
      review: true,
      roles: true,
    };
    expect(
      parseDashboardSettings({
        access: everything,
        modules: [],
        sections: [
          "branding",
          "email",
          "accounts",
          "access",
          "devices",
          "navigation",
          "discover",
          "system",
        ],
        systemUpdate: true,
        updates: 2,
      }),
    ).toEqual({
      access: everything,
      modules: [],
      // Every reserved section has its page now (Accounts shipped with task 19c), so none is dropped.
      sections: [
        "branding",
        "email",
        "accounts",
        "access",
        "devices",
        "navigation",
        "discover",
        "system",
      ],
      systemUpdate: true,
      updates: 2,
    });
    for (const malformed of [
      { access: everything, modules: [], sections: [], updates: -1 },
      { access: everything, modules: [], sections: [], updates: "2" },
      { access: everything, modules: [], sections: [], systemUpdate: 1, updates: 2 },
      { access: everything, modules: [], sections: [], systemUpdate: true },
      null,
      { sections: [] },
      { modules: [], sections: ["billing"] },
      { modules: [], sections: ["branding", "branding"] },
      // General joined Branding (ADR 0129): the server lists it no more.
      { modules: [], sections: ["general"] },
      { modules: [], sections: ["accounts", "accounts"] },
      { extra: 1, modules: [], sections: [] },
      { access: null, modules: [], sections: [] },
      { access: { ...everything, roles: "yes" }, modules: [], sections: [] },
      { access: { ...everything, extra: true }, modules: [], sections: [] },
      { access: { assignRoles: true }, modules: [], sections: [] },
      { modules: [{ available: "yes", id: "a", name: "A" }], sections: [] },
      { modules: [{ available: true, id: "", name: "A" }], sections: [] },
      { modules: [{ available: true, id: "a", name: " " }], sections: [] },
      {
        modules: [
          { available: true, id: "a", name: "A" },
          { available: false, id: "a", name: "B" },
        ],
        sections: [],
      },
    ]) {
      expect(() => parseDashboardSettings(malformed), JSON.stringify(malformed)).toThrow(
        HostProtocolError,
      );
    }
  });

  it("never requests navigation for an anonymous viewer", async () => {
    const { calls, implementation } = stubFetch({
      "/api/v1/dashboard/navigation": () => jsonResponse(navigationPayload),
      "/api/v1/principal": () => jsonResponse({ kind: "anonymous" }),
    });

    const bootstrap = await bootstrapHost({ apiBaseUrl, fetch: implementation });

    expect(bootstrap.principal).toEqual({ kind: "anonymous" });
    expect(bootstrap.navigation).toEqual({ groups: [], ungrouped: [] });
    expect(calls.map((call) => call.url)).toEqual([`${apiBaseUrl}/api/v1/principal`]);
  });

  it("sends the platform principal request with credentials too", async () => {
    const { calls, implementation } = stubFetch({
      "/api/v1/principal": () => jsonResponse({ kind: "anonymous" }),
    });

    await loadHostPrincipal({ apiBaseUrl, fetch: implementation });

    expect(calls[0]?.init?.credentials).toBe("include");
  });
});

describe("module UI host context", () => {
  function contextFor(fetchImplementation: typeof fetch, descriptor = exampleDescriptor) {
    return createModuleUiContext({
      config: { apiBaseUrl, fetch: fetchImplementation },
      descriptor,
      principal: { kind: "authenticated", userId: "user-1" },
    });
  }

  function recordingFetch() {
    const calls: Array<{ init: RequestInit | undefined; url: string }> = [];
    const implementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ init, url: String(input) });
      return new Response("[]", { status: 200 });
    });
    return { calls, implementation: implementation as unknown as typeof fetch };
  }

  it("resolves a module-relative path onto the server-produced module API root", async () => {
    const { calls, implementation } = recordingFetch();

    await contextFor(implementation).api.request("records");

    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/modules/example/records`);
  });

  it("normalizes a leading slash and preserves query strings and nested paths", async () => {
    const { calls, implementation } = recordingFetch();
    const api = contextFor(implementation).api;

    await api.request("/records");
    await api.request("records?since=2026-01-01&limit=10");
    await api.request("records/abc/comments");
    await api.request("");

    expect(calls.map((call) => call.url)).toEqual([
      `${apiBaseUrl}/api/v1/modules/example/records`,
      `${apiBaseUrl}/api/v1/modules/example/records?since=2026-01-01&limit=10`,
      `${apiBaseUrl}/api/v1/modules/example/records/abc/comments`,
      `${apiBaseUrl}/api/v1/modules/example`,
    ]);
  });

  it("forwards the module's own RequestInit and imposes credentials", async () => {
    const { calls, implementation } = recordingFetch();

    await contextFor(implementation).api.request("records", {
      body: JSON.stringify({ value: "one" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(calls[0]?.init).toMatchObject({
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    });
  });

  it("reports only 401/403 to the host while returning the module's original response", async () => {
    const statuses = [401, 403, 404, 200];
    const onAuthorizationResponse = vi.fn();
    const implementation = vi.fn(async () => {
      const status = statuses.shift();
      if (status === undefined) {
        throw new Error("unexpected request");
      }
      return new Response("module response", { status });
    }) as unknown as typeof fetch;
    const context = createModuleUiContext({
      config: { apiBaseUrl, fetch: implementation },
      descriptor: exampleDescriptor,
      onAuthorizationResponse,
      principal: { kind: "authenticated", userId: "user-1" },
    });

    const responses = await Promise.all([
      context.api.request("one"),
      context.api.request("two"),
      context.api.request("three"),
      context.api.request("four"),
    ]);

    expect(responses.map((response) => response.status)).toEqual([401, 403, 404, 200]);
    expect(onAuthorizationResponse.mock.calls).toEqual([[401], [403]]);
  });

  it("refuses to address anything outside the module's own API", async () => {
    const { calls, implementation } = recordingFetch();
    const api = contextFor(implementation).api;

    const escapes = [
      "../calendar/records",
      "records/../../calendar/records",
      "/../../v1/grants",
      "https://evil.example.test/steal",
      "//evil.example.test/steal",
      "HTTPS://evil.example.test/steal",
      "javascript:alert(1)",
    ];
    for (const path of escapes) {
      await expect(api.request(path), path).rejects.toMatchObject({
        code: "MODULE_API_PATH_INVALID",
      });
    }
    // Not one of them reached the network.
    expect(calls).toEqual([]);
  });

  it("gives each module only its own API root", async () => {
    const { calls, implementation } = recordingFetch();
    const calendar: HostModuleUiDescriptor = {
      contributions: [],
      apiBaseUrl: "/api/v1/modules/calendar",
      displayPageUrl: undefined,
      id: "calendar",
      permissionScopes: {},
      permissions: [],
      realtimeBaseUrl: "/api/v1/module-realtime/calendar",
      uiUrl: "/api/v1/module-ui/calendar/2.0.0",
      version: "2.0.0",
    };

    await contextFor(implementation).api.request("records");
    await contextFor(implementation, calendar).api.request("events");

    expect(calls.map((call) => call.url)).toEqual([
      `${apiBaseUrl}/api/v1/modules/example/records`,
      `${apiBaseUrl}/api/v1/modules/calendar/events`,
    ]);
  });

  it("reads scoped holdings when the server sends them, and none when an older server does not", () => {
    const base = inventoryPayload.modules[0] as Record<string, unknown>;
    const scoped = parseDashboardNavigation(
      navigationWithModule({
        ...base,
        permissionScopes: { "example.notes.read": ["example.board:1", "example.board:2"] },
      }),
    );
    const older = { ...base };
    delete older.permissionScopes;
    const legacy = parseDashboardNavigation(navigationWithModule(older));
    expect(scoped.ungrouped[0]?.descriptor.permissionScopes).toEqual({
      "example.notes.read": ["example.board:1", "example.board:2"],
    });
    expect(legacy.ungrouped[0]?.descriptor.permissionScopes).toEqual({});
  });

  it("answers permissions.scopes as everywhere, the scopes it is held at, or nowhere (ADR 0094 §6)", () => {
    const { implementation } = recordingFetch();
    const permissions = contextFor(implementation, {
      ...exampleDescriptor,
      permissionScopes: { "example.notes.read": ["example.board:1"] },
    }).permissions;
    expect(permissions.scopes?.("example.records.read")).toBe("all");
    expect(permissions.scopes?.("example.notes.read")).toEqual(["example.board:1"]);
    expect(permissions.has("example.notes.read")).toBe(false);
    expect(permissions.scopes?.("example.records.write")).toEqual([]);
    // An inherited name is not a holding.
    expect(permissions.scopes?.("toString")).toEqual([]);
  });

  it("builds permission hints from the server's granted set, never a default of true", () => {
    const { implementation } = recordingFetch();

    const granted = contextFor(implementation).permissions;
    const none = contextFor(implementation, { ...exampleDescriptor, permissions: [] }).permissions;

    expect(granted.has("example.records.read")).toBe(true);
    expect(granted.has("example.records.write")).toBe(false);
    // A module the viewer holds nothing for gets a hint set that answers false to everything.
    expect(none.has("example.records.read")).toBe(false);
    expect(none.has("core.authorization.grants.manage")).toBe(false);
  });

  it("exposes the host-owned display page at the API origin in split-origin deployments", () => {
    const { implementation } = recordingFetch();
    const context = createModuleUiContext({
      config: { apiBaseUrl: "https://api.example.test", fetch: implementation },
      descriptor: exampleDescriptor,
      principal: { kind: "authenticated", userId: "user-1" },
    });

    expect(context.display?.url).toBe("https://api.example.test/display/example");
  });

  it("exposes exactly the seven contract members and the browser principal", () => {
    const { implementation } = recordingFetch();

    const context = contextFor(implementation);

    expect(Object.keys(context).sort()).toEqual([
      "api",
      "contributions",
      "display",
      "moduleId",
      "permissions",
      "principal",
      "realtime",
    ]);
    expect(context.moduleId).toBe("example");
    // Navigation comes only from a host with addressable pages (ADR 0063). Without it the member is
    // omitted, so the context is exactly the shape it was before navigation existed.
    expect("navigation" in context).toBe(false);
    expect(context.principal).toEqual({ kind: "authenticated", userId: "user-1" });
  });

  it("resolves the artifact URL from the descriptor the server produced", () => {
    expect(moduleUiSourceUrl({ apiBaseUrl }, exampleDescriptor)).toBe(
      `${apiBaseUrl}/api/v1/module-ui/example/0.1.0`,
    );
    // Same descriptor, a different deployment origin: the shell composes, it never authors.
    expect(moduleUiSourceUrl({ apiBaseUrl: "http://127.0.0.1:3000" }, exampleDescriptor)).toBe(
      "http://127.0.0.1:3000/api/v1/module-ui/example/0.1.0",
    );
  });
});

describe("host protocol — the signed-in person's account (ADR 0062)", () => {
  it("reads the account strictly: exactly name, email, and two known preferences", () => {
    expect(parseHostAccount(accountPayload)).toEqual(accountPayload);
    for (const payload of [
      null,
      {},
      { ...accountPayload, image: "https://tracker.example.test/me.png" },
      { ...accountPayload, userId: "user-1" },
      { ...accountPayload, email: "" },
      { ...accountPayload, email: 1 },
      { ...accountPayload, name: null },
      { ...accountPayload, preferences: { appearance: "sepia", motion: "reduce" } },
      { ...accountPayload, preferences: { appearance: "dark", motion: "none" } },
      { ...accountPayload, preferences: { appearance: "dark" } },
      { ...accountPayload, preferences: { appearance: "dark", motion: "allow", radius: "lg" } },
    ]) {
      expect(() => parseHostAccount(payload), JSON.stringify(payload)).toThrowError(
        expect.objectContaining({ code: "HOST_RESPONSE_INVALID" }),
      );
    }
  });

  it.each([
    ["system", "system"],
    ["light", "reduce"],
    ["dark", "allow"],
  ] as const)("accepts appearance %s with motion %s", (appearance, motion) => {
    expect(parseHostAccountPreferences({ appearance, motion })).toEqual({ appearance, motion });
  });

  it("loads the account from its one platform path, with credentials, naming nobody", async () => {
    const { calls, implementation } = stubFetch({
      "/api/v1/account": () => jsonResponse(accountPayload),
    });

    expect(await loadHostAccount({ apiBaseUrl, fetch: implementation })).toEqual(accountPayload);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/account`);
    expect(calls[0]?.init?.credentials).toBe("include");
  });

  it("saves a change with one credentialed PATCH of exactly the change, and returns the server's answer", async () => {
    const { calls, implementation } = stubFetch({
      "/api/v1/account/preferences": () => jsonResponse({ appearance: "light", motion: "reduce" }),
    });

    const saved = await saveHostAccountPreferences(
      { apiBaseUrl, fetch: implementation },
      { appearance: "light" },
    );

    expect(saved).toEqual({ appearance: "light", motion: "reduce" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${apiBaseUrl}/api/v1/account/preferences`);
    expect(calls[0]?.init?.method).toBe("PATCH");
    expect(calls[0]?.init?.credentials).toBe("include");
    expect(calls[0]?.init?.redirect).toBe("error");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ appearance: "light" });
  });

  it("reports a refused save as signed out, and a failed one as unreachable", async () => {
    for (const [status, code] of [
      [403, "HOST_UNAUTHENTICATED"],
      [503, "HOST_REQUEST_FAILED"],
      [400, "HOST_REQUEST_FAILED"],
    ] as const) {
      const { implementation } = stubFetch({
        "/api/v1/account/preferences": () => jsonResponse({ code: "X" }, status),
      });
      await expect(
        saveHostAccountPreferences({ apiBaseUrl, fetch: implementation }, { motion: "allow" }),
      ).rejects.toMatchObject({ code });
    }
  });

  it("keeps the Dashboard working when the account cannot be loaded", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { implementation } = stubFetch({
      "/api/v1/account": () => jsonResponse({ code: "ACCOUNT_READ_FAILED" }, 503),
      "/api/v1/dashboard/navigation": () => jsonResponse(navigationPayload),
      "/api/v1/dashboard/settings": () => jsonResponse({ modules: [], sections: [] }),
      "/api/v1/principal": () => jsonResponse({ kind: "authenticated", userId: "user-1" }),
    });

    const bootstrap = await bootstrapHost({ apiBaseUrl, fetch: implementation });

    expect(bootstrap.account).toBe("unavailable");
    expect(bootstrap.navigation.groups[0]?.modules[0]?.descriptor).toEqual(exampleDescriptor);
    consoleError.mockRestore();
  });

  it("never asks for an account on behalf of an anonymous viewer", async () => {
    const { calls, implementation } = stubFetch({
      "/api/v1/principal": () => jsonResponse({ kind: "anonymous" }),
    });

    const bootstrap = await bootstrapHost({ apiBaseUrl, fetch: implementation });

    expect(bootstrap.account).toBe("unavailable");
    expect(calls.map((call) => call.url)).toEqual([`${apiBaseUrl}/api/v1/principal`]);
  });
});

describe("host protocol — devices and rooms (ADR 0138)", () => {
  const deviceId = "0e7f4f0a-8c1e-4f0e-9b7e-2a5b1c3d4e5f";
  const roomId = "9f1f0c52-3d1b-4b52-8f5e-6d0c5f0f7a11";
  const room = { id: roomId, name: "Foyer" };
  const device = {
    createdAt: "2026-10-01T09:00:00.000Z",
    id: deviceId,
    kind: "screen",
    lastSeenAt: "2026-10-15T09:00:00.000Z",
    name: "Foyer TV",
    needsNewName: false,
    permissions: ["signage.display"],
    revoked: false,
    roomId,
  };
  const listing = (devices: unknown, rooms: unknown = [room]) =>
    listHostDevices({
      apiBaseUrl,
      fetch: stubFetch({ "/api/v1/devices": () => jsonResponse({ devices, rooms }) })
        .implementation,
    });

  it("reads every device with its room, and the rooms in the server's order", async () => {
    const other = { id: deviceId, name: "Sanctuary" };
    expect(await listing([device], [other, room])).toEqual({
      devices: [
        {
          id: deviceId,
          kind: "screen",
          lastSeenAt: new Date("2026-10-15T09:00:00.000Z"),
          name: "Foyer TV",
          needsNewName: false,
          pairedAt: new Date("2026-10-01T09:00:00.000Z"),
          permissions: ["signage.display"],
          revoked: false,
          roomId,
        },
      ],
      rooms: [other, room],
    });
  });

  it("puts a device whose room is gone in none", async () => {
    expect((await listing([device], [])).devices[0]?.roomId).toBeUndefined();
    expect((await listing([{ ...device, roomId: null }])).devices[0]?.roomId).toBeUndefined();
  });

  it("refuses a list it does not understand rather than showing half of it", async () => {
    for (const entry of [
      null,
      "device",
      { ...device, id: "" },
      { ...device, name: undefined },
      { ...device, kind: "projector" },
      { ...device, permissions: "signage.display" },
      { ...device, roomId: 4 },
    ]) {
      await expect(listing([entry]), JSON.stringify(entry)).rejects.toMatchObject({
        code: "HOST_RESPONSE_INVALID",
      });
    }
    for (const rooms of [null, {}, [null], [{ id: roomId }]]) {
      await expect(listing([], rooms), JSON.stringify(rooms)).rejects.toMatchObject({
        code: "HOST_RESPONSE_INVALID",
      });
    }
  });

  const answering = (path: string, answer: () => Response) => {
    const { calls, implementation } = stubFetch({ [path]: answer });
    return { calls, config: { apiBaseUrl, fetch: implementation } };
  };
  const refused = (path: string, status: number, code: string) =>
    answering(path, () => jsonResponse({ code }, status)).config;

  it("sends each change once, credentialed, as exactly what was asked", async () => {
    const device = `/api/v1/devices/${deviceId}`;
    const rooms = `/api/v1/rooms/${roomId}`;
    const empty = () => new Response(null, { status: 204 });
    const cases: readonly [
      string,
      () => Response,
      (config: { apiBaseUrl: string; fetch: typeof fetch }) => Promise<unknown>,
      string,
      unknown,
      unknown,
    ][] = [
      [
        `${device}/name`,
        () => jsonResponse({ name: "Hall" }),
        (c) => renameHostDevice(c, deviceId, "Hall"),
        "PUT",
        { name: "Hall" },
        "Hall",
      ],
      [
        `${device}/room`,
        () => jsonResponse({ roomId }),
        (c) => moveHostDevice(c, deviceId, roomId),
        "PUT",
        { roomId },
        undefined,
      ],
      [
        `${device}/room`,
        () => jsonResponse({ roomId: null }),
        (c) => moveHostDevice(c, deviceId, undefined),
        "PUT",
        { roomId: null },
        undefined,
      ],
      [
        "/api/v1/rooms",
        () => jsonResponse({ room }, 201),
        (c) => createHostRoom(c, "Foyer"),
        "POST",
        { name: "Foyer" },
        room,
      ],
      [
        `${rooms}/name`,
        () => jsonResponse({ name: "Lobby" }),
        (c) => renameHostRoom(c, roomId, "Lobby"),
        "PUT",
        { name: "Lobby" },
        "Lobby",
      ],
      [
        "/api/v1/rooms/order",
        empty,
        (c) => orderHostRooms(c, [roomId]),
        "PUT",
        { roomIds: [roomId] },
        undefined,
      ],
      [`${rooms}/archive`, empty, (c) => archiveHostRoom(c, roomId), "POST", {}, undefined],
      [
        "/api/v1/device-pairing/approvals",
        () => jsonResponse({ moduleId: null, permissionId: null }),
        (c) =>
          approveDevicePairing(c, {
            code: "123456",
            deviceName: "Hall",
            moduleId: undefined,
            roomId,
          }),
        "POST",
        { code: "123456", deviceName: "Hall", roomId },
        undefined,
      ],
    ];
    for (const [path, answer, ask, method, body, result] of cases) {
      const { calls, config } = answering(path, answer);
      expect(await ask(config), path).toEqual(result);
      expect(calls, path).toHaveLength(1);
      expect(calls[0]?.init).toMatchObject({
        body: JSON.stringify(body),
        credentials: "include",
        method,
        redirect: "error",
      });
    }
  });

  it("tells each refusal a person can act on apart from every other failure", async () => {
    const name = `/api/v1/devices/${deviceId}/name`;
    const move = `/api/v1/devices/${deviceId}/room`;
    const cases: readonly [Promise<unknown>, string][] = [
      [
        renameHostDevice(refused(name, 409, "DEVICE_NAME_TAKEN"), deviceId, "Hall"),
        "DEVICE_NAME_TAKEN",
      ],
      [renameHostDevice(refused(name, 404, "NOT_FOUND"), deviceId, "Hall"), "DEVICE_NOT_FOUND"],
      [
        renameHostDevice(refused(name, 403, "AUTHORIZATION_DENIED"), deviceId, "Hall"),
        "HOST_ACCESS_DENIED",
      ],
      [
        renameHostDevice(refused(name, 503, "DEVICE_LOOKUP_UNAVAILABLE"), deviceId, "Hall"),
        "HOST_REQUEST_FAILED",
      ],
      [
        renameHostDevice(refused(name, 409, "constructor"), deviceId, "Hall"),
        "HOST_REQUEST_FAILED",
      ],
      [moveHostDevice(refused(move, 409, "ROOM_NOT_FOUND"), deviceId, roomId), "ROOMS_CHANGED"],
      [
        createHostRoom(refused("/api/v1/rooms", 409, "ROOM_NAME_TAKEN"), "Foyer"),
        "ROOM_NAME_TAKEN",
      ],
      [
        createHostRoom(refused("/api/v1/rooms", 409, "ROOM_LIMIT_REACHED"), "Foyer"),
        "ROOM_LIMIT_REACHED",
      ],
      [
        orderHostRooms(refused("/api/v1/rooms/order", 409, "ROOM_ORDER_STALE"), [roomId]),
        "ROOMS_CHANGED",
      ],
      [
        archiveHostRoom(refused(`/api/v1/rooms/${roomId}/archive`, 404, "NOT_FOUND"), roomId),
        "ROOMS_CHANGED",
      ],
    ];
    for (const [asked, code] of cases) {
      await expect(asked, code).rejects.toMatchObject({ code });
    }
  });
});
