import { MODULE_UI_ABI_VERSION, type ModuleUiHostContext } from "@ekklesia/module-ui-sdk";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostApp } from "../src/browser/HostApp.js";
import { createMemoryHostHistory, type MemoryHostHistory } from "../src/browser/host-history.js";
import { createMemoryHostViewport } from "../src/browser/host-viewport.js";
import { createMemorySidebarPreference } from "../src/browser/sidebar-preference.js";
import { NO_SETTINGS_ACCESS } from "../src/host-protocol.js";
import {
  createInstallationPlatform,
  type FakeIdentity,
  type InstallationPlatform,
} from "./support/installation-platform.js";
import { act, beginSteps, endSteps } from "./support/react-steps.js";

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

/**
 * The church's time zone on Settings → System (ADR 0142), driven through the real `HostApp`, so what
 * a module is told is checked too: nothing is chosen for the owner, a choice saves at once with Undo,
 * and a module opened next is given it without a reload.
 */

const apiBaseUrl = "https://api.example.test";
const SETTINGS = "/api/v1/installation/settings/time-zone";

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
  vi.restoreAllMocks();
});

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const SYSTEM = {
  backupNow: { offered: false },
  backups: { state: "not-set-up" },
  certificates: { state: "not-reported" },
  channel: "release",
  modules: [],
  setup: false,
  version: "0.2.13",
};

const MODULE = {
  api: { baseUrl: "/api/v1/modules/example" },
  contributions: [],
  display: null,
  id: "example",
  permissionScopes: {},
  permissions: [],
  realtime: { baseUrl: "/api/v1/module-realtime/example" },
  ui: { url: "/api/v1/module-ui/example/0.1.0" },
  version: "0.1.0",
};

interface Rendered {
  readonly platform: InstallationPlatform;
  readonly history: MemoryHostHistory;
  /** What each mount of the module was told about the installation. */
  readonly told: unknown[];
}

async function render(identity: FakeIdentity = {}, path = "/settings/system"): Promise<Rendered> {
  const platform = createInstallationPlatform(identity);
  const history = createMemoryHostHistory(path);
  const told: unknown[] = [];
  const answers: Record<string, unknown> = {
    "/api/v1/dashboard/navigation": {
      groups: [],
      ungrouped: [
        {
          module: MODULE,
          name: "Example",
          navigation: { icon: null, landingIcon: null, landingLabel: "Example", pages: [] },
        },
      ],
    },
    "/api/v1/dashboard/settings": {
      access: NO_SETTINGS_ACCESS,
      modules: [],
      sections: ["branding", "system"],
    },
    "/api/v1/installation/system": SYSTEM,
    "/api/v1/principal": { kind: "authenticated", userId: "user-1" },
  };
  const fetchImplementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answer = answers[new URL(url).pathname];
    if (answer !== undefined) return Response.json(answer);
    return (
      platform.handle(url, init) ?? Response.json({ code: "AUTHORIZATION_DENIED" }, { status: 403 })
    );
  }) as unknown as typeof fetch;
  await act(async () => {
    root.render(
      <HostApp
        config={{ apiBaseUrl, fetch: fetchImplementation }}
        history={history}
        importModule={async () => ({
          default: {
            abi: MODULE_UI_ABI_VERSION,
            id: "example",
            mount(_element: Element, context: ModuleUiHostContext) {
              told.push(context.installation);
              return () => undefined;
            },
            version: "0.1.0",
          },
        })}
        sidebarPreference={createMemorySidebarPreference()}
        viewport={createMemoryHostViewport(false)}
      />,
    );
    await settle();
  });
  return { history, platform, told };
}

function query(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

function required(testId: string): HTMLElement {
  const element = query(testId);
  if (element === null) throw new Error(`missing ${testId}`);
  return element;
}

async function press(testId: string): Promise<void> {
  await act(async () => {
    required(testId).click();
    await settle();
  });
}

function choices(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-testid="time-zone-choice"]')];
}

async function search(typed: string): Promise<void> {
  const input = required("time-zone-search") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, typed);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  });
}

async function pick(id: string): Promise<void> {
  const choice = choices().find((candidate) => candidate.dataset.value === id);
  if (choice === undefined) throw new Error(`no choice ${id}`);
  await act(async () => {
    choice.click();
    await settle();
  });
}

const writes = (platform: InstallationPlatform) =>
  platform.calls.filter((call) => call.method !== "GET");

describe("Settings → System: the church's time zone", () => {
  it("says it isn't set, and never sets one by itself", async () => {
    const { platform } = await render();
    expect(required("system-time-zone-status").textContent).toContain("Not set");
    expect(query("system-time-zone-detail")).toBeNull();
    expect(required("system-time-zone-change").textContent).toBe("Choose");
    await press("system-time-zone-change");
    expect(choices().length).toBeGreaterThan(300);
    await press("time-zone-cancel");
    expect(query("time-zone-dialog")).toBeNull();
    expect(writes(platform)).toEqual([]);
    expect(platform.state().timeZone).toBeNull();
  });

  it("starts with this device's own, marked as that, and only suggests it", async () => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...real.call(this), timeZone: "Pacific/Auckland" };
    });
    const { platform } = await render({ timeZone: "America/Denver" });
    await press("system-time-zone-change");
    expect(choices()[0]?.dataset.value).toBe("Pacific/Auckland");
    expect(choices()[0]?.textContent).toContain("This device");
    expect(choices().filter((choice) => choice.textContent?.includes("This device"))).toHaveLength(
      1,
    );
    // The one that is set is the current one, wherever it is in the list.
    expect(
      choices()
        .filter((choice) => choice.getAttribute("aria-current") === "true")
        .map((choice) => choice.dataset.value),
    ).toEqual(["America/Denver"]);
    expect(writes(platform)).toEqual([]);
  });

  it("finds a place, saves it on choosing, and Undo puts back that none was set", async () => {
    const { platform } = await render();
    await press("system-time-zone-change");
    await search("nowhere at all");
    expect(choices()).toEqual([]);
    expect(required("time-zone-none").textContent).toBe("No match. Try a larger city nearby.");
    await search("denver");
    expect(choices().map((choice) => choice.dataset.value)).toEqual(["America/Denver"]);
    await pick("America/Denver");

    expect(query("time-zone-dialog")).toBeNull();
    expect(writes(platform).map((call) => [call.method, call.path, call.body])).toEqual([
      ["PUT", SETTINGS, { revision: 0, timeZone: "America/Denver" }],
    ]);
    expect(required("system-time-zone-status").textContent).toBe("Mountain Time");
    expect(required("system-time-zone-detail").textContent).toBe("Denver");
    // The IANA name is the server's business; a person never sees it.
    expect(required("settings-section-system").textContent).not.toContain("America/Denver");
    expect(required("system-time-zone-saved")).not.toBeNull();
    expect(document.activeElement).toBe(required("system-time-zone-change"));

    await press("system-time-zone-undo");
    expect(platform.state()).toMatchObject({ timeZone: null, timeZoneRevision: 2 });
    expect(required("system-time-zone-status").textContent).toContain("Not set");
  });

  it("is what a module opened next is told, with no reload", async () => {
    const { history, platform, told } = await render();
    await press("system-time-zone-change");
    await pick("America/Denver");
    const asked = platform.calls.length;
    await act(async () => {
      history.push("/example");
      await settle();
    });
    expect(told).toEqual([{ timeZone: "America/Denver" }]);
    expect(platform.calls.length).toBe(asked);
  });

  it("reads again and says so when someone else changed it first", async () => {
    const { platform } = await render({ timeZone: "America/Denver" });
    platform.changeElsewhere({ timeZone: "Europe/Lisbon" });
    await press("system-time-zone-change");
    await pick("Asia/Tokyo");
    expect(platform.state().timeZone).toBe("Europe/Lisbon");
    expect(required("system-time-zone-detail").textContent).toBe("Lisbon");
    expect(query("system-time-zone-outcome")).not.toBeNull();
    // Choosing again works from what is there now, and clears the message.
    await press("system-time-zone-change");
    await pick("Asia/Tokyo");
    expect(platform.state().timeZone).toBe("Asia/Tokyo");
    expect(query("system-time-zone-outcome")).toBeNull();
  });

  it("says a place the server refuses can't be used, and keeps what is stored", async () => {
    const { platform } = await render({ timeZone: "America/Denver" });
    platform.answerNext(`PUT ${SETTINGS}`, {
      body: { code: "INSTALLATION_TIME_ZONE_INVALID" },
      status: 400,
    });
    await press("system-time-zone-change");
    await pick("Asia/Tokyo");
    expect(required("system-time-zone-refused").textContent).toBe(
      "The server doesn't know this place yet. Choose another with the same time.",
    );
    expect(platform.state().timeZone).toBe("America/Denver");
  });

  it("offers Retry when it can't be read, with the rest of the page still there", async () => {
    const { platform } = await render({}, "/settings");
    platform.answerNext(`GET ${SETTINGS}`, {
      body: { code: "INSTALLATION_READ_FAILED" },
      status: 503,
    });
    await act(async () => {
      (document.querySelector('a[href="/settings/system"]') as HTMLElement).click();
      await settle();
    });
    expect(required("system-time-zone-status").textContent).toBe("Couldn't be loaded");
    expect(required("system-version-status").textContent).toBe("0.2.13");
    expect(query("system-time-zone-change")).toBeNull();
    await press("system-time-zone-read");
    expect(required("system-time-zone-status").textContent).toContain("Not set");
  });

  it("shows no card to someone the server refuses", async () => {
    const { platform } = await render({}, "/settings");
    platform.owner = false;
    await act(async () => {
      (document.querySelector('a[href="/settings/system"]') as HTMLElement).click();
      await settle();
    });
    expect(query("system-version")).not.toBeNull();
    expect(query("system-time-zone-status")).toBeNull();
  });
});
