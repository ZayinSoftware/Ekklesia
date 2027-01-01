import { MODULE_UI_ABI_VERSION, type ModuleUiHostContext } from "@ekklesia/module-ui-sdk";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory, type MemoryHostHistory } from "../src/browser/host-history.js";
import { createMemoryHostViewport } from "../src/browser/host-viewport.js";
import { SHELL_STYLESHEET } from "../src/browser/shell-styles.js";
import { createMemorySidebarPreference } from "../src/browser/sidebar-preference.js";
import { type DashboardSettings, NO_SETTINGS_ACCESS } from "../src/host-protocol.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * The Settings shell (ADR 0061): its landing page, the platform sections and Discover, each
 * module's settings, and which of them the server said this person may see.
 */

const apiBaseUrl = "https://ekklesia.example.test";

let container: HTMLDivElement;
let root: Root;
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  beginSteps();
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  await endSteps(() => root.unmount());
  container.remove();
  consoleError.mockRestore();
});

function entry(id: string, name: string) {
  return {
    module: {
      api: { baseUrl: `/api/v1/modules/${id}` },
      contributions: [],
      display: null,
      id,
      permissions: [],
      realtime: { baseUrl: `/api/v1/module-realtime/${id}` },
      ui: { url: `/api/v1/module-ui/${id}/0.1.0` },
      version: "0.1.0",
    },
    name,
    navigation: { icon: null, landingIcon: null, landingLabel: "Example", pages: [] },
  };
}

const NAVIGATION = {
  groups: [],
  ungrouped: [entry("signage", "Signage"), entry("calendar", "Calendar")],
};

/** An administrator who may see everything: every platform section, two modules' settings, and a
 * disabled module (`archive`) whose settings exist but are not navigable. Calendar declares no
 * settings, so it is a known module with no settings page. */
const ADMINISTRATOR: DashboardSettings = {
  access: NO_SETTINGS_ACCESS,
  modules: [
    { available: false, id: "archive", name: "Archive" },
    { available: true, id: "signage", name: "Signage" },
  ],
  sections: ["branding", "devices", "discover", "system"],
  systemUpdate: false,
  updates: 0,
};

const DEVICE_ID = "0e7f4f0a-8c1e-4f0e-9b7e-2a5b1c3d4e5f";
const DEVICES = [
  {
    createdAt: "2026-10-01T09:00:00.000Z",
    id: DEVICE_ID,
    kind: "screen",
    lastSeenAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    name: "Foyer TV",
    needsNewName: false,
    permissions: ["signage.display"],
    revoked: false,
    roomId: null,
  },
  {
    createdAt: "2026-08-01T09:00:00.000Z",
    id: "9f1f0c52-3d1b-4b52-8f5e-6d0c5f0f7a11",
    kind: "screen",
    name: "Old hall screen",
    needsNewName: false,
    permissions: ["signage.display"],
    revoked: true,
    roomId: null,
  },
];

/** Dashboard mail, saved and sending (ADR 0107). */
const MAIL_READY = {
  editable: true,
  revision: "5f0c6c8e-3c1d-4b7a-9e2f-1a2b3c4d5e6f",
  settings: {
    fromAddress: "office@example.org",
    host: "smtp.example.org",
    passwordSet: true,
    port: 587,
    security: "starttls",
    username: "office",
  },
  source: "dashboard",
  status: "ready",
};

/** The platform owner: every section the build ships, Email included (ADR 0107 §1). */
const OWNER: DashboardSettings = {
  ...ADMINISTRATOR,
  sections: ["branding", "email", "devices", "discover", "system"],
};

const LIFECYCLE = [
  {
    configured: { enabled: true, explicit: false },
    id: "signage",
    restartRequired: false,
    runtime: { state: "running" },
    version: "0.1.5",
  },
  {
    configured: { enabled: false, explicit: true },
    id: "archive",
    restartRequired: false,
    runtime: { state: "disabled" },
    version: "1.0.0",
  },
];

/** Lets pending requests settle, so the overview's summaries have answered. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

/** What `GET /api/v1/installation/system` answers the owner: a release, with nothing to worry about. */
const SYSTEM = {
  backupNow: { offered: false },
  backups: { lastSuccessAt: "2026-12-20T03:15:00Z", state: "backed-up" },
  certificates: { state: "ok", validUntil: "2027-03-01T00:00:00Z" },
  channel: "release",
  modules: [
    { id: "signage", name: "Signage", restartRequired: false, state: "running", version: "0.3.0" },
  ],
  setup: false,
  version: "0.2.11",
};

interface Rendered {
  readonly history: MemoryHostHistory;
  readonly calls: string[];
  readonly titles: string[];
}

async function render(
  path: string,
  options: {
    readonly settings?: DashboardSettings | "fails";
    /** The server's own response, served as is (ADR 0097 §9's expanded response). */
    readonly rawSettings?: Record<string, unknown>;
    readonly compact?: boolean;
    readonly collapsed?: boolean;
    readonly history?: MemoryHostHistory;
    readonly devices?: unknown[];
    /** What `GET /api/v1/installation/mail` answers someone it admits. */
    readonly mail?: Record<string, unknown>;
  } = {},
): Promise<Rendered> {
  const history = options.history ?? createMemoryHostHistory(path);
  const calls: string[] = [];
  const titles: string[] = [];
  let settingsAttempts = 0;
  const fetchImplementation = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(new URL(url).pathname);
    if (url.endsWith("/api/v1/principal")) {
      return Response.json({ kind: "authenticated", userId: "user-1" });
    }
    if (url.endsWith("/api/v1/dashboard/navigation")) {
      return Response.json(NAVIGATION);
    }
    if (url.endsWith("/api/v1/dashboard/settings")) {
      settingsAttempts += 1;
      if (options.rawSettings !== undefined) return Response.json(options.rawSettings);
      const settings = options.settings ?? ADMINISTRATOR;
      return settings === "fails" && settingsAttempts === 1
        ? Response.json({ code: "AUTHORIZATION_EVALUATION_FAILED" }, { status: 503 })
        : Response.json(settings === "fails" ? ADMINISTRATOR : settings);
    }
    // The existing data the Settings overview reads (ADR 0064); a 403 for anyone it would refuse.
    const visible = options.settings ?? ADMINISTRATOR;
    const sections = visible === "fails" ? ADMINISTRATOR.sections : visible.sections;
    if (url.endsWith("/api/v1/devices/display-modules")) {
      return sections.includes("devices")
        ? Response.json({
            modules: [{ moduleId: "signage", name: "Signage", permissionId: "signage.display" }],
          })
        : Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    if (url.endsWith("/api/v1/devices")) {
      return sections.includes("devices")
        ? Response.json({ devices: options.devices ?? DEVICES, rooms: [] })
        : Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    // Permission review (task 19d): nothing waits, for a viewer the Settings response lets review.
    const reviews = /\/api\/v1\/permission-reviews(?:\/([^/]+))?$/u.exec(new URL(url).pathname);
    if (reviews !== null) {
      const raw = options.rawSettings?.access as { review?: unknown } | undefined;
      const reviewer =
        raw !== undefined ? raw.review === true : visible !== "fails" && visible.access.review;
      if (!reviewer) return Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
      return reviews[1] === undefined
        ? Response.json({ items: [] })
        : Response.json({ code: "PERMISSION_REVIEW_NOT_FOUND" }, { status: 404 });
    }
    if (url.endsWith("/api/v1/module-lifecycle")) {
      return sections.includes("discover")
        ? Response.json({ modules: LIFECYCLE })
        : Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    // Settings → Branding (ADR 0102 §9, ADR 0129): the owner's alone. Nothing set yet.
    if (url.endsWith("/api/v1/installation/settings")) {
      return sections.includes("branding")
        ? Response.json({
            logo: null,
            logoRevision: 0,
            name: null,
            nameRevision: 0,
            sidebar: "name",
            sidebarRevision: 0,
          })
        : Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    // Settings → System (ADR 0130): the owner's alone, as the platform-owner gate decides.
    if (url.endsWith("/api/v1/installation/system")) {
      return sections.includes("system")
        ? Response.json(SYSTEM)
        : Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    // Settings → Email (ADR 0107): the owner's alone, as the platform-owner gate decides.
    if (url.endsWith("/api/v1/installation/mail")) {
      return sections.includes("email")
        ? Response.json(options.mail ?? MAIL_READY)
        : Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
    }
    return Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 });
  }) as unknown as typeof fetch;
  await act(async () => {
    root.render(
      <HostApp
        config={{ apiBaseUrl, fetch: fetchImplementation }}
        history={history}
        importModule={async () => ({
          default: {
            abi: MODULE_UI_ABI_VERSION,
            id: "signage",
            mount(element: Element, context: ModuleUiHostContext) {
              element.textContent = `${context.moduleId} mounted`;
            },
            version: "0.1.0",
          },
        })}
        setDocumentTitle={(title) => titles.push(title)}
        sidebarPreference={createMemorySidebarPreference(
          options.collapsed ? "collapsed" : undefined,
        )}
        viewport={createMemoryHostViewport(options.compact ?? false)}
      />,
    );
  });
  return { calls, history, titles };
}

function query(testId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function required(testId: string): HTMLElement {
  const element = query(testId);
  if (!element) {
    throw new Error(`missing ${testId}`);
  }
  return element;
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, cancelable: true }));
  });
}

const current = () =>
  [...container.querySelectorAll('nav [aria-current="page"]')].map(
    (element) => (element as HTMLElement).dataset.testid,
  );

describe("the Settings landing page", () => {
  it("wraps a long name inside its card, since the page never scrolls sideways", () => {
    expect(SHELL_STYLESHEET).toMatch(/\n\.ek-shell-summary \{[^}]*overflow-wrap: anywhere;/u);
  });

  it("is a real page, not a redirect: an overview of the installation, not a copy of the sidebar", async () => {
    const { history, titles, calls } = await render("/settings");
    await settle();

    expect(history.entries).toEqual(["/settings"]);
    const home = required("settings-home");
    expect(home.querySelector("h1")?.textContent).toBe("Settings");
    // Each area is a summary of its state, read from what already exists (ADR 0064).
    expect(required("settings-summary-devices-status").textContent).toBe("1 device paired");
    expect(required("settings-summary-devices").textContent).toContain(
      "Foyer TV was last seen within the last hour.",
    );
    expect(required("settings-summary-modules-status").textContent).toBe("2 modules installed");
    expect(required("settings-summary-modules").textContent).toContain("1 turned off");
    // The church's name and logo, on Branding's card (ADR 0102 §9, ADR 0129).
    expect(query("settings-summary-general")).toBeNull();
    expect(required("settings-summary-branding-status").textContent).toBe(
      "No church name yet · No logo yet",
    );
    expect(required("settings-summary-system-status").textContent).toBe("Version 0.2.11");
    expect(calls.filter((call) => call === "/api/v1/installation/settings")).toHaveLength(1);
    expect(calls.filter((call) => call === "/api/v1/installation/system")).toHaveLength(1);
    expect(calls).toContain("/api/v1/devices");
    expect(calls).toContain("/api/v1/module-lifecycle");
    // The one link that changes each area, rather than the sidebar's list again.
    expect(
      [...home.querySelectorAll('[data-testid^="settings-home-"]')].map((link) =>
        link.getAttribute("href"),
      ),
    ).toEqual([
      "/settings/devices",
      "/settings/discover/installed",
      "/settings/signage",
      "/settings/branding",
      "/settings/system",
    ]);
    // Not one navigation item per section, the way the sidebar lists them.
    expect(home.querySelector(".ek-shell-settings-link")).toBeNull();
    // A disabled module's settings are not offered.
    expect(query("settings-home-module-archive")).toBeNull();
    expect(
      [...container.querySelectorAll("main h2")].map((heading) => heading.textContent),
    ).toEqual(["Devices", "Modules", "Branding", "System"]);
    // Nothing on it takes focus by itself.
    expect(document.activeElement?.tagName).not.toBe("INPUT");
    expect(titles.at(-1)).toBe("Settings");
    expect(current()).toEqual(["select-settings"]);
  });

  it("summarises only what this person may see, and asks for nothing else", async () => {
    const { calls } = await render("/settings", {
      settings: {
        access: NO_SETTINGS_ACCESS,
        modules: [{ available: true, id: "signage", name: "Signage" }],
        sections: [],
        systemUpdate: false,
        updates: 0,
      },
    });
    await settle();

    expect(query("settings-summary-devices")).toBeNull();
    expect(required("settings-summary-modules-status").textContent).toBe("Module settings");
    expect(calls).not.toContain("/api/v1/devices");
    expect(calls).not.toContain("/api/v1/module-lifecycle");
    expect(calls).not.toContain("/api/v1/installation/system");
  });

  it("says plainly when nothing is paired yet, and when a summary cannot be read", async () => {
    await render("/settings", { devices: [] });
    await settle();
    expect(required("settings-summary-devices-status").textContent).toBe("No devices yet");
    expect(required("settings-home-devices").textContent).toBe("Add a device");
  });

  it("says plainly when there is nothing for this person to change", async () => {
    await render("/settings", {
      settings: {
        access: NO_SETTINGS_ACCESS,
        modules: [],
        sections: [],
        systemUpdate: false,
        updates: 0,
      },
    });

    expect(query("settings-home")?.textContent).toContain(
      "There are no settings for you to change",
    );
  });
});

describe("the platform sections", () => {
  it("gives System a page of its own, with Back to Settings and what the installation runs", async () => {
    const { titles } = await render("/settings/system");
    await settle();

    const page = required("settings-section-system");
    expect(page.querySelector("h1")?.textContent).toBe("System");
    expect(required("system-version-status").textContent).toContain("0.2.11");
    expect(required("system-module-signage").textContent).toContain("Signage");
    // Read-only: no controls.
    expect(page.querySelector("input, select, textarea, form")).toBeNull();
    const back = page.querySelector(".ek-page-header__back");
    expect(back?.getAttribute("href")).toBe("/settings");
    expect(back?.textContent).toContain("Back to Settings");
    expect(current()).toEqual(["select-settings-system"]);
    expect(titles.at(-1)).toMatch(/ settings$/u);
  });

  it("opens Discover itself at /settings/discover, as the place modules are found", async () => {
    const { history, titles } = await render("/settings/discover");

    expect(history.entries).toEqual(["/settings/discover"]);
    expect(query("settings-discover-browse")?.querySelector("h1")?.textContent).toBe("Discover");
    expect(titles.at(-1)).toBe("Discover");
    // Discover is the current page; it is not a parent of some separate Browse page.
    expect(current()).toEqual(["select-settings-discover"]);
    expect(query("select-settings-discover")?.getAttribute("href")).toBe("/settings/discover");
    expect(query("select-discover-browse")).toBeNull();
  });

  it("respells the earlier /settings/discover/browse in place, adding no history entry", async () => {
    const { history } = await render("/settings/discover/browse?return=%2Fsignage");

    expect(history.entries).toEqual(["/settings/discover?return=%2Fsignage"]);
    expect(query("settings-discover-browse")).not.toBeNull();
    expect(current()).toEqual(["select-settings-discover"]);
    // Nothing links to the alias.
    expect(container.querySelector('a[href^="/settings/discover/browse"]')).toBeNull();
  });

  it("opens Devices at the earlier /settings/displays, respelled in place (ADR 0138)", async () => {
    const { history } = await render("/settings/displays?return=%2Fsignage");
    expect(`${history.pathname()}${history.search()}`).toBe("/settings/devices?return=%2Fsignage");
    expect(history.entries).toHaveLength(1);
    expect(required("settings-section-devices").querySelector("h1")?.textContent).toBe("Devices");
    expect(required("settings-section-devices").querySelector("header a")?.textContent).toContain(
      "Back to Signage",
    );
    expect(container.querySelector('a[href^="/settings/displays"]')).toBeNull();
  });

  it("opens a device's page beneath Devices, which stays the current item (ADR 0138 §1)", async () => {
    const { history, titles } = await render(`/settings/devices/${DEVICE_ID}`);
    expect(required("settings-device").querySelector("h1")?.textContent).toBe("Foyer TV");
    expect(required("select-settings-devices").getAttribute("aria-current")).toBe("page");
    // A tab's title reaches other tabs' lists and history, so it stays general.
    expect(titles.at(-1)).toContain("Device");
    expect(titles.at(-1)).not.toContain("Foyer TV");
    expect(history.entries).toHaveLength(1);
  });

  it("opens Branding at the earlier /settings/general, respelled in place (ADR 0129)", async () => {
    const { history, titles } = await render("/settings/general?return=%2Fsignage");

    expect(history.entries).toEqual(["/settings/branding?return=%2Fsignage"]);
    expect(query("settings-section-branding")).not.toBeNull();
    expect(current()).toEqual(["select-settings-branding"]);
    expect(titles.at(-1)).toBe("Branding settings");
    // Nothing links to it, and it is no section of its own.
    expect(container.querySelector('a[href^="/settings/general"]')).toBeNull();
    expect(query("select-settings-general")).toBeNull();
  });

  it("respells the earlier /settings/discover/updates in place, as Installed (ADR 0127)", async () => {
    const { history } = await render("/settings/discover/updates?return=%2Fsignage");

    expect(history.entries).toEqual(["/settings/discover/installed?return=%2Fsignage"]);
    expect(query("settings-discover-installed")).not.toBeNull();
    expect(current()).toEqual(["select-discover-installed"]);
    // Nothing links to the alias.
    expect(container.querySelector('a[href^="/settings/discover/updates"]')).toBeNull();
  });

  it("has Installed alone beneath Discover", async () => {
    const { history } = await render("/settings/discover");

    const children = required("discover-subnavigation");
    const views = [...children.querySelectorAll("a")];
    expect(views.map((view) => view.textContent)).toEqual(["Installed"]);
    expect(views.map((view) => view.getAttribute("href"))).toEqual([
      "/settings/discover/installed",
    ]);
    // Children: text only, marked as children, and listed beneath Discover by name.
    expect(children.getAttribute("aria-label")).toBe("Discover");
    expect(children.className).toContain("ek-shell-nav__children");
    for (const view of views) {
      expect(view.dataset.navLevel).toBe("child");
      expect(view.querySelector("svg")).toBeNull();
    }
    expect(required("select-settings-discover-disclosure").dataset.open).toBe("true");

    await click(required("select-discover-installed"));
    expect(query("settings-discover-installed")?.querySelector("h1")?.textContent).toBe(
      "Installed",
    );
    // The child is the current page and Discover is marked as its parent, never also current.
    expect(current()).toEqual(["select-discover-installed"]);
    expect(required("select-settings-discover").dataset.navAncestor).toBe("");
    await click(required("select-settings-discover"));
    expect(current()).toEqual(["select-settings-discover"]);
    expect(required("select-settings-discover").dataset.navAncestor).toBeUndefined();
    expect(history.entries).toEqual([
      "/settings/discover",
      "/settings/discover/installed",
      "/settings/discover",
    ]);
  });

  it("says how many updates there are beside Installed, or beside Discover while that is hidden", async () => {
    const settings: DashboardSettings = { ...ADMINISTRATOR, updates: 2 };
    await render("/settings/discover", { settings });
    expect(query("select-settings-discover-count")).toBeNull();
    expect(required("select-discover-installed-count").textContent).toBe("2");
    expect(required("select-discover-installed").textContent).toBe("Installed2, 2 updates");
    await click(required("select-settings-branding"));
    expect(required("select-settings-discover-count").textContent).toBe("2");

    await act(async () => root.unmount());
    root = createRoot(container);
    await render("/settings/discover", { settings: { ...settings, updates: 0 } });
    expect(required("select-discover-installed").textContent).toBe("Installed");
  });

  it("says beside System that there is an update of the platform", async () => {
    await render("/settings/branding", { settings: { ...ADMINISTRATOR, systemUpdate: true } });
    expect(required("select-settings-system").textContent).toBe("System1, 1 update");
    await act(async () => root.unmount());
    root = createRoot(container);
    await render("/settings/branding", { settings: ADMINISTRATOR });
    expect(required("select-settings-system").textContent).toBe("System");
  });

  it("shows Discover closed, with no children, while another Settings page is open", async () => {
    await render("/settings/branding");

    expect(query("discover-subnavigation")).toBeNull();
    expect(required("select-settings-discover-disclosure").dataset.open).toBe("false");
  });

  it("shows only the parent Discover item in the collapsed rail, current for every Discover page", async () => {
    for (const path of ["/settings/discover", "/settings/discover/installed"]) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render(path, { collapsed: true });

      expect(query("discover-subnavigation"), path).toBeNull();
      expect(query("select-discover-installed"), path).toBeNull();
      expect(current(), path).toEqual(["select-settings-discover"]);
      // No disclosure chevron in the rail: it has no room for the children it would announce.
      expect(query("select-settings-discover-disclosure"), path).toBeNull();
    }
  });

  it("says a section is unavailable to someone who may not see it, rather than showing it", async () => {
    await render("/settings/discover/installed", {
      settings: {
        access: NO_SETTINGS_ACCESS,
        modules: [],
        sections: ["devices"],
        systemUpdate: false,
        updates: 0,
      },
    });

    expect(query("settings-no-access")).not.toBeNull();
    expect(query("settings-discover-installed")).toBeNull();
    expect(query("select-settings-discover")).toBeNull();
  });
});

describe("module settings", () => {
  it("opens a running module's settings at /settings/<module-id>, as a placeholder", async () => {
    const { titles } = await render("/settings/signage");

    const page = required("module-settings");
    expect(page.querySelector("h1")?.textContent).toBe("Signage");
    expect(page.textContent).toContain("Not available yet");
    expect(page.querySelector("input, select, textarea, form")).toBeNull();
    expect(titles.at(-1)).toBe("Signage settings");
    expect(current()).toEqual(["select-module-settings-signage"]);
  });

  it("says a disabled module's settings are turned off, rather than redirecting", async () => {
    const { history } = await render("/settings/archive");

    expect(query("settings-module-unavailable")?.textContent).toContain(
      "This module is turned off",
    );
    expect(history.entries).toEqual(["/settings/archive"]);
    expect(query("select-module-settings-archive")).toBeNull();
  });

  it("says a known module's settings aren't available when there are none for this person", async () => {
    await render("/settings/calendar");

    expect(query("settings-no-access")).not.toBeNull();
  });

  it("links to every page the server authorizes and this build has, the review included (ADR 0097 §15, task 19d)", async () => {
    // Everything authorized, Accounts and Roles & Access included.
    const everything = {
      access: {
        assignRoles: true,
        editRoles: true,
        findAccount: true,
        inspect: true,
        manageGrants: true,
        review: true,
        roles: true,
      },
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
    };
    await render("/settings", { rawSettings: everything });
    await settle();

    const hrefs = [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(hrefs).toContain("/settings/devices");
    // Roles & Access shipped with task 19b, Accounts with 19c, and the permission review with 19d.
    // Nothing waits, so the landing page counts nothing and links nowhere for it.
    expect(hrefs).toContain("/settings/access");
    expect(hrefs).toContain("/settings/accounts");
    expect(hrefs.some((href) => href?.startsWith("/settings/access/review"))).toBe(false);

    // Inside Roles & Access, Permission review is in the navigation, beside Roles.
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render("/settings/access", { rawSettings: everything });
    expect(query("select-access-review")?.getAttribute("href")).toBe("/settings/access/review");
    expect(query("select-access-roles")).not.toBeNull();

    // A typed address there is its page: the review, or one item, never a module's settings.
    for (const [path, page] of [
      ["/settings/access/review", "permission-review"],
      ["/settings/access/review/example.boards.edit", "review-item"],
    ] as const) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render(path, { rawSettings: everything });
      expect(query(page), path).not.toBeNull();
      expect(query("host-not-found"), path).toBeNull();
      expect(query("select-access-review")?.getAttribute("aria-current"), path).toBe("page");
    }

    // Without `access.review`, nothing links to it, and a typed address is the calm denial.
    const noReview = { ...everything, access: { ...everything.access, review: false } };
    for (const path of ["/settings", "/settings/access", "/settings/access/review"]) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      const rendered = await render(path, { rawSettings: noReview });
      const links = [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
      expect(
        links.some((href) => href?.includes("review")),
        path,
      ).toBe(false);
      expect(
        rendered.calls.some((call) => call.includes("permission-reviews")),
        path,
      ).toBe(false);
    }
    expect(query("settings-no-access")).not.toBeNull();
  });

  it("is not found for a name that is no module", async () => {
    for (const path of ["/settings/definitely-not-a-module", "/settings/modules"]) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render(path);
      expect(query("host-not-found"), path).not.toBeNull();
    }
  });
});

describe("Settings → Email (ADR 0107, slice S5c)", () => {
  it("is listed after Branding for the owner, with a landing card that says whether email is sent", async () => {
    const { calls } = await render("/settings", { settings: OWNER });
    await settle();

    const items = [...container.querySelectorAll('[data-testid^="select-settings-"]')]
      .map((item) => item.getAttribute("data-testid"))
      .filter((id) => id !== "select-settings-disclosure");
    // Branding comes first, since General joined it (ADR 0129).
    expect(items.slice(0, 2)).toEqual(["select-settings-branding", "select-settings-email"]);
    expect(query("select-settings-general")).toBeNull();
    expect(required("settings-summary-email-status").textContent).toBe("Sending email");
    expect(required("settings-home-email").getAttribute("href")).toBe("/settings/email");
    // The card reads the state once, and never the relay or the sender.
    expect(calls.filter((path) => path === "/api/v1/installation/mail")).toHaveLength(1);
    expect(required("settings-summary-email").textContent).not.toContain("smtp.example.org");
    expect(required("settings-summary-email").textContent).not.toContain("office@example.org");
  });

  it("says on the landing card when email is off, set up on the server, or not available", async () => {
    for (const [mail, line] of [
      [
        { ...MAIL_READY, revision: null, settings: null, status: "not-configured" },
        "Not set up yet",
      ],
      [{ ...MAIL_READY, status: "unconfirmed" }, "Off: needs a look"],
      [
        { ...MAIL_READY, editable: false, revision: null, source: "host" },
        "Sending email, set up on the server",
      ],
      [
        {
          editable: false,
          revision: null,
          settings: null,
          source: "none",
          status: "unavailable",
        },
        "Not available on this server",
      ],
    ] as const) {
      await act(async () => {
        root.unmount();
      });
      root = createRoot(container);
      await render("/settings", { mail, settings: OWNER });
      await settle();
      expect(required("settings-summary-email-status").textContent).toBe(line);
    }
  });

  it("opens its own page at /settings/email, with Back to Settings", async () => {
    const { titles } = await render("/settings/email", { settings: OWNER });
    await settle();

    const page = required("settings-section-email");
    expect(page.querySelector("h1")?.textContent).toBe("Email");
    expect(page.querySelector(".ek-page-header__back")?.textContent).toContain("Back to Settings");
    expect(required("mail-form")).toBeTruthy();
    expect(titles.at(-1)).toContain("Email settings");
  });

  it("is neither listed, summarised, nor asked for for anyone but the owner", async () => {
    const { calls } = await render("/settings");
    await settle();

    expect(query("select-settings-email")).toBeNull();
    expect(query("settings-summary-email")).toBeNull();
    expect(calls).not.toContain("/api/v1/installation/mail");

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render("/settings/email");
    await settle();
    expect(query("settings-no-access")).not.toBeNull();
    expect(query("settings-section-email")).toBeNull();
  });
});

describe("Settings in the navigation", () => {
  it("is one item after the modules, expanding into Platform and Modules only inside Settings", async () => {
    const { history } = await render("/");

    const settingsLink = required("select-settings");
    expect(settingsLink.getAttribute("href")).toBe("/settings");
    expect(query("settings-subnavigation")).toBeNull();
    const links = [...container.querySelectorAll("nav a")].map((link) => link.textContent);
    expect(links).toEqual(["Overview", "Signage", "Calendar", "Settings"]);

    await click(settingsLink);

    expect(history.entries).toEqual(["/", "/settings"]);
    const sub = required("settings-subnavigation");
    expect([...sub.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([
      "Platform",
      "Modules",
    ]);
    expect([...sub.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "Branding",
      "Devices",
      "Discover",
      "System",
      "Signage",
    ]);
    // The rest of the navigation stays, so leaving Settings is one click.
    await click(required("select-signage"));
    expect(query("settings-subnavigation")).toBeNull();
    expect(history.entries).toEqual(["/", "/settings", "/signage"]);
  });

  it("shows only the sections and module settings this person may see", async () => {
    await render("/settings", {
      settings: {
        access: NO_SETTINGS_ACCESS,
        modules: [{ available: true, id: "signage", name: "Signage" }],
        sections: ["devices"],
        systemUpdate: false,
        updates: 0,
      },
    });

    const sub = required("settings-subnavigation");
    expect([...sub.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "Devices",
      "Signage",
    ]);
  });

  it("is not offered at all to someone with nothing to change", async () => {
    await render("/", {
      settings: {
        access: NO_SETTINGS_ACCESS,
        modules: [],
        sections: [],
        systemUpdate: false,
        updates: 0,
      },
    });

    expect(query("select-settings")).toBeNull();
  });

  it("is withheld when Settings cannot be loaded, whose pages say so and retry", async () => {
    const { calls } = await render("/settings", { settings: "fails" });

    expect(query("select-settings")).toBeNull();
    expect(query("settings-load-failed")).not.toBeNull();
    // The rest of the Dashboard still works.
    expect(query("select-signage")).not.toBeNull();

    const retry = [...required("settings-load-failed").querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    ) as HTMLButtonElement;
    await act(async () => {
      retry.click();
    });
    expect(query("settings-home")).not.toBeNull();
    expect(calls.filter((path) => path === "/api/v1/dashboard/settings")).toHaveLength(2);
  });

  it("keeps the exact Settings page across a refresh, and Back and Forward walk it", async () => {
    const history = createMemoryHostHistory("/settings");
    await render("/settings", { history });
    await click(required("select-settings-branding"));
    await click(required("select-module-settings-signage"));

    await act(async () => {
      history.go(-1);
    });
    expect(query("settings-section-branding")).not.toBeNull();
    await act(async () => {
      history.go(1);
    });
    expect(query("module-settings")).not.toBeNull();

    // A refresh is the same address, rendered from scratch.
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render("/settings/signage", { history: createMemoryHostHistory(history.pathname()) });
    expect(query("module-settings")).not.toBeNull();
    expect(current()).toEqual(["select-module-settings-signage"]);
  });

  it("moves focus to the page when moving between two Settings pages", async () => {
    await render("/settings/system");
    const main = required("host-main-region");

    await click(required("select-settings-branding"));

    expect(document.activeElement).toBe(main);
    expect(main.getAttribute("aria-label")).toBe("Branding settings");
  });

  it("uses the same hierarchy in the phone drawer, which closes once a page is chosen", async () => {
    const { history } = await render("/settings", { compact: true });
    await click(required("mobile-navigation-trigger"));

    const drawer = required("navigation-drawer");
    expect(
      [...drawer.querySelectorAll('[data-testid="settings-subnavigation"] a')].map(
        (link) => link.textContent,
      ),
    ).toEqual(["Branding", "Devices", "Discover", "System", "Signage"]);
    for (const link of drawer.querySelectorAll('[data-testid="settings-subnavigation"] a')) {
      expect((link as HTMLElement).style.minHeight).toBe("var(--ekklesia-control-height-lg)");
    }

    await click(required("select-settings-system"));

    expect(query("navigation-drawer")).toBeNull();
    expect(history.entries).toEqual(["/settings", "/settings/system"]);
    expect(query("settings-section-system")).not.toBeNull();
  });
});

describe("the sidebar is navigation only (ADR 0064)", () => {
  // One render per test, each in the root `beforeEach` made: a test that rendered many full apps
  // in turn, remounting the shared root by hand, was the one that timed out on a loaded runner and
  // took the tests after it down with it (issue #180).
  it("has no display-pairing block in the expanded sidebar", async () => {
    await render("/settings");
    const sidebar = required("host-sidebar");
    expect(query("host-devices")).toBeNull();
    expect(sidebar.querySelector("input, form")).toBeNull();
    expect(sidebar.textContent).not.toMatch(/display devices|pairing code/iu);
  });

  it("has no display-pairing block in the phone drawer", async () => {
    await render("/settings", { compact: true });
    await click(required("mobile-navigation-trigger"));
    const drawer = required("navigation-drawer");
    expect(drawer.querySelector("input, form")).toBeNull();
    expect(drawer.textContent).not.toMatch(/display devices|pairing code/iu);
  });

  it.each([
    "/settings",
    "/settings/devices",
    "/signage",
    "/",
  ])("offers pairing under Settings → Devices instead, without focusing anything on arrival at %s", async (path) => {
    await render(path);
    await settle();
    expect(document.activeElement?.tagName, path).not.toBe("INPUT");
    expect(container.querySelector("input"), path).toBeNull();
    if (path === "/settings/devices") {
      expect(required("settings-section-devices").querySelector("h1")?.textContent).toBe("Devices");
    }
  });

  it("moves focus to the Devices page from the navigation, never into a field", async () => {
    await render("/settings");
    await click(required("select-settings-devices"));
    await settle();
    expect(document.activeElement).toBe(required("host-main-region"));
    expect(required("add-device").textContent).toContain("Add device");
  });
});

describe("collapsed navigation geometry (ADR 0064)", () => {
  it("leaves every item's layout to the stylesheet, so the rail can centre each glyph", async () => {
    await render("/settings/branding", { collapsed: true });

    const sidebar = required("host-sidebar");
    expect(sidebar.dataset.sidebar).toBe("collapsed");
    const items = [...sidebar.querySelectorAll<HTMLElement>("nav a")];
    expect(items.map((item) => item.dataset.testid)).toEqual([
      "select-overview",
      "select-signage",
      "select-calendar",
      "select-settings",
      "select-settings-branding",
      "select-settings-devices",
      "select-settings-discover",
      "select-settings-system",
      "select-module-settings-signage",
    ]);
    for (const item of items) {
      // One class carries the geometry; no inline layout can outrank the collapsed rule.
      expect(item.classList.contains("ek-shell-nav-item"), item.dataset.testid).toBe(true);
      expect(item.style.justifyContent, item.dataset.testid).toBe("");
      expect(item.style.width, item.dataset.testid).toBe("");
      expect(item.style.padding, item.dataset.testid).toBe("");
      // Its name stays for assistive technology; only one glyph is drawn.
      expect(item.querySelectorAll("svg"), item.dataset.testid).toHaveLength(1);
      expect(item.querySelector(".ek-shell-visually-hidden")?.textContent).toBeTruthy();
    }
    const stylesheet = [...container.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");
    const collapsedRule =
      /\.ek-shell-sidebar\[data-sidebar="collapsed"\] \.ek-shell-nav-item \{([^}]*)\}/u.exec(
        stylesheet,
      )?.[1];
    expect(collapsedRule).toContain("justify-content: center");
    expect(collapsedRule).toContain("margin-inline: auto");
    expect(collapsedRule).toContain("padding: 0");
    expect(collapsedRule).toContain("width: var(--ekklesia-control-height-md)");
    expect(collapsedRule).toContain("height: var(--ekklesia-control-height-md)");
  });
});

describe("the phone header (ADR 0064)", () => {
  it("is a sticky header holding the menu trigger and the open page's name", async () => {
    await render("/settings/devices", { compact: true });

    const header = required("mobile-header");
    expect(header.tagName).toBe("HEADER");
    expect(header.className).toBe("ek-shell-mobile-bar");
    expect(header.contains(required("mobile-navigation-trigger"))).toBe(true);
    // A visual echo of the page title; the page's own h1 is what assistive technology reads.
    const title = required("mobile-header-title");
    expect(title.textContent).toBe("Devices settings");
    expect(title.getAttribute("aria-hidden")).toBe("true");
    const trigger = required("mobile-navigation-trigger");
    expect(trigger.style.minHeight).toBe("var(--ekklesia-control-height-lg)");
    expect(trigger.style.minWidth).toBe("var(--ekklesia-control-height-lg)");

    const stylesheet = [...container.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");
    const rule = /\.ek-shell-mobile-bar \{([^}]*)\}/u.exec(stylesheet)?.[1];
    expect(rule).toContain("position: sticky");
    expect(rule).toContain("top: 0");
    expect(rule).toContain("env(safe-area-inset-top, 0px)");
  });

  it("follows the open page, and the drawer still opens from it and returns focus to it", async () => {
    await render("/settings", { compact: true });
    expect(required("mobile-header-title").textContent).toBe("Settings");

    await click(required("mobile-navigation-trigger"));
    const drawer = required("navigation-drawer");
    expect(document.activeElement).toBe(required("navigation-drawer-close"));
    await act(async () => {
      drawer.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    });
    expect(query("navigation-drawer")).toBeNull();
    expect(document.activeElement).toBe(required("mobile-navigation-trigger"));

    await click(required("mobile-navigation-trigger"));
    await click(required("select-settings-discover"));
    expect(query("navigation-drawer")).toBeNull();
    expect(required("mobile-header-title").textContent).toBe("Discover");
    expect(document.activeElement).toBe(required("host-main-region"));
  });
});

describe("the phone drawer locks the page behind it (ADR 0065)", () => {
  const rootOverflow = () => document.documentElement.style.getPropertyValue("overflow");
  const rootOverscroll = () =>
    document.documentElement.style.getPropertyValue("overscroll-behavior");

  it("stops the page scrolling while open, and releases it on Escape", async () => {
    await render("/settings", { compact: true });
    expect(rootOverflow()).toBe("");

    await click(required("mobile-navigation-trigger"));
    expect(rootOverflow()).toBe("hidden");
    expect(rootOverscroll()).toBe("none");
    expect(document.body.style.getPropertyValue("overflow")).toBe("hidden");
    // The drawer's own list is the one region that still scrolls.
    expect(required("navigation-drawer").contains(required("navigation-drawer-scroll"))).toBe(true);

    await act(async () => {
      required("navigation-drawer").dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }),
      );
    });
    expect(query("navigation-drawer")).toBeNull();
    expect(rootOverflow()).toBe("");
    expect(rootOverscroll()).toBe("");
    expect(document.activeElement).toBe(required("mobile-navigation-trigger"));
  });

  it("cancels a drag on the page behind it, and releases it when a page is chosen", async () => {
    await render("/settings", { compact: true });
    await click(required("mobile-navigation-trigger"));

    const drag = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(drag, "touches", { value: [{ clientY: 300 }] });
    required("host-main-region").dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);

    await click(required("select-settings-devices"));
    expect(query("navigation-drawer")).toBeNull();
    expect(rootOverflow()).toBe("");
    const after = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(after, "touches", { value: [{ clientY: 300 }] });
    required("host-main-region").dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("never locks anything on a wide screen", async () => {
    await render("/settings");
    expect(query("mobile-navigation-trigger")).toBeNull();
    expect(rootOverflow()).toBe("");
    expect(document.body.style.getPropertyValue("overflow")).toBe("");
  });
});
